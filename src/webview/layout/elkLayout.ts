import ELK, { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk.bundled.js';
import { MarkerType, Position } from '@xyflow/react';
import { GraphEdge, GraphNode, GraphSnapshot } from '../../shared/protocol';
import {
  LayoutOptions,
  PulseFlowEdge,
  PulseFlowNode,
} from '../types';

const elk = new ELK();

const SYMBOL_WIDTH = 248;
const SYMBOL_HEIGHT = 86;
const COLLAPSED_WIDTH = 248;
const COLLAPSED_HEIGHT = 64;

const CONTAINER_PAD_TOP = 48;
const CONTAINER_PAD_SIDE = 20;
const CONTAINER_PAD_BOTTOM = 20;
const SIBLING_GAP = 28;

interface PositionedBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  children?: PositionedBox[];
}

function isContainerKind(kind: GraphNode['kind']): boolean {
  return (
    kind === 'service_boundary' ||
    kind === 'directory' ||
    kind === 'file' ||
    kind === 'class'
  );
}

function getEdgeColor(edge: GraphEdge): string {
  if (edge.endpointMeta?.isDangling) return '#EF4444';
  if (edge.endpointMeta?.isAmbiguous) return '#F59E0B';
  if (edge.isCircular) return '#F43F5E';
  switch (edge.kind) {
    case 'api_endpoint':
      return '#10B981';
    case 'ws_channel':
      return '#A855F7';
    case 'data_flow':
      return '#38BDF8';
    case 'call':
      return '#818CF8';
    case 'route_handler':
      return '#10B981';
    case 'state_transition':
      return '#A855F7';
    case 'inherits':
      return '#94A3B8';
    case 'import':
    default:
      return '#64748B';
  }
}

