// IPC façade
//
// Tauri returns T directly on success and throws a string on Err.
// Domain groups keep components to ~5 imports each.

import { invoke, Channel } from '@tauri-apps/api/core';
export { Channel };
import type {
  DownloadProgressEvent,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  ModelLoadProgressEvent,
  MemoryNotesLine,
  UsageSummaryLine,
} from './events';
import { events as agentEvents } from './events';

// ── Types (mirrors Rust structs exactly — snake_case, no rename_all) ──────────
export type { DownloadProgressEvent, DownloadCompleteEvent, DownloadErrorEvent };
export type { ModelLoadProgressEvent };
export type { StreamProgressEvent, RateLimitedEvent, RsiEngineEventLine, FractalActivityLine, DreamCycleLine, MemoryNotesLine } from './events';

/**
 * One row of the voice-engine picker — mirrors `cinderpaw_core::tts::TtsEngine`.
 *
 * `isLocal` must be shown before recording starts, not buried in settings: with
 * a hosted engine every spoken reply leaves the machine, and a local-first
 * product that does not say so has lied by omission.
 *
 * `available: false` means the engine is catalogued but not built into this
 * version. The row is shown (so the plan is visible) and cannot be chosen (so it
 * cannot lie) — `from_id` refuses it in Rust regardless of what the UI does.
 */
export interface TtsProviderInfo {
  id: string;
  label: string;
  isLocal: boolean;
  needsKey: boolean;
  needsBaseUrl: boolean;
  needsModel: boolean;
  /** Runs from a file the user must fetch first. A property rather than a list of
   *  ids in this file, so the next local engine cannot skip the download step. */
  needsDownload: boolean;
  consoleUrl: string | null;
  note: string;
  available: boolean;
}

/**
 * One selectable voice, listed by the vendor. `locale` is empty for a
 * multilingual voice — which is not "English", it means the voice follows the
 * text, and that is what a bilingual conversation needs.
 */
export interface TtsVoice { id: string; label: string; locale: string }

/**
 * One on-device transcription model THIS build can load — mirrors
 * `commands::voice::SttModel`.
 *
 * The list comes from the binary rather than from a table here, because the
 * frontend ships as one bundle for every build and cannot know whether the
 * engine underneath it is Moonshine, whisper, or nothing at all. `size_mb` is
 * on the row and not behind the download: it is the reason somebody picks one
 * model over another.
 */
// snake_case on purpose: the Rust struct has no `rename_all`, so this is the
// name that arrives. `sizeMb` here read undefined and the picker said "undefined MB".
export interface SttModel { id: string; label: string; size_mb: number; present: boolean }

/**
 * One speech-to-speech vendor a call can run on — mirrors
 * `commands::livekit::S2sProviderInfo`.
 *
 * `voices` is per vendor because a voice id only means something to the vendor
 * that issued it; `connected` is whether a key is actually stored, which is the
 * difference between an assistant and an echo.
 */
export interface S2sProviderInfo {
  id: string;
  label: string;
  voices: string[];
  default_voice: string;
  /**
   * Assembled from the app's own STT / model / TTS choices rather than being one
   * vendor's session. Whether anything leaves the device is decided by those
   * engines, not by this flag.
   */
  pipeline: boolean;
  connected: boolean;
}

export interface Message       { role: string; content: string; images?: string[] }
export interface InferParams   {
  temperature: number;
  top_p: number;
  repeat_penalty: number;
  max_tokens: number;
  system_prompt?: string | null;
  tools?: string[] | null;
}
export interface LoadedModel   { path: string; name: string; ctx_len: number; n_ctx_train: number;
                                 /** e.g. "GPU (vulkan, 24/32 layers)" · "CPU (GPU build, but offload unavailable)" · "CPU" */
                                 backend: string; gpu_layers: number; gpu_layers_total: number }
export interface ModelInfo     {
  id: string; name: string; path: string; size_bytes: number;
  quant?: string | null; ctx_len?: number | null; loaded: boolean;
  /**
   * True for a model that turns text into vectors and cannot hold a
   * conversation.
   *
   * Rust has carried this on `ModelInfo` for a while, with a doc comment saying
   * it exists so each of its many callers can decide for itself. This
   * hand-written mirror never gained the field, so no caller on this side could
   * decide anything: both model pickers listed `bge-m3`, and because it sorts
   * before every chat model and a menu focuses its first row on open, opening
   * the picker looked like it had chosen the one model that can only return
   * vectors. The Models tab and the download panel must still NOT filter on it
   * — hiding a file somebody is trying to delete is worse.
   */
  is_embedding: boolean;
}
export interface SystemInfo {
  os: string;
  cpu: string;
  cores: number;
  ram_total_mb: number;
  ram_used_mb: number;
  gpu_name: string;
  vram_total_mb: number;
  vram_used_mb: number;
  supports_vulkan: boolean;
}

// At-rest encryption posture for the host disk (H-1). `state` is "on" | "off"
// | "unknown"; `detail` is a human-readable note for the UI.
export interface DiskEncryptionStatus {
  state: 'on' | 'off' | 'unknown';
  detail: string;
}

// MCP "Extensions" — display-safe views only (no transports, paths, or keys)
export interface McpConfigField {
  key: string;
  label: string;
  secret: boolean;
  optional: boolean;
}
export interface McpCatalogEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  logo_url?: string;
  fields: McpConfigField[];
  /** Connecting opens a browser for the user to sign in to the publisher. */
  browser_login: boolean;
}
export interface McpServerView {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  logo_url?: string;
  enabled: boolean;
  running: boolean;
}
export interface McpToolView { name: string; description: string }

// Connectors — inbound messaging surfaces over the local agent. Field names
// match Rust snake_case serialization exactly.
//
// v2 (2026-07-07) — Decision D Phase 1 delivered connector catalog with
// rich metadata (`pairing_method`, `validate_endpoint`,
// `oauth_client_id_source`, `qr_setup_endpoint`). Older React callers
// that only read `id/name/icon/fields/auth_kind` keep working — every
// new field is optional. The richer surface lands when the Connectors
// tab lands as part of Phase 2.
export interface ConnectorField { key: string; label: string; secret: boolean }

/** A pairing in flight. Public values only — what to type and where. The
 *  device code is a credential and never crosses this boundary. */
/** Ops of `cinderpaw_meta` (L6): the panel's four, plus the chat card's three. */
export type MetaOp = 'status' | 'evolve' | 'rollback' | 'history' | 'proposal' | 'approve' | 'deny';

export type ConnectorAuthState = {
  kind: 'waiting_for_user';
  user_code: string;
  verification_uri: string;
  expires_at: number;
};

/** Status is a value derived from the credential, never "enabled in a file".
 *  `error` carries its own words because the person needs them. */
export type ConnectorAccountStatus =
  | 'disconnected'
  | 'pairing'
  | 'connected'
  | 'expired'
  | 'revoked'
  | { error: string };

export interface ConnectorAccount {
  connector_id: string;
  display_name?: string | null;
  status: ConnectorAccountStatus;
  metadata: Record<string, string>;
  auth_state?: ConnectorAuthState | null;
  secret_ref?: string | null;
  expires_at?: number | null;
}
export interface ConnectorCatalogEntry {
  id: string;
  name: string;
  description: string;
  icon: string;
  logo_url?: string;
  fields: ConnectorField[];
  auth_kind: string; // "token" | "qr"
  coming_soon: boolean;
  /** Optional rich metadata exposed by v2+ catalog payloads. */
  pairing_fields?: Array<{ key: string; label: string; secret: boolean }>;
  pairing_method?: 'bot_token' | 'oauth' | 'qr';
  console_url?: string | null;
  free_tier_note?: string | null;
  /** Provider probe URL metadata; no generic gateway validator is implemented. */
  validate_endpoint?: string | null;
  /** OAuth scope metadata; current wizard cards do not render this list. */
  oauth_scopes?: string[];
  /** OAuth client-id source, when `pairing_method === 'oauth'`. */
  oauth_client_id_source?: { kind: 'env' | 'keychain'; ref: string } | null;
  /** Reserved QR setup endpoint; unset until a gateway route is implemented. */
  qr_setup_endpoint?: string | null;
}
export interface ConnectorView {
  id: string;
  name: string;
  description: string;
  icon: string;
  logo_url?: string;
  fields: ConnectorField[];
  auth_kind: string;
  coming_soon: boolean;
  enabled: boolean;
  filled: string[];   // field keys that hold a value (never the values)
  linked: boolean;    // QR connectors: session established
  allowlist: string[];
  channels: string[];
  mode: string;            // "owner" | "public" (WhatsApp)
  knowledgeBase: string;   // inline KB text for public mode
  live?: boolean;          // came online, per the engine; absent before its first report
  liveError?: string;      // why not, beside live:false
}
export interface WhatsappQr {
  qr: string;     // raw pairing payload; empty when `code` is set
  ascii: string;  // terminal-style QR art (does not scan reliably on screen)
  svg: string | null; // the scannable picture; null from an older engine
  /** The 8-character code to type on the phone when a number to link was given (no QR then). */
  code?: string | null;
  ts: number;     // Unix ms when the sidecar wrote this code (rotates ~20s)
}

/** A WhatsApp link code the way the phone shows it: "ABCD-1234". */
export const linkCodeShown = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

// HF types — field names match Rust snake_case serialization exactly
export interface HfModelSummary {
  id: string;
  author: string;
  downloads: number;
  likes: number;
  last_modified: string;
  tags: string[];
}

export interface HfFile {
  rfilename: string;
  size: number | null;
}

export interface HfModelDetail {
  id: string;
  author: string;
  downloads: number;
  likes: number;
  last_modified: string;
  tags: string[];
  gguf_files: HfFile[];
  readme: string | null;
}

export interface HfSearchPage {
  models: HfModelSummary[];
  next_cursor: string | null;
}

export interface SkillMeta {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  license: string;
  tags: string[];
  source_provider: string;
  source_url: string | null;
  content_url: string | null;
  install_status: string; // "installed" | "not_installed"
  trust_label: string;    // "local" | "community" | "unknown" | etc.
  last_updated: string | null;
}

export interface SkillPreview {
  meta: SkillMeta;
  content: string;
}

export type PermissionMode = 'read_only' | 'workspace_write' | 'full_access';

