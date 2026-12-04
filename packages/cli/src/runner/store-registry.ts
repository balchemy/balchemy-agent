import { createHash } from "node:crypto";
import { decisionOutboxFiles } from "./private-decision-outbox.js";
import { privateDcaStoreFiles } from "./private-dca-store.js";
import { privateAdhocStoreFiles } from "./private-adhoc-store.js";
import { privateChatPlanFiles } from "./private-chat-plans.js";
import { privateChatExitFiles, privateChatExitMarkFiles } from "./private-chat-exits.js";
import { privateExecutionIntentFiles } from "./private-execution-intents.js";
import { PRIVATE_BRAIN_INITIALIZED_FILE, PRIVATE_BRAIN_SNAPSHOT_FILE } from "./private-brain-store.js";
import { PRIVATE_INTENT_FILE, PRIVATE_INTENT_MARKER } from "./private-intent-service.js";
import { PRIVATE_MODEL_VAULT_FILE, PRIVATE_MODEL_VAULT_MARKER } from "./private-model-vault.js";
import { privateOwnerApprovalFiles } from "./private-owner-approvals.js";
import { privateOwnerPinFiles } from "./private-owner-pin.js";
import { privateAuthorityMarkFiles, privateAuthoritySealFiles } from "./private-authority-seal.js";
import { privateGuardrailsFiles } from "./private-guardrails.js";
import { privateKernelDayLossFiles } from "./private-kernel-limits.js";
import { privateLaunchpadFiles } from "./private-launchpads.js";
import { privateModelBudgetFiles } from "./private-model-budget.js";
import { privatePositionFiles } from "./private-positions.js";
import { PRIVATE_RULE_INITIALIZED_FILE, PRIVATE_RULE_SNAPSHOT_FILE } from "./private-rule-store.js";
import { privateSolanaRpcFiles } from "./private-solana-rpc-settings.js";
import { privateSpendFiles } from "./private-spend-ledger.js";
import { privateSubmissionFiles } from "./private-submission-journal.js";
import { tradingBindingFiles } from "./private-trading-binding.js";
import { tradingWalletFiles } from "./private-trading-keystore.js";
import { BRAIN_ARCHIVE_PREFIX, WORKING_ARCHIVE_PREFIX } from "./private-working-archive.js";
import { PRIVATE_WORKING_SET_FILE, PRIVATE_WORKING_SET_MARKER } from "./private-working-set.js";

/** The registry of every JSON snapshot store the runner writes into its folder (owner canary, 26 Nov 2026: launchpads and the model budget
 * were missing from `runner recover`'s inventory, which then refused a power-loss folder forever).
 * - `runner recover` (lifecycle.ts runnerData) accepts exactly the names built here.
 * - OwnedJsonSnapshot, the one writer behind every store listed here (PrivateAgentRecords and the archive included), REFUSES to open a
 *   snapshot/marker pair this registry does not name (`isRegisteredSnapshotStore`). A new store added without being listed here fails on its
 *   first use in any test, not on a user's machine after a crash.
 * Not covered here, hand-listed in lifecycle.ts recoveryInventory and proven by the end-to-end recovery spec: the coordination files
 * (locks, local profile, daemon metadata, socket, control state and marker, pairing artifacts) and the private model vault's own writer.
 *
 * The lists are functions: OwnedJsonSnapshot imports this module and the store modules import OwnedJsonSnapshot, so nothing here may read
 * an import at module load. */

/** Per-agent stores named by sha256(agentId): snapshot, marker and the commit temporary (`.<snapshot>-<uuid>.tmp`). */
export function perAgentStoreFiles(): ReadonlyArray<(agentId: string) => { snapshotFile: string; markerFile: string }> {
  return [
    privateSubmissionFiles, privateSpendFiles, privatePositionFiles, tradingWalletFiles, tradingBindingFiles, privateSolanaRpcFiles,
    privateOwnerApprovalFiles, decisionOutboxFiles, privateExecutionIntentFiles, privateDcaStoreFiles, privateOwnerPinFiles, privateAuthoritySealFiles,
    privateAuthorityMarkFiles, privateGuardrailsFiles, privateLaunchpadFiles, privateModelBudgetFiles,
    // Agent language layer L5 (D-20261129-31): the chat plan store.
    privateChatPlanFiles,
    // Stage K (D-20261202-02): the daily loss stop's day record, written only while the agent's limits carry `dailyLoss`.
    privateKernelDayLossFiles,
    // Agent language layer L7 (D-20261202-16): the one-off buy records, read whatever the switches (D-20261202-06).
    privateAdhocStoreFiles,
    // Agent language layer L8 (D-20261202-16): the standing chat exits, read whatever the switches (D-20261202-06).
    privateChatExitFiles,
    // Review B2 (D-20261203-16): the chat exit mark (the anti-rollback anchor naming the current seal), written by every proven chat exit
    // write of this reader release on; listed here so `runner recover` of this release accepts a folder a later release wrote.
    privateChatExitMarkFiles,
  ];
}

