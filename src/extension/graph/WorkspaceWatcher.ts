import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CoDevAnnotation } from '../../shared/protocol';
import { LensDetectionResult, ProjectLensDetector } from '../parser/ProjectLensDetector';
import {
  detectLanguage,
  normalizeRelPath,
  TreeSitterEngine,
} from '../parser/TreeSitterEngine';
import { GraphBuilder } from './GraphBuilder';

const SUPPORTED_GLOB = '**/*.{py,ts,tsx,js,jsx,kt,kts}';
const STANDALONE_CODE_GLOB = '**/*.{py,ts,tsx,js,jsx,kt,kts,cpp,cc,cxx,java}';

export class WorkspaceWatcher implements vscode.Disposable {
  private readonly engine: TreeSitterEngine;
  private readonly lensDetector: ProjectLensDetector;
  private readonly graphBuilder: GraphBuilder;
  private readonly getAnnotations: () => Map<string, CoDevAnnotation>;
  private readonly getEndpointBindings: () => Map<string, string>;
  private readonly onGraphUpdated: (lensResult: LensDetectionResult) => void;

  private readonly disposables: vscode.Disposable[] = [];
  private debounceTimer: NodeJS.Timeout | null = null;
  private pendingFiles = new Set<string>();
  private pendingDeletes = new Set<string>();
  private lastLensResult: LensDetectionResult | null = null;
  private standaloneCodeCount = 0;

  constructor(
    engine: TreeSitterEngine,
    lensDetector: ProjectLensDetector,
    graphBuilder: GraphBuilder,
    getAnnotations: () => Map<string, CoDevAnnotation>,
    onGraphUpdated: (lensResult: LensDetectionResult) => void,
    getEndpointBindings: () => Map<string, string> = () => new Map(),
  ) {
    this.engine = engine;
    this.lensDetector = lensDetector;
    this.graphBuilder = graphBuilder;
    this.getAnnotations = getAnnotations;
    this.onGraphUpdated = onGraphUpdated;
    this.getEndpointBindings = getEndpointBindings;
  }

  public getWorkspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  public getLastLensResult(): LensDetectionResult | null {
    return this.lastLensResult;
  }

  public start(): void {
    // 1. Debounced onDidSaveTextDocument (200ms)
    this.disposables.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.scheme !== 'file') return;
        if (!detectLanguage(doc.uri.fsPath)) return;
        if (this.isIgnoredPath(doc.uri.fsPath)) return;
        this.scheduleUpdate(doc.uri.fsPath, false);
      }),
    );

    // 2. FileSystemWatcher for create/delete/external changes
    const fsWatcher = vscode.workspace.createFileSystemWatcher(SUPPORTED_GLOB);
    this.disposables.push(fsWatcher);

    this.disposables.push(
      fsWatcher.onDidCreate((uri) => {
        if (this.isIgnoredPath(uri.fsPath)) return;
        this.scheduleUpdate(uri.fsPath, false);
      }),
    );

    this.disposables.push(
      fsWatcher.onDidChange((uri) => {
        if (this.isIgnoredPath(uri.fsPath)) return;
        this.scheduleUpdate(uri.fsPath, false);
      }),
    );

    this.disposables.push(
      fsWatcher.onDidDelete((uri) => {
        if (this.isIgnoredPath(uri.fsPath)) return;
        this.scheduleUpdate(uri.fsPath, true);
      }),
    );

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('codepulse.ignoreGlobs')) {
          void this.fullScan();
        }
      }),
    );
  }

  public async fullScan(): Promise<void> {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) {
      return;
    }

    this.engine.clearAll();
    const excludePattern = this.buildExcludeGlob();

    const [uris, standaloneUris] = await Promise.all([
      vscode.workspace.findFiles(SUPPORTED_GLOB, excludePattern, 600),
      vscode.workspace.findFiles(STANDALONE_CODE_GLOB, excludePattern, 20),
    ]);
    this.standaloneCodeCount = standaloneUris.length;

    await this.engine.initialize();

    for (const uri of uris) {
      if (this.isIgnoredPath(uri.fsPath)) continue;
      await this.parseUri(uri.fsPath, workspaceRoot);
    }

    await this.rebuildAndNotify(workspaceRoot);
  }

  private scheduleUpdate(absPath: string, isDelete: boolean): void {
    if (isDelete) {
      this.pendingFiles.delete(absPath);
      this.pendingDeletes.add(absPath);
    } else {
      this.pendingDeletes.delete(absPath);
      this.pendingFiles.add(absPath);
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushPendingUpdates();
    }, 200);
  }

  private async flushPendingUpdates(): Promise<void> {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) return;

    const toDelete = Array.from(this.pendingDeletes);
    const toParse = Array.from(this.pendingFiles);
    this.pendingDeletes.clear();
    this.pendingFiles.clear();

    for (const absPath of toDelete) {
      const rel = normalizeRelPath(path.relative(workspaceRoot, absPath));
      this.engine.invalidateFile(rel);
    }

    for (const absPath of toParse) {
      await this.parseUri(absPath, workspaceRoot);
    }

    await this.rebuildAndNotify(workspaceRoot);
  }

  private async parseUri(absPath: string, workspaceRoot: string): Promise<void> {
    try {
      const relPath = normalizeRelPath(path.relative(workspaceRoot, absPath));
      if (relPath.startsWith('..')) return;
      const content = await fs.promises.readFile(absPath, 'utf8');
      await this.engine.parseFile(relPath, absPath, content);
    } catch {
      // File may have been moved/deleted concurrently
    }
  }

  private async rebuildAndNotify(workspaceRoot: string): Promise<void> {
    const files = this.engine.getCachedFiles();
    const lensResult = await this.lensDetector.detect(
      workspaceRoot,
      files,
      Math.max(files.length, this.standaloneCodeCount),
    );
    this.lastLensResult = lensResult;
    this.graphBuilder.rebuild(
      files,
      lensResult,
      this.getAnnotations(),
      this.getEndpointBindings(),
    );
    this.onGraphUpdated(lensResult);
  }

  private getIgnoreGlobs(): string[] {
    const config = vscode.workspace.getConfiguration('codepulse');
    return config.get<string[]>('ignoreGlobs', [
      '**/node_modules/**',
      '**/.git/**',
      '**/.venv/**',
      '**/venv/**',
      '**/__pycache__/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
    ]);
  }

  private buildExcludeGlob(): string | undefined {
    const globs = this.getIgnoreGlobs().filter(Boolean);
    if (globs.length === 0) return undefined;
    return globs.length === 1 ? globs[0] : `{${globs.join(',')}}`;
  }

  private isIgnoredPath(absPath: string): boolean {
    const normalized = normalizeRelPath(absPath);
    const globs = this.getIgnoreGlobs();
    for (const g of globs) {
      const token = g
        .replace(/^\*\*\//, '')
        .replace(/\/\*\*$/, '')
        .replace(/\*/g, '');
      if (token && normalized.includes(`/${token}/`)) {
        return true;
      }
    }
    return false;
  }

  public dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
