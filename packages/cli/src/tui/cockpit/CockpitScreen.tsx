/** The cockpit chat screen: the conversation on the left, capital, positions, AI spend and mode on the right, and one card at a time
 * above the input. Ctrl+Q (or Ctrl+C) leaves after one confirmation (0.13.0 U1, the same from the chat, a card and an overlay; a second
 * Ctrl+Q or Ctrl+C leaves at once). Text that looks like a secret is stopped here and never reaches the model (and is cleared from the
 * prompt). Any other refused message (the agent still answering, an unknown command) stays on the prompt; only a taken message clears it.
 * A1 render (KOKPIT-SPEC §2, §3, §5): a header strip (wordmark, agent, and at 60-95 columns the status strip), a rule, the conversation
 * with a fixed label gutter (You / Agent / Balchemy / HH:MM, conversation.ts), the card or its chip, a notice row, a rule, the input
 * (wrapping to at most 4 rows) and one hints row. At 96 columns and wider a side panel with a left border shows the mode block (never
 * cut), notices, positions, wallet, activity and the AI model, each fact "as of HH:MM" after a failed read and "not readable" after
 * three (cockpit-panel.ts). Every mode change also writes a record row. Untrusted text is sanitised at this boundary (safe-text.ts).
 * Colour only reinforces labels and marks (theme.ts) and is off with NO_COLOR.
 * A1 one screen: Ctrl+E (or /card, or a risk-raising command) asks the flow to run the card; the screen stays mounted and the card is
 * drawn here from the card host (card-host.ts), between the conversation and the input. While it is open it owns every key but Ctrl+C and
 * Ctrl+Q. Esc on a command's card returns to the chat and leaves the line "Next: <what is waiting>. Press Ctrl+E to continue."; Ctrl+E
 * opens it again. U1: the setup card pauses instead (Esc at its first question, or Ctrl+E): its chip names the question it waits at, and
 * a message that is only a value for it is answered here, never sent to the model. No card path leaves the screen.
 * K5b: slash commands are parsed ONLY from the line typed into the input here (the Enter key), never from a model reply or a feed
 * line. Risk-lowering commands act at once; risk-raising ones open a code-built card with the command's own typed confirmation
 * (cockpit-commands.ts). Ctrl+S opens the settings, Ctrl+N the agents, `?` the help; PgUp/PgDn scroll. */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Box, Text, useInput, useStdout, type Key } from "ink";
import { applyPromptEditorInput, isTranscriptPageDownInput, isTranscriptPageUpInput, type PromptEditorState } from "../prompt-editor.js";
import { displayWidth, sliceToWidth, wrapText } from "../text-layout.js";
import type { CardHost, CardHostSnapshot } from "./card-host.js";
import { CardFrame, cardChipRow, cardFrameRows, cardIdleRow, cardLook, cardOfflineRow, cardQrRows, LEAVE_SETUP_STATE, leaveKey, leaveRows, type LeaveView } from "./card-view.js";
import { SETUP_ANSWER_IN_CHAT, setupLooksLikeAnswer, setupPausedChip, type SetupPausedView } from "../../cockpit/cockpit-setup-draft.js";
import { guideIdForQuestion, guideReply } from "../../cockpit/cockpit-guide.js";
import { COCKPIT_CHAT_RECHECK_MS, COCKPIT_SETUP_REST_TEXT, cockpitChatNotice, cockpitChatRefusal, cockpitChatRereads, cockpitOpeningMessage, cockpitSetupMessage } from "../../cockpit/cockpit-chat.js";
import { setupCodeReply, setupOpeningText, setupStepFirstQuestion, type SetupModeWord } from "../../runner/setup-guide.js";
import { cockpitLayout, conversationRows, formatClock, headerRow, promptRows, type ConversationEntry, type ConversationRow } from "./conversation.js";
import { safeText } from "./safe-text.js";
import { processCockpitTheme, type CockpitRecordMark, type CockpitTheme } from "./theme.js";
import { TerminalError } from "../../errors.js";
import { requestPrivateBrain, type PrivateBrainTarget } from "../../runner/private-brain-client.js";
import { PrivateChatSession, type PrivateBrainTransport } from "../../runner/private-brain-ui.js";
import { splitSetupCard } from "../../runner/private-setup-card.js";
import { privateSecretKind, privateSecretRefusal } from "../../runner/private-secret-guard.js";
import { setupDisplayChecklist, setupFlowChecklist, setupReadIndex, type SetupStepState } from "../../runner/setup-state.js";
import type { PrivatePositionView } from "../../runner/private-position-protocol.js";
import type { PrivateLaunchpadView } from "../../runner/private-launchpads.js";
import { cardLabel, parseCockpitCard, type CockpitCard } from "../../cockpit/cockpit-cards.js";
import type { CockpitChatExit } from "../../cockpit/cockpit-flow.js";
import { applyCockpitSetting, classifySources, cockpitHelpLines, cockpitLanguageNote, cockpitUnbreakableSummary, COCKPIT_LANGUAGES, COCKPIT_SETTINGS, nextCockpitLanguage,
  parseSlashCommand, runCockpitCommand, unavailableCommandDeps, type CockpitAgentRow, type CockpitCommandDeps, type CockpitCommandOutcome,
  type CockpitCommandState, type CockpitLanguage } from "../../cockpit/cockpit-commands.js";
import { COCKPIT_UNREADABLE_AFTER, cockpitModeKey, cockpitModelFacts, cockpitModeRecord, cockpitModeView, cockpitPanelFit, cockpitPanelRows, cockpitStatusStrip,
  factFreshness, observeFact, seedFact, skipFact, type CockpitCounters, type CockpitFact, type CockpitFactState, type CockpitSourceCount, type CockpitFreshness, type CockpitMode,
  type CockpitPanelFacts } from "../../cockpit/cockpit-panel.js";
import { formatPrivateModelUsd } from "../../runner/private-model-prices.js";

