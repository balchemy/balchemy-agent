# Changelog

All notable changes to `balchemy` (the Balchemy CLI) are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [0.12.0] — 2026-12-04

### Added: AI mode is switched on

- When your confirmed rules leave a buy or a sell to the model, your own model now decides, and only inside the hard limits the runner's code enforces: your spend limits and signed spend ceiling, the compiled stop-loss and take-profit, your signal sources and every check before signing. The model never sets or loosens a limit. It buys only up to the size your rules allow and sells part or all of an AI-mode position only as your own sell rule says. Stop-loss and take-profit always decide first.
- Rules you confirmed as readings (rules compiler 1.7.0) can now run in AI mode.
- When every buy sentence of your strategy has a condition and none of them holds for a coin, the model is instructed to skip it, and a missing entry filter is never a reason to buy. This is an instruction to the model, not a code check; your limits and stop-loss still bound every buy.
- A sell sentence such as "sell all when momentum fades" is meant to read as your own sell of everything, at a time the model judges. Before you confirm, check the sell lines on the setup card: a line under "SELLS YOU LEFT TO THE AI", or one that says the AI may sell a quarter, half or all, means the model read your sentence as leaving the amount to it.
- The model runs on your own API key and stays inside your daily AI budget ($5 by default). If the model cannot be reached or the budget is spent, no new AI buy starts; stop-loss and take-profit exits keep running.
- You can now set the most SOL in open trades and a daily loss stop. Only you set them; a looser value asks your trading wallet passphrase, and the model never sets or loosens one.
- Still switched off in this release: chat plans, one-off buys from chat, chat exits, the signed guardrails, token data facts for research and telemetry.
- Going back: only to 0.11.0, never to an older version. 0.11.0 cannot run AI mode, so for an agent whose strategy is in AI mode it would run no stop-loss or take-profit: first sell every open position of such an agent, then run `balchemy runner shutdown`.

### Changed: kernel limit changes

- The most in open trades and the daily loss stop (both can be set from this release): the 0.11.0 note named only a new value looser than at your last seal. From this release a change that sets or removes one also asks your trading wallet passphrase whenever that seal cannot be checked (unreadable or changed on this computer), and is refused while your trading wallet is locked or unreadable, until you unlock it or it can be read again.

## [0.11.0] — 2026-12-03

### Changed: AI sells and the kernel limits (both ship switched off)

- Also switched off with AI sells: an AI sell is dropped when the agent was disarmed, re-armed, paused or stopped since its AI check, with its own message that promises no exit (the "your stop-loss and take-profit act" message is kept for agents held to exits only); a position whose AI sells are paused for 60 minutes is not checked; the AI check is told how many AI sells are really left (per position, per coin and the room kept for your exits).
- The most in open trades and the daily loss stop (setting one ships switched off): a change that sets or removes one asks your trading wallet passphrase whenever the new value is looser than at your last seal, even if the value on this computer was changed outside Balchemy. A saved limits change whose seal was not renewed no longer also says new entries are on again. While setting them is off, the cockpit's unbreakable limits card names the command that removes a limit still saved on this computer.

### Changed: chat plan checks (chat plans ship switched off)

- A chat plan made while your agent had no confirmed strategy, or one that could not be read, no longer runs when it has a buy, sell or exit step; a plan of reports only still runs. A digit the program cannot read (not 0-9) now refuses the whole message wherever it stands. A step whose coin is named outside its own words says so on its row; SOL and USDC are never taken as the coin by name (paste the address). A share or multiple word beside a buy amount now asks on the buy's row instead of blocking the plan's reports. A plan saved by an earlier build whose rows change this way does not read and must be sent again.

### Added: your yes on one chat plan step (one-off buys ship switched off)

- The runner can record your own yes on one buy step of a chat plan, exactly as the card showed it (its numbers and their roles, its questions and the unused numbers of your message). The yes counts only until 2 minutes after the plan was shown, only on an AI-mode strategy, only while your agent stays as it was (not armed, disarmed or stopped since), and only in the runner that took it: a restart, a second use or a plan file changed on this computer never makes it count. A step whose own text says it is not available (every exit step in this release) takes no yes. It needs your typed YES and your trading wallet passphrase on this computer; a chat message, an AI reply or Hub can never give it, and each step takes one yes only. It ships switched off with one-off buys (while off, the runner refuses it before asking for any passphrase), and nothing is bought or sold from chat in this release. A plan holding such a yes, or made while one-off buys are on, cannot be read by an older CLI, which then never runs it.

### Added: a one-off buy from your yes on a chat plan (one-off buys ship switched off)

- With one-off buys on, your yes on a buy step buys that coin once, through every limit a strategy buy passes (your daily limit, your most per buy, your max positions, your open-trades limit and daily loss stop, the AI review holds, the platform fee on the buy, one buy at a time). It works only on an AI-mode strategy, never asks for your strategy's filters, and the position always opens with your strategy's exits and your own stop-loss. The buy step shows its SOL amount; if your per-buy amount changes after you saw it, nothing is bought. Your yes is checked again right before the signature: after its 2 minutes, or once your agent was armed, disarmed or stopped, nothing is signed. A buy is never sent twice, also after a restart. It ships switched off (D-20261202-16) and needs a Balchemy server that accepts the one-off buy request. The one-off buy records live in their own file, which older CLIs never open: once a one-off buy has landed, go back only to a CLI that knows them, or its position does not open automatically and new buys stay held.

- Review R3: a one-off buy also obeys your strategy's trades-per-day and buys-per-token limits, as every other buy does. While one-off buys are on, `balchemy runner status` and the cockpit show why the last one-off buy was not made. No screen in this release sends your yes on a chat plan row yet, so the texts that say what a yes does are built in but not shown.

- Review R3-8: a buy row of a plan made by this release also shows the terms it buys on: your setup's slippage, your most per buy and daily limit when the plan was made (each checked again when it buys), and the fee basis known before the swap (Balchemy's swap fee comes out of the amount shown, and your runner refuses a rate above 1.5%; the Solana network fee is paid on top and is only estimated when the swap is signed). Your yes covers those terms: a buy whose slippage setting changed after the card, or a row that could not show its slippage, is never made. A plan saved by this release does not read in an earlier build.
- Owner decision of 3 Dec (L7): when your confirmed strategy asks for your approval before a trade, your own typed yes with your trading wallet passphrase on a one-off buy row is the approval of that one buy; no second approval is asked, and a strategy buy on such a strategy is still not made. Arming still needs a strategy that trades without asking, so this has no effect yet.

### Added: a chat exit on an AI-bought position (AI sells ship switched off)

- The runner keeps a chat exit you approved in its own file, for the life of the position it is set on, and reads it whatever its switches. Only the AI position check, which ships switched off with AI sells, ever acts on one: it may cite that exit for that position only, and the program sells the share you approved, never a share the AI states. Your stop-loss and take-profit decide first, the exit counts toward the 4 AI sells of the position, and a position that was not AI-bought is never sold by it.
- With chat exits on (they ship switched off, beside chat plans and AI sells), a chat plan's exit row asks for your own typed yes and your choice: keep it on the coin's price, liquidity, volume and holder numbers, or remove it. A kept exit after a buy is set on the position that plan's buy opens; a kept exit "while you hold it" is set on the AI-bought positions of the coin you hold at your yes, and your yes is refused if you hold none, hold one the AI did not buy, or hold more than 8. The yes counts only until 2 minutes after the plan was shown, as for a buy.
- Review R3: a kept chat exit is sealed with your trading wallet's key at your yes (your wallet must be unlocked), and the runner offers no chat exit to an AI position check while any kept exit's seal does not verify, so a chat exit record written outside your yes is never offered to it. A chat exit is kept only on a position the AI checks, one bought under a strategy with a confirmed sell rule; on any other position your yes is refused and only its stop-loss and take-profit sell it.

