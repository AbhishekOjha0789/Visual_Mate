import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  getViewportForBounds,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import { toBlob } from 'html-to-image';
import {
  AiQueueStatus,
  EndpointCandidateTarget,
  ExtensionToWebviewMessage,
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  HttpMethod,
  ProjectLens,
  ZoomLevel,
} from '../shared/protocol';

interface AmbiguityBannerItem {
  consumerEdgeKey: string;
  method: HttpMethod;
  normalizedPath: string;
  candidates: EndpointCandidateTarget[];
}
import { ContainerNode } from './components/ContainerNode';
import { InspectorDrawer } from './components/InspectorDrawer';
import { SymbolNode } from './components/SymbolNode';
import { QuickFilterMode, TopControlBar } from './components/TopControlBar';
import { TypedEdge } from './components/TypedEdge';
import { computeElkLayout } from './layout/elkLayout';
import {
  getVsCodeApi,
  PulseFlowEdge,
  PulseFlowNode,
} from './types';

const nodeTypes = {
  containerNode: ContainerNode,
  symbolNode: SymbolNode,
};

const edgeTypes = {
  typedEdge: TypedEdge,
};

export const App: React.FC = () => {
  return (
    <ReactFlowProvider>
      <VisualizerWorkspace />
    </ReactFlowProvider>
  );
};