export interface Settings {
  models_dir: string;
  default_gpu_layers: number;
  api_server_enabled: boolean;
  api_port: number;
  version: string;
  /** Opt-in for OS-level desktop control (the `control_app` tool). Off by default. */
  desktop_control_enabled: boolean;
  /** YOLO mode: skip the per-action confirmation prompt for desktop control. Off = Safe mode. */
  desktop_control_yolo: boolean;
  /** Per-conversation token budget. null = unlimited (Infinity); number = hard cap in tokens. */
  token_budget_conversation: number | null;
  /** USD spend cap for the passive RSI background engine. null / 0 = local-only (free). */
  rsi_max_cost_usd: number | null;
  /** Let the dream cycle run on a CLOUD model. Off by default — background
   *  dreaming on a paid route spends money while the user is away. Without it,
   *  a machine with no local model never dreams at all. */
  rsi_allow_cloud_dreams: boolean;
  /** MASTER opt-in for the dream cycle. Off by default: dreaming (local or
   *  cloud) never starts unless the user flipped this on. */
  dreams_enabled: boolean;
  /** Opt-in daily usage summary. null = never asked (the home card asks once),
   *  false = asked and said no. Optional: older hosts do not send it. */
  usage_sharing?: boolean | null;
  /** What the agent may do without asking (sidecar permission-mode.ts).
   *  Absent/null = `workspace_write`, the sidecar's default. */
  permission_mode?: PermissionMode | null;
  /** The chosen inference route: `"<provider>:<model>"` (cloud) or
   *  `"local:<file>"`. null = the bundled local default. */
  active_route: string | null;
  /** Allow a failed cloud turn to be retried against a DIFFERENT configured
   *  cloud provider. Off by default: it sends the conversation, and that
   *  provider's key, to a recipient the person did not choose. */
  cloud_fallback_enabled: boolean;
  /** Appearance: solid background instead of the see-through window material. */
  window_solid?: boolean;
}

export interface ByokProvider {
  id: string;
  name: string;
  provider: string;
  enabled: boolean;
  has_api_key: boolean;
  base_url?: string | null;
  default_model?: string | null;
}

// Phase 1 (2026-07-07) — canonical provider catalog row served by the
// Rust `byok::provider_catalog()` function via the
// `provider_catalog` Tauri command. Mirrors
// `crates/cinderpaw-core/src/byok.rs::ProviderCatalogEntry` 1:1.
// Optional fields come back as `null` from the Rust serde
// `skip_serializing_if = "Option::is_none"` so we type them as
// `T | null` (NOT `T | undefined`).
export interface ProviderCatalogEntry {
  id: string;
  name: string;
  provider: string;
  default_base_url: string;
  default_model: string;
  console_url?: string | null;
  key_format?: string | null;
  key_format_hint?: string | null;
  free_tier_note?: string | null;
  supports_custom_base_url: boolean;
  auth_style: 'bearer' | 'x_api_key';
}

// Guided setup (2026-07-10 OpenClaw onboarding parity). Mirrors
// `crates/cinderpaw-core/src/setup.rs::Candidate` / `VerifyOutcome` 1:1 —
// the detection ladder + real-completion verification the CLI's
// `cinderpaw setup` and the TUI consume over `/runtime/setup/*`.
export type SetupCandidateKind =
  | 'existing_config'
  | 'local_gguf'
  | 'hardware_download'
  | 'env_key'
  | 'ollama'
  | 'openclaw_import';

export interface SetupCandidate {
  kind: SetupCandidateKind;
  id: string;
  label: string;
  detail: string;
  provider_id?: string | null;
  model?: string | null;
  base_url?: string | null;
  env_var?: string | null;
  recommended: boolean;
  download?: {
    repo_id: string;
    filename: string;
    label: string;
    approx_size: string;
    /** False below 27B: it runs, but Cinderpaw's tools fumble on it. */
    enough_for_tools: boolean;
  } | null;
}

export interface SetupVerifyOutcome {
  ok: boolean;
  status: 'ok' | 'auth' | 'rate_limit' | 'billing' | 'timeout' | 'format' | 'unavailable' | 'unknown';
  message: string;
  latency_ms?: number | null;
  reply?: string | null;
  persisted: boolean;
}

// ── RSI (Fractal Memory) ────────────────────────────────────────────────────
//
// Rust types are snake_case (no `rename_all`). The `engine` field is
// `null` until the sidecar starts emitting `rsi_engine_event` lines on
// stdout; until then the UI shows "engine not wired" rather than crashing
// on `engine.something` (7c comment in commands.rs).
//
// Ack semantics (7b-part2): `rsi_start` / `rsi_stop` / `rsi_set_concurrency`
// now wait up to 500ms for the sidecar's ack on stdout before returning.
// If the sidecar doesn't ack, Tauri throws the timeout string — surface
// that to the user as "sidecar did not ack rsi_start within 500ms".

export interface RsiInitResult {
  plan_commit: string;
  main_tip: string;
  bounds_version: number;
  audit_chain_ok: boolean;
}

/** Mirror of the running RSI engine. Updated by Rust from the
 *  sidecar's `rsi_engine_event` stdout lines. */
export interface RsiEngineState {
  running: boolean;
  iteration: number;
  best_score: number | null;
  cost_so_far_usd: number;
  concurrency: number;
  /** Last `StopReason` if the engine has terminated; null while
   *  running or before the engine has ever been started. */
  stop_reason: string | null;
}

/** Display-safe snapshot of the RSI substrate + engine mirror. */
export interface RsiStatus {
  initialized: boolean;
  bounds_sha256: string | null;
  bounds_version: number | null;
  max_total_cost_usd: number | null;
  cost_warning_ratio: number | null;
  main_tip: string | null;
  main_tip_score: number | null;
  /** `null` until the sidecar starts emitting engine status events. */
  engine: RsiEngineState | null;
}

export interface RsiStartAck {
  /** True iff the sidecar's stdin send succeeded (Tauri throw → false). */
  delivered: boolean;
  /** UUID echoed back by Rust for log correlation. */
  request_id: string;
}

export interface RsiStopAck {
  delivered: boolean;
}

/** One completed Dream Cycle episode (Rust `DreamEpisode`, camelCase wire). */
export interface DreamEpisode {
  startedAt: number;
  endedAt: number;
  trigger: 'idle' | 'error';
  iterations: number;
  tokens: number;
  ratchets: number;
  stopReason: string;
}

/** Lifetime Dream Cycle totals + the most recent episodes (newest first). */
export interface DreamTelemetrySummary {
  episodes: number;
  ratchets: number;
  tokens: number;
  iterations: number;
  last: DreamEpisode[];
}

/** The terminal decision of a journal row (BRSI §2.9). */
export interface JournalDecisionRow { action: string; reason: string }

/** Per-candidate fitness receipt (Contract FSM rows). Null on episode
 *  summary rows. Only the components the receipts UI renders. */
export interface JournalResultRow {
  aggregate: number;
  tier0: string;
  fitnessVector: { accuracy: number; userSatisfaction: number };
}

/** One Evolution Journal row (BRSI §2.9), flattened for the receipts UI.
 *  `observed` lines are already human-readable receipt copy. */
export interface JournalRow {
  cycleId: string;
  timestamp: number;
  durationMin: number;
  observed: string[];
  decided: JournalDecisionRow;
  result?: JournalResultRow | null;
}

/** One niche's reigning champion from the Tree of Champions (§7.4), flattened
 *  for the receipts UI. `niche` is the escape-time behavioural region key. */
export interface ChampionTreeRow {
  niche: string;
  genomeId: string;
  score: number;
}

// ── Code-patch approval gate (Faza 2 Slice 5) ───────────────────────────────
// Frozen wire shape from CinderpawAgent/src/types.ts (OutboundEvent `code_patches`
// + `code_patch_resolved`). The Dreams panel renders this list and resolves
// patches; the trust boundary + sidecar disk live behind the Tauri command.

/** The six lifecycle states a pending code patch can be in (spec §2.5). */
export type CodePatchStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'applied'
  | 'apply_failed'
  | 'reverted';

/** One entry in the pending-patches queue, flattened for the card UI. */
export interface CodePatch {
  id: string;
  status: CodePatchStatus;
  score: number;
  rationale: string;
  affectedFiles: string[];
  /** The unified diff itself — the card renders it for review. */
  patch: string;
  commitHash: string;
  createdAt: number;
  /** Host note (e.g. "applied", "live apply unavailable: CINDERPAW_CODE_RSI_REPO not set"). */
  note?: string;
  /** Resolution-side error, when status === 'apply_failed'. */
  error?: string;
}

/** One question the improvement loop asked the user (`questions.ts`). */
export interface LoopQuestion {
  id: string;
  file: string;
  question: string;
  rationale: string;
  status: 'open' | 'answered' | 'refused' | 'dismissed';
  askedAt: number;
  resolvedAt?: number;
  answer?: string;
}

/** Payload of the `code_patches` outbound event (full queue snapshot). */
export interface CodePatchesPayload {
  patches: CodePatch[];
  /** True while the first-10 window is open (spec §2.5): every apply
   *  needs an explicit human approval. */
  manualWindowOpen: boolean;
  appliedCount: number;
  /** The most recent L3 round. Present once one has run this session. */
  lastRound?: { at: number; target: string; verdict: string; reason: string };
  /** Questions the loop asked the user; the card shows the open ones. */
  questions: LoopQuestion[];
}

/** Payload of the `code_patch_resolved` ack event. */
export interface CodePatchResolvedPayload {
  id: string;
  status: CodePatchStatus;
  error?: string;
}

/** Mirrors Rust `conversations::VoiceMeta` (snake_case, no rename_all). */
export interface VoiceMeta { audio_path: string; duration_ms: number; transcript: string; peaks: number[] }
/** Mirrors `conversations::ScratchStats` — churn in the agent's own workspace. */
export interface ScratchStats        { edits: number; added: number; removed: number }
export interface PersistedMessage    { role: string; content: string; thinking?: string; thinking_ms?: number | null; voice?: VoiceMeta | null; scratch?: ScratchStats | null; tools?: unknown; created_at?: number | null; ended?: unknown; memory_used?: unknown; context_lanes?: unknown }
export interface ConversationSummary {
  id: string; title: string; updated_at: string;
  /** Set when this conversation belongs to an agent (Agents tab); null for chat. */
  agent_id?: string | null;
}
export interface Conversation {
  id: string; title: string;
  created_at: string; updated_at: string;
  messages: PersistedMessage[];
  agent_id?: string | null;
}
/** A copy of a file kept in the project's folder (spec 9). */
export interface ProjectFile { name: string; path: string }
/** `instructions` and `files` are optional: a host from before spec 9 sends neither. */
export interface Project { id: string; name: string; conversation_ids: string[]; instructions?: string; files?: ProjectFile[] }

