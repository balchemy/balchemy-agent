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
