# CodePulse Viz

**Real-time, local-first, multi-zoom architectural and logical visualizer for VS Code** powered by deterministic **Tree-sitter WASM** parsing, **ELK.js** hierarchical graph layout, **React Flow**, and quota-safe, SHA-256 cached **AI Co-Developer** annotations.

CodePulse Viz never asks an LLM to guess or invent your codebase topology. Every container, symbol, call edge, cross-service HTTP/WebSocket contract, LangGraph state transition, and dependency cycle is extracted deterministically from AST syntax trees and rendered in a native dark-obsidian side canvas (`ViewColumn.Beside`).

---

## Architecture & Supported Stacks

- **Zero-Native WASM Parser (`web-tree-sitter`):** Bundles 6 WASM grammars (`tree-sitter.wasm`, `python`, `typescript`, `tsx`, `javascript`, `kotlin`) directly inside `dist/wasm/` with zero native compilation or runtime dependencies.
- **Supported Frameworks & Lenses:**
  - **Python (`FASTAPI_BACKEND`):** Detects `FastAPI`, `APIRouter(prefix=...)`, `include_router(...)`, Pydantic schemas, `Depends(...)` auth checks, and missing-auth endpoint hazards.
  - **Python (`LANGGRAPH_AGENT`):** Detects `StateGraph`, `add_node` (including nested helper wrappers like `with_schema_logging(...)`), `add_edge`, `add_conditional_edges`, `set_entry_point`, and `END` terminals.
  - **TypeScript / JavaScript (`REACT_FRONTEND`):** Detects React components, hooks (`useState`, `useEffect`, custom `use*` hooks), `fetch`/`axios`/`WebSocket` boundaries, and custom `apiFetch(...)` wrappers.
  - **Kotlin (`ANDROID_COMPOSE`):** Detects `build.gradle(.kts)` / `AndroidManifest.xml` Android modules, `@Composable` functions (`COMPOSE` nodes), `ViewModel` / `Repository` classes, Retrofit annotations (`@GET`, `@POST`, `@PUT`, `@PATCH`, `@DELETE`, `@HTTP`, `@RequestMapping`), and Ktor client calls.
  - **Hybrid Multi-Lens Services:** Services combining multiple stacks (e.g., `FASTAPI + LANGGRAPH`) retain both lenses and render combined framework badges on `service_boundary` containers.
  - **Algorithmic / Single-File (`DSA_SINGLE_FILE`) & Generic (`GENERIC_MODULAR`):** Automatically activates focused algorithmic/modular visualizations for small standalone workspaces (including `.py`, `.ts`, `.tsx`, `.js`, `.jsx`, `.kt`, `.kts`, `.cpp`, `.java` file detection).

---

## Multi-Zoom Views (`L1 System` → `L4 Logic`)

Switch seamlessly across four hierarchical zoom scopes from the top control bar:

| Zoom Level | Scope | What It Displays | When to Use |
| :--- | :--- | :--- | :--- |
| **`L1 System`** | Whole Repository | `service_boundary` containers, depth-filtered directories/files, and rolled-up cross-service `api_endpoint` / `ws_channel` links | Inspecting microservice boundaries, client-to-backend HTTP/WS contracts, and dangling endpoints |
| **`L2 Module`** | Selected Service / Folder | Directory/file containers, classes, routes, `agent_node`s, `ui_component`s, and 1-hop external callers/endpoints | Exploring how a module, Android feature package, or backend service wires handlers together |
| **`L3 File`** | Active File + 1-Hop Neighbors | All symbols inside the focused file plus directly connected external callers/callees and orchestrated workflow nodes | Tracing inbound callers and outbound dependencies around the file you are editing |
| **`L4 Logic`** | Single-File Intra-Flow | Strict left-to-right internal call, state mutation, and `data_flow` graph inside one file | Debugging internal function decomposition, branching complexity, and state mutations |

---

## Cross-Service, Workflow & Cross-Reference Intelligence

- **Host-Agnostic Cross-Service Endpoint Linking:**
  - Strips `scheme://host[:port]` authorities from hosted URLs (`https://*.onrender.com/...`, `http://localhost:8000/...`, `wss://...`), scans `.env` / `.env.example` / `config.json` / `config.example.json` for configured API base paths, resolves local URL variables (`urllib.request`, `requests`, `httpx`, `aiohttp`, `fetch`, `axios`, `Ktor`, `Retrofit`), and traces custom fetch wrappers (`apiFetch('/tasks')` + `API_BASE = '/api/v1'`).
  - Normalized paths link consumers to matching server routes (`METHOD /path`, with `:param` segment normalization and trailing segment postfix matching). Internal unmatched calls are flagged as **Dangling Endpoints** (`#EF4444` crimson).
- **1% Ambiguous Endpoint Resolution:**
  - When multiple backend services expose the same `(METHOD, path)`, CodePulse marks the edge ambiguous and presents an inline target picker in the canvas banner and Inspector Drawer. Choosing a backend persists your selection in `.vscode/.codepulse-cache.json` (`endpointBindings`).
- **2-Phase Symbol & Keyword Cross-Reference Engine:**
  - **Phase 1** builds a workspace-wide symbol, constant, route, and workflow-key catalog; **Phase 2** classifies active identifiers, workflow wiring, endpoint literals, and comments separately.
  - Commented-out code (e.g., `# workflow.add_node(...)`) never creates active execution edges and is surfaced in the Inspector under **`Referenced in comments`**, alongside **`Called by`** and **`Orchestrated in workflow`**.
  - Unreferenced or commented-only symbols automatically receive zero-quota deterministic Co-Dev hazard diagnostics.
