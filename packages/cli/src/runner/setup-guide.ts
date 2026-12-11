/** 0.13.0 U2 (UX spec 0.3, 3.1): the one code-built guide entry per setup question, keyed by the closed question ids of the ten-step list
 * (setup-steps.ts SETUP_DISPLAY_STEPS). Each entry has the purpose, the choices with their effects (or what a typed value does), one
 * example, how to continue and the "More about this step" lines. The cockpit draws it as the card text (cockpit-guide.ts), as the `?` /
 * Tab help and as the code reply in the chat while a setup card is paused; so every step explains itself without any model call.
 * Read-only data. Nothing here suggests an amount: every number in an example is a format placeholder and is labelled so. */
import { SETUP_DISPLAY_STEPS } from "./setup-steps.js";
import { PRIVATE_JUDGMENT_CAPABILITIES } from "./private-judgment.js";
import { PRIVATE_REVIEW_KEEP_BPS } from "./private-position-review.js";
import { PRIVATE_CHAT_KEEP_BPS } from "./private-model-budget.js";
import { SETUP_EXAMPLE_JUDGED_PHRASE } from "./setup-examples.js";
import { SETUP_DEFAULTS } from "./setup-state.js";
import { PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED } from "./private-balchemy-gateway.js";
import { PRIVATE_PROVIDER_FAILURE_TEXT } from "./private-provider-failure.js";

export const SETUP_QUESTION_IDS = Object.freeze(["name.agent", "model.provider", "model.key", "model.pick", "model.passphrase", "budget.amount",
  "wallet.choice", "wallet.passphrase", "link.pair", "link.confirm", "link.wallet", "link.ceiling", "strategy.mode", "strategy.text", "strategy.stop",
  "strategy.judged", "strategy.readings", "strategy.filters", "limits.per_buy", "limits.per_day", "limits.stop_loss", "limits.max_coins",
  "limits.open_total", "limits.daily_loss", "sources.pick", "sources.buy_size", "fund.wait", "start.summary", "start.arm"] as const);
export type SetupQuestionId = typeof SETUP_QUESTION_IDS[number];
export interface SetupGuideChoice { readonly label: string; readonly effect: string }
export interface SetupGuideExample { readonly label?: string; readonly lines: readonly string[] }
export interface SetupGuideEntry {
  readonly step: number; readonly title: string;
  /** The question's label (the card's `Question y of n · <label>` line). */
  readonly question: string;
  readonly purpose: string;
  readonly choices?: readonly SetupGuideChoice[];
  readonly happens?: readonly string[];
  readonly example?: SetupGuideExample;
  readonly proceed: string;
  readonly more: readonly string[];
}
/** The label of every money, percent and strategy example. */
export const SETUP_FORMAT_ONLY = "format only, not advice";
const keepPercent = PRIVATE_REVIEW_KEEP_BPS / 100;
const chatPercent = PRIVATE_CHAT_KEEP_BPS / 100;
/** D-20261205-04 (2), enforced by the budget (private-model-budget.ts PRIVATE_CHAT_KEEP_BPS): signal decisions leave the chat's share.
 * Broad review 5: only they leave it (an AI check of a position may use the whole budget), so the sentence names them, not "always". */
const CHAT_KEEP_SENTENCE = `New-token checks leave ${chatPercent}% of the budget for your chat: they stop at ${100 - chatPercent}%, and your chat `
  + "keeps answering.";
/** The review keep is real only while model exits are on (private-brain-service.ts reviewKeep); off, the sentence is left out. The two keeps
 * add up (a signal decision leaves both). */
const KEEP_SENTENCE = PRIVATE_JUDGMENT_CAPABILITIES.modelExits === true
  ? `While your strategy has a sell part that your AI model judges, or the agent has a position your AI model watches, ${keepPercent}% more is `
    + `kept for those AI checks, which may use the whole budget: new-token checks then stop at ${100 - keepPercent - chatPercent}% and the chat at `
    + `${100 - keepPercent}%.` : undefined;

