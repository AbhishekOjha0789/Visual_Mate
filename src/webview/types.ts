import { Edge, Node } from '@xyflow/react';
import {
  GraphEdge,
  GraphNode,
  WebviewToExtensionMessage,
  ZoomLevel,
} from '../shared/protocol';

export interface ContainerNodeData extends Record<string, unknown> {
  graphNode: GraphNode;
  childCount: number;
  aggregateHazards: number;
  isCollapsed: boolean;
  isCircular: boolean;
  isActiveEditorNode: boolean;
  isDimmed: boolean;
  onToggleCollapse: (nodeId: string) => void;
  onZoomInto: (node: GraphNode) => void;
}

export interface SymbolNodeData extends Record<string, unknown> {
  graphNode: GraphNode;
  showAiNotes: boolean;
  isCircular: boolean;
  isActiveEditorNode: boolean;
  isDimmed: boolean;
}

export interface TypedEdgeData extends Record<string, unknown> {
  graphEdge: GraphEdge;
  isDimmed: boolean;
  isSelectedEdge: boolean;
}

export type PulseContainerNode = Node<ContainerNodeData, 'containerNode'>;
export type PulseSymbolNode = Node<SymbolNodeData, 'symbolNode'>;
export type PulseFlowNode = PulseContainerNode | PulseSymbolNode;
export type PulseFlowEdge = Edge<TypedEdgeData, 'typedEdge'>;

export interface LayoutOptions {
  zoomLevel: ZoomLevel;
  showDataFlow: boolean;
  showAiNotes: boolean;
  collapsedIds: Set<string>;
  circularNodeIds: Set<string>;
  activeNodeId?: string;
  matchingNodeIds?: Set<string>;
  selectedEdgeId?: string;
  onToggleCollapse: (nodeId: string) => void;
  onZoomInto: (node: GraphNode) => void;
}

interface VsCodeApi {
  postMessage: (message: WebviewToExtensionMessage) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
}

declare function acquireVsCodeApi(): VsCodeApi;

let cachedApi: VsCodeApi | null = null;

export function getVsCodeApi(): VsCodeApi {
  if (!cachedApi) {
    cachedApi = acquireVsCodeApi();
  }
  return cachedApi;
}
