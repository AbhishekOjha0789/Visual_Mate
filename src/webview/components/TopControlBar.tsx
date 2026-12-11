import React from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Camera,
  Crosshair,
  Gauge,
  GitBranch,
  Hand,
  LayoutGrid,
  MousePointer2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AiQueueStatus,
  GraphSnapshot,
  ProjectLens,
  ZoomLevel,
} from '../../shared/protocol';

export type QuickFilterMode = 'ALL' | 'HAZARDS' | 'CIRCULAR';

interface TopControlBarProps {
  snapshot: GraphSnapshot | null;
  queueStatus: AiQueueStatus | null;
  zoomLevel: ZoomLevel;
  depthRange: [number, number];
  lensOverride: ProjectLens | 'AUTO';
  searchQuery: string;
  quickFilter: QuickFilterMode;
  autoFollow: boolean;
  showDataFlow: boolean;
  showAiNotes: boolean;
  onZoomChange: (zoom: ZoomLevel) => void;
  onDepthRangeChange: (range: [number, number]) => void;
  onLensChange: (lens: ProjectLens | 'AUTO') => void;
  onSearchChange: (q: string) => void;
  onQuickFilterChange: (mode: QuickFilterMode) => void;
  onToggleAutoFollow: () => void;
  onToggleDataFlow: () => void;
  onToggleAiNotes: () => void;
  onRelayout: () => void;
  onAnalyzeFile: () => void;
  onClearCache: () => void;
  cursorMode: 'pan' | 'select';
  onCursorModeChange: (mode: 'pan' | 'select') => void;
  selectedCount: number;
  isCopyingPng?: boolean;
  onCopyPng: () => void;
  onCopyAiContext: () => void;
}

const ZOOM_OPTIONS: Array<{ value: ZoomLevel; label: string }> = [
  { value: 'L1_SYSTEM', label: 'L1 System' },
  { value: 'L2_MODULE', label: 'L2 Module' },
  { value: 'L3_FILE', label: 'L3 File' },
  { value: 'L4_INTRA_FILE', label: 'L4 Logic' },
];

const LENS_LABELS: Record<ProjectLens, string> = {
  FASTAPI_BACKEND: 'FastAPI Backend',
  LANGGRAPH_AGENT: 'LangGraph Agent',
  REACT_FRONTEND: 'React Frontend',
  DSA_SINGLE_FILE: 'DSA Single File',
  ANDROID_COMPOSE: 'Jetpack Compose',
  GENERIC_MODULAR: 'Generic Modular',
};

