import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GraphBuilder } from './graph/GraphBuilder';
import { WorkspaceWatcher } from './graph/WorkspaceWatcher';
import { ProjectLensDetector } from './parser/ProjectLensDetector';
import { normalizeRelPath, TreeSitterEngine } from './parser/TreeSitterEngine';
import { CoDevAnnotator } from './ai/CoDevAnnotator';
import { VisualizerPanel, ViewState } from './webview/VisualizerPanel';

export function activate(context: vscode.ExtensionContext): void {
  const wasmDir = vscode.Uri.joinPath(context.extensionUri, 'dist', 'wasm').fsPath;
  const engine = new TreeSitterEngine(wasmDir);
  const lensDetector = new ProjectLensDetector();
  const graphBuilder = new GraphBuilder();

  let hasScanned = false;
  let scanPromise: Promise<void> | null = null;
  let lastActiveFileRelPath: string | undefined;

  const getWorkspaceRoot = (): string | undefined =>
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  const syncAiContextFile = async (): Promise<void> => {
    const enabled = vscode.workspace
      .getConfiguration('codepulse')
      .get<boolean>('syncAiContextFile', true);
    if (!enabled) return;

    const root = getWorkspaceRoot();
    if (!root) return;

    try {
      const vscodeDir = path.join(root, '.vscode');
      await fs.promises.mkdir(vscodeDir, { recursive: true });
      const contextPath = path.join(vscodeDir, '.codepulse-context.md');
      await fs.promises.writeFile(
        contextPath,
        graphBuilder.generateAiContextMarkdown(),
        'utf8',
      );
    } catch {
      // Non-fatal if workspace directory is read-only
    }
  };

  graphBuilder.setOnRebuildListener(() => {
    void syncAiContextFile();
  });

  const copyAiContextToClipboard = async (): Promise<void> => {
    const markdown = graphBuilder.generateAiContextMarkdown();
    await vscode.env.clipboard.writeText(markdown);
    const panel = VisualizerPanel.getInstance();
    if (panel) {
      panel.postToast('Copied live architecture context for AI');
    } else {
      void vscode.window.showInformationMessage(
        'Copied live architecture context for AI',
      );
    }
  };

  const getWorkspaceName = (): string =>
    vscode.workspace.workspaceFolders?.[0]?.name ?? 'Workspace';

  const getActiveEditorRelPath = (): string | undefined => {
    const root = getWorkspaceRoot();
    const editor = vscode.window.activeTextEditor;
    if (!root || !editor || editor.document.uri.scheme !== 'file') {
      return undefined;
    }
    const rel = normalizeRelPath(path.relative(root, editor.document.uri.fsPath));
    return rel.startsWith('..') ? undefined : rel;
  };

  const initialAutoFollow = vscode.workspace
    .getConfiguration('codepulse')
    .get<boolean>('autoFollowActiveEditor', true);

  let currentViewState: ViewState = {
    zoomLevel: 'L1_SYSTEM',
    focusPath: undefined,
    depthRange: [0, 3],
    lensOverride: 'AUTO',
    autoFollowActiveEditor: initialAutoFollow,
  };

  const annotator = new CoDevAnnotator({
    onNodeAnnotated: (nodeId, hash, annotation) => {
      const node = graphBuilder.getNodeById(nodeId);
      if (node && node.hash === hash) {
        node.annotation = annotation;
      }
      VisualizerPanel.getInstance()?.postNodeAnnotated(nodeId, hash, annotation);
    },
    onStatusUpdated: (status) => {
      VisualizerPanel.getInstance()?.postAiStatus(status);
    },
    onQueueStatusUpdated: (queueStatus) => {
      VisualizerPanel.getInstance()?.postQueueStatus(queueStatus);
    },
    onErrorNotice: (message) => {
      VisualizerPanel.getInstance()?.postError(message);
    },
  });

  const getActiveLens = () => {
    const state = VisualizerPanel.getInstance()?.getViewState() ?? currentViewState;
    if (state.lensOverride !== 'AUTO') {
      return state.lensOverride;
    }
    return watcher.getLastLensResult()?.lens ?? 'GENERIC_MODULAR';
  };

  const publishSnapshot = (isPassiveViewChange = false): void => {
    const panel = VisualizerPanel.getInstance();
    if (!panel) return;

    const state = panel.getViewState();
    currentViewState = state;

    const workspaceRoot = getWorkspaceRoot();
    const activeEditor = vscode.window.activeTextEditor;
    let activeNodeId: string | undefined;
    if (activeEditor && activeEditor.document.uri.scheme === 'file') {
      activeNodeId = graphBuilder.findNodeForEditorPosition(
        activeEditor.document.uri.fsPath,
        workspaceRoot,
        activeEditor.selection.active.line + 1,
      );
    }

    const activeLensOverride =
      state.lensOverride === 'AUTO' ? undefined : state.lensOverride;

    const snapshot = graphBuilder.getSubgraphForZoom(
      state.zoomLevel,
      state.focusPath,
      state.depthRange,
      activeLensOverride,
      annotator.getAiStatus(),
      getWorkspaceName(),
      activeNodeId,
    );

    panel.postSnapshot(snapshot);

    for (const amb of graphBuilder.getAmbiguousEndpoints()) {
      panel.postEndpointAmbiguity(
        amb.consumerEdgeKey,
        amb.method,
        amb.normalizedPath,
        amb.candidates,
      );
    }

    const activeRelPath = getActiveEditorRelPath();
    const triggerMode = vscode.workspace
      .getConfiguration('codepulse')
      .get<string>('aiTriggerMode', 'on-demand');

    const candidateNodes =
      triggerMode === 'active-file-only'
        ? graphBuilder.getAllNodes()
        : snapshot.nodes;

    annotator.enqueueVisibleNodes(
      candidateNodes,
      snapshot.activeLens,
      triggerMode === 'active-file-only' ? activeRelPath : snapshot.focusPath ?? activeRelPath,
      (id) => graphBuilder.getNodeContextForAI(id),
      isPassiveViewChange,
    );
  };

  const watcher = new WorkspaceWatcher(
    engine,
    lensDetector,
    graphBuilder,
    () => annotator.getCacheMap(),
    () => {
      const validHashes = new Set(graphBuilder.getAllNodes().map((n) => n.hash));
      annotator.pruneStaleHashes(validHashes);
      publishSnapshot(false);
    },
    () => annotator.getEndpointBindings(),
  );
  watcher.start();

  const ensureInitializedScan = async (): Promise<void> => {
    const root = getWorkspaceRoot();
    annotator.setWorkspaceRoot(root);
    await annotator.loadCache();

    if (hasScanned) return;
    if (!scanPromise) {
      scanPromise = watcher.fullScan().then(() => {
        hasScanned = true;
        scanPromise = null;
      });
    }
    await scanPromise;
  };

  const openPanel = async (overrideState?: Partial<ViewState>): Promise<void> => {
    if (overrideState) {
      currentViewState = { ...currentViewState, ...overrideState };
    }

    const panel = VisualizerPanel.createOrShow(
      context.extensionUri,
      currentViewState,
      {
        getWorkspaceRoot,
        resolveNodeForEditor: (absPath, line) =>
          graphBuilder.findNodeForEditorPosition(absPath, getWorkspaceRoot(), line),
        onWebviewReady: () => {
          void ensureInitializedScan().then(() => publishSnapshot(false));
        },
        onViewStateChanged: (nextState) => {
          currentViewState = nextState;
          publishSnapshot(true);
        },
        onRequestReanalyze: () => {
          hasScanned = false;
          void ensureInitializedScan().then(() => publishSnapshot(false));
        },
        onClearCache: () => {
          void vscode.commands.executeCommand('codepulse.clearCache');
        },
        onInspectNode: (nodeId) => {
          annotator.enqueueInspectedNode(
            nodeId,
            getActiveLens(),
            (id) => graphBuilder.getNodeContextForAI(id),
          );
        },
        onRequestAiAnalysis: (req) => {
          if (req.scope === 'node' && req.nodeId) {
            const target = graphBuilder.getNodeById(req.nodeId);
            if (!target) return;
            annotator.enqueueExplicitAnalysis(
              [target],
              getActiveLens(),
              target.filePath,
              (id) => graphBuilder.getNodeContextForAI(id),
              Boolean(req.forceRefresh),
            );
            return;
          }

          if (req.scope === 'active-file') {
            const targetFile = getActiveEditorRelPath() ?? currentViewState.focusPath;
            if (!targetFile) {
              VisualizerPanel.getInstance()?.postError(
                'Open a workspace file or focus a file in the graph before running Analyze File.',
              );
              return;
            }
            const fileNodes = graphBuilder
              .getAllNodes()
              .filter(
                (n) =>
                  n.filePath === targetFile &&
                  n.kind !== 'directory' &&
                  n.kind !== 'service_boundary',
              );
            if (fileNodes.length === 0) {
              VisualizerPanel.getInstance()?.postError(
                `No analyzable AST nodes found in ${targetFile}.`,
              );
              return;
            }
            annotator.enqueueExplicitAnalysis(
              fileNodes,
              getActiveLens(),
              targetFile,
              (id) => graphBuilder.getNodeContextForAI(id),
              Boolean(req.forceRefresh),
            );
          }
        },
        onResolveEndpointTarget: (consumerEdgeKey, targetNodeId) => {
          void annotator
            .setEndpointBinding(consumerEdgeKey, targetNodeId)
            .then(() => {
              const files = engine.getCachedFiles();
              const lastLens = watcher.getLastLensResult();
              if (lastLens) {
                graphBuilder.rebuild(
                  files,
                  lastLens,
                  annotator.getCacheMap(),
                  annotator.getEndpointBindings(),
                );
              }
              publishSnapshot(false);
            });
        },
        onCopyAiContext: () => {
          void copyAiContextToClipboard();
        },
      },
    );

    if (overrideState) {
      panel.updateViewState(overrideState, false);
    }

    await ensureInitializedScan();
    publishSnapshot(false);
  };

  // Auto-annotate nodes of the active editor file on editor switch (only in active-file-only / all-visible modes)
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      const panel = VisualizerPanel.getInstance();
      if (!panel) return;
      const activeRel = getActiveEditorRelPath();
      if (!activeRel || activeRel === lastActiveFileRelPath) return;
      lastActiveFileRelPath = activeRel;

      annotator.enqueueVisibleNodes(
        graphBuilder.getAllNodes(),
        getActiveLens(),
        activeRel,
        (id) => graphBuilder.getNodeContextForAI(id),
        false,
      );
    }),
  );

  // Command 1: Open Live Architecture Visualizer
  context.subscriptions.push(
    vscode.commands.registerCommand('codepulse.openVisualizer', async () => {
      await openPanel();
    }),
  );

  // Command 2: Zoom to Active File
  context.subscriptions.push(
    vscode.commands.registerCommand('codepulse.focusCurrentFile', async () => {
      const editor = vscode.window.activeTextEditor;
      const root = getWorkspaceRoot();
      if (!editor || !root || editor.document.uri.scheme !== 'file') {
        void vscode.window.showInformationMessage(
          'CodePulse: Open a workspace file to zoom into it.',
        );
        await openPanel();
        return;
      }

      const relPath = normalizeRelPath(
        path.relative(root, editor.document.uri.fsPath),
      );
      if (relPath.startsWith('..')) {
        void vscode.window.showInformationMessage(
          'CodePulse: Active file is outside the current workspace.',
        );
        return;
      }

      await openPanel({
        zoomLevel: 'L3_FILE',
        focusPath: relPath,
      });
    }),
  );

  // Command 3: Clear AI Annotation Cache
  context.subscriptions.push(
    vscode.commands.registerCommand('codepulse.clearCache', async () => {
      await annotator.clearCache();
      const files = engine.getCachedFiles();
      const lastLens = watcher.getLastLensResult();
      if (lastLens) {
        graphBuilder.rebuild(
          files,
          lastLens,
          annotator.getCacheMap(),
          annotator.getEndpointBindings(),
        );
      }
      publishSnapshot(false);
      void vscode.window.showInformationMessage(
        'CodePulse: AI annotation cache cleared.',
      );
    }),
  );

  // Command 4: Copy AI Architecture Context
  context.subscriptions.push(
    vscode.commands.registerCommand('codepulse.copyAiContext', async () => {
      await ensureInitializedScan();
      await copyAiContextToClipboard();
    }),
  );

  // React to settings changes
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('codepulse.geminiApiKey') ||
        e.affectsConfiguration('codepulse.geminiModel') ||
        e.affectsConfiguration('codepulse.provider') ||
        e.affectsConfiguration('codepulse.baseUrl') ||
        e.affectsConfiguration('codepulse.aiTriggerMode') ||
        e.affectsConfiguration('codepulse.maxRequestsPerMinute')
      ) {
        publishSnapshot(false);
      }
      if (e.affectsConfiguration('codepulse.autoFollowActiveEditor')) {
        const enabled = vscode.workspace
          .getConfiguration('codepulse')
          .get<boolean>('autoFollowActiveEditor', true);
        currentViewState.autoFollowActiveEditor = enabled;
        VisualizerPanel.getInstance()?.updateViewState(
          { autoFollowActiveEditor: enabled },
          false,
        );
      }
      if (e.affectsConfiguration('codepulse.syncAiContextFile')) {
        void syncAiContextFile();
      }
    }),
  );

  context.subscriptions.push(watcher, annotator, {
    dispose: () => engine.clearAll(),
  });
}

export function deactivate(): void {}
