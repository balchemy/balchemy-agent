/**
 * OBS1 T2 (PLAN-OBS1 §3, T2): the closed CLI and runner telemetry contract, shared verbatim with the backend intake (T3 reads this
 * file from the repository root). No free-text field exists: every string is an exact member of a closed list below, a version
 * reduced to `MAJOR.MINOR`, or a normalised stack frame (`telemetry-scrub.ts`). There is no install id, agent id, user id, address,
 * path, URL or message text (owner decision K1 = a). Sending stays off in the CLI (K3 = a); this module does no I/O at all.
 */

export const RUNNER_TELEMETRY_SCHEMA_VERSION = 1 as const;
/** Relative to the runner clients' `apiBaseUrl` (`<web origin>/api`, the origin the CLI already uses, BALCHEMY_WEB_ORIGIN, through the
 * frontend rewrite), like RUNNER_GUARDRAILS_ROUTE: the full URL is `<web origin>/api/nest/telemetry/cli/v1`. */
export const RUNNER_TELEMETRY_ROUTE = "/nest/telemetry/cli/v1";
/** Upper bound of one request body in UTF-8 bytes (the backend's route-specific parser answers 413 above it). */
export const RUNNER_TELEMETRY_MAX_BODY_BYTES = 8192;
export const RUNNER_TELEMETRY_MAX_EVENTS = 50;
export const RUNNER_TELEMETRY_MAX_FRAMES = 8;
export const RUNNER_TELEMETRY_MAX_FRAME_LENGTH = 160;
/** `cli_error.count`: occurrences merged by the client (same code, class and top frame within 10 minutes), 1..this. */
export const RUNNER_TELEMETRY_MAX_ERROR_COUNT = 1_000_000;
/** Every `runner_rpc_summary` counter, 0..this. */
export const RUNNER_TELEMETRY_MAX_COUNTER = 1_000_000_000;
/** `ts`: whole minutes in epoch milliseconds, within [2020-09-13, 2100-01-01). */
export const RUNNER_TELEMETRY_MINUTE_MS = 60_000;
export const RUNNER_TELEMETRY_MIN_TS = 1_600_000_020_000;
export const RUNNER_TELEMETRY_MAX_TS = 4_102_444_800_000;
export const RUNNER_TELEMETRY_NODE_MAJOR_MIN = 18;
export const RUNNER_TELEMETRY_NODE_MAJOR_MAX = 40;

export const RUNNER_TELEMETRY_EVENT_TYPES = ["cli_error", "cli_command", "runner_lifecycle", "runner_rpc_summary"] as const;
export const RUNNER_TELEMETRY_OS = ["darwin", "linux", "win32", "other"] as const;
export const RUNNER_TELEMETRY_ARCH = ["arm64", "x64", "arm", "ia32", "other"] as const;
/** The CLI's own command list (create-balchemy-agent src/index.ts KNOWN_COMMANDS), the bare cockpit, then `other`. */
export const RUNNER_TELEMETRY_COMMANDS = [
  "runner start", "runner add", "runner status", "runner stop", "runner arm", "runner disarm", "runner shutdown", "runner recover",
  "runner pair", "runner owner-pin", "runner model", "runner chat", "runner result", "runner model-lock", "runner model-save",
  "runner model-unlock", "runner model-status", "runner rules", "runner intent", "runner decisions", "runner decision", "runner limits",
  "runner budget", "runner sizing", "runner wallet", "runner rpc", "runner signals", "runner guardrails", "runner trades", "runner positions", "init", "doctor",
  "version", "cockpit", "other",
] as const;
export const RUNNER_TELEMETRY_COMMAND_OUTCOMES = ["ok", "error", "cancelled"] as const;
/** Upper bounds: under 1 s, 10 s, 60 s, 10 min, then 10 min or more. */
export const RUNNER_TELEMETRY_DURATION_BUCKETS = ["lt_1s", "lt_10s", "lt_60s", "lt_10m", "gte_10m"] as const;
export const RUNNER_TELEMETRY_LIFECYCLE_KINDS = ["start", "stop", "crash", "arm", "disarm"] as const;
/** The witness lanes of A4c T8 (create-balchemy-agent src/runner/private-solana-rpc-witness.ts PrivateWitnessLane). */
export const RUNNER_TELEMETRY_RPC_LANES = ["entry", "exit", "display"] as const;
/**
 * `cli_error.code`, lower case: every literal `code` of the runner's own error classes (create-balchemy-agent src/runner), the CLI's
 * TerminalErrorCode values, the SDK's AgentSdkErrorCode values, a few Node system codes that explain install failures, the two
 * process-level crash paths, then `other`. Anything else is sent as `other`.
 */
