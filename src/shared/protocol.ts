export type ZoomLevel =
  | 'L1_SYSTEM'
  | 'L2_MODULE'
  | 'L3_FILE'
  | 'L4_INTRA_FILE';

export type ProjectLens =
  | 'FASTAPI_BACKEND'
  | 'LANGGRAPH_AGENT'
  | 'REACT_FRONTEND'
  | 'ANDROID_COMPOSE'
  | 'DSA_SINGLE_FILE'
  | 'GENERIC_MODULAR';

export type NodeKind =
  | 'service_boundary'
  | 'directory'
  | 'file'
  | 'class'
  | 'function'
  | 'route'
  | 'agent_node'
  | 'ui_component';

export type EdgeKind =
  | 'import'
  | 'call'
  | 'inherits'
  | 'route_handler'
  | 'state_transition'
  | 'data_flow'
  | 'api_endpoint'
  | 'ws_channel';

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'WS'
  | 'ANY';

export interface EndpointCandidateTarget {
  nodeId: string;
  label: string;
  filePath: string;
}

export interface EndpointMeta {
  method: HttpMethod;
  rawPath: string;
  normalizedPath: string;
  requestSchema?: string;
  responseSchema?: string;
  isDangling?: boolean;
  producerHandler?: string;
  isAmbiguous?: boolean;
  consumerEdgeKey?: string;
  candidateTargets?: EndpointCandidateTarget[];
  sourceLine?: number;
}

export interface CoDevAnnotation {
  technicalRole: string;
  dataContract: string;
  stateMutations: string[];
  logicHazards: string[];
  confidence: 'high' | 'medium';
}

export interface CrossRefItem {
  nodeId?: string;
  label: string;
  filePath: string;
  line: number;
}

export interface NodeCrossRefs {
  calledBy: CrossRefItem[];
  orchestratedInWorkflow: CrossRefItem[];
  referencedInComments: CrossRefItem[];
}

export interface GraphNodeMetrics {
  loc: number;
  complexity: number;
  inDegree: number;
  outDegree: number;
}

export interface GraphNode {
  id: string;
  parentId?: string;
  kind: NodeKind;
  label: string;
  filePath: string;
  startLine: number;
  endLine: number;
  hash: string;
  metrics: GraphNodeMetrics;
  annotation?: CoDevAnnotation;
  /** Optional AST-derived metadata tags (e.g., async, hook, decorator, missingAuth) */
  tags?: string[];
  /** Service-specific ProjectLens when kind === 'service_boundary' */
  serviceLens?: ProjectLens;
  /** Additional co-occurring frameworks detected inside the same service boundary */
  secondaryLenses?: ProjectLens[];
  /** Endpoint contract metadata for route/dangling nodes */
  endpointMeta?: EndpointMeta;
  /** 2-Phase cross-reference relationships */
  crossRefs?: NodeCrossRefs;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string;
  isCircular?: boolean;
  annotation?: string;
  endpointMeta?: EndpointMeta;
  endpointCount?: number;
}

export interface AiQueueStatus {
  queuedCount: number;
  inFlightCount: number;
  remainingQuotaInWindow: number;
  cooldownSeconds: number;
  maxRequestsPerMinute: number;
}

export interface GraphSnapshot {
  workspaceName: string;
  zoomLevel: ZoomLevel;
  detectedLens: ProjectLens;
  activeLens: ProjectLens;
  focusPath?: string;
  depthRange: [number, number];
  maxDepth: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  circularNodeIds: string[];
  activeNodeId?: string;
  aiStatus: {
    enabled: boolean;
    model: string;
    pendingCount: number;
    cachedCount: number;
    queueStatus?: AiQueueStatus;
  };
  stats: {
    totalFiles: number;
    totalSymbols: number;
    totalHazards: number;
    cycleCount: number;
  };
}

export type ExtensionToWebviewMessage =
  | {
      type: 'GRAPH_SNAPSHOT';
      payload: GraphSnapshot;
    }
  | {
      type: 'NODE_ANNOTATED';
      payload: {
        nodeId: string;
        hash: string;
        annotation: CoDevAnnotation;
      };
    }
  | {
      type: 'ACTIVE_NODE_CHANGED';
      payload: {
        nodeId?: string;
        filePath?: string;
        line?: number;
      };
    }
  | {
      type: 'AI_STATUS_UPDATED';
      payload: {
        enabled: boolean;
        model: string;
        pendingCount: number;
        cachedCount: number;
        queueStatus?: AiQueueStatus;
      };
    }
  | {
      type: 'AI_QUEUE_STATUS';
      payload: AiQueueStatus;
    }
  | {
      type: 'ENDPOINT_AMBIGUITY';
      payload: {
        consumerEdgeKey: string;
        method: HttpMethod;
        normalizedPath: string;
        candidates: EndpointCandidateTarget[];
      };
    }
  | {
      type: 'ERROR_NOTICE';
      payload: {
        message: string;
      };
    }
  | {
      type: 'TOAST_NOTICE';
      payload: {
        message: string;
      };
    };

export type WebviewToExtensionMessage =
  | {
      type: 'WEBVIEW_READY';
    }
  | {
      type: 'SET_VIEW_STATE';
      payload: {
        zoomLevel?: ZoomLevel;
        focusPath?: string;
        depthRange?: [number, number];
        lensOverride?: ProjectLens | 'AUTO';
        autoFollowActiveEditor?: boolean;
      };
    }
  | {
      type: 'JUMP_TO_CODE';
      payload: {
        filePath: string;
        startLine: number;
        endLine: number;
      };
    }
  | {
      type: 'REQUEST_REANALYZE';
    }
  | {
      type: 'CLEAR_CACHE';
    }
  | {
      type: 'TOGGLE_AUTO_FOLLOW';
      payload: {
        enabled: boolean;
      };
    }
  | {
      type: 'INSPECT_NODE';
      payload: {
        nodeId: string;
      };
    }
  | {
      type: 'REQUEST_AI_ANALYSIS';
      scope: 'node' | 'active-file';
      nodeId?: string;
      forceRefresh?: boolean;
    }
  | {
      type: 'RESOLVE_ENDPOINT_TARGET';
      consumerEdgeKey: string;
      targetNodeId: string;
    }
  | {
      type: 'SAVE_EXPORTED_PNG';
      dataUrl: string;
    }
  | {
      type: 'COPY_AI_CONTEXT';
    };
