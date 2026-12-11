import * as path from 'path';
import {
  CoDevAnnotation,
  CrossRefItem,
  EndpointCandidateTarget,
  EndpointMeta,
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  HttpMethod,
  NodeCrossRefs,
  ProjectLens,
  ZoomLevel,
} from '../../shared/protocol';
import { LensDetectionResult } from '../parser/ProjectLensDetector';
import {
  buildGlobalCatalog,
  ContextualOccurrence,
  normalizeEndpointPath,
  normalizeRelPath,
  ParsedApiWrapper,
  ParsedEndpointConsumer,
  ParsedEndpointProducer,
  ParsedFileResult,
  ParsedSymbol,
  scanContextualOccurrences,
  sha256,
} from '../parser/TreeSitterEngine';

export interface NodeAIContext {
  node: GraphNode;
  sourceSnippet: string;
  callerSignatures: string[];
  calleeSignatures: string[];
}

export interface AmbiguousEndpointNotice {
  consumerEdgeKey: string;
  method: HttpMethod;
  normalizedPath: string;
  candidates: EndpointCandidateTarget[];
}

export class GraphBuilder {
  private files = new Map<string, ParsedFileResult>();
  private allNodes = new Map<string, GraphNode>();
  private allEdges: GraphEdge[] = [];
  private circularNodeIds = new Set<string>();
  private symbolLookup = new Map<string, ParsedSymbol & { fileRelPath: string }>();
  private ambiguousEndpoints: AmbiguousEndpointNotice[] = [];
  private detectedLens: ProjectLens = 'GENERIC_MODULAR';
  private serviceLenses = new Map<string, ProjectLens>();
  private serviceSecondaryLenses = new Map<string, ProjectLens[]>();
  private maxDepth = 1;
  private totalCycleCount = 0;
  private fileCycleChains: string[][] = [];
  private symbolCycleChains: string[][] = [];
  private onRebuildListener?: () => void;

  public setOnRebuildListener(listener?: () => void): void {
    this.onRebuildListener = listener;
  }