const VisualizerWorkspace: React.FC = () => {
  const vscode = useMemo(() => getVsCodeApi(), []);
  const reactFlow = useReactFlow<PulseFlowNode, PulseFlowEdge>();

  const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
  const [queueStatus, setQueueStatus] = useState<AiQueueStatus | null>(null);
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>('L1_SYSTEM');
  const [depthRange, setDepthRange] = useState<[number, number]>([0, 3]);
  const [lensOverride, setLensOverride] = useState<ProjectLens | 'AUTO'>('AUTO');
  const [autoFollow, setAutoFollow] = useState<boolean>(true);
  const [showDataFlow, setShowDataFlow] = useState<boolean>(true);
  const [showAiNotes, setShowAiNotes] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [quickFilter, setQuickFilter] = useState<QuickFilterMode>('ALL');
  const [cursorMode, setCursorMode] = useState<'pan' | 'select'>('pan');
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [toastNotice, setToastNotice] = useState<string | null>(null);
  const [isCopyingPng, setIsCopyingPng] = useState<boolean>(false);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [activeNodeId, setActiveNodeId] = useState<string | undefined>(undefined);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [relayoutToken, setRelayoutToken] = useState<number>(0);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [ambiguousItems, setAmbiguousItems] = useState<AmbiguityBannerItem[]>([]);

  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<PulseFlowNode>([]);
  const [flowEdges, setFlowEdges, onEdgesChange] = useEdgesState<PulseFlowEdge>([]);

  const lastLayoutKeyRef = useRef<string>('');
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyPngRef = useRef<() => Promise<void>>(async () => {});

  const showToast = useCallback((message: string): void => {
    setToastNotice(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastNotice(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const copySelectionAsPng = useCallback(async (): Promise<void> => {
    const viewportEl = canvasWrapperRef.current?.querySelector(
      '.react-flow__viewport',
    ) as HTMLElement | null;
    if (!viewportEl) {
      showToast('Canvas viewport is not ready to export');
      return;
    }

    setIsCopyingPng(true);
    try {
      const allFlowNodes = reactFlow.getNodes();
      const selectedNodes = allFlowNodes.filter((n) => n.selected);

      let imageWidth: number;
      let imageHeight: number;
      let vp: { x: number; y: number; zoom: number };

      if (selectedNodes.length > 0) {
        const bounds = reactFlow.getNodesBounds(selectedNodes.map((n) => n.id));
        const paddingPx = 32;
        const safeW = Math.max(1, bounds.width);
        const safeH = Math.max(1, bounds.height);
        imageWidth = Math.min(4096, Math.max(320, Math.round(safeW + paddingPx * 2)));
        imageHeight = Math.min(4096, Math.max(200, Math.round(safeH + paddingPx * 2)));
        vp = getViewportForBounds(bounds, imageWidth, imageHeight, 0.2, 2, 0.15);
      } else {
        const wrapperRect = canvasWrapperRef.current?.getBoundingClientRect();
        imageWidth = Math.min(4096, Math.max(320, Math.round(wrapperRect?.width ?? 1280)));
        imageHeight = Math.min(4096, Math.max(240, Math.round(wrapperRect?.height ?? 800)));
        vp = reactFlow.getViewport();
      }

      const blob = await toBlob(viewportEl, {
        backgroundColor: '#0B1120',
        width: imageWidth,
        height: imageHeight,
        pixelRatio: 2,
        style: {
          width: `${imageWidth}px`,
          height: `${imageHeight}px`,
          transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`,
        },
      });

      if (!blob) {
        throw new Error('Failed to render PNG image');
      }

      try {
        if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
          throw new Error('ClipboardItem API unavailable in Webview');
        }
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ]);
        showToast(
          selectedNodes.length > 0
            ? `Copied ${selectedNodes.length} selected node${selectedNodes.length === 1 ? '' : 's'} as PNG`
            : 'Copied canvas view as PNG',
        );
      } catch {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ''));
          reader.onerror = () => reject(new Error('Failed to encode PNG fallback'));
          reader.readAsDataURL(blob);
        });
        vscode.postMessage({
          type: 'SAVE_EXPORTED_PNG',
          dataUrl,
        });
        showToast('Clipboard restricted — saving PNG via VS Code');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorNotice(`PNG export failed: ${msg}`);
    } finally {
      setIsCopyingPng(false);
    }
  }, [reactFlow, vscode, showToast]);

  useEffect(() => {
    copyPngRef.current = copySelectionAsPng;
  }, [copySelectionAsPng]);

  const effectiveCursorMode: 'pan' | 'select' = spaceHeld ? 'pan' : cursorMode;

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      );
    };

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) {
        return;
      }

      const keyLower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && keyLower === 'c') {
        e.preventDefault();
        void copyPngRef.current();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && keyLower === 'c') {
        const hasSelected = reactFlow.getNodes().some((n) => n.selected);
        if (hasSelected && !window.getSelection()?.toString()) {
          e.preventDefault();
          void copyPngRef.current();
          return;
        }
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (keyLower === 'k') {
        setCursorMode('pan');
      } else if (keyLower === 'h') {
        setCursorMode('select');
      } else if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };

    const handleKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space' || e.key === ' ') {
        setSpaceHeld(false);
      }
    };

    const handleBlur = (): void => setSpaceHeld(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [reactFlow]);

  const selectedCount = useMemo(
    () => flowNodes.filter((n) => n.selected).length,
    [flowNodes],
  );

  // Listen to messages from Extension Host
  useEffect(() => {
    const onMessage = (event: MessageEvent<ExtensionToWebviewMessage>): void => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'GRAPH_SNAPSHOT': {
          const next = msg.payload;
          setSnapshot(next);
          setZoomLevel(next.zoomLevel);
          setDepthRange(next.depthRange);
          if (next.aiStatus.queueStatus) {
            setQueueStatus(next.aiStatus.queueStatus);
          }
          if (next.activeNodeId !== undefined) {
            setActiveNodeId(next.activeNodeId);
          }
          const fromEdges: AmbiguityBannerItem[] = [];
          const seenKeys = new Set<string>();
          for (const edge of next.edges) {
            const meta = edge.endpointMeta;
            if (
              meta?.isAmbiguous &&
              meta.consumerEdgeKey &&
              meta.candidateTargets &&
              meta.candidateTargets.length > 1 &&
              !seenKeys.has(meta.consumerEdgeKey)
            ) {
              seenKeys.add(meta.consumerEdgeKey);
              fromEdges.push({
                consumerEdgeKey: meta.consumerEdgeKey,
                method: meta.method,
                normalizedPath: meta.normalizedPath,
                candidates: meta.candidateTargets,
              });
            }
          }
          setAmbiguousItems(fromEdges);
          break;
        }
        case 'NODE_ANNOTATED': {
          const { nodeId, hash, annotation } = msg.payload;
          setSnapshot((prev) => {
            if (!prev) return prev;
            let changed = false;
            const updatedNodes = prev.nodes.map((n) => {
              if (n.id === nodeId || n.hash === hash) {
                changed = true;
                return { ...n, annotation };
              }
              return n;
            });
            return changed ? { ...prev, nodes: updatedNodes } : prev;
          });
          break;
        }
        case 'ACTIVE_NODE_CHANGED': {
          setActiveNodeId(msg.payload.nodeId);
          break;
        }
        case 'AI_STATUS_UPDATED': {
          if (msg.payload.queueStatus) {
            setQueueStatus(msg.payload.queueStatus);
          }
          setSnapshot((prev) =>
            prev ? { ...prev, aiStatus: msg.payload } : prev,
          );
          break;
        }
        case 'AI_QUEUE_STATUS': {
          setQueueStatus(msg.payload);
          break;
        }
        case 'ENDPOINT_AMBIGUITY': {
          setAmbiguousItems((prev) => {
            const filtered = prev.filter(
              (item) => item.consumerEdgeKey !== msg.payload.consumerEdgeKey,
            );
            return [...filtered, msg.payload];
          });
          break;
        }
        case 'ERROR_NOTICE': {
          setErrorNotice(msg.payload.message);
          break;
        }
        case 'TOAST_NOTICE': {
          showToast(msg.payload.message);
          break;
        }
      }
    };

    window.addEventListener('message', onMessage);
    vscode.postMessage({ type: 'WEBVIEW_READY' });
    return () => window.removeEventListener('message', onMessage);
  }, [vscode]);

  const circularNodeIds = useMemo(
    () => new Set(snapshot?.circularNodeIds ?? []),
    [snapshot?.circularNodeIds],
  );

  // Compute matching node IDs for search / quick filters
  const matchingNodeIds = useMemo(() => {
    if (!snapshot) return undefined;
    const q = searchQuery.trim().toLowerCase();
    if (!q && quickFilter === 'ALL') {
      return undefined;
    }

    const matches = new Set<string>();
    for (const node of snapshot.nodes) {
      const hazardCount = node.annotation?.logicHazards.length ?? 0;
      const isCycle = circularNodeIds.has(node.id);

      if (quickFilter === 'HAZARDS' && hazardCount === 0) continue;
      if (quickFilter === 'CIRCULAR' && !isCycle) continue;

      if (q) {
        const hay = [
          node.label,
          node.filePath,
          node.annotation?.technicalRole ?? '',
          node.endpointMeta?.normalizedPath ?? '',
          ...(node.annotation?.logicHazards ?? []),
          ...(node.tags ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }

      matches.add(node.id);
      if (node.parentId) {
        matches.add(node.parentId);
      }
    }
    return matches;
  }, [snapshot, searchQuery, quickFilter, circularNodeIds]);

  const handleToggleCollapse = useCallback((nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  const handleZoomInto = useCallback(
    (node: GraphNode) => {
      const nextZoom: ZoomLevel =
        node.kind === 'directory' || node.kind === 'service_boundary'
          ? 'L2_MODULE'
          : 'L3_FILE';
      setZoomLevel(nextZoom);
      vscode.postMessage({
        type: 'SET_VIEW_STATE',
        payload: {
          zoomLevel: nextZoom,
          focusPath: node.filePath,
        },
      });
    },
    [vscode],
  );

  // Run ELK layout whenever graph structure, zoom, data flow toggle, or collapse state changes
  const structureKey = useMemo(() => {
    if (!snapshot) return '';
    const nodeSig = snapshot.nodes.map((n) => n.id).sort().join('|');
    const edgeSig = snapshot.edges
      .filter((e) => showDataFlow || e.kind !== 'data_flow')
      .map((e) => e.id)
      .sort()
      .join('|');
    const collapseSig = Array.from(collapsedIds).sort().join('|');
    return `${snapshot.zoomLevel}::${snapshot.focusPath ?? ''}::${nodeSig}::${edgeSig}::${collapseSig}::${relayoutToken}`;
  }, [snapshot, showDataFlow, collapsedIds, relayoutToken]);

  useEffect(() => {
    if (!snapshot) {
      setFlowNodes([]);
      setFlowEdges([]);
      return;
    }

    let cancelled = false;
    const shouldFit = lastLayoutKeyRef.current !== structureKey;
    lastLayoutKeyRef.current = structureKey;

    void computeElkLayout(snapshot, {
      zoomLevel: snapshot.zoomLevel,
      showDataFlow,
      showAiNotes,
      collapsedIds,
      circularNodeIds,
      activeNodeId,
      matchingNodeIds,
      selectedEdgeId: selectedEdgeId ?? undefined,
      onToggleCollapse: handleToggleCollapse,
      onZoomInto: handleZoomInto,
    }).then(({ nodes, edges }) => {
      if (cancelled) return;
      setFlowNodes(nodes);
      setFlowEdges(edges);
      if (shouldFit && nodes.length > 0) {
        requestAnimationFrame(() => {
          void reactFlow.fitView({ padding: 0.16, duration: 240 });
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    snapshot,
    structureKey,
    showDataFlow,
    showAiNotes,
    collapsedIds,
    circularNodeIds,
    activeNodeId,
    matchingNodeIds,
    selectedEdgeId,
    handleToggleCollapse,
    handleZoomInto,
    reactFlow,
    setFlowNodes,
    setFlowEdges,
  ]);

  const handleSelectAndPanNode = useCallback(
    (nodeId: string) => {
      setSelectedEdgeId(null);
      setSelectedNodeId(nodeId);
      vscode.postMessage({
        type: 'INSPECT_NODE',
        payload: { nodeId },
      });
      const rfNode = reactFlow.getNode(nodeId);
      if (rfNode) {
        const w = (rfNode.measured?.width ?? Number(rfNode.style?.width ?? 220)) / 2;
        const h = (rfNode.measured?.height ?? Number(rfNode.style?.height ?? 80)) / 2;
        void reactFlow.setCenter(
          rfNode.position.x + w,
          rfNode.position.y + h,
          { zoom: 1.1, duration: 280 },
        );
      }
    },
    [reactFlow, vscode],
  );

  const selectedNode: GraphNode | null = useMemo(() => {
    if (!snapshot || !selectedNodeId) return null;
    return snapshot.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [snapshot, selectedNodeId]);

  const selectedEdge: GraphEdge | null = useMemo(() => {
    if (!snapshot || !selectedEdgeId) return null;
    return snapshot.edges.find((e) => e.id === selectedEdgeId) ?? null;
  }, [snapshot, selectedEdgeId]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0B0F19] text-slate-100 select-none overflow-hidden">
      <TopControlBar
        snapshot={snapshot}
        queueStatus={queueStatus}
        zoomLevel={zoomLevel}
        depthRange={depthRange}
        lensOverride={lensOverride}
        searchQuery={searchQuery}
        quickFilter={quickFilter}
        autoFollow={autoFollow}
        showDataFlow={showDataFlow}
        showAiNotes={showAiNotes}
        onZoomChange={(nextZoom) => {
          setZoomLevel(nextZoom);
          vscode.postMessage({
            type: 'SET_VIEW_STATE',
            payload: { zoomLevel: nextZoom },
          });
        }}
        onDepthRangeChange={(nextRange) => {
          setDepthRange(nextRange);
          vscode.postMessage({
            type: 'SET_VIEW_STATE',
            payload: { depthRange: nextRange },
          });
        }}
        onLensChange={(nextLens) => {
          setLensOverride(nextLens);
          vscode.postMessage({
            type: 'SET_VIEW_STATE',
            payload: { lensOverride: nextLens },
          });
        }}
        onSearchChange={setSearchQuery}
        onQuickFilterChange={setQuickFilter}
        onToggleAutoFollow={() => {
          const next = !autoFollow;
          setAutoFollow(next);
          vscode.postMessage({
            type: 'TOGGLE_AUTO_FOLLOW',
            payload: { enabled: next },
          });
        }}
        onToggleDataFlow={() => setShowDataFlow((v) => !v)}
        onToggleAiNotes={() => setShowAiNotes((v) => !v)}
        onRelayout={() => setRelayoutToken((t) => t + 1)}
        onAnalyzeFile={() =>
          vscode.postMessage({
            type: 'REQUEST_AI_ANALYSIS',
            scope: 'active-file',
          })
        }
        onClearCache={() => vscode.postMessage({ type: 'CLEAR_CACHE' })}
        cursorMode={effectiveCursorMode}
        onCursorModeChange={setCursorMode}
        selectedCount={selectedCount}
        isCopyingPng={isCopyingPng}
        onCopyPng={() => void copySelectionAsPng()}
        onCopyAiContext={() => vscode.postMessage({ type: 'COPY_AI_CONTEXT' })}
      />

      <div className="flex-1 flex min-h-0 relative">
        <div
          ref={canvasWrapperRef}
          className={`flex-1 h-full relative ${
            effectiveCursorMode === 'pan'
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-default'
          }`}
        >
          {ambiguousItems.length > 0 && (
            <div className="absolute top-3 left-3 z-30 max-w-md space-y-2">
              {ambiguousItems.slice(0, 2).map((item) => (
                <div
                  key={item.consumerEdgeKey}
                  className="px-3 py-2.5 rounded-lg bg-amber-950/95 border border-amber-500/60 text-xs text-amber-100 shadow-lg space-y-2"
                >
                  <div className="font-medium leading-snug">
                    Multiple backends expose{' '}
                    <span className="font-mono font-bold text-amber-300">
                      {item.method} {item.normalizedPath}
                    </span>{' '}
                    — select target service:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {item.candidates.map((cand) => (
                      <button
                        key={cand.nodeId}
                        type="button"
                        onClick={() =>
                          vscode.postMessage({
                            type: 'RESOLVE_ENDPOINT_TARGET',
                            consumerEdgeKey: item.consumerEdgeKey,
                            targetNodeId: cand.nodeId,
                          })
                        }
                        className="px-2 py-1 rounded bg-[#1E293B] hover:bg-amber-500/25 border border-amber-500/50 text-[11px] font-mono text-amber-100 transition-colors cursor-pointer"
                      >
                        {cand.filePath} · {cand.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {errorNotice && (
            <div className="absolute top-3 right-3 z-30 max-w-sm px-3 py-2 rounded-lg bg-rose-950/95 border border-rose-500/60 text-xs text-rose-100 shadow-lg flex items-center justify-between gap-2">
              <span>{errorNotice}</span>
              <button
                type="button"
                onClick={() => setErrorNotice(null)}
                className="text-rose-300 hover:text-white font-bold"
              >
                ×
              </button>
            </div>
          )}

          {toastNotice && (
            <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-full bg-[#111827]/95 border border-emerald-500/50 text-xs font-medium text-emerald-200 shadow-lg backdrop-blur-sm">
              {toastNotice}
            </div>
          )}

          {snapshot && snapshot.nodes.length === 0 ? (
            <div className="h-full w-full flex flex-col items-center justify-center text-center px-6">
              <div className="max-w-md p-6 rounded-xl bg-[#111827] border border-slate-800 space-y-2">
                <h2 className="text-sm font-bold text-slate-100">
                  No Graph Nodes in Current Scope
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Open a Python (`.py`), TypeScript/JavaScript (`.ts`, `.tsx`, `.js`, `.jsx`), or Kotlin (`.kt`, `.kts`) workspace file, or adjust the Zoom Level / Depth Range above.
                </p>
                <button
                  type="button"
                  onClick={() => vscode.postMessage({ type: 'REQUEST_REANALYZE' })}
                  className="mt-2 px-3 py-1.5 rounded-lg bg-[#38BDF8] text-[#0B0F19] text-xs font-bold hover:bg-sky-300 cursor-pointer"
                >
                  Rescan Workspace
                </button>
              </div>
            </div>
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              panOnDrag={effectiveCursorMode === 'pan' ? true : [1, 2]}
              nodesDraggable={effectiveCursorMode === 'select'}
              selectionOnDrag={effectiveCursorMode === 'select'}
              selectionMode={SelectionMode.Partial}
              elementsSelectable={effectiveCursorMode === 'select'}
              onNodeClick={(_event, node) => {
                setSelectedEdgeId(null);
                setSelectedNodeId(node.id);
                vscode.postMessage({
                  type: 'INSPECT_NODE',
                  payload: { nodeId: node.id },
                });
              }}
              onEdgeClick={(_event, edge) => {
                setSelectedNodeId(null);
                setSelectedEdgeId(edge.id);
              }}
              onPaneClick={() => {
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
              }}
              minZoom={0.15}
              maxZoom={2.5}
              fitView
              proOptions={{ hideAttribution: true }}
            >
              <Background color="#1E293B" gap={20} size={1} />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeColor={(n) => {
                  const data = n.data as { graphNode?: GraphNode; isCircular?: boolean };
                  if (data?.isCircular) return '#F43F5E';
                  if (data?.graphNode?.annotation?.logicHazards.length) return '#F59E0B';
                  return n.type === 'containerNode' ? '#1E293B' : '#38BDF8';
                }}
                maskColor="rgba(11, 15, 25, 0.72)"
              />
            </ReactFlow>
          )}
        </div>

        <InspectorDrawer
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          allNodes={snapshot?.nodes ?? []}
          allEdges={snapshot?.edges ?? []}
          circularNodeIds={circularNodeIds}
          onClose={() => {
            setSelectedNodeId(null);
            setSelectedEdgeId(null);
          }}
          onSelectNode={handleSelectAndPanNode}
          onJumpToCode={(filePath, startLine, endLine) => {
            vscode.postMessage({
              type: 'JUMP_TO_CODE',
              payload: { filePath, startLine, endLine },
            });
          }}
          onAnalyzeNode={(nodeId, forceRefresh) => {
            vscode.postMessage({
              type: 'REQUEST_AI_ANALYSIS',
              scope: 'node',
              nodeId,
              forceRefresh,
            });
          }}
          onResolveEndpointTarget={(consumerEdgeKey, targetNodeId) => {
            vscode.postMessage({
              type: 'RESOLVE_ENDPOINT_TARGET',
              consumerEdgeKey,
              targetNodeId,
            });
          }}
        />
      </div>
    </div>
  );
};