// ── Memory Graph ─────────────────────────────────────────────────────────────
export interface MemoryGraphNodeView {
  id: string;
  label: string;
  type: string;
  touched_at: number;
  /** Set on a fact row: the graph edge it came from, which is what Forget removes. */
  edge?: { from: string; to: string; relation: string };
}

export interface MemoryGraphEdgeView {
  from: string;
  to: string;
  relation: string;
}

export interface MemoryGraphSnapshot {
  nodes: MemoryGraphNodeView[];
  edges: MemoryGraphEdgeView[];
}

/** One extracted fact triple written to the shared knowledge graph. */
export interface MemoryFactInput {
  subject: string;
  predicate: string;
  object: string;
}

/** Sprint 1.6 — Memory Resume. Mirrors `src-tauri/src/memory_resume.rs`
 *  `LastTaskView` (snake_case wire). Every field is null on first launch. */
export interface LastTaskView {
  task: { title: string; ts: number; workspace_id?: string | null } | null;
  workspace_id: string | null;
  workspace_name: string | null;
  last_active_at: number | null;
}

// ── Agents ───────────────────────────────────────────────────────────────────
/** Mirrors Rust AgentEvent — `#[serde(tag = "kind", rename_all = "snake_case")]` */
export type AgentEvent =
  | { kind: 'token';       text: string }
  | { kind: 'tool_call';   name: string; args: unknown }
  | { kind: 'tool_result'; name: string; ok: boolean; output: string }
  | { kind: 'final';       text: string }
  | { kind: 'error';       message: string };

export interface AgentConfig {
  /** Omit when creating a new agent — the backend assigns a UUID. */
  id?: string;
  name: string;
  system_prompt: string;
  model_id: string;
  /** Serialised as Rust enum variant names: "WebSearch" | "FileRead" | "FileWrite" | "CodeExecute" | "HttpRequest" */
  tools: string[];
  params?: Record<string, unknown> | null;
}

// ── Cinderpaw Agent ─────────────────────────────────────────────────────────────

/** Parsed output event from the Cinderpaw Agent sidecar. */
/** One teammate as the Settings list shows it. */
export interface CoworkTeammate {
  id: string;
  name: string;
  role: string;
  instructions: string;
  /** null means every tool (a teammate made before tools were scoped). */
  tools: string[] | null;
  /** null means the Brain Stack routes per task. */
  model: string | null;
  createdAt: number;
  lastMessage?: { text: string; at: number };
}

export type CinderpawAgentEvent =
  | { type: 'chunk';       id: string; content: string }
  // `diagnostic` is the operator-facing reason a turn failed (token budget,
  // model, files worth checking). The sidecar keeps it OUT of `content` so
  // connectors and benchmarks — where the reader is not the person who owns
  // the machine — deliver a clean answer. The desktop is the surface whose
  // reader IS that person, so it is the one place that shows it.
  | { type: 'done';        id: string; content: string; stopped: boolean; diagnostic?: string }
  // `sessionId` is optional and only present on newer sidecars. It is what
  // lets a surface attribute a call to WHO ran it — the cowork panel uses it
  // to show which tools a teammate is using, which the events could not say
  // before because they carried no owner.
  | { type: 'tool_start';  id: string; callId: string; tool: string; args: Record<string, unknown>; sessionId?: string }
  | { type: 'tool_done';   id: string; callId: string; tool: string; result: unknown; sessionId?: string }
  // #18: live progress/retry notes from long-running tools (sidecar emits
  // these with a sessionId, not a message id).
  | { type: 'tool_progress'; sessionId: string; tool: string; stage: string; progress: number | null; message: string }
  // Agent Cowork S6 — one thread replayed from the mailbox. An empty list
  // is a real answer ("no teammate traffic in this chat"), not a failure.
  | {
      type: 'cowork_history_result';
      threadId: string;
      messages: {
        id: string;
        fromAgentId: string;
        toAgentId: string;
        fromAgentName?: string;
        toAgentName?: string;
        body: string;
        status: string;
        createdAt: number;
        /** The teammate's stored answer to this message, when the person sent it. */
        reply?: string;
        /** True when `reply` is the reason the teammate could not answer. */
        replyFailed?: boolean;
        replyAt?: number;
      }[];
    }
  // The teammate roster, answering `cinderpawCoworkTeam` ('list' or 'remove').
  | {
      type: 'cowork_team_result';
      roster: CoworkTeammate[];
      /** The teammate a 'remove' deleted. */
      removed?: string;
      /** Why the action could not be done, in words for the person. */
      error?: string;
    }
  // A background worker spawned by the notebook's `rlm()`. Carries a
  // sessionId and no message id, and unlike every other event here it usually
  // arrives AFTER the turn that caused it has finished — `rlm()` returns the
  // instant a child is admitted, so all the child's work happens later.
  | {
      type: 'rlm_child';
      sessionId: string;
      childId: string;
      name: string;
      status: 'running' | 'completed' | 'error' | 'cancelled';
      detail?: string;
      durationMs?: number;
      /** The worker's final answer (bounded), on the settling event only. */
      answer?: string;
    }
  | { type: 'proactive';   content: string; ownerAgentId?: string; followUp?: { id: string; sessionId: string; mission: string } }
  | { type: 'model_set';   provider: string; model: string }
  // Which model answered this turn, and why that one. Emitted on the
  // success AND the failure path: automatic model selection used to fail
  // into a console warning and a silent switch to the default target, so a
  // user whose routing broke got a different model with no explanation
  // anywhere on their screen.
  | {
      type: 'model_routed';
      sessionId: string;
      provider: string;
      model: string;
      reason: 'brain' | 'only_candidate' | 'fallback';
      category?: string;
      detail?: string;
    }
  | { type: 'model_error'; message: string }
  // Steering: what the person typed mid-turn reached the model (`id` = the reply).
  | { type: 'steer_applied'; sessionId: string; id: string; texts: string[] }
  // false = nothing was running any more: send `text` as an ordinary message.
  | { type: 'steer_ack'; sessionId: string; accepted: boolean; text: string }
  | { type: 'pong' }
  | { type: 'error';       id?: string; message: string }
  | { type: 'ask_user';    id: string; sessionId: string; questions: import('@/stores/askUser').AskUserQuestion[] }
  | { type: 'ask_user_cancelled'; id: string; sessionId: string; reason: string }
  | { type: 'spawning'; id: string; count: number }
  // Real token usage per completion — drives the live context ring in agent mode.
  | { type: 'usage'; id: string; sessionId: string; promptTokens: number; completionTokens: number; lanes?: { label: string; tokens: number }[] }
  // The memories the agent was given for this turn (Memory Peek).
  | { type: 'memory_used'; id: string; sessionId: string; items: import('@/stores/chat').MemoryUsedItem[] }
  // The artifact store. `artifact` is unprompted — it fires whenever anything
  // creates, changes or removes one, from ANY surface, so a report written from
  // a voice call or from Telegram appears in the panel without it asking.
  // `artifact_result` is the answer to one `cinderpawArtifactOp`, paired by id.
  | {
      type: 'artifact';
      id: string;
      kind: string;
      title: string;
      version: number;
      sessionId: string;
      action: 'created' | 'updated' | 'deleted';
    }
  // A document Cinderpaw is writing, piece by piece, while it writes it.
  // `id` is the turn; its tool_done / done / error close the draft.
  | { type: 'artifact_draft'; id: string; sessionId: string; draft: string; kind?: string; title?: string; append: string; editOf?: string; find?: string }
  | {
      type: 'artifact_result';
      id: string;
      ok: boolean;
      items?: import('@/stores/artifacts').ArtifactRow[];
      content?: string;
      versions?: import('@/stores/artifacts').ArtifactVersionRow[];
      path?: string;
      note?: string;
      error?: string;
    }
  // X3: scheduled-job results and failures, surfaced as toasts.
  // `silent`: the phone already rang for it; the app shows it without ringing.
  | { type: 'cron_fired'; jobId: string; jobName: string; sessionId: string; content: string; silent?: boolean }
  /** The first message after a model is connected, written by the model (lib/welcome.ts). */
  | { type: 'welcome_ready'; id: string; sessionId: string; content: string }
  // Every scheduled task, answering `cinderpawCronOp`, after the change it made.
  | { type: 'cron_list_result'; id: string; ok: boolean; error?: string; note?: string; learned?: { bucket: string; line: string }[]; jobs: ScheduledTask[]; taskLimit?: { weeklyUsd: number | null; asked: boolean; spentUsd: number }; phone?: { via: string | null; tested: boolean }; week?: { wroteFirst: number; answered: number; days: number[] }; pages?: PageView[] }
  | { type: 'cron_error'; jobId: string; jobName: string; message: string }
  // Agent Cowork (S3.5): one agent-to-agent occurrence, rendered as an
  // activity bubble on the mascot strip. `title` is the human-readable
  // line; `data` carries ids/detail for the expandable preview. S4 adds
  // the approval kinds: `approval_requested` asks the human to decide in
  // chat; the three terminal kinds close the same bubble.
  | {
      type: 'cowork_event';
      eventType:
        | 'message_queued'
        | 'message_received'
        | 'message_processed'
        | 'message_rejected'
        | 'handoff_received'
        | 'handoff_completed'
        | 'handoff_failed'
        | 'approval_requested'
        | 'approval_approved'
        | 'approval_denied'
        | 'approval_expired';
      agentId: string;
      threadId?: string;
      title: string;
      data: Record<string, unknown>;
    };

/** Display-safe snapshot of the Cinderpaw Agent's active LLM — no API keys. */
/** When a scheduled task runs (the sidecar's `Schedule`). */
export type TaskSchedule =
  | { kind: 'cron'; expression: string }
  | { kind: 'every'; intervalMs: number }
  | { kind: 'at'; isoTimestamp: string };