  public rebuild(
    parsedFiles: ParsedFileResult[],
    lensResult: LensDetectionResult,
    annotationCache: Map<string, CoDevAnnotation>,
    endpointBindings: Map<string, string> = new Map(),
  ): void {
    this.files.clear();
    this.allNodes.clear();
    this.allEdges = [];
    this.circularNodeIds.clear();
    this.symbolLookup.clear();
    this.ambiguousEndpoints = [];
    this.detectedLens = lensResult.lens;
    this.serviceLenses = new Map(lensResult.serviceLenses);
    this.serviceSecondaryLenses = new Map(
      lensResult.serviceSecondaryLenses ?? [],
    );
    this.maxDepth = 1;
    this.totalCycleCount = 0;
    this.fileCycleChains = [];
    this.symbolCycleChains = [];

    for (const f of parsedFiles) {
      this.files.set(f.relPath, f);
    }

    const dirNodes = new Map<string, GraphNode>();
    const rawNodes: GraphNode[] = [];
    const rawEdges: GraphEdge[] = [];
    const seenEdgeIds = new Set<string>();

    const addEdge = (edge: Omit<GraphEdge, 'id'>): void => {
      if (edge.source === edge.target && edge.kind !== 'call') {
        return;
      }
      const id = `edge:${edge.kind}:${edge.source}->${edge.target}:${edge.label ?? ''}`;
      if (seenEdgeIds.has(id)) {
        return;
      }
      seenEdgeIds.add(id);
      rawEdges.push({ id, ...edge });
    };

    const ensureDirectoryChain = (relFilePath: string): string | undefined => {
      const dirPath = path.posix.dirname(relFilePath);
      if (!dirPath || dirPath === '.') {
        return undefined;
      }
      const segments = dirPath.split('/').filter(Boolean);
      this.maxDepth = Math.max(this.maxDepth, segments.length);

      let current = '';
      let parentId: string | undefined;
      for (const seg of segments) {
        current = current ? `${current}/${seg}` : seg;
        const dirId = `dir:${current}`;
        if (!dirNodes.has(dirId)) {
          const serviceLens = this.serviceLenses.get(current);
          const secondaryLenses = this.serviceSecondaryLenses.get(current);
          const dirNode: GraphNode = {
            id: dirId,
            parentId,
            kind: serviceLens ? 'service_boundary' : 'directory',
            label: seg,
            filePath: current,
            startLine: 1,
            endLine: 1,
            hash: sha256(`dir:${current}`),
            metrics: { loc: 0, complexity: 0, inDegree: 0, outDegree: 0 },
            serviceLens,
            secondaryLenses:
              secondaryLenses && secondaryLenses.length > 0
                ? secondaryLenses
                : undefined,
            tags: serviceLens
              ? [serviceLens, ...(secondaryLenses ?? [])]
              : undefined,
          };
          dirNodes.set(dirId, dirNode);
          rawNodes.push(dirNode);
        }
        parentId = dirId;
      }
      return parentId;
    };

    // Index symbols by file and name for cross-file resolution
    const symbolsByName = new Map<string, Array<ParsedSymbol & { fileRelPath: string }>>();
    const symbolsByFile = new Map<string, ParsedSymbol[]>();

    for (const file of parsedFiles) {
      symbolsByFile.set(file.relPath, file.symbols);
      for (const sym of file.symbols) {
        const enriched = { ...sym, fileRelPath: file.relPath };
        this.symbolLookup.set(sym.id, enriched);
        const list = symbolsByName.get(sym.name) ?? [];
        list.push(enriched);
        symbolsByName.set(sym.name, list);
      }
    }

    // Create file and symbol nodes
    for (const file of parsedFiles) {
      const parentDirId = ensureDirectoryChain(file.relPath);
      const fileId = `file:${file.relPath}`;
      const fileComplexity = file.symbols.reduce((acc, s) => acc + s.complexity, 0) || 1;

      const fileNode: GraphNode = {
        id: fileId,
        parentId: parentDirId,
        kind: 'file',
        label: path.posix.basename(file.relPath),
        filePath: file.relPath,
        startLine: 1,
        endLine: Math.max(1, file.loc),
        hash: file.fileHash,
        metrics: {
          loc: file.loc,
          complexity: fileComplexity,
          inDegree: 0,
          outDegree: 0,
        },
        tags: [file.language],
      };
      rawNodes.push(fileNode);

      // Accumulate LOC onto ancestor directory nodes
      let dirCursor = parentDirId;
      while (dirCursor) {
        const dn = dirNodes.get(dirCursor);
        if (!dn) break;
        dn.metrics.loc += file.loc;
        dn.metrics.complexity += fileComplexity;
        dirCursor = dn.parentId;
      }

      const hasLangGraphActive =
        lensResult.lens === 'LANGGRAPH_AGENT' ||
        (lensResult.secondaryLenses ?? []).includes('LANGGRAPH_AGENT') ||
        Array.from(this.serviceLenses.values()).includes('LANGGRAPH_AGENT') ||
        Array.from(this.serviceSecondaryLenses.values()).some((list) =>
          list.includes('LANGGRAPH_AGENT'),
        ) ||
        lensResult.langGraph.edges.length > 0 ||
        lensResult.langGraph.nodeAliases.size > 0;

      for (const sym of file.symbols) {
        let kind: GraphNode['kind'] = sym.kind;
        if (
          hasLangGraphActive &&
          kind !== 'route' &&
          Array.from(lensResult.langGraph.nodeAliases.values()).includes(sym.name)
        ) {
          kind = 'agent_node';
        }

        const tags = [...sym.tags];
        if (lensResult.unauthenticatedRoutes.has(sym.id)) {
          tags.push('missing_auth');
        }
        if (lensResult.reactApiBoundarySymbols.has(sym.id)) {
          tags.push('api_boundary');
        }

        const symNode: GraphNode = {
          id: sym.id,
          parentId: sym.parentSymbolId ?? fileId,
          kind,
          label: sym.qualifiedName,
          filePath: file.relPath,
          startLine: sym.startLine,
          endLine: sym.endLine,
          hash: sym.contentHash,
          metrics: {
            loc: Math.max(1, sym.endLine - sym.startLine + 1),
            complexity: sym.complexity,
            inDegree: 0,
            outDegree: 0,
          },
          tags: Array.from(new Set(tags)),
        };

        // Seed deterministic AST hazards immediately (AI will enrich/refine later)
        if (sym.astHazards.length > 0) {
          symNode.annotation = {
            technicalRole: sym.decorators[0]
              ? `${sym.decorators[0]} ${sym.name}`
              : `${sym.isAsync ? 'Async ' : ''}${sym.kind} ${sym.name}`,
            dataContract: formatSignatureContract(sym),
            stateMutations: sym.stateMutations.map((m) => `L${m.line}: ${m.target}`),
            logicHazards: [...sym.astHazards],
            confidence: 'medium',
          };
        }

        rawNodes.push(symNode);
      }
    }

    // Build import map per file to resolve cross-file calls accurately
    const importedFilesByFile = new Map<string, Set<string>>();
    const importedSymbolBindings = new Map<string, Map<string, string>>(); // fileRelPath -> localName -> targetSymbolId

    for (const file of parsedFiles) {
      const fileId = `file:${file.relPath}`;
      const resolvedImports = new Set<string>();
      const bindings = new Map<string, string>();

      for (const imp of file.imports) {
        const targetRel = this.resolveImportPath(file.relPath, imp.rawSpecifier);
        if (targetRel) {
          resolvedImports.add(targetRel);
          addEdge({
            source: fileId,
            target: `file:${targetRel}`,
            kind: 'import',
            label: imp.importedNames.slice(0, 3).join(', ') || undefined,
          });

          const targetSymbols = symbolsByFile.get(targetRel) ?? [];
          for (const importedName of imp.importedNames) {
            const match = targetSymbols.find((s) => s.name === importedName);
            if (match) {
              bindings.set(importedName, match.id);
            }
          }
        }
      }

      importedFilesByFile.set(file.relPath, resolvedImports);
      importedSymbolBindings.set(file.relPath, bindings);
    }

    // Resolve symbol calls, inheritance, and data flow
    for (const file of parsedFiles) {
      const localSymbols = symbolsByFile.get(file.relPath) ?? [];
      const bindings = importedSymbolBindings.get(file.relPath) ?? new Map<string, string>();
      const importedFiles = importedFilesByFile.get(file.relPath) ?? new Set<string>();

      for (const sym of file.symbols) {
        // Inheritance edges
        for (const baseName of sym.superclasses) {
          const cleanBase = baseName.split('.').pop()?.split('[')[0]?.trim();
          if (!cleanBase) continue;
          const targetId =
            localSymbols.find((s) => s.name === cleanBase)?.id ??
            bindings.get(cleanBase) ??
            this.findUniqueInFiles(cleanBase, importedFiles, symbolsByFile);
          if (targetId && targetId !== sym.id) {
            addEdge({
              source: sym.id,
              target: targetId,
              kind: 'inherits',
              label: 'extends',
            });
          }
        }

        // Call edges
        for (const call of sym.calls) {
          const targetId = this.resolveCallTarget(
            sym,
            call.calleeName,
            call.receiver,
            localSymbols,
            bindings,
            importedFiles,
            symbolsByFile,
            symbolsByName,
          );
          if (targetId) {
            const targetSym = this.symbolLookup.get(targetId);
            const isRouteCall =
              targetSym?.kind === 'route' || sym.kind === 'route';
            addEdge({
              source: sym.id,
              target: targetId,
              kind: isRouteCall && sym.kind === 'route' ? 'route_handler' : 'call',
              label: call.receiver ? `${call.receiver}.${call.calleeName}()` : `${call.calleeName}()`,
            });
          }
        }

        // Data flow edges between symbols sharing mutated targets or passing data
        for (const mut of sym.stateMutations) {
          for (const peer of localSymbols) {
            if (peer.id === sym.id) continue;
            const peerUsesTarget =
              peer.dataFlowRefs.some((df) => mut.target.includes(df.fromVar) || df.toTarget.includes(mut.target)) ||
              peer.calls.some((c) => c.argsPreview.some((a) => mut.target.endsWith(a)));
            if (peerUsesTarget) {
              addEdge({
                source: sym.id,
                target: peer.id,
                kind: 'data_flow',
                label: mut.target,
              });
            }
          }
        }
      }
    }

    // Run 2-Phase Symbol & Keyword Cross-Reference Engine (Phase 1 Catalog -> Phase 2 Contextual Scanner)
    const catalog = buildGlobalCatalog(parsedFiles);
    const allOccurrences: ContextualOccurrence[] = [];
    for (const file of parsedFiles) {
      const impFiles = importedFilesByFile.get(file.relPath) ?? new Set<string>();
      allOccurrences.push(...scanContextualOccurrences(file, catalog, impFiles));
    }

    // Populate node map first so workflow terminal nodes and cross-ref synthesis can attach cleanly
    for (const node of rawNodes) {
      this.allNodes.set(node.id, node);
    }

    // Synthesize workflow_wiring & active cross-reference edges from Phase 2 occurrences
    const workflowKeyToNodeId = new Map<string, string>();
    const workflowFiles = new Set<string>();
    const activeIncomingCount = new Map<string, number>();
    const crossRefsByNode = new Map<string, NodeCrossRefs>();

    const ensureCrossRefs = (nodeId: string): NodeCrossRefs => {
      let cr = crossRefsByNode.get(nodeId);
      if (!cr) {
        cr = { calledBy: [], orchestratedInWorkflow: [], referencedInComments: [] };
        crossRefsByNode.set(nodeId, cr);
      }
      return cr;
    };

    const pushCrossRefUnique = (list: CrossRefItem[], item: CrossRefItem): void => {
      if (
        list.some(
          (existing) =>
            existing.filePath === item.filePath &&
            existing.line === item.line &&
            existing.label === item.label,
        )
      ) {
        return;
      }
      list.push(item);
    };

    const bumpActiveRef = (nodeId: string): void => {
      activeIncomingCount.set(nodeId, (activeIncomingCount.get(nodeId) ?? 0) + 1);
    };

    const ensureWorkflowTerminalNode = (
      key: 'START' | 'END',
      sourceFile: string,
      line: number,
    ): string => {
      const termId = `langgraph:${key}:${sourceFile}`;
      if (!this.allNodes.has(termId)) {
        const termNode: GraphNode = {
          id: termId,
          parentId: `file:${sourceFile}`,
          kind: 'agent_node',
          label: key,
          filePath: sourceFile,
          startLine: line,
          endLine: line,
          hash: sha256(termId),
          metrics: { loc: 1, complexity: 1, inDegree: 0, outDegree: 0 },
          tags: ['langgraph_terminal'],
        };
        this.allNodes.set(termId, termNode);
      }
      return termId;
    };

    // First pass over occurrences: bind add_node keys & active function_call / value_reference / comment refs
    for (const occ of allOccurrences) {
      if (occ.context === 'comment' && occ.targetSymbolId) {
        const cr = ensureCrossRefs(occ.targetSymbolId);
        pushCrossRefUnique(cr.referencedInComments, {
          label: `${occ.filePath}:L${occ.line}`,
          filePath: occ.filePath,
          line: occ.line,
        });
        continue;
      }

      if (occ.context === 'workflow_wiring') {
        workflowFiles.add(occ.filePath);
        if (occ.workflowKind === 'add_node' && occ.workflowNodeKey) {
          const boundId =
            occ.targetSymbolId ??
            symbolsByName.get(occ.targetName)?.[0]?.id;
          if (boundId) {
            workflowKeyToNodeId.set(occ.workflowNodeKey, boundId);
            bumpActiveRef(boundId);
            const targetNode = this.allNodes.get(boundId);
            if (targetNode && targetNode.kind !== 'route') {
              targetNode.kind = 'agent_node';
            }
            const cr = ensureCrossRefs(boundId);
            pushCrossRefUnique(cr.orchestratedInWorkflow, {
              nodeId: occ.sourceSymbolId,
              label: `${occ.filePath} (${occ.workflowNodeKey})`,
              filePath: occ.filePath,
              line: occ.line,
            });
          }
        } else if (occ.workflowKind === 'add_conditional_edges' && occ.routerSymbolId && !occ.toKey) {
          bumpActiveRef(occ.routerSymbolId);
          const cr = ensureCrossRefs(occ.routerSymbolId);
          pushCrossRefUnique(cr.orchestratedInWorkflow, {
            nodeId: occ.sourceSymbolId,
            label: `${occ.filePath} (router: ${occ.fromKey ?? ''})`,
            filePath: occ.filePath,
            line: occ.line,
          });
        }
        continue;
      }

      if (
        (occ.context === 'function_call' || occ.context === 'value_reference') &&
        occ.targetSymbolId
      ) {
        const targetNode = this.allNodes.get(occ.targetSymbolId);
        if (!targetNode) continue;

        const isSelfRef = occ.sourceSymbolId === occ.targetSymbolId;
        if (!isSelfRef) {
          bumpActiveRef(occ.targetSymbolId);
          const srcNode = occ.sourceSymbolId
            ? this.allNodes.get(occ.sourceSymbolId)
            : undefined;
          const cr = ensureCrossRefs(occ.targetSymbolId);
          pushCrossRefUnique(cr.calledBy, {
            nodeId: occ.sourceSymbolId,
            label: srcNode ? srcNode.label : occ.filePath,
            filePath: occ.filePath,
            line: occ.line,
          });
        }

        if (
          occ.sourceSymbolId &&
          this.allNodes.has(occ.sourceSymbolId) &&
          this.symbolLookup.has(occ.sourceSymbolId) &&
          this.symbolLookup.has(occ.targetSymbolId)
        ) {
          addEdge({
            source: occ.sourceSymbolId,
            target: occ.targetSymbolId,
            kind: 'call',
            label: occ.context === 'function_call' ? `${occ.targetName}()` : occ.targetName,
          });
        }
      }
    }

    // Also include LangGraph topology aliases from ProjectLensDetector (fallback)
    for (const [k, fnName] of lensResult.langGraph.nodeAliases.entries()) {
      if (!workflowKeyToNodeId.has(k)) {
        const symId = symbolsByName.get(fnName)?.[0]?.id;
        if (symId) {
          workflowKeyToNodeId.set(k, symId);
          bumpActiveRef(symId);
          const targetNode = this.allNodes.get(symId);
          if (targetNode && targetNode.kind !== 'route') {
            targetNode.kind = 'agent_node';
          }
        }
      }
    }

    const resolveWorkflowKeyToNodeId = (
      key: string,
      sourceFile: string,
      line: number,
    ): string | undefined => {
      if (key === 'START' || key === 'END') {
        return ensureWorkflowTerminalNode(key, sourceFile, line);
      }
      return (
        workflowKeyToNodeId.get(key) ??
        symbolsByName.get(key)?.[0]?.id
      );
    };

    // Emit directed state_transition edges from Phase 2 workflow_wiring occurrences (plus ProjectLensDetector fallback)
    const hasLangGraphEdges =
      lensResult.lens === 'LANGGRAPH_AGENT' ||
      (lensResult.secondaryLenses ?? []).includes('LANGGRAPH_AGENT') ||
      Array.from(this.serviceLenses.values()).includes('LANGGRAPH_AGENT') ||
      Array.from(this.serviceSecondaryLenses.values()).some((list) =>
        list.includes('LANGGRAPH_AGENT'),
      ) ||
      workflowFiles.size > 0 ||
      lensResult.langGraph.edges.length > 0 ||
      lensResult.langGraph.conditionalRouters.length > 0;

    if (hasLangGraphEdges) {
      for (const occ of allOccurrences) {
        if (occ.context !== 'workflow_wiring') continue;
        if (occ.fromKey && occ.toKey) {
          const srcId = resolveWorkflowKeyToNodeId(occ.fromKey, occ.filePath, occ.line);
          const dstId = resolveWorkflowKeyToNodeId(occ.toKey, occ.filePath, occ.line);
          if (srcId && dstId) {
            const edgeLabel = occ.conditionLabel
              ? occ.routerName
                ? `${occ.routerName}: ${occ.conditionLabel}`
                : occ.conditionLabel
              : occ.workflowKind === 'set_entry_point'
                ? 'entry'
                : occ.workflowKind === 'set_finish_point'
                  ? 'finish'
                  : 'transition';
            addEdge({
              source: srcId,
              target: dstId,
              kind: 'state_transition',
              label: edgeLabel,
            });
          }
        } else if (
          occ.workflowKind === 'add_conditional_edges' &&
          occ.fromKey &&
          occ.routerSymbolId &&
          !occ.toKey
        ) {
          const srcId = resolveWorkflowKeyToNodeId(occ.fromKey, occ.filePath, occ.line);
          if (srcId) {
            addEdge({
              source: srcId,
              target: occ.routerSymbolId,
              kind: 'state_transition',
              label: 'conditional_route',
            });
          }
        }
      }

      for (const lgEdge of lensResult.langGraph.edges) {
        const srcId = resolveWorkflowKeyToNodeId(lgEdge.fromNode, lgEdge.sourceFile, lgEdge.line);
        const dstId = resolveWorkflowKeyToNodeId(lgEdge.toNode, lgEdge.sourceFile, lgEdge.line);
        if (srcId && dstId) {
          addEdge({
            source: srcId,
            target: dstId,
            kind: 'state_transition',
            label: lgEdge.label ?? 'transition',
          });
        }
      }

      for (const router of lensResult.langGraph.conditionalRouters) {
        const srcId = resolveWorkflowKeyToNodeId(router.fromNode, router.sourceFile, router.line);
        const routerId = symbolsByName.get(router.routerFn)?.[0]?.id;
        if (srcId && routerId) {
          addEdge({
            source: srcId,
            target: routerId,
            kind: 'state_transition',
            label: 'conditional_route',
          });
        }
      }
    }

    // Apply cross-file router mounts (e.g. app.include_router(tasks.router, prefix="/api/tasks"))
    const fileMountPrefixes = new Map<string, string>();
    for (const file of parsedFiles) {
      const importedTargets = importedFilesByFile.get(file.relPath) ?? new Set<string>();
      for (const mount of file.routerMounts) {
        const refParts = mount.routerRef.split('.');
        const baseRef = refParts[0];
        for (const targetRel of importedTargets) {
          const targetBase = path.posix.basename(targetRel, path.posix.extname(targetRel));
          const targetFile = this.files.get(targetRel);
          const hasMatchingImport = file.imports.some(
            (imp) =>
              imp.importedNames.includes(baseRef) ||
              imp.rawSpecifier.endsWith(targetBase),
          );
          if ((targetBase === baseRef || hasMatchingImport) && targetFile && targetFile.endpointProducers.length > 0) {
            fileMountPrefixes.set(targetRel, mount.prefix);
          }
        }
      }
    }

    // Register all backend endpoint producers
    interface ProducerEntry extends ParsedEndpointProducer {
      fileRelPath: string;
      handlerLabel: string;
    }
    const producers: ProducerEntry[] = [];
    for (const file of parsedFiles) {
      const mountPrefix = fileMountPrefixes.get(file.relPath) ?? '';
      for (const prod of file.endpointProducers) {
        const mountedRaw = mountPrefix
          ? `${mountPrefix.replace(/\/+$/, '')}${prod.rawPath.startsWith('/') ? prod.rawPath : `/${prod.rawPath}`}`
          : prod.rawPath;
        const norm = normalizeEndpointPath(mountedRaw);
        const finalNormalized = norm?.normalizedPath ?? prod.normalizedPath;
        const prodNode = this.allNodes.get(prod.symbolId);
        const handlerLabel = prodNode?.label ?? prod.symbolId;

        const meta: EndpointMeta = {
          method: prod.method,
          rawPath: mountedRaw,
          normalizedPath: finalNormalized,
          requestSchema: prod.requestSchema,
          responseSchema: prod.responseSchema,
          producerHandler: `${file.relPath}:${handlerLabel}`,
        };

        if (prodNode) {
          prodNode.kind = 'route';
          prodNode.endpointMeta = meta;
        }

        producers.push({
          ...prod,
          rawPath: mountedRaw,
          normalizedPath: finalNormalized,
          fileRelPath: file.relPath,
          handlerLabel,
        });
      }
    }

    // Find any backend directory/service containing producers to anchor dangling endpoint targets at L1
    let fallbackBackendServiceId: string | undefined;
    for (const node of this.allNodes.values()) {
      if (node.kind === 'service_boundary' && node.serviceLens === 'FASTAPI_BACKEND') {
        fallbackBackendServiceId = node.id;
        break;
      }
    }
    if (!fallbackBackendServiceId && producers.length > 0) {
      const firstProdNode = this.allNodes.get(producers[0].symbolId);
      let cur = firstProdNode;
      while (cur) {
        if (cur.kind === 'service_boundary' || cur.kind === 'directory') {
          fallbackBackendServiceId = cur.id;
        }
        cur = cur.parentId ? this.allNodes.get(cur.parentId) : undefined;
      }
    }

    // Resolve custom fetch/axios wrapper calls across files (e.g. apiFetch("/tasks", { method: "POST" }))
    const wrappersByFile = new Map<string, ParsedApiWrapper[]>();
    const wrappersByName = new Map<string, ParsedApiWrapper[]>();
    for (const file of parsedFiles) {
      wrappersByFile.set(file.relPath, file.apiWrappers);
      for (const w of file.apiWrappers) {
        const list = wrappersByName.get(w.name) ?? [];
        list.push(w);
        wrappersByName.set(w.name, list);
      }
    }

    const resolvedConsumersByFile = new Map<string, ParsedEndpointConsumer[]>();
    for (const file of parsedFiles) {
      const bindings = importedSymbolBindings.get(file.relPath) ?? new Map<string, string>();
      const importedFiles = importedFilesByFile.get(file.relPath) ?? new Set<string>();

      const importedConstants: Record<string, string> = { ...file.stringConstants };
      for (const impFile of importedFiles) {
        const target = this.files.get(impFile);
        if (!target) continue;
        for (const [k, v] of Object.entries(target.stringConstants)) {
          if (importedConstants[k] === undefined) {
            importedConstants[k] = v;
          }
        }
      }

      const mergedConsumers: ParsedEndpointConsumer[] = file.endpointConsumers.map((c) => {
        if (!c.rawPath.includes('${')) return c;
        const substituted = c.rawPath.replace(/\$\{([A-Za-z_]\w*)\}/g, (full, ident: string) =>
          importedConstants[ident] !== undefined ? importedConstants[ident] : full,
        );
        if (substituted === c.rawPath) return c;
        const resolvedNorm = normalizeEndpointPath(substituted);
        return resolvedNorm
          ? {
              ...c,
              rawPath: substituted,
              normalizedPath: resolvedNorm.normalizedPath,
            }
          : c;
      });

      for (const wCall of file.wrapperCalls) {
        let wrapper: ParsedApiWrapper | undefined;

        const boundSymId = bindings.get(wCall.calleeName);
        if (boundSymId) {
          for (const impFile of importedFiles) {
            const match = wrappersByFile.get(impFile)?.find((w) => w.symbolId === boundSymId);
            if (match) {
              wrapper = match;
              break;
            }
          }
        }
        if (!wrapper) {
          wrapper = wrappersByFile.get(file.relPath)?.find((w) => w.name === wCall.calleeName);
        }
        if (!wrapper) {
          for (const impFile of importedFiles) {
            const match = wrappersByFile.get(impFile)?.find((w) => w.name === wCall.calleeName);
            if (match) {
              wrapper = match;
              break;
            }
          }
        }
        if (!wrapper) {
          const globalMatches = wrappersByName.get(wCall.calleeName);
          if (globalMatches && globalMatches.length === 1) {
            wrapper = globalMatches[0];
          }
        }
        if (!wrapper) continue;

        const argNorm = normalizeEndpointPath(wCall.argExpr);
        if (!argNorm) continue;

        const combinedPath = wrapper.basePrefix
          ? joinUrlPrefix(wrapper.basePrefix, argNorm.normalizedPath)
          : argNorm.normalizedPath;
        const fullNorm = normalizeEndpointPath(combinedPath);
        if (!fullNorm) continue;

        mergedConsumers.push({
          symbolId: wCall.symbolId,
          method: wCall.method,
          rawPath: `${wrapper.basePrefix}${argNorm.rawPath}`,
          normalizedPath: fullNorm.normalizedPath,
          isRelativeOrInternal: true,
          line: wCall.line,
        });
      }

      resolvedConsumersByFile.set(file.relPath, mergedConsumers);
    }

    // Match frontend/agent/worker consumers against backend producers (directory-agnostic + postfix fallback + collision detection)
    const danglingNodesAdded = new Map<string, GraphNode>();
    const seenAmbiguousKeys = new Set<string>();

    for (const file of parsedFiles) {
      const consumersForFile = resolvedConsumersByFile.get(file.relPath) ?? file.endpointConsumers;
      for (const consumer of consumersForFile) {
        const sourceId = consumer.symbolId ?? `file:${file.relPath}`;
        if (!this.allNodes.has(sourceId)) continue;

        const candidatePaths = Array.from(
          new Set([
            consumer.normalizedPath,
            ...(lensResult.configBasePaths ?? []).map((bp) =>
              joinUrlPrefix(bp, consumer.normalizedPath),
            ),
          ]),
        );

        const methodCompatible = (p: ProducerEntry): boolean =>
          p.method === consumer.method ||
          p.method === 'ANY' ||
          consumer.method === 'ANY';

        const exactMatches = producers.filter(
          (p) => methodCompatible(p) && candidatePaths.includes(p.normalizedPath),
        );

        const matchedProducers =
          exactMatches.length > 0
            ? exactMatches
            : producers.filter(
                (p) =>
                  methodCompatible(p) &&
                  candidatePaths.some((cp) =>
                    isSegmentPostfixMatch(p.normalizedPath, cp),
                  ),
              );

        const edgeKind: GraphEdge['kind'] =
          consumer.method === 'WS' ? 'ws_channel' : 'api_endpoint';

        if (matchedProducers.length > 0) {
          const consumerEdgeKey = `${sourceId}|${consumer.method}|${consumer.normalizedPath}`;
          const savedTargetId = endpointBindings.get(consumerEdgeKey);
          const pinnedProducer = savedTargetId
            ? matchedProducers.find((p) => p.symbolId === savedTargetId)
            : undefined;

          const distinctFiles = new Set(matchedProducers.map((p) => p.fileRelPath));
          const isAmbiguous =
            matchedProducers.length >= 2 &&
            distinctFiles.size >= 1 &&
            !pinnedProducer;

          const chosenProducer = pinnedProducer ?? matchedProducers[0];
          const candidateTargets: EndpointCandidateTarget[] | undefined = isAmbiguous
            ? matchedProducers.map((p) => ({
                nodeId: p.symbolId,
                label: p.handlerLabel,
                filePath: p.fileRelPath,
              }))
            : undefined;

          if (isAmbiguous && candidateTargets && !seenAmbiguousKeys.has(consumerEdgeKey)) {
            seenAmbiguousKeys.add(consumerEdgeKey);
            this.ambiguousEndpoints.push({
              consumerEdgeKey,
              method: consumer.method,
              normalizedPath: consumer.normalizedPath,
              candidates: candidateTargets,
            });
          }

          addEdge({
            source: sourceId,
            target: chosenProducer.symbolId,
            kind: edgeKind,
            label: `${consumer.method} ${chosenProducer.normalizedPath}`,
            endpointMeta: {
              method: consumer.method,
              rawPath: consumer.rawPath,
              normalizedPath: chosenProducer.normalizedPath,
              requestSchema: chosenProducer.requestSchema,
              responseSchema: chosenProducer.responseSchema,
              producerHandler: `${chosenProducer.fileRelPath}:${chosenProducer.handlerLabel}`,
              isDangling: false,
              isAmbiguous,
              consumerEdgeKey,
              candidateTargets,
              sourceLine: consumer.line,
            },
          });
        } else if (consumer.isRelativeOrInternal) {
          const hazardText = `Dangling endpoint call: no matching server route found for ${consumer.method} ${consumer.normalizedPath}`;
          const sourceNode = this.allNodes.get(sourceId)!;
          const sym = this.symbolLookup.get(sourceId);
          if (sym && !sym.astHazards.includes(hazardText)) {
            sym.astHazards.push(hazardText);
          }
          if (!sourceNode.annotation) {
            sourceNode.annotation = {
              technicalRole: `${sourceNode.kind} ${sourceNode.label}`,
              dataContract: `${consumer.method} ${consumer.normalizedPath}`,
              stateMutations: [],
              logicHazards: [hazardText],
              confidence: 'medium',
            };
          } else if (!sourceNode.annotation.logicHazards.includes(hazardText)) {
            sourceNode.annotation.logicHazards.push(hazardText);
          }

          const danglingId = `dangling:${consumer.method}:${consumer.normalizedPath}`;
          if (!danglingNodesAdded.has(danglingId)) {
            const danglingNode: GraphNode = {
              id: danglingId,
              parentId: fallbackBackendServiceId,
              kind: 'route',
              label: `Missing: ${consumer.method} ${consumer.normalizedPath}`,
              filePath: fallbackBackendServiceId
                ? this.allNodes.get(fallbackBackendServiceId)!.filePath
                : file.relPath,
              startLine: consumer.line,
              endLine: consumer.line,
              hash: sha256(danglingId),
              metrics: { loc: 1, complexity: 1, inDegree: 0, outDegree: 0 },
              tags: ['dangling_endpoint'],
              endpointMeta: {
                method: consumer.method,
                rawPath: consumer.rawPath,
                normalizedPath: consumer.normalizedPath,
                isDangling: true,
              },
              annotation: {
                technicalRole: 'Unmatched Endpoint Target',
                dataContract: `${consumer.method} ${consumer.normalizedPath}`,
                stateMutations: [],
                logicHazards: [hazardText],
                confidence: 'high',
              },
            };
            danglingNodesAdded.set(danglingId, danglingNode);
            this.allNodes.set(danglingId, danglingNode);
          }

          addEdge({
            source: sourceId,
            target: danglingId,
            kind: edgeKind,
            label: `${consumer.method} ${consumer.normalizedPath}`,
            endpointMeta: {
              method: consumer.method,
              rawPath: consumer.rawPath,
              normalizedPath: consumer.normalizedPath,
              isDangling: true,
              sourceLine: consumer.line,
            },
          });
        }
      }
    }

    // Compute inDegree / outDegree & neighbor lists for deterministic hashing
    const neighborsMap = new Map<string, Set<string>>();
    for (const edge of rawEdges) {
      const src = this.allNodes.get(edge.source);
      const dst = this.allNodes.get(edge.target);
      if (src && dst) {
        src.metrics.outDegree += 1;
        dst.metrics.inDegree += 1;
        if (!neighborsMap.has(src.id)) neighborsMap.set(src.id, new Set());
        if (!neighborsMap.has(dst.id)) neighborsMap.set(dst.id, new Set());
        neighborsMap.get(src.id)!.add(dst.id);
        neighborsMap.get(dst.id)!.add(src.id);
      }
    }

    // Attach 2-phase cross-references & zero-quota deterministic Co-Dev suggestions
    for (const node of this.allNodes.values()) {
      const cr = crossRefsByNode.get(node.id);
      if (
        cr &&
        (cr.calledBy.length > 0 ||
          cr.orchestratedInWorkflow.length > 0 ||
          cr.referencedInComments.length > 0)
      ) {
        node.crossRefs = cr;
      }

      const sym = this.symbolLookup.get(node.id);
      if (!sym) continue;
      if (
        node.kind === 'directory' ||
        node.kind === 'service_boundary' ||
        node.kind === 'file' ||
        node.kind === 'route' ||
        node.kind === 'class' ||
        node.tags?.includes('langgraph_terminal') ||
        node.tags?.includes('component') ||
        node.tags?.includes('hook')
      ) {
        continue;
      }

      const isEntryOrSpecial =
        sym.name === 'main' ||
        sym.name.startsWith('__') ||
        sym.name.startsWith('test_');
      if (isEntryOrSpecial) continue;

      const totalActiveRefs =
        (activeIncomingCount.get(node.id) ?? 0) + node.metrics.inDegree;

      if (totalActiveRefs === 0) {
        const commentRefs = cr?.referencedInComments ?? [];
        const suggestion =
          commentRefs.length > 0
            ? `Commented-out / unreferenced workflow node (${commentRefs
                .slice(0, 3)
                .map((r) => `${r.filePath}:L${r.line}`)
                .join(', ')})`
            : 'Unused symbol: no active calls, workflow bindings, or value references detected.';

        if (!sym.astHazards.includes(suggestion)) {
          sym.astHazards.push(suggestion);
        }
        if (!node.annotation) {
          node.annotation = {
            technicalRole: `${sym.isAsync ? 'Async ' : ''}${node.kind} ${node.label}`,
            dataContract: formatSignatureContract(sym),
            stateMutations: sym.stateMutations.map((m) => `L${m.line}: ${m.target}`),
            logicHazards: [suggestion],
            confidence: 'medium',
          };
        } else if (!node.annotation.logicHazards.includes(suggestion)) {
          node.annotation.logicHazards.push(suggestion);
        }
      }
    }

    // Update node SHA-256 hash = sha256(normalizedASTText + sortedNeighborIds) and merge AI cache
    for (const node of this.allNodes.values()) {
      const sortedNeighbors = Array.from(neighborsMap.get(node.id) ?? []).sort();
      const sym = this.symbolLookup.get(node.id);
      const baseText = sym ? sym.astNormalizedText : node.hash;
      node.hash = sha256(`${baseText}|${sortedNeighbors.join(',')}`);

      const cachedAnn = annotationCache.get(node.hash);
      if (cachedAnn) {
        const astHazards = sym?.astHazards ?? [];
        const mergedHazards = Array.from(
          new Set([...astHazards, ...cachedAnn.logicHazards]),
        );
        node.annotation = {
          ...cachedAnn,
          logicHazards: mergedHazards,
        };
      }
    }

    // Run Tarjan's SCC on file import edges and symbol call/transition edges
    const fileImportEdges = rawEdges.filter((e) => e.kind === 'import');
    const symbolCycleEdges = rawEdges.filter(
      (e) => e.kind === 'call' || e.kind === 'state_transition' || e.kind === 'inherits',
    );

    const fileCycles = findCircularEdgesTarjan(fileImportEdges, (id) => {
      const n = this.allNodes.get(id);
      return n ? n.filePath : id;
    });
    const symbolCycles = findCircularEdgesTarjan(symbolCycleEdges, (id) => {
      const n = this.allNodes.get(id);
      return n ? `${n.filePath}:${n.label}` : id;
    });
    this.totalCycleCount = fileCycles.cycleCount + symbolCycles.cycleCount;
    this.fileCycleChains = fileCycles.cycleChains;
    this.symbolCycleChains = symbolCycles.cycleChains;

    for (const edge of rawEdges) {
      if (fileCycles.circularEdgeIds.has(edge.id) || symbolCycles.circularEdgeIds.has(edge.id)) {
        edge.isCircular = true;
        this.circularNodeIds.add(edge.source);
        this.circularNodeIds.add(edge.target);
      }
    }

    this.allEdges = rawEdges;
    this.onRebuildListener?.();
  }

