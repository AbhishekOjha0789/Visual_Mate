import * as crypto from 'crypto';
import * as path from 'path';
import Parser from 'web-tree-sitter';
import { HttpMethod } from '../../shared/protocol';

export type SupportedLanguage = 'python' | 'typescript' | 'tsx' | 'javascript' | 'kotlin';

export interface ParsedImport {
  rawSpecifier: string;
  importedNames: string[];
  isTypeOnly: boolean;
  line: number;
}

export interface ParsedCall {
  calleeName: string;
  receiver?: string;
  argsPreview: string[];
  line: number;
}

export interface ParsedMutation {
  target: string;
  kind: 'assign' | 'state_set' | 'db_write' | 'emit';
  line: number;
}

export interface ParsedDataFlow {
  fromVar: string;
  toTarget: string;
  line: number;
}

export interface ParsedSymbol {
  id: string;
  kind: 'class' | 'function' | 'route' | 'agent_node' | 'ui_component';
  name: string;
  qualifiedName: string;
  parentSymbolId?: string;
  superclasses: string[];
  startLine: number;
  endLine: number;
  decorators: string[];
  isAsync: boolean;
  isHook: boolean;
  isComposable?: boolean;
  params: string[];
  returnType?: string;
  complexity: number;
  calls: ParsedCall[];
  stateMutations: ParsedMutation[];
  dataFlowRefs: ParsedDataFlow[];
  astNormalizedText: string;
  contentHash: string;
  sourceSnippet: string;
  tags: string[];
  astHazards: string[];
}

export interface ParsedEndpointProducer {
  symbolId: string;
  routerVar?: string;
  method: HttpMethod;
  rawPath: string;
  normalizedPath: string;
  requestSchema?: string;
  responseSchema?: string;
  line: number;
}

export interface ParsedEndpointConsumer {
  symbolId?: string;
  method: HttpMethod;
  rawPath: string;
  normalizedPath: string;
  isRelativeOrInternal: boolean;
  line: number;
}

export interface ParsedRouterMount {
  routerRef: string;
  prefix: string;
  line: number;
}

export interface ParsedApiWrapper {
  symbolId: string;
  name: string;
  basePrefix: string;
  transport: 'fetch' | 'axios';
  line: number;
}

export interface ParsedWrapperCall {
  symbolId?: string;
  calleeName: string;
  receiver?: string;
  argExpr: string;
  method: HttpMethod;
  line: number;
}

export interface ParsedWorkflowWiring {
  kind:
    | 'add_node'
    | 'add_edge'
    | 'add_conditional_edges'
    | 'set_entry_point'
    | 'set_finish_point';
  enclosingSymbolId?: string;
  line: number;
  nodeKey?: string;
  wrapperCallees?: string[];
  handlerIdentifiers?: string[];
  fromKey?: string;
  toKey?: string;
  routerIdentifiers?: string[];
  conditionalMap?: Array<{ condition: string; targetKey: string }>;
}

export interface RawComment {
  text: string;
  line: number;
}

export interface RawIdentifierRef {
  name: string;
  enclosingSymbolId?: string;
  isCallTarget: boolean;
  receiver?: string;
  line: number;
  isInsideWorkflowWiring?: boolean;
}

export interface RawStringLiteralRef {
  rawText: string;
  enclosingSymbolId?: string;
  line: number;
}

export type CatalogEntryKind =
  | 'function'
  | 'method'
  | 'class'
  | 'constant'
  | 'route'
  | 'workflow_key'
  | 'ui_component';

export interface CatalogSymbolEntry {
  symbolId: string;
  name: string;
  qualifiedName: string;
  filePath: string;
  line: number;
  kind: CatalogEntryKind;
  normalizedPath?: string;
}

export interface GlobalSymbolCatalog {
  entries: CatalogSymbolEntry[];
  byName: Map<string, CatalogSymbolEntry[]>;
  byId: Map<string, CatalogSymbolEntry>;
  byRoutePath: Map<string, CatalogSymbolEntry[]>;
  workflowKeys: Map<string, CatalogSymbolEntry[]>;
}

export type OccurrenceContext =
  | 'comment'
  | 'workflow_wiring'
  | 'function_call'
  | 'value_reference'
  | 'endpoint_keyword';

export interface ContextualOccurrence {
  context: OccurrenceContext;
  targetSymbolId?: string;
  targetName: string;
  sourceSymbolId?: string;
  filePath: string;
  line: number;
  workflowKind?: ParsedWorkflowWiring['kind'];
  workflowNodeKey?: string;
  fromKey?: string;
  toKey?: string;
  routerSymbolId?: string;
  routerName?: string;
  conditionLabel?: string;
  rawText?: string;
}

export interface ParsedFileResult {
  relPath: string;
  absPath: string;
  language: SupportedLanguage;
  loc: number;
  fileHash: string;
  imports: ParsedImport[];
  symbols: ParsedSymbol[];
  topLevelCalls: ParsedCall[];
  topLevelMutations: ParsedMutation[];
  endpointProducers: ParsedEndpointProducer[];
  endpointConsumers: ParsedEndpointConsumer[];
  routerMounts: ParsedRouterMount[];
  stringConstants: Record<string, string>;
  apiWrappers: ParsedApiWrapper[];
  wrapperCalls: ParsedWrapperCall[];
  workflowWirings: ParsedWorkflowWiring[];
  rawComments: RawComment[];
  rawIdentifiers: RawIdentifierRef[];
  rawStringLiterals: RawStringLiteralRef[];
}

interface CachedTreeEntry {
  fileHash: string;
  tree: Parser.Tree;
  result: ParsedFileResult;
}

const LANGUAGE_WASM_MAP: Record<SupportedLanguage, string> = {
  python: 'tree-sitter-python.wasm',
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  kotlin: 'tree-sitter-kotlin.wasm',
};

const EXT_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  '.py': 'python',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
};

const KOTLIN_BRANCH_TYPES = new Set([
  'if_expression',
  'when_entry',
  'for_statement',
  'while_statement',
  'do_while_statement',
  'catch_block',
  'conjunction_expression',
  'disjunction_expression',
  'elvis_expression',
]);

const PYTHON_BRANCH_TYPES = new Set([
  'if_statement',
  'elif_clause',
  'for_statement',
  'while_statement',
  'try_statement',
  'except_clause',
  'conditional_expression',
  'boolean_operator',
  'case_clause',
  'if_clause',
]);

const TS_BRANCH_TYPES = new Set([
  'if_statement',
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
  'switch_case',
  'catch_clause',
  'ternary_expression',
]);

export function sha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function normalizeRelPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function detectLanguage(filePath: string): SupportedLanguage | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_LANGUAGE[ext];
}

export class TreeSitterEngine {
  private readonly wasmDir: string;
  private initPromise: Promise<void> | null = null;
  private parser: Parser | null = null;
  private readonly languages = new Map<SupportedLanguage, Parser.Language>();
  private readonly cache = new Map<string, CachedTreeEntry>();

  constructor(wasmDir: string) {
    this.wasmDir = wasmDir;
  }

