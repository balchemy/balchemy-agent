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
npm install -g balchemy@0.13.0
balchemy
```

Install an exact version, as above, never an unpinned name or the `latest` tag.
Compare the version with the one named on
<https://balchemy.ai/docs/hub/agent-onboarding>, which Balchemy keeps current.
Just want to try it once? `npx balchemy@0.13.0` runs it without installing. The
install is the primary path because the runner is a long-running process that
manages a trading wallet, and a cached one-shot copy can run a stale version.
To update later, install the version that page names the same way and restart
the runner.

It needs Node.js 20 or newer on macOS or Linux with glibc. Windows and Alpine/musl are not supported
yet (`balchemy doctor` checks your setup).

Version `0.13.0` pairs with `@balchemyai/agent-sdk@0.11.0` and
`@balchemyai/agent-rules@2.1.0`.

## What happens on first run

`balchemy` opens a chat cockpit in your terminal. The local runner starts by
itself and the agent is not armed, so nothing can trade until you start it at
the end. Setup is one list of ten steps; every card shows `Step x of 10`, says
what the step is, numbers each choice with what it does, and shows an example
(examples are format only, not advice). Press `?` on an empty answer for more
about the step. Esc goes back one question; your typed answers are kept.

1. **Name**: name the agent (`main` by default).
2. **AI model**: choose OpenAI, Anthropic or OpenRouter, paste your own API key
   (hidden, checked at once), then pick a model by its number.
3. **AI budget**: the most your AI model may cost per day, in US dollars. When
   it is used up, stop-loss and take-profit keep running; checks of new tokens
   leave 20% of it for your chat.
4. **Trading wallet**: create or import the agent's own Solana wallet on this
   computer, protected by your passphrase. Back up its secret key.
5. **Hub link**: one Hub visit: sign in with your Hub wallet, type the code your
   terminal shows, and sign your signed ceiling in the browser.
6. **Strategy**: AI mode (your AI model judges what the program cannot measure)
   or Rules only (just the program), then your own words: when to buy and when
   to sell. A stop-loss is required.
7. **Limits**: Max per buy, Max per day, Max in open trades, Max coins at once
   and the Daily loss stop. Only you set them; the program enforces them.
8. **Sources and buy size**: where the agent looks for new tokens, and the SOL
   one buy spends.
9. **Fund**: send SOL to the trading wallet (its address and a QR code).
10. **Confirm and start**: one typed `START` for the whole summary saves
    everything and lets the agent trade by itself (your passphrase at most
    once). If the runner's own check differs from the summary, everything stays
    saved and the arm card follows, with its own review, a typed `ARM <agent>`
    and your passphrase.

From step 6 on, the chat is open beside the card (Ctrl+E switches): your agent
explains the step, its choices and the example, while saving and confirming
stay on the card.

After a restart, the stop-loss and take-profit of positions an armed agent
opened need a fresh connection grant from Balchemy; while Balchemy refuses it or cannot
be reached, they wait.

## Safety model

- Your model key and the trading wallet's private key stay on your computer,
  encrypted with your passphrase. A chat message that looks like a key or seed
  phrase is stopped before it reaches the model (best effort: never paste
  secrets into chat).
- Balchemy builds unsigned swaps. The runner validates and simulates them, then
  signs locally.
- Deterministic checks gate every buy: your confirmed strategy, your limits
  and your signed ceiling. The AI model reads and proposes; it cannot save,
  confirm or arm anything.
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
your agent keeps using the signed ceiling you sign in Hub, and a plan without a
stop-loss is refused.

Once they are on:

- The limits override your strategy. A plan can be stricter than a limit, never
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
API keys, your strategy text, chats, wallet or token addresses,
absolute file paths, home-directory names or error message text. Details, storage and retention:
<https://balchemy.ai/privacy#cli-telemetry>.

## Cockpit commands

Type them in the input line. Text in a model reply or a feed line is never a
command. `/help` (or `?`) shows this list.

| Command | What it does |
|---|---|
| `/pause` | Stop new buys now. Sells and stop-loss keep running. |
| `/resume` | Turn paused buys back on. After `/stop` it opens a card and asks you to type `RESUME`. |
| `/stop` | Stop the agent now, sells and stop-loss too. Warns first when it has positions. |
| `/arm` | Let the agent trade by itself. A card asks you to type `ARM <agent>` and your passphrase. |
| `/strategy` | Show your strategy. `/strategy change` opens the card. |
| `/limits` | Show your limits. `/limits 0.1 0.5` sets Max per buy and Max per day. Lower works at once; higher opens a card. |
| `/budget` | Show today's AI budget and use. `/budget 5` sets it. Lower works at once; higher opens a card. |
| `/model` | Show or change the AI model. |
| `/sources` | Choose where the agent looks for new tokens (Telegram and Discord sources: on your Hub page). |
| `/status`, `/positions`, `/checks`, `/wallet` | State and today's numbers, the coins the agent holds, the last 100 tokens checked without a buy and why, the trading wallet address with a QR code and balance |
| `/agents`, `/new`, `/backup` | Switch to another agent, set up another one, show the trading wallet's secret key again (asks your passphrase) |
| `/settings`, `/lang`, `/help`, `/exit` | Settings (Ctrl+S), the language your agent answers in, this list, leave (the runner keeps running) |

Keys: Enter sends, Esc goes back, Ctrl+E switches between the chat and the card,
PgUp/PgDn scroll, Ctrl+S opens settings, Ctrl+N agents, Ctrl+Q or Ctrl+C leaves
(it asks first). Run `balchemy` again to continue.

The feed in the chat gives each source one line that counts the tokens checked
in the last 10 minutes and the most common reason none was bought; buys, sells,
stop-losses and take-profits each get their own line.

## Runner commands

`balchemy runner --help` lists them all. The common ones:

```bash
balchemy runner status [id]           # Runner, version, Hub connection, agents
balchemy runner start [id ...]        # Start, not armed; bare start resumes known agents
balchemy runner stop <id>             # Stop one agent
balchemy runner shutdown              # Stop the runner and every agent
balchemy runner wallet <id> lock      # Also: create | import | unlock | status | limits
balchemy runner rpc <id> status       # Balchemy's Solana connection (read-only)
balchemy runner rpc <id> remove       # Delete an RPC an older version saved (asks your passphrase)
balchemy runner arm <id>              # Arm live trading from the CLI
balchemy runner disarm <id>           # Disarm immediately
balchemy runner trades <id>           # Local signed-trade journal (read-only)
balchemy runner positions <id>        # Local positions (read-only)
balchemy doctor --runner              # Read-only runner health check
```

## Platform limits

- AI mode: when your strategy leaves a buy or a sell to your AI model, your
  own AI model judges only inside the hard limits the runner's code enforces:
  your limits and signed ceiling, the compiled stop-loss and take-profit,
  your sources and every check before signing. It never sets or loosens a
  limit, and stop-loss and take-profit always decide first.
- The model runs on your own API key and stays inside your AI budget ($5 a
  day by default). If the model cannot be reached or the budget is spent, no
  new AI buy starts; stop-loss and take-profit exits keep running.
- One-off buys from chat: ask in the chat, for example "buy BONK 0.1 SOL".
  Type one amount in SOL by hand with the digits 0 to 9 (a point, never a
  comma, for a fraction), like 0.5 SOL (not 0,5 or .5), and leave out words
  like half, twice or again, counts, multiples in digits such as 2x, a percent, any other number
  and hidden or unusual characters in the message: any other amount is never
  bought. The coin is one of a few
  well-known names or the full address (CA) you paste. The plan card shows the buy beside your own words; it is made only
  after you type `YES` and your trading wallet passphrase on its row within 2
  minutes, and only while your strategy is in AI mode and the agent is armed
  (the card says so before it asks). Every limit and check still applies.
- Still switched off in this version: sell conditions written in chat (chat
  exits), the signed guardrails above and token data facts for research.
- The runner does not start again after a reboot, and it does nothing while the
  computer sleeps. Run `balchemy runner start` after a restart.
- A running runner keeps the version it started with. After an upgrade run
  `balchemy runner shutdown`, then `balchemy runner start`. A restart locks the
  trading wallet and disarms the agent; afterwards unlock the wallet and arm
  the agent again (`/arm`), or stop-loss and take-profit stay off.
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