/** Fixed-name snapshot stores: [snapshot file, marker file]. */
export function fixedStoreFiles(): ReadonlyArray<readonly [string, string]> {
  return [
    [PRIVATE_RULE_SNAPSHOT_FILE, PRIVATE_RULE_INITIALIZED_FILE], [PRIVATE_BRAIN_SNAPSHOT_FILE, PRIVATE_BRAIN_INITIALIZED_FILE],
    [PRIVATE_WORKING_SET_FILE, PRIVATE_WORKING_SET_MARKER], [PRIVATE_INTENT_FILE, PRIVATE_INTENT_MARKER],
  ];
}

/** The model vault (its own writer; its temporary is `.private-model-<uuid>.tmp`, not the snapshot-based one). */
export function modelVaultStoreFiles(): readonly [string, string] { return [PRIVATE_MODEL_VAULT_FILE, PRIVATE_MODEL_VAULT_MARKER]; }

/** Archive segments: `<prefix><endSequence>-<sha256>.json|.mark`. */
export function archiveStorePrefixes(): readonly string[] { return [WORKING_ARCHIVE_PREFIX, BRAIN_ARCHIVE_PREFIX]; }

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const HEX64_PATTERN = "[0-9a-f]{64}";
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

interface StoreNamePattern { snapshot: RegExp; marker: RegExp; temporary: RegExp }
export class StoreRegistryError extends Error {
  constructor() { super("Store registry naming is not understood"); this.name = "StoreRegistryError"; }
}
interface Built { snapshotStores: readonly StoreNamePattern[]; vault: readonly RegExp[] }
let memo: Built | undefined;
function built(): Built {
  if (memo) return memo;
  const probe = "recovery-inventory-probe";
  const hash = createHash("sha256").update(probe, "utf8").digest("hex");
  const exact = (name: string): RegExp => new RegExp(`^${literal(name)}$`);
  const temporary = (snapshot: string): RegExp => new RegExp(`^\\.${snapshot}-${UUID_PATTERN}\\.tmp$`);
  const snapshotStores: StoreNamePattern[] = [];
  for (const files of perAgentStoreFiles()) {
    const { snapshotFile, markerFile } = files(probe);
    // The agent hash must appear exactly once in each name; anything else is a naming change this registry does not know (fail closed).
    const agent = (name: string): string => {
      if (name.split(hash).length !== 2) throw new StoreRegistryError();
      return literal(name).replace(hash, HEX64_PATTERN);
    };
    snapshotStores.push({ snapshot: new RegExp(`^${agent(snapshotFile)}$`), marker: new RegExp(`^${agent(markerFile)}$`), temporary: temporary(agent(snapshotFile)) });
  }
  for (const [snapshot, marker] of fixedStoreFiles()) snapshotStores.push({ snapshot: exact(snapshot), marker: exact(marker), temporary: temporary(literal(snapshot)) });
  for (const prefix of archiveStorePrefixes()) {
    const segment = `${literal(prefix)}[1-9][0-9]{0,15}-${HEX64_PATTERN}`;
    snapshotStores.push({ snapshot: new RegExp(`^${segment}\\.json$`), marker: new RegExp(`^${segment}\\.mark$`), temporary: temporary(`${segment}\\.json`) });
  }
  const [vault, vaultMarker] = modelVaultStoreFiles();
  memo = { snapshotStores: Object.freeze(snapshotStores), vault: Object.freeze([exact(vault), exact(vaultMarker), new RegExp(`^\\.private-model-${UUID_PATTERN}\\.tmp$`)]) };
  return memo;
}

/** Every file name `runner recover` accepts as runner data: snapshot, marker and commit temporary of each store, and the model vault's.
 * Throws StoreRegistryError for a naming it does not understand. */
export function recoveryDataNames(): readonly RegExp[] {
  const { snapshotStores, vault } = built();
  return Object.freeze([...snapshotStores.flatMap((store) => [store.snapshot, store.marker, store.temporary]), ...vault]);
}

/** True only when one registered store names exactly this snapshot file together with this marker file. */
export function isRegisteredSnapshotStore(snapshotFile: string, markerFile: string): boolean {
  try { return built().snapshotStores.some((store) => store.snapshot.test(snapshotFile) && store.marker.test(markerFile)); }
  catch { return false; }
}