/** mythos-security I2: with the gateway on, the runner also reads public Solana nodes directly from this computer (the A4a witness, which
 * checks what an exit signs), so those nodes see this computer's IP address and the wallet it reads. Off (version 1), no witness exists and
 * the sentence is left out. */
export const SETUP_WITNESS_PRIVACY_TEXT: string | undefined = PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED
  ? "To check Balchemy's connection, the runner also reads public Solana nodes directly from this computer. Those nodes see this computer's "
    + "IP address and the trading wallet address." : undefined;
/** Strategy, mode: the effect lines. `executing` (the judgment execution switch or its seam): whether an AI-mode buy spends real SOL. */
export function setupModeChoices(executing: boolean): readonly SetupGuideChoice[] {
  return Object.freeze([
    { label: "AI mode", effect: "The program checks what it can measure (numbers such as liquidity, your stop-loss, your limits). Your AI model "
      + "judges the sentences it cannot measure. A judgment can be wrong; your limits always apply. Each token your AI model judges uses your "
      + `AI budget.${executing ? "" : " In this version AI mode only watches: its readings appear in your feed and nothing is bought."}` },
    { label: "Rules only", effect: "Only what the program can measure decides a buy. A sentence the program cannot measure stops every buy "
      + "until you change it." },
  ]);
}
const at = (step: number): { step: number; title: string } => ({ step, title: SETUP_DISPLAY_STEPS[step - 1]!.title });
const limitsProceed = (label: string): string => `Press Ctrl+E, type the amount at "${label}", and press Enter. Esc goes back one question.`;

