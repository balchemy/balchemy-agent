/** A1 (owner decision of 22 Nov 2026): example directives replace the three strategy templates. They are inspiration only: the owner
 * writes their own directive, and a number copies one in as a starting text. Each compiles clean under the 1.3.0 grammar and names
 * neither "new pairs" nor a launchpad (A0 of 22 Nov 2026: those words hold every signal at strategy_facts_missing); a0-template-hold.spec.ts
 * proves each one reaches the model with passing facts. None is a DCA plan (DCA buying is held).
 * Kept under runner/ (moved from cockpit-setup.ts, which re-exports it) so the chat guide shows the same accepted phrasings when it
 * rewrites a directive the rule compiler would hold (canary finding 19, 26 Nov 2026). */
export const SETUP_EXAMPLE_DIRECTIVES = Object.freeze([
  { id: "quick", title: "Quick exits on liquid tokens",
    text: "liquidity at least 10k; stop loss at 15%; take profit 50% of position at 2x; max 3 positions at a time" },
  { id: "trail", title: "Ride a move with a trailing stop",
    text: "liquidity at least 50k; stop loss at 10%; trailing stop 15% after +30%; max 2 positions at a time" },
  { id: "volume", title: "Active tokens, a fixed small buy",
    text: "volume in the last hour at least 50k; buy 0.05 SOL; take profit 100% of position at 2x; stop loss at 30%; max 3 positions at a time" },
] as const);
/** 0.13.0 U2 (UX spec 2.8, A-24): the AI-mode examples. Each is built only from clauses of the three proven examples above plus the one
 * judged phrase the setup card already names ("buy only when buyers keep coming in"), so each has exactly one part the owner's AI model
 * judges and every other part is measured by the program. None names "new pairs" or a launchpad, and none carries a SOL amount (the owner
 * types the buy size). cockpit-setup-guide.spec.ts proves each compiles clean in the judgment tier with exactly that one judged part.
 * `measures`: what the program measures, as the card shows it. Placeholders, not advice. */
export const SETUP_EXAMPLE_JUDGED_PHRASE = "buy only when buyers keep coming in";
export const SETUP_EXAMPLE_DIRECTIVES_AI = Object.freeze([
  { id: "steady", title: "Liquid tokens with steady buying", measures: "liquidity, stop-loss, take-profit, positions",
    text: "liquidity at least 10k; buy only when buyers keep coming in; stop loss at 15%; take profit 50% of position at 2x; max 3 positions at a time" },
  { id: "ride", title: "Ride a move while buying holds", measures: "liquidity, stop-loss, trailing stop, positions",
    text: "liquidity at least 50k; buy only when buyers keep coming in; stop loss at 10%; trailing stop 15% after +30%; max 2 positions at a time" },
  { id: "active", title: "Active tokens with steady buying", measures: "volume, take-profit, stop-loss, positions",
    text: "volume in the last hour at least 50k; buy only when buyers keep coming in; take profit 100% of position at 2x; stop loss at 30%; max 3 positions at a time" },
] as const);