export const RUNNER_TELEMETRY_ERROR_CODES = [
  "add_conflict", "add_running", "add_unsettled", "agent_limit", "agent_not_registered", "already_bound", "approval_mismatch",
  "approval_superseded", "approval_unavailable", "assessment_not_complete", "assessment_unavailable", "attempt_conflict",
  "attempt_missing", "auth_error", "authority_unsealed", "balance_unavailable", "basis_stale", "bound_elsewhere", "busy",
  "buy_preparing", "campaign_ended", "campaign_missing", "cancelled", "cap_out_of_bounds", "capacity_exhausted",
  "catalog_unavailable", "change_pending", "ci_prompt_blocked", "clock_rollback", "closing", "compiler_conflict", "conflict",
  "connection_unavailable", "context_conflict", "control_rejected", "copy_unacknowledged", "daily_call_limit",
  "daily_cap_exceeded", "duplicate_wallet", "eacces", "eaddrinuse", "econnrefused", "econnreset", "eexist", "emfile",
  "endpoint_invalid", "enoent", "enospc", "enotfound", "entries_not_paused", "eperm", "epipe", "err_module_not_found", "etimedout",
  "execution_error", "exit_conflict", "exit_missing", "exit_pending", "fee_policy_rate_above_ceiling",
  "fee_policy_recipient_unknown", "fee_rate_unrepresentable", "file_permission_denied", "identity_locked", "identity_unavailable",
  "identity_wallet", "instance_conflict", "intent_conflict", "interrupted", "invalid", "invalid_arguments", "invalid_chain",
  "invalid_context", "invalid_document", "invalid_evidence", "invalid_input", "invalid_options", "invalid_output", "invalid_plan",
  "invalid_receipt", "invalid_report", "invalid_request", "invalid_response", "invalid_result", "invalid_snapshot", "job_conflict",
  "job_not_found", "journal_full", "launchpad_not_live", "launchpad_unknown", "lease", "lease_unavailable", "ledger_full",
  "legacy_usage_unknown", "limits_missing", "lock_busy", "lot_cap", "message_decode_invalid", "message_encode_invalid",
  "message_too_large", "metadata_invalid", "mint_facts_mismatch", "mismatch", "model_budget_exhausted", "model_locked", "network",
  "network_error", "not_armed", "not_paired", "not_running", "operation_busy", "operation_cancelled", "operation_conflict",
  "outcome_unknown", "owner_approval_unverifiable", "owner_pin_invalid", "owner_pin_mismatch", "owner_pin_missing",
  "pairing_wallet", "passphrase_rejected", "per_trade_cap_exceeded", "plan_not_executable_input", "policy_conflict",
  "policy_error", "position_conflict", "position_evicted", "position_missing", "position_not_executable", "position_not_held",
  "position_not_managed", "position_not_open", "preview_changed", "profile_conflict", "proof_rejected", "proof_required",
  "proof_throttled", "proof_unavailable", "proposal_conflict", "proposal_consumed", "proposal_missing", "proposal_not_found",
  "proposal_too_large", "provider_auth_error", "provider_unavailable", "rate_limit_error", "rate_limited", "record_conflict",
  "recovery_refused", "recovery_required", "ref_mismatch", "request_invalid", "requires_async", "research_unavailable",
  "reservation_capacity_exhausted", "reservation_committed", "reservation_conflict", "reservation_missing", "reservation_released",
  "response_too_large", "revision_conflict", "revision_not_found", "revoked", "rpc_error", "rule_revision_conflict",
  "rules_changed", "rules_invalid", "rules_missing", "rules_not_executable", "runner_key", "runtime_conflict", "runtime_error",
  "runtime_outcome_unknown", "scope_conflict", "scope_mismatch", "server_rejected", "server_unavailable", "shown_mismatch",
  "shutdown_unknown", "snapshot_too_large", "socket_path_too_long", "socket_unavailable", "sources_disagree", "stale",
  "start_failed", "state_unavailable", "store_locked", "subscription_unavailable", "suffix_mismatch", "summary_changed",
  "target_mismatch", "terminal_unsupported_tui", "throttled", "timeout", "token_cooldown", "trading_wallet", "trailing_regression",
  "transition_invalid", "transport_unavailable", "unauthorized", "unavailable", "uncaught_exception", "unhandled_rejection",
  "unknown_agent", "unknown_command", "unknown_error", "unknown_flag", "unlock_failed", "unprepared", "unsafe_lock", "unsafe_path",
  "unsupported", "unsupported_locking", "unsupported_platform", "vault_locked", "vault_missing", "version_conflict", "wallet_busy",
  "wallet_exists", "wallet_held", "wallet_locked", "wallet_missing", "wire_size_exceeded", "write_outcome_unknown",
  "other",
] as const;
/**
 * `cli_error.errorClass`: the Node built-in error names, then every `name` the CLI, runner, SDK and agent-rules error classes set,
 * then `other`. Classes that never set a name arrive as `Error`. Matched against `error.name` only, by exact membership.
 * Two members (PrivateTradingBindingServiceError, PrivateTradingBindingTransportError) are themselves 33 and 35 base58 characters:
 * a closed-set field is checked by membership before any secret-pattern rule (see RUNNER_TELEMETRY_SECRET_RUN).
 */
