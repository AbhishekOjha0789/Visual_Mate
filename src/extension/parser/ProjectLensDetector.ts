import * as fs from 'fs';
import * as path from 'path';
import { ProjectLens } from '../../shared/protocol';
import { normalizeRelPath, ParsedCall, ParsedFileResult } from './TreeSitterEngine';

export interface LangGraphTopology {
  nodeAliases: Map<string, string>; // graph node name -> symbol name
  edges: Array<{
    fromNode: string;
    toNode: string;
    label?: string;
    sourceFile: string;
    line: number;
  }>;
  conditionalRouters: Array<{
    fromNode: string;
    routerFn: string;
    sourceFile: string;
    line: number;
  }>;
}

export interface LensDetectionResult {
  lens: ProjectLens;
  secondaryLenses: ProjectLens[];
  serviceLenses: Map<string, ProjectLens>;
  serviceSecondaryLenses: Map<string, ProjectLens[]>;
  configBasePaths: string[];
  langGraph: LangGraphTopology;
  unauthenticatedRoutes: Set<string>; // symbolId
  reactApiBoundarySymbols: Set<string>; // symbolId
}

const SERVICE_MARKERS = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Dockerfile',
  'build.gradle',
  'build.gradle.kts',
  'AndroidManifest.xml',
];
const CONFIG_URL_FILES = ['.env', '.env.example', 'config.json', 'config.example.json'];
const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.vscode',
]);

