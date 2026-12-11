import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  AiQueueStatus,
  CoDevAnnotation,
  GraphNode,
  GraphSnapshot,
  ProjectLens,
} from '../../shared/protocol';
import { NodeAIContext } from '../graph/GraphBuilder';

export type AiTriggerMode = 'on-demand' | 'active-file-only' | 'all-visible';
export type AiProvider = 'gemini' | 'openai-compatible';

interface QueuedTask {
  nodeId: string;
  hash: string;
  filePath: string;
  priority: number;
  lens: ProjectLens;
  context: NodeAIContext;
}

interface BatchItemResponse {
  id: string;
  annotation: CoDevAnnotation;
}

export interface AnnotatorConfig {
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  aiTriggerMode: AiTriggerMode;
  maxRequestsPerMinute: number;
}

export interface AnnotatorCallbacks {
  onNodeAnnotated: (nodeId: string, hash: string, annotation: CoDevAnnotation) => void;
  onStatusUpdated: (status: GraphSnapshot['aiStatus']) => void;
  onQueueStatusUpdated: (queueStatus: AiQueueStatus) => void;
  onErrorNotice: (message: string) => void;
}

class RateLimitError extends Error {
  public readonly retryAfterMs?: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_BASE_URL = 'http://localhost:11434/v1';
const DEFAULT_MAX_RPM = 10;
const WINDOW_MS = 60_000;
const MAX_CONCURRENCY = 1;
const MAX_BATCH_SIZE = 6;
const DEBOUNCE_MS = 1500;
const MAX_429_RETRIES = 4;
const BASE_BACKOFF_MS = 2000;

export class CoDevAnnotator implements vscode.Disposable {
  private readonly callbacks: AnnotatorCallbacks;
  private readonly cache = new Map<string, CoDevAnnotation>();
  private readonly endpointBindings = new Map<string, string>();
  private readonly pendingMap = new Map<string, QueuedTask>();
  private readonly inFlightHashes = new Set<string>();
  private requestTimestamps: number[] = [];

  private workspaceRoot: string | undefined;
  private debounceTimer: NodeJS.Timeout | null = null;
  private cooldownTicker: NodeJS.Timeout | null = null;
  private flushScheduled = false;
  private activeWorkers = 0;
  private cacheLoaded = false;
  private persistTimer: NodeJS.Timeout | null = null;
  private lastErrorNotifiedAt = 0;
  private generation = 0;

  constructor(callbacks: AnnotatorCallbacks) {
    this.callbacks = callbacks;
  }

  public setWorkspaceRoot(root: string | undefined): void {
    if (this.workspaceRoot !== root) {
      this.workspaceRoot = root;
      this.cacheLoaded = false;
      this.cache.clear();
      this.endpointBindings.clear();
    }
  }

  public getCacheMap(): Map<string, CoDevAnnotation> {
    return this.cache;
  }

  public getEndpointBindings(): Map<string, string> {
    return this.endpointBindings;
  }

  public async setEndpointBinding(
    consumerEdgeKey: string,
    targetNodeId: string,
  ): Promise<void> {
    this.endpointBindings.set(consumerEdgeKey, targetNodeId);
    await this.persistCacheNow();
  }

  public getQueueStatus(): AiQueueStatus {
    const cfg = this.getConfig();
    const now = Date.now();
    this.pruneRequestWindow(now);

    const used = this.requestTimestamps.length;
    const remainingQuotaInWindow = Math.max(0, cfg.maxRequestsPerMinute - used);
    let cooldownSeconds = 0;
    if (used >= cfg.maxRequestsPerMinute && this.requestTimestamps.length > 0) {
      const oldestExpiry = this.requestTimestamps[0] + WINDOW_MS;
      cooldownSeconds = Math.max(0, Math.ceil((oldestExpiry - now) / 1000));
    }

    return {
      queuedCount: this.pendingMap.size,
      inFlightCount: this.inFlightHashes.size,
      remainingQuotaInWindow,
      cooldownSeconds,
      maxRequestsPerMinute: cfg.maxRequestsPerMinute,
    };
  }

  public getAiStatus(): GraphSnapshot['aiStatus'] {
    const cfg = this.getConfig();
    const queueStatus = this.getQueueStatus();
    return {
      enabled: this.isProviderConfigured(cfg),
      model: cfg.model,
      pendingCount: queueStatus.queuedCount + queueStatus.inFlightCount,
      cachedCount: this.cache.size,
      queueStatus,
    };
  }