export const RUNNER_TELEMETRY_ERROR_CLASSES = [
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError", "AbortError",
  "TimeoutError", "AgentSdkError", "BehaviorRuleCompilationError", "ModelCatalogError", "OwnedJsonSnapshotError",
  "PairingIdentityError", "PrivateArmingTransportError", "PrivateAssessmentError", "PrivateAuthoritySealError",
  "PrivateAutonomyError", "PrivateAutonomyTransportError", "PrivateBrainModelError", "PrivateBrainProtocolError",
  "PrivateBrainStoreError", "PrivateBrainTransportError", "PrivateCeilingReadError", "PrivateConversationError",
  "PrivateDcaStoreError", "PrivateDecisionOutboxError", "PrivateExecutionIntentError", "PrivateExitRebindRefused",
  "PrivateExitRebindTransportError", "PrivateExitTriggerError", "PrivateIntentTransportError", "PrivateLaunchpadError",
  "PrivateLaunchpadProtocolError", "PrivateModelBudgetError", "PrivateModelBudgetTransportError", "PrivateModelVaultError",
  "PrivateOuterDecisionError", "PrivateOwnerApprovalError", "PrivateOwnerPinError", "PrivateOwnerPinTransportError",
  "PrivatePositionError", "PrivateResearchError", "PrivateRuleProtocolError", "PrivateRuleRequestError", "PrivateRuleStoreError",
  "PrivateRuleTransportError", "PrivateSetupProtocolError", "PrivateSignalJobError", "PrivateSignalModelError",
  "PrivateSignalPlanError", "PrivateSignalTransportError", "PrivateSizingError", "PrivateSizingTransportError",
  "PrivateSolanaExpectationError", "PrivateSolanaPreviewError", "PrivateSolanaRpcError", "PrivateSolanaRpcSettingsError",
  "PrivateSolanaRpcTransportError", "PrivateSpendCapError", "PrivateSpendLedgerError", "PrivateSubmissionJournalError",
  "PrivateTradingBindingProtocolError", "PrivateTradingBindingServiceError", "PrivateTradingBindingTransportError",
  "PrivateTradingKeystoreError", "PrivateTradingWalletProtocolError", "PrivateTradingWalletTransportError",
  "PrivateWorkingContextError", "PrivateWorkingSetError", "ResearchEvidenceError", "ResponseSizeLimitError", "RunnerDaemonError",
  "RunnerLifecycleError", "RunnerLockError", "RunnerProtocolError", "RunnerStateError", "RunnerTransportError",
  "SolanaTxCodecError", "TerminalError",
  "other",
] as const;
/** The package prefixes a sent frame may start with (canonical names; the installed CLI package is named `balchemy`). */
export const RUNNER_TELEMETRY_FRAME_PACKAGES = ["create-balchemy-agent", "@balchemyai/agent-sdk", "@balchemyai/agent-rules"] as const;
/** One sent frame: `<package>/dist/<lower-case kebab path>.js:<line>`, no column, no home or absolute path, at most 160 characters. */
export const RUNNER_TELEMETRY_FRAME_PATTERN =
  /^(?:create-balchemy-agent|@balchemyai\/agent-sdk|@balchemyai\/agent-rules)\/dist\/(?:[a-z0-9][a-z0-9_-]{0,47}\/){0,4}[a-z0-9][a-z0-9._-]{0,63}\.(?:js|cjs|mjs):[1-9][0-9]{0,5}$/;
/**
 * A run of 32 or more base58 or hex characters (key, address, signature or digest shaped). It is a refusal rule for the only
 * strings that are not closed-set members (frames), never a second scrubber; closed-set members are accepted by exact membership.
 */
export const RUNNER_TELEMETRY_SECRET_RUN = /[1-9A-HJ-NP-Za-km-z]{32,}|[0-9a-fA-F]{32,}/;
/** `cliVersion` and `sdkVersion` on the wire: `MAJOR.MINOR` or `other` (the server maps unknown releases to `other` itself). */
export const RUNNER_TELEMETRY_VERSION_PATTERN = /^(?:0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,2})$/;
/** Envelope and event keys, in wire order. */
export const RUNNER_TELEMETRY_BATCH_KEYS = ["schemaVersion", "cliVersion", "sdkVersion", "node", "os", "arch", "events"] as const;
export const RUNNER_TELEMETRY_CLI_ERROR_KEYS = ["type", "ts", "code", "errorClass", "frames", "count"] as const;
export const RUNNER_TELEMETRY_CLI_COMMAND_KEYS = ["type", "ts", "command", "outcome", "durationBucket"] as const;
export const RUNNER_TELEMETRY_LIFECYCLE_KEYS = ["type", "ts", "kind"] as const;
export const RUNNER_TELEMETRY_RPC_SUMMARY_KEYS = ["type", "ts", "witnessRateLimited", "witnessBudgetOnly", "executionSignCurveUnknown",
  "dcaSignCurveUnknown"] as const;