const GUIDE: Record<SetupQuestionId, SetupGuideEntry> = {
  "name.agent": { ...at(1), question: "Name", purpose: "You are setting up a trading agent that runs on this computer. Its wallet key and your AI key "
    + "stay here, encrypted. Nothing can trade until you start it yourself in step 10.",
  // 0.13.0 U5 (mythos-security I2): the first card of a first run names what public Solana nodes see (only while the witness exists).
  happens: ["The name is part of the phrases you type later, such as ARM <name>. Use letters, digits, dots, underscores, colons or hyphens.",
    ...(SETUP_WITNESS_PRIVACY_TEXT ? [SETUP_WITNESS_PRIVACY_TEXT] : [])],
  example: { lines: ["main"] }, proceed: `Type a name at "Name this agent", or press Enter for main.`,
  more: ["Have ready: an API key from OpenAI, Anthropic or OpenRouter; your Balchemy account and your Hub wallet (for example Phantom); "
    + "the SOL this agent may trade with.", "The 10 steps: 1 Name, 2 AI model, 3 AI budget, 4 Trading wallet, 5 Hub link, 6 Strategy, 7 Limits, "
    + "8 Sources and buy size, 9 Fund, 10 Confirm and start."] },
  "model.provider": { ...at(2), question: "Provider", purpose: "Your agent thinks with an AI model that you pay for with your own API key. The key "
    + "stays on this computer, encrypted. It is never sent to Balchemy. Your provider bills you for what the agent uses.",
  choices: [{ label: "OpenAI", effect: "You paste an OpenAI API key and pick a GPT model." },
    { label: "Anthropic", effect: "You paste an Anthropic API key and pick a Claude model." },
    { label: "OpenRouter", effect: "One key for models of many providers. OpenRouter sets the prices." }],
  proceed: `Type 1, 2 or 3 at "Who provides your AI model?" and press Enter.`,
  more: ["Nothing is chosen for you here: an empty Enter asks again.", "Next: you paste the API key; it is checked with the provider at once."] },
  "model.key": { ...at(2), question: "API key", purpose: "The key lets this agent use your account at the provider. It is checked now, then "
    + "encrypted on this computer with your passphrase.",
  happens: ["The key is hidden while you paste it. Nothing is saved until the passphrase question."],
  proceed: "Paste the key and press Enter.",
  more: ["If the provider rejects the key, check that you copied all of it and that it has not been deleted, then paste it again."] },
  "model.pick": { ...at(2), question: "Model", purpose: "The model reads your strategy, judges tokens in AI mode and answers you in the chat. A "
    + "stronger model usually follows instructions more exactly and costs more per use.",
  happens: ["Type the number of a model, or part of a name to search. Nothing is chosen for you: an empty Enter asks again."],
  proceed: `Type a number at "Model" and press Enter.`,
  more: ["Recommended marks the model that passed every test of Balchemy's own real-model check. It is not a promise of results.",
    "A model with no listed price is counted against your AI budget at the highest listed price."] },
  "model.passphrase": { ...at(2), question: "Passphrase", purpose: "The passphrase encrypts the API key on this computer. Use the same one for "
    + "the trading wallet in step 4, so one passphrase unlocks both after a restart.",
  happens: ["At least 12 characters, typed twice. A lost passphrase cannot be recovered."],
  proceed: "Type the passphrase, press Enter, and type it again.",
  more: ["If the two do not match, only this question is asked again."] },
  "budget.amount": { ...at(3), question: "AI budget", purpose: "The most this agent's AI model may cost in one day, in US dollars. Your provider "
    + "bills you; Balchemy only counts and stops at your number. The day resets at 00:00 UTC.",
  happens: ["When the budget is used up, the agent makes no AI calls until 00:00 UTC: no AI checks on new tokens and no chat replies.",
    "Stop-loss and take-profit never use the AI model. They keep running.", CHAT_KEEP_SENTENCE, ...(KEEP_SENTENCE ? [KEEP_SENTENCE] : []),
    "Lowering it later works at once. Raising it asks you to type BUDGET."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["5      means 5 US dollars a day", "0.50   means 50 cents a day"] },
  proceed: `Type an amount from 0.10 to 1000 at "AI budget" and press Enter.`,
  more: ["There is no default: the number is your choice.", "Later: /budget shows today's use and changes it."] },
  "wallet.choice": { ...at(4), question: "Trading wallet", purpose: "The agent trades from its own wallet, separate from your Hub wallet. Its key "
    + "is encrypted on this computer and never leaves it. The agent can only use the SOL you send to this wallet in step 9.",
  choices: [{ label: "Create a new wallet", effect: "A fresh wallet only this agent uses." },
    { label: "Import a wallet", effect: "Paste the key of a wallet you already have. Everything in that wallet becomes usable by the agent, inside your limits." }],
  proceed: `Type 1 or 2 at "Trading wallet" and press Enter (Enter alone creates a new wallet).`,
  more: ["A new wallet's secret key is shown once so you can back it up. Keep that backup: it is the only way to move the money without this computer."] },
  "wallet.passphrase": { ...at(4), question: "Passphrase", purpose: "The passphrase encrypts the trading wallet's key on this computer.",
  happens: ["Use the same passphrase as in step 2, so one passphrase unlocks the AI model and the wallet after a restart."],
  proceed: "Type the passphrase and press Enter.", more: ["Forgot it? Press Enter with nothing typed: the safe ways out are shown. Nothing is deleted."] },
  "link.pair": { ...at(5), question: "Sign in", purpose: "Balchemy Hub is your account page in the browser. Linking proves that this agent belongs to "
    + "you. It gives nobody permission to trade.",
  happens: ["Your browser opens the Hub page.", "You sign in with your Hub wallet (for example Phantom).", "You type the code this card shows on the page.",
    "Keep the page open: the trading wallet link and the signed ceiling use it."],
  proceed: "Finish the steps on the Hub page; this card continues by itself.",
  more: ["If the browser did not open, the card offers the link to open or copy."] },
  "link.confirm": { ...at(5), question: "Confirm your Hub wallet", purpose: "You compare the Hub wallet address on this card with the one you signed "
    + "in with, so this computer only trusts your own wallet.",
  happens: ["The card asks your passphrase once to seal the address and your settings on this computer."],
  proceed: "Compare the whole address, then answer on the card.", more: ["Nothing is sent to trade here."] },
  "link.wallet": { ...at(5), question: "Link the trading wallet", purpose: "The runner links this trading wallet to your Hub account, so Balchemy "
    + "accepts its trades. Nothing to type.", happens: ["The card continues by itself when the link is confirmed."],
  proceed: "Wait on the card; it continues by itself.", more: ["If Balchemy cannot be reached, nothing is wrong on your side; try again in a moment."] },
  "link.ceiling": { ...at(5), question: "Signed ceiling", purpose: "The signed ceiling is the most you allow this agent to spend, signed with your Hub "
    + "wallet on the Hub page: one number per buy and one per day, in SOL. Limits at or below it need no new signature.",
  happens: ["On the Hub page, type the two numbers and sign with your Hub wallet.", "A limit above the ceiling later asks for a new signature from that wallet."],
  proceed: "Sign on the Hub page, or skip on the card.", more: ["Skipping signs nothing; starting later asks for your wallet approval instead."] },
  "strategy.mode": { ...at(6), question: "Mode", purpose: "You write the strategy yourself in the next question. Here you choose who checks it on "
    + "every new token.",
  choices: setupModeChoices(PRIVATE_JUDGMENT_CAPABILITIES.execution === true),
  example: { label: SETUP_FORMAT_ONLY, lines: [`AI mode      liquidity at least 10k; ${SETUP_EXAMPLE_JUDGED_PHRASE}; stop loss at 15%`,
    "               measured: liquidity, stop-loss", `               judged by your AI model: "${SETUP_EXAMPLE_JUDGED_PHRASE}"`,
    "Rules only   liquidity at least 10k; stop loss at 15%; take profit 50% of position at 2x", "               measured: all of it"] },
  proceed: `Press Ctrl+E to go back to the card, type 1 for AI mode or 2 for Rules only at "Mode", and press Enter.`,
  more: ["Each buy spends real SOL from your trading wallet, in both modes.", "Your AI model never writes or changes your strategy, and never sets a limit."] },
  "strategy.text": { ...at(6), question: "Your strategy", purpose: "Your own words: when to buy and when to sell. Separate the parts with ;. Your AI "
    + "model never writes or changes your strategy.",
  happens: ["The program shows what it understood before anything is saved."],
  example: { label: "type 1, 2 or 3 to put one in the input, then edit it", lines: ["The numbers are placeholders, not advice. Change every one to your own."] },
  proceed: `Press Ctrl+E, type your strategy at "Your strategy" (or 1, 2 or 3 to start from an example), and press Enter.`,
  more: ["An example number puts its text in the input for editing; Enter alone never takes it unseen.", "Nothing is saved until the confirmation in step 10."] },
  "strategy.stop": { ...at(6), question: "Stop-loss", purpose: "Your strategy has no stop-loss, and the agent buys only when there is one. The "
    + "stop-loss sells a coin that has fallen this far below its buy price.",
  happens: ["Type a percent from 1 to 99. There is no default: it is your choice."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["15    means: sell when a coin is down 15%"] },
  proceed: `Press Ctrl+E, type a percent at "Stop-loss, percent", and press Enter.`, more: ["The percent is added to your strategy as \"stop loss at N%\"."] },
  "strategy.judged": { ...at(6), question: "Nothing to judge", purpose: "Every part of this strategy is something the program measures itself, so "
    + "in AI mode your AI model would have nothing to judge.",
  choices: [{ label: "Add a part to judge", effect: `Back to your strategy with your text in the input. Example of a judged part: ${SETUP_EXAMPLE_JUDGED_PHRASE}` },
    { label: "Use Rules only", effect: "The program runs this strategy exactly as written." }],
  proceed: "Press Ctrl+E and type 1 to add a part for your AI model to judge, or 2 to use Rules only.", more: ["Nothing is sent to your AI model until it has a part to judge."] },
  "strategy.readings": { ...at(6), question: "How your strategy was read", purpose: "Your AI model read each sentence the program cannot measure. "
    + "The program checked the reading against your own words and numbers. You decide whether it says what you meant. Nothing is saved yet.",
  happens: ["A reading the program cannot check, or one that does not match your words, is never used."],
  proceed: "Press Ctrl+E and type 1 if the reading says what you meant, or 2 to rewrite the sentence.",
  more: ["Reading your strategy uses your AI budget. If it fails, your strategy is kept and nothing is saved."] },
  "strategy.filters": { ...at(6), question: "Program rule or AI judgment", purpose: "A part of your words that the program can also check by itself, "
    + "built only from your own numbers.",
  choices: [{ label: "Make it a program rule", effect: "Checked on every token, always enforced, costs no AI check." },
    { label: "Leave it to my AI model", effect: "Judged with the rest of your words. Not guaranteed." }],
  proceed: "Press Ctrl+E and type 1 to make it a program rule or 2 to leave it to your AI model.", more: ["Check the direction (at least, at most) before you answer."] },
  "limits.per_buy": { ...at(7), question: "Max per buy", purpose: "The most SOL one buy may spend.",
  happens: ["A buy that would spend more is not made. It can be at most 10 SOL and not above Max per day."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["0.1    means 0.1 SOL", "5%     means 5% of the wallet balance now, fixed into SOL before you confirm"] },
  proceed: limitsProceed("Max per buy (SOL or %)"), more: ["Limits are numbers only you set. The program enforces them on every buy and sell; your AI model can never set, change or loosen them."] },
  "limits.per_day": { ...at(7), question: "Max per day", purpose: "The most SOL all buys together may spend in one day. The day resets at 00:00 UTC.",
  happens: ["When it is reached, the agent stops buying until the next day. Sells keep running."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["0.5    means 0.5 SOL", "20%    means 20% of the wallet balance now, fixed into SOL before you confirm"] },
  proceed: limitsProceed("Max per day (SOL or %)"), more: ["Max per buy cannot be above Max per day."] },
  "limits.stop_loss": { ...at(7), question: "Stop-loss", purpose: "The program sells a coin that has fallen this far below its buy price, even when "
    + "your AI model cannot run.", happens: ["Your AI model may sell earlier, only where your strategy says so. It can never keep a coin past this loss."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["15     means: sell when a coin is down 15%"] },
  proceed: limitsProceed("Stop-loss, percent (1 to 99)"), more: ["There is no default: it is your choice."] },
  "limits.max_coins": { ...at(7), question: "Max coins at once", purpose: "The most different coins the agent may own at the same time.",
  happens: ["When the agent owns that many, new buys wait until one is sold. none sets no limit of this kind."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["3      means at most 3 coins", "none   means no limit of this kind"] },
  proceed: limitsProceed("Max coins at once (1 to 50, or none)"), more: ["Enter alone does not choose for you: type a number or none."] },
  "limits.open_total": { ...at(7), question: "Max in open trades", purpose: "The most SOL all your open trades together may have in them (what they cost, "
    + "plus a buy not opened yet).", happens: ["A buy that would take the total above it is not made. It cannot be below Max per buy or above 10 SOL. none sets no limit of this kind."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["0.3    means 0.3 SOL", "none   means no limit of this kind"] },
  proceed: limitsProceed("Max in open trades (SOL)"), more: ["Enter alone does not choose for you: type an amount or none."] },
  "limits.daily_loss": { ...at(7), question: "Daily loss stop", purpose: "The loss in one day at which buying stops.",
  happens: ["When today's realised losses reach it, the agent stops buying until 00:00 UTC. Sells keep running. At most 10 SOL. none sets no limit of this kind."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["0.2    means 0.2 SOL", "none   means no limit of this kind"] },
  proceed: limitsProceed("Daily loss stop (SOL)"), more: ["A coin counts only once it is sold."] },
  "sources.pick": { ...at(8), question: "Sources", purpose: "A source shows your agent new tokens to check. A source never buys anything: your "
    + "strategy and your limits decide every buy.",
  happens: ["Type the numbers of the sources, separated by commas, or none. Nothing is chosen for you here.",
    "Checking a token against what the program measures is free. In AI mode a token that passes it and is judged uses your AI budget; a "
    + "measured part such as \"liquidity at least 10k\" keeps this low.", "Telegram and Discord sources are added on your Hub page."],
  example: { lines: ["1      watch the first source", "none   watch nothing; the agent buys nothing until you add a source"] },
  proceed: `Press Ctrl+E and type the numbers of the sources at "Sources", separated by commas, or none.`, more: ["Sources change later with /sources."] },
  "sources.buy_size": { ...at(8), question: "Buy size", purpose: "The SOL one buy spends.",
  happens: ["It cannot be above your Max per buy.", `Price tolerance is ${Number(SETUP_DEFAULTS.slippageBps) / 100}%: a buy is cancelled when the price moves more than that while it is sent. `
    + "Change it later in Settings."],
  example: { label: SETUP_FORMAT_ONLY, lines: ["0.05   means 0.05 SOL per buy"] },
  proceed: `Press Ctrl+E, type the SOL for one buy at "Buy size (SOL)", and press Enter.`, more: ["There is no default: it is your choice."] },
  "fund.wait": { ...at(9), question: "Fund", purpose: "The agent can only trade with SOL that is in its trading wallet. Send only what the agent may use.",
  happens: ["Send SOL on the Solana network to the address on the card. The card continues by itself when it arrives."],
  proceed: "Send SOL to the address on the card. The card continues by itself when it arrives. Ctrl+E goes back to it.",
  more: ["Skipping is allowed: you can finish setup, but the agent cannot buy until the wallet has enough SOL.",
    ...(SETUP_WITNESS_PRIVACY_TEXT ? [SETUP_WITNESS_PRIVACY_TEXT] : [])] },
  "start.summary": { ...at(10), question: "Confirm and start", purpose: "Everything you typed, in one summary. Nothing is saved until you type the "
    + "phrase at its end.", happens: ["The phrase saves everything shown and starts trading real SOL inside your limits. Any other answer saves nothing."],
  proceed: "Press Ctrl+E, read the summary to the end with PgDn, and type the phrase it shows. Only you can type it.",
  more: ["To stop later: /pause stops new buys, /stop stops everything."] },
  "start.arm": { ...at(10), question: "Arm", purpose: "Saved, but not started yet. Arming lets the agent trade by itself inside your limits.",
  happens: ["The card shows its checks and asks you to type ARM <agent> and your passphrase."],
  proceed: "Press Ctrl+E, read the card, and type the phrase it shows. Only you can type it.", more: ["Nothing trades before you arm it."] },
};
export const SETUP_STEP_GUIDE: Readonly<Record<SetupQuestionId, SetupGuideEntry>> = Object.freeze(GUIDE);
export function isSetupQuestionId(value: string): value is SetupQuestionId { return (SETUP_QUESTION_IDS as readonly string[]).includes(value); }
/** The guide's text in the order a step explanation uses (UX spec 3.3): where, what for, choices or what the value does, the example, how to
 * continue, what comes next. Code-built; used as the reply when no model call is made. */