  public async loadCache(): Promise<void> {
    if (this.cacheLoaded || !this.workspaceRoot) return;
    this.cacheLoaded = true;
    const cacheFile = this.getCacheFilePath();
    if (!cacheFile) return;

    try {
      if (!fs.existsSync(cacheFile)) return;
      const raw = await fs.promises.readFile(cacheFile, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const [key, val] of Object.entries(parsed)) {
          if (key === 'endpointBindings' && val && typeof val === 'object') {
            for (const [edgeKey, targetId] of Object.entries(
              val as Record<string, unknown>,
            )) {
              if (typeof targetId === 'string') {
                this.endpointBindings.set(edgeKey, targetId);
              }
            }
            continue;
          }
          if (isValidAnnotation(val)) {
            this.cache.set(key, val);
          }
        }
      }
    } catch {
      this.cache.clear();
    }
  }

  /**
   * Invalidates stale hashes in `.vscode/.codepulse-cache.json` after AST rebuilds.
   */
  public pruneStaleHashes(validHashes: Set<string>): void {
    if (!this.cacheLoaded || validHashes.size === 0) return;
    let removed = false;
    for (const hash of Array.from(this.cache.keys())) {
      if (!validHashes.has(hash)) {
        this.cache.delete(hash);
        removed = true;
      }
    }
    if (removed) {
      this.schedulePersistCache();
      this.emitStatus();
    }
  }

  public async clearCache(): Promise<void> {
    this.generation += 1;
    this.cache.clear();
    this.endpointBindings.clear();
    this.pendingMap.clear();
    this.inFlightHashes.clear();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const cacheFile = this.getCacheFilePath();
    if (cacheFile && fs.existsSync(cacheFile)) {
      try {
        await fs.promises.unlink(cacheFile);
      } catch {
        // Ignore deletion errors
      }
    }
    this.emitStatus();
  }

  public enqueueVisibleNodes(
    visibleNodes: GraphNode[],
    activeLens: ProjectLens,
    activeEditorRelPath: string | undefined,
    getNodeContext: (nodeId: string) => NodeAIContext | undefined,
    isPassiveViewChange = false,
  ): void {
    const cfg = this.getConfig();
    if (!this.isProviderConfigured(cfg)) {
      this.pendingMap.clear();
      this.emitStatus();
      return;
    }

    // In on-demand mode, never fire automatic LLM requests on open/save/zoom/pan
    if (cfg.aiTriggerMode === 'on-demand') {
      return;
    }

    // In active-file-only mode, never fire background requests on passive zoom or pan
    if (cfg.aiTriggerMode === 'active-file-only' && isPassiveViewChange) {
      return;
    }

    let added = false;
    for (const node of visibleNodes) {
      if (node.kind === 'directory' || node.kind === 'service_boundary') continue;
      if (
        cfg.aiTriggerMode === 'active-file-only' &&
        (!activeEditorRelPath || node.filePath !== activeEditorRelPath)
      ) {
        continue;
      }

      if (this.enqueueTask(node, activeLens, activeEditorRelPath, getNodeContext, 0)) {
        added = true;
      }
    }

    if (added) {
      this.emitStatus();
      this.scheduleDrain();
    }
  }

  /**
   * Called on passive node inspection (clicking node in graph).
   * In `on-demand` mode this is a no-op; explicit clicks on Analyze use `enqueueExplicitAnalysis`.
   */
  public enqueueInspectedNode(
    nodeId: string,
    activeLens: ProjectLens,
    getNodeContext: (nodeId: string) => NodeAIContext | undefined,
  ): void {
    const cfg = this.getConfig();
    if (!this.isProviderConfigured(cfg) || cfg.aiTriggerMode === 'on-demand') {
      return;
    }

    const context = getNodeContext(nodeId);
    if (
      !context ||
      context.node.kind === 'directory' ||
      context.node.kind === 'service_boundary'
    ) {
      return;
    }

    const added = this.enqueueTask(
      context.node,
      activeLens,
      context.node.filePath,
      getNodeContext,
      50,
    );

    if (added) {
      this.emitStatus();
      this.scheduleDrain();
    }
  }