/** Facts for the side panel and the next-step card, all read by code (never by the model). */
export interface CockpitSide {
  checklist: readonly SetupStepState[];
  /** U5 (spec 7.1): Balchemy's Solana connection is ready; absent: not read (no wallet address yet). */
  connection?: boolean;
  /** Conformance review 17: why the connection is not ready (one closed line), only while it is not. */
  connectionReason?: string;
  nextCard?: CockpitCard;
  walletAddress?: string;
  /** Already formatted with its unit, such as "0.5 SOL". */
  balanceSol?: string;
  armed?: boolean;
  /** Phase 1: the runner's keep-awake, one short line (private-keep-awake.ts cockpitKeepAwakeLine). */
  keepAwake?: string;
  /** K5b: the agent's mode (shadow, armed, armed with new buys paused, paused, stopped). Without it the panel says CHECKING (never
   * SHADOW), and OFFLINE once three reads in a row came back without it. */
  mode?: CockpitMode;
  /** K5b: positions (open and recently closed) for the realized PnL. */
  positions?: readonly PrivatePositionView[];
  /** K5b: today's AI spend against the daily budget. */
  budget?: { spentMicroUsd: number; limitMicroUsd: number };
  /** K5b: signals checked, recent decisions and trades. */
  counters?: CockpitCounters;
  /** U4 (spec 7.2): per source, the last 10 minutes (the feed's watch counter). */
  sources?: readonly CockpitSourceCount[];
  /** Why buys or DCA adds wait (cockpitExecutionNotes). */
  notes?: readonly string[];
  /** A2 T7: the effective guardrails and their usage, only in guardrails mode (absent: legacy, nothing about them is drawn). */
  guardrails?: CockpitPanelFacts["guardrails"];
  /** F18/F21: the saved revisions a chat proposal is checked against (absent field: unreadable now). A proposal whose revision changed
   * since it arrived (saved by its card, or by a command outside the cockpit) is dropped. */
  revisions?: CockpitRevisions;
  /** Review F-03: the first setup is still open (cockpit-cards.ts readFirstSetupOpen: rules, spend limits and buy size not all saved). It
   * keeps the SETUP mode word and the proposal gate after a batch save that stopped part way. Absent (unreadable now): the screen keeps the
   * last value it read; never read: judged by the setup card alone. */
  setupOpen?: boolean;
}
export interface CockpitRevisions { rules?: string; limits?: string; sizing?: string }
/** The saved revision a proposal card was made against. */
function revisionKey(card: CockpitCard): keyof CockpitRevisions | undefined {
  return card.kind === "rules_review" ? "rules" : card.kind === "limits_review" ? "limits" : card.kind === "sizing" ? "sizing" : undefined;
}
/** True when the revision the proposal was made against has changed since (both readings known). */
export function cockpitProposalStale(card: CockpitCard, basis: CockpitRevisions, now: CockpitRevisions | undefined): boolean {
  const key = revisionKey(card);
  if (!key || !now) return false;
  const before = basis[key], after = now[key];
  return before !== undefined && after !== undefined && before !== after;
}
function sameCard(a: CockpitCard, b: CockpitCard): boolean { return JSON.stringify(a) === JSON.stringify(b); }
/** `fallback`: the revisions last read before the proposal arrived, used as its basis only when a card closes before a fresh read did. */
interface Proposal { card: CockpitCard; basis?: CockpitRevisions; fallback?: CockpitRevisions; seq: number }
/** A line the cockpit adds to the conversation itself: the agent's narrated activity (decisions, trades), never model text.
 * `mark`: its record mark (cockpit-feed.ts, from closed states only); without one it is a routine check. */
export interface CockpitFeedLine { id: string; text: string; mark?: CockpitRecordMark;
  /** Cockpit UX S5 A: the plain reason of a routine "checked, no buy" line (U4: the feed counts such lines in its watch lines). */
  noBuy?: string;
  /** S5 A: the line replaces the row of the same id in place (U4: a source's watch line, and its closed form) instead of being added once. */
  update?: true }
/** The conversation kept by the cockpit across agent switches. `at` (ms) is the time of a record row; `mark` its record mark. */
export interface CockpitMemory {
  entries: Array<{ key: string; who: "you" | "agent" | "note" | "feed"; text: string; at?: number; mark?: CockpitRecordMark }>; seen: Set<string>;
  /** K5b: the reply language chosen with /lang or in the settings. */
  language?: CockpitLanguage;
  /** A1: the last mode shown (its key) and whether it could trade; the baseline for the next mode-change record row. */
  mode?: { key: string; trading: boolean };
}
export interface CockpitScreenProps {
  target: PrivateBrainTarget;
  transport?: PrivateBrainTransport;
  initial: CockpitSide;
  /** Re-reads the side facts; called every few seconds while the screen is open. */
  readSide?(): Promise<CockpitSide>;
  /** New narrated lines since the last call (read-only polling of decisions, trades and positions). U4 (spec 5.2): `tail` is the id of the
   * conversation's last row when it is a feed row, else null; a watch line that is no longer last is closed by the feed. */
  readFeed?(tail?: string | null): Promise<readonly CockpitFeedLine[]>;
  /** K5b: what the slash commands, the settings and the overlays read and do (production: cockpit-runtime.ts). */
  commands?: CockpitCommandDeps;
  refreshMs?: number;
  /** A message the screen sends once when it opens (the setup handover), as the owner's own words. */
  opening?: string;
  /** Cockpit UX T4: the card the screen opens by itself once when it mounts (the first setup's one setup card), so no Ctrl+E is needed.
   * While it is the next card, no chat proposal opens a card or outranks it. */
  autoCard?: CockpitCard;
  memory?: CockpitMemory;
  /** A1: the in-screen card host (cockpit-terminal.tsx). Its open card owns the input; its `Balchemy` rows join the conversation. */
  host?: CardHost;
  /** Called for every exit. A `card` exit keeps this screen mounted (the flow runs the card in it); the others end this chat. */
  onExit(exit: CockpitChatExit): void;
  /** U1: the confirmed leave while a card runs (the flow is inside the card, not waiting for an exit): stops every card, restores the
   * terminal and ends balchemy as an interrupt would. Absent: the `quit` exit. */
  onQuit?(): void;
  /** U1: the setup card paused at a question (its draft kept in memory); undefined: none. */
  setupPaused?(): SetupPausedView | undefined;
  /** U3: the mode the owner chose on the setup card (the setup line's mode word); absent: `mode not chosen`. Never a draft answer. */
  setupMode?(): SetupModeWord;
  /** A1 test seams: the palette (default: from the environment), the clock (ms) and the HH:MM formatter. */
  theme?: CockpitTheme;
  now?(): number;
  clock?(ms: number): string;
}
const NO_HOST: CardHostSnapshot = Object.freeze({ rows: [], closed: 0, escaped: false });
const noHostSubscribe = (): (() => void) => () => {};
const noHostSnapshot = (): CardHostSnapshot => NO_HOST;
type Entry = ConversationEntry;
/** The facts tracked for freshness ("as of HH:MM" after a failed read, "not readable" after three). */
interface Tracked {
  mode: CockpitFactState<CockpitMode>; balance: CockpitFactState<string>; positions: CockpitFactState<readonly PrivatePositionView[]>;
  budget: CockpitFactState<{ spentMicroUsd: number; limitMicroUsd: number }>; counters: CockpitFactState<CockpitCounters>;
}
function seedTracked(side: CockpitSide, now: number): Tracked {
  return { mode: seedFact(side.mode, now), balance: seedFact(side.balanceSol, now), positions: seedFact(side.positions, now),
    budget: seedFact(side.budget, now), counters: seedFact(side.counters, now) };
}
/** One read of the side facts (undefined: the read failed, or was still running when the next one was due). */
function observeTracked(tracked: Tracked, side: CockpitSide | undefined, now: number): Tracked {
  return { mode: observeFact(tracked.mode, side?.mode, now), balance: observeFact(tracked.balance, side?.balanceSol, now),
    positions: observeFact(tracked.positions, side?.positions, now), budget: observeFact(tracked.budget, side?.budget, now),
    counters: observeFact(tracked.counters, side?.counters, now) };
}
/** A read still running when the next is due: "as of" at most, never "not readable" or OFFLINE (cockpit-panel.ts skipFact). */
function skipTracked(tracked: Tracked): Tracked {
  return { mode: skipFact(tracked.mode), balance: skipFact(tracked.balance), positions: skipFact(tracked.positions), budget: skipFact(tracked.budget),
    counters: skipFact(tracked.counters) };
}
/** Fits key hints into one row, dropping from the end. */
function fitHints(items: readonly string[], width: number): string {
  const keep = [...items];
  while (keep.length > 1 && displayWidth(` ${keep.join(" · ")}`) > width) keep.pop();
  return sliceToWidth(` ${keep.join(" · ")}`, width);
}
type Overlay =
  | { kind: "help"; offset: number }
  | { kind: "settings"; index: number; editing?: string; values: Record<string, string> }
  | { kind: "agents"; index: number; rows: CockpitAgentRow[] }
  | { kind: "signals"; index: number; view?: PrivateLaunchpadView; selected: string[]; review: boolean };