export const TopControlBar: React.FC<TopControlBarProps> = ({
  snapshot,
  queueStatus,
  zoomLevel,
  depthRange,
  lensOverride,
  searchQuery,
  quickFilter,
  autoFollow,
  showDataFlow,
  showAiNotes,
  onZoomChange,
  onDepthRangeChange,
  onLensChange,
  onSearchChange,
  onQuickFilterChange,
  onToggleAutoFollow,
  onToggleDataFlow,
  onToggleAiNotes,
  onRelayout,
  onAnalyzeFile,
  onClearCache,
  cursorMode,
  onCursorModeChange,
  selectedCount,
  isCopyingPng = false,
  onCopyPng,
  onCopyAiContext,
}) => {
  const maxDepth = Math.max(1, snapshot?.maxDepth ?? 3);
  const detectedLens = snapshot?.detectedLens ?? 'GENERIC_MODULAR';
  const activeLens = snapshot?.activeLens ?? detectedLens;
  const aiStatus = snapshot?.aiStatus;
  const effectiveQueue = queueStatus ?? aiStatus?.queueStatus;

  const remainingQuota = effectiveQueue?.remainingQuotaInWindow ?? 10;
  const maxQuota = effectiveQueue?.maxRequestsPerMinute ?? 10;
  const cooldownSeconds = effectiveQueue?.cooldownSeconds ?? 0;
  const queuedTotal =
    (effectiveQueue?.queuedCount ?? 0) + (effectiveQueue?.inFlightCount ?? 0);

  return (
    <header className="w-full bg-[#111827] border-b border-slate-800 px-3 py-2 flex flex-col gap-2 shrink-0 z-20">
      {/* Row 1: Zoom segmented control, Depth selector, Lens, Quota & AI Status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 pr-2 border-r border-slate-800">
            <Activity className="w-4 h-4 text-[#38BDF8]" />
            <span className="text-xs font-bold tracking-wide text-slate-100">
              CodePulse
            </span>
          </div>

          {/* Segmented Zoom Slider */}
          <div
            className="inline-flex rounded-lg bg-[#0B0F19] p-0.5 border border-slate-800"
            role="group"
            aria-label="Zoom Level"
          >
            {ZOOM_OPTIONS.map((opt) => {
              const active = zoomLevel === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onZoomChange(opt.value)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    active
                      ? 'bg-[#1E293B] text-[#38BDF8] shadow-sm border border-[#38BDF8]/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Directory Depth Range Selector */}
          <div className="flex items-center gap-1.5 bg-[#0B0F19] border border-slate-800 rounded-lg px-2 py-1 text-[11px] text-slate-300">
            <span className="text-slate-400">Depth</span>
            <select
              aria-label="Minimum directory depth"
              value={depthRange[0]}
              onChange={(e) => {
                const min = Number(e.target.value);
                onDepthRangeChange([min, Math.max(min, depthRange[1])]);
              }}
              className="bg-transparent text-slate-100 font-mono focus:outline-none cursor-pointer"
            >
              {Array.from({ length: maxDepth + 1 }, (_, i) => (
                <option key={i} value={i} className="bg-[#111827]">
                  {i}
                </option>
              ))}
            </select>
            <span className="text-slate-500">..</span>
            <select
              aria-label="Maximum directory depth"
              value={depthRange[1]}
              onChange={(e) => {
                const max = Number(e.target.value);
                onDepthRangeChange([Math.min(depthRange[0], max), max]);
              }}
              className="bg-transparent text-slate-100 font-mono focus:outline-none cursor-pointer"
            >
              {Array.from({ length: maxDepth + 1 }, (_, i) => (
                <option key={i} value={i} className="bg-[#111827]">
                  {i}
                </option>
              ))}
            </select>
          </div>

          {/* Project Lens Badge & Override */}
          <div className="flex items-center gap-1.5 bg-[#0B0F19] border border-slate-800 rounded-lg px-2 py-1 text-[11px]">
            <span className="px-1.5 py-0.5 rounded bg-[#818CF8]/15 text-[#818CF8] font-semibold border border-[#818CF8]/30">
              LENS
            </span>
            <select
              aria-label="Project Lens override"
              value={lensOverride}
              onChange={(e) =>
                onLensChange(e.target.value as ProjectLens | 'AUTO')
              }
              className="bg-transparent text-slate-100 font-medium focus:outline-none cursor-pointer"
            >
              <option value="AUTO" className="bg-[#111827]">
                Auto ({LENS_LABELS[detectedLens]})
              </option>
              {(Object.keys(LENS_LABELS) as ProjectLens[]).map((lensKey) => (
                <option key={lensKey} value={lensKey} className="bg-[#111827]">
                  {LENS_LABELS[lensKey]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Telemetry, Sliding-Window Quota Pill & AI Analyze Trigger */}
        <div className="flex items-center gap-2 text-[11px]">
          {snapshot && (
            <span className="text-slate-400 font-mono hidden sm:inline">
              {snapshot.stats.totalFiles} files · {snapshot.stats.totalSymbols} syms
              {snapshot.stats.cycleCount > 0 && (
                <span className="text-rose-400 ml-1.5">
                  · {snapshot.stats.cycleCount} cycle(s)
                </span>
              )}
            </span>
          )}

          {/* Sliding-Window Quota Pill */}
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium ${
              cooldownSeconds > 0
                ? 'bg-amber-500/15 border-amber-500/45 text-amber-300'
                : queuedTotal > 0
                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  : 'bg-[#0B0F19] border-slate-700 text-slate-300'
            }`}
            title="Rolling 60-second request quota window"
          >
            <Gauge className="w-3 h-3" />
            {cooldownSeconds > 0
              ? `Cooldown: ${cooldownSeconds}s · Queued: ${queuedTotal}`
              : queuedTotal > 0
                ? `Quota: ${remainingQuota}/${maxQuota} · Queued: ${queuedTotal}`
                : `Quota: ${remainingQuota}/${maxQuota}`}
          </span>

          {/* Explicit Analyze File Trigger */}
          <button
            type="button"
            onClick={onAnalyzeFile}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#38BDF8]/15 hover:bg-[#38BDF8]/25 border border-[#38BDF8]/50 text-[11px] font-semibold text-[#38BDF8] transition-colors cursor-pointer"
            title={
              aiStatus?.enabled
                ? `Run batched AI analysis on active file (${aiStatus.model})`
                : 'Configure Gemini API key or OpenAI-compatible provider in Settings'
            }
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze File</span>
          </button>

          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${
              aiStatus?.enabled
                ? queuedTotal > 0
                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
            title={
              aiStatus?.enabled
                ? `${aiStatus.model}: ${aiStatus.cachedCount} cached, ${queuedTotal} queued`
                : 'Configure codepulse.geminiApiKey or switch codepulse.provider to openai-compatible in VS Code Settings'
            }
          >
            {aiStatus?.enabled
              ? queuedTotal > 0
                ? `Enriching (${queuedTotal})`
                : `AI Ready (${aiStatus.cachedCount})`
              : `AST Offline (${activeLens === 'DSA_SINGLE_FILE' ? 'DSA' : 'Local'})`}
          </span>
        </div>
      </div>

      {/* Row 2: Search, Hazard/Cycle filters, Toggle buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-1 min-w-[220px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Filter symbol, file, or hazard..."
              className="w-full bg-[#0B0F19] border border-slate-800 focus:border-[#38BDF8] rounded-lg pl-8 pr-3 py-1 text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
            />
          </div>

          <div className="inline-flex rounded-lg bg-[#0B0F19] p-0.5 border border-slate-800 text-[11px]">
            <button
              type="button"
              onClick={() => onQuickFilterChange('ALL')}
              className={`px-2 py-0.5 rounded ${
                quickFilter === 'ALL'
                  ? 'bg-slate-800 text-slate-100 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() =>
                onQuickFilterChange(quickFilter === 'HAZARDS' ? 'ALL' : 'HAZARDS')
              }
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                quickFilter === 'HAZARDS'
                  ? 'bg-[#F59E0B]/20 text-[#F59E0B] font-semibold'
                  : 'text-slate-400 hover:text-[#F59E0B]'
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              Hazards
            </button>
            <button
              type="button"
              onClick={() =>
                onQuickFilterChange(quickFilter === 'CIRCULAR' ? 'ALL' : 'CIRCULAR')
              }
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                quickFilter === 'CIRCULAR'
                  ? 'bg-rose-500/20 text-rose-300 font-semibold'
                  : 'text-slate-400 hover:text-rose-300'
              }`}
            >
              <RefreshCw className="w-3 h-3" />
              Cycles
            </button>
          </div>
        </div>

        {/* Toggle Buttons */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className="flex items-center bg-[#0B0F19] border border-slate-800 rounded-lg p-0.5 text-[11px]"
            role="group"
            aria-label="Canvas Cursor Mode"
          >
            <button
              type="button"
              onClick={() => onCursorModeChange('pan')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors ${
                cursorMode === 'pan'
                  ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="Pan Tool (K) — drag anywhere to pan canvas (or hold Space)"
            >
              <Hand className="w-3.5 h-3.5" />
              <span>Pan (K)</span>
            </button>
            <button
              type="button"
              onClick={() => onCursorModeChange('select')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors ${
                cursorMode === 'select'
                  ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="Select & Drag Tool (H) — drag canvas for marquee select, drag nodes to move"
            >
              <MousePointer2 className="w-3.5 h-3.5" />
              <span>Select (H)</span>
            </button>
          </div>
          <ToggleButton
            active={autoFollow}
            onClick={onToggleAutoFollow}
            icon={<Crosshair className="w-3.5 h-3.5" />}
            label="Auto-Follow Cursor"
          />
          <ToggleButton
            active={showDataFlow}
            onClick={onToggleDataFlow}
            icon={<GitBranch className="w-3.5 h-3.5" />}
            label="Show Data Flow"
          />
          <ToggleButton
            active={showAiNotes}
            onClick={onToggleAiNotes}
            icon={<Sparkles className="w-3.5 h-3.5" />}
            label="AI Co-Dev Notes"
          />
          <button
            type="button"
            onClick={onCopyAiContext}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B0F19] border border-slate-800 hover:border-indigo-400/50 text-[11px] font-medium text-slate-200 transition-colors"
            title="Copy compact AI architecture Markdown context (<1,500 tokens) to clipboard"
          >
            <Bot className="w-3.5 h-3.5 text-[#818CF8]" />
            <span>Copy AI Context</span>
          </button>
          <button
            type="button"
            onClick={onCopyPng}
            disabled={isCopyingPng}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B0F19] border border-slate-800 hover:border-emerald-500/50 text-[11px] font-medium text-slate-200 transition-colors disabled:opacity-60"
            title={
              selectedCount > 0
                ? `Copy ${selectedCount} selected node(s) as 2x PNG (Ctrl+C or Ctrl+Shift+C)`
                : 'Copy current canvas viewport as 2x PNG (Ctrl+Shift+C)'
            }
          >
            <Camera className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              {isCopyingPng
                ? 'Exporting...'
                : selectedCount > 0
                  ? `Copy PNG (${selectedCount})`
                  : 'Copy PNG'}
            </span>
          </button>
          <button
            type="button"
            onClick={onRelayout}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B0F19] border border-slate-800 hover:border-slate-600 text-[11px] font-medium text-slate-200 transition-colors"
            title="Recompute ELK hierarchical layout"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[#38BDF8]" />
            Re-Layout
          </button>
          <button
            type="button"
            onClick={onClearCache}
            className="inline-flex items-center gap-1 p-1.5 rounded-lg bg-[#0B0F19] border border-slate-800 hover:border-rose-500/50 text-slate-400 hover:text-rose-300 transition-colors"
            title="Clear AI Annotation Cache"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};

interface ToggleButtonProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}

const ToggleButton: React.FC<ToggleButtonProps> = ({
  active,
  onClick,
  icon,
  label,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
      active
        ? 'bg-[#1E293B] border-[#38BDF8]/50 text-[#38BDF8]'
        : 'bg-[#0B0F19] border-slate-800 text-slate-400 hover:text-slate-200'
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);