  /**
   * Explicit user-triggered AI analysis (works in all trigger modes, including `on-demand`).
   */
  public enqueueExplicitAnalysis(
    targetNodes: GraphNode[],
    activeLens: ProjectLens,
    focusPath: string | undefined,
    getNodeContext: (nodeId: string) => NodeAIContext | undefined,
    forceRefresh = false,
  ): void {
    const cfg = this.getConfig();
    if (!this.isProviderConfigured(cfg)) {
      this.callbacks.onErrorNotice(
        'Configure codepulse.geminiApiKey or switch codepulse.provider to openai-compatible before running AI analysis.',
      );
      return;
    }

    let cacheModified = false;
    let added = false;

    for (const node of targetNodes) {
      if (node.kind === 'directory' || node.kind === 'service_boundary') {
        continue;
      }
      if (forceRefresh && this.cache.delete(node.hash)) {
        cacheModified = true;
      }
      if (this.enqueueTask(node, activeLens, focusPath ?? node.filePath, getNodeContext, 100)) {
        added = true;
      }
    }

    if (cacheModified) {
      this.schedulePersistCache();
    }

    if (added) {
      this.emitStatus();
      this.scheduleDrain();
    } else {
      this.emitStatus();
    }
  }

  private enqueueTask(
    node: GraphNode,
    activeLens: ProjectLens,
    focusPath: string | undefined,
    getNodeContext: (nodeId: string) => NodeAIContext | undefined,
    priorityBoost: number,
  ): boolean {
    if (this.cache.has(node.hash)) return false;
    if (this.inFlightHashes.has(node.hash)) return false;

    const existing = this.pendingMap.get(node.hash);
    if (existing) {
      if (priorityBoost > 0 && existing.priority < 100 + priorityBoost) {
        existing.priority += priorityBoost;
      }
      return false;
    }

    const context = getNodeContext(node.id);
    if (!context || !context.sourceSnippet.trim()) return false;

    const isFocusedFile = Boolean(focusPath && node.filePath === focusPath);
    const isFocusedModule = Boolean(
      focusPath && node.filePath.startsWith(path.posix.dirname(focusPath) + '/'),
    );

    let priority = 10 + priorityBoost;
    if (isFocusedFile) priority = 100 + priorityBoost;
    else if (isFocusedModule) priority = 60 + priorityBoost;
    if (node.kind === 'route' || node.kind === 'agent_node') priority += 20;
    if (node.kind === 'file') priority -= 25;

    this.pendingMap.set(node.hash, {
      nodeId: node.id,
      hash: node.hash,
      filePath: node.filePath,
      priority,
      lens: activeLens,
      context,
    });
    return true;
  }

