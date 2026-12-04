<h1 align="center">
  <img src="https://www.balchemy.ai/images/balchemy-logo.svg" alt="Balchemy" width="240" />
</h1>

<p align="center">
  <strong>Balchemy CLI</strong><br/>
Set up and manage private local agents, connect your model, and review rules and research.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/balchemy"><img src="https://img.shields.io/npm/v/balchemy?color=blue&label=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/balchemy"><img src="https://img.shields.io/npm/dt/balchemy?color=green" alt="npm downloads" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen" alt="node version" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="license" />
  <a href="https://balchemy.ai"><img src="https://img.shields.io/badge/platform-live-balchemy.ai-purple" alt="platform" /></a>
</p>

---

## Quick start

```bash
npm install -g balchemy@0.12.0
balchemy
```

Install an exact version, as above, never an unpinned name or the `latest` tag.
Compare the version with the one named on
<https://balchemy.ai/docs/hub/agent-onboarding>, which Balchemy keeps current.
Just want to try it once? `npx balchemy@0.12.0` runs it without installing. The
install is the primary path because the runner is a long-running process that
manages a trading wallet, and a cached one-shot copy can run a stale version.
To update later, install the version that page names the same way and restart
the runner.

It needs Node.js 20 or newer on macOS or Linux with glibc. Windows and Alpine/musl are not supported
yet (`balchemy doctor` checks your setup).

Version `0.12.0` pairs with `@balchemyai/agent-sdk@0.11.0` and
`@balchemyai/agent-rules@2.1.0`.

## What happens on first run

`balchemy` opens a chat cockpit in your terminal. The local runner starts by
itself in shadow mode, so nothing can trade until you arm it. Setup goes in this
order:

1. Name the agent (`main` by default).
2. AI model: choose OpenAI, Anthropic or OpenRouter, paste your own API key
   (hidden, checked at once), then pick a model.
3. Daily AI budget in US dollars ($5 by default). It caps the agent's own AI
   API cost per UTC day.
4. Trading wallet: create or import a local Solana wallet for the agent.
5. One Hub visit: sign in, type the code your terminal shows on the pairing
   page (it links the runner to your Hub account; no code is in the link), and
   sign your SOL spend ceiling in the browser.
6. Chat and the setup card (Ctrl+E): strategy and rules (a stop-loss is
   required), signal sources, spend limits, buy size and funding, then one typed
   `START` for the whole summary: it saves everything and starts live trading
   (your passphrase at most once). The runner compares its own check with the
   summary first; if anything differs, everything stays saved and the arm card
   follows, with its own review, a typed `ARM <agent>` and your passphrase.

## Safety model

- Your model key and the trading wallet's private key stay on your computer,
  encrypted with your passphrase. A chat message that looks like a key or seed
  phrase is stopped before it reaches the model (best effort: never paste
  secrets into chat).
- Balchemy builds unsigned swaps. The runner validates and simulates them, then
  signs locally.
- Deterministic checks gate every buy: your confirmed rules, your spend limits
  and your signed spend ceiling. The AI model reads and proposes; it cannot
  save, confirm or arm anything.
- `/pause` stops new buys but leaves an armed agent armed, so stop-loss and
  take-profit exits keep running. `/stop` stops everything, exits included.
- Lowering risk acts at once. Raising it (a higher budget or limit, `/arm`,
  rule changes) opens a card with its own typed confirmation.

## Guardrails (ship switched off)

Five limits you sign with your own wallet are built into the runner: a
bankroll, the most SOL in one trade, the most SOL in open trades, the most open
trades and the deepest stop-loss. **The first release that contains them
ships with them switched off**; earlier releases, including 0.9.0, do not have
them. Until a later release switches them on, none of these limits is active,
your agent keeps using the spend ceiling you sign in Hub, and a plan without a
stop-loss is refused.

Once they are on:

- The limits override your directive. A plan can be stricter than a limit, never
  looser. The review card shows both numbers where a limit changes the plan.
- Tightening a limit acts at once; tightening the stop-loss while a position is
  open asks for your passphrase. Loosening up to what you signed asks for your
  passphrase, and going above it needs a new wallet signature in Hub.
- Stop-loss and take-profit exits run only while the computer is on, the runner
  is running and the wallet is unlocked. A stop-loss is a trigger, not a
  guarantee; the bankroll is the hard limit.
- Disarm and Stop from Hub also stop the exits. Anyone who can use your
  signed-in Hub session can send them.
- A DCA add is refused while the signed daily limit is no limit.
- Do not go back to an older CLI after guardrails have been signed. An older CLI
  cannot read the newer spend record: new buys stay refused, recovery commands
  do not work, arming for exits only can be refused (which leaves open
  positions unwatched), and it reports recovery as required when it meets the
  authority-mark file. Disarm and review open positions first.

## Telemetry