/** A page of cards the agent composed (spec 4.14); each card is ready to draw. */
export type CardView =
  | { piece: 'number_over_time'; label: string; prices: { at: number; amount: number }[]; limit: number; unit?: string }
  | { piece: 'before_after'; label: string; before?: number; after?: number; unit?: string }
  | { piece: 'countdown'; label: string; at?: number }
  | { piece: 'done_with_proof'; label: string; runs: { at: number; ok: boolean; text: string; link?: string }[] }
  | { piece: 'your_numbers'; label: string; wroteFirst: number; answered: number; days: number[] }
  | { piece: 'plain_list'; label: string; items: string[] }
  | { piece: 'question'; label: string; ask: string; answer?: 'yes' | 'not_now' }
  | { piece: 'gone'; label: string };
/** `recipe`: the page with its sources blanked, ready to copy and share. */
export interface PageView { id: string; title: string; cards: CardView[]; recipe: string }

/** A watch's condition: exact text (`contains`) or a price under a limit (`priceBelow`, spec 4.10). */
export interface TaskWatch { sourceUrl: string; contains?: string; priceBelow?: number; currency?: string; official?: boolean }

/** One scheduled task as the Tasks page shows it. */
export interface ScheduledTask {
  id: string;
  name: string;
  task: string;
  schedule: TaskSchedule;
  enabled: boolean;
  kind: 'agent' | 'reminder' | 'watch';
  ownerAgentId?: string | null;
  watch?: TaskWatch;
  expiresAt?: number;
  budgetUsd?: number;
  spentUsd?: number;
  /** A price watch's reads, last 31 days, oldest first (spec 4.13). */
  prices?: { at: number; amount: number }[];
  nextRunMs?: number;
  lastRunMs?: number;
  /** The last few runs, oldest first. */
  history: { runAt: number; status: string; durationMs: number; result?: string; error?: string; costUsd?: number; proof?: {sourceUrl:string; checkedAt:number; excerpt:string; contentHash:string} }[];
}

export interface CinderpawModelConfigView {
  provider: string;
  model: string;
  base_url: string;
  display_name: string;
}

/** What React sends to Rust when changing the Cinderpaw model. */
export type CinderpawModelSelection =
  | { source: 'ollama';            model: string; baseUrl: string }
  | { source: 'byok';              providerId: string; model: string }
  | { source: 'openai_compatible'; baseUrl: string; model: string; providerId: string };

// ── Raw invoke helpers ────────────────────────────────────────────────────────
// Tauri returns T directly on Ok; throws a string on Err.
// No Result wrapper needed — errors propagate as thrown exceptions.
/** Another agent's setup found on this machine (`migrate::preview`). */
export interface MigrateFound {
  source: string;
  root: string;
  version: string | null;
  /** "its personality, its memory and 12 skills" (cinderpaw-core `migrate::summary`). */
  summary: string;
  plan: {
    willImport: { what: string; target: string; note: string | null }[];
    notImported: string[];
    conflicts: string[];
    backupDir: string;
  };
}