  private scheduleDrain(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.drainQueue();
    }, DEBOUNCE_MS);
  }

  private drainQueue(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;

    queueMicrotask(() => {
      this.flushScheduled = false;
      const cfg = this.getConfig();
      if (!this.isProviderConfigured(cfg)) {
        this.pendingMap.clear();
        this.emitStatus();
        return;
      }

      while (this.activeWorkers < MAX_CONCURRENCY && this.pendingMap.size > 0) {
        const batch = this.popNextFileBatch(MAX_BATCH_SIZE);
        if (batch.length === 0) break;

        this.activeWorkers += 1;
        for (const task of batch) {
          this.inFlightHashes.add(task.hash);
        }
        const gen = this.generation;
        this.emitStatus();

        void this.processBatchWithRetry(batch, cfg, gen).finally(() => {
          this.activeWorkers -= 1;
          for (const task of batch) {
            this.inFlightHashes.delete(task.hash);
          }
          this.emitStatus();
          if (this.pendingMap.size > 0 && gen === this.generation) {
            this.drainQueue();
          }
        });
      }
      this.emitStatus();
    });
  }

  /**
   * Pops up to `maxBatch` highest-priority uncached nodes sharing the same `filePath`.
   */
  private popNextFileBatch(maxBatch: number): QueuedTask[] {
    let leadTask: QueuedTask | undefined;
    for (const task of this.pendingMap.values()) {
      if (!leadTask || task.priority > leadTask.priority) {
        leadTask = task;
      }
    }
    if (!leadTask) return [];

    const sameFileTasks = Array.from(this.pendingMap.values())
      .filter((t) => t.filePath === leadTask!.filePath)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, maxBatch);

    for (const task of sameFileTasks) {
      this.pendingMap.delete(task.hash);
    }
    return sameFileTasks;
  }

  private pruneRequestWindow(now = Date.now()): void {
    const cutoff = now - WINDOW_MS;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0] <= cutoff) {
      this.requestTimestamps.shift();
    }
  }

  /**
   * Hard sliding-window rate limiter: ensures at most `maxRequestsPerMinute`
   * outgoing requests in any rolling 60,000ms window.
   */
  private async waitForSlidingWindowSlot(gen: number): Promise<boolean> {
    while (gen === this.generation) {
      const cfg = this.getConfig();
      const now = Date.now();
      this.pruneRequestWindow(now);

      if (this.requestTimestamps.length < cfg.maxRequestsPerMinute) {
        this.requestTimestamps.push(now);
        this.ensureCooldownTicker();
        this.emitStatus();
        return true;
      }

      const waitMs = Math.max(50, this.requestTimestamps[0] + WINDOW_MS - now);
      this.ensureCooldownTicker();
      this.emitStatus();
      await sleep(Math.min(waitMs, 1000));
    }
    return false;
  }

  private ensureCooldownTicker(): void {
    if (this.cooldownTicker) return;
    this.cooldownTicker = setInterval(() => {
      const now = Date.now();
      this.pruneRequestWindow(now);
      this.emitStatus();
      if (this.requestTimestamps.length === 0 && this.cooldownTicker) {
        clearInterval(this.cooldownTicker);
        this.cooldownTicker = null;
      }
    }, 1000);
  }

  private async processBatchWithRetry(
    batch: QueuedTask[],
    cfg: AnnotatorConfig,
    gen: number,
  ): Promise<void> {
    let attempt = 0;

    while (attempt <= MAX_429_RETRIES) {
      if (gen !== this.generation) return;

      const slotAcquired = await this.waitForSlidingWindowSlot(gen);
      if (!slotAcquired || gen !== this.generation) return;

      try {
        const results =
          cfg.provider === 'openai-compatible'
            ? await this.callOpenAiCompatibleBatch(batch, cfg)
            : await this.callGeminiBatch(batch, cfg);

        if (gen !== this.generation) return;

        const byId = new Map(batch.map((t) => [t.nodeId, t]));
        for (const item of results) {
          const task = byId.get(item.id);
          if (!task) continue;

          const existingAstHazards = task.context.node.annotation?.logicHazards ?? [];
          const merged: CoDevAnnotation = {
            ...item.annotation,
            logicHazards: Array.from(
              new Set([...existingAstHazards, ...item.annotation.logicHazards]),
            ),
          };

          this.cache.set(task.hash, merged);
          this.schedulePersistCache();
          this.callbacks.onNodeAnnotated(task.nodeId, task.hash, merged);
        }
        return;
      } catch (err) {
        if (gen !== this.generation) return;

        if (err instanceof RateLimitError && attempt < MAX_429_RETRIES) {
          const jitter = Math.floor(Math.random() * 400);
          const backoffMs =
            err.retryAfterMs ?? BASE_BACKOFF_MS * Math.pow(2, attempt) + jitter;
          this.notifyErrorThrottled(
            `Rate limited (429 RESOURCE_EXHAUSTED). Retrying batch in ${(
              backoffMs / 1000
            ).toFixed(1)}s...`,
          );
          await sleep(backoffMs);
          attempt += 1;
          continue;
        }

        const msg = err instanceof Error ? err.message : String(err);
        this.notifyErrorThrottled(`AI enrichment error (${cfg.provider}): ${msg}`);
        return;
      }
    }
  }

  private async callGeminiBatch(
    batch: QueuedTask[],
    cfg: AnnotatorConfig,
  ): Promise<BatchItemResponse[]> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      cfg.model,
    )}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;

    const prompt = buildBatchPrompt(batch);

    const body = {
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.15,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              id: { type: 'STRING' },
              annotation: {
                type: 'OBJECT',
                properties: {
                  technicalRole: { type: 'STRING' },
                  dataContract: { type: 'STRING' },
                  stateMutations: {
                    type: 'ARRAY',
                    items: { type: 'STRING' },
                  },
                  logicHazards: {
                    type: 'ARRAY',
                    items: { type: 'STRING' },
                  },
                  confidence: {
                    type: 'STRING',
                    enum: ['high', 'medium'],
                  },
                },
                required: [
                  'technicalRole',
                  'dataContract',
                  'stateMutations',
                  'logicHazards',
                  'confidence',
                ],
              },
            },
            required: ['id', 'annotation'],
          },
        },
      },
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        if (response.status === 429 || errBody.includes('RESOURCE_EXHAUSTED')) {
          throw new RateLimitError(
            `HTTP ${response.status}`,
            parseRetryAfterMs(response.headers.get('retry-after')),
          );
        }
        throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 160)}`);
      }

      const json = (await response.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };

      const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) return [];
      return parseBatchResponse(text);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async callOpenAiCompatibleBatch(
    batch: QueuedTask[],
    cfg: AnnotatorConfig,
  ): Promise<BatchItemResponse[]> {
    const cleanBase = cfg.baseUrl.replace(/\/+$/, '');
    const endpoint = `${cleanBase}/chat/completions`;
    const prompt = buildBatchPrompt(batch);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.apiKey) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }

    const body = {
      model: cfg.model,
      temperature: 0.15,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ],
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        if (response.status === 429 || errBody.includes('RESOURCE_EXHAUSTED')) {
          throw new RateLimitError(
            `HTTP ${response.status}`,
            parseRetryAfterMs(response.headers.get('retry-after')),
          );
        }
        throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 160)}`);
      }

      const json = (await response.json()) as {
        choices?: Array<{
          message?: { content?: string };
        }>;
      };

      const text = json.choices?.[0]?.message?.content;
      if (!text) return [];
      return parseBatchResponse(text);
    } finally {
      clearTimeout(timeout);
    }
  }

  private schedulePersistCache(): void {
    if (this.persistTimer || !this.workspaceRoot) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persistCacheNow();
    }, 800);
  }

  private async persistCacheNow(): Promise<void> {
    const cacheFile = this.getCacheFilePath();
    if (!cacheFile) return;

    try {
      await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
      const serializable: Record<string, unknown> = {};
      for (const [k, v] of this.cache.entries()) {
        serializable[k] = v;
      }
      if (this.endpointBindings.size > 0) {
        const bindingsObj: Record<string, string> = {};
        for (const [k, v] of this.endpointBindings.entries()) {
          bindingsObj[k] = v;
        }
        serializable.endpointBindings = bindingsObj;
      }
      await fs.promises.writeFile(
        cacheFile,
        JSON.stringify(serializable, null, 2),
        'utf8',
      );
    } catch {
      // Non-fatal cache write failure
    }
  }

  private getCacheFilePath(): string | undefined {
    if (!this.workspaceRoot) return undefined;
    return path.join(this.workspaceRoot, '.vscode', '.codepulse-cache.json');
  }

  private getConfig(): AnnotatorConfig {
    const cfg = vscode.workspace.getConfiguration('codepulse');
    const providerRaw = cfg.get<string>('provider', 'gemini');
    const provider: AiProvider =
      providerRaw === 'openai-compatible' ? 'openai-compatible' : 'gemini';
    const baseUrl =
      (cfg.get<string>('baseUrl', DEFAULT_BASE_URL) ?? DEFAULT_BASE_URL).trim() ||
      DEFAULT_BASE_URL;
    const apiKey = (cfg.get<string>('geminiApiKey', '') ?? '').trim();
    const model =
      (cfg.get<string>('geminiModel', DEFAULT_MODEL) ?? DEFAULT_MODEL).trim() ||
      DEFAULT_MODEL;
    const triggerRaw = cfg.get<string>('aiTriggerMode', 'on-demand');
    const aiTriggerMode: AiTriggerMode =
      triggerRaw === 'all-visible'
        ? 'all-visible'
        : triggerRaw === 'active-file-only'
          ? 'active-file-only'
          : 'on-demand';
    const rpmRaw = cfg.get<number>('maxRequestsPerMinute', DEFAULT_MAX_RPM);
    const maxRequestsPerMinute = Math.min(
      60,
      Math.max(1, Number.isFinite(rpmRaw) ? Math.floor(rpmRaw) : DEFAULT_MAX_RPM),
    );

    return {
      provider,
      baseUrl,
      apiKey,
      model,
      aiTriggerMode,
      maxRequestsPerMinute,
    };
  }

  private isProviderConfigured(cfg: AnnotatorConfig): boolean {
    if (cfg.provider === 'openai-compatible') {
      return cfg.baseUrl.length > 0;
    }
    return cfg.apiKey.length > 0;
  }

  private notifyErrorThrottled(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorNotifiedAt > 12000) {
      this.lastErrorNotifiedAt = now;
      this.callbacks.onErrorNotice(message);
    }
  }

  private emitStatus(): void {
    const aiStatus = this.getAiStatus();
    this.callbacks.onStatusUpdated(aiStatus);
    if (aiStatus.queueStatus) {
      this.callbacks.onQueueStatusUpdated(aiStatus.queueStatus);
    }
  }

  public dispose(): void {
    this.generation += 1;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.cooldownTicker) clearInterval(this.cooldownTicker);
  }
}