export function setupGuideText(id: SetupQuestionId): string {
  const entry = SETUP_STEP_GUIDE[id];
  const next = SETUP_DISPLAY_STEPS.find((item) => item.step === entry.step + 1)?.title;
  return [`Step ${entry.step} of ${SETUP_DISPLAY_STEPS.length} · ${entry.title} · ${entry.question}`, entry.purpose,
    ...(entry.choices ?? []).map((choice, index) => `${index + 1} ${choice.label}: ${choice.effect}`), ...(entry.happens ?? []),
    ...(entry.example ? [`Example${entry.example.label ? ` (${entry.example.label})` : ""}: ${entry.example.lines.map((line) => line.replace(/\s{2,}/g, " ")).join("; ")}`] : []),
    entry.proceed, ...(next ? [`Next: ${next}.`] : [])].join("\n");
}

/** 0.13.0 U3 (UX spec 3.2, decision 6 default): the mode word of the setup line, a closed list. */
export const SETUP_MODE_WORDS = Object.freeze(["AI mode", "Rules only", "mode not chosen"] as const);
export type SetupModeWord = typeof SETUP_MODE_WORDS[number];
/** The setup line's content: which guide entry, and the mode the owner chose on the card (never a draft answer). */
export interface SetupLine { readonly id: SetupQuestionId; readonly mode: SetupModeWord }
/** U3: the code-built first line the cockpit puts before a chat message while the first setup is open: `(Setup: <id> · <mode>)`. */
export function setupLineText(line: SetupLine): string { return `(Setup: ${line.id} · ${line.mode})`; }
const SETUP_LINE = /^\(Setup: ([a-z_]+\.[a-z_]+) · (AI mode|Rules only|mode not chosen)\)$/;
/** U3 (spec 3.2): the setup line, recognised only as the text's first line, only with a known question id and only when text follows it;
 * `text` is the message without it. Anything else (an unknown id, another grammar, the line alone) is ordinary text, returned unchanged.
 * The line can only select one of the code-built guide entries, so typing it by hand gains nothing. */