const raw = {
  getModels:             ()    => invoke<ModelInfo[]>('get_models'),
  getLoadedModel:        ()    => invoke<LoadedModel | null>('get_loaded_model'),
  loadModel:             (path: string, maxContext?: number) => invoke<LoadedModel>('load_model', { path, maxContext }),
  startModelLoad:        (path: string, maxContext?: number) => invoke<LoadedModel>('start_model_load', { path, maxContext }),
  unloadModel:           ()    => invoke<void>('unload_model'),
  deleteModel:           (path: string) => invoke<void>('delete_model', { path }),
  downloadModel:         (repoId: string, filename: string) =>
    invoke<string>('download_model', { repoId, filename }),
  cancelDownload:        (modelId: string) =>
    invoke<void>('cancel_download', { modelId }),
  getModelSizeInfo:      (repoId: string, filename: string) =>
    invoke<number>('get_model_size_info', { repoId, filename }),
  getSystemInfo:         ()    => invoke<SystemInfo>('get_system_info'),
  diskEncryptionStatus:  ()    => invoke<DiskEncryptionStatus>('disk_encryption_status'),
  artifactFramePut:      (html: string) => invoke<string>('artifact_frame_put', { html }),
  bugReportLogPreview:   ()    => invoke<string>('bug_report_log_preview'),
  submitBugReport:       (description: string, includeLog: boolean) =>
    invoke<void>('submit_bug_report', { description, includeLog }),
  countInstall:          (send: boolean, heard: string | null) => invoke<void>('count_install', { send, heard }),
  setUsageSharing:       (on: boolean) => invoke<void>('set_usage_sharing', { on }),
  setPermissionMode:     (mode: PermissionMode) => invoke<void>('set_permission_mode', { mode }),
  saveAgent:             (cfg: AgentConfig) => invoke<AgentConfig>('save_agent', { cfg }),
  getAgents:             ()    => invoke<AgentConfig[]>('get_agents'),
  deleteAgent:           (id: string) => invoke<void>('delete_agent', { id }),
  getAgentPresets:       ()    => invoke<AgentConfig[]>('get_agent_presets'),
  runAgent:              (agentId: string, prompt: string, sessionId: string) =>
    invoke<void>('run_agent', { agentId, prompt, sessionId }),
  saveConversation:      (id: string, title: string, messages: PersistedMessage[], agentId?: string | null) =>
    invoke<void>('save_conversation', { id, title, messages, agentId: agentId ?? null }),
  loadConversations:     ()    => invoke<ConversationSummary[]>('load_conversations'),
  loadConversation:      (id: string) => invoke<Conversation>('load_conversation', { id }),
  agentIsReady:          ()    => invoke<boolean>('agent_is_ready'),
  renameConversation:    (id: string, title: string) =>
    invoke<void>('rename_conversation', { id, title }),
  deleteConversation:    (id: string) => invoke<void>('delete_conversation', { id }),
  clearAllConversations: ()    => invoke<void>('clear_all_conversations'),
  loadProjects:          ()    => invoke<Project[]>('load_projects'),
  // Left out, instructions and files keep their stored values (commands/projects.rs).
  saveProject:           (id: string, name: string, conversationIds: string[], extra?: { instructions?: string; files?: ProjectFile[] }) =>
    invoke<void>('save_project', { id, name, conversationIds, instructions: extra?.instructions ?? null, files: extra?.files ?? null }),
  projectAddFile:        (projectId: string, srcPath: string) => invoke<ProjectFile>('project_add_file', { projectId, srcPath }),
  projectRemoveFile:     (projectId: string, name: string) => invoke<void>('project_remove_file', { projectId, name }),
  deleteProject:         (id: string) => invoke<void>('delete_project', { id }),
  getSettings:           ()    => invoke<Settings>('get_settings'),
  saveSettings:          (settings: Settings) => invoke<void>('save_settings', { settings }),
  setDesktopControlEnabled: (enabled: boolean) =>
    invoke<void>('set_desktop_control_enabled', { enabled }),
  setDesktopControlYolo: (enabled: boolean) =>
    invoke<void>('set_desktop_control_yolo', { enabled }),
  setTokenBudgetConversation: (budget: number | null) =>
    invoke<void>('set_token_budget_conversation', { budget }),
  setRsiBudget: (budget: number | null) =>
    invoke<void>('set_rsi_budget', { budget }),
  setRsiAllowCloudDreams: (enabled: boolean) =>
    invoke<void>('set_rsi_allow_cloud_dreams', { enabled }),
  setDreamsEnabled: (enabled: boolean) =>
    invoke<void>('set_dreams_enabled', { enabled }),
  searchHfModels:        (query: string, cursor?: string | null) =>
    invoke<HfSearchPage>('search_hf_models', { query, cursor }),
  getHfModelDetail:      (repoId: string) =>
    invoke<HfModelDetail>('get_hf_model_detail', { repoId }),
  getByokSettings:       ()    => invoke<ByokProvider[]>('get_byok_settings'),
  saveByokProvider:      (providerId: string, enabled: boolean, apiKey: string, baseUrl?: string | null, defaultModel?: string | null) =>
    invoke<void>('save_byok_provider', { providerId, enabled, apiKey, baseUrl, defaultModel }),
  removeByokProvider:    (providerId: string) =>
    invoke<void>('remove_byok_provider', { providerId }),
  byokHasKey:            (providerId: string) => invoke<boolean>('byok_has_key', { providerId }),
  /** One-button OpenRouter sign-in (OAuth in the system browser). Resolves with the model it set. */
  openrouterSignIn:      () => invoke<string>('openrouter_sign_in'),
  /** OpenAI Subscription: who is signed in with ChatGPT, or null. */
  chatgptAccount:        () => invoke<{ email: string | null; name: string | null } | null>('chatgpt_account'),
  /** Sign in with ChatGPT in the browser; resolves with the model it picked. */
  chatgptSignIn:         () => invoke<string>('chatgpt_sign_in'),
  /** The models the signed-in ChatGPT account may use. */
  chatgptModels:         () => invoke<{ id: string; name: string | null }[]>('chatgpt_models'),
  /** Every chat model a connected provider offers (ChatGPT plan included), for the model picker. */
  providerModels:        (providerId: string) => invoke<{ id: string; name: string | null }[]>('provider_models', { providerId }),
  /** Sign out of ChatGPT here and at OpenAI; rejects when OpenAI could not confirm. */
  chatgptSignOut:        () => invoke<void>('chatgpt_sign_out'),
  /** Appearance -> Background: solid (true) or glass (false). Applied to the open window at once. */
  setWindowSolid:        (solid: boolean) => invoke<void>('set_window_solid', { solid }),
  /** Files the app was launched with (Send to > Cinderpaw), handed over once. */
  takeLaunchFiles:       () => invoke<string[]>('take_launch_files'),
  /** Memory page Forget: drop one fact (graph edge) from what the agent knows. */
  memoryForget:          (from: string, to: string, relation: string) =>
    invoke<void>('cinderpaw_memory_forget', { from, to, relation }),
  /** Memory page notes: list, or delete one. The reply is a `memory_notes_result` event. */
  memoryNotes:           (requestId: string, op: 'list' | 'delete', noteId?: number) =>
    invoke<void>('cinderpaw_memory_notes', { requestId, op, noteId: noteId ?? null }),
  /** Usage stats; the reply is a `usage_summary_result` event. */
  usageSummary:          (requestId: string) => invoke<void>('cinderpaw_usage_summary', { requestId }),
  jevDecide:             (state: Record<string, unknown>, questions: Record<string, unknown>) =>
    invoke<{ answers: Record<string, { type: string; choice?: string; confidence?: number; noul?: number }>; usage: unknown; ms: number }>('jev_decide', { state, questions }),
  testByokProvider:      (providerId: string, apiKey: string, baseUrl?: string | null) =>
    invoke<object>('test_byok_provider', { providerId, apiKey, baseUrl }),
  readFileAsText:        (path: string) => invoke<string>('read_file_as_text', { path }),
  /** Open a file on disk, or show it in its folder (`reveal`). Programs are only ever shown. */
  openLocalFile:         (path: string, reveal: boolean) => invoke<void>('open_local_file', { path, reveal }),
  listInstalledSkills:      () => invoke<SkillMeta[]>('list_installed_skills'),
  getInstalledSkillContent: (id: string) => invoke<string>('get_installed_skill_content', { id }),
  fetchRemoteSkills:        () => invoke<SkillMeta[]>('fetch_remote_skills'),
  fetchCommunitySkills:     () => invoke<SkillMeta[]>('fetch_community_skills'),
  previewRemoteSkill:       (url: string) => invoke<SkillPreview>('preview_remote_skill', { url }),
  previewLocalSkill:        (path: string) => invoke<SkillPreview>('preview_local_skill', { path }),
  skillExistsCmd:           (id: string) => invoke<boolean>('skill_exists_cmd', { id }),
  // The old `install_skill(meta, content, overwrite)` is gone. It let the
  // CALLER supply the file body, the metadata and the trust label, and the
  // host checked only that the id was a safe slug. Each of these instead
  // names a source and lets the host fetch it.
  installCapability:        (id: string) => invoke<SkillMeta>('install_capability', { id }),
  inspectCapability:        (id: string) => invoke<SkillPreview>('inspect_capability', { id }),
  installSkillFromUrl:      (url: string, overwrite: boolean) =>
    invoke<SkillMeta>('install_skill_from_url', { url, overwrite }),
  installSkillFromFile:     (path: string, overwrite: boolean) =>
    invoke<SkillMeta>('install_skill_from_file', { path, overwrite }),
  removeSkill:              (id: string) => invoke<void>('remove_skill', { id }),
  cinderpawSendMessage:         (content: string, sessionId: string, images?: string[], inferParams?: { temperature?: number; max_tokens?: number }) =>
    invoke<string>('cinderpaw_send_message', { content, sessionId, images: images ?? null, inferParams: inferParams ?? null }),
  cinderpawAgentStatus:         () => invoke<boolean>('cinderpaw_agent_status'),
  chatSpend: (sessionId: string, limitUsd?: number | null) =>
    invoke<{ limitUsd: number | null; usedUsd: number }>('cinderpaw_chat_spend', {
      sessionId, setLimit: limitUsd !== undefined, limitUsd: limitUsd ?? null,
    }),
  cinderpawStopGeneration:      (sessionId?: string | null) =>
    invoke<void>('cinderpaw_stop_generation', { sessionId: sessionId ?? null }),
  cinderpawSubmitFeedback:      (sessionId: string, messageId: string, value: 'up' | 'down') =>
    invoke<void>('cinderpaw_submit_feedback', { sessionId, messageId, value }),
  cinderpawSetModel: (
    source: string,
    model: string,
    providerId?: string | null,
    baseUrl?: string | null,
    // Automatic: the brain may answer from any of the person's models.
    automatic?: boolean,
  ) => invoke<void>('cinderpaw_set_model', { source, model, providerId, baseUrl, automatic: automatic ?? null }),
  cinderpawGetModelConfig:      () => invoke<CinderpawModelConfigView | null>('cinderpaw_get_model_config'),
  // A message typed while the turn runs: it joins that turn at its next step.
  cinderpawSteer:               (sessionId: string, content: string) => invoke<void>('cinderpaw_steer', { sessionId, content }),
  mcpCatalog:               () => invoke<McpCatalogEntry[]>('mcp_catalog'),
  mcpList:                  () => invoke<McpServerView[]>('mcp_list'),
  mcpInstall:               (id: string, values: Record<string, string>) =>
    invoke<McpServerView>('mcp_install', { id, values }),
  mcpInstallCustom:         (name: string, url: string, key: string) =>
    invoke<McpServerView>('mcp_install_custom', { name, url, key }),
  mcpSetEnabled:            (id: string, enabled: boolean) =>
    invoke<McpServerView>('mcp_set_enabled', { id, enabled }),
  mcpRemove:                (id: string) => invoke<void>('mcp_remove', { id }),
  mcpListTools:             (id: string) => invoke<McpToolView[]>('mcp_list_tools', { id }),
  mcpCallTool:              (id: string, tool: string, argsJson: string) =>
    invoke<string>('mcp_call_tool', { id, tool, argsJson }),
  connectorsCatalog:        () => invoke<ConnectorCatalogEntry[]>('connectors_catalog'),
  // Phase 1 (2026-07-07) — canonical provider catalog (decision locked:
  // one source of truth in Rust). Replaces the desktop's hard-coded
  // provider list at the wizard level; see OnboardingWizard.tsx.
  providerCatalog:          () => invoke<ProviderCatalogEntry[]>('provider_catalog'),
  // Guided setup — detection ladder + real-completion verify (persist only
  // on success; the invariant lives in cinderpaw-core, not here).
  setupDetect:              () => invoke<SetupCandidate[]>('setup_detect'),
  setupVerify:              (candidate: SetupCandidate, apiKey: string | undefined, persist: boolean) =>
    invoke<SetupVerifyOutcome>('setup_verify', { candidate, apiKey: apiKey ?? null, persist }),
  // Import from OpenClaw / Hermes Agent (cinderpaw-core `migrate`): what is on
  // this machine and what an import would bring, then the import itself.
  migratePreview:           () => invoke<MigrateFound[]>('migrate_preview'),
  migrateApply:             (root: string) => invoke<string[]>('migrate_apply', { root }),
  connectorsList:           () => invoke<ConnectorView[]>('connectors_list'),
  connectorsSave:           (id: string, secrets: Record<string, string>, allowlist: string[], channels: string[], mode?: string, knowledgeBase?: string) =>
    invoke<ConnectorView>('connectors_save', { id, secrets, allowlist, channels, mode, knowledgeBase }),
  connectorsSaveSecret:     (id: string, field: string, value: string) =>
    invoke<void>('connectors_save_secret', { id, field, value }),
  connectorsSetEnabled:     (id: string, enabled: boolean) =>
    invoke<ConnectorView>('connectors_set_enabled', { id, enabled }),
  connectorsRemove:         (id: string) => invoke<void>('connectors_remove', { id }),
  connectorsWhatsappQr:     () => invoke<WhatsappQr | null>('connectors_whatsapp_qr'),
  connectorAccounts:        () => invoke<ConnectorAccount[]>('connector_accounts_list'),
  connectorPairStart:       (id: string) => invoke<ConnectorAccount>('connector_pair_start', { id }),
  connectorPairPoll:        (id: string) => invoke<ConnectorAccount>('connector_pair_poll', { id }),
  getLocalApiToken:         () => invoke<string>('get_local_api_token'),
  getLocalApiPort:          () => invoke<number>('get_local_api_port'),
  listOllamaModels:         (baseUrl: string) => invoke<string[]>('list_ollama_models', { baseUrl }),
  getMemoryGraph:           () => invoke<MemoryGraphSnapshot>('get_memory_graph'),
  addMemoryFacts:           (facts: MemoryFactInput[]) =>
    invoke<number>('add_memory_facts', { facts }),
  // Sprint 1.6 — Memory Resume. Powers the React WelcomeBack banner and the
  // TUI last-task row. Reads `meta` + `workspaces` via the sidecar (single-
  // writer discipline: Tauri is a reader, never opens SQLite for writes).
  // Returns `{ task, workspace_id, workspace_name, last_active_at }`; every
  // field is null on first launch.
  getLastTask:              () => invoke<LastTaskView>('get_last_task'),
  chatCloudComplete:        (providerId: string, model: string, messages: Message[], params: InferParams) =>
    invoke<string>('chat_cloud_complete', { providerId, model, messages, params }),
  // ── RSI (Fractal Memory) commands. Field names match Rust snake_case
  // exactly (the Tauri command extractor doesn't auto-rename). The engine-
  // driver trio (start/stop/set_concurrency) embed a request_id and wait
  // up to 500ms for the sidecar's ack; a timeout surfaces as a thrown
  // string from Tauri.
  rsiInit:            () => invoke<RsiInitResult>('rsi_init'),
  rsiStatus:          () => invoke<RsiStatus>('rsi_status'),
  rsiStart:           (goal: string, budgetUsd: number, maxIterations: number, concurrency: number) =>
    invoke<RsiStartAck>('rsi_start', { goal, budgetUsd, maxIterations, concurrency }),
  rsiStop:            () => invoke<RsiStopAck>('rsi_stop'),
  rsiSetConcurrency:  (concurrency: number) =>
    invoke<void>('rsi_set_concurrency', { concurrency }),
  rsiDreamTelemetry:  (limit: number) =>
    invoke<DreamTelemetrySummary>('rsi_dream_telemetry', { limit }),
  rsiJournalRecent:   (limit: number) =>
    invoke<JournalRow[]>('rsi_journal_recent', { limit }),
  rsiChampionTree:    () => invoke<ChampionTreeRow[]>('rsi_champion_tree'),
  rsiDreamNow:        () => invoke<void>('cinderpaw_dream_now'),
  // Faza 6 (L6) Meta Evolution — fire-and-forget; the sidecar replies async
  // via a `meta_result` event (handled by `events.onMetaResult`).
  // `proposal` / `approve` / `deny` are the L6 chat card; approve and deny
  // name the card they answer, so an out-of-date card changes nothing.
  cinderpawMeta:          (op: MetaOp, proposalId?: string) =>
    invoke<void>('cinderpaw_meta', { op, proposalId: proposalId ?? null }),
  // Slice A6 (L5 Governance) — fire-and-forget; the sidecar replies async
  // via a `governance_result` event (handled by `events.onGovernanceResult`).
  cinderpawGovernance:    (op: 'status' | 'verify' | 'approve' | 'reject', policyId?: string, reason?: string) =>
    invoke<void>('cinderpaw_governance', { op, policyId: policyId ?? null, reason: reason ?? null }),
  // Phase B (L4 Architecture Evolution) — fire-and-forget; the sidecar
  // replies async via a `modules_result` event (events.onModulesResult).
  cinderpawModules:       (op: 'list' | 'approve' | 'reject' | 'demote', moduleId?: string, seam?: string, note?: string) =>
    invoke<void>('cinderpaw_modules', { op, moduleId: moduleId ?? null, seam: seam ?? null, note: note ?? null }),
  // Faza 2 Slice 5 — code-patch approval gate. `cinderpaw_code_patches_list` is
  // fire-and-forget; the sidecar replies async via a `code_patches` event
  // (handled by `events.onCodePatches`). `cinderpaw_code_patch_resolve` is also
  // fire-and-forget; the ack + refreshed queue arrives as `code_patch_resolved`
  // + `code_patches`. The Rust handler validates `action ∈ {approve,reject}`
  // and rejects anything else.
  cinderpawCodePatchesList:   () => invoke<void>('cinderpaw_code_patches_list'),
  cinderpawCodePatchResolve:  (patchId: string, action: 'approve' | 'reject') =>
    invoke<void>('cinderpaw_code_patch_resolve', { patchId, action }),
  // Metacognition — reply to a question the loop asked. Fire-and-forget; the
  // sidecar re-emits `code_patches` with the question resolved.
  cinderpawQuestionResolve:   (questionId: string, action: 'answer' | 'refuse' | 'dismiss', answer?: string) =>
    invoke<void>('cinderpaw_question_resolve', { questionId, action, answer: answer ?? null }),
  // Faza 4 (L2 LoRA) — personal-adaptation gate. All fire-and-forget; the
  // sidecar replies via `lora_reviews` / `lora_review_resolved` /
  // `lora_train_result` events (see events.ts).
  cinderpawLoraReviewsList:   () => invoke<void>('cinderpaw_lora_reviews_list'),
  cinderpawLoraReviewResolve: (cardId: string, action: 'approve' | 'reject') =>
    invoke<void>('cinderpaw_lora_review_resolve', { cardId, action }),
  // Agent Cowork S4 — approval gate. Fire-and-forget; the sidecar acks by
  // emitting the terminal cowork_event (approval_approved / approval_denied),
  // which is also what closes the chat bubble.
  cinderpawCoworkApprovalResolve: (requestId: string, action: 'approve' | 'reject') =>
    invoke<void>('cinderpaw_cowork_approval_resolve', { requestId, action }),
  /** Agent Cowork S6 — write straight to a teammate's inbox from the panel,
   *  without asking the main agent to retype what the person already wrote. */
  /** Agent Cowork S6 — replay one chat's teammate traffic. The answer
   *  arrives as a `cowork_history_result` event, paired by thread id. */
  /** The built-in browser: `open`, `back`, `forward`, `reload`, `state`, and
   *  `set_bounds` (where the page sits over the panel). See src-tauri/src/browser.rs. */
  /** Send to Google Docs. See src-tauri/src/google.rs. */
  /** `null`: this build is not registered with Google, so there is no button. */
  googleStatus: () => invoke<boolean | null>('google_status'),
  googleConnect: () => invoke<void>('google_connect'),
  googleDisconnect: () => invoke<void>('google_disconnect'),
  googleUpload: (name: string, mime: string, data: string, encoding: 'base64' | null, convert: boolean, anyoneWithLink = false) =>
    invoke<string>('google_upload', { name, mime, data, encoding, convert, anyoneWithLink }),
  browserUi: (op: string, params: Record<string, unknown> = {}) =>
    invoke<Record<string, unknown>>('browser_ui', { op, params }),
  /** The workspace panel's one door to the artifact store. The answer arrives
   *  as an `artifact_result` event, paired by the `id` passed in. One command
   *  for five actions: see the Rust side for why. */
  cinderpawArtifactOp: (
    id: string,
    action: 'list' | 'get' | 'versions' | 'export' | 'delete' | 'write' | 'restore' | 'import' | 'rename' | 'archive' | 'unarchive',
    opts: { artifactId?: string; version?: number; dest?: string; content?: string } = {},
  ) =>
    invoke<void>('cinderpaw_artifact_op', {
      id,
      action,
      artifactId: opts.artifactId ?? null,
      version: opts.version ?? null,
      dest: opts.dest ?? null,
      content: opts.content ?? null,
    }),
  cinderpawCoworkHistory: (threadId?: string | null) =>
    invoke<void>('cinderpaw_cowork_history', { threadId: threadId ?? null }),
  /** Scheduled tasks: list, add, remove, toggle. Answered by a `cron_list_result` event. */
  cinderpawCronOp: (requestId: string, action: 'list' | 'followups' | 'add' | 'edit' | 'remove' | 'toggle' | 'limit' | 'test_notify' | 'nudge_opened' | 'nudge_dismissed' | 'learned_undo' | 'numbers_send' | 'page_remove' | 'page_answer' | 'presence' | 'followups_setting' | 'welcome', opts: {
    jobId?: string; name?: string; task?: string; schedule?: TaskSchedule; kind?: 'agent' | 'reminder' | 'watch'; sessionId?: string; enabled?: boolean; watch?: ScheduledTask['watch']; expiryDays?: number;
    ownerAgentId?: string | null;
    /** 'add' only: the person asked for it on their phone. */
    toPhone?: boolean;
    /** 'limit' only: the weekly limit for all scheduled tasks, or null for none. */
    weeklyLimitUsd?: number | null;
  } = {}) =>
    invoke<void>('cinderpaw_cron_op', {
      requestId,
      action,
      jobId: opts.jobId ?? null,
      name: opts.name ?? null,
      task: opts.task ?? null,
      // The weekly limit rides in taskOptions too: the command is at Specta's argument limit.
      schedule: action === 'limit' ? { taskOptions: { weeklyLimitUsd: opts.weeklyLimitUsd ?? null } }
        : opts.schedule ? { ...opts.schedule, taskOptions: { ...(opts.watch ? {watch:opts.watch} : {}), ...(opts.expiryDays !== undefined ? {expiryDays:opts.expiryDays} : {}), ...(opts.toPhone ? {toPhone:true} : {}), ownerAgentId: opts.ownerAgentId } } : null,
      kind: opts.kind ?? null,
      sessionId: opts.sessionId ?? null,
      enabled: opts.enabled ?? null,
    }),
  /** The roster: 'list', or 'remove' one. Answered by a `cowork_team_result` event. */
  cinderpawCoworkTeam: (action: 'list' | 'remove' | 'hire', agentId?: string) =>
    invoke<void>('cinderpaw_cowork_team', { action, agentId: agentId ?? null }),
  cinderpawCoworkSendMessage: (toAgentId: string, body: string, threadId?: string) =>
    invoke<void>('cinderpaw_cowork_send_message', {
      toAgentId,
      body,
      threadId: threadId ?? null,
    }),
  cinderpawLoraTrain:         (domain?: string) =>
    invoke<void>('cinderpaw_lora_train', { domain: domain ?? null }),
  saveVoiceBlob:            (bytes: number[], ext: string) =>
    invoke<string>('save_voice_blob', { bytes, ext }),
  // The models THIS build can load, with their sizes and whether they are on
  // disk. The frontend is one bundle for every build, so it cannot know which
  // engine is underneath it — asking is the only way not to offer a row that
  // can only fail.
  sttModels:                () => invoke<SttModel[]>('stt_models'),
  sttModelPresent:          (id: string) =>
    invoke<boolean>('stt_model_present', { id }),
  transcribeAudio:          (pcm: number[], modelId: string) =>
    invoke<string>('transcribe_audio', { pcm, modelId }),
  transcribeAudioCloud:     (audioPath: string, provider: string, language?: string, context?: string) =>
    invoke<string>('transcribe_audio_cloud', { audioPath, provider, language: language ?? null, context: context ?? null }),
  // Idempotent — returns immediately if the model is already complete.
  // Progress streams over `cinderpaw://stt-download-*`.
  downloadSttModel:         (id: string) =>
    invoke<string>('download_stt_model', { id }),
  // Diagnostics bridge: prints into the terminal running the app, because the
  // webview console is invisible there and the voice loop lives in the webview.
  uiLog:                    (scope: string, message: string) =>
    invoke<void>('ui_log', { scope, message }),
  ttsProviders:             () =>
    invoke<TtsProviderInfo[]>('tts_providers'),
  // `getByokSettings` is derived from the LLM provider catalog and so can never
  // report a voice engine's key. This asks the keychain directly.
  ttsHasKey:                (providerId: string) =>
    invoke<boolean>('tts_has_key', { providerId }),
  // "Can this engine speak right now" — a key for hosted engines, a downloaded
  // voice for Piper. Ask this before opening the microphone; `ttsHasKey` only
  // answers half the question and answers `true` for a voiceless Piper.
  ttsReady:                 (providerId: string) =>
    invoke<boolean>('tts_ready', { providerId }),
  ttsVoices:                (providerId: string) =>
    invoke<TtsVoice[]>('tts_voices', { providerId }),
  ttsVoicePresent:          (engine: string, voice: string) =>
    invoke<boolean>('tts_voice_present', { engine, voice }),
  // Idempotent — returns immediately if everything the engine needs is already
  // on disk. Progress streams over `cinderpaw://tts-download-*`.
  downloadTtsVoice:         (engine: string, voice: string) =>
    invoke<string>('download_tts_voice', { engine, voice }),
  // Resolves when SYNTHESIS ends (with the PCM byte count), not when playback
  // does — audio arrives on `cinderpaw://tts-chunk` and the webview owns the clock.
  speakText:                (sessionId: string, text: string, provider?: string, voice?: string) =>
    invoke<number>('speak_text', { sessionId, text, provider: provider ?? null, voice: voice ?? null }),
  stopSpeaking:             (sessionId: string) =>
    invoke<void>('stop_speaking', { sessionId }),
  // Speech to speech. One session replaces STT + the model + TTS, so these three
  // are a whole call: start it, feed it, hang up.
  //
  // Resolves once the model has ACCEPTED the session, so the microphone can open
  // the moment this returns. Rejects with `live-no-key` when no Google key is
  // stored — the same AI Studio key the chat side already uses.
  //
  // Audio comes back on `cinderpaw://tts-chunk` like every other engine's, at the
  // rate carried in the event; everything else arrives on `cinderpaw://live-status`.
  startLiveCall:            (sessionId: string, brief?: { model?: string; voice?: string; currentTask?: string; workspace?: string; context?: string }) =>
    invoke<void>('start_live_call', {
      sessionId,
      model: brief?.model ?? null,
      // The voice is pinned for the whole session: absent, the server picks one
      // per call and the same assistant answers in a different voice tomorrow.
      voice: brief?.voice ?? null,
      currentTask: brief?.currentTask ?? null,
      workspace: brief?.workspace ?? null,
      context: brief?.context ?? null,
    }),
  // Base64 of 16 kHz mono 16-bit LE PCM. Base64 and not a byte array because
  // Tauri's IPC serialises `Vec<u8>` as a JSON array of numbers.
  sendLiveAudio:            (pcm: string) => invoke<void>('send_live_audio', { pcm }),
  // A typed turn into the running call, for what dictation mangles.
  sendLiveText:             (text: string) => invoke<void>('send_live_text', { text }),
  // The prebuilt voices a Live call can be pinned to.
  liveVoices:               () => invoke<string[]>('live_voices'),
  // Idempotent: hanging up twice is not an error.
  endLiveCall:              () => invoke<void>('end_live_call'),

  // The self-hosted LiveKit call. Unlike every other engine here, no audio
  // crosses this boundary: Rust starts a server on 127.0.0.1 and returns the
  // credentials, and the webview then speaks WebRTC to it directly.
  //
  // Rejects with `livekit-no-node` when no Node runtime is installed — a code
  // rather than a sentence, because the answer needs a link the UI can put in
  // the user's language.
  startLivekitCall:     (provider?: string | null, voice?: string | null, model?: string | null, pipeline?: { ttsEngine: string | null; sttModel: string | null; sttProvider: string | null; sttLanguage: string | null }, language?: string | null, sessionId?: string | null) => invoke<{ url: string; token: string; room: string; mode: 'assistant' | 'echo'; warm: boolean }>('start_livekit_call', { provider: provider ?? null, voice: voice ?? null, model: model ?? null, ttsEngine: pipeline?.ttsEngine ?? null, sttModel: pipeline?.sttModel ?? null, sttProvider: pipeline?.sttProvider ?? null, sttLanguage: language ?? pipeline?.sttLanguage ?? null, sessionId: sessionId ?? null }),
  endLivekitCall:       () => invoke<void>('end_livekit_call'),
  /** Same arguments as `startLivekitCall`, and that is load-bearing: a chain
   *  is warmed FOR one vendor, voice and pair of engines, and Rust throws
   *  away one that was warmed for anything else. Warming with fewer
   *  arguments than the call will use is a warmup guaranteed to be discarded. */
  warmLivekit:          (provider?: string | null, voice?: string | null, model?: string | null, pipeline?: { ttsEngine: string | null; sttModel: string | null; sttProvider: string | null; sttLanguage: string | null }, language?: string | null) => invoke<void>('warm_livekit', { provider: provider ?? null, voice: voice ?? null, model: model ?? null, ttsEngine: pipeline?.ttsEngine ?? null, sttModel: pipeline?.sttModel ?? null, sttProvider: pipeline?.sttProvider ?? null, sttLanguage: language ?? pipeline?.sttLanguage ?? null }),
  // Which speech-to-speech vendors this build can run a call on, and which of
  // them actually have a key. Asked of Rust rather than listed here: the same
  // table decides which npm plugin gets installed, and a second list in
  // TypeScript would be free to offer a vendor the agent cannot load.
  listS2sProviders:     () => invoke<S2sProviderInfo[]>('list_s2s_providers'),
  // The realtime models this vendor's stored key can actually open a session
  // with, asked of the vendor. Falls back in Rust to the one pinned in the
  // build, so this never answers with an empty picker. ACCEPTED IS NOT
  // SUPPORTED: `gemini-3.5-transcribe-live` is in Google's answer and only
  // transcribes.
  listS2sModels:        (provider: string) => invoke<{ id: string; label: string }[]>('list_s2s_models', { provider }),
  // Whether this BINARY can transcribe on the machine. One frontend bundle
  // ships against builds compiled with different features, so it cannot know
  // from its own source whether the local path exists.
  sttLocalAvailable:    () => invoke<boolean>('stt_local_available'),
  // Fractal Memory Search: fetch the bge-m3 embedding model (~630 MB) into
  // the models dir. Idempotent — a no-op if already present — so it is safe to
  // fire on startup. Progress streams over `cinderpaw://embedding-download-*`.
  downloadEmbeddingModel:   () =>
    invoke<string>('download_embedding_model'),
};