export type RunnerTelemetryEventType = typeof RUNNER_TELEMETRY_EVENT_TYPES[number];
export type RunnerTelemetryOs = typeof RUNNER_TELEMETRY_OS[number];
export type RunnerTelemetryArch = typeof RUNNER_TELEMETRY_ARCH[number];
export type RunnerTelemetryCommand = typeof RUNNER_TELEMETRY_COMMANDS[number];
export type RunnerTelemetryCommandOutcome = typeof RUNNER_TELEMETRY_COMMAND_OUTCOMES[number];
export type RunnerTelemetryDurationBucket = typeof RUNNER_TELEMETRY_DURATION_BUCKETS[number];
export type RunnerTelemetryLifecycleKind = typeof RUNNER_TELEMETRY_LIFECYCLE_KINDS[number];
export type RunnerTelemetryRpcLane = typeof RUNNER_TELEMETRY_RPC_LANES[number];
export type RunnerTelemetryErrorCode = typeof RUNNER_TELEMETRY_ERROR_CODES[number];
export type RunnerTelemetryErrorClass = typeof RUNNER_TELEMETRY_ERROR_CLASSES[number];

/** Shared by every event of one batch (one process): no identifier of the install, the person or the machine. */
export interface RunnerTelemetryEnvironment {
  readonly cliVersion: string; readonly sdkVersion: string; readonly node: string; readonly os: RunnerTelemetryOs;
  readonly arch: RunnerTelemetryArch;
}
export interface RunnerTelemetryCliError {
  readonly type: "cli_error"; readonly ts: number; readonly code: RunnerTelemetryErrorCode; readonly errorClass: RunnerTelemetryErrorClass;
  readonly frames: readonly string[]; readonly count: number;
}
export interface RunnerTelemetryCliCommand {
  readonly type: "cli_command"; readonly ts: number; readonly command: RunnerTelemetryCommand; readonly outcome: RunnerTelemetryCommandOutcome;
  readonly durationBucket: RunnerTelemetryDurationBucket;
}
export interface RunnerTelemetryLifecycle { readonly type: "runner_lifecycle"; readonly ts: number; readonly kind: RunnerTelemetryLifecycleKind }
export type RunnerTelemetryRpcLaneCounts = Readonly<Record<RunnerTelemetryRpcLane, number>>;
/** Only the A4c T8 counters that already exist (no new counter): witness `rateLimited` and `budgetOnly` per lane, and the execution
 * and DCA workers' `signCurveUnknown`. Every field is a per-interval delta: the count since the previous batch that was sent (or since
 * the daemon started, for the first one), not a running total. The runner's own counters are cumulative; diffRunnerRpcSummary turns two
 * snapshots of them into the delta to send. The backend adds each value as it arrives. */
export interface RunnerTelemetryRpcSummary {
  readonly type: "runner_rpc_summary"; readonly ts: number; readonly witnessRateLimited: RunnerTelemetryRpcLaneCounts;
  readonly witnessBudgetOnly: RunnerTelemetryRpcLaneCounts; readonly executionSignCurveUnknown: number; readonly dcaSignCurveUnknown: number;
}
export type RunnerTelemetryEvent = RunnerTelemetryCliError | RunnerTelemetryCliCommand | RunnerTelemetryLifecycle | RunnerTelemetryRpcSummary;
export interface RunnerTelemetryBatch extends RunnerTelemetryEnvironment {
  readonly schemaVersion: typeof RUNNER_TELEMETRY_SCHEMA_VERSION; readonly events: readonly RunnerTelemetryEvent[];
}
/** `body` is the exact request body (null when no event fits); `deferred` keeps the events that did not fit, in order; `dropped`
 * counts the inputs that failed the contract. */
export interface RunnerTelemetryBuiltBatch {
  readonly batch: RunnerTelemetryBatch | null; readonly body: string | null; readonly bytes: number;
  readonly deferred: readonly RunnerTelemetryEvent[]; readonly dropped: number;
}
export interface RunnerTelemetryEnvironmentInput {
  readonly cliVersion: unknown; readonly sdkVersion: unknown; readonly nodeVersion: unknown; readonly platform: unknown; readonly arch: unknown;
}
export interface RunnerTelemetryLaneCountsInput { readonly entry?: unknown; readonly exit?: unknown; readonly display?: unknown }

