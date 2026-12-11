import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import { GraphNode } from '../../shared/protocol';
import { PulseSymbolNode } from '../types';

function resolveBadge(node: GraphNode): { text: string; className: string } {
  if (node.kind === 'route') {
    return {
      text: 'ROUTE',
      className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    };
  }
  if (node.kind === 'agent_node') {
    return {
      text: 'AGENT',
      className: 'bg-purple-500/15 text-purple-300 border-purple-500/40',
    };
  }
  if (node.kind === 'ui_component') {
    return {
      text: 'COMPOSE',
      className: 'bg-teal-500/15 text-teal-300 border-teal-500/40',
    };
  }
  if (node.kind === 'class') {
    return {
      text: 'CLASS',
      className: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    };
  }
  if (node.tags?.includes('hook')) {
    return {
      text: 'HOOK',
      className: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
    };
  }
  if (node.tags?.includes('async')) {
    return {
      text: 'ASYNC',
      className: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
    };
  }
  return {
    text: 'FN',
    className: 'bg-slate-700/70 text-slate-300 border-slate-600/70',
  };
}

export const SymbolNode: React.FC<NodeProps<PulseSymbolNode>> = ({
  data,
  selected,
}) => {
  const {
    graphNode,
    showAiNotes,
    isCircular,
    isActiveEditorNode,
    isDimmed,
  } = data;

  const badge = resolveBadge(graphNode);
  const hazardCount = graphNode.annotation?.logicHazards.length ?? 0;
  const hasAiRole =
    showAiNotes && Boolean(graphNode.annotation?.technicalRole);
  const primaryTitle = hasAiRole
    ? graphNode.annotation!.technicalRole
    : graphNode.label;

  const borderClass = isActiveEditorNode
    ? 'border-[#38BDF8] shadow-[0_0_0_2px_rgba(56,189,248,0.45),0_0_20px_rgba(56,189,248,0.25)]'
    : selected
      ? 'border-[#818CF8] shadow-[0_0_0_2px_rgba(129,140,248,0.45)]'
      : hazardCount > 0
        ? 'border-[#F59E0B]/60 hover:border-[#F59E0B]'
        : isCircular
          ? 'border-[#F43F5E]/70 hover:border-[#F43F5E]'
          : 'border-slate-700 hover:border-slate-500';

  return (
    <div
      className={`w-full h-full rounded-lg bg-[#1E293B] border ${borderClass} px-3 py-2 flex flex-col justify-between transition-all duration-150 ${
        isDimmed ? 'opacity-20' : 'opacity-100'
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-2 !h-2 !bg-[#38BDF8] !border-[#0B0F19]"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-[#38BDF8] !border-[#0B0F19]"
      />

      {/* Top metadata row */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-wider uppercase shrink-0 ${badge.className}`}
          >
            {badge.text}
          </span>
          {hasAiRole && (
            <Sparkles
              className="w-3 h-3 text-[#38BDF8] shrink-0"
              aria-label="AI enriched"
            />
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isCircular && (
            <span
              className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-[9px] font-semibold text-rose-300"
              title="Involved in circular dependency"
            >
              <RefreshCw className="w-2.5 h-2.5" />
            </span>
          )}
          <span
            className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold ${
              graphNode.metrics.complexity >= 8
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                : graphNode.metrics.complexity >= 5
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'bg-slate-800 text-slate-300 border border-slate-700'
            }`}
            title="Cyclomatic complexity"
          >
            CC {graphNode.metrics.complexity}
          </span>
          {hazardCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/50 text-[9px] font-bold text-[#F59E0B]"
              title={graphNode.annotation!.logicHazards[0]}
            >
              <AlertTriangle className="w-2.5 h-2.5" />
              {hazardCount}
            </span>
          )}
        </div>
      </div>

      {/* Primary title */}
      <div className="my-0.5">
        <div
          className="text-xs font-semibold text-slate-100 leading-tight truncate"
          title={primaryTitle}
        >
          {primaryTitle}
        </div>
        <div
          className="text-[10px] text-slate-400 font-mono truncate mt-0.5"
          title={`${graphNode.filePath}:${graphNode.startLine}-${graphNode.endLine}`}
        >
          {hasAiRole
            ? `${graphNode.label} · L${graphNode.startLine}`
            : `L${graphNode.startLine}–${graphNode.endLine} · ${graphNode.metrics.loc} LOC`}
        </div>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-2 !h-2 !bg-[#818CF8] !border-[#0B0F19]"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-[#818CF8] !border-[#0B0F19]"
      />
    </div>
  );
};