const EMPTY: PromptEditorState = { value: "", cursorIndex: 0 };

/** The reply text a job produced, without the status line the shared view adds. */
function replyText(text: string): string { return text.replace(/^State: completed\n/, ""); }
/** A typed overlay value: digits, dots and dollar signs only (anything else is dropped), at most 12 characters. */
function overlayValue(current: string, value: string, key: { backspace?: boolean; delete?: boolean }): string {
  if (key.backspace || key.delete) return current.slice(0, -1);
  return (current + value.replace(/[^0-9.$]/g, "")).slice(0, 12);
}

export function CockpitScreen(props: CockpitScreenProps): React.ReactElement {
  const { target, transport = requestPrivateBrain, onExit, host } = props;
  const { stdout } = useStdout();
  const theme = useMemo(() => props.theme ?? processCockpitTheme(), [props.theme]);
  const now = props.now ?? Date.now, clock = props.clock ?? formatClock;
  const hosted = useSyncExternalStore(host?.subscribe ?? noHostSubscribe, host?.snapshot ?? noHostSnapshot, host?.snapshot ?? noHostSnapshot);
  // The newest host row when this chat mounted: an untagged row older than that belongs to no chat on screen.
  const hostMark = useRef(hosted.rows.reduce((max, row) => Math.max(max, row.id), 0));
  const [size, setSize] = useState({ width: stdout.columns || 100, height: stdout.rows || 30 });
  // F15: an invalid reply is tried once more as a new job (the same daily AI budget), then shown as a clear failure.
  const session = useMemo(() => new PrivateChatSession(target, { transport, retryInvalidOnce: true }), [target, transport]);
  const chat = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [side, setSide] = useState<CockpitSide>(props.initial);
  const [tracked, setTracked] = useState<Tracked>(() => seedTracked(props.initial, now()));
  const [entries, setEntriesState] = useState<Entry[]>(() => [...(props.memory?.entries ?? [])]);
  // 0.13.0 U4 (spec 5.2): the latest rows, so the feed read can be told whether its watch line is still the last row.
  const entriesRef = useRef<Entry[]>(entries);
  const setEntries = (change: (current: Entry[]) => Entry[]) => setEntriesState((current) => {
    const next = change(current); entriesRef.current = next; if (props.memory) props.memory.entries = next.slice(-500); return next;
  });
  const [input, setInput] = useState<PromptEditorState>(EMPTY);
  const [notice, setNotice] = useState("");
  const [proposalState, setProposalState] = useState<Proposal>();
  const proposalRef = useRef<Proposal | undefined>(undefined);
  const setProposalNow = (next: Proposal | undefined) => { proposalRef.current = next; setProposalState(next); };
  const proposal = proposalState?.card;
  /** Side reads started so far: a proposal's basis is taken only from a read that started after it arrived. */
  const readSeq = useRef(0);
  const tickRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const sideRef = useRef(side);
  sideRef.current = side;
  /** T4: whether the first setup is open (the setup card is next): the autoCard at mount, then each side read that named a next card. */
  const firstSetup = useRef(props.autoCard?.kind === "setup");
  if (side.nextCard) firstSetup.current = side.nextCard.kind === "setup";
  // Review F-03: the last readable "first setup open" fact; one failed read neither shows SETUP nor drops a proposal.
  const setupKnown = useRef<boolean | undefined>(undefined);
  if (side.setupOpen !== undefined) setupKnown.current = side.setupOpen;
  const [overlay, setOverlayState] = useState<Overlay>();
  const [scroll, setScroll] = useState(0);
  const commands = useMemo(() => props.commands ?? unavailableCommandDeps(target.agentId), [props.commands, target.agentId]);
  const commandState = useRef<CockpitCommandState>({ language: props.memory?.language ?? "auto" });
  const seen = useRef(props.memory?.seen ?? new Set<string>()), opened = useRef(false), ticking = useRef(false), working = useRef(false);
  const overlayRef = useRef<Overlay | undefined>(undefined);
  /** U1: what the leave confirmation says, from the last render. */
  const leaveFacts = useRef<Omit<LeaveView, "typed">>({ state: LEAVE_SETUP_STATE, runner: true, dropped: false });
  /** U3: the setup step the card showed last (its title rule), and the step whose opening request is being answered. */
  const lastStep = useRef<number | undefined>(undefined), explaining = useRef<number | undefined>(undefined);
  if (hosted.card?.meta.step !== undefined) lastStep.current = hosted.card.meta.step;
  /** The conversation's visible rows at the last render (one PgUp/PgDn page). */
  const bodyRowsRef = useRef(10), maxOffsetRef = useRef(0);
  /** A1: the card the owner opened last, and the one left with Esc (its chip stays until Ctrl+E opens it again). */
  const requested = useRef<CockpitCard | undefined>(undefined);
  const [waiting, setWaiting] = useState<CockpitCard>();
  /** U1: the leave confirmation (Ctrl+Q or Ctrl+C) is open; it takes every key. */
  const [leaving, setLeavingState] = useState<LeaveView>();
  const leavingRef = useRef<LeaveView | undefined>(undefined);
  const setLeaving = (next: LeaveView | undefined) => { leavingRef.current = next; setLeavingState(next); };
  const setOverlay = (next: Overlay | undefined) => { overlayRef.current = next; setOverlayState(next); };
  /** No exit closes this screen: a card runs inside it (the card host draws it), and the terminal ends the others. */
  const leave = (value: CockpitChatExit) => {
    if (value.kind === "card") { requested.current = value.card; setWaiting(undefined); }
    onExit(value);
  };
  const note = (...text: string[]) => setEntries((current) => [...current, ...text.map((line, index) => ({ key: `note:${current.length + index}:${Date.now()}`, who: "note" as const, text: line }))]);

  useEffect(() => {
    const resize = () => setSize({ width: stdout.columns || 100, height: stdout.rows || 30 }); stdout.on("resize", resize);
    void session.connect();
    let alive = true;
    const tick = async () => {
      // One refresh at a time: a slow read (Hub, the owner's RPC) never overlaps the next or lands out of order. A read still running
      // when the next is due counts as a missed read, so a hung read shows "as of HH:MM" instead of looking current.
      if (ticking.current) { if (props.readSide) setTracked(skipTracked); return; }
      ticking.current = true;
      try { await refresh(); } finally { ticking.current = false; }
    };
    const refresh = async () => {
      if (props.readSide) {
        const started = ++readSeq.current;
        let next: CockpitSide | undefined;
        try { next = await props.readSide(); } catch { next = undefined; /* keep the last facts; the read counts as missed */ }
        if (alive) { if (next) { setSide(next); reconcile(next.revisions, started); } const read = next; setTracked((current) => observeTracked(current, read, now())); }
      }
      if (props.readFeed) {
        try {
          const last = entriesRef.current.at(-1);
          const lines = await props.readFeed(last?.who === "feed" && last.key.startsWith("feed:") ? last.key.slice(5) : null);
          if (alive && lines.length) setEntries((current) => {
            const next = [...current];
            for (const line of lines) {
              const key = `feed:${line.id}`;
              // S5 A: the rolling checks summary is updated in place (its row keeps its place; a new group starts a new row).
              const at = line.update ? next.findIndex((entry) => entry.key === key) : -1;
              if (at >= 0) { next[at] = { ...next[at]!, text: line.text }; continue; }
              if (seen.current.has(key)) continue;
              seen.current.add(key);
              next.push({ key, who: "feed" as const, text: line.text, at: now(), ...(line.mark ? { mark: line.mark } : {}) });
            }
            return next;
          });
        } catch { /* the feed is best effort and read-only */ }
      }
    };
    const timer = setInterval(() => { void tick(); }, props.refreshMs ?? 5000);
    tickRef.current = tick;
    void tick();
    return () => { alive = false; tickRef.current = undefined; clearInterval(timer); stdout.off("resize", resize); session.detach(); };
  }, [session, stdout]);
  /** F18/F21: the first side read that started after a proposal arrived is its basis; any later read whose revision differs drops it (and
   * its chip), whether its own card saved it or a command outside the cockpit (runner rules ... edit) changed that setting. */
  const reconcile = (revisions: CockpitRevisions | undefined, started: number) => {
    const current = proposalRef.current;
    if (!current || !revisions) return;
    if (!current.basis) { if (started > current.seq) setProposalNow({ ...current, basis: revisions }); return; }
    if (!cockpitProposalStale(current.card, current.basis, revisions)) return;
    setProposalNow(undefined);
    setWaiting((waitingCard) => (waitingCard && sameCard(waitingCard, current.card) ? undefined : waitingCard));
  };

  // Completed replies join the conversation once; a valid card line becomes the proposal card. Reply text is never parsed for commands.
  useEffect(() => {
    for (const reply of chat.replies) {
      if (seen.current.has(reply.jobId)) continue;
      seen.current.add(reply.jobId);
      const { text, card } = splitSetupCard(replyText(reply.text));
      // Conformance review 11 (spec 2.8, 3.5, A-36): a first-setup reply the runner's code built (exactly one of its closed texts) is drawn
      // as Balchemy's, never as the agent's.
      setEntries((current) => [...current, { key: reply.jobId, who: !card && setupCodeReply(text) ? "note" : "agent", text }]);
      const parsed = card ? parseCockpitCard(card) : undefined;
      if (!parsed) continue;
      // T4: in the first setup the setup card is the only path; a proposal (from an older runner) neither opens nor waits as the chip.
      if (firstSetup.current || setupKnown.current) continue;
      // A newer proposal replaces the older one; a fresh side read (started now) gives its basis.
      const fallback = sideRef.current.revisions;
      setProposalNow({ card: parsed, seq: readSeq.current, ...(fallback ? { fallback } : {}) });
      void tickRef.current?.();
      // F17: the proposal's card opens by itself (its typed confirmation is unchanged), unless the owner is busy elsewhere: an open card or
      // overlay, a running command, text being typed, or a locked wallet (its unlock card comes first). Then it waits as the chip.
      if (!host?.active() && !overlayRef.current && !working.current && latest.current.input.value === ""
        && sideRef.current.nextCard?.kind !== "wallet_unlock") leave({ kind: "card", card: parsed });
    }
  }, [chat.replies]);
  // The opening message goes once, when the model is ready. It is code-built, not typed by the owner, so it is never drawn as a You row.
  useEffect(() => {
    if (opened.current || !props.opening || chat.phase !== "ready") return;
    opened.current = true;
    void session.submit(`${cockpitLanguageNote(commandState.current.language)}${props.opening}`);
  }, [chat.phase]);
  // U3 (spec 2.8, A-41): when each of steps 6 to 10 first shows on the setup card, the agent is asked once for a short explanation (a
  // code-built request, never drawn as a You row; the card never waits for it). Once per step for this agent, also across a resumed card or
  // an Esc back (memory). A locked model gets no request: the code-built opening line is shown instead; any other state waits for ready.
  const cardStep = hosted.card?.meta.step;
  useEffect(() => {
    if (cardStep === undefined || !(firstSetup.current || setupKnown.current)) return;
    const key = `opening:${cardStep}`;
    const request = cockpitOpeningMessage(cardStep, props.setupMode?.() ?? "mode not chosen", cockpitLanguageNote(commandState.current.language));
    const id = setupStepFirstQuestion(cardStep);
    // Conformance review 19 (spec 2.8): the first time step 6 shows, one code-built line says what is done and what is left (no model call).
    if (cardStep === 6 && !seen.current.has("setup-rest")) { seen.current.add("setup-rest"); note(COCKPIT_SETUP_REST_TEXT); }
    if (!request || !id || seen.current.has(key)) return;
    if (chat.phase === "blocked") { seen.current.add(key); note(setupOpeningText(id)); return; }
    if (chat.phase !== "ready") return;
    seen.current.add(key);
    explaining.current = cardStep;
    void session.submit(request);
  }, [cardStep, chat.phase]);
  // Conformance review 20 (spec 3.5): a reply still not there after the session's own reads is read again by itself (a read of the same job;
  // nothing is sent again), so the owner never needs the hidden /check.
  // Residual 20: the unknown phase too (a reply that could not be read, matched or found), every interval while it lasts (a failed read
  // leaves the phase unchanged, so a one-shot timer would stop after one read). Only the same job is read; nothing is sent.
  useEffect(() => {
    if (!cockpitChatRereads(chat)) return;
    const timer = setInterval(() => { if (cockpitChatRereads(session.snapshot())) void session.check(); }, COCKPIT_CHAT_RECHECK_MS);
    return () => clearInterval(timer);
  }, [chat.phase, chat.jobId]);
  // T4: the first setup's card opens by itself once (no Ctrl+E); after Esc it waits as the chip and never reopens by itself.
  const autoOpened = useRef(false);
  useEffect(() => {
    const card = props.autoCard;
    if (autoOpened.current || !card) return;
    // Deferred one tick: the terminal starts listening for this chat's exit right after it mounts the screen.
    const timer = setTimeout(() => {
      if (autoOpened.current || host?.active() || overlayRef.current) return;
      autoOpened.current = true;
      leave({ kind: "card", card });
    }, 0);
    return () => { clearTimeout(timer); };
  }, []);

  // The full trading wallet address goes into the conversation once (to copy for funding); the panel shows it shortened.
  useEffect(() => {
    if (!side.walletAddress || seen.current.has(`wallet:${side.walletAddress}`)) return;
    seen.current.add(`wallet:${side.walletAddress}`);
    setEntries((current) => [...current, { key: `wallet:${side.walletAddress}`, who: "note",
      // Finding 29: the address stands alone at the end of its line (no period glued to it, so a copy takes exactly the address).
      text: `Your trading wallet (fund it with only what the agent may spend): ${side.walletAddress}` }]);
  }, [side.walletAddress]);
  // A1: the card host's code-built rows (card results, step text written outside a card) join the conversation once, as Balchemy rows.
  // Card bodies never do: they live only in the open card and are discarded when it closes.
  useEffect(() => {
    // Only this agent's rows; an untagged row (no agent known yet) only when it was written while this chat is on screen.
    const fresh = hosted.rows.filter((row) => !seen.current.has(`host:${row.id}`)
      && (row.agentId !== undefined ? row.agentId === props.target.agentId : row.id > hostMark.current));
    if (!fresh.length) return;
    for (const row of fresh) seen.current.add(`host:${row.id}`);
    setEntries((current) => [...current, ...fresh.map((row) => ({ key: `host:${row.id}`, who: "note" as const, text: row.text }))]);
  }, [hosted.rows]);
  // The card opened from here and left with Esc stays as the chip (Ctrl+E opens it again); opening a card cleared the previous chip.
  useEffect(() => {
    if (!hosted.closed) return;
    if (hosted.escaped && requested.current) setWaiting(requested.current);
    requested.current = undefined;
    // F18/F21: a card just closed (it may have saved): read the state again now, so a saved or superseded proposal leaves the hint line.
    // A proposal whose fresh basis read has not come back yet takes the revisions read before it arrived.
    const pending = proposalRef.current;
    if (pending && !pending.basis && pending.fallback) setProposalNow({ ...pending, basis: pending.fallback });
    void tickRef.current?.();
  }, [hosted.closed]);
  // A locked wallet blocks everything else, so its card wins over an older proposal; T4: so does the first setup's card. The chip names the
  // card left with Esc first.
  const card = side.nextCard?.kind === "wallet_unlock" || side.nextCard?.kind === "setup" ? side.nextCard : proposal ?? side.nextCard ?? (firstSetup.current ? props.autoCard : undefined);
  const chipCard = waiting ?? card;
  // Ink re-binds the input handler only after a render's effects run; keystrokes read the latest values through this ref,
  // so a fast key never acts on an older card and fast typing never drops characters.
  const latest = useRef({ card: chipCard, input, phase: chat.phase, offline: false });
  latest.current = { card: chipCard, input, phase: chat.phase, offline: latest.current.offline };

  // A1: the status facts with their freshness. A mode that has not come back three reads in a row is OFFLINE; one never read is CHECKING.
  const offline = tracked.mode.misses >= COCKPIT_UNREADABLE_AFTER
    ? (tracked.mode.at !== undefined ? { lastAnswer: clock(tracked.mode.at) } : {}) : undefined;
  latest.current.offline = offline !== undefined;
  const freshness: Partial<Record<CockpitFact, CockpitFreshness>> = {};
  for (const fact of ["mode", "balance", "positions", "budget", "counters"] as const) {
    const state = factFreshness(tracked[fact], clock);
    if (state) freshness[fact] = state;
  }
  // T2/T12: the owner's step list (setup-steps.ts), shown while the first setup is not over; once the setup card's batch is saved (a read
  // said so) the checklist goes and the Money block takes its place, also when funding or arming are still to do (the Next line names them).
  const flowRows = setupFlowChecklist(side.guardrails ? "guardrails" : "legacy", side.checklist, {
    armed: side.armed === true ? true : side.armed === false ? false : "unknown",
    funded: fundedFact(tracked.balance.value) });
  // Before the first "setup open" read comes back, the read checklist's strategy step (the saved batch) tells it.
  const setupOver = !firstSetup.current && (setupKnown.current === false
    || (setupKnown.current === undefined && flowRows.some((row) => row.id === "strategy" && row.state === "done")));
  // Conformance review 6 (spec 2.1, 7.1): the pane lists the ten shown steps (as the card's "Step x of 10"), with the step the card showed
  // last; the guardrails variant keeps its own list.
  const setupRows: readonly { title: string; state: SetupStepState }[] | undefined = !setupOver && flowRows.some((row) => row.state !== "done")
    ? (side.guardrails ? flowRows : setupDisplayChecklist(side.checklist, { armed: side.armed === true ? true : side.armed === false ? false : "unknown",
      funded: fundedFact(tracked.balance.value) }, lastStep.current)) : undefined;
  const panelFacts: CockpitPanelFacts = {
    ...(!offline && tracked.mode.value !== undefined ? { mode: tracked.mode.value } : {}),
    // Locked: its unlock card is next. Unlocked: the checklist's wallet step is done only when the wallet reads unlocked (setup-state.ts).
    ...(offline ? { offline } : {}), freshness, walletLocked: side.nextCard?.kind === "wallet_unlock", ...(firstSetup.current || setupKnown.current ? { setupOpen: true } : {}),
    walletUnlocked: side.nextCard?.kind !== "wallet_unlock" && side.checklist[setupReadIndex("wallet")] === "done",
    ...(side.walletAddress ? { walletAddress: side.walletAddress } : {}),
    ...(tracked.balance.value !== undefined ? { balanceSol: tracked.balance.value } : {}),
    ...(tracked.positions.value ? { positions: tracked.positions.value } : {}), ...(tracked.budget.value ? { budget: tracked.budget.value } : {}),
    ...(tracked.counters.value ? { counters: tracked.counters.value } : {}), ...(side.keepAwake ? { keepAwake: side.keepAwake } : {}),
    ...(side.notes?.length ? { notes: side.notes } : {}), ...(side.guardrails ? { guardrails: side.guardrails } : {}),
    ...(side.sources?.length ? { sources: side.sources } : {}),
    // Conformance review 13: "<model> · <Provider>" and the lock state, never a revision number.
    ...cockpitModelFacts(chat.model),
    // Conformance review 7: an approval head (its card is next) is armed only for the one-off buys the owner approves.
    ...(side.nextCard?.kind === "approval_off" ? { approvalHead: true } : {}),
    ...(setupRows ? { setup: setupRows.map(({ title, state }) => ({ title, state })) } : {}),
    ...(setupRows && props.setupPaused?.()?.typed?.length ? { typed: props.setupPaused()!.typed! } : {}),
    ...(side.connection !== undefined ? { connection: side.connection } : {}),
    ...(side.connectionReason ? { connectionReason: side.connectionReason } : {}),
  };
  const modeView = cockpitModeView(panelFacts);
  const modeKey = cockpitModeKey(modeView);
  // Every mode change also writes a record row, so a change is never visible only in the panel. The first known mode is the baseline
  // (kept in memory across agent switches), and CHECKING writes nothing.
  const lastMode = useRef(props.memory?.mode);
  useEffect(() => {
    if (!modeView.record) return;
    const previous = lastMode.current;
    const next = { key: modeKey, trading: modeView.trading };
    lastMode.current = next; if (props.memory) props.memory.mode = next;
    const row = cockpitModeRecord(previous?.key, previous?.trading ?? false, modeView);
    if (!row) return;
    const at = now();
    setEntries((current) => [...current, { key: `mode:${current.length}:${at}`, who: "feed", text: row.text, at, mark: row.mark }]);
  }, [modeKey]);

  const setLanguage = (language: CockpitLanguage) => { commandState.current.language = language; if (props.memory) props.memory.language = language; };
  const openOverlay = async (kind: "help" | "settings" | "agents" | "signals") => {
    if (kind === "help") { setOverlay({ kind: "help", offset: 0 }); return; }
    if (kind === "agents") { setOverlay({ kind: "agents", index: 0, rows: await commands.agents().catch(() => []) }); return; }
    if (kind === "signals") {
      const view = await commands.launchpads().catch(() => undefined);
      setOverlay({ kind: "signals", index: 0, ...(view ? { view } : {}), selected: view ? [...view.subscribedIds] : [], review: false }); return;
    }
    const [budget, sizing, limits] = await Promise.all([commands.budget().catch(() => undefined), commands.sizing().catch(() => undefined),
      commands.limits().catch(() => undefined)]);
    const modelFacts = cockpitModelFacts(chat.model);
    setOverlay({ kind: "settings", index: 0, values: { model: modelFacts.model ?? (modelFacts.modelLock === "locked" ? "locked" : "not ready"),
      budget: budget ? formatPrivateModelUsd(budget.limitMicroUsd) : "?", slippage: sizing ? String(sizing.slippageBps) : "not set",
      // Stage K (TK2): the unbreakable limits as saved (read-only here; Enter opens their card).
      limits: limits ? cockpitUnbreakableSummary(limits) : "?",
      strategy: "show with /strategy", language: COCKPIT_LANGUAGES[commandState.current.language] } });
  };
  const handle = async (outcome: CockpitCommandOutcome) => {
    if (outcome.kind === "lines") note(...outcome.lines);
    else if (outcome.kind === "language") { setLanguage(outcome.language); note(...outcome.lines); }
    else if (outcome.kind === "overlay") await openOverlay(outcome.overlay);
    else leave(outcome.exit);
  };
  /** One command or setting at a time; a failure is shown and nothing else runs. */
  const work = async (run: () => Promise<CockpitCommandOutcome>) => {
    if (working.current) { setNotice("The last command is still running."); return; }
    working.current = true; setNotice("Working…");
    try { await handle(await run()); setNotice(""); }
    catch (error: unknown) {
      setNotice("");
      note(error instanceof TerminalError ? `${error.title}: ${error.cause} ${error.fix}` : "That command could not finish. Nothing else was changed.");
    } finally { working.current = false; }
  };
  /** True when the line was taken (sent, run or answered); a refused line stays on the prompt (U1). */
  const send = (raw: string): boolean => {
    const text = raw.trim();
    if (!text) return true;
    setScroll(0);
    if (text === "/card") { const current = latest.current.card; if (current) leave({ kind: "card", card: current }); return true; }
    // The same job only: /check reads it again, /retry resends the exact same job ID and text. Neither creates another job.
    if (text === "/check") { setNotice(""); void session.check(); return true; }
    if (text === "/retry") { setNotice(""); void session.retrySame(); return true; }
    // A1: key-shaped text is refused first, before any row shows it: it never reaches the model provider, the conversation or memory.
    const secret = privateSecretKind(text);
    // A detected secret is the one refused line that does not stay on the prompt: a key is never left drawn on the screen.
    if (secret) { setNotice(""); note(privateSecretRefusal(secret)); return true; }
    // Typed by the owner on this keyboard: the only place a slash command is recognised.
    const slash = parseSlashCommand(text);
    if (slash && "unknown" in slash) { setNotice(`Unknown command ${slash.unknown}. Type /help for the list. Nothing was sent to your agent.`); return false; }
    if (slash) { setEntries((current) => [...current, { key: `you:${current.length}:${Date.now()}`, who: "you", text }]); void work(() => runCockpitCommand(slash, commands, commandState.current)); return true; }
    // U1 (spec 1.6): a value for the paused setup card is answered by code: a chat message never answers a card and is not sent to the model.
    if (props.setupPaused?.() && setupLooksLikeAnswer(text)) {
      setNotice("");
      setEntries((current) => [...current, { key: `you:${current.length}:${Date.now()}`, who: "you", text }]);
      // U2 (spec 1.6, 3.5): followed by the paused question's guide entry (code-built; no model call).
      const guide = guideIdForQuestion(props.setupPaused?.()?.question ?? "", lastStep.current);
      note(SETUP_ANSWER_IN_CHAT, ...(guide ? [guideReply(guide)] : [])); return true;
    }
    if (latest.current.phase !== "ready") { setNotice(cockpitChatRefusal(session.snapshot())); return false; }
    setNotice("");
    setEntries((current) => [...current, { key: `you:${current.length}:${Date.now()}`, who: "you", text }]);
    explaining.current = undefined;
    // U3 (spec 3.2): while the first setup is open the setup line names the step the card waits at (the paused question, else the first
    // question of the step it showed last), so the agent answers from that step's guide entry. No step known: the message goes as typed.
    const language = cockpitLanguageNote(commandState.current.language);
    const step = firstSetup.current || setupKnown.current ? (guideIdForQuestion(props.setupPaused?.()?.question ?? "", lastStep.current)
      ?? (lastStep.current !== undefined ? setupStepFirstQuestion(lastStep.current) : undefined)) : undefined;
    void session.submit(step ? cockpitSetupMessage(step, props.setupMode?.() ?? "mode not chosen", language, text) : `${language}${text}`);
    return true;
  };
  const update = (next: PromptEditorState) => { latest.current = { ...latest.current, input: next }; setInput(next); };

  /** Keys while an overlay is open: the overlay takes every key (nothing reaches the input line). */
  const overlayKey = (value: string, key: Key) => {
    const current = overlayRef.current;
    if (!current) return;
    if (key.escape || (key.ctrl && value === "q")) { setOverlay(undefined); return; }
    if (current.kind === "help") {
      // PgUp/PgDn and the arrows scroll the help; any other key closes it.
      const page = Math.max(1, bodyRowsRef.current - 1);
      const step = key.pageDown || isTranscriptPageDownInput(value) ? page : key.downArrow ? 1 : key.pageUp || isTranscriptPageUpInput(value) ? -page : key.upArrow ? -1 : 0;
      setOverlay(step ? { kind: "help", offset: Math.max(0, current.offset + step) } : undefined);
      return;
    }
    const move = (count: number, index: number) => (key.upArrow ? Math.max(0, index - 1) : key.downArrow ? Math.min(count - 1, index + 1) : index);
    if (current.kind === "agents") {
      const count = current.rows.length + 1;
      if (key.upArrow || key.downArrow) { setOverlay({ ...current, index: move(count, current.index) }); return; }
      if (key.return) {
        const row = current.rows[current.index];
        setOverlay(undefined);
        if (!row) leave({ kind: "new" }); else if (!row.current) leave({ kind: "switch", agentId: row.agentId });
      }
      return;
    }
    if (current.kind === "signals") {
      const live = current.view?.launchpads.filter((item) => item.status === "live") ?? [];
      if (key.upArrow || key.downArrow) { setOverlay({ ...current, index: move(Math.max(1, live.length), current.index), review: false }); return; }
      if (value === " " && live[current.index]) {
        const id = live[current.index]!.id;
        setOverlay({ ...current, review: false, selected: current.selected.includes(id) ? current.selected.filter((item) => item !== id) : [...current.selected, id].sort() });
        return;
      }
      if (key.return && current.view) {
        const change = classifySources(current.view.subscribedIds, current.selected);
        if (change === "same") { setOverlay(undefined); note("Sources unchanged."); return; }
        // Adding a source widens what the agent researches: one review line first, then Enter again saves.
        if (change === "raise" && !current.review) { setOverlay({ ...current, review: true }); return; }
        setOverlay(undefined);
        void work(async () => ({ kind: "lines", lines: [await commands.setLaunchpads(current.selected)] }));
      }
      return;
    }
    const row = COCKPIT_SETTINGS[current.index];
    if (current.editing !== undefined) {
      if (key.return && row) { const value = current.editing; setOverlay(undefined); void work(() => applyCockpitSetting(row.field, value, commands, commandState.current)); return; }
      setOverlay({ ...current, editing: overlayValue(current.editing, value, key) });
      return;
    }
    if (key.upArrow || key.downArrow) { setOverlay({ ...current, index: move(COCKPIT_SETTINGS.length, current.index) }); return; }
    if (!key.return || !row) return;
    if (row.field === "budget" || row.field === "slippage") { setOverlay({ ...current, editing: "" }); return; }
    if (row.field === "language") {
      const language = nextCockpitLanguage(commandState.current.language);
      setLanguage(language);
      setOverlay({ ...current, values: { ...current.values, language: COCKPIT_LANGUAGES[language] } });
      return;
    }
    setOverlay(undefined);
    void work(() => applyCockpitSetting(row.field, "", commands, commandState.current));
  };

  /** U1: leaves after the confirmation: a running card is stopped first (its cleanups run), through the interrupt path. */
  const quit = () => {
    setLeaving(undefined);
    if (host?.active() && props.onQuit) { props.onQuit(); return; }
    host?.stopAll();
    leave({ kind: "quit" });
  };
  useInput((value, key) => {
    // U1: the leave confirmation takes every key; Ctrl+Q or Ctrl+C opens it from anywhere (the chat, a card, an overlay, a wait).
    const confirming = leavingRef.current;
    if (confirming) {
      const next = leaveKey(confirming, value, key);
      if (next === "leave") quit(); else setLeaving(next === "stay" ? undefined : next);
      return;
    }
    if (key.ctrl && (value === "c" || value === "q")) { setLeaving({ ...leaveFacts.current, typed: "" }); return; }
    // An open card owns every other key; chat input and slash commands are not read meanwhile.
    if (host?.key(value, key)) return;
    if (overlayRef.current) { overlayKey(value, key); return; }
    if (key.ctrl && value === "e") { const current = latest.current.card; if (current) leave({ kind: "card", card: current }); return; }
    // T13 R4: only while the runner is not answering (OFFLINE); the flow takes the start path again (repair, start, unlock). Otherwise ignored.
    if (key.ctrl && value === "r") { if (latest.current.offline) leave({ kind: "restart" }); return; }
    if (key.ctrl && value === "s") { void openOverlay("settings"); return; }
    if (key.ctrl && value === "n") { void openOverlay("agents"); return; }
    const page = Math.max(1, bodyRowsRef.current - 1);
    // Clamped to the conversation, so PgDn always moves back down at once after scrolling past the top.
    if (key.pageUp || isTranscriptPageUpInput(value)) { setScroll((current) => Math.min(maxOffsetRef.current, current + page)); return; }
    if (key.pageDown || isTranscriptPageDownInput(value)) { setScroll((current) => Math.max(0, Math.min(maxOffsetRef.current, current) - page)); return; }
    if (value === "?" && latest.current.input.value === "") { void openOverlay("help"); return; }
    if (key.return) { const text = latest.current.input.value; if (send(text)) update(EMPTY); return; }
    const editing = key.backspace || key.delete || key.leftArrow || key.rightArrow || key.home || key.end;
    if (!editing && /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(value)) return;
    const next = applyPromptEditorInput(latest.current.input, value.replace(/\t/g, " "), key);
    if (Buffer.byteLength(JSON.stringify(next.value), "utf8") <= 8192) update(next);
  });

  const layout = cockpitLayout(size.width);
  const { width, mainWidth } = layout;
  const height = Math.max(1, size.height);
  const style = theme.style, glyphs = theme.glyphs;
  // Hints hide below 16 rows (`?` still opens the help).
  const hintsShown = height >= 16;
  // A1: an open card is drawn here (between the conversation and the input) and replaces the "Next:" line, notices, prompt and hints;
  // otherwise T12: one "Next:" line names the card the code chose (Ctrl+E opens it), or says there is nothing to do while armed.
  const look = cardLook(theme);
  // Finding 29: a QR code the card frame cannot show whole gets the dedicated QR view over the whole main column until Enter.
  const qrView = hosted.card ? cardQrRows(hosted.card, mainWidth, Math.max(7, height - 9), height, look) : undefined;
  if (hosted.card) host?.qrView(hosted.card.id, qrView !== undefined);
  const openCard = hosted.card ? cardFrameRows(hosted.card, mainWidth, Math.max(7, height - 9), (view) => host?.viewport(hosted.card!.id, view), look) : undefined;
  // U1: a paused setup card's chip names the question it waits at and the answers kept (not saved).
  const paused = props.setupPaused?.();
  const chip = openCard ? undefined : offline ? cardOfflineRow(mainWidth) : paused && chipCard?.kind === "setup" ? sliceToWidth(`${glyphs.chip} ${safeText(setupPausedChip(paused))}`, mainWidth)
    : chipCard ? cardChipRow(safeText(cardLabel(chipCard)), mainWidth) : side.armed ? cardIdleRow(mainWidth) : undefined;
  const status = openCard ? [] : [notice || cockpitChatNotice(chat, explaining.current)].map(safeText).filter(Boolean).flatMap((line) => wrapText(line, mainWidth - 1).slice(0, 2).map((row) => ` ${row}`));
  const prompt = openCard ? [] : promptRows(input.value, input.cursorIndex, mainWidth, glyphs);
  // T12: one hint line; the other keys are on the `?` help.
  // U1 (spec 1.5): the chat's hint row; with a paused setup card, Ctrl+E goes back to it.
  const hints = openCard || !hintsShown ? [] : [fitHints(paused && chipCard?.kind === "setup" ? ["Enter send", "Ctrl+E back to the card", "? help", "Ctrl+Q leave"]
    : chipCard ? ["Enter send", "Ctrl+E open the next step", "? help", "/pause stop buying", "/stop stop all", "Ctrl+Q leave"]
      : ["Enter send", "? help", "/pause stop buying", "/stop stop all", "Ctrl+Q leave"], mainWidth)];
  // U1: the leave confirmation's state line is the status pane's own state word and second line, so the two never disagree.
  const setupState = firstSetup.current || setupKnown.current === true;
  leaveFacts.current = { state: setupState ? LEAVE_SETUP_STATE : `${target.agentId} is ${modeView.word}: ${modeView.consequence}.`,
    ...(!setupState && modeView.word === "ARMED" ? { armed: true as const } : {}), runner: true, dropped: (paused?.answers ?? 0) > 0 || host?.active() === true };
  const leaveView = leaving ? leaveRows(leaving, mainWidth) : undefined;
  const below = leaveView ? leaveView.length : openCard ? openCard.length : (chip ? 1 : 0) + status.length + 1 + prompt.length + hints.length;
  const bodyRows = Math.max(3, height - 2 - below);
  bodyRowsRef.current = bodyRows;
  const overlayLines = overlay ? overlayText(overlay, commandState.current.language).map(safeText).flatMap((line) => wrapText(line, mainWidth - 1)).map((line) => ` ${line}`) : [];
  const rows = conversationRows(entries, layout, glyphs, clock);
  const maxOffset = Math.max(0, rows.length - bodyRows);
  maxOffsetRef.current = maxOffset;
  const offset = Math.min(scroll, maxOffset);
  const overlayOffset = overlay?.kind === "help" ? Math.min(overlay.offset, Math.max(0, overlayLines.length - bodyRows)) : 0;
  const visible: ConversationRow[] = overlayLines.length
    ? overlayLines.slice(overlayOffset, overlayOffset + bodyRows).map((text, index) => ({ key: `o${index}`, text, label: "", mark: "", body: text }))
    : rows.slice(Math.max(0, rows.length - offset - bodyRows), rows.length - offset);
  const scrolled = offset > 0 && !overlay;
  // The header's right side: the scroll state, else the status strip (60-95 columns) or the mode word (below 60); the panel has it wider.
  const strip = scrolled ? [`scrolled up ${offset} rows · PgDn returns`]
    : layout.sideWidth ? [] : layout.gutter ? cockpitStatusStrip(panelFacts) : [modeView.word];
  const head = headerRow(target.agentId, strip, mainWidth);
  const headPad = Math.max(1, mainWidth - displayWidth(head.left) - displayWidth(head.right) - 1);
  const rightMode = !scrolled && head.right.startsWith(modeView.word) ? modeView.word : "";
  const rule = glyphs.rule.repeat(Math.max(1, Math.floor(mainWidth / displayWidth(glyphs.rule))));
  if (size.height < 12) return <Box width={width}><Text wrap="truncate">Make this window at least 12 rows tall.</Text></Box>;
  const main = qrView && !leaveView ? <Box flexDirection="column" width={mainWidth}><CardFrame rows={qrView} theme={theme} /></Box> : <Box flexDirection="column" width={mainWidth}>
    <Text wrap="truncate">{" "}<Text {...style("control")}>Balchemy</Text>{head.left.slice(" Balchemy".length)}{" ".repeat(headPad)}{rightMode
      ? <><Text {...style(modeView.role)}>{rightMode}</Text>{head.right.slice(rightMode.length)}</> : head.right}</Text>
    <Text wrap="truncate" {...style("muted")}>{rule}</Text>
    <Box flexDirection="column" height={bodyRows} justifyContent={overlay ? "flex-start" : "flex-end"}>
      {visible.length ? visible.map((row) => <Text key={row.key} wrap="truncate">{row.labelRole
        ? <Text {...style(row.labelRole)}>{row.label}</Text> : row.label}{row.markRole
        ? <Text {...style(row.markRole)}>{row.mark}</Text> : row.mark}{row.body || (row.label || row.mark ? "" : " ")}</Text>)
        : <Text wrap="truncate">{chat.phase === "ready" ? " Say hello, or ask your agent what to do next. Type /help for commands." : " "}</Text>}
    </Box>
    {leaveView ? <CardFrame rows={leaveView} theme={theme} /> : openCard ? <CardFrame rows={openCard} theme={theme} /> : <>
      {chip ? <Text wrap="truncate">{chip}</Text> : null}
      {status.map((line, index) => <Text key={`status${index}`} wrap="truncate">{line}</Text>)}
      <Text wrap="truncate" {...style("muted")}>{rule}</Text>
      {prompt.map((row, index) => {
        const chars = Array.from(row.text);
        const empty = !input.value && index === 0;
        return <Text key={`p${index}`} wrap="truncate"><Text {...style("control")}>{row.prefix}</Text>{empty
          ? <><Text {...style("control")}>{glyphs.cursor}</Text><Text {...style("muted")}>{sliceToWidth(chat.phase === "ready"
            ? "Message your agent, or type / for commands" : "Waiting for the reply…", Math.max(0, mainWidth - displayWidth(row.prefix) - 1))}</Text></>
          : row.cursorAt !== undefined ? <>{chars.slice(0, row.cursorAt).join("")}<Text {...style("control")}>{glyphs.cursor}</Text>{chars.slice(row.cursorAt).join("")}</>
            : row.text}</Text>;
      })}
      {hints.map((line, index) => <Text key={`h${index}`} wrap="truncate" {...style("muted")}>{line}</Text>)}
    </>}
  </Box>;
  if (!layout.sideWidth) return <Box flexDirection="column" width={width} height={height}>{main}</Box>;
  // The side panel: a left border only (fewer glyphs to copy by accident), never focused, never scrolled; a short terminal cuts it from
  // the bottom and the mode block always stays.
  const panel = cockpitPanelFit(cockpitPanelRows(panelFacts, layout.sideText), height);
  return <Box flexDirection="row" width={width} height={height}>{main}
    <Box flexDirection="column" width={layout.sideWidth} height={height}>
      {Array.from({ length: height }, (_value, index) => {
        const row = panel[index];
        const lead = row?.lead && row.text.startsWith(row.lead) ? row.lead : "";
        return <Text key={`s${index}`} wrap="truncate"><Text {...style("muted")}>{glyphs.border}</Text>{" "}{lead && row?.role
          ? <><Text {...style(row.role)}>{lead}</Text>{row.text.slice(lead.length)}</>
          : row?.heading ? <Text bold>{row.text}</Text> : row?.text ?? ""}</Text>;
      })}
    </Box>
  </Box>;
}