const EVENT_TYPES: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_EVENT_TYPES);
const OS: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_OS);
const ARCH: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_ARCH);
const COMMANDS: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_COMMANDS);
const OUTCOMES: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_COMMAND_OUTCOMES);
const BUCKETS: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_DURATION_BUCKETS);
const KINDS: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_LIFECYCLE_KINDS);
const CODES: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_ERROR_CODES);
const CLASSES: ReadonlySet<string> = new Set(RUNNER_TELEMETRY_ERROR_CLASSES);
const SEMVER = /^v?(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(?:0|[1-9][0-9]{0,5})(?:[-+][0-9A-Za-z.-]{1,64})?$/;
const NODE_VERSION = /^v?([1-9][0-9]{0,2})\.[0-9]{1,4}\.[0-9]{1,4}$/;

function member<T extends string>(set: ReadonlySet<string>, value: unknown): value is T {
  return typeof value === "string" && set.has(value);
}
function plainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
/** Exactly these own enumerable data properties, nothing else (no getters, symbols or extra keys). */
function exactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!plainRecord(value)) return false;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some((key) => typeof key !== "string" || !keys.includes(key))) return false;
  return keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
  });
}
function boundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function clampCounter(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), max);
}

/** `MAJOR.MINOR` of a release version (`0.9.0`, `0.10.0-rc.1`), or `other`. */
export function runnerTelemetryVersion(version: unknown): string {
  if (typeof version !== "string") return "other";
  const match = SEMVER.exec(version);
  return match ? `${match[1]}.${match[2]}` : "other";
}
/** The Node major (`process.versions.node`), when inside the supported window, or `other`. */
export function runnerTelemetryNodeMajor(nodeVersion: unknown): string {
  if (typeof nodeVersion !== "string") return "other";
  const match = NODE_VERSION.exec(nodeVersion);
  if (!match) return "other";
  const major = Number(match[1]);
  return major >= RUNNER_TELEMETRY_NODE_MAJOR_MIN && major <= RUNNER_TELEMETRY_NODE_MAJOR_MAX ? String(major) : "other";
}
export function runnerTelemetryOs(platform: unknown): RunnerTelemetryOs {
  return member<RunnerTelemetryOs>(OS, platform) ? platform : "other";
}
export function runnerTelemetryArch(arch: unknown): RunnerTelemetryArch {
  return member<RunnerTelemetryArch>(ARCH, arch) ? arch : "other";
}
export function runnerTelemetryEnvironment(input: RunnerTelemetryEnvironmentInput): RunnerTelemetryEnvironment {
  return Object.freeze({ cliVersion: runnerTelemetryVersion(input.cliVersion), sdkVersion: runnerTelemetryVersion(input.sdkVersion),
    node: runnerTelemetryNodeMajor(input.nodeVersion), os: runnerTelemetryOs(input.platform), arch: runnerTelemetryArch(input.arch) });
}
/** The start of the minute of `nowMs`, or null when it is outside the accepted window. */
export function runnerTelemetryMinute(nowMs: unknown): number | null {
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return null;
  const minute = Math.floor(nowMs / RUNNER_TELEMETRY_MINUTE_MS) * RUNNER_TELEMETRY_MINUTE_MS;
  return minute >= RUNNER_TELEMETRY_MIN_TS && minute < RUNNER_TELEMETRY_MAX_TS ? minute : null;
}
/** The closed duration bucket of `durationMs`, or null for a negative or non-finite duration. */
export function runnerTelemetryDurationBucket(durationMs: unknown): RunnerTelemetryDurationBucket | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1_000) return "lt_1s";
  if (durationMs < 10_000) return "lt_10s";
  if (durationMs < 60_000) return "lt_60s";
  if (durationMs < 600_000) return "lt_10m";
  return "gte_10m";
}
export function runnerTelemetryCommand(command: unknown): RunnerTelemetryCommand {
  return member<RunnerTelemetryCommand>(COMMANDS, command) ? command : "other";
}
/** Exact membership after lower-casing (TerminalError `UNKNOWN_COMMAND`, Node `ENOENT`), else `other`. */
export function runnerTelemetryErrorCodeOf(code: unknown): RunnerTelemetryErrorCode {
  if (typeof code !== "string" || code.length > 64) return "other";
  const lower = code.toLowerCase();
  return member<RunnerTelemetryErrorCode>(CODES, lower) ? lower : "other";
}
/** Exact membership of a class name, else `other`. */
export function runnerTelemetryErrorClassOf(name: unknown): RunnerTelemetryErrorClass {
  return member<RunnerTelemetryErrorClass>(CLASSES, name) ? name : "other";
}
/** True when `value` contains a 32+ character base58 or hex run. */
export function runnerTelemetryHasSecretRun(value: string): boolean {
  return RUNNER_TELEMETRY_SECRET_RUN.test(value);
}
/** A sent frame: the closed pattern, the length cap and no secret-shaped run. */
export function isRunnerTelemetryFrame(value: unknown): value is string {
  return typeof value === "string" && value.length <= RUNNER_TELEMETRY_MAX_FRAME_LENGTH && RUNNER_TELEMETRY_FRAME_PATTERN.test(value)
    && !runnerTelemetryHasSecretRun(value);
}