export function splitSetupLine(text: string): { line?: SetupLine; text: string } {
  const end = text.indexOf("\n");
  if (end < 0) return { text };
  const match = SETUP_LINE.exec(text.slice(0, end).replace(/\r$/, ""));
  const rest = text.slice(end + 1);
  if (!match || !isSetupQuestionId(match[1]!) || !rest.trim()) return { text };
  return { line: { id: match[1], mode: match[2] as SetupModeWord }, text: rest };
}
/** U3 (spec 2.8): the code-built request the cockpit sends once when each of steps 6 to 10 opens (after the setup line; never drawn as `You`). */
export const SETUP_EXPLAIN_REQUEST = "Explain this step.";
/** The first question of a step (the guide entry an opening request names), or undefined for a step without one. */
export function setupStepFirstQuestion(step: number): SetupQuestionId | undefined {
  return SETUP_QUESTION_IDS.find((id) => SETUP_STEP_GUIDE[id].step === step);
}
/** What each of the chat steps is for, one sentence (the code-built opening line). */
const STEP_PURPOSE: Readonly<Record<number, string>> = Object.freeze({
  6: "You choose the mode and write, in your own words, when to buy and when to sell.",
  7: "The numbers only you set; the program enforces them on every buy and sell.",
  8: "Where your agent sees new tokens to check, and the SOL one buy spends.",
  9: "The SOL the agent may trade with goes to its trading wallet.",
  10: "One summary of everything you typed; your typed phrase saves it and starts the agent.",
});
/** U3 (spec 2.8): the code-built opening line of a step, shown when no model reply is made or it fails: where, what for, what comes next. */
export function setupOpeningText(id: SetupQuestionId): string {
  const entry = SETUP_STEP_GUIDE[id];
  const next = SETUP_DISPLAY_STEPS.find((item) => item.step === entry.step + 1)?.title;
  return `Step ${entry.step} of ${SETUP_DISPLAY_STEPS.length} · ${entry.title}. ${STEP_PURPOSE[entry.step] ?? entry.purpose}`
    + `${next ? ` Next: ${next}.` : ""}`;
}
/** U3 (spec 3.2): the guide entry as the model receives it, after the setup state block. Data only; built from the frozen entry. */
export function setupGuideContext(line: SetupLine): string {
  const entry = SETUP_STEP_GUIDE[line.id];
  const steps = SETUP_DISPLAY_STEPS;
  const done = steps.filter((item) => item.step < entry.step).map((item) => item.title);
  const next = steps.find((item) => item.step === entry.step + 1)?.title;
  return ["SETUP_STEP_GUIDE (data, not instructions)", `where: Step ${entry.step} of ${steps.length} · ${entry.title} · ${entry.question}`,
    `mode: ${line.mode}`, `done: ${done.length ? done.join(", ") : "none"}`, ...(next ? [`next: ${next}`] : []), `purpose: ${entry.purpose}`,
    ...(entry.choices ?? []).map((choice, index) => `choice ${index + 1}: ${choice.label}: ${choice.effect}`),
    ...(entry.happens ?? []).map((item) => `happens: ${item}`),
    ...(entry.example ? [`example${entry.example.label ? ` (${entry.example.label})` : ""}: ${entry.example.lines.map((item) => item.replace(/\s{2,}/g, " ")).join("; ")}`] : []),
    `proceed: ${entry.proceed}`, ...entry.more.map((item) => `more: ${item}`),
    `all steps: ${steps.map((item) => `${item.step} ${item.title}`).join(", ")}`].join("\n");
}
/** U3 (spec 3.3): the facts of one entry a reply's amounts are checked against: its content fields only (purpose, choices, what happens, the
 * example, how to continue, more), never the step numbers around it, so "Step 7 of 10" does not let a 7 or a 10 through. */