/** T2: whether the trading wallet holds SOL, from the panel's balance text ("0.5 SOL"); unread or unparsable is unknown, never 0. */
function fundedFact(balance: string | undefined): boolean | "unknown" {
  const match = /^([0-9]+(?:\.[0-9]+)?) SOL$/.exec(balance ?? "");
  return match ? Number(match[1]) > 0 : "unknown";
}
/** The text of an open overlay (code-built; Esc closes it). */
function overlayText(overlay: Overlay, language: CockpitLanguage): string[] {
  switch (overlay.kind) {
    case "help": return ["PgUp/PgDn scroll this help; any other key closes it.", "", ...cockpitHelpLines()];
    case "agents": return ["Agents: Enter switches; each keeps its trading state (Esc closes)", "The others keep running as they are.",
      ...overlay.rows.map((row, index) => `${index === overlay.index ? "▶" : " "} ${row.agentId}${row.current ? " (this one)" : ""}: ${row.mode}`),
      `${overlay.index === overlay.rows.length ? "▶" : " "} + Add a new agent (/new)`];
    case "signals": {
      if (!overlay.view) return ["Sources", "The launchpad list could not be read right now. Nothing was changed. Esc closes."];
      const live = overlay.view.launchpads.filter((item) => item.status === "live");
      const added = overlay.selected.filter((id) => !overlay.view!.subscribedIds.includes(id));
      return ["Sources (Up/Down, Space selects, Enter saves, Esc closes)",
        // A1: launchpads that are not live yet are hidden (unfinished options are not shown).
        ...live.map((item, index) => `${index === overlay.index ? "▶" : " "} [${overlay.selected.includes(item.id) ? "x" : " "}] ${item.name} (launchpad)`),
        "   -  Telegram and Discord sources: added and managed on your Hub page",
        ...(overlay.review ? ["", `Adding ${added.join(", ")}: the agent will research its launches. Your rules and limits still decide every buy.`,
          "Press Enter again to save, or Esc to cancel."] : [])];
    }
    case "settings": return ["Settings (Up/Down, Enter; lower values apply at once, higher ones open a card with a typed confirmation; Esc closes)",
      ...COCKPIT_SETTINGS.map((row, index) => {
        const value = row.field === "language" ? COCKPIT_LANGUAGES[language] : overlay.values[row.field] ?? "?";
        const mark = index === overlay.index ? "▶" : " ";
        return index === overlay.index && overlay.editing !== undefined ? `${mark} ${row.label}: ${overlay.editing}_  (Enter applies)`
          : `${mark} ${row.label}: ${value}${index === overlay.index ? `  (${row.hint})` : ""}`;
      })];
  }
}
