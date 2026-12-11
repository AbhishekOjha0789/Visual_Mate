import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  AiQueueStatus,
  CoDevAnnotation,
  EndpointCandidateTarget,
  ExtensionToWebviewMessage,
  GraphSnapshot,
  HttpMethod,
  ProjectLens,
  WebviewToExtensionMessage,
  ZoomLevel,
} from '../../shared/protocol';

export interface ViewState {
  zoomLevel: ZoomLevel;
  focusPath?: string;
  depthRange: [number, number];
  lensOverride: ProjectLens | 'AUTO';
  autoFollowActiveEditor: boolean;
}

export interface VisualizerHostCallbacks {
  getWorkspaceRoot: () => string | undefined;
  resolveNodeForEditor: (absPath: string, line: number) => string | undefined;
  onWebviewReady: () => void;
  onViewStateChanged: (state: ViewState) => void;
  onRequestReanalyze: () => void;
  onClearCache: () => void;
  onInspectNode: (nodeId: string) => void;
  onRequestAiAnalysis: (req: {
    scope: 'node' | 'active-file';
    nodeId?: string;
    forceRefresh?: boolean;
  }) => void;
  onResolveEndpointTarget: (consumerEdgeKey: string, targetNodeId: string) => void;
  onCopyAiContext: () => void;
}

export class VisualizerPanel implements vscode.Disposable {
  public static readonly viewType = 'codepulseViz.panel';

  private static instance: VisualizerPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly callbacks: VisualizerHostCallbacks;
  private readonly disposables: vscode.Disposable[] = [];
  private highlightDecoration: vscode.TextEditorDecorationType;
  private highlightTimer: NodeJS.Timeout | null = null;
  private cursorDebounceTimer: NodeJS.Timeout | null = null;

  private viewState: ViewState;

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    initialState: ViewState,
    callbacks: VisualizerHostCallbacks,
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.viewState = initialState;
    this.callbacks = callbacks;