  public generateAiContextMarkdown(): string {
    const MAX_CHARS = 5200; // < ~1,500 tokens
    const allNodesList = Array.from(this.allNodes.values());
    const symbolNodes = allNodesList.filter(
      (n) =>
        n.kind !== 'directory' &&
        n.kind !== 'service_boundary' &&
        n.kind !== 'file' &&
        !n.tags?.includes('dangling_endpoint') &&
        !n.tags?.includes('langgraph_terminal'),
    );

    const shortLens = (lens: ProjectLens): string => {
      switch (lens) {
        case 'FASTAPI_BACKEND':
          return 'FASTAPI';
        case 'LANGGRAPH_AGENT':
          return 'LANGGRAPH';
        case 'REACT_FRONTEND':
          return 'REACT';
        case 'ANDROID_COMPOSE':
          return 'JETPACK COMPOSE';
        case 'DSA_SINGLE_FILE':
          return 'DSA';
        case 'GENERIC_MODULAR':
        default:
          return 'GENERIC';
      }
    };

    const lines: string[] = [
      '# CodePulse Architecture Context',
      `Primary Lens: \`${this.detectedLens}\` | Files: ${this.files.size} | Symbols: ${symbolNodes.length} | Cycles: ${this.totalCycleCount}`,
      '',
    ];

    // 1. Services & Frameworks
    const serviceNodes = allNodesList
      .filter((n) => n.kind === 'service_boundary')
      .sort((a, b) => a.filePath.localeCompare(b.filePath));
    lines.push('## Services & Frameworks');
    if (serviceNodes.length > 0) {
      for (const svc of serviceNodes) {
        const prefix = `${svc.filePath}/`;
        const fileCount = allNodesList.filter(
          (n) => n.kind === 'file' && n.filePath.startsWith(prefix),
        ).length;
        const symCount = symbolNodes.filter((n) => n.filePath.startsWith(prefix)).length;
        const lenses = [svc.serviceLens, ...(svc.secondaryLenses ?? [])]
          .filter((l): l is ProjectLens => Boolean(l))
          .map(shortLens)
          .join(' + ');
        lines.push(
          `- **${svc.filePath}/** (${lenses || shortLens(this.detectedLens)}): ${fileCount} files, ${symCount} symbols`,
        );
      }
    } else {
      lines.push(
        `- **Workspace** (${shortLens(this.detectedLens)}): ${this.files.size} files, ${symbolNodes.length} symbols`,
      );
    }
    lines.push('');

    // 2. Cross-Service API Contracts
    const endpointEdges = this.allEdges.filter(
      (e) => e.kind === 'api_endpoint' || e.kind === 'ws_channel',
    );
    lines.push('## Cross-Service API Contracts');
    if (endpointEdges.length === 0) {
      lines.push('- None detected');
    } else {
      for (const edge of endpointEdges.slice(0, 25)) {
        const meta = edge.endpointMeta;
        const srcNode = this.allNodes.get(edge.source);
        const dstNode = this.allNodes.get(edge.target);
        const method = meta?.method ?? 'ANY';
        const routePath = meta?.normalizedPath ?? edge.label ?? '';
        const srcLine = meta?.sourceLine ?? srcNode?.startLine ?? 1;
        const srcLoc = srcNode ? `${srcNode.filePath}:${srcLine}` : edge.source;
        const dstLoc = meta?.isDangling
          ? 'DANGLING (no server route)'
          : dstNode
            ? `${dstNode.filePath}:${dstNode.startLine}`
            : edge.target;
        const ambTag =
          meta?.isAmbiguous && meta.candidateTargets && meta.candidateTargets.length > 1
            ? ` [AMBIGUOUS: ${meta.candidateTargets.map((c) => c.filePath).join(', ')}]`
            : '';
        lines.push(`- \`${method} ${routePath}\` : \`${srcLoc}\` -> \`${dstLoc}\`${ambTag}`);
      }
      if (endpointEdges.length > 25) {
        lines.push(`- ... +${endpointEdges.length - 25} more endpoint contracts`);
      }
    }
    lines.push('');

    // 3. LangGraph State Topologies
    const stateEdges = this.allEdges.filter((e) => e.kind === 'state_transition');
    if (stateEdges.length > 0) {
      lines.push('## LangGraph State Topologies');
      const byFile = new Map<string, GraphEdge[]>();
      for (const edge of stateEdges) {
        const srcNode = this.allNodes.get(edge.source);
        const dstNode = this.allNodes.get(edge.target);
        const wfFile = srcNode?.filePath ?? dstNode?.filePath ?? 'workflow';
        const list = byFile.get(wfFile) ?? [];
        list.push(edge);
        byFile.set(wfFile, list);
      }
      for (const [wfFile, wfEdges] of byFile.entries()) {
        const entries = wfEdges
          .filter((e) => {
            const src = this.allNodes.get(e.source);
            return e.label === 'entry' || src?.label === 'START';
          })
          .map((e) => this.allNodes.get(e.target)?.label ?? e.target);
        const transitionStrs = wfEdges
          .filter((e) => {
            const src = this.allNodes.get(e.source);
            return !(e.label === 'entry' && src?.label === 'START');
          })
          .slice(0, 24)
          .map((e) => {
            const s = this.allNodes.get(e.source)?.label ?? e.source;
            const t = this.allNodes.get(e.target)?.label ?? e.target;
            const lbl = e.label && e.label !== 'transition' ? ` --[${e.label}]--> ` : ' -> ';
            return `${s}${lbl}${t}`;
          });
        const entryNote = entries.length > 0 ? ` (entry: ${Array.from(new Set(entries)).join(', ')})` : '';
        lines.push(`- **${wfFile}**${entryNote}: ${transitionStrs.join(' | ')}`);
      }
      lines.push('');
    }

    // 4. Active Dependency Cycles & Complexity Hotspots
    const hotspots = symbolNodes
      .filter((n) => n.metrics.complexity >= 15)
      .sort((a, b) => b.metrics.complexity - a.metrics.complexity)
      .slice(0, 10);

    lines.push('## Dependency Cycles & Complexity Hotspots (CC >= 15)');
    if (this.fileCycleChains.length === 0 && this.symbolCycleChains.length === 0 && hotspots.length === 0) {
      lines.push('- None detected');
    } else {
      for (const chain of this.fileCycleChains.slice(0, 5)) {
        lines.push(`- File cycle: \`${chain.join(' -> ')}\``);
      }
      for (const chain of this.symbolCycleChains.slice(0, 5)) {
        lines.push(`- Symbol cycle: \`${chain.join(' -> ')}\``);
      }
      for (const h of hotspots) {
        lines.push(
          `- Hotspot: \`${h.filePath}:${h.startLine}\` \`${h.label}\` (CC=${h.metrics.complexity}, LOC=${h.metrics.loc})`,
        );
      }
    }
    lines.push('');

    // 5. Dead / Commented-Out Symbols
    const deadSymbols = symbolNodes
      .map((n) => {
        const hazard = n.annotation?.logicHazards.find(
          (h) =>
            h.includes('Commented-out / unreferenced') ||
            h.includes('Unused symbol:'),
        );
        return hazard ? { node: n, hazard } : null;
      })
      .filter((item): item is { node: GraphNode; hazard: string } => item !== null)
      .slice(0, 15);

    lines.push('## Dead / Commented-Out Symbols');
    if (deadSymbols.length === 0) {
      lines.push('- None detected');
    } else {
      for (const { node, hazard } of deadSymbols) {
        lines.push(`- \`${node.filePath}:${node.startLine}\` \`${node.label}\` — ${hazard}`);
      }
    }

    let markdown = lines.join('\n').trim();
    if (markdown.length > MAX_CHARS) {
      const suffix = '\n\n...(truncated to fit 1,500-token budget)';
      markdown = `${markdown.slice(0, MAX_CHARS - suffix.length).trimEnd()}${suffix}`;
    }
    return markdown;
  }