export interface RunnerTelemetryCliErrorInput {
  readonly nowMs: number; readonly code: unknown; readonly errorClass: unknown; readonly frames: readonly unknown[]; readonly count?: unknown;
}
/** A `cli_error` from already-normalised parts: unknown code or class → `other`; frames that fail the contract are dropped. */
export function runnerTelemetryCliErrorEvent(input: RunnerTelemetryCliErrorInput): RunnerTelemetryCliError | null {
  const ts = runnerTelemetryMinute(input.nowMs);
  if (ts === null) return null;
  const candidates: readonly unknown[] = Array.isArray(input.frames) ? input.frames : [];
  const frames: string[] = candidates.filter(isRunnerTelemetryFrame).slice(0, RUNNER_TELEMETRY_MAX_FRAMES);
  const count = input.count === undefined ? 1 : Math.max(1, clampCounter(input.count, RUNNER_TELEMETRY_MAX_ERROR_COUNT));
  return Object.freeze({ type: "cli_error" as const, ts, code: runnerTelemetryErrorCodeOf(input.code),
    errorClass: runnerTelemetryErrorClassOf(input.errorClass), frames: Object.freeze(frames), count });
}
export function runnerTelemetryCommandEvent(input: { readonly nowMs: number; readonly command: unknown; readonly outcome: RunnerTelemetryCommandOutcome;
  readonly durationMs: number }): RunnerTelemetryCliCommand | null {
  const ts = runnerTelemetryMinute(input.nowMs);
  const durationBucket = runnerTelemetryDurationBucket(input.durationMs);
  if (ts === null || durationBucket === null || !member<RunnerTelemetryCommandOutcome>(OUTCOMES, input.outcome)) return null;
  return Object.freeze({ type: "cli_command" as const, ts, command: runnerTelemetryCommand(input.command), outcome: input.outcome, durationBucket });
}
export function runnerTelemetryLifecycleEvent(input: { readonly nowMs: number; readonly kind: RunnerTelemetryLifecycleKind }): RunnerTelemetryLifecycle | null {
  const ts = runnerTelemetryMinute(input.nowMs);
  if (ts === null || !member<RunnerTelemetryLifecycleKind>(KINDS, input.kind)) return null;
  return Object.freeze({ type: "runner_lifecycle" as const, ts, kind: input.kind });
}
function laneCounts(input: RunnerTelemetryLaneCountsInput | undefined): RunnerTelemetryRpcLaneCounts {
  return Object.freeze({ entry: clampCounter(input?.entry, RUNNER_TELEMETRY_MAX_COUNTER), exit: clampCounter(input?.exit, RUNNER_TELEMETRY_MAX_COUNTER),
    display: clampCounter(input?.display, RUNNER_TELEMETRY_MAX_COUNTER) });
}
/** From the existing A4c T8 counters (PrivateWitnessCounters, PrivateExecutionWorkerCounters, PrivateDcaWorkerCounters). The inputs
 * are per-interval deltas, not the runner's running totals: pass them through diffRunnerRpcSummary first. */
export function runnerTelemetryRpcSummaryEvent(input: { readonly nowMs: number;
  readonly witness: { readonly rateLimited?: RunnerTelemetryLaneCountsInput; readonly budgetOnly?: RunnerTelemetryLaneCountsInput };
  readonly executionSignCurveUnknown?: unknown; readonly dcaSignCurveUnknown?: unknown }): RunnerTelemetryRpcSummary | null {
  const ts = runnerTelemetryMinute(input.nowMs);
  if (ts === null) return null;
  return Object.freeze({ type: "runner_rpc_summary" as const, ts, witnessRateLimited: laneCounts(input.witness.rateLimited),
    witnessBudgetOnly: laneCounts(input.witness.budgetOnly),
    executionSignCurveUnknown: clampCounter(input.executionSignCurveUnknown, RUNNER_TELEMETRY_MAX_COUNTER),
    dcaSignCurveUnknown: clampCounter(input.dcaSignCurveUnknown, RUNNER_TELEMETRY_MAX_COUNTER) });
}