export async function computeElkLayout(
  snapshot: GraphSnapshot,
  options: LayoutOptions,
): Promise<{ nodes: PulseFlowNode[]; edges: PulseFlowEdge[] }> {
  const {
    zoomLevel,
    showDataFlow,
    showAiNotes,
    collapsedIds,
    circularNodeIds,
    activeNodeId,
    matchingNodeIds,
    selectedEdgeId,
    onToggleCollapse,
    onZoomInto,
  } = options;

  const nodeMap = new Map<string, GraphNode>();
  for (const n of snapshot.nodes) {
    nodeMap.set(n.id, n);
  }

  // Build parent -> children map
  const childrenMap = new Map<string, GraphNode[]>();
  for (const n of snapshot.nodes) {
    if (n.parentId && nodeMap.has(n.parentId)) {
      const list = childrenMap.get(n.parentId) ?? [];
      list.push(n);
      childrenMap.set(n.parentId, list);
    }
  }

  const getDescendants = (id: string): GraphNode[] => {
    const result: GraphNode[] = [];
    const stack = [...(childrenMap.get(id) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      result.push(cur);
      const sub = childrenMap.get(cur.id);
      if (sub) stack.push(...sub);
    }
    return result;
  };

  // Identify hidden descendants under collapsed containers
  const hiddenToCollapsedAncestor = new Map<string, string>();
  const markCollapsedSubtree = (containerId: string, ancestorId: string): void => {
    for (const child of childrenMap.get(containerId) ?? []) {
      hiddenToCollapsedAncestor.set(child.id, ancestorId);
      markCollapsedSubtree(child.id, ancestorId);
    }
  };
  for (const collapsedId of collapsedIds) {
    if (nodeMap.has(collapsedId)) {
      markCollapsedSubtree(collapsedId, collapsedId);
    }
  }

  const visibleNodes = snapshot.nodes.filter(
    (n) => !hiddenToCollapsedAncestor.has(n.id),
  );
  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));

  // Filter and reroute edges touching collapsed descendants
  const filteredEdges: GraphEdge[] = [];
  const seenEdgeKey = new Set<string>();
  for (const edge of snapshot.edges) {
    if (!showDataFlow && edge.kind === 'data_flow') {
      continue;
    }
    const resolvedSource = hiddenToCollapsedAncestor.get(edge.source) ?? edge.source;
    const resolvedTarget = hiddenToCollapsedAncestor.get(edge.target) ?? edge.target;
    if (!visibleNodeIds.has(resolvedSource) || !visibleNodeIds.has(resolvedTarget)) {
      continue;
    }
    if (resolvedSource === resolvedTarget && edge.kind !== 'call') {
      continue;
    }
    const key = `${edge.kind}:${resolvedSource}->${resolvedTarget}:${edge.label ?? ''}`;
    if (seenEdgeKey.has(key)) continue;
    seenEdgeKey.add(key);
    filteredEdges.push({
      ...edge,
      source: resolvedSource,
      target: resolvedTarget,
    });
  }

  const direction = zoomLevel === 'L4_INTRA_FILE' ? 'RIGHT' : 'DOWN';

  // Build ancestor lookup among visible nodes to project edges onto any hierarchy level
  const findDirectChildInScope = (
    nodeId: string,
    scopeChildIds: Set<string>,
  ): string | undefined => {
    let curId: string | undefined = nodeId;
    while (curId) {
      if (scopeChildIds.has(curId)) return curId;
      const node = nodeMap.get(curId);
      curId = node?.parentId && visibleNodeIds.has(node.parentId) ? node.parentId : undefined;
    }
    return undefined;
  };

  // Recursive bottom-up layout so compound containers wrap tightly with compact aspectRatio
  const layoutLevel = async (
    scopeId: string,
    directChildren: GraphNode[],
    isRoot: boolean,
  ): Promise<PositionedBox> => {
    if (directChildren.length === 0) {
      const gn = nodeMap.get(scopeId);
      const isContainer = gn ? isContainerKind(gn.kind) : false;
      return {
        id: scopeId,
        x: 0,
        y: 0,
        width: isContainer ? COLLAPSED_WIDTH : SYMBOL_WIDTH,
        height: isContainer ? COLLAPSED_HEIGHT : SYMBOL_HEIGHT,
      };
    }

    // 1. Recursively lay out each direct child first
    const childBoxes = new Map<string, PositionedBox>();
    for (const child of directChildren) {
      const grandChildren = (childrenMap.get(child.id) ?? []).filter((c) =>
        visibleNodeIds.has(c.id),
      );
      if (grandChildren.length > 0 && !collapsedIds.has(child.id)) {
        childBoxes.set(child.id, await layoutLevel(child.id, grandChildren, false));
      } else {
        const isContainer = isContainerKind(child.kind);
        childBoxes.set(child.id, {
          id: child.id,
          x: 0,
          y: 0,
          width: isContainer ? COLLAPSED_WIDTH : SYMBOL_WIDTH,
          height: isContainer ? COLLAPSED_HEIGHT : SYMBOL_HEIGHT,
        });
      }
    }

    // 2. Project filteredEdges onto directChildren of this scope
    const scopeIds = new Set(directChildren.map((c) => c.id));
    const levelEdges: Array<{ id: string; source: string; target: string }> = [];
    const seenLevelEdge = new Set<string>();
    const adj = new Map<string, Set<string>>();

    for (const e of filteredEdges) {
      const s = findDirectChildInScope(e.source, scopeIds);
      const t = findDirectChildInScope(e.target, scopeIds);
      if (!s || !t || s === t) continue;
      const key = `${s}->${t}`;
      if (seenLevelEdge.has(key)) continue;
      seenLevelEdge.add(key);
      levelEdges.push({ id: `${scopeId}:${key}`, source: s, target: t });

      if (!adj.has(s)) adj.set(s, new Set());
      if (!adj.has(t)) adj.set(t, new Set());
      adj.get(s)!.add(t);
      adj.get(t)!.add(s);
    }

    // 3. Partition into connected components so disconnected siblings don't form a 3000px row
    const visited = new Set<string>();
    const components: string[][] = [];
    for (const c of directChildren) {
      if (visited.has(c.id)) continue;
      const comp: string[] = [];
      const queue = [c.id];
      visited.add(c.id);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        for (const nb of adj.get(cur) ?? []) {
          if (!visited.has(nb)) {
            visited.add(nb);
            queue.push(nb);
          }
        }
      }
      components.push(comp);
    }

    // 4. Lay out each connected component with ELK layered (aspectRatio 1.35 + MULTI_EDGE wrapping)
    interface ComponentBox {
      id: string;
      width: number;
      height: number;
      members: PositionedBox[];
    }
    const compBoxes: ComponentBox[] = [];

    for (let idx = 0; idx < components.length; idx++) {
      const comp = components[idx];
      if (comp.length === 1) {
        const box = childBoxes.get(comp[0])!;
        compBoxes.push({
          id: `comp:${idx}`,
          width: box.width,
          height: box.height,
          members: [{ ...box, x: 0, y: 0 }],
        });
        continue;
      }

      const compSet = new Set(comp);
      const elkChildren: ElkNode[] = comp.map((id) => {
        const b = childBoxes.get(id)!;
        return { id, width: b.width, height: b.height };
      });
      const elkEdges: ElkExtendedEdge[] = levelEdges
        .filter((e) => compSet.has(e.source) && compSet.has(e.target))
        .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }));

      const compGraph: ElkNode = {
        id: `${scopeId}:comp:${idx}`,
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': direction,
          'elk.aspectRatio': '1.35',
          'elk.layered.wrapping.strategy': 'MULTI_EDGE',
          'elk.edgeRouting': 'ORTHOGONAL',
          'elk.spacing.nodeNode': '28',
          'elk.layered.spacing.nodeNodeBetweenLayers': '48',
          'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
          'elk.padding': '[top=0,left=0,bottom=0,right=0]',
        },
        children: elkChildren,
        edges: elkEdges,
      };

      const layoutedComp = await elk.layout(compGraph);
      const members: PositionedBox[] = [];
      let maxW = 0;
      let maxH = 0;
      for (const ec of layoutedComp.children ?? []) {
        const orig = childBoxes.get(ec.id)!;
        const x = ec.x ?? 0;
        const y = ec.y ?? 0;
        members.push({ ...orig, x, y });
        maxW = Math.max(maxW, x + orig.width);
        maxH = Math.max(maxH, y + orig.height);
      }
      compBoxes.push({
        id: `comp:${idx}`,
        width: layoutedComp.width ?? maxW,
        height: layoutedComp.height ?? maxH,
        members,
      });
    }

    // 5. Pack component boxes cleanly using ELK rectpacking (aspectRatio 1.35),
    //    with balanced max-4-column grid fallback if width/height exceeds 2.8.
    let packedPlacements: Array<{ comp: ComponentBox; x: number; y: number }> = [];
    let contentWidth = 0;
    let contentHeight = 0;

    if (compBoxes.length === 1) {
      packedPlacements = [{ comp: compBoxes[0], x: 0, y: 0 }];
      contentWidth = compBoxes[0].width;
      contentHeight = compBoxes[0].height;
    } else {
      const packGraph: ElkNode = {
        id: `${scopeId}:pack`,
        layoutOptions: {
          'elk.algorithm': 'rectpacking',
          'elk.aspectRatio': direction === 'RIGHT' ? '1.6' : '1.35',
          'elk.spacing.nodeNode': String(SIBLING_GAP),
          'elk.padding': '[top=0,left=0,bottom=0,right=0]',
        },
        children: compBoxes.map((cb) => ({
          id: cb.id,
          width: cb.width,
          height: cb.height,
        })),
      };

      const packed = await elk.layout(packGraph);
      const compById = new Map(compBoxes.map((c) => [c.id, c]));
      for (const pc of packed.children ?? []) {
        const comp = compById.get(pc.id)!;
        const x = pc.x ?? 0;
        const y = pc.y ?? 0;
        packedPlacements.push({ comp, x, y });
        contentWidth = Math.max(contentWidth, x + comp.width);
        contentHeight = Math.max(contentHeight, y + comp.height);
      }

      // Enforce compact aspect ratio if rectpacking produced a wide row
      if (
        direction === 'DOWN' &&
        contentHeight > 0 &&
        contentWidth / contentHeight > 2.8 &&
        compBoxes.length > 2
      ) {
        const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(compBoxes.length))));
        packedPlacements = [];
        contentWidth = 0;
        contentHeight = 0;
        let curY = 0;
        for (let r = 0; r < compBoxes.length; r += cols) {
          const rowItems = compBoxes.slice(r, r + cols);
          let curX = 0;
          let rowH = 0;
          for (const item of rowItems) {
            packedPlacements.push({ comp: item, x: curX, y: curY });
            curX += item.width + SIBLING_GAP;
            rowH = Math.max(rowH, item.height);
          }
          contentWidth = Math.max(contentWidth, Math.max(0, curX - SIBLING_GAP));
          curY += rowH + SIBLING_GAP;
          contentHeight = Math.max(0, curY - SIBLING_GAP);
        }
      }
    }

    const padLeft = isRoot ? 0 : CONTAINER_PAD_SIDE;
    const padTop = isRoot ? 0 : CONTAINER_PAD_TOP;
    const padRight = isRoot ? 0 : CONTAINER_PAD_SIDE;
    const padBottom = isRoot ? 0 : CONTAINER_PAD_BOTTOM;

    const finalChildren: PositionedBox[] = [];
    for (const { comp, x, y } of packedPlacements) {
      for (const m of comp.members) {
        finalChildren.push({
          ...m,
          x: padLeft + x + m.x,
          y: padTop + y + m.y,
        });
      }
    }

    return {
      id: scopeId,
      x: 0,
      y: 0,
      width: Math.max(COLLAPSED_WIDTH, padLeft + contentWidth + padRight),
      height: Math.max(COLLAPSED_HEIGHT, padTop + contentHeight + padBottom),
      children: finalChildren,
    };
  };

  const rootDirectChildren = visibleNodes.filter(
    (n) => !n.parentId || !visibleNodeIds.has(n.parentId),
  );
  const layoutedRoot = await layoutLevel('root', rootDirectChildren, true);

  const flowNodes: PulseFlowNode[] = [];
  const sourcePosition = direction === 'RIGHT' ? Position.Right : Position.Bottom;
  const targetPosition = direction === 'RIGHT' ? Position.Left : Position.Top;

  // Traverse top-down so parent nodes are ALWAYS emitted before children in React Flow
  const emitFlowNodes = (box: PositionedBox, parentId?: string): void => {
    for (const child of box.children ?? []) {
      const graphNode = nodeMap.get(child.id);
      if (!graphNode) continue;

      const descendants = getDescendants(graphNode.id);
      const hasChildren = (childrenMap.get(graphNode.id)?.length ?? 0) > 0;
      const actAsContainer =
        isContainerKind(graphNode.kind) &&
        (hasChildren ||
          graphNode.kind === 'service_boundary' ||
          graphNode.kind === 'directory' ||
          graphNode.kind === 'file');

      const aggregateHazards =
        (graphNode.annotation?.logicHazards.length ?? 0) +
        descendants.reduce(
          (sum, d) => sum + (d.annotation?.logicHazards.length ?? 0),
          0,
        );

      const isDimmed =
        matchingNodeIds !== undefined && !matchingNodeIds.has(graphNode.id);
      const isCircular = circularNodeIds.has(graphNode.id);
      const isActiveEditorNode = activeNodeId === graphNode.id;

      if (actAsContainer) {
        flowNodes.push({
          id: graphNode.id,
          type: 'containerNode',
          position: { x: child.x, y: child.y },
          parentId,
          style: {
            width: child.width,
            height: child.height,
          },
          sourcePosition,
          targetPosition,
          data: {
            graphNode,
            childCount: descendants.length,
            aggregateHazards,
            isCollapsed: collapsedIds.has(graphNode.id),
            isCircular,
            isActiveEditorNode,
            isDimmed,
            onToggleCollapse,
            onZoomInto,
          },
        });
      } else {
        flowNodes.push({
          id: graphNode.id,
          type: 'symbolNode',
          position: { x: child.x, y: child.y },
          parentId,
          style: {
            width: child.width,
            height: child.height,
          },
          sourcePosition,
          targetPosition,
          data: {
            graphNode,
            showAiNotes,
            isCircular,
            isActiveEditorNode,
            isDimmed,
          },
        });
      }

      if (child.children && child.children.length > 0) {
        emitFlowNodes(child, graphNode.id);
      }
    }
  };

  emitFlowNodes(layoutedRoot, undefined);

  const flowEdges: PulseFlowEdge[] = filteredEdges.map((edge) => {
    const color = getEdgeColor(edge);
    const isDimmed =
      matchingNodeIds !== undefined &&
      !matchingNodeIds.has(edge.source) &&
      !matchingNodeIds.has(edge.target);

    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: 'typedEdge',
      animated:
        edge.kind === 'data_flow' ||
        edge.kind === 'route_handler' ||
        edge.kind === 'state_transition' ||
        edge.kind === 'ws_channel' ||
        Boolean(edge.endpointMeta?.isDangling) ||
        Boolean(edge.endpointMeta?.isAmbiguous) ||
        Boolean(edge.isCircular),
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 16,
        height: 16,
        color,
      },
      data: {
        graphEdge: edge,
        isDimmed,
        isSelectedEdge: selectedEdgeId === edge.id,
      },
    };
  });

  return { nodes: flowNodes, edges: flowEdges };
}