  public getAllNodes(): GraphNode[] {
    return Array.from(this.allNodes.values());
  }

  public getAllEdges(): GraphEdge[] {
    return this.allEdges;
  }

  public getNodeById(nodeId: string): GraphNode | undefined {
    return this.allNodes.get(nodeId);
  }

  public getAmbiguousEndpoints(): AmbiguousEndpointNotice[] {
    return this.ambiguousEndpoints;
  }

  public getNodeContextForAI(nodeId: string): NodeAIContext | undefined {
    const node = this.allNodes.get(nodeId);
    if (!node) return undefined;

    const sym = this.symbolLookup.get(nodeId);
    let sourceSnippet = sym?.sourceSnippet ?? '';
    if (!sourceSnippet && node.kind === 'file') {
      const file = this.files.get(node.filePath);
      if (file) {
        sourceSnippet = file.symbols
          .slice(0, 8)
          .map((s) => `${s.kind} ${s.qualifiedName}(${s.params.join(', ')}) [L${s.startLine}-${s.endLine}]`)
          .join('\n');
      }
    }

    const callerSignatures: string[] = [];
    const calleeSignatures: string[] = [];
    for (const edge of this.allEdges) {
      if (edge.target === nodeId) {
        const callerSym = this.symbolLookup.get(edge.source);
        const callerNode = this.allNodes.get(edge.source);
        if (callerSym) {
          callerSignatures.push(`${callerSym.fileRelPath}:${callerSym.qualifiedName}(${callerSym.params.join(', ')})`);
        } else if (callerNode) {
          callerSignatures.push(`${callerNode.kind}:${callerNode.label}`);
        }
      }
      if (edge.source === nodeId) {
        const calleeSym = this.symbolLookup.get(edge.target);
        const calleeNode = this.allNodes.get(edge.target);
        if (calleeSym) {
          calleeSignatures.push(`${calleeSym.fileRelPath}:${calleeSym.qualifiedName}(${calleeSym.params.join(', ')})`);
        } else if (calleeNode) {
          calleeSignatures.push(`${calleeNode.kind}:${calleeNode.label}`);
        }
      }
    }

    return {
      node,
      sourceSnippet,
      callerSignatures: Array.from(new Set(callerSignatures)).slice(0, 12),
      calleeSignatures: Array.from(new Set(calleeSignatures)).slice(0, 12),
    };
  }