    this.highlightDecoration = vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(56, 189, 248, 0.14)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      isWholeLine: true,
    });

    this.panel.webview.html = this.getHtmlForWebview(this.panel.webview);

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (msg: WebviewToExtensionMessage) => {
        void this.handleWebviewMessage(msg);
      },
      null,
      this.disposables,
    );

    // Editor sync: active file change
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        this.syncFromEditor(editor, true);
      }),
    );

    // Editor sync: cursor line change (debounced 120ms)
    this.disposables.push(
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (!this.viewState.autoFollowActiveEditor) return;
        if (this.cursorDebounceTimer) {
          clearTimeout(this.cursorDebounceTimer);
        }
        this.cursorDebounceTimer = setTimeout(() => {
          this.syncFromEditor(event.textEditor, false);
        }, 120);
      }),
    );
  }

  public static createOrShow(
    extensionUri: vscode.Uri,
    initialState: ViewState,
    callbacks: VisualizerHostCallbacks,
  ): VisualizerPanel {
    if (VisualizerPanel.instance) {
      VisualizerPanel.instance.panel.reveal(vscode.ViewColumn.Beside, true);
      return VisualizerPanel.instance;
    }

    const panel = vscode.window.createWebviewPanel(
      VisualizerPanel.viewType,
      'CodePulse Viz',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
      },
    );

    VisualizerPanel.instance = new VisualizerPanel(
      panel,
      extensionUri,
      initialState,
      callbacks,
    );
    return VisualizerPanel.instance;
  }

  public static getInstance(): VisualizerPanel | undefined {
    return VisualizerPanel.instance;
  }

  public getViewState(): ViewState {
    return { ...this.viewState };
  }

  public updateViewState(patch: Partial<ViewState>, notifyHost = true): void {
    this.viewState = {
      ...this.viewState,
      ...patch,
    };
    if (notifyHost) {
      this.callbacks.onViewStateChanged(this.getViewState());
    }
  }

  public postSnapshot(snapshot: GraphSnapshot): void {
    this.postMessage({
      type: 'GRAPH_SNAPSHOT',
      payload: snapshot,
    });
  }

  public postNodeAnnotated(
    nodeId: string,
    hash: string,
    annotation: CoDevAnnotation,
  ): void {
    this.postMessage({
      type: 'NODE_ANNOTATED',
      payload: { nodeId, hash, annotation },
    });
  }

  public postAiStatus(status: GraphSnapshot['aiStatus']): void {
    this.postMessage({
      type: 'AI_STATUS_UPDATED',
      payload: status,
    });
  }

  public postQueueStatus(queueStatus: AiQueueStatus): void {
    this.postMessage({
      type: 'AI_QUEUE_STATUS',
      payload: queueStatus,
    });
  }

  public postEndpointAmbiguity(
    consumerEdgeKey: string,
    method: HttpMethod,
    normalizedPath: string,
    candidates: EndpointCandidateTarget[],
  ): void {
    this.postMessage({
      type: 'ENDPOINT_AMBIGUITY',
      payload: {
        consumerEdgeKey,
        method,
        normalizedPath,
        candidates,
      },
    });
  }

  public postActiveNode(nodeId?: string, filePath?: string, line?: number): void {
    this.postMessage({
      type: 'ACTIVE_NODE_CHANGED',
      payload: { nodeId, filePath, line },
    });
  }

  public postError(message: string): void {
    this.postMessage({
      type: 'ERROR_NOTICE',
      payload: { message },
    });
  }

  public postToast(message: string): void {
    this.postMessage({
      type: 'TOAST_NOTICE',
      payload: { message },
    });
  }

  private postMessage(msg: ExtensionToWebviewMessage): void {
    void this.panel.webview.postMessage(msg);
  }

  private syncFromEditor(editor: vscode.TextEditor | undefined, fileChanged: boolean): void {
    if (!this.viewState.autoFollowActiveEditor || !editor) return;
    if (editor.document.uri.scheme !== 'file') return;

    const workspaceRoot = this.callbacks.getWorkspaceRoot();
    if (!workspaceRoot) return;

    const absPath = editor.document.uri.fsPath;
    const relPath = path.relative(workspaceRoot, absPath).replace(/\\/g, '/');
    if (relPath.startsWith('..')) return;

    const line = editor.selection.active.line + 1;
    const nodeId = this.callbacks.resolveNodeForEditor(absPath, line);

    if (
      fileChanged &&
      (this.viewState.zoomLevel === 'L3_FILE' ||
        this.viewState.zoomLevel === 'L4_INTRA_FILE') &&
      this.viewState.focusPath !== relPath
    ) {
      this.updateViewState({ focusPath: relPath }, true);
      return;
    }

    this.postActiveNode(nodeId, relPath, line);
  }

  private async handleWebviewMessage(msg: WebviewToExtensionMessage): Promise<void> {
    switch (msg.type) {
      case 'WEBVIEW_READY':
        this.callbacks.onWebviewReady();
        break;

      case 'SET_VIEW_STATE': {
        const next: Partial<ViewState> = {};
        if (msg.payload.zoomLevel !== undefined) next.zoomLevel = msg.payload.zoomLevel;
        if (msg.payload.focusPath !== undefined) next.focusPath = msg.payload.focusPath;
        if (msg.payload.depthRange !== undefined) next.depthRange = msg.payload.depthRange;
        if (msg.payload.lensOverride !== undefined) next.lensOverride = msg.payload.lensOverride;
        if (msg.payload.autoFollowActiveEditor !== undefined) {
          next.autoFollowActiveEditor = msg.payload.autoFollowActiveEditor;
        }
        this.updateViewState(next, true);
        break;
      }

      case 'TOGGLE_AUTO_FOLLOW': {
        this.updateViewState({ autoFollowActiveEditor: msg.payload.enabled }, true);
        await vscode.workspace
          .getConfiguration('codepulse')
          .update('autoFollowActiveEditor', msg.payload.enabled, vscode.ConfigurationTarget.Workspace);
        break;
      }

      case 'JUMP_TO_CODE': {
        await this.jumpToCode(
          msg.payload.filePath,
          msg.payload.startLine,
          msg.payload.endLine,
        );
        break;
      }

      case 'REQUEST_REANALYZE':
        this.callbacks.onRequestReanalyze();
        break;

      case 'CLEAR_CACHE':
        this.callbacks.onClearCache();
        break;

      case 'INSPECT_NODE':
        this.callbacks.onInspectNode(msg.payload.nodeId);
        break;

      case 'REQUEST_AI_ANALYSIS':
        this.callbacks.onRequestAiAnalysis({
          scope: msg.scope,
          nodeId: msg.nodeId,
          forceRefresh: msg.forceRefresh,
        });
        break;

      case 'RESOLVE_ENDPOINT_TARGET':
        this.callbacks.onResolveEndpointTarget(
          msg.consumerEdgeKey,
          msg.targetNodeId,
        );
        break;

      case 'SAVE_EXPORTED_PNG':
        await this.saveExportedPng(msg.dataUrl);
        break;

      case 'COPY_AI_CONTEXT':
        this.callbacks.onCopyAiContext();
        break;
    }
  }

  private async saveExportedPng(dataUrl: string): Promise<void> {
    const match = /^data:image\/png;base64,(.+)$/i.exec(dataUrl.trim());
    if (!match) {
      void vscode.window.showWarningMessage('CodePulse: Invalid PNG export payload.');
      return;
    }

    const buffer = Buffer.from(match[1], 'base64');
    const workspaceRoot = this.callbacks.getWorkspaceRoot();
    const defaultDir = workspaceRoot ?? os.homedir();
    const defaultUri = vscode.Uri.file(path.join(defaultDir, 'codepulse-architecture.png'));

    const targetUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'PNG Image': ['png'] },
      title: 'Save CodePulse Architecture PNG',
    });
    if (!targetUri) return;

    try {
      await vscode.workspace.fs.writeFile(targetUri, buffer);
      void vscode.window.showInformationMessage(
        `CodePulse: Saved PNG export to ${path.basename(targetUri.fsPath)}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`CodePulse: Failed to save PNG: ${msg}`);
    }
  }

  private async jumpToCode(
    relOrAbsPath: string,
    startLine: number,
    endLine: number,
  ): Promise<void> {
    const workspaceRoot = this.callbacks.getWorkspaceRoot();
    const targetPath = path.isAbsolute(relOrAbsPath)
      ? relOrAbsPath
      : workspaceRoot
        ? path.join(workspaceRoot, relOrAbsPath)
        : relOrAbsPath;

    try {
      const uri = vscode.Uri.file(targetPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: false,
      });

      const zeroStart = Math.max(0, startLine - 1);
      const zeroEnd = Math.max(zeroStart, endLine - 1);
      const startPos = new vscode.Position(zeroStart, 0);
      const endLineText = doc.lineAt(Math.min(zeroEnd, doc.lineCount - 1)).text;
      const endPos = new vscode.Position(
        Math.min(zeroEnd, doc.lineCount - 1),
        endLineText.length,
      );
      const range = new vscode.Range(startPos, endPos);

      editor.selection = new vscode.Selection(startPos, startPos);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      editor.setDecorations(this.highlightDecoration, [range]);

      if (this.highlightTimer) {
        clearTimeout(this.highlightTimer);
      }
      this.highlightTimer = setTimeout(() => {
        editor.setDecorations(this.highlightDecoration, []);
      }, 1800);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showWarningMessage(`CodePulse: Could not open ${relOrAbsPath}: ${msg}`);
    }
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const flowCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css'),
    );
    const tailwindCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'tailwind.css'),
    );

    const csp = [
      "default-src 'none'",
      `script-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource} data:`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CodePulse Viz</title>
  <link rel="stylesheet" href="${flowCssUri}" />
  <link rel="stylesheet" href="${tailwindCssUri}" />
</head>
<body class="bg-[#0B0F19] text-slate-100 antialiased overflow-hidden">
  <div id="root"></div>
  <script src="${scriptUri}"></script>
</body>
</html>`;
  }

  public dispose(): void {
    VisualizerPanel.instance = undefined;
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    if (this.cursorDebounceTimer) clearTimeout(this.cursorDebounceTimer);
    this.highlightDecoration.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