  public async initialize(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await Parser.init({
          locateFile: (scriptName: string) => path.join(this.wasmDir, scriptName),
        });
        this.parser = new Parser();
      })();
    }
    await this.initPromise;
  }

  private async getLanguage(lang: SupportedLanguage): Promise<Parser.Language> {
    await this.initialize();
    const existing = this.languages.get(lang);
    if (existing) {
      return existing;
    }
    const wasmPath = path.join(this.wasmDir, LANGUAGE_WASM_MAP[lang]);
    const loaded = await Parser.Language.load(wasmPath);
    this.languages.set(lang, loaded);
    return loaded;
  }

  public invalidateFile(relPath: string): void {
    const normalized = normalizeRelPath(relPath);
    const cached = this.cache.get(normalized);
    if (cached) {
      cached.tree.delete();
      this.cache.delete(normalized);
    }
  }

  public clearAll(): void {
    for (const entry of this.cache.values()) {
      entry.tree.delete();
    }
    this.cache.clear();
  }

  public getCachedFiles(): ParsedFileResult[] {
    return Array.from(this.cache.values(), (entry) => entry.result);
  }

  public getCachedFile(relPath: string): ParsedFileResult | undefined {
    return this.cache.get(normalizeRelPath(relPath))?.result;
  }

  public async parseFile(
    relPath: string,
    absPath: string,
    content: string,
  ): Promise<ParsedFileResult | undefined> {
    const language = detectLanguage(relPath);
    if (!language) {
      return undefined;
    }

    const normalizedRel = normalizeRelPath(relPath);
    const fileHash = sha256(content);
    const cached = this.cache.get(normalizedRel);
    if (cached && cached.fileHash === fileHash) {
      return cached.result;
    }

    const tsLang = await this.getLanguage(language);
    if (!this.parser) {
      throw new Error('TreeSitterEngine parser failed to initialize');
    }

    this.parser.setLanguage(tsLang);
    const tree = this.parser.parse(content);
    if (cached) {
      cached.tree.delete();
    }

    const result =
      language === 'python'
        ? this.extractPython(normalizedRel, absPath, content, fileHash, tree.rootNode)
        : language === 'kotlin'
          ? this.extractKotlin(normalizedRel, absPath, content, fileHash, tree.rootNode)
          : this.extractTypeScriptLike(
              normalizedRel,
              absPath,
              language,
              content,
              fileHash,
              tree.rootNode,
            );

    this.cache.set(normalizedRel, {
      fileHash,
      tree,
      result,
    });

    return result;
  }

  private extractPython(
    relPath: string,
    absPath: string,
    content: string,
    fileHash: string,
    root: Parser.SyntaxNode,
  ): ParsedFileResult {
    const imports: ParsedImport[] = [];
    const symbols: ParsedSymbol[] = [];
    const topLevelCalls: ParsedCall[] = [];
    const topLevelMutations: ParsedMutation[] = [];
    const seenIds = new Set<string>();

    const makeUniqueId = (qualifiedName: string, startLine: number): string => {
      const base = `sym:${relPath}#${qualifiedName}`;
      if (!seenIds.has(base)) {
        seenIds.add(base);
        return base;
      }
      const deduped = `${base}:L${startLine}`;
      seenIds.add(deduped);
      return deduped;
    };

    const collectPythonImports = (node: Parser.SyntaxNode): void => {
      if (node.type === 'import_statement') {
        const names: string[] = [];
        for (const child of node.namedChildren) {
          if (child.type === 'dotted_name') {
            names.push(child.text);
          } else if (child.type === 'aliased_import') {
            const target = child.childForFieldName('name') ?? child.firstNamedChild;
            if (target) {
              names.push(target.text);
            }
          }
        }
        for (const mod of names) {
          imports.push({
            rawSpecifier: mod,
            importedNames: [mod.split('.').pop() ?? mod],
            isTypeOnly: false,
            line: node.startPosition.row + 1,
          });
        }
      } else if (node.type === 'import_from_statement') {
        const modNode = node.childForFieldName('module_name');
        let rawSpecifier = modNode ? modNode.text : '';
        if (!rawSpecifier) {
          const relImport = node.namedChildren.find((c) => c.type === 'relative_import');
          if (relImport) {
            rawSpecifier = relImport.text;
          }
        }
        const importedNames: string[] = [];
        let pastImportKw = false;
        for (const child of node.children) {
          if (child.text === 'import') {
            pastImportKw = true;
            continue;
          }
          if (!pastImportKw || !child.isNamed) {
            continue;
          }
          if (child.type === 'dotted_name') {
            importedNames.push(child.text);
          } else if (child.type === 'aliased_import') {
            const orig = child.childForFieldName('name') ?? child.firstNamedChild;
            if (orig) {
              importedNames.push(orig.text);
            }
          } else if (child.type === 'wildcard_import') {
            importedNames.push('*');
          }
        }
        if (rawSpecifier) {
          imports.push({
            rawSpecifier,
            importedNames,
            isTypeOnly: false,
            line: node.startPosition.row + 1,
          });
        }
      }
    };

    const extractPythonSubtreeMetrics = (
      fnNode: Parser.SyntaxNode,
      symbolName: string,
      decorators: string[],
      isAsync: boolean,
    ) => {
      let branchCount = 0;
      const calls: ParsedCall[] = [];
      const stateMutations: ParsedMutation[] = [];
      const dataFlowRefs: ParsedDataFlow[] = [];
      const astHazards: string[] = [];
      let hasBareExcept = false;
      let hasUnboundedGather = false;

      const walk = (n: Parser.SyntaxNode): void => {
        if (PYTHON_BRANCH_TYPES.has(n.type)) {
          branchCount += 1;
        }
        if (n.type === 'except_clause') {
          const hasType = n.namedChildren.some(
            (c) => c.type !== 'block' && c.type !== 'identifier',
          );
          if (!hasType && !n.text.includes('Exception')) {
            // bare `except:` has no expression child before ':'
            const colonIdx = n.children.findIndex((c) => c.text === ':');
            const exprBeforeColon = n.children
              .slice(1, colonIdx === -1 ? undefined : colonIdx)
              .filter((c) => c.isNamed);
            if (exprBeforeColon.length === 0) {
              hasBareExcept = true;
            }
          }
        }

        if (n.type === 'call') {
          const fnTarget = n.childForFieldName('function');
          const argsNode = n.childForFieldName('arguments');
          const argsPreview = argsNode
            ? argsNode.namedChildren.slice(0, 4).map((a) => collapseWs(a.text).slice(0, 60))
            : [];
          if (fnTarget) {
            let calleeName = fnTarget.text;
            let receiver: string | undefined;
            if (fnTarget.type === 'attribute') {
              const obj = fnTarget.childForFieldName('object');
              const attr = fnTarget.childForFieldName('attribute');
              if (obj && attr) {
                receiver = obj.text;
                calleeName = attr.text;
              }
            }
            calls.push({
              calleeName,
              receiver,
              argsPreview,
              line: n.startPosition.row + 1,
            });
            if (calleeName === 'gather' && receiver?.includes('asyncio')) {
              hasUnboundedGather = true;
            }
            for (const arg of argsNode?.namedChildren ?? []) {
              if (arg.type === 'identifier') {
                dataFlowRefs.push({
                  fromVar: arg.text,
                  toTarget: receiver ? `${receiver}.${calleeName}` : calleeName,
                  line: n.startPosition.row + 1,
                });
              }
            }
          }
        }

        if (n.type === 'assignment' || n.type === 'augmented_assignment') {
          const left = n.childForFieldName('left');
          const right = n.childForFieldName('right');
          if (left) {
            const target = collapseWs(left.text);
            const mutKind =
              target.startsWith('self.') || target.includes('state')
                ? 'state_set'
                : 'assign';
            if (
              target.startsWith('self.') ||
              target.includes('[') ||
              n.parent?.type === 'module'
            ) {
              stateMutations.push({
                target,
                kind: mutKind,
                line: n.startPosition.row + 1,
              });
            }
            if (right && right.type === 'identifier') {
              dataFlowRefs.push({
                fromVar: right.text,
                toTarget: target,
                line: n.startPosition.row + 1,
              });
            }
          }
        }

        for (const child of n.namedChildren) {
          // Do not descend into nested function/class definitions for complexity of outer symbol
          if (
            child.type !== 'function_definition' &&
            child.type !== 'class_definition'
          ) {
            walk(child);
          }
        }
      };

      const body = fnNode.childForFieldName('parameters')
        ? fnNode.childForFieldName('body')
        : fnNode;
      if (body) {
        walk(body);
      }

      if (hasBareExcept) {
        astHazards.push('Bare except clause swallows KeyboardInterrupt/SystemExit and hides typed failures.');
      }
      if (hasUnboundedGather && !fnNode.text.includes('Semaphore')) {
        astHazards.push('Unbounded asyncio.gather fan-out without Semaphore concurrency bound.');
      }

      const isRoute = decorators.some((d) =>
        /@(?:app|router)\.(?:get|post|put|patch|delete|options|head|websocket)\b/.test(d),
      );
      if (
        isRoute &&
        !fnNode.text.includes('Depends(') &&
        !fnNode.text.includes('Security(')
      ) {
        astHazards.push('Route handler lacks explicit Depends()/Security() auth dependency injection.');
      }

      const selfCall = calls.some((c) => c.calleeName === symbolName);
      const tags: string[] = [];
      if (isAsync) tags.push('async');
      if (isRoute) tags.push('route');
      if (selfCall) tags.push('recursive');
      if (decorators.some((d) => d.includes('@tool'))) tags.push('tool');

      return {
        complexity: 1 + branchCount,
        calls,
        stateMutations,
        dataFlowRefs,
        astHazards,
        tags,
        isRoute,
      };
    };

    const visitClass = (
      clsNode: Parser.SyntaxNode,
      decorators: string[],
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      const nameNode = clsNode.childForFieldName('name');
      const name = nameNode ? nameNode.text : '<anonymous_class>';
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = clsNode.startPosition.row + 1;
      const endLine = clsNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const superNode = clsNode.childForFieldName('superclasses');
      const superclasses = superNode
        ? superNode.namedChildren.map((c) => collapseWs(c.text))
        : [];

      const tags: string[] = [];
      if (superclasses.some((s) => s.includes('BaseModel'))) {
        tags.push('pydantic');
      }
      if (superclasses.some((s) => s.includes('TypedDict'))) {
        tags.push('state_schema');
      }

      const astNormalizedText = collapseWs(clsNode.text);
      symbols.push({
        id,
        kind: 'class',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses,
        startLine,
        endLine,
        decorators,
        isAsync: false,
        isHook: false,
        params: [],
        complexity: 1,
        calls: [],
        stateMutations: [],
        dataFlowRefs: [],
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags,
        astHazards: [],
      });

      const body = clsNode.childForFieldName('body');
      if (body) {
        for (const child of body.namedChildren) {
          visitTopOrClassMember(child, id, qualifiedName);
        }
      }
    };

    const visitFunction = (
      fnNode: Parser.SyntaxNode,
      decorators: string[],
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      const nameNode = fnNode.childForFieldName('name');
      const name = nameNode ? nameNode.text : '<anonymous_fn>';
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = fnNode.startPosition.row + 1;
      const endLine = fnNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const isAsync = fnNode.children.some((c) => !c.isNamed && c.text === 'async');
      const paramsNode = fnNode.childForFieldName('parameters');
      const params = paramsNode
        ? paramsNode.namedChildren
            .map((p) => collapseWs(p.text))
            .filter((p) => p !== 'self' && p !== 'cls')
        : [];
      const returnTypeNode = fnNode.childForFieldName('return_type');
      const returnType = returnTypeNode ? collapseWs(returnTypeNode.text) : undefined;

      const metrics = extractPythonSubtreeMetrics(fnNode, name, decorators, isAsync);
      const astNormalizedText = collapseWs(fnNode.text);

      symbols.push({
        id,
        kind: metrics.isRoute ? 'route' : 'function',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses: [],
        startLine,
        endLine,
        decorators,
        isAsync,
        isHook: false,
        params,
        returnType,
        complexity: metrics.complexity,
        calls: metrics.calls,
        stateMutations: metrics.stateMutations,
        dataFlowRefs: metrics.dataFlowRefs,
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags: metrics.tags,
        astHazards: metrics.astHazards,
      });
    };

    const visitTopOrClassMember = (
      node: Parser.SyntaxNode,
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      if (node.type === 'decorated_definition') {
        const decorators = node.namedChildren
          .filter((c) => c.type === 'decorator')
          .map((d) => collapseWs(d.text));
        const def = node.childForFieldName('definition');
        if (def?.type === 'class_definition') {
          visitClass(def, decorators, parentSymbolId, prefix);
        } else if (def?.type === 'function_definition') {
          visitFunction(def, decorators, parentSymbolId, prefix);
        }
        return;
      }

      if (node.type === 'class_definition') {
        visitClass(node, [], parentSymbolId, prefix);
        return;
      }

      if (node.type === 'function_definition') {
        visitFunction(node, [], parentSymbolId, prefix);
        return;
      }

      if (!parentSymbolId) {
        if (node.type === 'import_statement' || node.type === 'import_from_statement') {
          collectPythonImports(node);
        } else {
          collectPythonTopLevelEffects(node, topLevelCalls, topLevelMutations);
        }
      }
    };

    const endpointProducers: ParsedEndpointProducer[] = [];
    const endpointConsumers: ParsedEndpointConsumer[] = [];
    const routerMounts: ParsedRouterMount[] = [];
    const routerPrefixes = new Map<string, string>();

    for (const child of root.namedChildren) {
      visitTopOrClassMember(child);
    }

    // Collect APIRouter(prefix=...) assignments & app.include_router(..., prefix=...) mounts
    for (const assignNode of root.descendantsOfType('assignment')) {
      const left = assignNode.childForFieldName('left');
      const right = assignNode.childForFieldName('right');
      if (left && right?.type === 'call') {
        const fnNode = right.childForFieldName('function');
        const fnName = fnNode?.type === 'attribute'
          ? fnNode.childForFieldName('attribute')?.text
          : fnNode?.text;
        if (fnName === 'APIRouter') {
          const prefixArg = extractPythonKwOrPosString(right, 'prefix', -1);
          if (prefixArg) {
            routerPrefixes.set(left.text.trim(), prefixArg);
          }
        }
      }
    }

    for (const callNode of root.descendantsOfType('call')) {
      const fnNode = callNode.childForFieldName('function');
      const attrName = fnNode?.type === 'attribute'
        ? fnNode.childForFieldName('attribute')?.text
        : fnNode?.text;
      if (attrName === 'include_router') {
        const args = callNode.childForFieldName('arguments');
        const firstArg = args?.namedChildren.find((c) => c.type !== 'keyword_argument');
        const prefixVal = extractPythonKwOrPosString(callNode, 'prefix', -1);
        if (firstArg && prefixVal) {
          routerMounts.push({
            routerRef: firstArg.text.trim(),
            prefix: prefixVal,
            line: callNode.startPosition.row + 1,
          });
        }
      }
    }

    // Extract Python backend route producers from symbol decorators
    for (const sym of symbols) {
      if (sym.kind !== 'route') continue;
      for (const dec of sym.decorators) {
        const prod = parsePythonRouteDecorator(dec, sym, routerPrefixes);
        if (prod) {
          endpointProducers.push(prod);
        }
      }
    }

    // Extract Python outbound HTTP/WS consumers across the AST (matching enclosing symbolId if inside one)
    collectPythonConsumers(root, symbols, endpointConsumers);

    const stringConstants: Record<string, string> = {};
    for (const child of root.namedChildren) {
      if (child.type === 'expression_statement') {
        const assign = child.firstNamedChild;
        if (assign?.type === 'assignment') {
          const left = assign.childForFieldName('left');
          const right = assign.childForFieldName('right');
          if (left?.type === 'identifier' && right && (right.type === 'string' || right.type === 'integer' || right.type === 'float')) {
            stringConstants[left.text] = stripQuotes(right.text);
          }
        }
      }
    }

    const workflowWirings = collectWorkflowWirings(root, symbols, 'python');
    const rawComments = collectComments(root);
    const { rawIdentifiers, rawStringLiterals } = collectRawTokens(root, symbols, 'python');

    return {
      relPath,
      absPath,
      language: 'python',
      loc: countLines(content),
      fileHash,
      imports,
      symbols,
      topLevelCalls,
      topLevelMutations,
      endpointProducers,
      endpointConsumers,
      routerMounts,
      stringConstants,
      apiWrappers: [],
      wrapperCalls: [],
      workflowWirings,
      rawComments,
      rawIdentifiers,
      rawStringLiterals,
    };
  }

  private extractTypeScriptLike(
    relPath: string,
    absPath: string,
    language: Exclude<SupportedLanguage, 'python'>,
    content: string,
    fileHash: string,
    root: Parser.SyntaxNode,
  ): ParsedFileResult {
    const imports: ParsedImport[] = [];
    const symbols: ParsedSymbol[] = [];
    const topLevelCalls: ParsedCall[] = [];
    const topLevelMutations: ParsedMutation[] = [];
    const seenIds = new Set<string>();

    const makeUniqueId = (qualifiedName: string, startLine: number): string => {
      const base = `sym:${relPath}#${qualifiedName}`;
      if (!seenIds.has(base)) {
        seenIds.add(base);
        return base;
      }
      const deduped = `${base}:L${startLine}`;
      seenIds.add(deduped);
      return deduped;
    };

    const collectTsImport = (node: Parser.SyntaxNode): void => {
      const sourceNode = node.childForFieldName('source');
      if (!sourceNode) {
        return;
      }
      const rawSpecifier = stripQuotes(sourceNode.text);
      const isTypeOnly = node.text.trimStart().startsWith('import type');
      const importedNames: string[] = [];

      for (const spec of node.descendantsOfType(['import_specifier', 'namespace_import', 'identifier'])) {
        if (spec.type === 'import_specifier') {
          const orig = spec.childForFieldName('name') ?? spec.firstNamedChild;
          if (orig) importedNames.push(orig.text);
        } else if (spec.type === 'namespace_import') {
          importedNames.push('*');
        } else if (spec.parent?.type === 'import_clause') {
          importedNames.push(spec.text);
        }
      }

      imports.push({
        rawSpecifier,
        importedNames: Array.from(new Set(importedNames)),
        isTypeOnly,
        line: node.startPosition.row + 1,
      });
    };

    const extractTsMetrics = (
      fnNode: Parser.SyntaxNode,
      symbolName: string,
      isAsync: boolean,
    ) => {
      let branchCount = 0;
      const calls: ParsedCall[] = [];
      const stateMutations: ParsedMutation[] = [];
      const dataFlowRefs: ParsedDataFlow[] = [];
      const astHazards: string[] = [];
      let usesFetchOrAxios = false;
      let hasHookCall = false;
      let hasEffectWithoutDeps = false;

      const walk = (n: Parser.SyntaxNode): void => {
        if (TS_BRANCH_TYPES.has(n.type)) {
          branchCount += 1;
        }
        if (n.type === 'binary_expression') {
          const op = n.children.find((c) => !c.isNamed);
          if (op && (op.text === '&&' || op.text === '||' || op.text === '??')) {
            branchCount += 1;
          }
        }

        if (n.type === 'call_expression' || n.type === 'new_expression') {
          const fnTarget =
            n.childForFieldName('function') ?? n.childForFieldName('constructor');
          const argsNode = n.childForFieldName('arguments');
          const argsPreview = argsNode
            ? argsNode.namedChildren.slice(0, 4).map((a) => collapseWs(a.text).slice(0, 60))
            : [];

          if (fnTarget) {
            let calleeName = fnTarget.text;
            let receiver: string | undefined;
            if (fnTarget.type === 'member_expression') {
              const obj = fnTarget.childForFieldName('object');
              const prop = fnTarget.childForFieldName('property');
              if (obj && prop) {
                receiver = obj.text;
                calleeName = prop.text;
              }
            }
            calls.push({
              calleeName,
              receiver,
              argsPreview,
              line: n.startPosition.row + 1,
            });

            if (calleeName === 'fetch' || receiver === 'axios' || calleeName === 'axios') {
              usesFetchOrAxios = true;
            }
            if (/^use[A-Z]/.test(calleeName)) {
              hasHookCall = true;
            }
            if (calleeName === 'useEffect' && argsNode && argsNode.namedChildCount < 2) {
              hasEffectWithoutDeps = true;
            }
            if (/^set[A-Z]/.test(calleeName) || calleeName === 'dispatch') {
              stateMutations.push({
                target: receiver ? `${receiver}.${calleeName}` : calleeName,
                kind: 'state_set',
                line: n.startPosition.row + 1,
              });
            }

            for (const arg of argsNode?.namedChildren ?? []) {
              if (arg.type === 'identifier') {
                dataFlowRefs.push({
                  fromVar: arg.text,
                  toTarget: receiver ? `${receiver}.${calleeName}` : calleeName,
                  line: n.startPosition.row + 1,
                });
              }
            }
          }
        }

        if (
          n.type === 'assignment_expression' ||
          n.type === 'augmented_assignment_expression'
        ) {
          const left = n.childForFieldName('left');
          const right = n.childForFieldName('right');
          if (left) {
            const target = collapseWs(left.text);
            if (target.startsWith('this.') || target.includes('.current') || target.includes('[')) {
              stateMutations.push({
                target,
                kind: 'state_set',
                line: n.startPosition.row + 1,
              });
            }
            if (right && right.type === 'identifier') {
              dataFlowRefs.push({
                fromVar: right.text,
                toTarget: target,
                line: n.startPosition.row + 1,
              });
            }
          }
        }

        for (const child of n.namedChildren) {
          if (
            child.type !== 'function_declaration' &&
            child.type !== 'class_declaration' &&
            child.type !== 'method_definition'
          ) {
            walk(child);
          }
        }
      };

      const body = fnNode.childForFieldName('body') ?? fnNode;
      walk(body);

      if (hasEffectWithoutDeps) {
        astHazards.push('useEffect omits dependency array—executes on every render and risks render loops.');
      }
      if (isAsync && usesFetchOrAxios && !fnNode.text.includes('AbortController')) {
        astHazards.push('Async network boundary lacks AbortController cancellation on unmount/re-trigger.');
      }

      const isHookDef = /^use[A-Z]/.test(symbolName);
      const isComponent =
        /^[A-Z]/.test(symbolName) &&
        (language === 'tsx' || relPath.endsWith('.jsx') || fnNode.text.includes('<'));
      const selfCall = calls.some((c) => c.calleeName === symbolName);

      const tags: string[] = [];
      if (isAsync) tags.push('async');
      if (isHookDef || hasHookCall) tags.push('hook');
      if (isComponent) tags.push('component');
      if (usesFetchOrAxios) tags.push('api_boundary');
      if (selfCall) tags.push('recursive');

      return {
        complexity: 1 + branchCount,
        calls,
        stateMutations,
        dataFlowRefs,
        astHazards,
        tags,
        isHook: isHookDef,
      };
    };

    const visitTsClass = (
      clsNode: Parser.SyntaxNode,
      decorators: string[],
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      const nameNode = clsNode.childForFieldName('name');
      const name = nameNode ? nameNode.text : '<anonymous_class>';
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = clsNode.startPosition.row + 1;
      const endLine = clsNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const superclasses: string[] = [];
      const heritage = clsNode.namedChildren.find((c) => c.type === 'class_heritage');
      if (heritage) {
        for (const clause of heritage.namedChildren) {
          for (const typeId of clause.namedChildren) {
            superclasses.push(collapseWs(typeId.text));
          }
        }
      }

      const astNormalizedText = collapseWs(clsNode.text);
      symbols.push({
        id,
        kind: 'class',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses,
        startLine,
        endLine,
        decorators,
        isAsync: false,
        isHook: false,
        params: [],
        complexity: 1,
        calls: [],
        stateMutations: [],
        dataFlowRefs: [],
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags: [],
        astHazards: [],
      });

      const body = clsNode.childForFieldName('body');
      if (body) {
        for (const member of body.namedChildren) {
          if (member.type === 'method_definition') {
            const mDecorators = member.namedChildren
              .filter((c) => c.type === 'decorator')
              .map((d) => collapseWs(d.text));
            const mNameNode = member.childForFieldName('name');
            const mName = mNameNode ? mNameNode.text : '<method>';
            visitTsFunctionNode(member, mName, mDecorators, id, qualifiedName);
          }
        }
      }
    };

    const visitTsFunctionNode = (
      fnNode: Parser.SyntaxNode,
      name: string,
      decorators: string[],
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = fnNode.startPosition.row + 1;
      const endLine = fnNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const isAsync = fnNode.children.some((c) => !c.isNamed && c.text === 'async');
      const paramsNode = fnNode.childForFieldName('parameters');
      const params = paramsNode
        ? paramsNode.namedChildren.map((p) => collapseWs(p.text))
        : [];
      const returnTypeNode = fnNode.childForFieldName('return_type');
      const returnType = returnTypeNode ? collapseWs(returnTypeNode.text) : undefined;

      const metrics = extractTsMetrics(fnNode, name, isAsync);
      const astNormalizedText = collapseWs(fnNode.text);

      symbols.push({
        id,
        kind: 'function',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses: [],
        startLine,
        endLine,
        decorators,
        isAsync,
        isHook: metrics.isHook,
        params,
        returnType,
        complexity: metrics.complexity,
        calls: metrics.calls,
        stateMutations: metrics.stateMutations,
        dataFlowRefs: metrics.dataFlowRefs,
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags: metrics.tags,
        astHazards: metrics.astHazards,
      });
    };

    const visitTsStatement = (node: Parser.SyntaxNode): void => {
      if (node.type === 'import_statement') {
        collectTsImport(node);
        return;
      }

      if (node.type === 'export_statement') {
        const sourceNode = node.childForFieldName('source');
        if (sourceNode) {
          collectTsImport(node);
        }
        const decl = node.childForFieldName('declaration');
        if (decl) {
          visitTsStatement(decl);
        }
        return;
      }

      if (node.type === 'class_declaration') {
        const decorators = node.namedChildren
          .filter((c) => c.type === 'decorator')
          .map((d) => collapseWs(d.text));
        visitTsClass(node, decorators);
        return;
      }

      if (
        node.type === 'function_declaration' ||
        node.type === 'generator_function_declaration'
      ) {
        const nameNode = node.childForFieldName('name');
        const name = nameNode ? nameNode.text : '<anonymous>';
        visitTsFunctionNode(node, name, []);
        return;
      }

      if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
        let handledFn = false;
        for (const decl of node.namedChildren) {
          if (decl.type === 'variable_declarator') {
            const nameNode = decl.childForFieldName('name');
            const valNode = decl.childForFieldName('value');
            if (
              nameNode &&
              valNode &&
              (valNode.type === 'arrow_function' ||
                valNode.type === 'function_expression')
            ) {
              visitTsFunctionNode(valNode, nameNode.text, []);
              handledFn = true;
            }
          }
        }
        if (handledFn) {
          return;
        }
      }

      // Capture top-level calls (e.g., app.get(...), router.post(...), createRoot(...), require(...))
      for (const callNode of node.descendantsOfType('call_expression')) {
        const fnTarget = callNode.childForFieldName('function');
        const argsNode = callNode.childForFieldName('arguments');
        if (fnTarget) {
          let calleeName = fnTarget.text;
          let receiver: string | undefined;
          if (fnTarget.type === 'member_expression') {
            const obj = fnTarget.childForFieldName('object');
            const prop = fnTarget.childForFieldName('property');
            if (obj && prop) {
              receiver = obj.text;
              calleeName = prop.text;
            }
          }
          if (calleeName === 'require' && argsNode?.firstNamedChild) {
            imports.push({
              rawSpecifier: stripQuotes(argsNode.firstNamedChild.text),
              importedNames: ['*'],
              isTypeOnly: false,
              line: callNode.startPosition.row + 1,
            });
          }
          topLevelCalls.push({
            calleeName,
            receiver,
            argsPreview: argsNode
              ? argsNode.namedChildren.slice(0, 4).map((a) => collapseWs(a.text).slice(0, 60))
              : [],
            line: callNode.startPosition.row + 1,
          });
        }
      }
    };

    const endpointProducers: ParsedEndpointProducer[] = [];
    const endpointConsumers: ParsedEndpointConsumer[] = [];
    const routerMounts: ParsedRouterMount[] = [];
    const stringConstants: Record<string, string> = {};
    const apiWrappers: ParsedApiWrapper[] = [];
    const wrapperCalls: ParsedWrapperCall[] = [];

    for (const child of root.namedChildren) {
      visitTsStatement(child);
    }

    collectTsStringConstants(root, stringConstants);
    collectTsApiWrappers(root, symbols, stringConstants, apiWrappers);

    collectTsProducersAndConsumers(
      root,
      symbols,
      endpointProducers,
      endpointConsumers,
      routerMounts,
      stringConstants,
      apiWrappers,
      wrapperCalls,
      makeUniqueId,
      content,
    );

    const workflowWirings = collectWorkflowWirings(root, symbols, 'ts');
    const rawComments = collectComments(root);
    const { rawIdentifiers, rawStringLiterals } = collectRawTokens(root, symbols, 'ts');

    return {
      relPath,
      absPath,
      language,
      loc: countLines(content),
      fileHash,
      imports,
      symbols,
      topLevelCalls,
      topLevelMutations,
      endpointProducers,
      endpointConsumers,
      routerMounts,
      stringConstants,
      apiWrappers,
      wrapperCalls,
      workflowWirings,
      rawComments,
      rawIdentifiers,
      rawStringLiterals,
    };
  }

  private extractKotlin(
    relPath: string,
    absPath: string,
    content: string,
    fileHash: string,
    root: Parser.SyntaxNode,
  ): ParsedFileResult {
    const imports: ParsedImport[] = [];
    const symbols: ParsedSymbol[] = [];
    const topLevelCalls: ParsedCall[] = [];
    const topLevelMutations: ParsedMutation[] = [];
    const endpointConsumers: ParsedEndpointConsumer[] = [];
    const stringConstants: Record<string, string> = {};

    const seenIds = new Set<string>();
    const makeUniqueId = (qualifiedName: string, line: number): string => {
      const base = `${relPath}#${qualifiedName}`;
      if (!seenIds.has(base)) {
        seenIds.add(base);
        return base;
      }
      const withLine = `${base}:${line}`;
      seenIds.add(withLine);
      return withLine;
    };

    const extractKtStringText = (node: Parser.SyntaxNode | null | undefined): string | undefined => {
      if (!node) return undefined;
      if (node.type === 'string_literal') {
        const inner = node.namedChildren
          .map((c) => {
            if (c.type === 'string_content') return c.text;
            if (c.type === 'interpolated_identifier') {
              const ident = c.namedChildren.find((x) => x.type === 'simple_identifier');
              return `\${${ident ? ident.text : c.text.replace(/^\$/, '')}}`;
            }
            if (c.type === 'interpolated_expression') {
              const innerText = c.text.replace(/^\$\{/, '').replace(/\}$/, '');
              return `\${${innerText}}`;
            }
            return c.text;
          })
          .join('');
        if (inner.length > 0) return inner;
        return stripQuotes(node.text);
      }
      if (node.type === 'additive_expression') {
        const parts: string[] = [];
        const flatten = (n: Parser.SyntaxNode): void => {
          if (n.type === 'additive_expression') {
            for (const ch of n.namedChildren) flatten(ch);
          } else {
            const s = extractKtStringText(n);
            parts.push(s !== undefined ? s : `\${${n.text}}`);
          }
        };
        flatten(node);
        return parts.join('');
      }
      return undefined;
    };

    const resolveKtExpr = (
      node: Parser.SyntaxNode | null | undefined,
      localVars: Map<string, string>,
    ): string | undefined => {
      if (!node) return undefined;
      const substituteKnown = (tmpl: string): string =>
        tmpl.replace(/\$\{([^}]+)\}/g, (full, expr) => {
          const key = expr.trim();
          if (localVars.has(key)) return localVars.get(key)!;
          if (stringConstants[key] !== undefined) return stringConstants[key];
          return full;
        });

      if (node.type === 'simple_identifier') {
        return localVars.get(node.text) ?? stringConstants[node.text];
      }
      if (node.type === 'string_literal') {
        const raw = extractKtStringText(node);
        return raw !== undefined ? substituteKnown(raw) : undefined;
      }
      if (node.type === 'additive_expression') {
        const parts: string[] = [];
        const flatten = (n: Parser.SyntaxNode): void => {
          if (n.type === 'additive_expression') {
            for (const ch of n.namedChildren) flatten(ch);
          } else if (n.type === 'simple_identifier') {
            const bound = localVars.get(n.text) ?? stringConstants[n.text];
            parts.push(bound !== undefined ? bound : `\${${n.text}}`);
          } else {
            const s = extractKtStringText(n);
            parts.push(s !== undefined ? substituteKnown(s) : `\${${n.text}}`);
          }
        };
        flatten(node);
        return parts.join('');
      }
      if (node.type === 'parenthesized_expression' && node.namedChildCount > 0) {
        return resolveKtExpr(node.namedChildren[0], localVars);
      }
      return undefined;
    };

    interface KtAnnotationInfo {
      name: string;
      rawText: string;
      positionalArgs: Array<{ name?: string; valueNode: Parser.SyntaxNode; strValue?: string }>;
    }

    const parseKtAnnotations = (ownerNode: Parser.SyntaxNode): {
      annotations: KtAnnotationInfo[];
      isSuspend: boolean;
    } => {
      const annotations: KtAnnotationInfo[] = [];
      let isSuspend = false;
      const mods = ownerNode.namedChildren.find((c) => c.type === 'modifiers');
      if (!mods) return { annotations, isSuspend };

      for (const modChild of mods.namedChildren) {
        if (modChild.type === 'function_modifier' && modChild.text.trim() === 'suspend') {
          isSuspend = true;
        } else if (modChild.type === 'annotation') {
          const rawText = collapseWs(modChild.text);
          const ctor = modChild.namedChildren.find((c) => c.type === 'constructor_invocation');
          if (ctor) {
            const userType = ctor.namedChildren.find((c) => c.type === 'user_type');
            const name =
              userType?.namedChildren.find((c) => c.type === 'type_identifier')?.text ??
              userType?.text ??
              '';
            const valArgsNode = ctor.namedChildren.find((c) => c.type === 'value_arguments');
            const positionalArgs: KtAnnotationInfo['positionalArgs'] = [];
            for (const va of valArgsNode?.namedChildren ?? []) {
              if (va.type !== 'value_argument') continue;
              const argName = va.namedChildren.find((c) => c.type === 'simple_identifier')?.text;
              const expr =
                va.namedChildren.find(
                  (c) => c.type !== 'simple_identifier' && c.type !== 'comment',
                ) ?? va.namedChildren[va.namedChildren.length - 1];
              if (expr) {
                positionalArgs.push({
                  name: argName,
                  valueNode: expr,
                  strValue: extractKtStringText(expr),
                });
              }
            }
            if (name) {
              annotations.push({ name, rawText, positionalArgs });
            }
          } else {
            const userType = modChild.namedChildren.find((c) => c.type === 'user_type');
            const name =
              userType?.namedChildren.find((c) => c.type === 'type_identifier')?.text ??
              userType?.text ??
              '';
            if (name) {
              annotations.push({ name, rawText, positionalArgs: [] });
            }
          }
        }
      }
      return { annotations, isSuspend };
    };

    const extractBasePathFromAnnotations = (annotations: KtAnnotationInfo[]): string => {
      for (const ann of annotations) {
        if (ann.name === 'RequestMapping' || ann.name === 'Path') {
          const arg =
            ann.positionalArgs.find((a) => a.name === 'value' || a.name === 'path') ??
            ann.positionalArgs[0];
          if (arg?.strValue) return arg.strValue;
        }
      }
      return '';
    };

    const RETROFIT_METHOD_ANNOTATIONS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HTTP']);

    const extractRetrofitCallFromAnnotations = (
      annotations: KtAnnotationInfo[],
      classBasePath: string,
    ): { method: HttpMethod; rawPath: string } | null => {
      for (const ann of annotations) {
        if (!RETROFIT_METHOD_ANNOTATIONS.has(ann.name)) continue;
        if (ann.name === 'HTTP') {
          const methodArg = ann.positionalArgs.find((a) => a.name === 'method')?.strValue?.toUpperCase();
          const pathArg =
            ann.positionalArgs.find((a) => a.name === 'path')?.strValue ??
            ann.positionalArgs[0]?.strValue;
          if (!pathArg) continue;
          const method: HttpMethod =
            methodArg === 'GET' ||
            methodArg === 'POST' ||
            methodArg === 'PUT' ||
            methodArg === 'PATCH' ||
            methodArg === 'DELETE'
              ? methodArg
              : 'ANY';
          return {
            method,
            rawPath: classBasePath ? joinUrlPrefixes(classBasePath, pathArg) : pathArg,
          };
        }
        const pathArg =
          ann.positionalArgs.find((a) => a.name === 'value' || a.name === 'path')?.strValue ??
          ann.positionalArgs[0]?.strValue;
        if (!pathArg) continue;
        return {
          method: ann.name as HttpMethod,
          rawPath: classBasePath ? joinUrlPrefixes(classBasePath, pathArg) : pathArg,
        };
      }
      return null;
    };

    const splitKtCall = (
      callNode: Parser.SyntaxNode,
    ): { calleeName: string; receiver?: string; args: Parser.SyntaxNode[] } => {
      const callSuffix = callNode.namedChildren.find((c) => c.type === 'call_suffix');
      const valArgs = callSuffix?.namedChildren.find((c) => c.type === 'value_arguments');
      const args = valArgs
        ? valArgs.namedChildren.filter((c) => c.type === 'value_argument')
        : [];

      const nav = callNode.namedChildren.find((c) => c.type === 'navigation_expression');
      if (nav) {
        const suffixes = nav.namedChildren.filter((c) => c.type === 'navigation_suffix');
        const lastSuffix = suffixes[suffixes.length - 1];
        const calleeIdent = lastSuffix?.namedChildren.find(
          (c) => c.type === 'simple_identifier',
        );
        const firstPart = nav.namedChildren[0];
        const receiverText =
          suffixes.length > 1
            ? nav.text.slice(0, nav.text.lastIndexOf('.'))
            : firstPart?.text;
        return {
          calleeName: calleeIdent?.text ?? collapseWs(nav.text),
          receiver: receiverText,
          args,
        };
      }

      const simpleCallee = callNode.namedChildren.find(
        (c) => c.type === 'simple_identifier',
      );
      return {
        calleeName: simpleCallee?.text ?? '<call>',
        args,
      };
    };

    const extractKtValueArgExpr = (va: Parser.SyntaxNode | undefined): Parser.SyntaxNode | undefined => {
      if (!va) return undefined;
      return (
        va.namedChildren.find((c) => c.type !== 'simple_identifier' && c.type !== 'comment') ??
        va.namedChildren[0]
      );
    };

    const collectKtBodyMetrics = (
      bodyNode: Parser.SyntaxNode | undefined,
      ownerSymbolId: string | undefined,
      isComposable: boolean,
    ): {
      complexity: number;
      calls: ParsedCall[];
      stateMutations: ParsedMutation[];
      dataFlowRefs: ParsedDataFlow[];
      hasDirectSideEffectInComposable: boolean;
      usesStateHolder: boolean;
    } => {
      const calls: ParsedCall[] = [];
      const stateMutations: ParsedMutation[] = [];
      const dataFlowRefs: ParsedDataFlow[] = [];
      let branchCount = 0;
      let hasDirectSideEffectInComposable = false;
      let usesStateHolder = false;

      if (!bodyNode) {
        return {
          complexity: 1,
          calls,
          stateMutations,
          dataFlowRefs,
          hasDirectSideEffectInComposable,
          usesStateHolder,
        };
      }

      const localVars = new Map<string, string>();
      const walk = (n: Parser.SyntaxNode, insideEffectBlock: boolean): void => {
        if (
          n !== bodyNode &&
          (n.type === 'function_declaration' ||
            n.type === 'class_declaration' ||
            n.type === 'object_declaration')
        ) {
          return;
        }
        if (KOTLIN_BRANCH_TYPES.has(n.type)) {
          branchCount += 1;
        }

        if (n.type === 'property_declaration') {
          const varDecl = n.namedChildren.find((c) => c.type === 'variable_declaration');
          const varName = varDecl?.namedChildren.find((c) => c.type === 'simple_identifier')?.text;
          const exprIdx = n.namedChildren.findIndex((c) => c.type === 'variable_declaration');
          const rhs = exprIdx >= 0 ? n.namedChildren[exprIdx + 1] : undefined;
          if (varName && rhs) {
            const resolved = resolveKtExpr(rhs, localVars);
            if (resolved !== undefined) {
              localVars.set(varName, resolved);
            }
          }
        }

        let nextInsideEffect = insideEffectBlock;
        if (n.type === 'call_expression') {
          const { calleeName, receiver, args } = splitKtCall(n);
          const line = n.startPosition.row + 1;
          const argsPreview = args.slice(0, 4).map((a) => collapseWs(a.text).slice(0, 60));
          calls.push({ calleeName, receiver, argsPreview, line });

          if (
            calleeName === 'LaunchedEffect' ||
            calleeName === 'DisposableEffect' ||
            calleeName === 'SideEffect' ||
            calleeName === 'rememberCoroutineScope'
          ) {
            nextInsideEffect = true;
          }

          if (
            calleeName === 'viewModel' ||
            calleeName === 'hiltViewModel' ||
            calleeName === 'collectAsState' ||
            calleeName === 'collectAsStateWithLifecycle' ||
            calleeName === 'remember' ||
            calleeName === 'mutableStateOf'
          ) {
            usesStateHolder = true;
          }

          if (calleeName === 'emit' || calleeName === 'tryEmit' || calleeName === 'update') {
            stateMutations.push({
              target: receiver ? `${receiver}.${calleeName}` : calleeName,
              kind: 'state_set',
              line,
            });
          }

          // Ktor HTTP client calls: client.get("..."), httpClient.post("...")
          const lowerCallee = calleeName.toLowerCase();
          const lowerReceiver = (receiver ?? '').toLowerCase();
          const looksLikeHttpClient =
            lowerReceiver.includes('client') ||
            lowerReceiver.includes('http') ||
            lowerReceiver.includes('ktor') ||
            lowerReceiver.includes('api');

          if (HTTP_METHODS_LOWER.has(lowerCallee) && args.length > 0) {
            const urlArg =
              args.find(
                (a) => a.namedChildren.find((c) => c.type === 'simple_identifier')?.text === 'urlString' ||
                  a.namedChildren.find((c) => c.type === 'simple_identifier')?.text === 'url',
              ) ?? args[0];
            const expr = extractKtValueArgExpr(urlArg);
            const resolvedUrl = resolveKtExpr(expr, localVars);
            if (
              resolvedUrl &&
              (looksLikeHttpClient ||
                /^(?:https?|wss?):\/\//i.test(resolvedUrl) ||
                resolvedUrl.startsWith('/'))
            ) {
              const norm = normalizeEndpointPath(resolvedUrl);
              if (norm) {
                endpointConsumers.push({
                  symbolId: ownerSymbolId,
                  method: lowerCallee.toUpperCase() as HttpMethod,
                  rawPath: norm.rawPath,
                  normalizedPath: norm.normalizedPath,
                  isRelativeOrInternal: norm.isRelativeOrInternal,
                  line,
                });
                if (isComposable && !insideEffectBlock) {
                  hasDirectSideEffectInComposable = true;
                }
              }
            }
          }

          for (const va of args) {
            const argExpr = extractKtValueArgExpr(va);
            if (argExpr?.type === 'simple_identifier') {
              dataFlowRefs.push({
                fromVar: argExpr.text,
                toTarget: receiver ? `${receiver}.${calleeName}` : calleeName,
                line,
              });
            }
          }

          for (const ch of n.namedChildren) {
            walk(ch, nextInsideEffect);
          }
          return;
        }

        if (n.type === 'assignment') {
          const left = n.namedChildren[0];
          const right = n.namedChildren[1];
          if (left) {
            const target = collapseWs(left.text);
            stateMutations.push({
              target,
              kind: target.includes('.') ? 'state_set' : 'assign',
              line: n.startPosition.row + 1,
            });
            if (isComposable && !insideEffectBlock && target.includes('.value')) {
              hasDirectSideEffectInComposable = true;
            }
            if (right && right.type === 'simple_identifier') {
              dataFlowRefs.push({
                fromVar: right.text,
                toTarget: target,
                line: n.startPosition.row + 1,
              });
            }
          }
        }

        for (const child of n.namedChildren) {
          walk(child, nextInsideEffect);
        }
      };

      walk(bodyNode, false);
      return {
        complexity: 1 + branchCount,
        calls,
        stateMutations,
        dataFlowRefs,
        hasDirectSideEffectInComposable,
        usesStateHolder,
      };
    };

    const visitKtFunction = (
      fnNode: Parser.SyntaxNode,
      parentSymbolId?: string,
      prefix = '',
      classBasePath = '',
    ): void => {
      const nameNode = fnNode.namedChildren.find((c) => c.type === 'simple_identifier');
      const name = nameNode ? nameNode.text : '<lambda>';
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = fnNode.startPosition.row + 1;
      const endLine = fnNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const { annotations, isSuspend } = parseKtAnnotations(fnNode);
      const decorators = annotations.map((a) => a.rawText);
      const isComposable = annotations.some((a) => a.name === 'Composable');

      const paramsNode = fnNode.namedChildren.find(
        (c) => c.type === 'function_value_parameters',
      );
      const params = paramsNode
        ? paramsNode.namedChildren
            .filter((p) => p.type === 'parameter')
            .map((p) => collapseWs(p.text))
        : [];

      const paramsIdx = paramsNode ? fnNode.namedChildren.indexOf(paramsNode) : -1;
      const returnTypeNode =
        paramsIdx >= 0
          ? fnNode.namedChildren
              .slice(paramsIdx + 1)
              .find((c) => c.type === 'user_type' || c.type === 'nullable_type')
          : undefined;
      const returnType = returnTypeNode ? collapseWs(returnTypeNode.text) : undefined;

      const bodyNode = fnNode.namedChildren.find((c) => c.type === 'function_body');
      const metrics = collectKtBodyMetrics(bodyNode, id, isComposable);

      const retrofitCall = extractRetrofitCallFromAnnotations(annotations, classBasePath);
      if (retrofitCall) {
        const norm = normalizeEndpointPath(retrofitCall.rawPath);
        if (norm) {
          endpointConsumers.push({
            symbolId: id,
            method: retrofitCall.method,
            rawPath: norm.rawPath,
            normalizedPath: norm.normalizedPath,
            isRelativeOrInternal: norm.isRelativeOrInternal,
            line: startLine,
          });
        }
      }

      const tags: string[] = [];
      if (isComposable) tags.push('composable');
      if (isSuspend) tags.push('async');
      if (metrics.usesStateHolder) tags.push('state_holder');
      if (retrofitCall) tags.push('api_client');

      const astHazards: string[] = [];
      if (metrics.hasDirectSideEffectInComposable) {
        astHazards.push(
          'Side-effect or network/state mutation directly inside @Composable body without LaunchedEffect',
        );
      }
      if (isComposable && metrics.complexity >= 8) {
        astHazards.push(
          `High @Composable branching complexity (${metrics.complexity}) — consider decomposing child composables`,
        );
      }

      const astNormalizedText = collapseWs(fnNode.text);
      symbols.push({
        id,
        kind: isComposable ? 'ui_component' : 'function',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses: [],
        startLine,
        endLine,
        decorators,
        isAsync: isSuspend,
        isHook: false,
        isComposable,
        params,
        returnType,
        complexity: metrics.complexity,
        calls: metrics.calls,
        stateMutations: metrics.stateMutations,
        dataFlowRefs: metrics.dataFlowRefs,
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags,
        astHazards,
      });
    };

    const visitKtClassOrObject = (
      clsNode: Parser.SyntaxNode,
      parentSymbolId?: string,
      prefix = '',
    ): void => {
      const nameNode = clsNode.namedChildren.find(
        (c) => c.type === 'type_identifier' || c.type === 'simple_identifier',
      );
      const name = nameNode ? nameNode.text : '<Class>';
      const qualifiedName = prefix ? `${prefix}.${name}` : name;
      const startLine = clsNode.startPosition.row + 1;
      const endLine = clsNode.endPosition.row + 1;
      const id = makeUniqueId(qualifiedName, startLine);

      const { annotations } = parseKtAnnotations(clsNode);
      const decorators = annotations.map((a) => a.rawText);
      const classBasePath = extractBasePathFromAnnotations(annotations);

      const superclasses = clsNode.namedChildren
        .filter((c) => c.type === 'delegation_specifier')
        .map((d) => collapseWs(d.text).replace(/\(.*\)$/, '').replace(/<.*>$/, '').trim())
        .filter(Boolean);

      const tags: string[] = [];
      if (
        superclasses.some((s) => /ViewModel$/i.test(s)) ||
        /ViewModel$/i.test(name)
      ) {
        tags.push('viewmodel');
      }
      if (/Repository$/i.test(name) || superclasses.some((s) => /Repository$/i.test(s))) {
        tags.push('repository');
      }

      const classCalls: ParsedCall[] = [];
      const classMutations: ParsedMutation[] = [];

      const bodyNode = clsNode.namedChildren.find((c) => c.type === 'class_body');
      if (bodyNode) {
        // Record class-level property declarations (e.g., private val _uiState = MutableStateFlow(...))
        for (const member of bodyNode.namedChildren) {
          if (member.type === 'property_declaration') {
            const varDecl = member.namedChildren.find((c) => c.type === 'variable_declaration');
            const varName = varDecl?.namedChildren.find((c) => c.type === 'simple_identifier')?.text;
            const rhs = member.namedChildren[member.namedChildren.indexOf(varDecl!) + 1];
            if (varName) {
              const resolved = resolveKtExpr(rhs, new Map());
              if (resolved !== undefined) {
                stringConstants[varName] = resolved;
              }
            }
            const propMetrics = collectKtBodyMetrics(member, id, false);
            classCalls.push(...propMetrics.calls);
            classMutations.push(...propMetrics.stateMutations);
          }
        }
      }

      const astNormalizedText = collapseWs(clsNode.text);
      const symEntry: ParsedSymbol = {
        id,
        kind: 'class',
        name,
        qualifiedName,
        parentSymbolId,
        superclasses,
        startLine,
        endLine,
        decorators,
        isAsync: false,
        isHook: false,
        params: [],
        complexity: 1,
        calls: classCalls,
        stateMutations: classMutations,
        dataFlowRefs: [],
        astNormalizedText,
        contentHash: sha256(astNormalizedText),
        sourceSnippet: sliceSnippet(content, startLine, endLine),
        tags,
        astHazards: [],
      };
      symbols.push(symEntry);

      if (bodyNode) {
        const consumerCountBefore = endpointConsumers.length;
        for (const member of bodyNode.namedChildren) {
          if (member.type === 'function_declaration') {
            visitKtFunction(member, id, qualifiedName, classBasePath);
          } else if (
            member.type === 'class_declaration' ||
            member.type === 'object_declaration'
          ) {
            visitKtClassOrObject(member, id, qualifiedName);
          }
        }
        if (endpointConsumers.length > consumerCountBefore && !symEntry.tags.includes('api_client')) {
          symEntry.tags.push('api_client');
        }
      }
    };

    // Walk top-level Kotlin nodes
    for (const child of root.namedChildren) {
      if (child.type === 'import_list') {
        for (const imp of child.namedChildren) {
          if (imp.type !== 'import_header') continue;
          const ident = imp.namedChildren.find((c) => c.type === 'identifier');
          if (!ident) continue;
          const modPath = collapseWs(ident.text);
          const segments = modPath.split('.');
          imports.push({
            rawSpecifier: modPath,
            importedNames: [segments[segments.length - 1] || modPath],
            isTypeOnly: false,
            line: imp.startPosition.row + 1,
          });
        }
      } else if (child.type === 'property_declaration') {
        const varDecl = child.namedChildren.find((c) => c.type === 'variable_declaration');
        const varName = varDecl?.namedChildren.find((c) => c.type === 'simple_identifier')?.text;
        const rhs = varDecl ? child.namedChildren[child.namedChildren.indexOf(varDecl) + 1] : undefined;
        if (varName && rhs) {
          const resolved = extractKtStringText(rhs);
          if (resolved !== undefined) {
            stringConstants[varName] = resolved;
          }
        }
        const propMetrics = collectKtBodyMetrics(child, undefined, false);
        topLevelCalls.push(...propMetrics.calls);
        topLevelMutations.push(...propMetrics.stateMutations);
      } else if (
        child.type === 'class_declaration' ||
        child.type === 'object_declaration'
      ) {
        visitKtClassOrObject(child);
      } else if (child.type === 'function_declaration') {
        visitKtFunction(child);
      }
    }

    // Collect Kotlin comments, raw identifiers, and raw string literals for 2-phase cross-referencing
    const rawComments: RawComment[] = root
      .descendantsOfType(['line_comment', 'multiline_comment'])
      .map((c) => ({
        text: c.text,
        line: c.startPosition.row + 1,
      }));

    const rawIdentifiers: RawIdentifierRef[] = [];
    const rawStringLiterals: RawStringLiteralRef[] = [];
    const ktSkipSubtrees = new Set([
      'line_comment',
      'multiline_comment',
      'import_list',
      'package_header',
    ]);

    const walkKtRawTokens = (node: Parser.SyntaxNode): void => {
      if (ktSkipSubtrees.has(node.type)) return;

      if (node.type === 'call_expression') {
        const { calleeName, receiver, args } = splitKtCall(node);
        const line = node.startPosition.row + 1;
        const enclosingSymbolId = findEnclosingSymbolId(symbols, line);
        if (calleeName && calleeName !== '<call>') {
          rawIdentifiers.push({
            name: calleeName,
            receiver,
            enclosingSymbolId,
            isCallTarget: true,
            line,
          });
        }
        if (receiver) {
          const rootReceiver = receiver.split('.')[0]?.trim();
          if (rootReceiver && /^[A-Za-z_]\w*$/.test(rootReceiver)) {
            rawIdentifiers.push({
              name: rootReceiver,
              enclosingSymbolId,
              isCallTarget: false,
              line,
            });
          }
        }
        for (const arg of args) {
          walkKtRawTokens(arg);
        }
        const lambdaArg = node
          .namedChildren.find((c) => c.type === 'call_suffix')
          ?.namedChildren.find((c) => c.type === 'annotated_lambda');
        if (lambdaArg) walkKtRawTokens(lambdaArg);
        return;
      }

      if (node.type === 'string_literal') {
        const text = extractKtStringText(node);
        if (text) {
          const line = node.startPosition.row + 1;
          rawStringLiterals.push({
            rawText: text,
            enclosingSymbolId: findEnclosingSymbolId(symbols, line),
            line,
          });
        }
        return;
      }

      if (node.type === 'type_identifier') {
        const parent = node.parent;
        const isOwnClassDecl =
          (parent?.type === 'class_declaration' || parent?.type === 'object_declaration') &&
          parent.namedChildren.find((c) => c.type === 'type_identifier')?.id === node.id;
        // Skip annotation type names like @Composable / @POST so they don't pollute symbol refs,
        // but keep parameter/property/return/delegation type references (e.g. vm: HomeViewModel)
        const insideAnnotation = (() => {
          let p = parent;
          while (p) {
            if (p.type === 'annotation') return true;
            if (p.type === 'class_body' || p.type === 'function_body' || p.type === 'parameter') {
              return false;
            }
            p = p.parent;
          }
          return false;
        })();
        if (!isOwnClassDecl && !insideAnnotation) {
          const line = node.startPosition.row + 1;
          rawIdentifiers.push({
            name: node.text,
            enclosingSymbolId: findEnclosingSymbolId(symbols, line),
            isCallTarget: false,
            line,
          });
        }
      } else if (node.type === 'simple_identifier') {
        const parent = node.parent;
        const isDeclName =
          parent &&
          ((parent.type === 'function_declaration' &&
            parent.namedChildren.find((c) => c.type === 'simple_identifier')?.id === node.id) ||
            (parent.type === 'variable_declaration' &&
              parent.namedChildren.find((c) => c.type === 'simple_identifier')?.id === node.id) ||
            parent.type === 'parameter' ||
            (parent.type === 'value_argument' &&
              parent.namedChildren.find((c) => c.type === 'simple_identifier')?.id === node.id &&
              parent.text.includes('=')));
        if (!isDeclName) {
          const line = node.startPosition.row + 1;
          rawIdentifiers.push({
            name: node.text,
            enclosingSymbolId: findEnclosingSymbolId(symbols, line),
            isCallTarget: false,
            line,
          });
        }
      }

      for (const child of node.namedChildren) {
        walkKtRawTokens(child);
      }
    };

    walkKtRawTokens(root);

    return {
      relPath,
      absPath,
      language: 'kotlin',
      loc: countLines(content),
      fileHash,
      imports,
      symbols,
      topLevelCalls,
      topLevelMutations,
      endpointProducers: [],
      endpointConsumers,
      routerMounts: [],
      stringConstants,
      apiWrappers: [],
      wrapperCalls: [],
      workflowWirings: [],
      rawComments,
      rawIdentifiers,
      rawStringLiterals,
    };
  }
}