/** The counter fields of a `runner_rpc_summary`, without `type` and `ts`. Also the shape of a cumulative snapshot of the runner's counters. */
export type RunnerTelemetryRpcCounters = Omit<RunnerTelemetryRpcSummary, "type" | "ts">;
function counterDelta(prev: unknown, next: unknown): number {
  const now = clampCounter(next, RUNNER_TELEMETRY_MAX_COUNTER);
  const before = clampCounter(prev, RUNNER_TELEMETRY_MAX_COUNTER);
  return now >= before ? now - before : now;
}
function laneDelta(prev: RunnerTelemetryRpcLaneCounts | undefined, next: RunnerTelemetryRpcLaneCounts): RunnerTelemetryRpcLaneCounts {
  return Object.freeze({ entry: counterDelta(prev?.entry, next.entry), exit: counterDelta(prev?.exit, next.exit),
    display: counterDelta(prev?.display, next.display) });
}
/** The per-interval delta between two cumulative snapshots of the runner's counters (`prev` is null before the first batch). Every
 * field is a whole number >= 0; a field whose value went down is a counter reset (a restart) and counts as its new value. Pure. */
export function diffRunnerRpcSummary(prev: RunnerTelemetryRpcCounters | null | undefined, next: RunnerTelemetryRpcCounters): RunnerTelemetryRpcCounters {
  return Object.freeze({ witnessRateLimited: laneDelta(prev?.witnessRateLimited, next.witnessRateLimited),
    witnessBudgetOnly: laneDelta(prev?.witnessBudgetOnly, next.witnessBudgetOnly),
    executionSignCurveUnknown: counterDelta(prev?.executionSignCurveUnknown, next.executionSignCurveUnknown),
    dcaSignCurveUnknown: counterDelta(prev?.dcaSignCurveUnknown, next.dcaSignCurveUnknown) });
}

function validTs(value: unknown): value is number {
  return boundedInteger(value, RUNNER_TELEMETRY_MIN_TS, RUNNER_TELEMETRY_MAX_TS - 1) && value % RUNNER_TELEMETRY_MINUTE_MS === 0;
}
function parseLaneCounts(value: unknown): RunnerTelemetryRpcLaneCounts | null {
  if (!exactRecord(value, RUNNER_TELEMETRY_RPC_LANES)) return null;
  const { entry, exit, display } = value;
  if (![entry, exit, display].every((count) => boundedInteger(count, 0, RUNNER_TELEMETRY_MAX_COUNTER))) return null;
  return Object.freeze({ entry: entry as number, exit: exit as number, display: display as number });
}
/** The strict wire shape of one event (exact keys, closed sets, bounds), as a frozen copy, or null. */
export function parseRunnerTelemetryEvent(value: unknown): RunnerTelemetryEvent | null {
  if (!plainRecord(value) || !member<RunnerTelemetryEventType>(EVENT_TYPES, value.type)) return null;
  switch (value.type) {
    case "cli_error": {
      if (!exactRecord(value, RUNNER_TELEMETRY_CLI_ERROR_KEYS) || !validTs(value.ts) || !member<RunnerTelemetryErrorCode>(CODES, value.code)
        || !member<RunnerTelemetryErrorClass>(CLASSES, value.errorClass) || !boundedInteger(value.count, 1, RUNNER_TELEMETRY_MAX_ERROR_COUNT)
        || !Array.isArray(value.frames) || value.frames.length > RUNNER_TELEMETRY_MAX_FRAMES) return null;
      const frames: unknown[] = value.frames;
      if (!frames.every(isRunnerTelemetryFrame)) return null;
      return Object.freeze({ type: "cli_error" as const, ts: value.ts, code: value.code, errorClass: value.errorClass,
        frames: Object.freeze([...frames] as string[]), count: value.count });
    }
    case "cli_command":
      if (!exactRecord(value, RUNNER_TELEMETRY_CLI_COMMAND_KEYS) || !validTs(value.ts) || !member<RunnerTelemetryCommand>(COMMANDS, value.command)
        || !member<RunnerTelemetryCommandOutcome>(OUTCOMES, value.outcome) || !member<RunnerTelemetryDurationBucket>(BUCKETS, value.durationBucket)) return null;
      return Object.freeze({ type: "cli_command" as const, ts: value.ts, command: value.command, outcome: value.outcome, durationBucket: value.durationBucket });
    case "runner_lifecycle":
      if (!exactRecord(value, RUNNER_TELEMETRY_LIFECYCLE_KEYS) || !validTs(value.ts) || !member<RunnerTelemetryLifecycleKind>(KINDS, value.kind)) return null;
      return Object.freeze({ type: "runner_lifecycle" as const, ts: value.ts, kind: value.kind });
    case "runner_rpc_summary": {
      if (!exactRecord(value, RUNNER_TELEMETRY_RPC_SUMMARY_KEYS) || !validTs(value.ts)
        || !boundedInteger(value.executionSignCurveUnknown, 0, RUNNER_TELEMETRY_MAX_COUNTER)
        || !boundedInteger(value.dcaSignCurveUnknown, 0, RUNNER_TELEMETRY_MAX_COUNTER)) return null;
      const witnessRateLimited = parseLaneCounts(value.witnessRateLimited);
      const witnessBudgetOnly = parseLaneCounts(value.witnessBudgetOnly);
      if (!witnessRateLimited || !witnessBudgetOnly) return null;
      return Object.freeze({ type: "runner_rpc_summary" as const, ts: value.ts, witnessRateLimited, witnessBudgetOnly,
        executionSignCurveUnknown: value.executionSignCurveUnknown, dcaSignCurveUnknown: value.dcaSignCurveUnknown });
    }
    default:
      return null;
  }
}
function parseEnvironment(value: Record<string, unknown>): RunnerTelemetryEnvironment | null {
  const version = (candidate: unknown): candidate is string => candidate === "other"
    || (typeof candidate === "string" && RUNNER_TELEMETRY_VERSION_PATTERN.test(candidate));
  const node = typeof value.node === "string" && (value.node === "other" || runnerTelemetryNodeMajor(`${value.node}.0.0`) === value.node);
  if (!version(value.cliVersion) || !version(value.sdkVersion) || !node || !member<RunnerTelemetryOs>(OS, value.os)
    || !member<RunnerTelemetryArch>(ARCH, value.arch)) return null;
  return Object.freeze({ cliVersion: value.cliVersion, sdkVersion: value.sdkVersion, node: value.node as string, os: value.os, arch: value.arch });
}
/** The strict wire shape of one batch (1..50 events, every event valid), as a frozen copy, or null. */
export function parseRunnerTelemetryBatch(value: unknown): RunnerTelemetryBatch | null {
  if (!exactRecord(value, RUNNER_TELEMETRY_BATCH_KEYS) || value.schemaVersion !== RUNNER_TELEMETRY_SCHEMA_VERSION || !Array.isArray(value.events)
    || value.events.length < 1 || value.events.length > RUNNER_TELEMETRY_MAX_EVENTS) return null;
  const environment = parseEnvironment(value);
  if (!environment) return null;
  const events: RunnerTelemetryEvent[] = [];
  for (const candidate of value.events as unknown[]) {
    const event = parseRunnerTelemetryEvent(candidate);
    if (!event) return null;
    events.push(event);
  }
  return Object.freeze({ schemaVersion: RUNNER_TELEMETRY_SCHEMA_VERSION, ...environment, events: Object.freeze(events) });
}
/** A request body: at most 8 KiB of UTF-8, JSON, then the strict batch shape; null otherwise. */
export function parseRunnerTelemetryBody(body: string): RunnerTelemetryBatch | null {
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > RUNNER_TELEMETRY_MAX_BODY_BYTES) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return null; }
  return parseRunnerTelemetryBatch(parsed);
}
/**
 * Packs events, in order, into one body of at most 50 events and 8 KiB. Inputs that fail the contract are dropped and counted; the
 * first event that does not fit and everything after it is returned in `deferred`. Pure: no clock, file or network.
 */