// ── Public façade ─────────────────────────────────────────────────────────────
export const tauri = {
  raw,

  conversations: {
    list:     async () => raw.loadConversations(),
    load:     async (id: string) => raw.loadConversation(id),
    save:     async (id: string, title: string, msgs: PersistedMessage[], agentId?: string | null) =>
      raw.saveConversation(id, title, msgs, agentId),
    rename:   async (id: string, title: string) => raw.renameConversation(id, title),
    delete:   async (id: string) => raw.deleteConversation(id),
    clearAll: async () => raw.clearAllConversations(),
  },

  projects: {
    list:   async () => raw.loadProjects(),
    save:   async (id: string, name: string, ids: string[], extra?: { instructions?: string; files?: ProjectFile[] }) =>
      raw.saveProject(id, name, ids, extra),
    addFile:    async (projectId: string, srcPath: string) => raw.projectAddFile(projectId, srcPath),
    removeFile: async (projectId: string, name: string) => raw.projectRemoveFile(projectId, name),
    delete: async (id: string) => raw.deleteProject(id),
  },

  models: {
    list:      async () => raw.getModels(),
    loaded:    async () => raw.getLoadedModel(),
    load:      async (path: string, maxContext?: number) => raw.loadModel(path, maxContext),
    startLoad: async (path: string, maxContext?: number) => raw.startModelLoad(path, maxContext),
    unload:    async () => raw.unloadModel(),
    delete:    async (path: string) => raw.deleteModel(path),
  },

  settings: {
    get:  async () => raw.getSettings(),
    save: async (s: Settings) => raw.saveSettings(s),
    setDesktopControl: async (enabled: boolean) => raw.setDesktopControlEnabled(enabled),
    setDesktopControlYolo: async (enabled: boolean) => raw.setDesktopControlYolo(enabled),
    setTokenBudget: async (budget: number | null) => raw.setTokenBudgetConversation(budget),
    setRsiBudget: async (budget: number | null) => raw.setRsiBudget(budget),
    setPermissionMode: async (mode: PermissionMode) => raw.setPermissionMode(mode),
    setRsiAllowCloudDreams: async (enabled: boolean) => raw.setRsiAllowCloudDreams(enabled),
    setDreamsEnabled: async (enabled: boolean) => raw.setDreamsEnabled(enabled),
  },

  hf: {
    search:        async (query: string, cursor?: string | null) =>
      raw.searchHfModels(query, cursor),
    detail:        async (repoId: string) =>
      raw.getHfModelDetail(repoId),
    modelSizeInfo: async (repoId: string, filename: string) =>
      raw.getModelSizeInfo(repoId, filename),
  },

  download: {
    start:  async (repoId: string, filename: string) =>
      raw.downloadModel(repoId, filename),
    cancel: async (modelId: string) =>
      raw.cancelDownload(modelId),
  },

  voice: {
    saveBlob:      async (bytes: number[], ext: string) => raw.saveVoiceBlob(bytes, ext),
    sttModels:     async () => raw.sttModels(),
    modelPresent:  async (id: string) => raw.sttModelPresent(id),
    transcribe:    async (pcm: number[], modelId: string) => raw.transcribeAudio(pcm, modelId),
    transcribeCloud: async (audioPath: string, provider: string, language?: string, context?: string) =>
      raw.transcribeAudioCloud(audioPath, provider, language, context),
    downloadModel: async (id: string) => raw.downloadSttModel(id),
    ttsProviders:  async () => raw.ttsProviders(),
    ttsHasKey:     async (providerId: string) => raw.ttsHasKey(providerId),
    ttsReady:      async (providerId: string) => raw.ttsReady(providerId),
    ttsVoices:     async (providerId: string) => raw.ttsVoices(providerId),
    voicePresent:  async (engine: string, voice: string) => raw.ttsVoicePresent(engine, voice),
    voiceDownload: async (engine: string, voice: string) => raw.downloadTtsVoice(engine, voice),
    // An empty `apiKey` means "leave the stored key untouched" all the way down
    // to the keychain, so re-saving only a region cannot wipe a working key.
    saveTtsKey:    async (providerId: string, apiKey: string, baseUrl?: string, model?: string) =>
      raw.saveByokProvider(providerId, true, apiKey, baseUrl ?? null, model ?? null),
    // Purges the key from the OS keychain. The way out of a stored key nobody
    // remembers saving — `saveTtsKey` with an empty string deliberately does not
    // delete, so removal needs its own door.
    forgetTtsKey:  async (providerId: string) => raw.removeByokProvider(providerId),
    speak:         async (sessionId: string, text: string, provider?: string, voice?: string) =>
      raw.speakText(sessionId, text, provider, voice),
    stopSpeaking:  async (sessionId: string) => raw.stopSpeaking(sessionId),
  },

  system: {
    info: async () => raw.getSystemInfo(),
    diskEncryption: async () => raw.diskEncryptionStatus(),
    bugReportLogPreview: async () => raw.bugReportLogPreview(),
    submitBugReport: async (description: string, includeLog: boolean) =>
      raw.submitBugReport(description, includeLog),
    /** Once, from the last step of onboarding, where the notice lives. */
    countInstall: async (send: boolean, heard: string | null = null) => raw.countInstall(send, heard),
    setUsageSharing: async (on: boolean) => raw.setUsageSharing(on),
  },

  files: {
    readAsText: async (path: string) => raw.readFileAsText(path),
  },

  skills: {
    listInstalled:      async () => raw.listInstalledSkills(),
    getContent:         async (id: string) => raw.getInstalledSkillContent(id),
    fetchRemote:        async () => raw.fetchRemoteSkills(),
    fetchCommunity:     async () => raw.fetchCommunitySkills(),
    previewRemote:      async (url: string) => raw.previewRemoteSkill(url),
    previewLocal:       async (path: string) => raw.previewLocalSkill(path),
    exists:             async (id: string) => raw.skillExistsCmd(id),
    installFromCatalogue: async (id: string) => raw.installCapability(id),
    installFromUrl:       async (url: string, overwrite: boolean) =>
      raw.installSkillFromUrl(url, overwrite),
    installFromFile:      async (path: string, overwrite: boolean) =>
      raw.installSkillFromFile(path, overwrite),
    remove:             async (id: string) => raw.removeSkill(id),
  },

  mcp: {
    catalog:    async () => raw.mcpCatalog(),
    list:       async () => raw.mcpList(),
    install:    async (id: string, values: Record<string, string>) => raw.mcpInstall(id, values),
    installCustom: async (name: string, url: string, key: string) => raw.mcpInstallCustom(name, url, key),
    setEnabled: async (id: string, enabled: boolean) => raw.mcpSetEnabled(id, enabled),
    remove:     async (id: string) => raw.mcpRemove(id),
    listTools:  async (id: string) => raw.mcpListTools(id),
    callTool:   async (id: string, tool: string, argsJson: string) => raw.mcpCallTool(id, tool, argsJson),
  },

  connectors: {
    catalog:    async () => raw.connectorsCatalog(),
    list:       async () => raw.connectorsList(),
    save:       async (id: string, secrets: Record<string, string>, allowlist: string[], channels: string[], mode?: string, knowledgeBase?: string) => raw.connectorsSave(id, secrets, allowlist, channels, mode, knowledgeBase),
    saveSecret: async (id: string, field: string, value: string) => raw.connectorsSaveSecret(id, field, value),
    setEnabled: async (id: string, enabled: boolean) => raw.connectorsSetEnabled(id, enabled),
    remove:     async (id: string) => raw.connectorsRemove(id),
    whatsappQr: async () => raw.connectorsWhatsappQr(),
    /** Phase 3 accounts: connectors that pair by signing in rather than by
     *  pasting a token. `pairPoll` is safe to call on a card that has already
     *  finished — the state it is in is the answer. */
    accounts:   async () => raw.connectorAccounts(),
    pairStart:  async (id: string) => raw.connectorPairStart(id),
    pairPoll:   async (id: string) => raw.connectorPairPoll(id),
  },

  cinderpawAgent: {
    chatSpend: raw.chatSpend,
    sendMessage: async (content: string, sessionId: string, images?: string[], inferParams?: { temperature?: number; max_tokens?: number }) =>
      raw.cinderpawSendMessage(content, sessionId, images, inferParams),
    status:      async () => raw.cinderpawAgentStatus(),
    stop:        async (sessionId?: string) => raw.cinderpawStopGeneration(sessionId ?? null),
    /** Agent Cowork S4 — answer an approval request rendered in chat. The
     *  sidecar acks via the terminal cowork_event for that requestId. */
    coworkApprovalResolve: async (requestId: string, approve: boolean) =>
      raw.cinderpawCoworkApprovalResolve(requestId, approve ? 'approve' : 'reject'),
    coworkHistory: async (threadId?: string | null) => raw.cinderpawCoworkHistory(threadId ?? null),
    coworkTeam: async (action: 'list' | 'remove' | 'hire', agentId?: string) => raw.cinderpawCoworkTeam(action, agentId),
    coworkSendMessage: async (toAgentId: string, body: string, threadId?: string) =>
      raw.cinderpawCoworkSendMessage(toAgentId, body, threadId),
    /** Abort a teammate's in-flight turn. A cowork turn runs under the session
     *  `cowork:<agentId>`, so the existing stop path already reaches it — no
     *  second mechanism, and it stops exactly one teammate rather than the
     *  user's own chat. */
    coworkStop: async (agentId: string) => raw.cinderpawStopGeneration(`cowork:${agentId}`),
  },

  rsi: {
    init:            async () => raw.rsiInit(),
    status:          async () => raw.rsiStatus(),
    start:           async (goal: string, budgetUsd: number, maxIterations: number, concurrency: number) =>
      raw.rsiStart(goal, budgetUsd, maxIterations, concurrency),
    stop:            async () => raw.rsiStop(),
    setConcurrency:  async (concurrency: number) => raw.rsiSetConcurrency(concurrency),
    dreamTelemetry:  async (limit = 12) => raw.rsiDreamTelemetry(limit),
    journalRecent:   async (limit = 12) => raw.rsiJournalRecent(limit),
    /** §7.4 Tree of Champions — per-niche champions, highest score first. */
    championTree:    async () => raw.rsiChampionTree(),
    /** BRSI §2.8 `user` Wake trigger — run one dream episode now. */
    dreamNow:        async () => raw.rsiDreamNow(),
    /** Faza 6 (L6) Meta Evolution — status / evolve / rollback / history.
     *  Reply arrives async via `events.onMetaResult`. */
    meta:            async (op: MetaOp, proposalId?: string) =>
      raw.cinderpawMeta(op, proposalId),
    /** Slice A6 (L5 Governance) — safety-rules card + approval inbox.
     *  Reply arrives async via `events.onGovernanceResult`. */
    governance:      async (op: 'status' | 'verify' | 'approve' | 'reject', args?: { policyId?: string; reason?: string }) =>
      raw.cinderpawGovernance(op, args?.policyId, args?.reason),
    /** Phase B (L4 Architecture Evolution) — the Architecture card.
     *  Reply arrives async via `events.onModulesResult`. */
    modules:         async (op: 'list' | 'approve' | 'reject' | 'demote', args?: { moduleId?: string; seam?: string; note?: string }) =>
      raw.cinderpawModules(op, args?.moduleId, args?.seam, args?.note),
    /** Faza 2 Slice 5 — ask the sidecar for the pending code-patch queue.
     *  The full snapshot arrives async via `events.onCodePatches`. */
    codePatchesList: async () => raw.cinderpawCodePatchesList(),
    /** Faza 2 Slice 5 — approve or reject one pending patch. The sidecar
     *  acks via `code_patch_resolved` and re-emits `code_patches`. */
    codePatchResolve: async (patchId: string, action: 'approve' | 'reject') =>
      raw.cinderpawCodePatchResolve(patchId, action),
    /** Metacognition — answer, refuse or dismiss one question the loop asked.
     *  The refreshed card arrives via `events.onCodePatches`. */
    questionResolve: async (questionId: string, action: 'answer' | 'refuse' | 'dismiss', answer?: string) =>
      raw.cinderpawQuestionResolve(questionId, action, answer),
    /** Faza 4 (L2 LoRA) — ask for the review inbox; snapshot arrives via
     *  `events.onLoraReviews`. */
    loraReviewsList: async () => raw.cinderpawLoraReviewsList(),
    /** Faza 4 — approve (promote + apply live) or reject one review card. */
    loraReviewResolve: async (cardId: string, action: 'approve' | 'reject') =>
      raw.cinderpawLoraReviewResolve(cardId, action),
    /** Faza 4 — run one training cycle; outcome via `events.onLoraTrainResult`. */
    loraTrain: async (domain?: string) => raw.cinderpawLoraTrain(domain),
  },

  agents: {
    getPresets: async () => raw.getAgentPresets(),
    save:       async (cfg: AgentConfig) => raw.saveAgent(cfg),
    getAll:     async () => raw.getAgents(),
    delete:     async (id: string) => raw.deleteAgent(id),
    run:        async (agentId: string, prompt: string, sessionId: string) =>
      raw.runAgent(agentId, prompt, sessionId),
  },

  memory: {
    getGraph: (): Promise<MemoryGraphSnapshot> => raw.getMemoryGraph(),
    addFacts: (facts: MemoryFactInput[]): Promise<number> => raw.addMemoryFacts(facts),
    /** Sprint 1.6 — Memory Resume. First-launch safe (every field null). */
    getLastTask: (): Promise<LastTaskView> => raw.getLastTask(),
    /**
     * Observational memory for the Memory page: the user card, the notes, and
     * whether the Observer and Reflector manage to write. Listens for the
     * paired reply before asking, and says why if none comes.
     */
    notes: (op: 'list' | 'delete', noteId?: number): Promise<MemoryNotesLine> => {
      const requestId = `mn-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return new Promise<MemoryNotesLine>((resolve, reject) => {
        let unlisten: (() => void) | null = null;
        const timer = setTimeout(() => {
          unlisten?.();
          reject(new Error('Cinderpaw did not answer. Is the agent running?'));
        }, 10_000);
        agentEvents.onMemoryNotes
          .listen((e) => {
            if (e.id !== requestId) return;
            clearTimeout(timer);
            unlisten?.();
            resolve(e);
          })
          .then((un) => {
            unlisten = un;
            return raw.memoryNotes(requestId, op, noteId);
          })
          .catch((err: unknown) => {
            clearTimeout(timer);
            unlisten?.();
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      });
    },
  },
  /** Usage stats (Leaderboard tab, consent screens). Same pairing as `memory.notes`. */
  usage: {
    summary: (): Promise<UsageSummaryLine> => {
      const requestId = `us-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return new Promise<UsageSummaryLine>((resolve, reject) => {
        let unlisten: (() => void) | null = null;
        const timer = setTimeout(() => {
          unlisten?.();
          reject(new Error('Cinderpaw did not answer. Is the agent running?'));
        }, 10_000);
        agentEvents.onUsageSummary
          .listen((e) => {
            if (e.id !== requestId) return;
            clearTimeout(timer);
            unlisten?.();
            resolve(e);
          })
          .then((un) => {
            unlisten = un;
            return raw.usageSummary(requestId);
          })
          .catch((err: unknown) => {
            clearTimeout(timer);
            unlisten?.();
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      });
    },
  },
  /** The workspace panel. Every call is fire-and-forget: the answer comes back
   *  as an `artifact_result` event carrying the same `id`. */
  artifacts: {
    op: (
      id: string,
      action: 'list' | 'get' | 'versions' | 'export' | 'delete' | 'write' | 'restore' | 'import' | 'rename' | 'archive' | 'unarchive',
      opts: { artifactId?: string; version?: number; dest?: string; content?: string } = {},
    ): Promise<void> => raw.cinderpawArtifactOp(id, action, opts),
    /** A page the agent wrote, handed to the `cinderpaw-frame` scheme; returns the token its frame loads. */
    frame: (html: string): Promise<string> => raw.artifactFramePut(html),
  },
  browser: {
    ui: (op: string, params: Record<string, unknown> = {}) => raw.browserUi(op, params),
  },
  google: {
    status: () => raw.googleStatus(),
    connect: () => raw.googleConnect(),
    disconnect: () => raw.googleDisconnect(),
    upload: (name: string, mime: string, data: string, encoding: 'base64' | null, convert: boolean, anyoneWithLink = false) =>
      raw.googleUpload(name, mime, data, encoding, convert, anyoneWithLink),
  },
};

export { events } from './events';