- Review R3 recheck N1: a chat exit set "after the buy" binds only the position that buy itself opened (its entry carries that buy's own digest), so a one-off buy record written outside your yes can never point the exit at another AI-bought position of the same coin.

### Changed: chat exits you can withdraw, with their own hold reasons (chat exits ship switched off)

- New command `balchemy runner chat-exits <agent>` lists your standing chat exits with their `cx_` ids (it changes nothing and asks no passphrase), and `balchemy runner chat-exits <agent> withdraw <cx_id|all>` withdraws one or all of them with your trading wallet passphrase. While chat exits are off in this version it only says so; the runner refuses both requests before it asks for any passphrase.
- Withdrawing a chat exit also drops any AI sell the AI check already proposed under it, and an AI sell that cites a chat exit checks again, right before it acts, that the exit is still set for that position. A dropped one shows "you withdrew it or it was no longer set" on the position's AI line.
- A one-off buy row whose slippage setting is above 50% (the most a buy may use) now says it buys nothing and does not take your yes, instead of showing the higher figure and failing only when it would build.

- The runner can record your withdrawal of one standing chat exit, or of all of them, only with your trading wallet passphrase over your own runner socket (`balchemy runner chat-exits <agent> withdraw <cx_id|all>`). The withdrawal is tagged with your trading wallet's key and the stored chat exits are sealed as a whole, so an edit to the file outside Balchemy (a record added, changed or removed, or a withdrawal deleted) stops every chat exit until you withdraw all of them, instead of bringing a withdrawn one back. Putting back a whole earlier copy is covered by the mark file below. Chat exits are new in this release; a later CLI that cannot read a newer chat exit file holds new AI buys instead of guessing.
- Review B2: the runner also keeps a small mark file beside your chat exits, tagged with the same trading wallet key and written before each change, that names the newest sealed copy. An earlier copy of the chat exit file put back outside Balchemy (to bring a withdrawn exit back) no longer verifies: every chat exit stops until you withdraw all of them. A process of your own OS user that puts back both files together is not caught on this computer.
- New AI buys wait with their own reason when your chat exits cannot be checked: your trading wallet is locked (`chat_exits_locked`: unlock it), or a stored chat exit failed its check (`chat_exits_unverified`: withdraw all chat exits). A missing or unreadable trading wallet also shows `chat_exits_unverified`. A chat exit file edited while the runner runs shows `chat_exits_unverified` too; withdrawing all of them clears it without a restart when the edited file can still be read, and a damaged or half-missing file keeps new AI buys waiting until it is repaired. A one-off buy waits for a locked wallet instead of ending. These reasons reach Hub through the SDK's longer list; an older backend answers 400 to them, so deploy the backend before releasing this CLI or the SDK.
- This CLI also reads a stored hold reason it never writes yet: `approval_before_trade`, for a strategy that asks for your approval before each trade, so its signals would wait without an AI call should a later release let such an agent run one-off buys. A later CLI that writes it can be rolled back to this one. It reaches Hub through the SDK's longer list.

### Changed: four hold reasons reach Hub (D-20261202-18)

- The decision report names the daily loss stop and the three AI position check holds (capacity, not running, budget kept) instead of `other`, through the SDK's longer reason list. An older backend answers 400 to these reasons, so deploy the backend before releasing this CLI or the SDK.
- A pending decision report whose hold reason this CLI does not know (left by a newer CLI) is now read and sent as `other`, so going back to this CLI no longer stops that agent's decision reports. An older CLI without this reader still stops them for that agent until you upgrade again; decisions, exits and funds are unaffected.
- Switched off with AI sells: an AI check that ran while you disarmed and re-armed the agent proposes nothing under the new arm, and an AI sell that could not be made after you disarmed says the agent changed instead of saying your stop-loss and take-profit still act.

## [0.10.0] — 2026-12-03

### Install

Install an exact version, never an unpinned name or the `latest` tag. The version to install is the one named on
<https://balchemy.ai/docs/hub/agent-onboarding>.

### Added: AI sell records are read (AI sells ship switched off)

- The runner reads and finishes an AI sell of an AI-bought position (the AI sell count kept on a position and the AI sell mark kept on a journaled sell), whatever its switches. Starting a new AI sell stays switched off in this release; your stop-loss and take-profit always decide first. An older CLI cannot read these records: once it meets one it stops every automatic sell of that agent, the stop-loss included.
- The runner also reads the three new reasons a held signal may carry once AI position checks are switched on (AI positions at what the AI budget can check, AI position checks not running, the rest of today's AI budget kept for those checks). The checks themselves ship switched off. An older CLI cannot read a signal held for one of these reasons: it then cannot read the runner's signal and chat record at all, so new buys and chat stop for every agent of that runner.
- The setup card's texts for AI sells are built in and ship switched off with them: once AI sells are switched on, the START card lists each sell sentence you confirmed with the share the program sells, the sentences that cannot sell, at most 4 AI sells per position, how many open AI positions your AI budget can check, and how often the AI checks; until then the card is unchanged.

### Changed: AI-mode rules need your own stop while a position is open (shipped switched off)

- Once AI execution is switched on (it ships off), a confirm of any AI-mode rule revision, a first switch, an AI to AI edit or a rollback onto one, is refused with a new rules-channel code (`judgment_stop_required`) unless the rules state your own worst-case loss stop, while a position, an unfinished trade or an unsettled DCA add is open. Ship the cockpit and the runner daemon together: an older cockpit does not know the new code and shows its unknown-outcome text for that refusal. Nothing changes while AI execution is off.

### Added: wallet-signed guardrails (shipped switched off)

- Five limits signed with your own wallet are built into the runner: a bankroll, the most SOL in one trade, the most SOL in open trades, the most open trades and the deepest stop-loss. **They ship switched off.** None of them is active in this release; the agent keeps using the spend ceiling signed in Hub, and a plan without a stop-loss is still refused. Once they are switched on, the limits override the directive (a plan can be stricter, never looser).
- Stop-loss and take-profit exits run only while the computer is on, the runner is running and the wallet is unlocked. Disarm and Stop sent from Hub also stop the exits. A DCA add is refused while the signed daily limit is no limit.
- **Going back to an older CLI after guardrails have been signed is not safe.** An older CLI cannot read the newer spend record (new buys stay refused, recovery commands do not work, arming for exits only can be refused and leave open positions unwatched) and reports recovery as required when it meets the authority-mark file. Go back only to a release that supports guardrails, and disarm and review open positions first.

### Changed: the package is pinned

- The CLI depends on `@balchemyai/agent-sdk` and `@balchemyai/agent-rules` at exact versions, not ranges, and ships an `npm-shrinkwrap.json` that pins every third-party dependency with its integrity, including the native file-lock addon `fs-native-extensions`.
- The `repository` and `bugs` links are removed from the CLI, SDK and rules packages, and the old mirror link is removed from this README.

### Changed: one START, one pairing code, a simpler seal

- **Setup card: one typed START** (`START <agent>` when the runner has more than one agent) saves the whole summary and starts live trading. The runner's own check is first compared field by field with the summary; if anything differs, everything stays saved and the arm card follows (its review, typed `ARM <agent>` and the passphrase). Enter never starts. The guardrails card keeps CONFIRM.
- **Pairing: the terminal shows one code** to type on the pairing page (never in the link). The runner signs the page's request only when it carries that code. If a request was approved in an earlier run, the runner shows the wallet again and continues only after a typed `LINK`. Sites without the new routes keep the two-code flow, so 0.9.0 keeps working.
- **Seal card:** the address's last 6 characters are no longer typed (0.9.0 asked to "type its last 6 characters"); you still compare the whole Hub wallet address and press Enter.

### Notes

- **Planned, not in any released version:** a later CLI release will send closed-list error and usage facts (error code and class, versions, operating system, command names, runner events) to Balchemy. It will not be optional, will show a notice before sending, and never sends keys, passwords, seed phrases, rules, chats, addresses, file paths or message text. Until that release the CLI sends nothing. The privacy text is a draft pending legal review. See the README section "Telemetry".

## [0.9.0] — 2026-11-23

### Changed: the cockpit is one screen

- **Every card now opens inside the cockpit screen.** Setup steps, confirmations, the wallet, model, budget, limits, rules and arming cards no longer drop to plain terminal lines and back. Esc leaves a card (nothing is changed) and keeps it as a chip; Ctrl+E opens it again. Typed confirmation phrases and every safety check are exactly as before.
- **Secret cards are kept apart.** A new wallet key, passphrases and API keys appear only inside their card and are never written to the conversation, its memory or the AI model. Text in the chat that looks like a key is refused before it is sent.
- **Who wrote each line is always clear.** A fixed column on the left shows `You`, `Agent`, `Balchemy` or the time of a runner record; on narrow terminals body lines sit behind a rail. Text from the model, token names and server messages is stripped of terminal control, colour and direction characters, so it can never pose as a Balchemy line. `NO_COLOR` and non-UTF-8 terminals are supported.
- **Setup starts from your directive.** The three ready-made templates are replaced by example directives that do not use launchpad names or "new pairs" (which hold every buy in this version); a chosen example opens in the input to edit. Stop-loss is asked only when the directive has none, slippage is no longer asked (1%, change it under Settings > Advanced), and a buy amount in the directive is checked against the per-buy limit.
- The rules review in the cockpit is plain language instead of the raw rule JSON (`balchemy runner rules` is unchanged). `/ask`, `/buy`, `/sell`, the ChatGPT option and launchpads that are not live yet are no longer shown. The funding QR code is drawn without colour so it shows inside the card.

### Security: changes that raise risk need your wallet passphrase

- **Every change that raises risk asks for the trading wallet passphrase.** Raising a spend cap or the buy size, changing slippage, confirming rules (turning owner approval on is the exception), changing the RPC, the model, the AI budget or launchpads, raising autonomy, arming, resuming new buys, and one-off actions on positions (close, resolve, stop managing, rebind exits) now ask the passphrase in a secret card (or a hidden prompt on the command line). Before this, another program running as your user could send these changes to the runner without it. Tightening a limit, pausing, disarming and stopping never ask. After 5 wrong passphrases the runner waits longer before each new check (from 2 seconds up to 5 minutes).
- **Your owner wallet and your limits are sealed.** After pairing (and inside arm or `/resume` when needed), or with `balchemy runner owner-pin <agent>`, a seal card shows the full owner wallet address, the Hub address and agent, your limits, buy size and slippage, the rules in plain language, approval, RPC host, model, AI budget and launchpads; you compare the address with the wallet you use on the Hub, type its last 6 characters and the passphrase. Arming and owner approvals are refused until the owner wallet is sealed. The seal is checked with a key derived from your wallet. If the files on disk are edited afterwards, so the seal is missing or the current values are looser than the sealed ones, the agent arms with **new buys paused**; open positions keep their stop-loss and take-profit. Seal again from the cockpit to resume buys.
- **A rules review that cannot describe a change blocks CONFIRM.** If a changed rule path cannot be written in plain language, the card says so and cannot be confirmed.
- Typed confirmation phrases are unchanged.

### Fixed

- **Stop-loss and take-profit keep running when the rules file cannot be read.** If the local rules file became unreadable while the agent was armed (for example because another program edited it), every exit stopped until the runner was restarted. Now new buys and DCA adds stay refused (`rules_unavailable`), while open positions keep selling at the stop-loss and take-profit set when they were bought, and the checks that settle whether a buy or sale landed keep running.

### Removed (breaking)

- **The external MCP connection model is gone.** The chat cockpit (`balchemy`) and the local runner (`balchemy runner ...`) are the only way to run an agent. Removed with it:
  - the commands `legacy`, `legacy init`, `start [config]`, `tui`, `list`, `control ...`, `agent list|current|use|control`, `auth status|login|logout`, `context current|status`, `config validate|list` and `docker` (with `docker generate`). Each of them now prints one fixed notice, `balchemy <command> was removed in 0.9.0`, and exits with code 2 without reading or changing anything. `balchemy init` and `--init` stay;
  - the legacy terminal UI, its setup wizard, the `agent.config.yaml` loader, the backend runtime-control client over MCP and the encrypted MCP credential store;
  - the `docker` templates (`Dockerfile`, `docker-compose.yml`, `.env.example`, `agent.config.yaml`); the package no longer ships a `templates` folder.
- `balchemy doctor` checks only Node.js and the terminal; it no longer looks for `agent.config.yaml` or the credential store and takes no arguments. `balchemy doctor --runner` is unchanged.
- The error codes `CONFIG_FILE_MISSING`, `CONFIG_ENV_MISSING`, `CONFIG_YAML_INVALID`, `FILE_OVERWRITE_CONFIRMATION_REQUIRED`, `UNSAFE_INIT_DIRECTORY` and `RUNTIME_STEP_UP_REQUIRED` are no longer emitted.

### Notes

- `~/.balchemy/agents.enc`, the old encrypted MCP credential file, is no longer read. The CLI does not delete it; remove it yourself if you no longer need it.
- Typed confirmations are unchanged; the runner's gates gain only the passphrase, seal and exit checks described above. The `create-balchemy-agent` and `balchemy-agent` command aliases stay.
- Going back to 0.8.1 after running 0.9.0: `balchemy runner recover` in 0.8.1 refuses while the new seal files exist. Stay on 0.9.0, or ask for help before downgrading.
- Ships together with `@balchemyai/agent-sdk` 0.9.0, which removes the MCP client and the ERC-8004 onboarding.

## [0.8.1] — 2026-11-22

### Fixed

- **Cockpit chat and the setup guide no longer fail with `invalid_result` when the model answers in prose or wraps its JSON in a markdown fence.** This happened with some OpenAI models (for example `gpt-6.1-terra`): the provider answered normally, but the runner only accepted one bare JSON object.
  - One surrounding markdown code fence (` ```json ... ``` ` or ` ``` ... ``` `) is removed before the reply is checked. The checks themselves are unchanged: the kind must be known, the keys exact and the text valid, so JSON with extra keys is still refused.
  - When a reply does not parse, the runner asks the model once more, in the same job, to return only the JSON object. That retry is a normal model call: it counts against the daily AI budget like any other, and a refused budget answers you as before (unless the first reply was usable plain text, see below). A job retries at most once.
  - If the reply still does not parse but is plain text that passes the same checks as an answer (length, no control characters), it is shown as a plain answer. Plain text can never read or propose rules, request research, propose limits or a buy size, or carry a card; only a valid JSON reply can. Anything else still fails with `invalid_result`.

### Changed

- Earlier chat turns are now sent back to the model in the same JSON answer form it is asked to produce, so the history no longer shows it plain prose.
- Chat and setup-guide calls do not request a provider JSON mode (`response_format`) for any provider; the fence handling, the single corrective retry and the prose fallback above are what keep replies usable. The SDK keeps JSON mode as an opt-in option, but the CLI does not use it.
- If the corrective retry call itself fails (provider error, abort or a refused AI budget) and the first reply was usable plain text, that text is shown as the answer instead of failing the job. Without usable plain text the failure is reported as before.

### Dependencies

- Needs `@balchemyai/agent-sdk` 0.8.1 or later (`^0.8.1`); `@balchemyai/agent-rules` stays 1.2.0 (`^1.2.0`).

## [0.8.0] — 2026-11-22

### Added

- **`/resume` turns new buys of an armed agent back on.** When you paused new buys with `/pause` (or in Hub), `/resume` now shows a card and asks you to type `RESUME <agent>`. It then sends the new owner-local runner action `entries_resume` (arming channel, owner socket only; Hub cannot reach it). The agent stays armed the whole time, so stop-loss and take-profit exits keep running.
  - It only turns new buys back on: it never arms, and it never changes caps, rules or exits. It applies at exactly the state version the card read.
  - It is refused, and nothing changes, when the agent is not armed or its buys are not paused, when the state moved since the card, while a trade is unresolved or a re-signed copy is unacknowledged, or when a rule, cap or wallet-approval check fails (the same checks arming runs).
  - It is also refused when the runner paused new buys itself. A change to rules, limits or buy size that is being saved or failed to save keeps them paused until a saved change lifts it (`change_pending`). An exits-only arm resumes by itself (`submission_unresolved`). The runner tells its own pause from yours by the state version its hold produced: any pause of yours moves the version. These markers live in memory only, like armed authority itself, which no restart keeps. No state file changes.
  - Stopped or paused agents that are not armed keep the previous `/resume`: back to shadow mode, and arming stays separate.
- **"Apply the new exit rules to open positions too?"** After you confirm changed rules in the cockpit (the `/directive` rules card, a rules review from the chat, the approval card or the setup card), a card lists each open position with its current and new stop-loss, take-profit and trailing-stop values. By default nothing changes: every position keeps the exits it was opened with. Type `APPLY <agent>` and the runner re-binds those positions to the confirmed rules through the new owner-local action `private_exit_rebind`.
  - The positions change in one durable position-ledger commit, which records the operation, the revision and its rules digest. Entry, units, cost, proceeds, ladder progress, trailing state and history stay as they were. A replay after a lost reply or a restart writes nothing.
  - The re-bind is bound to the head and the preview you saw. If the head moved, a position changed or a new position opened since the card, nothing is applied.
  - A position is skipped, never transformed, with the reason shown, when:
    - it is held, or a sell of it or of its token is in flight;
    - a buy or an unsettled DCA add of its token is in flight;
    - a take-profit level already sold and the new ladder does not start with the same levels;
    - its trailing stop is armed and the new trailing stop differs.
  - While a signal buy is being prepared, the whole re-bind is refused. An exit decision the exit worker made under the old exits is dropped after a re-bind; the next pass uses the new ones.
  - DCA: future lots always take the newest confirmed rules, whichever way you answer, because each add binds the head of its moment. Existing lots follow your yes or no like any position. An add in flight is never edited, so its token is skipped.

- **DCA adds in the runner (K1b, `dca.v1`).** The runner part of the DCA buy variant (purpose `balchemy.local-agent.execution.dca-request.v1`).
  This build declares `dca.v1`, so a confirmed rule revision with DCA is now executable against Balchemy's current backend. A runner that does not declare it still holds such a revision.
  - One durable campaign per token. Its spend only grows (the opening buy, then every add once signed), so selling a lot never frees room under `maxTotal`. Its last-buy reference is the newest buy ever made. A stop-loss or trailing-stop exit of the token ends DCA on it for good. At most 8 adds per campaign, and never for an unmanaged or outside token.
  - One durable add record per add, written before any reservation or network call. It binds the token, the parent lot's build digest, the amount, the slippage, the confirmed rule head and the exit rules of that moment by digest. A restart never builds it again: the record is resumed or settled from the journal. A released add is retried only as a new add with fresh research evidence.
  - Adds run inside the execution queue after signal buys and pass the same gates: the entry choke point, the exit holds, limits, the RPC class, wallet holds, the keystore, one start per agent and the rate guard. The typed rules apply, and the daily cap must be an amount. Interval and dip triggers are supported; the dip reads the exit worker's own valuation, so no extra sell assessment is made. An unsent add is withheld once an exit of the token starts. Slippage is the parent position's. A refused add backs off: server spacing waits 60 s, a parent or record-headroom refusal waits 10 min, and any other refusal doubles from 60 s to 10 min.
  - A filled add opens its own position with its own stop-loss and take-profit, from its record (never from a signal intent).

- **Cockpit commands, settings and a live panel (K5b).** Type slash commands in the chat input. Only the line you type there counts: a `/stop` in a model reply, a signal or a feed line does nothing, and an unknown command is a notice that is never sent to the model.
  - Risk-lowering commands act at once: `/pause` (new buys stop; an armed agent stays armed, so stop-loss and take-profit exits keep running), `/stop` (warns first with open positions; `/stop` again within a minute stops), a lower `/budget`, lower SOL `/limit` values and a lower slippage. For limits and slippage the cockpit answers the command's typed phrase only for the revision it compared against.
  - Risk-raising commands open a card with the command's own typed confirmation: a higher `/budget` (`BUDGET <agent>`), higher limits, a percentage or `none` (`SET LIMITS <agent>`; above the signed spend ceiling, arming needs a new wallet signature in the browser), a higher slippage (the sizing `CONFIRM`), `/directive change` (rules card: coach, stop-loss check, `CONFIRM`), `/arm`, and `/resume` (typed `RESUME <agent>`: new buys of an armed agent back on, or a stopped or paused agent back to shadow mode; arming stays separate).
  - `/resume` of an armed agent whose new buys are paused turns them back on without disarming it (see the `/resume` entry above). The shadow-mode resume, which disarms the agent and stops its exits, is never sent for an armed agent.
  - `/agents` and Ctrl+N list the agents and switch between them; a known agent the runner lacks is added with `runner add`, so nothing is restarted and no other agent is disarmed. `/new` names, adds and sets up a new agent.
  - `/model` (keep or change), `/signals` (launchpad multi-select; adding one shows a review line first; Telegram and Discord stay on the Hub page), `/status`, `/positions` (cost, proceeds and realized PnL in SOL), `/wallet` (address, QR code and balance), `/lang` (the reply language, sent with each message), `/help` (`?`), `/settings` and `/exit`. `/ask`, `/buy` and `/sell` say they are coming in a later update.
  - Ctrl+S settings: AI model, daily AI budget, slippage, strategy, reply language and your own Solana RPC (advanced; the RPC command still refuses a change while an armed agent has an open trade), each with the same lower/raise rule.
  - PgUp and PgDn scroll the conversation; `?` opens the help with every shortcut and command.
  - The right panel refreshes every 5 seconds: mode, keep-awake, SOL balance, trading wallet, signals checked, recent decisions and trades, open positions with realized PnL in SOL (cost pro-rated by units sold; proceeds still being confirmed are shown as such, never as zero; unrealized PnL is "not available yet") and today's AI spend against the daily budget. Narrow terminals get a four-line summary.
  - Narration in plain English, built by code from the runner's records: "Checked 7xKX…gAsU from pump.fun: no buy (it failed one of your entry rules)", "Bought 7xKX…gAsU for 0.05 SOL", "Stop-loss sold 7xKX…gAsU: +0.012 SOL". Launchpad names come only from the runner's catalog. The measured values behind a held decision (such as a holder share against its limit) are not in the runner's readback, so they are not shown yet.

- **A new cockpit setup order (owner-approved, 19 Nov 2026).** `balchemy` now goes: what you need, the agent name, the AI model, the daily AI budget, the trading wallet, one Hub visit, then the chat and one setup card.
  - First screen: you need a Balchemy account and your identity wallet (for example Phantom), access to an AI model (an API key) and the SOL you will fund the agent with.
  - The runner starts by itself in shadow mode (no Enter prompt). The version check and the Phase 1 shutdown and resume behaviour are unchanged.
  - AI model: choose OpenAI, Anthropic or OpenRouter and paste the key at a hidden prompt. The key is checked at once: OpenAI and Anthropic by their model list, OpenRouter by `GET /api/v1/key` (a 401 means rejected; any other failure is "could not be reached", never accepted). A rejected key shows a clear error and asks again. The ChatGPT subscription is shown as coming soon and cannot be chosen.
  - A saved model is shown first (provider and model, read without the passphrase), with Keep or Change. Changing only the model keeps the saved key: the new runner action `model_reselect` opens the record with your passphrase and re-seals it with the new model, and the key never leaves the runner. Without a key, the model list can be read only for OpenRouter (its public list); for OpenAI and Anthropic you type the model ID. Changing the provider or key re-enters the key.
  - For an OpenRouter model, its published prompt and completion prices are captured from the catalog and stored in the agent's AI budget record (new budget action `price`). The budget then estimates and settles that exact model at those prices instead of the highest listed price. OpenRouter's reported cost still settles a call when it is reported.
  - The daily AI budget step ($5 by default) explains that it caps the agent's own AI API cost per UTC day. Raising it above the current limit keeps the typed `BUDGET <agent>`.
  - One passphrase: the wallet step offers "Use the same passphrase for the model key" (the default). The model key's passphrase is now NFC-normalized like the wallet's. A record sealed before from a non-NFC passphrase still opens with its old form and is re-sealed in NFC on the next save. After a restart the cockpit asks once: the passphrase that unlocks the model key is tried once on the wallet, and only a wallet with its own passphrase asks again. The wallet text no longer tells you to use a different passphrase.
  - The wallet now exists before the Hub visit. After pairing, the runner links it by itself and the same page asks for the spend ceiling, shown here with the amounts and the check code.
  - The cockpit guide opens in English and then answers in the language of your latest message.
  - The Solana connection is no setup step and no card any more: Balchemy provides it, and your own RPC stays an advanced setting.
- **The setup card.** Until rules are confirmed, the rest of the first setup is one card.
  - Strategy: a template (memecoin sniper, DCA, swing) or your own directive. DCA is saved and, once its rules are confirmed, runs as DCA adds (see "DCA adds in the runner"). The deterministic rule coach (`coachBehaviorRuleCompilation`) shows what it did not understand and what is missing.
  - A stop-loss is required: a directive without one asks for it, and declining refuses the card with a clear message. Rule cards outside the setup card refuse a rules CONFIRM without an owner-stated stop-loss too.
  - Signal sources: the launchpad catalog, multi-select, with coming-soon launchpads shown but not selectable. No signature is needed. Telegram and Discord sources stay on the Hub page.
  - Spend limits default at or below the signed ceiling. The buy size must fit the per-buy limit.
  - Funding: the unlock-verified trading address, a terminal QR code (a small built-in encoder, no new dependency) and a minimum of one buy plus 0.02 SOL. The card waits until the balance shows; Ctrl+C skips the wait.
  - One summary of everything the agent will do (rules, automatic trading, sources, buy size, limits, ceiling, model, AI budget), with ONE typed `CONFIRM <agent>`. Only then are the rules, automatic trading, limits, buy size and sources saved, in that order, through their existing commands. Then the arm command runs with its own review, typed `ARM <agent>` and passphrase. Nothing is saved before the confirmation. A failed save stops the rest and says what was saved.

- **Your typed strategy rules now run on the runner (rules compiler 1.3.0).** Entry filters, never-buy lists, a per-token buy limit and a trades-per-day limit are enforced, so revisions that use them can execute instead of holding.
  - Entry filters use only real facts: liquidity, market cap and 1h/24h volume when Balchemy's research reports them, and the top-N holder share for N up to 20, read from Balchemy's two RPC providers, which must agree. The share counts token accounts, not owners, and includes pool and bonding-curve accounts. A fact that is unknown (token age, holder count, taxes, a creator, more than 20 holders) holds the buy: the agent does not buy.
  - Never-buy lists are checked before the model is asked and again before every buy. The per-token limit counts the buys of the current holding; the daily limit counts the trades the runner signed in the last 24 hours and never limits a stop-loss or take-profit sell.
  - DCA rules run as DCA adds, which have no signal of their own (see "DCA adds in the runner"); a runner that does not declare `dca.v1` still holds them.
- **Launchpad signal sources: `balchemy runner signals <agent> [--launchpads pumpfun,...|none]`.** It lists Balchemy's launchpad catalog (pump.fun live, the others coming soon) and chooses which launches the agent hears about. No wallet signature is needed. A launch is a public observation: the agent researches the token and your rules decide. A buy that cites a launch is allowed only while the agent is subscribed to that launchpad, the launchpad is live and the signal is fresh. Before installing an older runner on the same pairing, run `--launchpads none`.

- **One Hub visit for the first setup: the runner links the trading wallet by itself, and you sign a spend ceiling on the same page.** After you confirm the pairing in the browser, keep the page open.
  - The runner links the agent's trading wallet to your Hub account as soon as the pairing is saved, its lease is active and the wallet is unlocked. There is no typed `BIND <agent>` any more. A missing lease or a short Balchemy outage is retried; a refusal (for example the pairing wallet used as the trading wallet) is final and shown. `balchemy runner wallet <agent> bind` stays as the manual fallback, without the typed phrase.
  - On the same page you enter the most one trade and one day may spend (SOL, never "no limit"). The runner reads that proposal with its own signed read, opens exactly one approval request for exactly those amounts, and the cockpit shows the amounts and the runner's own check code, which must match the browser. You sign with your paired Solana wallet; the runner checks the signature itself before storing it. Nothing trades until you arm.
  - The signed amount is a maximum: later limits at or below it are covered, so arming needs no second browser visit. The cockpit's limit defaults stay at or below the ceiling; a higher limit (or none) asks for a new signature when you arm, as before.
  - Ctrl+C skips the ceiling step; arming then asks for your wallet approval as before. A Base pairing, a Balchemy site without this step, a changed wallet link or too many open requests are shown and never retried in a loop.

- **Balchemy provides the Solana connection: you no longer need your own RPC.** Once an agent is linked and its runner is online, the runner gets access to two independent providers from Balchemy and connects to both directly (no Balchemy proxy). Your own RPC stays an optional advanced setting (`balchemy runner rpc <agent> set`); when one is set, that agent keeps using it alone.
  - The runner accepts only a fixed list of provider hosts (alchemy, helius, quicknode, triton, syndica) and two different providers on different domains; any other grant is refused. The access is held in memory only and refreshed on time. URLs, keys and tokens are never written, shown or logged; status shows the provider names only.
  - New buys need both providers to answer and agree. A sell goes ahead on one provider when the other does not answer, but only on a positive result (a sell that landed without error, a valid blockhash). The same holds for opening the position of a filled buy (so it gets its stop-loss even while one provider is down). When the two disagree the step stops and is retried (`rpc_sources_disagree`). Proving that a sell or buy did not land, or settling a held position, needs both.
  - `balchemy runner rpc <agent> status`, the setup checklist and the cockpit guide show the Balchemy connection (ready, being set up or unavailable). The cockpit shows the own-RPC card only when Balchemy's connection is unavailable.
- **Daily AI budget in US dollars** for the agent's own model API cost: `balchemy runner budget <agent>` shows today's spend, the limit and the reset time (00:00 UTC); `--daily-usd N` sets it ($0.10–$1000, default $5).
  - Lowering applies at once; raising asks you to type `BUDGET <agent>`. Today's spend is never reset.
  - Every chat and autonomous decision call reserves a conservative estimate first and is refused without reaching the provider when it does not fit.
  - Spend counts at the cost OpenRouter reports, else at the tokens times a dated price table (17 Nov 2026), else (a failed or cancelled call) at the full estimate. A model missing from the table counts at the highest listed price.
  - When the budget is used up, chat answers with a short note and new autonomous decisions are held (`model_budget_exhausted`). Stop-loss and take-profit exits never use the model and keep running.
  - The runner keeps the budget in a new private file per agent. A held decision with the new reason cannot be read by an older runner, so a downgrade refuses that state.

### Changed

- **Changing an armed agent no longer disarms it.** Confirming rules, saving spend limits or saving a buy size now pauses only new entries while the change is saved. Stop-loss and take-profit exits keep running. After the save, entries turn on again by themselves if:
  - you did not pause them yourself (a Hub or CLI pause, disarm or stop is never undone);
  - no other change to the agent is still being saved;
  - the new rules are still executable, with a stop-loss, without shadow mode and without per-trade approval;
  - your wallet approval still covers the spend limits.

  Otherwise entries stay paused and the command says why and what to do next. A refused change, or one with an unknown outcome, also leaves entries paused; the next saved change turns them on again.
- **RPC changes of an armed agent with an open trade are refused** (`positions_open`). This covers a position that is open, waiting for an exit, held or not opened yet, and an unfinished trade. Another endpoint could leave the position without its stop-loss. Without an open trade, an RPC change still disarms the agent first, as before.
- **Shutdown warns before it leaves positions without stop-loss.** While an agent is armed or holds an open, exit-pending or held position, `balchemy runner shutdown` prints the count and that stop-loss and take-profit stop while the runner is off and until you arm again, and asks you to type `SHUTDOWN`.
  - Without a terminal (`--json`, `--ci`, a script) it refuses and stops nothing; `--yes` is still refused. An agent whose positions cannot be read counts as open.
  - With no armed agent and no open position, shutdown is unchanged. A runner that is running but whose state cannot be read (it does not answer, or its control journal is held) counts as possibly protecting positions: in a terminal you can still type `SHUTDOWN` to stop it; a script is refused. The cockpit's restart-to-upgrade message shows the same warning.
- **One-step resume after a restart.** When the trading wallet is locked and the agent holds open positions, `balchemy runner arm <agent>` and the cockpit list the positions first and ask your passphrase once: it unlocks the wallet and is used again for the arm. The review and the typed `ARM <agent>` stay. Your stored wallet approval is reused; the browser opens only when the caps rose or the wallet binding changed. If you stop after the unlock, the wallet stays unlocked until you lock it.
- **Arming for exits only.** A trade from before the restart that is still unresolved (for example one this runner disputes) used to refuse arming (`submission_unresolved`), which left every other open position without stop-loss until you closed it out. Now, when no buy from before can still be sent (a runner dispute, a buy Balchemy reported failed or expired, an unresolved sell), arming proceeds for exits only: stop-loss and take-profit are armed, and new entries stay paused until no unresolved trade remains, then turn on by themselves (same checks as after a settings change). While the unresolved trade still holds the wallet, other positions' exits run once the runner's own proof on your RPC frees it (retried with back-off; `runner trades` shows why it waits); a position whose sell is disputed stays held for review. A buy that can still be resent (for example a stalled buy the runner has not yet seen expire) keeps the refusal; a buy whose resends are used up no longer does, and its relay now closes at its blockhash expiry even after a restart. A trade this runner disputes still ends only with `balchemy runner trades <agent> close <attempt>`.
- **Pausing in Hub or the CLI always wins.** A pause of an armed agent now applies even when a settings change or an exits-only arm paused new entries a moment before (it was refused as a version conflict, and new entries could turn on again when the change finished). New entries stay paused until you turn them back on with the cockpit `/resume` (the agent stays armed) or disarm and re-arm; Hub shows the pause as a version conflict with the paused state.
- **Balchemy's two providers: a lagging answer is read again.** When one provider answers and the other has nothing yet (or the blockhash validity differs), the runner reads both once more before it waits. A filled buy that one provider shows finalized without error while the other still has no record of it opens its position (with its stop-loss) after three checks in a row, and `balchemy runner rpc <agent> status` says so (`rpc_source_lag_accepted`). A sell is never settled this way: it waits until both providers agree (or the other one does not answer at all), and a failed or missing trade never goes ahead on one provider. The arming review no longer says the two providers are "both checked": new buys need both to agree, a stop-loss or take-profit sell may go ahead on one.
- **Balchemy's providers must be on Solana mainnet.** Before the runner uses a new provider endpoint it checks the network's genesis hash; an endpoint on another network is refused (`wrong_network`). An endpoint that cannot be checked yet (its provider is down) stays unused and is checked again shortly, while the other provider keeps working.
- **The Telegram "back online" message says when the runner is not armed.** After an outage, a runner that comes back unarmed (every restart does) now reads "back online but not armed: stop-loss and take-profit stay off until you arm it again". The message is sent at most once per outage. This follows a new offline alert: when an armed runner's lease has been expired for more than 2 minutes, Balchemy sends one Telegram alert per outage and the Hub agent page shows an offline banner. Outages older than 24 hours are not alerted, and owners without exactly one verified Telegram identity are skipped.
- **Keep-awake.** While an agent is armed or holds open positions, the runner keeps the computer from idle sleep: `caffeinate -i -w <runner pid>` on macOS, `systemd-inhibit --what=sleep:idle` on Linux when it is installed; elsewhere none, and `runner status` says so. `runner status` and the cockpit side panel show the state. A closed laptop lid on battery can still put the computer to sleep.

### Fixed

- **Setup card, max positions and DCA rule checks (review of Phase 2).** A percentage spend limit in the setup card is fixed into SOL from the wallet balance before the summary, which shows the SOL amount and checks the buy size against it; the save goes through only when the limits command fixes it to exactly that amount again, and the rules save only for exactly the compiled rules the summary showed. "Max N positions at a time" is now enforced for every new buy, signal buys and DCA adds alike, when your rules state it (`max_positions`): a buy of a new token is refused while N tokens are held or being bought, an add into a held token is not limited, and a count that cannot be read refuses (`max_positions_unknown`). Rules that never state a limit have none: the compiled rules' internal default of 3 is not applied, and the held tokens are not counted for them (owner decision of 21 Nov 2026). Whether your rules state it is read from the confirmed revision itself (the rule coach's "State how many positions may be open" check), so no revision is recompiled or changed. The setup card and `/directive` show "At most N open positions" only when you stated N, and "Open positions: no limit (your rules state none)" otherwise. DCA adds now pass the same entry filters as signal buys on their fresh research (unknown or failing: no add, with a back-off), check never-buy symbols against the report's symbol instead of refusing every add, and never count a DCA lot's spend twice. A never-buy symbol list no longer refuses every signal buy at the build step: the runner checks the symbol the decision's own research reports carry (refused only for a listed symbol; an unknown or disagreeing symbol refuses, `rule_fact_unknown:symbol`). A never-buy creator entry still holds every buy and add (no creator fact exists yet); the rules summary now says so. `runner status`, the cockpit's `/status` and its right panel now show one line for why DCA adds wait (for example "DCA: waiting — symbol facts unknown for 7xKX…gAsU", from a new optional `dca` key of the execution status) and say "max N positions reached" in plain words (N is the number your rules state) when new buys stopped there; the activity feed names it too.

### Downgrade

- A downgrade below this version is not supported once the trade journal has written `evictedRecentAt` (it evicted an attempt less than a day old, which takes more than 64 trades in one day): an older runner reads that journal as unavailable. Only this version drops the field again, with its first journal write once the field is a day old.

### Dependencies

- Needs `@balchemyai/agent-sdk` 0.8.0 or later (`^0.8.0`) and `@balchemyai/agent-rules` 1.2.0 or later (`^1.2.0`): the CLI
  uses the SDK's launchpad, Balchemy RPC access, spend-ceiling and DCA clients, and the rules package's coach, typed grammar
  and compiler 1.3.0.

## [0.7.0] — 2026-11-17

### Added

- **The cockpit.** `balchemy` in a terminal is one session.
  - It starts with a short part without the model: agent name, starting the runner with Enter (shadow mode), model, Hub pairing, trading wallet.
  - Then a chat with the agent: conversation on the left; setup checklist, trading wallet and balance on the right.
  - The agent (the inner model) guides the remaining setup from the runner's setup state: RPC, funding, limits, rules and approval, buy size, arm.
  - Every change is a card (Ctrl+E). A card runs the existing command with its unchanged review and typed confirmation.
  - Proposal cards come only from code-built reply lines. Card-looking lines are removed from model text.
  - After arming, decisions and trade states are narrated in the chat. The narration lines are built by code from the runner's journals.
  - The setup checklist comes from a read-only setup state (`setup-state.ts`): the eight setup steps in dependency order, each done or not, and the owner-approved default suggestions.
  - `balchemy init` and the other `runner` commands are unchanged.
- **Hub pairing in one step**, with a Balchemy site that offers the pairing relay.
  - The browser opens and the runner finds the page's request itself: no Challenge ID to copy, no proof to paste and no separate confirm command.
  - You type `PAIR` and the 8-character code shown on the page. Then you type the code the CLI shows into the page, and sign with your wallet there.
  - An earlier approval is resumed and an expired request renewed.
  - A site without the relay keeps the step-by-step flow (Challenge ID and runner answer).
- **Secret guard** (a best-effort pattern check; secrets still belong only in the masked fields). Chat text that looks like a private key, a recovery phrase, an API key, an RPC or other URL with a key or token (in the query or the path), or a key file is stopped in the cockpit, and the runner refuses it too, so it does not reach the model or the job journal. Explorer links, `chat-rule-` IDs and `sha256:` digests pass; a bare 88-character signature or a bare `0x` + 64-hex hash is refused, because it cannot be told apart from a key (paste the explorer link instead).
- `runner chat` also gets the setup guide; a proposal card there points to the cockpit.
- **Sizing proposals.** The setup guide can propose a buy size (`propose_sizing`), validated by code. It is only a card default; the sizing command's `CONFIRM` still saves it.
- **Wallet balance.** A read-only `wallet_balance` action on the owner's arming channel: one SOL balance read on the owner's own RPC (refused on a public RPC), for the cockpit panel.

### Changed

- The typed confirmation of a rules proposal, a buy size change and an RPC change is now `CONFIRM`
  and the first 8 characters of its ID (as pairing does); the whole ID is still accepted. For a
  rules proposal the assistant drafted (`chat-rule-<hash>`) the 8 characters come from the hash;
  any other ID shape still needs the whole ID.
- Model setup asks how the model is paid for first. With an API key: OpenAI, Anthropic or
  OpenRouter. The models the key can use are loaded from the provider and picked with the arrow
  keys and Enter, with type-to-search for large catalogs such as OpenRouter's; a manual model ID
  is the fallback when the list cannot be loaded. ChatGPT subscription sign-in is shown as not
  available yet.
- OpenRouter as a model provider, at its fixed endpoint. Model IDs may now be `vendor/model`.

### Compatibility

- Saved models of 0.6.0 (`openai`, `anthropic`) read and unlock unchanged; the encrypted record
  format is the same. A runner started by 0.6.0 refuses OpenRouter: restart it on the new version.
- Downgrading: once any agent saves an OpenRouter or `vendor/model` model, a 0.6.0 runner cannot
  read the encrypted model file and shows saved models as unavailable (nothing is deleted).
  Upgrading again restores them.
- Needs `@balchemyai/agent-sdk` 0.7.0 or later (`^0.7.0`): the CLI uses its `/`-segmented model IDs and
  the one-step pairing client methods.
- **The cockpit needs a runner started by this version.** With a runner from another version (which has no setup guide, no balance read and no card-line filtering), the cockpit stops and asks you to run `balchemy runner shutdown`, then `balchemy` again.
- `runner chat` attached to a 0.6.0 runner gets no setup guide.

---

## [0.6.0] — 2026-11-16

### Upgrading

- **Restart the runner after upgrading.** Run `balchemy runner shutdown`, then a bare
  `balchemy runner start`. A restart locks the trading wallet and disarms; unlock the wallet
  again afterwards. `balchemy runner status` shows `Runner vX (CLI vY)` when the two differ.
- Automatic exits are in this build. Arming still needs `ARM <agent>` plus the wallet passphrase,
  the spend limits answered, and the owner's one-time wallet approval. Downgrading to a build
  without exits switches stop-losses off: close or watch open positions by hand.
- **Keep this computer's clock in sync.** If the clock differs from Balchemy's by more than 5
  seconds, Balchemy's answers are refused and automatic sells, stop-loss included, wait until the
  clock is corrected (turn on automatic time sync; the runner then reconnects by itself).

### Added

- Automatic stop-loss and take-profit exits. `PRIVATE_EXIT_EXECUTION_AVAILABLE` is true: an armed
  agent's buys are protected by the exit worker, whose protective back-off is at most 60 s and
  runs on a monotonic clock.
- First-enable owner approval: the CLI prints a Hub link, the locally recomputed check code and
  the requested terms ("per trade X SOL, per day Y SOL" or "no spend limit"), polls, verifies the
  paired wallet's signature locally, then continues to the ARM prompt. A Base-paired owner cannot
  be verified yet.
- Optional spend caps (per trade, per day; `none` is an explicit answer) and buy sightings that
  survive a restart.
- `runner positions <agent> unmanage <reservation-id>` takes a completed buy whose position cannot
  open off automatic management, on the owner's typed confirmation; true sell labels and a plain
  fee-policy line.
- The runner signs a swap only when its fee is at most 150 bps and goes to a Balchemy fee wallet
  on its compile-time allow-list.
- Named holds and owner paths for sells: a sell the runner cannot find on chain, a relayed sell
  Balchemy never resolves, a held sell's expiry proof after an RPC outage; `runner recover`
  accepts a configured folder.
- Clock text: a clock more than 5 s off Balchemy's is named on the Hub line of `runner status` and
  in `runner positions`, instead of a bare "Hub: offline". `runner status --json` gains
  `hub.reason`; the positions readback gains `hubReason`.
- `runner positions` and the `runner status` exits line name Balchemy's daily exit budget refusal
  (64 built attempts a day per coin, 512 per agent; retried after 00:00 UTC).

### Changed

- Dependency: `@balchemyai/agent-sdk` ^0.6.0; `@balchemyai/agent-rules` stays 1.1.0.

### Fixed

- A wall-clock step back no longer holds a wallet. Settling spend writes (release and commit of an
  existing reservation), an ambiguous buy build and the outside-mint write are recorded at the
  store's mark while the clock is behind it, so a clock step no longer leaves every sell of the
  wallet waiting. New buy reservations, spend-limit changes and position openings still refuse
  `clock_rollback`. The owner text for a held intent no longer says the wallet always stays held.
- Wall-clock steps no longer stall protection: exit back-offs and the submission service's waits
  and graces use a monotonic clock; exit writes to the position ledger and a running buy intent's
  outcome are recorded at the store's mark while the clock is behind it.
- A trade Balchemy never received ends on the runner's own not-landed proof, also while disarmed;
  the gRPC HMAC binds the bytes sent; the signing simulation uses the exact token-account rent and
  counts the WSOL account as the wallet's own money.

---

## [0.5.0] — 2026-11-11 (never published to npm)

### Upgrading

- **Restart the runner after upgrading.** A runner that was already running
  keeps the old version's code until it is restarted. Run
  `balchemy runner shutdown`, then a bare `balchemy runner start`: it starts
  every agent the runner already knows and leaves an agent you stopped stopped
  (naming agents would resume them). A restart locks the trading wallet and
  disarms; unlock the wallet again afterwards.
  `balchemy runner status` shows `Runner vX (CLI vY)` and prints these steps when
  the two differ; a 0.4.x runner reports no version and is shown as older.

### Added

- Read-only `balchemy runner positions <id>` (positions, holds and reasons), with
  `positions <id> resolve <position-id>` for a held position proven by a chain
  readback, and `runner trades <id> close <attempt>` to close out a trade held for
  review; both need a typed confirmation and sign or send nothing.
- The runner reports runner-signed, bounded per-decision summaries and its
  trading-wallet lock state to Hub (no address or key material).
- `balchemy runner --help`: a runner section grouped by task (start and stop,
  set up an agent, trading wallet, live trading, review, after an upgrade,
  troubleshooting).
- `balchemy doctor --runner`: read-only checks of the platform, runner folder,
  control socket, daemon state, known agents, versions and the Hub connection.
  The runner keeps no log file in this version.
- `runner status` shows the runner and CLI versions, a Hub connection line and a
  trading-wallet line per agent; a stopped runner lists the agents it knows and
  the command to start them.
- A bare `balchemy runner start` starts the runner again with the agents it
  already knows, without resuming an agent you stopped.
- The interactive menu (`balchemy`) adds `wallet` and `status` entries and shows
  the next setup steps after an agent starts.

### Changed

- Wallet create asks for the passphrase (typed twice, up to three tries) before
  any key is generated or shown.
- A wrong passphrase is reported as "Wrong passphrase" for wallet unlock and arm.
- Commands that need the runner (including `runner rules` and `runner intent`)
  say "The Balchemy runner is not running" with the exact start command, and tell an unknown agent name apart from a stopped
  runner. `runner recover` is suggested only after a crash or power loss, and a
  refused recover names the running runner and how to shut it down.
- `runner arm` checks first whether this build has automatic exits. This build
  has none, so arming is always refused before any other setup check, and no
  message claims that stop-losses or exits run.
- `runner limits` help says it limits AI model calls per day, separate from the
  spend caps under `runner wallet <id> limits`.
- `balchemy control arm` is labelled legacy (backend MCP agents only); it never
  arms the local runner.
- Pairing shows where the Challenge ID comes from, the next step after pairing,
  and plain copy when Balchemy cannot be reached.
- Runner text says it stops when the computer restarts or shuts down and does
  nothing while it sleeps; an unlocked trading wallet stays unlocked across
  sleep (lock it with `runner wallet <id> lock`).
- Pairing approval accepts `PAIR` and the first 8 characters of the Challenge ID
  (or the whole ID).
- `--yes` is rejected on runner lifecycle commands.
- Depends on `@balchemyai/agent-sdk@^0.5.0`; `@balchemyai/agent-rules@^1.1.0`
  is unchanged.
- Source maps are no longer published.

### Not available yet

- Live trading stays unavailable: automatic exits are not built, so every arm is
  refused. Windows and Alpine/musl are not supported, and the runner does not
  start by itself after a reboot.

## [0.4.0] — 2026-11-09

### Added

- Local runner: a detached, non-executing background service managed with
  `balchemy runner start <agent-id> [...]`, `runner status`, `runner stop`,
  `runner shutdown` and `runner recover`. Running `balchemy` opens local setup
  and management.
- Hub identity pairing for the runner (`balchemy runner pair`), with matching
  runner fingerprints shown in the CLI and in Hub.
- Local daemon with an encrypted local model vault,
  confirmed behavior rules (shared `@balchemyai/agent-rules`) and local research.
- Shadow decisions: the runner evaluates signals and records decisions without
  executing anything.
- Legacy launcher, config and Docker commands remain available behind
  `balchemy legacy`.

### Changed

- Depends on `@balchemyai/agent-sdk@^0.4.0` and `@balchemyai/agent-rules@^1.1.0`.
- `balchemy doctor` now checks the Node.js version against the `engines` range in
  `package.json` (Node.js 20 or newer) instead of a stale minimum of 18.
- Added a `LICENSE` file (MIT) and this changelog to the published package.

### Not available yet

- Live trading is unavailable. Execution stays non-executing; the complete
  autonomous trading journey is unfinished.
- Windows and Alpine/musl are not supported. The runner does not start by itself
  after a reboot.