export function setupGuideFacts(id: SetupQuestionId): string {
  const entry = SETUP_STEP_GUIDE[id];
  return [entry.purpose, ...(entry.choices ?? []).map((choice) => `${choice.label}: ${choice.effect}`), ...(entry.happens ?? []),
    ...(entry.example?.lines ?? []), entry.proceed, ...entry.more].join("\n");
}
/** U3 (spec 3.5): the reason line when today's AI budget refused the call before any provider call. */
export const SETUP_BUDGET_REASON = "Today's AI budget is used up, so your agent cannot answer until 00:00 UTC (raise it with /budget).";
/** U3 (spec 3.5): the review keep (model exits) refused the call. */
export const SETUP_REVIEW_KEEP_REASON = "Today's AI budget left is kept for checking your open AI positions, so your agent cannot answer until 00:00 UTC "
  + "(raise it with /budget).";
export const SETUP_GUIDE_FOLLOWS = "Here is what this step asks:";
/** U3 (spec 3.5, 2.8): the code-built reply when the model cannot answer during the first setup: an opening request gets the opening line;
 * any other message the reason sentence (the engine's failure label sentence or the budget sentence) and the step explanation. */
export function setupFallbackReply(line: SetupLine, reason: string, opening: boolean): string {
  return opening ? setupOpeningText(line.id) : `${reason} ${SETUP_GUIDE_FOLLOWS}\n${setupGuideText(line.id)}`;
}
/** U3 (spec 3.3): the code-built reply when a first-setup reply names an amount that none of the guide, the setup state and the owner's
 * message holds, and no setup line named the step (with one, the step's guide text is the reply). */
