import React, { useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  EdgeProps,
  getSmoothStepPath,
} from '@xyflow/react';
import { GraphEdge } from '../../shared/protocol';
import { PulseFlowEdge } from '../types';

function styleForEdge(edge: GraphEdge): {
  stroke: string;
  strokeDasharray?: string;
  strokeWidth: number;
} {
  if (edge.endpointMeta?.isDangling) {
    return {
      stroke: '#EF4444',
      strokeDasharray: '6 4',
      strokeWidth: 2.3,
    };
  }
  if (edge.endpointMeta?.isAmbiguous) {
    return {
      stroke: '#F59E0B',
      strokeDasharray: '6 4',
      strokeWidth: 2.3,
    };
  }
  if (edge.isCircular) {
    return {
      stroke: '#F43F5E',
      strokeDasharray: '6 3',
      strokeWidth: 2.2,
    };
  }
  switch (edge.kind) {
    case 'api_endpoint':
      return { stroke: '#10B981', strokeWidth: 2.2 };
    case 'ws_channel':
      return { stroke: '#A855F7', strokeDasharray: '6 4', strokeWidth: 2.2 };
    case 'data_flow':
      return { stroke: '#38BDF8', strokeWidth: 2 };
    case 'call':
      return { stroke: '#818CF8', strokeWidth: 1.8 };
    case 'route_handler':
      return { stroke: '#10B981', strokeWidth: 2 };
    case 'state_transition':
      return { stroke: '#A855F7', strokeWidth: 2 };
    case 'inherits':
      return { stroke: '#94A3B8', strokeDasharray: '3 3', strokeWidth: 1.6 };
    case 'import':
    default:
      return { stroke: '#64748B', strokeDasharray: '5 4', strokeWidth: 1.4 };
  }
}

export const TypedEdge: React.FC<EdgeProps<PulseFlowEdge>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data,
}) => {
  const [hovered, setHovered] = useState(false);

  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 10,
  });

  if (!data) {
    return <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} />;
  }

  const { graphEdge, isDimmed, isSelectedEdge } = data;
  const edgeStyle = styleForEdge(graphEdge);
  const isDangling = Boolean(graphEdge.endpointMeta?.isDangling);
  const isAmbiguous = Boolean(graphEdge.endpointMeta?.isAmbiguous);
  const isEndpointEdge =
    graphEdge.kind === 'api_endpoint' || graphEdge.kind === 'ws_channel';

  const displayLabel =
    graphEdge.annotation ??
    graphEdge.label ??
    (graphEdge.isCircular ? 'CIRCULAR' : undefined);

  const shouldRenderPill =
    Boolean(displayLabel) &&
    (hovered ||
      isSelectedEdge ||
      Boolean(graphEdge.isCircular) ||
      isEndpointEdge ||
      isDangling ||
      isAmbiguous);

  const pillClasses = isDangling
    ? 'bg-red-950/95 border-red-500/80 text-red-200 font-semibold'
    : isAmbiguous
      ? 'bg-amber-950/95 border-amber-500/80 text-amber-200 font-semibold'
      : graphEdge.isCircular
        ? 'bg-rose-950/95 border-rose-500/70 text-rose-200'
        : graphEdge.kind === 'api_endpoint'
          ? 'bg-emerald-950/95 border-emerald-500/70 text-emerald-200 font-semibold'
          : graphEdge.kind === 'ws_channel'
            ? 'bg-purple-950/95 border-purple-500/70 text-purple-200 font-semibold'
            : 'bg-[#0F172A]/95 border-slate-700 text-slate-200';

  return (
    <>
      <g
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{ opacity: isDimmed ? 0.15 : 1 }}
      >
        <BaseEdge
          id={id}
          path={edgePath}
          markerEnd={markerEnd}
          style={{
            ...edgeStyle,
            strokeWidth:
              isSelectedEdge || hovered
                ? edgeStyle.strokeWidth + 1.2
                : edgeStyle.strokeWidth,
            filter: isSelectedEdge
              ? `drop-shadow(0 0 6px ${edgeStyle.stroke})`
              : undefined,
          }}
        />
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={16}
          className="cursor-pointer"
        />
      </g>

      {shouldRenderPill && displayLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
            }}
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono border shadow-md whitespace-nowrap ${pillClasses}`}
          >
            {isDangling
              ? `DANGLING · ${displayLabel}`
              : isAmbiguous
                ? `AMBIGUOUS · ${displayLabel}`
                : graphEdge.isCircular
                  ? `CYCLE · ${displayLabel}`
                  : displayLabel}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};