export class ProjectLensDetector {
  public async detect(
    workspaceRoot: string | undefined,
    files: ParsedFileResult[],
    totalStandaloneCodeFiles?: number,
  ): Promise<LensDetectionResult> {
    const rootManifestText = workspaceRoot
      ? await this.readMarkersInDir(workspaceRoot)
      : '';

    const langGraph = this.extractLangGraphTopology(files);
    const rootClassified = this.classifyLenses(
      rootManifestText,
      files,
      langGraph,
      totalStandaloneCodeFiles,
    );
    const lens = rootClassified.primary;
    const secondaryLenses = rootClassified.secondary;

    const serviceLenses = new Map<string, ProjectLens>();
    const serviceSecondaryLenses = new Map<string, ProjectLens[]>();
    const configBasePaths = workspaceRoot
      ? await this.scanConfigBasePaths(workspaceRoot, 2)
      : [];

    if (workspaceRoot) {
      const markerDirs = await this.findServiceMarkerDirs(workspaceRoot, 2);
      for (const relDir of markerDirs) {
        const absDir = path.join(workspaceRoot, relDir);
        const dirManifest = await this.readMarkersInDir(absDir);
        const prefix = `${relDir}/`;
        const dirFiles = files.filter((f) => f.relPath.startsWith(prefix));
        const dirLg = this.extractLangGraphTopology(dirFiles);
        const dirClassified = this.classifyLenses(
          dirManifest,
          dirFiles,
          dirLg,
          dirFiles.length,
        );
        serviceLenses.set(relDir, dirClassified.primary);
        if (dirClassified.secondary.length > 0) {
          serviceSecondaryLenses.set(relDir, dirClassified.secondary);
        }
      }
    }

    // Fallback: if no nested marker directories were found, infer distinct top-level service dirs if >= 2 frameworks coexist
    if (serviceLenses.size === 0) {
      const topGroups = new Map<string, ParsedFileResult[]>();
      for (const f of files) {
        const slash = f.relPath.indexOf('/');
        if (slash === -1) continue;
        const topDir = f.relPath.slice(0, slash);
        const list = topGroups.get(topDir) ?? [];
        list.push(f);
        topGroups.set(topDir, list);
      }

      if (topGroups.size >= 2) {
        const candidateLenses = new Map<string, { primary: ProjectLens; secondary: ProjectLens[] }>();
        const distinctNonGeneric = new Set<ProjectLens>();
        for (const [topDir, dirFiles] of topGroups.entries()) {
          const dirLg = this.extractLangGraphTopology(dirFiles);
          const dirClassified = this.classifyLenses('', dirFiles, dirLg, dirFiles.length);
          candidateLenses.set(topDir, dirClassified);
          if (dirClassified.primary !== 'GENERIC_MODULAR') {
            distinctNonGeneric.add(dirClassified.primary);
          }
          for (const sec of dirClassified.secondary) {
            distinctNonGeneric.add(sec);
          }
        }
        if (distinctNonGeneric.size >= 2) {
          for (const [dir, dirClassified] of candidateLenses.entries()) {
            serviceLenses.set(dir, dirClassified.primary);
            if (dirClassified.secondary.length > 0) {
              serviceSecondaryLenses.set(dir, dirClassified.secondary);
            }
          }
        }
      }
    }

    const unauthenticatedRoutes = new Set<string>();
    const reactApiBoundarySymbols = new Set<string>();

    for (const file of files) {
      const fileHasGlobalAuthRouter = file.topLevelCalls.some(
        (c) =>
          c.calleeName === 'APIRouter' &&
          c.argsPreview.some((a) => /dependencies.*Depends/i.test(a)),
      );
      for (const sym of file.symbols) {
        if (sym.kind === 'route') {
          const hasAuthDep =
            fileHasGlobalAuthRouter ||
            sym.params.some((p) =>
              /(?:Depends|Security)\s*\(.*(?:auth|user|token|bearer|perm|key|session)/i.test(p),
            ) ||
            sym.decorators.some((d) => /Depends\(|Security\(/.test(d));
          if (!hasAuthDep && sym.astHazards.some((h) => h.includes('Depends()'))) {
            unauthenticatedRoutes.add(sym.id);
          }
        }
        if (sym.tags.includes('api_boundary')) {
          reactApiBoundarySymbols.add(sym.id);
        }
      }
    }

    return {
      lens,
      secondaryLenses,
      serviceLenses,
      serviceSecondaryLenses,
      configBasePaths,
      langGraph,
      unauthenticatedRoutes,
      reactApiBoundarySymbols,
    };
  }

  private classifyLenses(
    manifestText: string,
    files: ParsedFileResult[],
    langGraph: LangGraphTopology,
    totalStandaloneCodeFiles?: number,
  ): { primary: ProjectLens; secondary: ProjectLens[] } {
    const lowerManifest = manifestText.toLowerCase();

    const allImports = files.flatMap((f) =>
      f.imports.map((i) => i.rawSpecifier.toLowerCase()),
    );
    const allCalls = files.flatMap((f) => [
      ...f.topLevelCalls,
      ...f.symbols.flatMap((s) => s.calls),
    ]);
    const allDecorators = files.flatMap((f) => f.symbols.flatMap((s) => s.decorators));
    const allSuperclasses = files.flatMap((f) => f.symbols.flatMap((s) => s.superclasses));

    const hasLangGraph =
      lowerManifest.includes('langgraph') ||
      allImports.some((imp) => imp.includes('langgraph')) ||
      allCalls.some(
        (c) =>
          c.calleeName === 'StateGraph' || c.calleeName === 'add_conditional_edges',
      ) ||
      langGraph.edges.length > 0 ||
      langGraph.nodeAliases.size > 0;

    const hasFastApi =
      lowerManifest.includes('fastapi') ||
      allImports.some((imp) => imp === 'fastapi' || imp.startsWith('fastapi.')) ||
      allCalls.some(
        (c) => c.calleeName === 'FastAPI' || c.calleeName === 'APIRouter',
      ) ||
      files.some(
        (f) => f.language === 'python' && f.endpointProducers.length > 0,
      ) ||
      (allDecorators.some((d) =>
        /@(?:app|router)\.(?:get|post|put|patch|delete|websocket)/.test(d),
      ) &&
        (allSuperclasses.some((s) => s.includes('BaseModel')) ||
          allCalls.some((c) => c.calleeName === 'Depends')));

    const hasReact =
      lowerManifest.includes('"react"') ||
      lowerManifest.includes("'react'") ||
      allImports.some((imp) => imp === 'react' || imp.startsWith('react/')) ||
      files.some((f) => f.language === 'tsx' || f.relPath.endsWith('.jsx')) ||
      files.some((f) =>
        f.symbols.some((s) => s.isHook || s.tags.includes('component')),
      );

    const hasAndroidCompose =
      lowerManifest.includes('androidx.compose') ||
      (lowerManifest.includes('compose') &&
        (lowerManifest.includes('android') ||
          files.some((f) => f.language === 'kotlin'))) ||
      allImports.some((imp) => imp.includes('androidx.compose')) ||
      allDecorators.some((d) => d.startsWith('@Composable')) ||
      files.some((f) =>
        f.symbols.some((s) => s.isComposable || s.kind === 'ui_component'),
      );

    const detected: ProjectLens[] = [];
    if (hasFastApi) detected.push('FASTAPI_BACKEND');
    if (hasLangGraph) detected.push('LANGGRAPH_AGENT');
    if (hasReact) detected.push('REACT_FRONTEND');
    if (hasAndroidCompose) detected.push('ANDROID_COMPOSE');

    if (detected.length > 0) {
      return {
        primary: detected[0],
        secondary: detected.slice(1),
      };
    }

    const hasOtherWebOrAgentFramework =
      hasAndroidCompose ||
      lowerManifest.includes('express') ||
      lowerManifest.includes('next') ||
      lowerManifest.includes('django') ||
      lowerManifest.includes('flask') ||
      allImports.some((imp) =>
        ['express', 'next', 'django', 'flask', 'fastify', 'nestjs'].some((fw) =>
          imp.includes(fw),
        ),
      );

    const fileCount = totalStandaloneCodeFiles ?? files.length;
    const hasEndpointActivity = files.some(
      (f) => f.endpointConsumers.length > 0 || f.endpointProducers.length > 0,
    );
    const hasAlgorithmicPatterns = files.some((f) =>
      f.symbols.some(
        (s) => s.tags.includes('recursive') || s.complexity >= 3,
      ),
    );

    if (
      !hasOtherWebOrAgentFramework &&
      !hasEndpointActivity &&
      fileCount > 0 &&
      fileCount <= 3 &&
      hasAlgorithmicPatterns
    ) {
      return { primary: 'DSA_SINGLE_FILE', secondary: [] };
    }
    return { primary: 'GENERIC_MODULAR', secondary: [] };
  }

  private async findServiceMarkerDirs(
    workspaceRoot: string,
    maxDepth: number,
  ): Promise<string[]> {
    const found: string[] = [];

    const walk = async (absDir: string, relDir: string, depth: number): Promise<void> => {
      if (depth > maxDepth) return;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      if (depth >= 1) {
        const hasMarker = entries.some(
          (e) => e.isFile() && SERVICE_MARKERS.includes(e.name),
        );
        if (hasMarker) {
          found.push(normalizeRelPath(relDir));
        }
      }

      if (depth === maxDepth) return;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (SKIP_SCAN_DIRS.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        await walk(path.join(absDir, entry.name), nextRel, depth + 1);
      }
    };

    await walk(workspaceRoot, '', 0);
    return found;
  }

  private async scanConfigBasePaths(
    workspaceRoot: string,
    maxDepth: number,
  ): Promise<string[]> {
    const basePaths = new Set<string>();
    const urlRegex = /(?:https?|wss?):\/\/[^/\s"'`,;]+(\/[^\s"'`,;?#]*)/gi;

    const extractFromFile = async (filePath: string): Promise<void> => {
      try {
        if (!fs.existsSync(filePath)) return;
        const text = await fs.promises.readFile(filePath, 'utf8');
        let match: RegExpExecArray | null;
        while ((match = urlRegex.exec(text)) !== null) {
          const rawPath = match[1].replace(/\/+$/, '');
          if (rawPath && rawPath !== '/') {
            basePaths.add(rawPath);
          }
        }
      } catch {
        // Ignore unreadable config/env files
      }
    };

    const walk = async (absDir: string, depth: number): Promise<void> => {
      if (depth > maxDepth) return;
      for (const fileName of CONFIG_URL_FILES) {
        await extractFromFile(path.join(absDir, fileName));
      }
      if (depth === maxDepth) return;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (SKIP_SCAN_DIRS.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }
        await walk(path.join(absDir, entry.name), depth + 1);
      }
    };

    await walk(workspaceRoot, 0);
    return Array.from(basePaths);
  }

  private async readMarkersInDir(dirPath: string): Promise<string> {
    const parts: string[] = [];
    for (const file of SERVICE_MARKERS) {
      const fullPath = path.join(dirPath, file);
      try {
        if (fs.existsSync(fullPath)) {
          parts.push(await fs.promises.readFile(fullPath, 'utf8'));
        }
      } catch {
        // Ignore unreadable marker files
      }
    }
    return parts.join('\n');
  }

  private extractLangGraphTopology(files: ParsedFileResult[]): LangGraphTopology {
    const nodeAliases = new Map<string, string>();
    const edges: LangGraphTopology['edges'] = [];
    const conditionalRouters: LangGraphTopology['conditionalRouters'] = [];

    const processCalls = (calls: ParsedCall[], relPath: string): void => {
      for (const call of calls) {
        if (call.calleeName === 'add_node' && call.argsPreview.length >= 1) {
          if (call.argsPreview.length >= 2) {
            const nodeKey = cleanArgLiteral(call.argsPreview[0]);
            const fnRef = cleanIdentifier(call.argsPreview[1]);
            if (nodeKey && fnRef) {
              nodeAliases.set(nodeKey, fnRef);
            }
          } else {
            const fnRef = cleanIdentifier(call.argsPreview[0]);
            if (fnRef) {
              nodeAliases.set(fnRef, fnRef);
            }
          }
        } else if (call.calleeName === 'add_edge' && call.argsPreview.length >= 2) {
          const fromNode = cleanArgLiteral(call.argsPreview[0]);
          const toNode = cleanArgLiteral(call.argsPreview[1]);
          if (fromNode && toNode) {
            edges.push({
              fromNode,
              toNode,
              sourceFile: relPath,
              line: call.line,
            });
          }
        } else if (call.calleeName === 'set_entry_point' && call.argsPreview.length >= 1) {
          const entryNode = cleanArgLiteral(call.argsPreview[0]);
          if (entryNode) {
            edges.push({
              fromNode: 'START',
              toNode: entryNode,
              label: 'entry',
              sourceFile: relPath,
              line: call.line,
            });
          }
        } else if (call.calleeName === 'set_finish_point' && call.argsPreview.length >= 1) {
          const finishNode = cleanArgLiteral(call.argsPreview[0]);
          if (finishNode) {
            edges.push({
              fromNode: finishNode,
              toNode: 'END',
              label: 'finish',
              sourceFile: relPath,
              line: call.line,
            });
          }
        } else if (
          call.calleeName === 'add_conditional_edges' &&
          call.argsPreview.length >= 2
        ) {
          const fromNode = cleanArgLiteral(call.argsPreview[0]);
          const routerFn = cleanIdentifier(call.argsPreview[1]);
          if (fromNode && routerFn) {
            conditionalRouters.push({
              fromNode,
              routerFn,
              sourceFile: relPath,
              line: call.line,
            });
          }
          if (call.argsPreview.length >= 3) {
            const mapText = call.argsPreview.slice(2).join(', ');
            const pairRegex = /['"]([^'"]+)['"]\s*:\s*(['"]?[\w.-]+['"]?)/g;
            let match: RegExpExecArray | null;
            while ((match = pairRegex.exec(mapText)) !== null) {
              const condLabel = match[1];
              const targetNode = cleanArgLiteral(match[2]);
              if (fromNode && targetNode) {
                edges.push({
                  fromNode,
                  toNode: targetNode,
                  label: condLabel,
                  sourceFile: relPath,
                  line: call.line,
                });
              }
            }
          }
        }
      }
    };

    for (const file of files) {
      if (file.workflowWirings && file.workflowWirings.length > 0) {
        for (const w of file.workflowWirings) {
          if (w.kind === 'add_node' && w.nodeKey) {
            const preferred =
              w.handlerIdentifiers?.find((id) => id === w.nodeKey) ??
              w.handlerIdentifiers?.find(
                (id) => !(w.wrapperCallees ?? []).includes(id),
              ) ??
              w.handlerIdentifiers?.[0] ??
              w.nodeKey;
            nodeAliases.set(w.nodeKey, preferred);
          } else if (
            (w.kind === 'add_edge' ||
              w.kind === 'set_entry_point' ||
              w.kind === 'set_finish_point') &&
            w.fromKey &&
            w.toKey
          ) {
            edges.push({
              fromNode: w.fromKey,
              toNode: w.toKey,
              label:
                w.kind === 'set_entry_point'
                  ? 'entry'
                  : w.kind === 'set_finish_point'
                    ? 'finish'
                    : undefined,
              sourceFile: file.relPath,
              line: w.line,
            });
          } else if (w.kind === 'add_conditional_edges' && w.fromKey) {
            const routerFn = w.routerIdentifiers?.[0];
            if (routerFn) {
              conditionalRouters.push({
                fromNode: w.fromKey,
                routerFn,
                sourceFile: file.relPath,
                line: w.line,
              });
            }
            for (const branch of w.conditionalMap ?? []) {
              edges.push({
                fromNode: w.fromKey,
                toNode: branch.targetKey,
                label: routerFn
                  ? `${routerFn}: ${branch.condition}`
                  : branch.condition,
                sourceFile: file.relPath,
                line: w.line,
              });
            }
          }
        }
      } else {
        processCalls(file.topLevelCalls, file.relPath);
        for (const sym of file.symbols) {
          processCalls(sym.calls, file.relPath);
        }
      }
    }

    return { nodeAliases, edges, conditionalRouters };
  }
}

function cleanArgLiteral(raw: string): string {
  const trimmed = raw.trim();
  const eqIdx = trimmed.indexOf('=');
  const val = eqIdx !== -1 && !trimmed.startsWith('{') ? trimmed.slice(eqIdx + 1).trim() : trimmed;
  return val.replace(/^['"`]|['"`]$/g, '');
}

function cleanIdentifier(raw: string): string {
  const cleaned = cleanArgLiteral(raw);
  const dotIdx = cleaned.lastIndexOf('.');
  return dotIdx !== -1 ? cleaned.slice(dotIdx + 1) : cleaned;
}