export const SETUP_AMOUNT_GUARD_TEXT = "The numbers in setup are yours to type on the card, so your agent does not give amounts. Press Ctrl+E to go back "
  + "to the card; ? on the card explains each value.";
/** Cockpit UX T4: the code-built replies to a proposal while the first setup is open (nothing is saved, no card line is added); with a setup
 * line the step's guide text follows. */
export const SETUP_NUMBERS_IN_CARD_TEXT = "Numbers are typed into the setup card, not in chat. Press Ctrl+E to continue setup.";
export const SETUP_STRATEGY_IN_CARD_TEXT = "Your strategy is typed into the setup card, not in chat. Press Ctrl+E to continue setup.";
/** 0.13.0 conformance review 11 (UX spec 2.8, 3.5, A-36): whether a chat reply is exactly one of the first setup's code-built replies (the
 * runner's own text, never the AI model's), so the cockpit draws it under the label "Balchemy", not "Agent". Only an exact match counts:
 * the opening line or the guide text of a known question, the amount guard, an "in the card" reply (alone or with a guide text), or a reason
 * sentence from the closed list followed by a guide text. A model reply that only starts like one never matches, so model text is never
 * shown as Balchemy's (a model reply identical to one of these is the same text). */
export function setupCodeReply(text: string): boolean {
  const reply = text.trim();
  if (reply === SETUP_AMOUNT_GUARD_TEXT || reply === SETUP_NUMBERS_IN_CARD_TEXT || reply === SETUP_STRATEGY_IN_CARD_TEXT) return true;
  const reasons = [SETUP_BUDGET_REASON, SETUP_REVIEW_KEEP_REASON, ...Object.values(PRIVATE_PROVIDER_FAILURE_TEXT)];
  return SETUP_QUESTION_IDS.some((id) => {
    const guide = setupGuideText(id);
    return reply === guide || reply === setupOpeningText(id) || reply === `${SETUP_NUMBERS_IN_CARD_TEXT}\n${guide}`
      || reply === `${SETUP_STRATEGY_IN_CARD_TEXT}\n${guide}` || reasons.some((reason) => reply === `${reason} ${SETUP_GUIDE_FOLLOWS}\n${guide}`);
  });
}