export function buildRunnerTelemetryBatch(environment: RunnerTelemetryEnvironment, events: readonly unknown[]): RunnerTelemetryBuiltBatch {
  const envelope = { schemaVersion: RUNNER_TELEMETRY_SCHEMA_VERSION, cliVersion: environment.cliVersion, sdkVersion: environment.sdkVersion,
    node: environment.node, os: environment.os, arch: environment.arch };
  const checkedEnvironment = parseEnvironment(envelope);
  const valid: RunnerTelemetryEvent[] = [];
  let dropped = 0;
  for (const candidate of events) {
    const event = parseRunnerTelemetryEvent(candidate);
    if (event) valid.push(event); else dropped += 1;
  }
  if (!checkedEnvironment) return Object.freeze({ batch: null, body: null, bytes: 0, deferred: Object.freeze([]), dropped: dropped + valid.length });
  const included: RunnerTelemetryEvent[] = [];
  let bytes = Buffer.byteLength(JSON.stringify({ ...envelope, events: [] }), "utf8");
  let index = 0;
  for (; index < valid.length && included.length < RUNNER_TELEMETRY_MAX_EVENTS; index += 1) {
    const size = Buffer.byteLength(JSON.stringify(valid[index]), "utf8") + (included.length > 0 ? 1 : 0);
    if (bytes + size > RUNNER_TELEMETRY_MAX_BODY_BYTES) {
      if (included.length > 0) break;
      dropped += 1;
      continue;
    }
    bytes += size;
    included.push(valid[index]);
  }
  const deferred = Object.freeze(valid.slice(index));
  if (included.length === 0) return Object.freeze({ batch: null, body: null, bytes: 0, deferred, dropped });
  const batch: RunnerTelemetryBatch = Object.freeze({ ...envelope, events: Object.freeze(included) });
  const body = JSON.stringify(batch);
  return Object.freeze({ batch, body, bytes: Buffer.byteLength(body, "utf8"), deferred, dropped });
}