const SYSTEM_PROMPT = [
  'You are a Principal Systems & Staff Co-Developer annotating AST nodes in a live code architecture graph.',
  'Write strictly for the active developer—never produce generic beginner or README prose ("This function handles...").',
  'Use exact architectural, type-system, concurrency, and framework terminology (e.g. "Idempotent Async Session Factory", "Unbounded Fan-Out Coroutine", "Stale Closure Risk in Effect Hook", "Missing Auth Dependency Injection").',
  'Do NOT invent new files, functions, or edges. Analyze only the provided AST nodes, caller/callee signatures, and source snippets.',
  'Always respond with valid JSON matching the requested array schema.',
].join(' ');

function buildBatchPrompt(batch: QueuedTask[]): string {
  const filePath = batch[0]?.filePath ?? 'unknown';
  const lens = batch[0]?.lens ?? 'GENERIC_MODULAR';

  const nodeSections = batch.map((task, idx) => {
    const { node, sourceSnippet, callerSignatures, calleeSignatures } = task.context;
    return [
      `### Node ${idx + 1}`,
      `id: "${task.nodeId}"`,
      `kind: ${node.kind}`,
      `symbol: ${node.label}`,
      `location: ${node.filePath}:${node.startLine}-${node.endLine} (LOC=${node.metrics.loc}, CC=${node.metrics.complexity})`,
      `tags: ${(node.tags ?? []).join(', ') || 'none'}`,
      `incomingCallers: ${callerSignatures.length ? callerSignatures.join(' | ') : 'none'}`,
      `outgoingCallees: ${calleeSignatures.length ? calleeSignatures.join(' | ') : 'none'}`,
      `source:\n\`\`\`\n${sourceSnippet}\n\`\`\``,
    ].join('\n');
  });

  return [
    `Project Lens: ${lens}`,
    `File: ${filePath}`,
    `Annotate all ${batch.length} AST node(s) below. Return ONLY a JSON array where every element has the exact shape:`,
    `[{"id": "<node id>", "annotation": {"technicalRole": "3-8 word architectural role", "dataContract": "exact parameter/schema/return/error contract", "stateMutations": ["..."], "logicHazards": ["..."], "confidence": "high" | "medium"}}]`,
    nodeSections.join('\n\n'),
  ].join('\n\n');
}

function parseBatchResponse(rawText: string): BatchItemResponse[] {
  const cleaned = stripJsonFences(rawText);
  const parsed = JSON.parse(cleaned) as unknown;

  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidate = obj.annotations ?? obj.items ?? obj.results ?? obj.nodes;
    if (Array.isArray(candidate)) {
      list = candidate;
    }
  }

  const valid: BatchItemResponse[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !isValidAnnotation(rec.annotation)) {
      continue;
    }
    valid.push({
      id: rec.id,
      annotation: {
        technicalRole: rec.annotation.technicalRole.trim().slice(0, 140),
        dataContract: rec.annotation.dataContract.trim().slice(0, 320),
        stateMutations: rec.annotation.stateMutations
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 8),
        logicHazards: rec.annotation.logicHazards
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 8),
        confidence: rec.annotation.confidence,
      },
    });
  }
  return valid;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 60000);
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidAnnotation(val: unknown): val is CoDevAnnotation {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.technicalRole === 'string' &&
    typeof obj.dataContract === 'string' &&
    Array.isArray(obj.stateMutations) &&
    Array.isArray(obj.logicHazards) &&
    (obj.confidence === 'high' || obj.confidence === 'medium')
  );
}