  public findNodeForEditorPosition(
    absOrRelPath: string,
    workspaceRoot: string | undefined,
    line: number,
  ): string | undefined {
    const relPath = workspaceRoot
      ? normalizeRelPath(path.relative(workspaceRoot, absOrRelPath))
      : normalizeRelPath(absOrRelPath);

    const file = this.files.get(relPath);
    if (!file) return undefined;

    // Pick narrowest symbol enclosing line
    let best: ParsedSymbol | undefined;
    for (const sym of file.symbols) {
      if (line >= sym.startLine && line <= sym.endLine) {
        if (
          !best ||
          sym.endLine - sym.startLine < best.endLine - best.startLine
        ) {
          best = sym;
        }
      }
    }
    return best ? best.id : `file:${relPath}`;
  }

  public getSubgraphForZoom(
    zoomLevel: ZoomLevel,
    focusPath?: string,
    depthRange: [number, number] = [0, 3],
    activeLens?: ProjectLens,
    aiStatus?: GraphSnapshot['aiStatus'],
    workspaceName = 'Workspace',
    activeNodeId?: string,
  ): GraphSnapshot {
    const normalizedFocus = focusPath ? normalizeRelPath(focusPath) : undefined;
    const includedIds = new Set<string>();
    const [minDepth, maxDepth] = depthRange;

    const withinDepth = (relPath: string): boolean => {
      const dir = path.posix.dirname(relPath);
      const depth = dir === '.' ? 0 : dir.split('/').filter(Boolean).length;
      return depth >= minDepth && depth <= maxDepth;
    };

    if (zoomLevel === 'L1_SYSTEM') {
      for (const node of this.allNodes.values()) {
        if (node.kind === 'service_boundary') {
          includedIds.add(node.id);
        } else if (node.kind === 'directory') {
          const depth = node.filePath.split('/').filter(Boolean).length;
          if (depth >= Math.max(1, minDepth) && depth <= maxDepth) {
            includedIds.add(node.id);
          }
        } else if (node.kind === 'file') {
          if (withinDepth(node.filePath) || this.files.size <= 4) {
            includedIds.add(node.id);
          }
        } else if (this.detectedLens === 'DSA_SINGLE_FILE' && this.files.size <= 3) {
          includedIds.add(node.id);
        }
      }
    } else if (zoomLevel === 'L2_MODULE') {
      const modulePrefix = this.resolveModulePrefix(normalizedFocus);
      const moduleFiles = new Set<string>();
      for (const node of this.allNodes.values()) {
        const matchesModule =
          !modulePrefix ||
          node.filePath === modulePrefix ||
          node.filePath.startsWith(`${modulePrefix}/`);
        if (
          matchesModule &&
          (node.kind === 'service_boundary' ||
            node.kind === 'directory' ||
            node.kind === 'file' ||
            node.kind === 'route' ||
            node.kind === 'agent_node' ||
            node.kind === 'ui_component' ||
            node.kind === 'class')
        ) {
          includedIds.add(node.id);
          if (node.kind === 'file') {
            moduleFiles.add(node.id);
          }
        }
      }
      // Also include top-level functions inside module files when module has <= 8 files
      if (moduleFiles.size <= 8) {
        for (const node of this.allNodes.values()) {
          if (moduleFiles.has(`file:${node.filePath}`)) {
            includedIds.add(node.id);
          }
        }
      }
      // Include 1-hop external import/call/endpoint neighbor nodes
      for (const edge of this.allEdges) {
        const isEndpointEdge =
          edge.kind === 'api_endpoint' || edge.kind === 'ws_channel';
        if (includedIds.has(edge.source) && !includedIds.has(edge.target)) {
          const targetNode = this.allNodes.get(edge.target);
          if (
            targetNode &&
            (isEndpointEdge ||
              targetNode.kind === 'file' ||
              targetNode.kind === 'route')
          ) {
            includedIds.add(targetNode.id);
          }
        }
        if (includedIds.has(edge.target) && !includedIds.has(edge.source)) {
          const sourceNode = this.allNodes.get(edge.source);
          if (
            sourceNode &&
            (isEndpointEdge ||
              sourceNode.kind === 'file' ||
              sourceNode.kind === 'route')
          ) {
            includedIds.add(sourceNode.id);
          }
        }
      }
    } else if (zoomLevel === 'L3_FILE') {
      const targetFile = this.resolveFocusFile(normalizedFocus);
      if (targetFile) {
        includedIds.add(`file:${targetFile}`);
        for (const node of this.allNodes.values()) {
          if (
            (node.filePath === targetFile && node.kind !== 'directory') ||
            node.crossRefs?.orchestratedInWorkflow.some((r) => r.filePath === targetFile)
          ) {
            includedIds.add(node.id);
          }
        }
        // Include 1-hop external connected symbols/files
        const snapshotBase = new Set(includedIds);
        for (const edge of this.allEdges) {
          if (snapshotBase.has(edge.source)) {
            includedIds.add(edge.target);
          }
          if (snapshotBase.has(edge.target)) {
            includedIds.add(edge.source);
          }
        }
      }
    } else {
      // L4_INTRA_FILE: strictly internal flow of a single file
      const targetFile = this.resolveFocusFile(normalizedFocus);
      if (targetFile) {
        includedIds.add(`file:${targetFile}`);
        for (const node of this.allNodes.values()) {
          if (node.filePath === targetFile && node.kind !== 'directory') {
            includedIds.add(node.id);
          }
        }
      }
    }

    // Ensure every included node's ancestor directory/file (if in includedIds) or clear dangling parentId
    const rawFilteredNodes: GraphNode[] = [];
    for (const id of includedIds) {
      const node = this.allNodes.get(id);
      if (!node) continue;
      rawFilteredNodes.push({
        ...node,
        parentId: node.parentId && includedIds.has(node.parentId) ? node.parentId : undefined,
      });
    }

    const nodeSet = new Set(rawFilteredNodes.map((n) => n.id));
    const filteredEdges = this.allEdges.filter(
      (e) => nodeSet.has(e.source) && nodeSet.has(e.target),
    );

    // At L1_SYSTEM, map api_endpoint / ws_channel edges up to their nearest visible ancestor
    // (e.g., file -> file, or directory/service_boundary -> directory/service_boundary)
    // and deduplicate by (visibleSource, visibleTarget, normalizedPath, method).
    if (zoomLevel === 'L1_SYSTEM') {
      const resolveVisibleAncestor = (nodeId: string): string | undefined => {
        let cur = this.allNodes.get(nodeId);
        while (cur) {
          if (nodeSet.has(cur.id)) {
            return cur.id;
          }
          cur = cur.parentId ? this.allNodes.get(cur.parentId) : undefined;
        }
        return undefined;
      };

      const seenRollupKeys = new Set<string>();

      for (const edge of this.allEdges) {
        if (edge.kind !== 'api_endpoint' && edge.kind !== 'ws_channel') continue;
        if (nodeSet.has(edge.source) && nodeSet.has(edge.target)) continue;

        const visibleSource = resolveVisibleAncestor(edge.source);
        let visibleTarget = resolveVisibleAncestor(edge.target);

        // Never drop dangling endpoint targets when no backend container exists
        if (!visibleTarget && edge.endpointMeta?.isDangling) {
          const danglingNode = this.allNodes.get(edge.target);
          if (danglingNode) {
            rawFilteredNodes.push({
              ...danglingNode,
              parentId:
                danglingNode.parentId && nodeSet.has(danglingNode.parentId)
                  ? danglingNode.parentId
                  : undefined,
            });
            nodeSet.add(danglingNode.id);
            visibleTarget = danglingNode.id;
          }
        }

        if (!visibleSource || !visibleTarget || visibleSource === visibleTarget) {
          continue;
        }

        const method = edge.endpointMeta?.method ?? 'ANY';
        const normalizedPath = edge.endpointMeta?.normalizedPath ?? edge.label ?? '/';
        const isDangling = Boolean(edge.endpointMeta?.isDangling);
        const isAmbiguous = Boolean(edge.endpointMeta?.isAmbiguous);
        const dedupKey = `${edge.kind}:${visibleSource}->${visibleTarget}:${method}:${normalizedPath}:${isDangling}:${isAmbiguous}`;
        if (seenRollupKeys.has(dedupKey)) {
          continue;
        }
        seenRollupKeys.add(dedupKey);

        filteredEdges.push({
          id: `rollup:${dedupKey}`,
          source: visibleSource,
          target: visibleTarget,
          kind: edge.kind,
          label: edge.label ?? `${method} ${normalizedPath}`,
          endpointMeta: edge.endpointMeta
            ? { ...edge.endpointMeta }
            : {
                method,
                rawPath: normalizedPath,
                normalizedPath,
                isDangling,
              },
        });
      }
    }

    const totalHazards = Array.from(this.allNodes.values()).reduce(
      (sum, n) => sum + (n.annotation?.logicHazards.length ?? 0),
      0,
    );

    return {
      workspaceName,
      zoomLevel,
      detectedLens: this.detectedLens,
      activeLens: activeLens ?? this.detectedLens,
      focusPath: normalizedFocus,
      depthRange,
      maxDepth: this.maxDepth,
      nodes: rawFilteredNodes,
      edges: filteredEdges,
      circularNodeIds: Array.from(this.circularNodeIds).filter((id) => nodeSet.has(id)),
      activeNodeId: activeNodeId && nodeSet.has(activeNodeId) ? activeNodeId : undefined,
      aiStatus: aiStatus ?? {
        enabled: false,
        model: 'gemini-3.5-flash-lite',
        pendingCount: 0,
        cachedCount: 0,
      },
      stats: {
        totalFiles: this.files.size,
        totalSymbols: this.symbolLookup.size,
        totalHazards,
        cycleCount: this.totalCycleCount,
      },
    };
  }