function collectPythonTopLevelEffects(
  node: Parser.SyntaxNode,
  topLevelCalls: ParsedCall[],
  topLevelMutations: ParsedMutation[],
): void {
  for (const callNode of node.descendantsOfType('call')) {
    const fnTarget = callNode.childForFieldName('function');
    const argsNode = callNode.childForFieldName('arguments');
    if (!fnTarget) continue;
    let calleeName = fnTarget.text;
    let receiver: string | undefined;
    if (fnTarget.type === 'attribute') {
      const obj = fnTarget.childForFieldName('object');
      const attr = fnTarget.childForFieldName('attribute');
      if (obj && attr) {
        receiver = obj.text;
        calleeName = attr.text;
      }
    }
    topLevelCalls.push({
      calleeName,
      receiver,
      argsPreview: argsNode
        ? argsNode.namedChildren.slice(0, 4).map((a) => collapseWs(a.text).slice(0, 60))
        : [],
      line: callNode.startPosition.row + 1,
    });
  }

  for (const assignNode of node.descendantsOfType(['assignment', 'augmented_assignment'])) {
    const left = assignNode.childForFieldName('left');
    if (left) {
      topLevelMutations.push({
        target: collapseWs(left.text),
        kind: 'assign',
        line: assignNode.startPosition.row + 1,
      });
    }
  }
}

function collapseWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function stripQuotes(text: string): string {
  return text.replace(/^['"`]|['"`]$/g, '');
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

function sliceSnippet(content: string, startLine: number, endLine: number): string {
  const lines = content.split(/\r?\n/);
  const clampedStart = Math.max(0, startLine - 1);
  const clampedEnd = Math.min(lines.length, endLine);
  const sliced = lines.slice(clampedStart, clampedEnd);
  if (sliced.length > 120) {
    return [...sliced.slice(0, 100), '// ... truncated ...', ...sliced.slice(-15)].join('\n');
  }
  return sliced.join('\n');
}

const HTTP_METHODS_LOWER = new Set(['get', 'post', 'put', 'patch', 'delete']);
const IGNORED_PY_REQUEST_TYPES = new Set([
  'str',
  'int',
  'float',
  'bool',
  'dict',
  'list',
  'bytes',
  'Request',
  'Response',
  'WebSocket',
  'BackgroundTasks',
  'Session',
  'AsyncSession',
  'Depends',
  'Security',
  'Query',
  'Path',
  'Header',
  'Cookie',
  'Body',
  'Form',
  'File',
  'UploadFile',
]);

export function normalizeEndpointPath(
  rawExpr: string,
): { rawPath: string; normalizedPath: string; isRelativeOrInternal: boolean } | null {
  let raw = rawExpr.trim();
  // Strip Python f/r/u/b string prefixes across literal tokens
  raw = raw.replace(/(^|[\s+(,])([fFrRuUbB]{1,2})(['"`])/g, '$1$3');
  raw = stripQuotes(raw).trim();
  if (!raw) return null;

  // Handle string concatenation expressions (e.g., base_url + "/api/tasks/" + task_id)
  if (raw.includes('+') && !raw.startsWith('/') && !/^(?:https?|wss?):\/\//i.test(raw)) {
    const parts = splitTopLevelPlus(raw);
    const resolvedParts: string[] = [];
    let seenSlash = false;
    for (const part of parts) {
      const p = stripQuotes(part.trim());
      if (!p) continue;
      if (p.includes('/') || /^(?:https?|wss?):\/\//i.test(p)) {
        seenSlash = true;
        resolvedParts.push(p);
      } else if (seenSlash) {
        // Variable concatenated after route prefix, e.g., "/api/tasks/" + task_id
        resolvedParts.push(':param');
      }
      // Leading variable before first '/', e.g. base_url + "/api/tasks" -> stripped
    }
    if (resolvedParts.length > 0) {
      raw = resolvedParts.join('');
    }
  } else if (raw.includes('+')) {
    const parts = splitTopLevelPlus(raw);
    const resolvedParts = parts.map((part) => {
      const trimmed = part.trim();
      const unquoted = stripQuotes(trimmed);
      const isQuoted =
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith('`') && trimmed.endsWith('`'));
      return isQuoted ? unquoted : ':param';
    });
    raw = resolvedParts.join('');
  }

  let isRelativeOrInternal = false;
  let working = raw;

  if (/^(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\$\{[^}]+\}|\{[^}]+\})(?::\d+)?/i.test(working)) {
    isRelativeOrInternal = true;
    working = working.replace(/^(?:https?|wss?):\/\/[^/]+/i, '');
  } else if (/^(?:https?|wss?):\/\//i.test(working)) {
    // External absolute URL (e.g. https://api.openai.com/v1/...)
    isRelativeOrInternal = false;
    working = working.replace(/^(?:https?|wss?):\/\/[^/]+/i, '');
  } else if (/^(?:\$\{[^}]+\}|\{[^}]+\})\s*\//.test(working)) {
    // Template interpolation base URL: `${BASE_URL}/tasks/${id}` or `{url}/tasks/{id}`
    isRelativeOrInternal = true;
    working = working.replace(/^(?:\$\{[^}]+\}|\{[^}]+\})/, '');
  } else if (working.startsWith('/')) {
    isRelativeOrInternal = true;
  } else {
    return null;
  }

  // Strip query string and hash
  working = working.split('?')[0].split('#')[0];
  if (!working.startsWith('/')) {
    const slashIdx = working.indexOf('/');
    if (slashIdx === -1) return null;
    working = working.slice(slashIdx);
  }

  // Normalize path params: ${id}, {id}, :id, <id> -> :param
  const normalizedSegments = working
    .split('/')
    .filter((seg, idx) => idx === 0 || seg.length > 0)
    .map((seg) => {
      if (!seg) return '';
      if (
        /^\$\{[^}]+\}$/.test(seg) ||
        /^\{[^}]+\}$/.test(seg) ||
        /^:[A-Za-z_]\w*$/.test(seg) ||
        /^<[^>]+>$/.test(seg)
      ) {
        return ':param';
      }
      if (/\$\{[^}]+\}|\{[^}]+\}/.test(seg)) {
        return seg.replace(/\$\{[^}]+\}|\{[^}]+\}/g, ':param');
      }
      return seg;
    });

  let normalizedPath = normalizedSegments.join('/');
  if (!normalizedPath.startsWith('/')) {
    normalizedPath = `/${normalizedPath}`;
  }
  normalizedPath = normalizedPath.replace(/\/+/g, '/').replace(/\/+$/, '') || '/';

  return {
    rawPath: raw,
    normalizedPath,
    isRelativeOrInternal,
  };
}

