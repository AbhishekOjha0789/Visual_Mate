import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  Layers,
  Maximize2,
  RefreshCw,
} from 'lucide-react';
import { ProjectLens } from '../../shared/protocol';
import { PulseContainerNode } from '../types';

function shortLensLabel(lens: ProjectLens): string {
  switch (lens) {
    case 'FASTAPI_BACKEND':
      return 'FASTAPI';
    case 'REACT_FRONTEND':
      return 'REACT';
    case 'ANDROID_COMPOSE':
      return 'JETPACK COMPOSE';
    case 'LANGGRAPH_AGENT':
      return 'LANGGRAPH';
    case 'DSA_SINGLE_FILE':
      return 'DSA';
    case 'GENERIC_MODULAR':
    default:
      return 'SERVICE';
  }
}

function formatServiceLensBadge(
  primary: ProjectLens,
  secondary?: ProjectLens[],
): {
  label: string;
  className: string;
} {
  const all = [primary, ...(secondary ?? [])];
  const label = all.map(shortLensLabel).join(' + ');
  if (all.length > 1) {
    return {
      label,
      className: 'bg-indigo-500/15 text-indigo-200 border-indigo-400/45',
    };
  }
  switch (primary) {
    case 'FASTAPI_BACKEND':
      return {
        label,
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
      };
    case 'REACT_FRONTEND':
      return {
        label,
        className: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
      };
    case 'ANDROID_COMPOSE':
      return {
        label,
        className: 'bg-teal-500/15 text-teal-300 border-teal-500/40',
      };
    case 'LANGGRAPH_AGENT':
      return {
        label,
        className: 'bg-purple-500/15 text-purple-300 border-purple-500/40',
      };
    case 'DSA_SINGLE_FILE':
      return {
        label,
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      };
    case 'GENERIC_MODULAR':
    default:
      return {
        label,
        className: 'bg-slate-700/70 text-slate-300 border-slate-600',
      };
  }
}

export const ContainerNode: React.FC<NodeProps<PulseContainerNode>> = ({
  data,
  selected,
}) => {
  const {
    graphNode,
    childCount,
    aggregateHazards,
    isCollapsed,
    isCircular,
    isActiveEditorNode,
    isDimmed,
    onToggleCollapse,
    onZoomInto,
  } = data;

  const isServiceBoundary = graphNode.kind === 'service_boundary';
  const isDir = graphNode.kind === 'directory' || isServiceBoundary;
  const isFile = graphNode.kind === 'file';
  const serviceBadge =
    isServiceBoundary && graphNode.serviceLens
      ? formatServiceLensBadge(graphNode.serviceLens, graphNode.secondaryLenses)
      : null;

  const borderColor = isActiveEditorNode
    ? 'border-[#38BDF8] shadow-[0_0_0_1px_rgba(56,189,248,0.5),0_0_18px_rgba(56,189,248,0.2)]'
    : selected
      ? 'border-[#818CF8] shadow-[0_0_0_1px_rgba(129,140,248,0.5)]'
      : isCircular
        ? 'border-[#F43F5E]/70'
        : isServiceBoundary
          ? 'border-emerald-500/45 shadow-[0_0_24px_rgba(16,185,129,0.08)]'
          : 'border-slate-700/80';

  return (
    <div
      className={`w-full h-full rounded-xl bg-[#111827]/95 border ${borderColor} transition-all duration-150 ${
        isDimmed ? 'opacity-25' : 'opacity-100'
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-2 !h-2 !bg-slate-500 !border-slate-800"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-slate-500 !border-slate-800"
      />

      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/90 bg-[#0F172A]/85 rounded-t-xl gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {childCount > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(graphNode.id);
              }}
              title={isCollapsed ? 'Expand container' : 'Collapse container'}
              className="p-0.5 rounded hover:bg-slate-700/60 text-slate-400 hover:text-slate-100 transition-colors"
            >
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {isServiceBoundary ? (
            <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : isDir ? (
            <Folder className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          ) : isFile ? (
            <FileCode2 className="w-3.5 h-3.5 text-[#818CF8] shrink-0" />
          ) : (
            <Box className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}

          <span
            className="text-xs font-semibold text-slate-100 truncate font-mono"
            title={graphNode.filePath}
          >
            {graphNode.label}
          </span>

          {serviceBadge && (
            <span
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-wider uppercase shrink-0 ${serviceBadge.className}`}
            >
              {serviceBadge.label}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isCircular && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-[10px] font-medium text-rose-300"
              title="Part of circular dependency"
            >
              <RefreshCw className="w-2.5 h-2.5" />
            </span>
          )}

          {aggregateHazards > 0 && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[10px] font-semibold text-[#F59E0B]"
              title={`${aggregateHazards} logic hazard(s) detected`}
            >
              <AlertTriangle className="w-2.5 h-2.5" />
              {aggregateHazards}
            </span>
          )}

          {childCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 font-mono">
              {childCount}
            </span>
          )}

          {(isDir || isFile) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onZoomInto(graphNode);
              }}
              title={isDir ? 'Zoom to Module (L2)' : 'Zoom to File Logic (L3/L4)'}
              className="p-0.5 rounded hover:bg-slate-700/70 text-slate-400 hover:text-[#38BDF8] transition-colors"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsed preview */}
      {isCollapsed && (
        <div className="px-3 py-1.5 text-[11px] text-slate-400 font-mono truncate">
          {graphNode.filePath} · {graphNode.metrics.loc} LOC
        </div>
      )}

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-2 !h-2 !bg-slate-500 !border-slate-800"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-slate-500 !border-slate-800"
      />
    </div>
  );
};