- **Circular Dependency Detection:**
  - Runs **Tarjan's Strongly Connected Components (SCC)** algorithm across file imports and symbol call/transition graphs to highlight cycles in rose (`#F43F5E`).

---

## Canvas Controls, Shortcuts & Exports

- **Figma-Style Cursor Modes:**
  - **`Pan (K)`** — Default mode (`cursor-grab`). Drag anywhere on the canvas to pan smoothly without accidentally moving or selecting nodes.
  - **`Select (H)`** — Left-click selects nodes/edges, drag on empty canvas to marquee box-select (`SelectionMode.Partial`), and drag nodes to reposition.
  - **`Space` (Hold)** — Temporarily holds `Pan` mode while pressed in `Select` mode.
- **Interactive `MiniMap`:** Always interactive (`pannable` + `zoomable`) in both `Pan (K)` and `Select (H)` modes—click to jump, drag to pan, or scroll to zoom.
- **Toolbar Filters & Navigation:**
  - **Depth Range (`0..N`):** Controls directory nesting depth at `L1 System`.
  - **Lens Override:** Auto-detected lens with manual override dropdown.
  - **Quick Filters & Search:** Filter by symbol name, hazard text, or path, or switch **`All | Hazards | Cycles`**.
  - **Toggles:** `Auto-Follow Cursor` (highlights the enclosing symbol as you move your editor cursor), `Show Data Flow`, `AI Co-Dev Notes`, and `Re-Layout`.
- **High-DPI PNG Export (`Ctrl+Shift+C` / `Copy PNG`):**
  - Captures selected nodes (`Copy PNG (N)`, cropped tightly around `getNodesBounds` with `32px` padding) or the full visible viewport at **`2x` DPI** (`#0B1120` dark background) directly to your clipboard—with automatic VS Code Save Dialog fallback if clipboard write permissions are restricted.
  - Shortcuts: **`Ctrl+Shift+C`** (`Cmd+Shift+C` on macOS) anywhere outside text inputs, or **`Ctrl+C`** (`Cmd+C`) when canvas nodes are selected.
- **AI Agent Architectural Context Exporter (`Copy AI Context` & Auto-Sync):**
  - Click **`Copy AI Context`** (or run command **`CodePulse: Copy AI Architecture Context`**) to copy a token-efficient (`< 1,500` tokens) Markdown summary of services, API contracts, LangGraph workflows, dependency cycles, complexity hotspots (`CC >= 15`), and dead/commented symbols.
  - When `codepulse.syncAiContextFile` is enabled (default), CodePulse automatically keeps `.vscode/.codepulse-context.md` updated on every graph rebuild so AI coding assistants can read deterministic architecture context without scanning the workspace.

---

## Commands

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`):

- `CodePulse: Open Live Architecture Visualizer` (`codepulse.openVisualizer`)
- `CodePulse: Zoom to Active File` (`codepulse.focusCurrentFile`)
- `CodePulse: Copy AI Architecture Context` (`codepulse.copyAiContext`)
- `CodePulse: Clear AI Annotation Cache` (`codepulse.clearCache`)

---

## Extension Settings & Local Cache

CodePulse Viz works **100% deterministically offline** with zero API key required. AI Co-Developer annotations are optional and strictly rate-limited:

| Setting | Default | Description |
| :--- | :--- | :--- |
| `codepulse.geminiApiKey` | `""` | API key for Gemini (or Bearer token when `codepulse.provider` is `"openai-compatible"`). |
| `codepulse.geminiModel` | `"gemini-3.5-flash-lite"` | Model ID used for batched Co-Dev AST node annotations. |
| `codepulse.provider` | `"gemini"` | LLM provider backend: `"gemini"` or `"openai-compatible"` (Ollama, Groq, OpenRouter, vLLM). |
| `codepulse.baseUrl` | `"http://localhost:11434/v1"` | Base URL for `"openai-compatible"` `/chat/completions` requests. |
| `codepulse.aiTriggerMode` | `"on-demand"` | `"on-demand"` (zero background calls until **Analyze File** / **Analyze Node** is clicked), `"active-file-only"`, or `"all-visible"`. |
| `codepulse.maxRequestsPerMinute` | `10` | Hard sliding-window rate limit (1–60 RPM) with queued cooldown tracking and HTTP 429 exponential backoff. |
| `codepulse.autoFollowActiveEditor` | `true` | Automatically highlights and tracks the active editor file/symbol in the visualizer. |
| `codepulse.syncAiContextFile` | `true` | Automatically writes `.vscode/.codepulse-context.md` whenever the architecture graph rebuilds. |
| `codepulse.ignoreGlobs` | `["**/node_modules/**", "**/.git/**", ...]` | Glob patterns excluded from AST parsing and graph construction. |

### Local Cache (`.vscode/.codepulse-cache.json`)
- AI annotations are keyed by each AST node's deterministic `SHA-256` content + neighbor hash and persisted in `.vscode/.codepulse-cache.json`, avoiding redundant LLM requests across restarts while automatically invalidating only modified symbols.
- Ambiguous endpoint bindings chosen by the user are also stored in `.vscode/.codepulse-cache.json`.