**Status: not active.** No released version of this CLI sends telemetry today.
A later release is planned to send a small set of error and usage facts to
Balchemy, and that sending will not be optional and will have no off switch. The
CLI will show a notice before it sends anything, and it sends nothing until the
notice has been shown. The privacy text is a draft pending legal review; this
README makes no claim of legal approval.

What it will send, from closed lists only: an error code and error class,
stack frames from Balchemy's own packages (file name relative to the package
and line number),
CLI, SDK and Node versions, operating system and CPU architecture, command
names with success or failure and a coarse duration, runner start, stop, crash,
arm and disarm events, and summary counts of the runner's own blockchain reads
and checks (per read lane: reads refused for rate limits and those refused by
the runner's own read budget; buys and DCA orders stopped before signing
because the price-curve read gave no usable result). There is no install ID,
account ID or agent ID. Like any request, it reaches Balchemy's servers from
your IP address; the server keeps a per-address request counter for about a
minute to limit abuse.

What it never sends: private keys, passwords, passphrases, seed phrases, model
API keys, your rules or directive text, chats, wallet or token addresses,
absolute file paths, home-directory names or error message text. Details, storage and retention:
<https://balchemy.ai/privacy#cli-telemetry>.

## Cockpit commands

Type them in the input line. Text in a model reply or a feed line is never a
command.

| Command | What it does |
|---|---|
| `/agents`, `/new` | List and switch agents (Ctrl+N); add and set up a new one |
| `/pause`, `/resume`, `/stop` | Stop new buys; turn them back on or return to shadow mode; stop the agent |
| `/arm` | Open the arm card (checks, `ARM <agent>`, passphrase) |
| `/directive [change]` | Show the strategy or open the rules card |
| `/limit`, `/budget` | Show or set SOL spend limits and the daily AI budget |
| `/model`, `/signals`, `/lang` | AI model, launchpad signal sources, reply language |
| `/status`, `/positions`, `/wallet` | State, open positions with realized PnL in SOL, wallet address and balance |
| `/settings`, `/help`, `/exit` | Settings (Ctrl+S), commands and shortcuts (`?`), leave |

Ctrl+E opens the current card. Ctrl+Q leaves the cockpit and the runner keeps
running; run `balchemy` again to continue. `/ask`, `/buy` and `/sell` are listed
but arrive in a later update.

## Runner commands

`balchemy runner --help` lists them all. The common ones:

```bash
balchemy runner status [id]           # Runner, version, Hub connection, agents
balchemy runner start [id ...]        # Start in shadow mode; bare start resumes known agents
balchemy runner stop <id>             # Stop one agent
balchemy runner shutdown              # Stop the runner and every agent
balchemy runner wallet <id> lock      # Also: create | import | unlock | status | limits
balchemy runner rpc <id> set          # Your own Solana RPC (advanced)
balchemy runner arm <id>              # Arm live trading from the CLI
balchemy runner disarm <id>           # Disarm immediately
balchemy runner trades <id>           # Local signed-trade journal (read-only)
balchemy runner positions <id>        # Local positions (read-only)
balchemy doctor --runner              # Read-only runner health check
```

## Platform limits

- AI mode: when your confirmed rules leave a buy or a sell to the model, your
  own model decides only inside the hard limits the runner's code enforces:
  your spend limits and signed ceiling, the compiled stop-loss and take-profit,
  your signal sources and every check before signing. It never sets or
  loosens a limit, and stop-loss and take-profit always decide first.
- The model runs on your own API key and stays inside your daily AI budget
  ($5 by default). If the model cannot be reached or the budget is spent, no
  new AI buy starts; stop-loss and take-profit exits keep running.
- Still switched off in this version: chat plans, one-off buys from chat, chat
  exits, the signed guardrails above and token data facts for research.
- The runner does not start again after a reboot, and it does nothing while the
  computer sleeps. Run `balchemy runner start` after a restart.
- A running runner keeps the version it started with. After an upgrade run
  `balchemy runner shutdown`, then `balchemy runner start`. A restart locks the
  trading wallet and disarms the agent; unlock the wallet again afterwards.
- Stop-loss and take-profit exits run only while the computer is on, the runner
  is running and the wallet is unlocked.
- Disarm and Stop sent from Hub also stop those exits.
- The runner keeps no log file in this version. Use `runner status`,
  `runner trades`, `runner positions` and `doctor --runner`.

## Removed commands

Version 0.9.0 removed the earlier external MCP connection model and its
commands: `legacy`, `start`, `tui`, `list`, `control`, `agent`, `auth`,
`config`, `context` and `docker`. They now print a short notice and exit; run
`balchemy` instead. The CLI no longer reads `agent.config.yaml` or the old
`~/.balchemy/agents.enc` credential file, and it does not delete that file. The
cockpit and the runner commands above are the only way to run an agent.

## Links

- [Platform](https://balchemy.ai)
- [Documentation](https://balchemy.ai/hub/docs)
- [npm: balchemy](https://www.npmjs.com/package/balchemy)
- [X: @balchemyai](https://x.com/balchemyai)

## License

MIT