function splitTopLevelPlus(expr: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let braceDepth = 0;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      current += ch;
      if (ch === quote && expr[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '{' || ch === '(') braceDepth += 1;
    else if ((ch === '}' || ch === ')') && braceDepth > 0) braceDepth -= 1;

    if (ch === '+' && braceDepth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function joinUrlPrefixes(prefix: string, subPath: string): string {
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const combined = `${cleanPrefix}${cleanSub}`.replace(/\/+/g, '/');
  return combined.length > 1 && combined.endsWith('/')
    ? combined.slice(0, -1)
    : combined || '/';
}

function extractPythonKwOrPosString(
  callNode: Parser.SyntaxNode,
  kwName: string,
  posIndex: number,
): string | undefined {
  const args = callNode.childForFieldName('arguments');
  if (!args) return undefined;

  let posCount = 0;
  for (const child of args.namedChildren) {
    if (child.type === 'keyword_argument') {
      const k = child.childForFieldName('name')?.text;
      const v = child.childForFieldName('value');
      if (k === kwName && v && (v.type === 'string' || v.type === 'concatenated_string')) {
        return stripQuotes(v.text.replace(/^[fFrRuUbB]+/, ''));
      }
    } else {
      if (posCount === posIndex && (child.type === 'string' || child.type === 'concatenated_string')) {
        return stripQuotes(child.text.replace(/^[fFrRuUbB]+/, ''));
      }
      posCount += 1;
    }
  }
  return undefined;
}

function parsePythonRouteDecorator(
  decorator: string,
  sym: ParsedSymbol,
  routerPrefixes: Map<string, string>,
): ParsedEndpointProducer | null {
  const match =
    /^@([A-Za-z_][\w.]*)\.(get|post|put|patch|delete|websocket|api_route)\s*\(([\s\S]*)\)$/i.exec(
      decorator.trim(),
    );
  if (!match) return null;

  const routerVar = match[1];
  const rawMethod = match[2].toLowerCase();
  const argsInner = match[3];

  let method: HttpMethod = 'ANY';
  if (rawMethod === 'websocket') method = 'WS';
  else if (HTTP_METHODS_LOWER.has(rawMethod)) {
    method = rawMethod.toUpperCase() as HttpMethod;
  } else if (rawMethod === 'api_route') {
    const methodsMatch = /methods\s*=\s*\[\s*['"]([A-Za-z]+)['"]/.exec(argsInner);
    if (methodsMatch) {
      const candidate = methodsMatch[1].toUpperCase();
      if (HTTP_METHODS_LOWER.has(candidate.toLowerCase())) {
        method = candidate as HttpMethod;
      }
    }
  }

  const pathMatch =
    /(?:path\s*=\s*)?['"]([^'"]+)['"]/.exec(argsInner);
  if (!pathMatch) return null;

  const localRawPath = pathMatch[1];
  const prefix = routerPrefixes.get(routerVar) ?? '';
  const combinedRaw = prefix ? joinUrlPrefixes(prefix, localRawPath) : localRawPath;
  const norm = normalizeEndpointPath(combinedRaw);
  if (!norm) return null;

  const responseModelMatch = /response_model\s*=\s*([A-Za-z_][\w.\[\],\s]*)/.exec(argsInner);
  const responseSchema = responseModelMatch
    ? responseModelMatch[1].trim()
    : sym.returnType?.replace(/^->\s*/, '').trim();

  let requestSchema: string | undefined;
  for (const param of sym.params) {
    if (param.includes('Depends(') || param.includes('Security(')) continue;
    const typeMatch = /:\s*([A-Za-z_][\w.\[\]]*)/.exec(param);
    if (typeMatch) {
      const typeName = typeMatch[1].split('[')[0].split('.').pop() ?? '';
      if (
        typeName &&
        /^[A-Z]/.test(typeName) &&
        !IGNORED_PY_REQUEST_TYPES.has(typeName)
      ) {
        requestSchema = typeMatch[1];
        break;
      }
    }
  }

  return {
    symbolId: sym.id,
    routerVar,
    method,
    rawPath: combinedRaw,
    normalizedPath: norm.normalizedPath,
    requestSchema,
    responseSchema,
    line: sym.startLine,
  };
}

function findEnclosingSymbolId(
  symbols: ParsedSymbol[],
  line: number,
): string | undefined {
  let best: ParsedSymbol | undefined;
  for (const sym of symbols) {
    if (sym.kind === 'class') continue;
    if (line >= sym.startLine && line <= sym.endLine) {
      if (!best || sym.endLine - sym.startLine < best.endLine - best.startLine) {
        best = sym;
      }
    }
  }
  return best?.id;
}

interface PythonLocalBinding {
  urlExpr?: string;
  method?: HttpMethod;
  isRequestObj?: boolean;
}

function resolvePythonExpr(
  node: Parser.SyntaxNode,
  vars: Map<string, PythonLocalBinding>,
  depth = 0,
): string {
  if (depth > 4) return node.text;
  if (node.type === 'identifier') {
    return vars.get(node.text)?.urlExpr ?? node.text;
  }
  if (node.type === 'binary_operator') {
    const op = node.children.find((c) => !c.isNamed && c.text === '+');
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    if (op && left && right) {
      const lVal = resolvePythonExpr(left, vars, depth + 1);
      const rVal = resolvePythonExpr(right, vars, depth + 1);
      return `${lVal} + ${rVal}`;
    }
  }
  return node.text;
}

function extractUrllibRequestCall(
  callNode: Parser.SyntaxNode,
  vars: Map<string, PythonLocalBinding>,
): { urlExpr: string; method: HttpMethod } | null {
  const argsNode = callNode.childForFieldName('arguments');
  if (!argsNode) return null;

  const urlArg =
    argsNode.namedChildren.find(
      (c) => c.type === 'keyword_argument' && c.childForFieldName('name')?.text === 'url',
    )?.childForFieldName('value') ??
    argsNode.namedChildren.find((c) => c.type !== 'keyword_argument');

  if (!urlArg) return null;

  const methodArg = argsNode.namedChildren
    .find((c) => c.type === 'keyword_argument' && c.childForFieldName('name')?.text === 'method')
    ?.childForFieldName('value');
  const dataArg =
    argsNode.namedChildren
      .find((c) => c.type === 'keyword_argument' && c.childForFieldName('name')?.text === 'data')
      ?.childForFieldName('value') ??
    argsNode.namedChildren.filter((c) => c.type !== 'keyword_argument')[1];

  let method: HttpMethod = 'GET';
  if (methodArg) {
    const m = stripQuotes(methodArg.text).toUpperCase();
    if (HTTP_METHODS_LOWER.has(m.toLowerCase())) {
      method = m as HttpMethod;
    }
  } else if (dataArg && dataArg.text !== 'None') {
    method = 'POST';
  }

  return {
    urlExpr: resolvePythonExpr(urlArg, vars),
    method,
  };
}

function collectPythonConsumers(
  root: Parser.SyntaxNode,
  symbols: ParsedSymbol[],
  out: ParsedEndpointConsumer[],
): void {
  const httpReceivers = new Set([
    'requests',
    'httpx',
    'aiohttp',
    'client',
    'session',
    'api',
    'http',
  ]);
  const seenKeys = new Set<string>();

  const emitConsumer = (
    symbolId: string | undefined,
    method: HttpMethod,
    exprText: string,
    line: number,
  ): void => {
    const norm = normalizeEndpointPath(exprText);
    if (!norm) return;
    const key = `${symbolId ?? 'file'}:${method}:${norm.normalizedPath}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push({
      symbolId,
      method,
      rawPath: norm.rawPath,
      normalizedPath: norm.normalizedPath,
      isRelativeOrInternal: norm.isRelativeOrInternal,
      line,
    });
  };

  const scanScope = (
    scopeNode: Parser.SyntaxNode,
    vars: Map<string, PythonLocalBinding>,
  ): void => {
    const walkNode = (node: Parser.SyntaxNode): void => {
      // Do not descend into inner function_definition or class_definition; each gets its own local scope
      if (
        node !== scopeNode &&
        (node.type === 'function_definition' || node.type === 'class_definition')
      ) {
        return;
      }

      if (node.type === 'assignment' || node.type === 'augmented_assignment') {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        if (left && left.type === 'identifier' && right) {
          const varName = left.text;
          if (right.type === 'call') {
            const fnTarget = right.childForFieldName('function');
            const fnText = fnTarget?.text?.trim() ?? '';
            if (fnText === 'Request' || fnText.endsWith('.Request')) {
              const reqInfo = extractUrllibRequestCall(right, vars);
              if (reqInfo) {
                vars.set(varName, {
                  urlExpr: reqInfo.urlExpr,
                  method: reqInfo.method,
                  isRequestObj: true,
                });
              }
            }
          } else {
            const resolved = resolvePythonExpr(right, vars);
            if (
              resolved.includes('/') ||
              right.type === 'string' ||
              right.type === 'concatenated_string'
            ) {
              vars.set(varName, { urlExpr: resolved });
            }
          }
        }
      }

      if (node.type === 'call') {
        const fnTarget = node.childForFieldName('function');
        const argsNode = node.childForFieldName('arguments');
        if (fnTarget && argsNode) {
          const line = node.startPosition.row + 1;
          const fnText = fnTarget.text.trim();
          const symId = findEnclosingSymbolId(symbols, line);

          // 1. urllib.request.urlopen(...) or urlopen(...)
          if (fnText === 'urlopen' || fnText.endsWith('.urlopen')) {
            const firstArg =
              argsNode.namedChildren.find(
                (c) => c.type === 'keyword_argument' && c.childForFieldName('name')?.text === 'url',
              )?.childForFieldName('value') ??
              argsNode.namedChildren.find((c) => c.type !== 'keyword_argument');

            if (firstArg) {
              if (firstArg.type === 'call') {
                const innerFn = firstArg.childForFieldName('function')?.text?.trim() ?? '';
                if (innerFn === 'Request' || innerFn.endsWith('.Request')) {
                  const reqInfo = extractUrllibRequestCall(firstArg, vars);
                  if (reqInfo) {
                    emitConsumer(symId, reqInfo.method, reqInfo.urlExpr, line);
                  }
                }
              } else if (firstArg.type === 'identifier') {
                const binding = vars.get(firstArg.text);
                if (binding?.urlExpr) {
                  emitConsumer(symId, binding.method ?? 'GET', binding.urlExpr, line);
                }
              } else {
                emitConsumer(symId, 'GET', resolvePythonExpr(firstArg, vars), line);
              }
            }
          }
          // 2. Standalone urllib.request.Request(...) or Request(...)
          else if (fnText === 'Request' || fnText.endsWith('.Request')) {
            const reqInfo = extractUrllibRequestCall(node, vars);
            if (reqInfo) {
              emitConsumer(symId, reqInfo.method, reqInfo.urlExpr, line);
            }
          }
          // 3. Attribute HTTP/WS client calls: requests.*, httpx.*, aiohttp.*, websockets.connect(...)
          else if (fnTarget.type === 'attribute') {
            const receiver = fnTarget.childForFieldName('object')?.text?.trim() ?? '';
            const methodAttr =
              fnTarget.childForFieldName('attribute')?.text?.trim().toLowerCase() ?? '';
            const baseReceiver = receiver.split('.').pop()?.toLowerCase() ?? '';

            let method: HttpMethod | null = null;
            let urlArgNode: Parser.SyntaxNode | undefined;

            if (
              (baseReceiver === 'websockets' && methodAttr === 'connect') ||
              (baseReceiver.includes('ws') && methodAttr === 'connect')
            ) {
              method = 'WS';
              urlArgNode = argsNode.namedChildren.find((c) => c.type !== 'keyword_argument');
            } else if (
              HTTP_METHODS_LOWER.has(methodAttr) &&
              (httpReceivers.has(baseReceiver) ||
                baseReceiver.includes('client') ||
                baseReceiver.includes('http'))
            ) {
              method = methodAttr.toUpperCase() as HttpMethod;
              urlArgNode =
                argsNode.namedChildren.find(
                  (c) =>
                    c.type === 'keyword_argument' &&
                    c.childForFieldName('name')?.text === 'url',
                )?.childForFieldName('value') ??
                argsNode.namedChildren.find((c) => c.type !== 'keyword_argument');
            } else if (
              methodAttr === 'request' &&
              (baseReceiver === 'requests' ||
                baseReceiver === 'httpx' ||
                baseReceiver.includes('client'))
            ) {
              const posArgs = argsNode.namedChildren.filter(
                (c) => c.type !== 'keyword_argument',
              );
              if (posArgs.length >= 2) {
                const mText = stripQuotes(posArgs[0].text).toUpperCase();
                method = HTTP_METHODS_LOWER.has(mText.toLowerCase())
                  ? (mText as HttpMethod)
                  : 'ANY';
                urlArgNode = posArgs[1];
              }
            }

            if (method && urlArgNode) {
              const resolvedUrl = resolvePythonExpr(urlArgNode, vars);
              emitConsumer(symId, method, resolvedUrl, line);
            }
          }
        }
      }

      for (const child of node.namedChildren) {
        walkNode(child);
      }
    };

    walkNode(scopeNode);
  };

  // First pass: module-level scope (captures top-level URL constants & top-level calls)
  const moduleVars = new Map<string, PythonLocalBinding>();
  scanScope(root, moduleVars);

  // Second pass: each function/method body with inherited module-level variables
  for (const fnNode of root.descendantsOfType('function_definition')) {
    const fnVars = new Map(moduleVars);
    scanScope(fnNode, fnVars);
  }
}

function extractTsStringExpr(
  valNode: Parser.SyntaxNode,
  constants: Record<string, string>,
): string | null {
  if (valNode.type === 'string' || valNode.type === 'template_string') {
    const resolved = resolveTsStringExprText(valNode.text, constants);
    const unquoted = stripQuotes(resolved).trim();
    if (unquoted.startsWith('/') || /^(?:https?|wss?):\/\//i.test(unquoted)) {
      return unquoted;
    }
    return null;
  }
  if (valNode.type === 'binary_expression') {
    const op = valNode.children.find((c) => !c.isNamed)?.text;
    const left = valNode.childForFieldName('left');
    const right = valNode.childForFieldName('right');
    if ((op === '||' || op === '??') && left && right) {
      return (
        extractTsStringExpr(left, constants) ??
        extractTsStringExpr(right, constants)
      );
    }
    if (op === '+' && left && right) {
      const l = left.type === 'identifier' ? constants[left.text] : extractTsStringExpr(left, constants);
      const r = right.type === 'identifier' ? constants[right.text] : extractTsStringExpr(right, constants);
      if (l && r) return `${l}${r}`;
      if (r && r.startsWith('/')) return r;
    }
  }
  return null;
}

function resolveTsStringExprText(
  rawText: string,
  constants: Record<string, string>,
): string {
  let out = rawText.trim();
  // Replace ${CONST} inside template strings when CONST is known
  out = out.replace(/\$\{([A-Za-z_]\w*)\}/g, (full, ident: string) =>
    constants[ident] !== undefined ? constants[ident] : full,
  );
  // Replace leading `CONST + "..."` when CONST is known
  if (out.includes('+')) {
    const parts = splitTopLevelPlus(out);
    const mapped = parts.map((p) => {
      const t = p.trim();
      if (/^[A-Za-z_]\w*$/.test(t) && constants[t] !== undefined) {
        return JSON.stringify(constants[t]);
      }
      return t;
    });
    out = mapped.join(' + ');
  }
  return out;
}

function collectTsStringConstants(
  root: Parser.SyntaxNode,
  constants: Record<string, string>,
): void {
  const visitDecl = (declNode: Parser.SyntaxNode): void => {
    for (const v of declNode.namedChildren) {
      if (v.type !== 'variable_declarator') continue;
      const nameNode = v.childForFieldName('name');
      const valNode = v.childForFieldName('value');
      if (!nameNode || !valNode || nameNode.type !== 'identifier') continue;
      const extracted = extractTsStringExpr(valNode, constants);
      if (extracted) {
        constants[nameNode.text] = extracted;
      }
    }
  };

  for (const child of root.namedChildren) {
    if (child.type === 'lexical_declaration' || child.type === 'variable_declaration') {
      visitDecl(child);
    } else if (child.type === 'export_statement') {
      const decl = child.childForFieldName('declaration');
      if (decl && (decl.type === 'lexical_declaration' || decl.type === 'variable_declaration')) {
        visitDecl(decl);
      }
    }
  }
}

function collectTsApiWrappers(
  root: Parser.SyntaxNode,
  symbols: ParsedSymbol[],
  constants: Record<string, string>,
  wrappers: ParsedApiWrapper[],
): void {
  const fnNodes = root.descendantsOfType([
    'function_declaration',
    'arrow_function',
    'function_expression',
    'method_definition',
  ]);

  for (const fnNode of fnNodes) {
    const startLine = fnNode.startPosition.row + 1;
    const endLine = fnNode.endPosition.row + 1;
    const sym = symbols.find(
      (s) => s.kind !== 'class' && s.startLine === startLine && s.endLine === endLine,
    );
    if (!sym || sym.params.length === 0) continue;

    const param0Match = /^([A-Za-z_]\w*)/.exec(sym.params[0].trim());
    if (!param0Match) continue;
    const param0 = param0Match[1];

    // Check fetch(...) or axios(...) calls inside this function using param0
    for (const callNode of fnNode.descendantsOfType('call_expression')) {
      const fnTarget = callNode.childForFieldName('function');
      const argsNode = callNode.childForFieldName('arguments');
      if (!fnTarget || !argsNode) continue;

      const callee = fnTarget.text.trim();
      if (callee !== 'fetch' && callee !== 'axios') continue;
      const firstArg = argsNode.namedChildren[0];
      if (!firstArg) continue;

      const resolvedText = resolveTsStringExprText(firstArg.text, constants);
      // Match `${prefix}${param0}` or `${prefix}/${param0}` or `prefix + param0` or `param0`
      const tplParamRegex = new RegExp(`\\$\\{${param0}\\}`);
      const plusParamRegex = new RegExp(`\\+\\s*${param0}\\b`);
      const isDirectParam = firstArg.type === 'identifier' && firstArg.text === param0;

      if (!isDirectParam && !tplParamRegex.test(resolvedText) && !plusParamRegex.test(resolvedText)) {
        continue;
      }

      let basePrefix = '';
      if (!isDirectParam) {
        let beforeParam = resolvedText;
        if (tplParamRegex.test(resolvedText)) {
          beforeParam = resolvedText.split(tplParamRegex)[0];
        } else if (plusParamRegex.test(resolvedText)) {
          beforeParam = resolvedText.split(plusParamRegex)[0];
        }
        const norm = normalizeEndpointPath(
          beforeParam.endsWith('`') ? beforeParam : `${beforeParam}\``,
        );
        if (norm) {
          basePrefix = norm.normalizedPath === '/' ? '' : norm.normalizedPath;
        }
      }

      wrappers.push({
        symbolId: sym.id,
        name: sym.name,
        basePrefix,
        transport: callee === 'axios' ? 'axios' : 'fetch',
        line: sym.startLine,
      });
      break;
    }
  }
}

function collectTsProducersAndConsumers(
  root: Parser.SyntaxNode,
  symbols: ParsedSymbol[],
  producers: ParsedEndpointProducer[],
  consumers: ParsedEndpointConsumer[],
  routerMounts: ParsedRouterMount[],
  stringConstants: Record<string, string>,
  apiWrappers: ParsedApiWrapper[],
  wrapperCalls: ParsedWrapperCall[],
  makeUniqueId: (qualifiedName: string, startLine: number) => string,
  content: string,
): void {
  const httpClientReceivers = new Set(['axios', 'api', 'http', 'client', 'apiclient', 'request']);
  const wrapperSymbolIds = new Set(apiWrappers.map((w) => w.symbolId));
  const ignoredWrapperCallees = new Set([
    'fetch',
    'axios',
    'require',
    'import',
    'useEffect',
    'useState',
    'useMemo',
    'useCallback',
    'useRef',
    'console',
    'log',
    'warn',
    'error',
    'setTimeout',
    'setInterval',
    'JSON',
    'Promise',
  ]);

  // Collect per-function local constants inside TS functions
  const localConstantsBySymbol = new Map<string, Record<string, string>>();
  for (const fnNode of root.descendantsOfType([
    'function_declaration',
    'arrow_function',
    'function_expression',
    'method_definition',
  ])) {
    const startLine = fnNode.startPosition.row + 1;
    const endLine = fnNode.endPosition.row + 1;
    const sym = symbols.find(
      (s) => s.kind !== 'class' && s.startLine === startLine && s.endLine === endLine,
    );
    if (!sym) continue;
    const localConsts: Record<string, string> = { ...stringConstants };
    for (const decl of fnNode.descendantsOfType('variable_declarator')) {
      const nNode = decl.childForFieldName('name');
      const vNode = decl.childForFieldName('value');
      if (nNode?.type === 'identifier' && vNode) {
        const val = extractTsStringExpr(vNode, localConsts);
        if (val) localConsts[nNode.text] = val;
      }
    }
    localConstantsBySymbol.set(sym.id, localConsts);
  }

  for (const node of root.descendantsOfType(['call_expression', 'new_expression'])) {
    const fnTarget =
      node.childForFieldName('function') ?? node.childForFieldName('constructor');
    const argsNode = node.childForFieldName('arguments');
    if (!fnTarget || !argsNode) continue;

    const line = node.startPosition.row + 1;
    const args = argsNode.namedChildren;
    const enclosingSymId = findEnclosingSymbolId(symbols, line);
    const activeConsts = (enclosingSymId && localConstantsBySymbol.get(enclosingSymId)) || stringConstants;

    // 1. new WebSocket(url)
    if (node.type === 'new_expression' && fnTarget.text === 'WebSocket' && args[0]) {
      const resolvedUrl = resolveTsStringExprText(args[0].text, activeConsts);
      const norm = normalizeEndpointPath(resolvedUrl);
      if (norm) {
        consumers.push({
          symbolId: enclosingSymId,
          method: 'WS',
          rawPath: norm.rawPath,
          normalizedPath: norm.normalizedPath,
          isRelativeOrInternal: norm.isRelativeOrInternal,
          line,
        });
      }
      continue;
    }

    if (node.type !== 'call_expression') continue;

    // 2. fetch(url, opts?)
    if (fnTarget.type === 'identifier' && fnTarget.text === 'fetch' && args[0]) {
      // Skip wrapper's internal pass-through fetch(`${API_BASE}${path}`)
      if (enclosingSymId && wrapperSymbolIds.has(enclosingSymId)) {
        continue;
      }
      const resolvedArg0 =
        args[0].type === 'identifier' && activeConsts[args[0].text]
          ? activeConsts[args[0].text]
          : resolveTsStringExprText(args[0].text, activeConsts);
      const norm = normalizeEndpointPath(resolvedArg0);
      if (norm) {
        let method: HttpMethod = 'GET';
        if (args[1]) {
          const mMatch = /method\s*:\s*['"]([A-Za-z]+)['"]/i.exec(args[1].text);
          if (mMatch && HTTP_METHODS_LOWER.has(mMatch[1].toLowerCase())) {
            method = mMatch[1].toUpperCase() as HttpMethod;
          }
        }
        consumers.push({
          symbolId: enclosingSymId,
          method,
          rawPath: norm.rawPath,
          normalizedPath: norm.normalizedPath,
          isRelativeOrInternal: norm.isRelativeOrInternal,
          line,
        });
      }
      continue;
    }

    // 3. axios({ url, method })
    if (fnTarget.type === 'identifier' && fnTarget.text === 'axios' && args[0]?.type === 'object') {
      if (enclosingSymId && wrapperSymbolIds.has(enclosingSymId)) {
        continue;
      }
      const objText = args[0].text;
      const urlMatch = /url\s*:\s*(['"`][^'"`]+['"`])/.exec(objText);
      if (urlMatch) {
        const resolvedUrl = resolveTsStringExprText(urlMatch[1], activeConsts);
        const norm = normalizeEndpointPath(resolvedUrl);
        if (norm) {
          const mMatch = /method\s*:\s*['"]([A-Za-z]+)['"]/i.exec(objText);
          const method: HttpMethod =
            mMatch && HTTP_METHODS_LOWER.has(mMatch[1].toLowerCase())
              ? (mMatch[1].toUpperCase() as HttpMethod)
              : 'GET';
          consumers.push({
            symbolId: enclosingSymId,
            method,
            rawPath: norm.rawPath,
            normalizedPath: norm.normalizedPath,
            isRelativeOrInternal: norm.isRelativeOrInternal,
            line,
          });
        }
      }
      continue;
    }

    if (fnTarget.type === 'identifier') {
      const calleeName = fnTarget.text.trim();
      if (!ignoredWrapperCallees.has(calleeName) && args[0]) {
        const resolvedArg0 =
          args[0].type === 'identifier' && activeConsts[args[0].text]
            ? activeConsts[args[0].text]
            : resolveTsStringExprText(args[0].text, activeConsts);
        const stripped = stripQuotes(resolvedArg0.trim());
        if (stripped.startsWith('/') || /^(?:https?|wss?):\/\//i.test(stripped)) {
          let method: HttpMethod = 'GET';
          if (args[1]) {
            const mMatch = /method\s*:\s*['"]([A-Za-z]+)['"]/i.exec(args[1].text);
            if (mMatch && HTTP_METHODS_LOWER.has(mMatch[1].toLowerCase())) {
              method = mMatch[1].toUpperCase() as HttpMethod;
            }
          }
          wrapperCalls.push({
            symbolId: enclosingSymId,
            calleeName,
            argExpr: resolvedArg0,
            method,
            line,
          });
        }
      }
      continue;
    }

    if (fnTarget.type !== 'member_expression') continue;
    const objText = fnTarget.childForFieldName('object')?.text?.trim() ?? '';
    const propText = fnTarget.childForFieldName('property')?.text?.trim().toLowerCase() ?? '';
    const baseObj = objText.split('.').pop()?.toLowerCase() ?? '';

    // 4. Express router mount: app.use('/api/tasks', tasksRouter)
    if (propText === 'use' && args.length >= 2 && (baseObj === 'app' || baseObj === 'router' || baseObj === 'server')) {
      const norm = normalizeEndpointPath(args[0].text);
      if (norm && args[1].type === 'identifier') {
        routerMounts.push({
          routerRef: args[1].text.trim(),
          prefix: norm.rawPath,
          line,
        });
      }
      continue;
    }

    // 5. Express/Fastify producer route: app.get('/api/tasks', handler)
    const isServerObj =
      baseObj === 'app' || baseObj === 'router' || baseObj === 'server' || baseObj === 'fastify';
    const isRouteCall =
      isServerObj &&
      (HTTP_METHODS_LOWER.has(propText) || propText === 'ws' || propText === 'all') &&
      args.length >= 2 &&
      (args[0].type === 'string' || args[0].type === 'template_string');

    if (isRouteCall) {
      const norm = normalizeEndpointPath(args[0].text);
      if (norm) {
        const method: HttpMethod =
          propText === 'ws'
            ? 'WS'
            : propText === 'all'
              ? 'ANY'
              : (propText.toUpperCase() as HttpMethod);

        const lastArg = args[args.length - 1];
        let targetSymbol =
          lastArg.type === 'identifier'
            ? symbols.find((s) => s.name === lastArg.text)
            : undefined;

        if (targetSymbol) {
          targetSymbol.kind = 'route';
          if (!targetSymbol.tags.includes('route')) targetSymbol.tags.push('route');
        } else {
          // Inline route callback -> register deterministic route symbol
          const routeName = `${method} ${norm.normalizedPath}`;
          const startLine = node.startPosition.row + 1;
          const endLine = node.endPosition.row + 1;
          const id = makeUniqueId(routeName, startLine);
          const astText = collapseWs(node.text);
          const inlineSym: ParsedSymbol = {
            id,
            kind: 'route',
            name: routeName,
            qualifiedName: routeName,
            superclasses: [],
            startLine,
            endLine,
            decorators: [`${objText}.${propText}(${norm.rawPath})`],
            isAsync: node.text.includes('async'),
            isHook: false,
            params: [],
            complexity: 1,
            calls: [],
            stateMutations: [],
            dataFlowRefs: [],
            astNormalizedText: astText,
            contentHash: sha256(astText),
            sourceSnippet: sliceSnippet(content, startLine, endLine),
            tags: ['route'],
            astHazards: [],
          };
          symbols.push(inlineSym);
          targetSymbol = inlineSym;
        }

        producers.push({
          symbolId: targetSymbol.id,
          routerVar: objText,
          method,
          rawPath: norm.rawPath,
          normalizedPath: norm.normalizedPath,
          line,
        });
      }
      continue;
    }

    // 6. Consumer HTTP client call: axios.post(url), apiClient.get(url)
    if (HTTP_METHODS_LOWER.has(propText) && args[0]) {
      const resolvedArg0 =
        args[0].type === 'identifier' && activeConsts[args[0].text]
          ? activeConsts[args[0].text]
          : resolveTsStringExprText(args[0].text, activeConsts);
      const norm = normalizeEndpointPath(resolvedArg0);
      if (
        norm &&
        (httpClientReceivers.has(baseObj) ||
          baseObj.includes('api') ||
          baseObj.includes('http') ||
          baseObj.includes('client') ||
          norm.isRelativeOrInternal)
      ) {
        consumers.push({
          symbolId: enclosingSymId,
          method: propText.toUpperCase() as HttpMethod,
          rawPath: norm.rawPath,
          normalizedPath: norm.normalizedPath,
          isRelativeOrInternal: norm.isRelativeOrInternal,
          line,
        });
      }
    } else if (!ignoredWrapperCallees.has(baseObj) && args[0]) {
      const rawPropName = fnTarget.childForFieldName('property')?.text?.trim() ?? '';
      const resolvedArg0 =
        args[0].type === 'identifier' && activeConsts[args[0].text]
          ? activeConsts[args[0].text]
          : resolveTsStringExprText(args[0].text, activeConsts);
      const stripped = stripQuotes(resolvedArg0.trim());
      if (stripped.startsWith('/') || /^(?:https?|wss?):\/\//i.test(stripped)) {
        let method: HttpMethod = 'GET';
        if (args[1]) {
          const mMatch = /method\s*:\s*['"]([A-Za-z]+)['"]/i.exec(args[1].text);
          if (mMatch && HTTP_METHODS_LOWER.has(mMatch[1].toLowerCase())) {
            method = mMatch[1].toUpperCase() as HttpMethod;
          }
        }
        wrapperCalls.push({
          symbolId: enclosingSymId,
          calleeName: rawPropName,
          receiver: objText,
          argExpr: resolvedArg0,
          method,
          line,
        });
      }
    }
  }
}

const WORKFLOW_CALL_NAMES = new Set([
  'add_node',
  'add_edge',
  'add_conditional_edges',
  'set_entry_point',
  'set_finish_point',
]);

function cleanWorkflowEndpointKey(raw: string): string {
  const trimmed = raw.trim().replace(/^[fFrRuUbB]{1,2}(['"`])/, '$1');
  const unquoted = stripQuotes(trimmed).trim();
  const dotIdx = unquoted.lastIndexOf('.');
  if (
    (unquoted.endsWith('.END') || unquoted === 'END') ||
    (unquoted.endsWith('.START') || unquoted === 'START')
  ) {
    return dotIdx !== -1 ? unquoted.slice(dotIdx + 1) : unquoted;
  }
  return unquoted;
}

function unwrapExprIdentifiers(
  exprNode: Parser.SyntaxNode,
): { wrapperCallees: string[]; handlerIdentifiers: string[] } {
  const wrapperCallees: string[] = [];
  const handlerIdentifiers: string[] = [];

  const walk = (n: Parser.SyntaxNode): void => {
    if (n.type === 'comment') return;

    if (n.type === 'call' || n.type === 'call_expression') {
      const fnNode = n.childForFieldName('function');
      if (fnNode) {
        if (fnNode.type === 'attribute') {
          const attr = fnNode.childForFieldName('attribute')?.text;
          if (attr) wrapperCallees.push(attr);
        } else if (fnNode.type === 'member_expression') {
          const prop = fnNode.childForFieldName('property')?.text;
          if (prop) wrapperCallees.push(prop);
        } else if (fnNode.type === 'identifier') {
          wrapperCallees.push(fnNode.text);
        }
      }
      const argsNode = n.childForFieldName('arguments');
      if (argsNode) {
        for (const arg of argsNode.namedChildren) {
          walk(arg);
        }
      }
      return;
    }

    if (n.type === 'keyword_argument') {
      const val = n.childForFieldName('value');
      if (val) walk(val);
      return;
    }

    if (n.type === 'attribute') {
      const attr = n.childForFieldName('attribute');
      if (attr) handlerIdentifiers.push(attr.text);
      return;
    }

    if (n.type === 'member_expression') {
      const prop = n.childForFieldName('property');
      if (prop) handlerIdentifiers.push(prop.text);
      return;
    }

    if (n.type === 'identifier') {
      handlerIdentifiers.push(n.text);
      return;
    }

    for (const child of n.namedChildren) {
      walk(child);
    }
  };

  walk(exprNode);
  return {
    wrapperCallees: Array.from(new Set(wrapperCallees)),
    handlerIdentifiers: Array.from(new Set(handlerIdentifiers)),
  };
}

function extractWorkflowDictPairs(
  dictNode: Parser.SyntaxNode,
): Array<{ condition: string; targetKey: string }> {
  const pairs: Array<{ condition: string; targetKey: string }> = [];
  for (const child of dictNode.namedChildren) {
    if (child.type === 'pair') {
      const keyNode = child.childForFieldName('key');
      const valNode = child.childForFieldName('value');
      if (keyNode && valNode) {
        const condition = stripQuotes(keyNode.text.trim());
        const targetKey = cleanWorkflowEndpointKey(valNode.text);
        if (condition && targetKey) {
          pairs.push({ condition, targetKey });
        }
      }
    }
  }
  return pairs;
}

function collectWorkflowWirings(
  root: Parser.SyntaxNode,
  symbols: ParsedSymbol[],
  lang: 'python' | 'ts',
): ParsedWorkflowWiring[] {
  const wirings: ParsedWorkflowWiring[] = [];
  const callType = lang === 'python' ? 'call' : 'call_expression';

  for (const callNode of root.descendantsOfType(callType)) {
    // Ensure call is not inside a comment (comments are separate tokens, but guard anyway)
    if (callNode.parent?.type === 'comment') continue;

    const fnTarget = callNode.childForFieldName('function');
    const argsNode = callNode.childForFieldName('arguments');
    if (!fnTarget || !argsNode) continue;

    let methodName = '';
    if (fnTarget.type === 'attribute') {
      methodName = fnTarget.childForFieldName('attribute')?.text ?? '';
    } else if (fnTarget.type === 'member_expression') {
      methodName = fnTarget.childForFieldName('property')?.text ?? '';
    } else if (fnTarget.type === 'identifier') {
      methodName = fnTarget.text;
    }

    if (!WORKFLOW_CALL_NAMES.has(methodName)) continue;

    const line = callNode.startPosition.row + 1;
    const enclosingSymbolId = findEnclosingSymbolId(symbols, line);
    const posArgs: Parser.SyntaxNode[] = [];
    const kwArgs = new Map<string, Parser.SyntaxNode>();

    for (const arg of argsNode.namedChildren) {
      if (arg.type === 'keyword_argument') {
        const k = arg.childForFieldName('name')?.text;
        const v = arg.childForFieldName('value');
        if (k && v) kwArgs.set(k, v);
      } else {
        posArgs.push(arg);
      }
    }

    if (methodName === 'add_node') {
      const keyArg = kwArgs.get('node') ?? posArgs[0];
      const actionArg = kwArgs.get('action') ?? (posArgs.length >= 2 ? posArgs[1] : posArgs[0]);
      if (!keyArg) continue;
      const nodeKey = cleanWorkflowEndpointKey(keyArg.text);
      const unwrapped = actionArg
        ? unwrapExprIdentifiers(actionArg)
        : { wrapperCallees: [], handlerIdentifiers: [] };
      wirings.push({
        kind: 'add_node',
        enclosingSymbolId,
        line,
        nodeKey,
        wrapperCallees: unwrapped.wrapperCallees,
        handlerIdentifiers: unwrapped.handlerIdentifiers,
      });
    } else if (methodName === 'add_edge') {
      const fromArg = kwArgs.get('start_key') ?? posArgs[0];
      const toArg = kwArgs.get('end_key') ?? posArgs[1];
      if (!fromArg || !toArg) continue;
      wirings.push({
        kind: 'add_edge',
        enclosingSymbolId,
        line,
        fromKey: cleanWorkflowEndpointKey(fromArg.text),
        toKey: cleanWorkflowEndpointKey(toArg.text),
      });
    } else if (methodName === 'set_entry_point') {
      const keyArg = kwArgs.get('key') ?? posArgs[0];
      if (!keyArg) continue;
      wirings.push({
        kind: 'set_entry_point',
        enclosingSymbolId,
        line,
        fromKey: 'START',
        toKey: cleanWorkflowEndpointKey(keyArg.text),
      });
    } else if (methodName === 'set_finish_point') {
      const keyArg = kwArgs.get('key') ?? posArgs[0];
      if (!keyArg) continue;
      wirings.push({
        kind: 'set_finish_point',
        enclosingSymbolId,
        line,
        fromKey: cleanWorkflowEndpointKey(keyArg.text),
        toKey: 'END',
      });
    } else if (methodName === 'add_conditional_edges') {
      const srcArg = kwArgs.get('source') ?? posArgs[0];
      const routerArg = kwArgs.get('path') ?? posArgs[1];
      const mapArg = kwArgs.get('path_map') ?? posArgs[2];
      if (!srcArg || !routerArg) continue;

      const unwrappedRouter = unwrapExprIdentifiers(routerArg);
      const routerIdentifiers =
        unwrappedRouter.handlerIdentifiers.length > 0
          ? unwrappedRouter.handlerIdentifiers
          : unwrappedRouter.wrapperCallees;
      const conditionalMap =
        mapArg && (mapArg.type === 'dictionary' || mapArg.type === 'object')
          ? extractWorkflowDictPairs(mapArg)
          : [];

      wirings.push({
        kind: 'add_conditional_edges',
        enclosingSymbolId,
        line,
        fromKey: cleanWorkflowEndpointKey(srcArg.text),
        routerIdentifiers,
        wrapperCallees: unwrappedRouter.wrapperCallees,
        conditionalMap,
      });
    }
  }

  return wirings;
}

function collectComments(root: Parser.SyntaxNode): RawComment[] {
  return root.descendantsOfType('comment').map((c) => ({
    text: c.text,
    line: c.startPosition.row + 1,
  }));
}

function collectRawTokens(
  root: Parser.SyntaxNode,
  symbols: ParsedSymbol[],
  lang: 'python' | 'ts',
): {
  rawIdentifiers: RawIdentifierRef[];
  rawStringLiterals: RawStringLiteralRef[];
} {
  const rawIdentifiers: RawIdentifierRef[] = [];
  const rawStringLiterals: RawStringLiteralRef[] = [];

  const skipSubtreeTypes = new Set([
    'comment',
    'import_statement',
    'import_from_statement',
  ]);

  const walk = (node: Parser.SyntaxNode, inWorkflowWiring: boolean): void => {
    if (skipSubtreeTypes.has(node.type)) return;

    let nextInWorkflow = inWorkflowWiring;
    if (
      (lang === 'python' && node.type === 'call') ||
      (lang === 'ts' && node.type === 'call_expression')
    ) {
      const fnTarget = node.childForFieldName('function');
      const attrName =
        fnTarget?.type === 'attribute'
          ? fnTarget.childForFieldName('attribute')?.text
          : fnTarget?.type === 'member_expression'
            ? fnTarget.childForFieldName('property')?.text
            : fnTarget?.type === 'identifier'
              ? fnTarget.text
              : '';
      if (attrName && WORKFLOW_CALL_NAMES.has(attrName)) {
        nextInWorkflow = true;
      }

      if (fnTarget) {
        const line = node.startPosition.row + 1;
        const enclosingSymbolId = findEnclosingSymbolId(symbols, line);
        if (fnTarget.type === 'attribute' || fnTarget.type === 'member_expression') {
          const obj = fnTarget.childForFieldName('object');
          const prop =
            fnTarget.childForFieldName('attribute') ??
            fnTarget.childForFieldName('property');
          if (prop) {
            rawIdentifiers.push({
              name: prop.text,
              receiver: obj?.text,
              enclosingSymbolId,
              isCallTarget: true,
              line,
              isInsideWorkflowWiring: nextInWorkflow,
            });
          }
        } else if (fnTarget.type === 'identifier') {
          rawIdentifiers.push({
            name: fnTarget.text,
            enclosingSymbolId,
            isCallTarget: true,
            line,
            isInsideWorkflowWiring: nextInWorkflow,
          });
        }
      }
      const argsNode = node.childForFieldName('arguments');
      if (argsNode) {
        for (const arg of argsNode.namedChildren) {
          walk(arg, nextInWorkflow);
        }
      }
      return;
    }

    // Skip declaration-name positions
    const parent = node.parent;
    if (node.type === 'identifier' && parent) {
      const isDeclName =
        ((parent.type === 'function_definition' ||
          parent.type === 'class_definition' ||
          parent.type === 'function_declaration' ||
          parent.type === 'class_declaration' ||
          parent.type === 'method_definition' ||
          parent.type === 'keyword_argument') &&
          parent.childForFieldName('name')?.id === node.id) ||
        parent.type === 'parameters' ||
        parent.type === 'formal_parameters' ||
        parent.type === 'typed_parameter' ||
        parent.type === 'default_parameter' ||
        parent.type === 'required_parameter' ||
        parent.type === 'optional_parameter';

      if (!isDeclName) {
        const line = node.startPosition.row + 1;
        rawIdentifiers.push({
          name: node.text,
          enclosingSymbolId: findEnclosingSymbolId(symbols, line),
          isCallTarget: false,
          line,
          isInsideWorkflowWiring: nextInWorkflow,
        });
      }
      return;
    }

    if (
      node.type === 'string' ||
      node.type === 'template_string' ||
      node.type === 'concatenated_string'
    ) {
      const line = node.startPosition.row + 1;
      rawStringLiterals.push({
        rawText: node.text,
        enclosingSymbolId: findEnclosingSymbolId(symbols, line),
        line,
      });
    }

    for (const child of node.namedChildren) {
      walk(child, nextInWorkflow);
    }
  };

  walk(root, false);
  return { rawIdentifiers, rawStringLiterals };
}

/**
 * Phase 1: Build a flat workspace-wide catalog of all defined symbols, constants, routes, and workflow keys.
 */
export function buildGlobalCatalog(files: ParsedFileResult[]): GlobalSymbolCatalog {
  const entries: CatalogSymbolEntry[] = [];
  const byName = new Map<string, CatalogSymbolEntry[]>();
  const byId = new Map<string, CatalogSymbolEntry>();
  const byRoutePath = new Map<string, CatalogSymbolEntry[]>();
  const workflowKeys = new Map<string, CatalogSymbolEntry[]>();

  const pushEntry = (entry: CatalogSymbolEntry): void => {
    entries.push(entry);
    if (!byId.has(entry.symbolId)) {
      byId.set(entry.symbolId, entry);
    }
    const nameList = byName.get(entry.name) ?? [];
    nameList.push(entry);
    byName.set(entry.name, nameList);
    if (entry.normalizedPath) {
      const routeList = byRoutePath.get(entry.normalizedPath) ?? [];
      routeList.push(entry);
      byRoutePath.set(entry.normalizedPath, routeList);
    }
    if (entry.kind === 'workflow_key') {
      const wfList = workflowKeys.get(entry.name) ?? [];
      wfList.push(entry);
      workflowKeys.set(entry.name, wfList);
    }
  };

  for (const file of files) {
    const producerBySym = new Map(
      file.endpointProducers.map((p) => [p.symbolId, p]),
    );

    for (const sym of file.symbols) {
      const prod = producerBySym.get(sym.id);
      const kind: CatalogEntryKind =
        sym.kind === 'route'
          ? 'route'
          : sym.kind === 'ui_component'
            ? 'ui_component'
            : sym.kind === 'class'
              ? 'class'
              : sym.parentSymbolId
                ? 'method'
                : 'function';

      pushEntry({
        symbolId: sym.id,
        name: sym.name,
        qualifiedName: sym.qualifiedName,
        filePath: file.relPath,
        line: sym.startLine,
        kind,
        normalizedPath: prod?.normalizedPath,
      });
    }

    for (const constName of Object.keys(file.stringConstants)) {
      pushEntry({
        symbolId: `const:${file.relPath}#${constName}`,
        name: constName,
        qualifiedName: constName,
        filePath: file.relPath,
        line: 1,
        kind: 'constant',
      });
    }

    for (const w of file.workflowWirings) {
      if (w.kind === 'add_node' && w.nodeKey) {
        pushEntry({
          symbolId: `wfkey:${file.relPath}#${w.nodeKey}`,
          name: w.nodeKey,
          qualifiedName: w.nodeKey,
          filePath: file.relPath,
          line: w.line,
          kind: 'workflow_key',
        });
      }
    }
  }

  return {
    entries,
    byName,
    byId,
    byRoutePath,
    workflowKeys,
  };
}

/**
 * Phase 2: Scan a file's AST tokens and comments against the Phase 1 catalog,
 * classifying each match by enclosing AST context.
 */
export function scanContextualOccurrences(
  file: ParsedFileResult,
  catalog: GlobalSymbolCatalog,
  importedFiles: Set<string> = new Set(),
): ContextualOccurrence[] {
  const occurrences: ContextualOccurrence[] = [];
  const seenKeys = new Set<string>();

  const resolveCatalogEntry = (name: string): CatalogSymbolEntry | undefined => {
    const candidates = catalog.byName
      .get(name)
      ?.filter((e) => e.kind !== 'workflow_key');
    if (!candidates || candidates.length === 0) return undefined;
    const local = candidates.find((c) => c.filePath === file.relPath);
    if (local) return local;
    const imported = candidates.find((c) => importedFiles.has(c.filePath));
    if (imported) return imported;
    if (candidates.length === 1) return candidates[0];
    // Prefer functions/classes over constants when unambiguous
    const fnOrClass = candidates.filter((c) => c.kind !== 'constant');
    return fnOrClass.length === 1 ? fnOrClass[0] : candidates[0];
  };

  const pushOcc = (occ: ContextualOccurrence): void => {
    const key = `${occ.context}:${occ.filePath}:${occ.line}:${occ.sourceSymbolId ?? ''}:${occ.targetSymbolId ?? occ.targetName}:${occ.fromKey ?? ''}:${occ.toKey ?? ''}:${occ.conditionLabel ?? ''}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    occurrences.push(occ);
  };

  // 1. Commented references (never emit active edges)
  for (const comment of file.rawComments) {
    const words = comment.text.match(/[A-Za-z_]\w*/g);
    if (!words) continue;
    const uniqueWords = new Set(words);
    for (const word of uniqueWords) {
      if (word.length < 2) continue;
      const entry = resolveCatalogEntry(word);
      if (entry && entry.kind !== 'constant') {
        pushOcc({
          context: 'comment',
          targetSymbolId: entry.symbolId,
          targetName: entry.name,
          filePath: file.relPath,
          line: comment.line,
          rawText: comment.text,
        });
      }
    }
  }

  // 2. Workflow wiring occurrences (add_node, add_edge, add_conditional_edges, set_entry_point)
  const workflowLinesCovered = new Set<string>();
  for (const w of file.workflowWirings) {
    const sourceSymId = w.enclosingSymbolId ?? `file:${file.relPath}`;

    for (const wrapperName of w.wrapperCallees ?? []) {
      const wrapperEntry = resolveCatalogEntry(wrapperName);
      if (wrapperEntry) {
        workflowLinesCovered.add(`${w.line}:${wrapperName}`);
        pushOcc({
          context: 'function_call',
          targetSymbolId: wrapperEntry.symbolId,
          targetName: wrapperEntry.name,
          sourceSymbolId: sourceSymId,
          filePath: file.relPath,
          line: w.line,
        });
      }
    }

    if (w.kind === 'add_node' && w.nodeKey) {
      const candidateNames = [
        ...(w.handlerIdentifiers ?? []),
        w.nodeKey,
      ];
      // Prefer an identifier matching nodeKey, otherwise first cataloged handler identifier
      let boundEntry: CatalogSymbolEntry | undefined;
      for (const name of candidateNames) {
        const entry = resolveCatalogEntry(name);
        if (entry && (entry.kind === 'function' || entry.kind === 'method' || entry.kind === 'class' || entry.kind === 'ui_component')) {
          if (name === w.nodeKey) {
            boundEntry = entry;
            break;
          }
          if (!boundEntry && !(w.wrapperCallees ?? []).includes(name)) {
            boundEntry = entry;
          }
        }
      }
      if (boundEntry) {
        workflowLinesCovered.add(`${w.line}:${boundEntry.name}`);
      }
      pushOcc({
        context: 'workflow_wiring',
        workflowKind: w.kind,
        workflowNodeKey: w.nodeKey,
        targetSymbolId: boundEntry?.symbolId,
        targetName: boundEntry?.name ?? w.nodeKey,
        sourceSymbolId: sourceSymId,
        filePath: file.relPath,
        line: w.line,
      });
    } else if (
      (w.kind === 'add_edge' ||
        w.kind === 'set_entry_point' ||
        w.kind === 'set_finish_point') &&
      w.fromKey &&
      w.toKey
    ) {
      pushOcc({
        context: 'workflow_wiring',
        workflowKind: w.kind,
        fromKey: w.fromKey,
        toKey: w.toKey,
        targetName: `${w.fromKey}->${w.toKey}`,
        sourceSymbolId: sourceSymId,
        filePath: file.relPath,
        line: w.line,
      });
    } else if (w.kind === 'add_conditional_edges' && w.fromKey) {
      let routerEntry: CatalogSymbolEntry | undefined;
      for (const rName of w.routerIdentifiers ?? []) {
        const cand = resolveCatalogEntry(rName);
        if (cand && (cand.kind === 'function' || cand.kind === 'method')) {
          routerEntry = cand;
          break;
        }
      }
      if (routerEntry) {
        workflowLinesCovered.add(`${w.line}:${routerEntry.name}`);
        pushOcc({
          context: 'workflow_wiring',
          workflowKind: w.kind,
          fromKey: w.fromKey,
          targetSymbolId: routerEntry.symbolId,
          targetName: routerEntry.name,
          routerSymbolId: routerEntry.symbolId,
          routerName: routerEntry.name,
          sourceSymbolId: sourceSymId,
          filePath: file.relPath,
          line: w.line,
        });
      }
      for (const branch of w.conditionalMap ?? []) {
        pushOcc({
          context: 'workflow_wiring',
          workflowKind: w.kind,
          fromKey: w.fromKey,
          toKey: branch.targetKey,
          conditionLabel: branch.condition,
          routerSymbolId: routerEntry?.symbolId,
          routerName: routerEntry?.name ?? w.routerIdentifiers?.[0],
          targetName: `${w.fromKey}->${branch.targetKey}`,
          sourceSymbolId: sourceSymId,
          filePath: file.relPath,
          line: w.line,
        });
      }
    }
  }

  // 3. Active identifier references (function_call / value_reference)
  for (const ref of file.rawIdentifiers) {
    if (ref.isInsideWorkflowWiring && workflowLinesCovered.has(`${ref.line}:${ref.name}`)) {
      continue;
    }
    const entry = resolveCatalogEntry(ref.name);
    if (!entry) continue;
    // Skip self-declaration line
    if (entry.filePath === file.relPath && entry.line === ref.line) {
      continue;
    }
    if (ref.enclosingSymbolId === entry.symbolId && ref.isCallTarget) {
      // Allow recursive call edge
    }

    pushOcc({
      context: ref.isCallTarget ? 'function_call' : 'value_reference',
      targetSymbolId: entry.symbolId,
      targetName: entry.name,
      sourceSymbolId: ref.enclosingSymbolId ?? `file:${file.relPath}`,
      filePath: file.relPath,
      line: ref.line,
    });
  }

  // 4. Endpoint keyword string matches
  for (const strRef of file.rawStringLiterals) {
    const norm = normalizeEndpointPath(strRef.rawText);
    if (!norm) continue;
    const exactRoutes = catalog.byRoutePath.get(norm.normalizedPath) ?? [];
    for (const r of exactRoutes) {
      if (r.filePath === file.relPath && r.line === strRef.line) continue;
      pushOcc({
        context: 'endpoint_keyword',
        targetSymbolId: r.symbolId,
        targetName: r.normalizedPath ?? r.name,
        sourceSymbolId: strRef.enclosingSymbolId ?? `file:${file.relPath}`,
        filePath: file.relPath,
        line: strRef.line,
        rawText: strRef.rawText,
      });
    }
  }

  return occurrences;
}