  private resolveModulePrefix(focusPath?: string): string | undefined {
    if (!focusPath) {
      return undefined;
    }
    if (this.files.has(focusPath)) {
      const dir = path.posix.dirname(focusPath);
      return dir === '.' ? undefined : dir;
    }
    return focusPath;
  }

  private resolveFocusFile(focusPath?: string): string | undefined {
    if (focusPath && this.files.has(focusPath)) {
      return focusPath;
    }
    if (focusPath) {
      const prefix = `${focusPath}/`;
      for (const rel of this.files.keys()) {
        if (rel.startsWith(prefix)) {
          return rel;
        }
      }
    }
    const first = this.files.keys().next();
    return first.done ? undefined : first.value;
  }

  private resolveImportPath(fromRelPath: string, rawSpecifier: string): string | undefined {
    const fromDir = path.posix.dirname(fromRelPath);

    // Relative JS/TS import: ./foo, ../bar
    if (rawSpecifier.startsWith('./') || rawSpecifier.startsWith('../')) {
      const base = path.posix.normalize(path.posix.join(fromDir, rawSpecifier));
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.jsx`,
        `${base}.py`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
        `${base}/index.js`,
        `${base}/__init__.py`,
      ];
      for (const c of candidates) {
        if (this.files.has(c)) return c;
      }
      return undefined;
    }

    // Relative Python import: .models or ..utils.auth
    if (rawSpecifier.startsWith('.')) {
      const dotMatch = /^(\.+)(.*)$/.exec(rawSpecifier);
      if (!dotMatch) return undefined;
      const dots = dotMatch[1].length;
      const remainder = dotMatch[2].replace(/\./g, '/');
      let targetDir = fromDir;
      for (let i = 1; i < dots; i++) {
        targetDir = path.posix.dirname(targetDir);
      }
      const joined = remainder
        ? path.posix.normalize(path.posix.join(targetDir, remainder))
        : targetDir;
      const candidates = [`${joined}.py`, `${joined}/__init__.py`];
      for (const c of candidates) {
        if (this.files.has(c)) return c;
      }
      return undefined;
    }

    // Absolute Python dotted module or TS path alias (@/...) fallback
    const slashPath = rawSpecifier.replace(/\./g, '/');
    const aliasRemainder = rawSpecifier.startsWith('@/')
      ? rawSpecifier.slice(2)
      : rawSpecifier.startsWith('~/')
        ? rawSpecifier.slice(2)
        : undefined;
    const fromTop = fromRelPath.includes('/') ? fromRelPath.split('/')[0] : '';

    const candidates = [
      `${slashPath}.py`,
      `${slashPath}/__init__.py`,
      `src/${slashPath}.py`,
      `src/${slashPath}/__init__.py`,
      `${rawSpecifier}.ts`,
      `${rawSpecifier}.tsx`,
      `src/${rawSpecifier}.ts`,
      `src/${rawSpecifier}.tsx`,
      ...(aliasRemainder
        ? [
            `${aliasRemainder}.ts`,
            `${aliasRemainder}.tsx`,
            `${aliasRemainder}.js`,
            `src/${aliasRemainder}.ts`,
            `src/${aliasRemainder}.tsx`,
            ...(fromTop
              ? [
                  `${fromTop}/${aliasRemainder}.ts`,
                  `${fromTop}/${aliasRemainder}.tsx`,
                  `${fromTop}/src/${aliasRemainder}.ts`,
                  `${fromTop}/src/${aliasRemainder}.tsx`,
                ]
              : []),
          ]
        : []),
    ];
    for (const c of candidates) {
      if (this.files.has(c)) return c;
    }
    return undefined;
  }

  private findUniqueInFiles(
    name: string,
    candidateFiles: Set<string>,
    symbolsByFile: Map<string, ParsedSymbol[]>,
  ): string | undefined {
    for (const rel of candidateFiles) {
      const found = symbolsByFile.get(rel)?.find((s) => s.name === name);
      if (found) return found.id;
    }
    return undefined;
  }

  private resolveCallTarget(
    caller: ParsedSymbol,
    calleeName: string,
    receiver: string | undefined,
    localSymbols: ParsedSymbol[],
    bindings: Map<string, string>,
    importedFiles: Set<string>,
    symbolsByFile: Map<string, ParsedSymbol[]>,
    symbolsByName: Map<string, Array<ParsedSymbol & { fileRelPath: string }>>,
  ): string | undefined {
    if (receiver === 'self' || receiver === 'this') {
      const ownerPrefix = caller.qualifiedName.includes('.')
        ? caller.qualifiedName.split('.')[0]
        : '';
      const methodMatch = localSymbols.find(
        (s) =>
          s.name === calleeName &&
          (ownerPrefix ? s.qualifiedName === `${ownerPrefix}.${calleeName}` : true),
      );
      if (methodMatch) return methodMatch.id;
    }

    // Check explicit imported symbol binding
    const directBinding = bindings.get(calleeName);
    if (directBinding) return directBinding;

    // Check receiver as imported module/class
    if (receiver) {
      const receiverClassMatch = localSymbols.find(
        (s) => s.qualifiedName === `${receiver}.${calleeName}`,
      );
      if (receiverClassMatch) return receiverClassMatch.id;
    }

    // Local file symbol match
    const localMatch = localSymbols.find((s) => s.name === calleeName);
    if (localMatch) return localMatch.id;

    // Imported file symbol match
    const importedMatch = this.findUniqueInFiles(calleeName, importedFiles, symbolsByFile);
    if (importedMatch) return importedMatch;

    // Global unique symbol match across workspace (only if unambiguous)
    const globalMatches = symbolsByName.get(calleeName);
    if (globalMatches && globalMatches.length === 1) {
      return globalMatches[0].id;
    }
    return undefined;
  }
}

function formatSignatureContract(sym: ParsedSymbol): string {
  const params = sym.params.join(', ');
  const ret = sym.returnType ? ` -> ${sym.returnType}` : '';
  return `${sym.isAsync ? 'async ' : ''}${sym.name}(${params})${ret}`;
}

function findCircularEdgesTarjan(
  edges: GraphEdge[],
  formatNodeLabel: (id: string) => string = (id) => id,
): {
  circularEdgeIds: Set<string>;
  cycleCount: number;
  cycleChains: string[][];
} {
  const adj = new Map<string, Array<{ target: string; edgeId: string }>>();
  const nodes = new Set<string>();

  for (const e of edges) {
    nodes.add(e.source);
    nodes.add(e.target);
    const list = adj.get(e.source) ?? [];
    list.push({ target: e.target, edgeId: e.id });
    adj.set(e.source, list);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: Array<Set<string>> = [];

  const strongConnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const { target: w } of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component = new Set<string>();
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.add(w);
      } while (w !== v);
      sccs.push(component);
    }
  };

  for (const n of nodes) {
    if (!indices.has(n)) {
      strongConnect(n);
    }
  }

  const findCycleChain = (comp: Set<string>): string[] => {
    const start = Array.from(comp)[0];
    const pathIds: string[] = [start];
    const inPath = new Map<string, number>([[start, 0]]);
    const visited = new Set<string>();

    const dfs = (curr: string): string[] | null => {
      visited.add(curr);
      for (const { target } of adj.get(curr) ?? []) {
        if (!comp.has(target)) continue;
        if (inPath.has(target)) {
          const loopIdx = inPath.get(target)!;
          return [...pathIds.slice(loopIdx), target];
        }
        if (!visited.has(target)) {
          inPath.set(target, pathIds.length);
          pathIds.push(target);
          const found = dfs(target);
          if (found) return found;
          pathIds.pop();
          inPath.delete(target);
        }
      }
      return null;
    };

    const chain = dfs(start);
    if (chain && chain.length >= 2) {
      return chain.map(formatNodeLabel);
    }
    const labels = Array.from(comp).map(formatNodeLabel);
    return [...labels, labels[0]];
  };

  const circularEdgeIds = new Set<string>();
  const cycleChains: string[][] = [];
  let cycleCount = 0;

  for (const comp of sccs) {
    if (comp.size > 1) {
      cycleCount += 1;
      cycleChains.push(findCycleChain(comp));
      for (const e of edges) {
        if (comp.has(e.source) && comp.has(e.target)) {
          circularEdgeIds.add(e.id);
        }
      }
    }
  }

  return { circularEdgeIds, cycleCount, cycleChains };
}

function joinUrlPrefix(prefix: string, subPath: string): string {
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const combined = `${cleanPrefix}${cleanSub}`.replace(/\/+/g, '/').replace(/\/+$/, '');
  return combined || '/';
}

function isSegmentPostfixMatch(pathA: string, pathB: string): boolean {
  if (!pathA || !pathB || pathA === '/' || pathB === '/') {
    return false;
  }
  if (pathA === pathB) return true;
  // Both start with '/', so endsWith checks exact segment boundary
  return pathA.endsWith(pathB) || pathB.endsWith(pathA);
}
