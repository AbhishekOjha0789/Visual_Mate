import React from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Code2,
  Cpu,
  Database,
  GitBranch,
  Globe,
  MessageSquare,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { EndpointMeta, GraphEdge, GraphNode } from '../../shared/protocol';

interface InspectorDrawerProps {
  selectedNode: GraphNode | null;
  selectedEdge: GraphEdge | null;
  allNodes: GraphNode[];
  allEdges: GraphEdge[];
  circularNodeIds: Set<string>;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onJumpToCode: (filePath: string, startLine: number, endLine: number) => void;
  onAnalyzeNode: (nodeId: string, forceRefresh: boolean) => void;
  onResolveEndpointTarget: (consumerEdgeKey: string, targetNodeId: string) => void;
}

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  selectedNode,
  selectedEdge,
  allNodes,
  allEdges,
  circularNodeIds,
  onClose,
  onSelectNode,
  onJumpToCode,
  onAnalyzeNode,
  onResolveEndpointTarget,
}) => {
  if (!selectedNode && !selectedEdge) {
    return null;
  }

  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));

  if (selectedEdge && !selectedNode) {
    const src = nodeMap.get(selectedEdge.source);
    const dst = nodeMap.get(selectedEdge.target);

    return (
      <aside className="w-80 lg:w-96 h-full bg-[#111827] border-l border-slate-800 flex flex-col shrink-0 z-20 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-[#38BDF8]/15 border border-[#38BDF8]/40 text-[10px] font-bold uppercase text-[#38BDF8]">
              {selectedEdge.kind}
            </span>
            <h2 className="text-xs font-bold text-slate-100">Edge Contract</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {selectedEdge.isCircular && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/40 text-rose-200 flex items-start gap-2">
              <RefreshCw className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Circular Dependency Edge</div>
                <p className="text-[11px] text-rose-300/90 mt-0.5">
                  This edge participates in a strongly connected cycle detected via Tarjan SCC.
                </p>
              </div>
            </div>
          )}

          {selectedEdge.endpointMeta && (
            <EndpointContractSection
              meta={selectedEdge.endpointMeta}
              onResolveEndpointTarget={onResolveEndpointTarget}
            />
          )}

          <div className="space-y-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Source → Target
            </div>
            <div className="flex flex-col gap-1.5">
              {src && (
                <button
                  type="button"
                  onClick={() => onSelectNode(src.id)}
                  className="text-left px-3 py-2 rounded-lg bg-[#1E293B] border border-slate-700 hover:border-[#38BDF8] font-mono text-slate-100 truncate"
                >
                  {src.label}
                </button>
              )}
              {dst && (
                <button
                  type="button"
                  onClick={() => onSelectNode(dst.id)}
                  className="text-left px-3 py-2 rounded-lg bg-[#1E293B] border border-slate-700 hover:border-[#818CF8] font-mono text-slate-100 truncate"
                >
                  {dst.label}
                </button>
              )}
            </div>
          </div>

          {(selectedEdge.annotation || selectedEdge.label) && (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Signal / Label
              </div>
              <pre className="p-2.5 rounded-lg bg-[#0B0F19] border border-slate-800 text-[11px] font-mono text-[#38BDF8] whitespace-pre-wrap">
                {selectedEdge.annotation ?? selectedEdge.label}
              </pre>
            </div>
          )}
        </div>
      </aside>
    );
  }

  const node = selectedNode!;
  const ann = node.annotation;
  const isCircular = circularNodeIds.has(node.id);
  const canAnalyzeNode =
    node.kind !== 'directory' && node.kind !== 'service_boundary';
  const hasExistingAiAnnotation = Boolean(ann && ann.confidence === 'high') ||
    Boolean(ann && !node.tags?.includes('dangling_endpoint') && ann.technicalRole !== `${node.kind} ${node.label}`);

  const callers = allEdges
    .filter((e) => e.target === node.id)
    .map((e) => ({ edge: e, peer: nodeMap.get(e.source) }))
    .filter((item): item is { edge: GraphEdge; peer: GraphNode } => Boolean(item.peer));

  const callees = allEdges
    .filter((e) => e.source === node.id)
    .map((e) => ({ edge: e, peer: nodeMap.get(e.target) }))
    .filter((item): item is { edge: GraphEdge; peer: GraphNode } => Boolean(item.peer));

  return (
    <aside className="w-80 lg:w-96 h-full bg-[#111827] border-l border-slate-800 flex flex-col shrink-0 z-20 overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[#818CF8]/15 border border-[#818CF8]/40 text-[10px] font-bold uppercase text-[#818CF8]">
              {node.kind}
            </span>
            {ann && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#38BDF8]/10 border border-[#38BDF8]/30 text-[10px] text-[#38BDF8]">
                <Sparkles className="w-2.5 h-2.5" />
                {ann.confidence}
              </span>
            )}
          </div>
          <h2 className="text-sm font-bold text-slate-100 truncate mt-1 font-mono">
            {node.label}
          </h2>
          <p className="text-[11px] text-slate-400 font-mono truncate">
            {node.filePath}:{node.startLine}–{node.endLine}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 shrink-0"
          aria-label="Close inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {/* Metrics strip */}
        <div className="grid grid-cols-4 gap-1.5 text-center">
          <MetricTile label="LOC" value={node.metrics.loc} />
          <MetricTile label="CC" value={node.metrics.complexity} />
          <MetricTile label="In" value={node.metrics.inDegree} />
          <MetricTile label="Out" value={node.metrics.outDegree} />
        </div>

        {/* Endpoint Contract Section (if route or dangling target) */}
        {node.endpointMeta && (
          <EndpointContractSection
            meta={node.endpointMeta}
            onResolveEndpointTarget={onResolveEndpointTarget}
          />
        )}

        {/* Technical Role & Data Contract */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <Cpu className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Technical Role</span>
          </div>
          <div className="p-3 rounded-lg bg-[#1E293B] border border-slate-700/80 text-slate-100 font-medium leading-relaxed">
            {ann?.technicalRole ??
              `Deterministic AST ${node.kind} (${node.tags?.join(', ') || 'standard symbol'}).`}
          </div>
        </section>

        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <Code2 className="w-3.5 h-3.5 text-[#818CF8]" />
            <span>Data Contract</span>
          </div>
          <pre className="p-3 rounded-lg bg-[#0B0F19] border border-slate-800 text-[11px] font-mono text-[#38BDF8] whitespace-pre-wrap break-words">
            {ann?.dataContract ?? `${node.label} @ L${node.startLine}–L${node.endLine}`}
          </pre>
        </section>

        {/* State Mutations */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <Database className="w-3.5 h-3.5 text-emerald-400" />
            <span>State Mutations</span>
          </div>
          {ann && ann.stateMutations.length > 0 ? (
            <ul className="space-y-1">
              {ann.stateMutations.map((mut, idx) => (
                <li
                  key={idx}
                  className="px-2.5 py-1.5 rounded bg-[#0B0F19] border border-slate-800 font-mono text-[11px] text-emerald-300"
                >
                  {mut}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-[11px] text-slate-500 italic">
              No side-effect mutations recorded.
            </div>
          )}
        </section>

        {/* Logic Hazards & Edge Cases */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
            <span>Logic Hazards &amp; Edge Cases</span>
          </div>

          {isCircular && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/40 text-rose-200 flex items-start gap-2">
              <RefreshCw className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span className="text-[11px] leading-snug">
                Circular dependency cycle detected via Tarjan SCC. Break import/call cycle to avoid initialization order bugs.
              </span>
            </div>
          )}

          {ann && ann.logicHazards.length > 0 ? (
            <div className="space-y-1.5">
              {ann.logicHazards.map((hazard, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/40 text-amber-100 flex items-start gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0 mt-0.5" />
                  <span className="text-[11px] leading-snug">{hazard}</span>
                </div>
              ))}
            </div>
          ) : (
            !isCircular && (
              <div className="text-[11px] text-slate-500 italic">
                No hazards flagged for this node.
              </div>
            )
          )}
        </section>

        {/* Cross-References: Called by, Orchestrated in workflow, Referenced in comments */}
        {node.crossRefs && node.crossRefs.calledBy.length > 0 && (
          <section className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <ArrowDownLeft className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Called by ({node.crossRefs.calledBy.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {node.crossRefs.calledBy.map((ref, idx) => (
                <button
                  key={`${ref.filePath}:${ref.line}:${idx}`}
                  type="button"
                  onClick={() =>
                    ref.nodeId && nodeMap.has(ref.nodeId)
                      ? onSelectNode(ref.nodeId)
                      : onJumpToCode(ref.filePath, ref.line, ref.line)
                  }
                  className="px-2 py-1 rounded-md bg-[#1E293B] border border-slate-700 hover:border-[#38BDF8] text-[11px] font-mono text-slate-200 transition-colors truncate max-w-full"
                  title={`${ref.filePath}:L${ref.line}`}
                >
                  {ref.label} · L{ref.line}
                </button>
              ))}
            </div>
          </section>
        )}

        {node.crossRefs && node.crossRefs.orchestratedInWorkflow.length > 0 && (
          <section className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <GitBranch className="w-3.5 h-3.5 text-purple-400" />
              <span>
                Orchestrated in workflow ({node.crossRefs.orchestratedInWorkflow.length})
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {node.crossRefs.orchestratedInWorkflow.map((ref, idx) => (
                <button
                  key={`${ref.filePath}:${ref.line}:${idx}`}
                  type="button"
                  onClick={() => onJumpToCode(ref.filePath, ref.line, ref.line)}
                  className="px-2 py-1 rounded-md bg-purple-950/50 border border-purple-500/40 hover:border-purple-400 text-[11px] font-mono text-purple-200 transition-colors truncate max-w-full"
                  title={`${ref.filePath}:L${ref.line}`}
                >
                  {ref.label} · L{ref.line}
                </button>
              ))}
            </div>
          </section>
        )}

        {node.crossRefs && node.crossRefs.referencedInComments.length > 0 && (
          <section className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
              <span>
                Referenced in comments ({node.crossRefs.referencedInComments.length})
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {node.crossRefs.referencedInComments.map((ref, idx) => (
                <button
                  key={`${ref.filePath}:${ref.line}:${idx}`}
                  type="button"
                  onClick={() => onJumpToCode(ref.filePath, ref.line, ref.line)}
                  className="px-2 py-1 rounded-md bg-[#0B0F19] border border-slate-700 hover:border-slate-500 text-[11px] font-mono text-slate-400 transition-colors truncate max-w-full"
                >
                  {ref.label}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Callers (In-Degree) */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <ArrowDownLeft className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Callers / Inbound ({callers.length})</span>
          </div>
          {callers.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {callers.map(({ edge, peer }) => (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => onSelectNode(peer.id)}
                  className="px-2 py-1 rounded-md bg-[#1E293B] border border-slate-700 hover:border-[#38BDF8] text-[11px] font-mono text-slate-200 transition-colors truncate max-w-full"
                  title={`${peer.filePath}:${peer.startLine} (${edge.kind})`}
                >
                  {peer.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 italic">None in current view.</div>
          )}
        </section>

        {/* Callees (Out-Degree) */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <ArrowUpRight className="w-3.5 h-3.5 text-[#818CF8]" />
            <span>Callees / Outbound ({callees.length})</span>
          </div>
          {callees.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {callees.map(({ edge, peer }) => (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => onSelectNode(peer.id)}
                  className="px-2 py-1 rounded-md bg-[#1E293B] border border-slate-700 hover:border-[#818CF8] text-[11px] font-mono text-slate-200 transition-colors truncate max-w-full"
                  title={`${peer.filePath}:${peer.startLine} (${edge.kind})`}
                >
                  {peer.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 italic">None in current view.</div>
          )}
        </section>
      </div>

      {/* Primary Action Footer */}
      <div className="p-3 border-t border-slate-800 bg-[#0F172A] flex flex-col gap-2">
        {canAnalyzeNode && (
          <button
            type="button"
            onClick={() => onAnalyzeNode(node.id, hasExistingAiAnnotation)}
            className="w-full py-2 px-3 rounded-lg bg-[#1E293B] hover:bg-slate-700 border border-[#38BDF8]/50 text-[#38BDF8] font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            <span>{hasExistingAiAnnotation ? 'Re-Analyze' : 'Analyze Node'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onJumpToCode(node.filePath, node.startLine, node.endLine)}
          className="w-full py-2 px-3 rounded-lg bg-[#38BDF8] hover:bg-sky-300 text-[#0B0F19] font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Code2 className="w-4 h-4" />
          <span>Jump to Source (Line {node.startLine})</span>
        </button>
      </div>
    </aside>
  );
};

const EndpointContractSection: React.FC<{
  meta: EndpointMeta;
  onResolveEndpointTarget: (consumerEdgeKey: string, targetNodeId: string) => void;
}> = ({ meta, onResolveEndpointTarget }) => (
  <section className="space-y-2">
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        <Globe className="w-3.5 h-3.5 text-emerald-400" />
        <span>Endpoint Contract</span>
      </div>
      {meta.isDangling ? (
        <span className="px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/60 text-[10px] font-bold uppercase text-red-300">
          Dangling
        </span>
      ) : meta.isAmbiguous ? (
        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/60 text-[10px] font-bold uppercase text-amber-300">
          Ambiguous
        </span>
      ) : null}
    </div>

    <div className="p-3 rounded-lg bg-[#0B0F19] border border-slate-800 space-y-2 font-mono text-[11px]">
      <div className="flex items-center gap-2">
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
            meta.isDangling
              ? 'bg-red-500/20 border-red-500/50 text-red-300'
              : meta.isAmbiguous
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                : meta.method === 'WS'
                  ? 'bg-purple-500/20 border-purple-500/50 text-purple-300'
                  : 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
          }`}
        >
          {meta.method}
        </span>
        <span className="text-slate-100 break-all">{meta.normalizedPath}</span>
      </div>

      {meta.producerHandler && (
        <div className="text-[11px] text-slate-300">
          <span className="text-slate-500">Producer: </span>
          <span className="text-emerald-300">{meta.producerHandler}</span>
        </div>
      )}

      {meta.requestSchema && (
        <div className="text-[11px] text-slate-300">
          <span className="text-slate-500">Request: </span>
          <span className="text-[#38BDF8]">{meta.requestSchema}</span>
        </div>
      )}

      {meta.responseSchema && (
        <div className="text-[11px] text-slate-300">
          <span className="text-slate-500">Response: </span>
          <span className="text-[#818CF8]">{meta.responseSchema}</span>
        </div>
      )}

      {meta.isAmbiguous && meta.consumerEdgeKey && meta.candidateTargets && meta.candidateTargets.length > 1 && (
        <div className="pt-2 border-t border-slate-800 space-y-1.5 font-sans">
          <div className="text-[11px] text-amber-200 font-medium">
            Multiple backends expose{' '}
            <span className="font-mono font-bold">
              {meta.method} {meta.normalizedPath}
            </span>{' '}
            — select target service:
          </div>
          <div className="flex flex-col gap-1.5">
            {meta.candidateTargets.map((cand) => (
              <button
                key={cand.nodeId}
                type="button"
                onClick={() =>
                  onResolveEndpointTarget(meta.consumerEdgeKey!, cand.nodeId)
                }
                className="text-left px-2.5 py-1.5 rounded bg-[#1E293B] hover:bg-amber-500/20 border border-amber-500/40 hover:border-amber-400 text-[11px] font-mono text-amber-100 transition-colors cursor-pointer"
              >
                {cand.filePath} · {cand.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  </section>
);

const MetricTile: React.FC<{ label: string; value: number }> = ({
  label,
  value,
}) => (
  <div className="p-1.5 rounded-lg bg-[#0B0F19] border border-slate-800">
    <div className="text-[9px] uppercase text-slate-500 font-semibold">{label}</div>
    <div className="text-xs font-mono font-bold text-slate-100">{value}</div>
  </div>
);

