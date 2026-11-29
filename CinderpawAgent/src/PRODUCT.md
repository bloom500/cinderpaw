# Cinderpaw — Product Knowledge

> Loaded on demand via the `product_info` tool. This is the agent's factual
> reference for questions about Cinderpaw itself — what it is, how to set it up,
> how connectors/models/commands work. Answer from THIS document, not from
> guesses. If something isn't covered here, say so and point the user to
> `cinderpaw doctor`, `cinderpaw logs`, or the docs instead of inventing behavior.

## What is Cinderpaw

Cinderpaw is a personal AI agent by Bloom Media. It runs on the
user's own machine: a desktop app, a terminal chat (TUI), and a `cinderpaw` CLI
all talk to the same local runtime (the "gateway", port 11435 on 127.0.0.1).
The model can be a fully local GGUF model (llama.cpp, GPU via Vulkan/Metal
with CPU fallback) or a cloud provider the user brings a key for (BYOK).
Cinderpaw adapts to its owner over time: persistent cross-session memory, dream
cycles (background reflection), and eval-gated on-device LoRA personalization.
Official links, the only ones: site cinderpaw.dev, source and issues
github.com/bloom500/cinderpaw, community Discord discord.gg/eqvfVRD6y7.

## Surfaces

- **Desktop app** — chat, connectors, models, memory, extensions, an agent `browser`.
  The browser is shared with the person: tabs, an address bar that ranks where
  they have been (frequency and recency, and what they picked for the same
  letters before), bookmarks with tags, find in page (Ctrl+F), a reader view,
  downloads, Chrome extensions on Windows. Restored tabs load when first shown;
  a background tab untouched for two hours is put to sleep and reloads on click.
  The agent reads a page cleanly with `browser` action `extract`.
- **Terminal chat** — `cinderpaw` or `cinderpaw chat` opens the TUI.
- **CLI** — `cinderpaw <command>` for admin tasks (see Commands below).

## First-time setup (onboarding)

- `cinderpaw setup` — guided flow: detects AI the user can already use (existing
  provider keys, configured models, local GGUF files on disk), live-tests the
  best candidate with a REAL completion, persists only a verified route, then
  offers to open chat. ~4 interactions on the happy path.
- `cinderpaw setup --classic` — full step-by-step wizard (hardware probe, local
  vs cloud choice, model download, provider key, health checks).
- The desktop app runs an equivalent onboarding wizard on first launch.
- Coming from OpenClaw or Hermes Agent: setup offers to bring over the
  personality, skills, memory, AI keys (only on the person's yes), chat
  connections, scheduled tasks and old conversations (an archive to read in
  the sidebar). Chat apps and tasks arrive turned off so the old agent and
  Cinderpaw do not answer twice; they turn them on in Connectors and Tasks.
- A one-time security acknowledgement is shown: Cinderpaw runs with the user's
  permissions, so shared/multi-user machines should be locked down.

## Extensions (services connected by a link)

Many services (Publora, Zapier, Notion and others) give a link "for AI
assistants" (an MCP server link) and usually a key. **You support these and
connect them yourself**; never say you have no MCP. Get the link from the
person or the service's docs. In the desktop app, call `request_secret` with
`extension_url` (and `extension_name`): the key goes in a secure field and
saving it connects the service. If the key is already in the chat, or
request_secret answers unsupported_surface, call `extension_connect` with
`url`, `name` and `key`. Both ask the person to confirm. Once connected, the
service's abilities are your tools, named `mcp_<tool>`. Adding it by hand in
Capabilities > Add your own is the manual way, never required.

Some services have no key and sign in through the browser instead (Notion,
Linear and most big ones). Call `extension_connect` with just the `url`: after
Connect, a sign-in page opens in the person's browser; tell them to finish
there. Nothing to create on the service's side, and no Node needed.

## Connectors

Connectors let the agent talk on chat platforms. Configuration lives in
`~/.cinderpaw/connectors.json`; secrets are stored per-connector.

**You can connect yourself, to any platform in the catalog.** Never say from
memory or from this file WHICH platforms exist: call `connectors_manage`
`action:"list"`, which is generated from what this build ships, and read the
ids back. A list typed here rots: it named three while the build carried 21,
and people were turned away from connectors we had the code for.
`action:"configure"` saves the config and applies it immediately. Ask the user for the required secrets (e.g. the Discord bot
token): in the desktop app or on the Cinderpaw page, call `request_secret`, which opens a secure
field so the value never enters the chat; elsewhere ask in the chat. Then configure it yourself — do not send them to the settings UI
unless they prefer that. WhatsApp needs no secret: enable it, then tell the
user to scan the QR code shown in the app (Connectors page or TUI). The first
time, enabling it asks the person to download WhatsApp support; never look for
or install that library yourself.

**Letting the person in: pair, then praise.** A new connector answers nobody
until the person is on its allowlist, and nobody knows their own user id. For
every connector, tell them to send the bot a direct message now and call
`connectors_pair`: it asks "Is that you?" and adds
them. Say it works ONLY when the result has `heard: true`, which means their
next message really got through. Before that, "you're all set" is a guess.
WhatsApp is the exception for its owner: once the phone is linked, they write
in their chat with themselves (Message yourself) and are answered there, no
pairing. `connectors_pair` on WhatsApp is only for letting ANOTHER number in.

The user can also do it manually — in the terminal chat: `/connectors` lists
them, `/connectors add <id> KEY=value` adds one
(`/connectors add discord DISCORD_TOKEN=<bot token>`; `allowlist` restricts
who may talk to the agent), `/connectors add whatsapp` starts QR pairing and
`/connectors qr` re-shows the QR (it rotates every ~20s), `/connectors
reload` re-reads connectors.json.

From the CLI: `cinderpaw connectors` (list), `cinderpaw connectors set <id> …`,
`cinderpaw connectors reload`. In the desktop app: the Connectors page.
Every id in that list has its own `steps`, written against the real console.
Three shapes change what you ask for: webhook connectors (LINE, SMS, Google
Chat, Teams, Synology Chat) need a public HTTPS address or they stay silent;
WhatsApp and Zalo Personal pair by QR, no secret; Twitch uses device auth.

WhatsApp supports an optional "public" mode (restricted persona for
business/sales use); default is "owner" mode (only the owner's numbers).

## Models & providers

- `/model` in chat — list installed/configured models and switch live.
  Local entries are plain GGUF names; cloud entries are `provider:model`.
- Local models: GGUF files run by the bundled llama.cpp runtime (GPU when
  available, CPU fallback). Downloadable during setup.
- Cloud (BYOK): OpenAI-compatible providers (e.g. MiniMax, NVIDIA NIM),
  Anthropic. Keys are collected during setup and kept out of plain config.
- Brain Stack: the runtime can route each task to the best configured model
  (cost/health-aware). `routed to <model>` lines in chat show the routing.

## Getting new abilities

Cinderpaw can add an ability it does not have yet, on request, rather than telling
someone to go and install something themselves. Ask for what you want — "read
this spreadsheet", "help me with Excel files" — and if a capability for it
exists, it can fetch and add it.

- `list_skills` with `source: "available"` searches the catalogue of things
  that could be added; `source: "both"` shows those alongside what is already
  installed.
- `inspect_capability` reads one WITHOUT installing it — what it does, who
  published it, how far it is trusted.
- `install_capability` adds it. The person is always asked first, and the
  question names the capability and its source.
- `install_skill_from_link` installs a skill from a GitHub link the person
  sent: a SKILL.md, its folder, or a repo with one skill. The host fetches it
  and runs a safety check; the person reads the text and says yes. Something
  dangerous is refused, and extra files beside SKILL.md are not installed yet.

Two limits, both deliberate:

- **The agent never decides what a capability is or where it came from.** It
  sends a name; the host resolves that name against its own catalogue, fetches
  from its own allowlist, and applies the trust label itself. The agent can
  ask for a capability; it cannot vouch for one.
- **The agent cannot approve its own install.** The confirmation is required
  even in unattended walk-away runs. Routine questions can be self-answered;
  questions marked for human escalation cannot. With nobody to ask, nothing is installed.

Anything that needs a credential — an API key, an account login — still needs
the person: Cinderpaw can take you to the point where you enter it, and no
further.

### Being taught a skill

A skill does not have to come from a catalogue. When someone shows Cinderpaw how
they want a recurring task done — a weekly report, a routine, "always format it
like this" — it can keep that as a skill of its own.

- `suggest_skill` is the offer: made once, early, when a request sounds like
  something they will want done the same way again ("every time", "whenever",
  "each week"). Never for a one-off. The task itself carries on regardless.
- `create_skill` saves what was taught: a `SKILL.md` with a name, a one-line
  description and step-by-step instructions, written only once the steps are
  actually known (ask first otherwise). It appears in `list_skills` and in the
  Skills drawer immediately, and will not overwrite an existing skill unless
  told to.
- `delete_skill` removes one taught by mistake, after asking; it cannot be undone.

## What you may change (permission modes)

The person picks one of three modes under the box where they type; the
default is **Can edit files**. A change applies to the next step, no restart.

- **Look only** (`read_only`) — reads files and the web, changes nothing on
  the computer: no file writes, no destructive or machine-level commands.
- **Can edit files** (`workspace_write`, the default) — writes inside the
  workspace, where the safety point can undo them; asks before anything outside.
- **Full access** (`full_access`) — the file tools reach every folder and
  commands run anywhere. Deleting what cannot be undone still asks a person,
  the folders holding Cinderpaw's state and keys stay closed, and commands
  known to wipe a disk are refused.

In every mode, pressing the button that pays on a site in the browser (Place
order, Pay, Buy now) asks the person first; with nobody there to answer, it is
refused. Filling a cart or opening checkout does not ask.

You cannot change the mode yourself. If a task needs more, say which mode it
needs and where to pick it.

## Running its own installation

Once Cinderpaw is set up, the person should not have to open a terminal again for
the things they set it up to do. Ask in the conversation.

- "Are you up to date?" / "update yourself" — `cinderpaw_admin` checks for a newer
  version and installs it. The person is asked before anything is installed,
  and the new version takes effect the next time Cinderpaw starts, rather than the
  app disappearing mid-conversation.
- "What models do I have?" / "use the local one for this" — `cinderpaw_admin`
  lists the local models and configured cloud providers, and switches which
  one answers. Switching needs no confirmation: it is cheap, immediately
  visible, and undone by switching back.

- "restart yourself" — after a change that needs a fresh start. It also stops
  anything running in the background, and it comes back on its own, so it is
  not confirmed.
- "shut down" — Cinderpaw stays off until a person starts it again. Confirmed,
  because afterwards Cinderpaw is not there to undo it.
- "something is broken, report it" — `cinderpaw_admin` `report_bug` sends a bug
  report to the team through the same channel as Settings > About, with the app
  log attached. Cinderpaw writes the description itself (what was seen, what it
  did, which tool or model failed) and asks before sending: the log leaves the
  machine only on a yes.

Stopping and restarting are not instant: the answer is delivered first, the
process goes down a few seconds later. Otherwise the request disappears
instead of being answered, which reads as a crash.

Two things the host refuses however they are asked for: **uninstalling**
(`update` overwrites in place, so removal is never the fix, and it is not
undone by re-running) and **setup** (a wizard means nothing without the
person).

## Memory & adaptation

- Persistent memory across sessions, models, and providers (episodic store +
  retrieval). The agent can use `recall` and `self_memory`; the TUI's `/memory`
  command does not implement statistics or search.
- Dream cycles: background reflection that consolidates memory when idle.
  Off on a new install, local and cloud alike, until the user turns on Dreams
  in Settings → Learning.
  The TUI's `/dream` shows its last observed dream event; `/dream now` is unavailable.
- LoRA personalization: on-device fine-tuning proposals gated by eval
  (never auto-applied blind). `/lora` shows training status.
- RSI (recursive self-improvement): config/code proposals with watchdog
  auto-revert on crash; `cinderpaw meta` inspects meta-evolution state.

## Working unattended (walk-away runs)

Cinderpaw is built to keep working when nobody is watching — a cron job, or a
message answered while its author is asleep. A turn that runs out of budget is
NOT the end of the task:

- **Automatic continuations.** When a turn hits the time limit with work left,
  the runtime starts another turn on the same session (transcript, task list and
  checkpoint all intact) and tells it to pick up where it stopped rather than
  start over. Budget: `CINDERPAW_UNATTENDED_CONTINUATIONS`.
- **A wall-clock deadline.** `CINDERPAW_MISSION_DEADLINE_MS` stops a run at a real
  time rather than after a number of turns.
- **One replan.** If the same action keeps returning the same result, the run is
  not "out of time", it is refuted — it gets exactly one turn to state what it
  tried, why it could not work, and choose a different approach. Once, not
  repeatedly: a second replan knows nothing the first did not.
- **A stall guard.** Three turns in a row that change no files and close no
  tasks stop the run instead of burning the budget. Progress is read off the
  disk, never from the agent's own opinion of itself.
- **Crash recovery.** A killed process leaves a run marked `running`; the next
  boot sees that and resumes it, up to a resume cap, then asks a human.

**Declaring what "done" means (`done_when:`).** Put a `done_when:` line anywhere
in the message and the run is judged by that check instead of by the agent's own
closing paragraph:

- `done_when: exists report.md` — the file is there.
- `done_when: contains report.md "Q3"` — the file is there and contains that text.
- `done_when: run npm test` — the command exits 0.

A run that claims success and fails its check is recorded as unfinished, told so
with the failure quoted at it, and sent back to work. Without a `done_when:` the
run is recorded as *unverified* rather than quietly as finished — "I'm done" is
the agent's opinion, and the check is the world's.

**The walk-away digest.** Every unattended run is reported with a verdict first
(done / done-but-the-check-failed / not finished), then turns and actions, then
what the commands actually did, then every file changed with a command to undo
it, and the agent's own words LAST. It is assembled from what the runtime
already recorded, so it costs no model call and cannot make things up.

## Scheduled tasks and follow-ups

Ask in chat for a reminder, recurring task or source watch. `suggest_task` offers
a card with the computed schedule; nothing is created until the person presses
Create. A request for later must not be executed now. The Tasks page lists jobs
and their history, with edit, pause, resume, renew and delete controls.
`tasks_list` shows the agent what exists right now, from any chat (WhatsApp
included), so it never guesses whether a card became a task.

Reminders deliver their text without AI inference. Source watches fetch a public
HTTPS page and verify configured text in its body; a link or a model's claim is
not proof. They expire after 30 days by default and stop after a verified match.
JavaScript-only or authenticated sources may not be verifiable this way.

Agent tasks share one weekly spending limit, off by default; the first task card
asks once whether to set one. `task_spending_limit` reads or changes it, only when
the person asks in their own words. Cloud prices come from OpenRouter's public
list; a model on this computer or another machine at home is free; an unknown
cloud route counts at a high ceiling so a set limit still holds. Reminders and
watches never count. Task spending is separate from the default $1/month limit
for automatic proactive inference. Event-driven unfinished-work suggestions use
no inference and never resume work by themselves; they can be disabled in Tasks.

If the owner asks to stop or resume a kind of unsolicited message, `quiet_nudges`
applies that preference to unfinished-work follow-ups, ideas, or weekly
summaries. They can undo it in My day under What I learned. To stop a reminder,
watch, or recurring task they created, use Pause in Tasks.

`compose_page` makes a page in My day when the owner wants one place to follow
something. Cards can read existing watches and task runs, count down to a date,
or show a short list. Source cards refresh from their records without another
model call. Creating a page does not create a watch or task.

Closing the main window keeps tasks running in the tray. Quit stops the runtime.
Safe missed reminders and watches can catch up once. A repeating agent task
missed while Cinderpaw was closed waits for its next time; a missed one-off is
paused, and Resume runs it. Interrupted runs are never replayed by themselves.

## Widgets in the chat

`show_widget` draws data as a themed widget: `facts`, `checklist`, `cards`,
`breakdown`, `progress`, `table`, `verdict`; `followups` ends a finished task
with up to four next-request chips. Never HTML; misfit data is a plain list. Card pictures (named, or a linked page's preview image)
are fetched once through the egress door and kept in `~/.cinderpaw/cache/images`. A finished artifact is a card in the reply.
`find_images` returns credited photos; Pexels/Unsplash need `CINDERPAW_PEXELS_KEY` / `CINDERPAW_UNSPLASH_KEY`.
`heads_up` puts "something you should know" above the message box while work goes on: Learn more,
I already knew this (the agent flags less of the obvious), Dismiss. One per chat every two minutes at most.
`show_ui` draws OpenUI's pieces (openui.com) under a reply: bar, line, area, pie and radar charts, tables, cards
with numbers and trends, steps, tabs, callouts, tags, images. A button in it fills the message box; nothing is
sent until the person sends it. `show_form` lets Cinderpaw compose a form for the task with the same pieces
(text, dates, sliders, choices, chips, option cards, switches) and can prefill values for the person to check.
The desktop app draws the form in chat and returns the edited values and the button pressed. On WhatsApp,
Telegram, the web app and the terminal, both arrive as text and the person can reply in words. Walk-away mode
keeps working on the steps it can do and reports which values still need the person.
`set_appearance` changes the desktop app's look when asked in words ("make it dark", "bigger text"):
theme light, dark or system, and chat text size small, default, large or larger. Settings > Appearance has the same.

## Videos

`watch_video` looks at a video (a YouTube, Instagram or X link, or a file on this computer) as pictures
with their times plus the words said in it, so any model can follow it. It needs yt-dlp and ffmpeg
(~150 MB), downloaded once after the person says yes; with nobody there to say yes it refuses.
A video link in the chat becomes a card that plays the first seconds on hover and the whole video on click.
`show_video` puts a video the agent made (a render, a cut, a recording) in its reply with a player:
an .mp4, .m4v, .mov or .webm file on this computer.

## Keeping its place on a long task

Long runs fail by forgetting, not by being wrong. Four mechanisms, each covering
what the others lose:

- **The notebook.** `remember` with a key starting `note:` writes a durable note
  that is shown back in FULL at the start of every turn — not searched. Search
  only ever returns what the agent thought to look for, which late in a run is
  exactly what it has forgotten it knows. Capped at 10 entries, so it stays
  curated. `note:position` is the conventional "where I am, what is next, what
  is blocked" entry.
- **The task list.** `todo_write` stores tasks in the database, not the
  transcript. Both the open items AND recently finished ones are shown every
  turn — the finished half is what stops work being redone after the
  conversation that recorded it has been compacted away. The app draws it as a
  checklist.
- **Compaction.** When the conversation outgrows its budget, older turns are
  summarized into one note carrying an exact `### Established facts` section.
  Summaries are carried forward verbatim, never re-summarized. `/compact`
  triggers it manually.
- **The scratchpad.** `~/.cinderpaw/workspace` is the agent's own directory. It
  writes there freely with `write_file` and `edit_file` — running notes, drafts
  of long output, intermediate results — without touching anything of the
  user's. The desktop shows what it wrote as `1 scratchpad edit +71` under the
  reply, and that line persists.

Writing in the USER's directories is deliberately stricter: only inside the
configured workspace roots, and `edit_file` / `write_file` both refuse to
overwrite a file the agent has not read first — an unread overwrite destroys
whatever it did not know was there.

## Artifacts

A reply scrolls away; an artifact does not. `artifact_create` stores a document,
chart, table, code or PDF under a stable id; `artifact_download` saves a PDF or
Word form from the web; `artifact_list`/`artifact_read` find them; `artifact_edit`
changes a span or fills a form, as a new version; `artifact_export` writes a file;
`artifact_delete` hides one; `artifact_send` puts one in your Telegram or Discord
chat once you approve. `artifact_preview` opens an app or web page as a real page
at a link that works only on this computer, so the agent can look at what it built
(errors show in a red strip) and, if you ask, open it in your own browser. You sign PDFs in the Artifacts panel. Before a poster, post,
slide or card, `design_guide` gives the agent artboard sizes, type, palettes and a
checklist, so a design looks finished without a design skill installed.

## Teammates (Agent Cowork)

Persistent named teammate agents, stored in the same local database.

- **Created on request only:** `cowork_create_teammate` (name, role,
  instructions, tool names). A fresh install ships with nobody; a teammate
  outlives the conversation and spends its own budget, so never make one
  unasked. Scope its tools — each is re-sent as schema on every completion
  it makes. With no list it gets a read-only set; writing, sending or running
  commands must be granted on purpose. Change or remove one with
  `cowork_update_teammate` / `cowork_remove_teammate`, only when asked.
- **Team suggestions:** `suggest_team` can offer one or two teammates after the
  owner describes ongoing work or requests a research job with a concrete topic.
  Choose Yes to create them, or Not now to continue with the current agent.
- **Strictly reactive (v1):** they work only when something reaches their
  inbox — `cowork_send`, another teammate, or a handoff. Nothing is picked
  up unprompted; that is deliberate.
- **Handing off work:** Cubby chooses an existing specialist for independent
  parts of the person's goal using `cowork_team` and `cowork_send`. Each
  assignment appears in **Team activity**. Cubby can collect the exact
  contribution with `cowork_replies(wait_for)` and use it in the same answer.
- **Team activity:** Context shows which teammate is working and opens their
  chat. Add a chat panel to compare up to four teammate chats at once.
- Replies are hop-capped at 3 so teammates cannot ping-pong on tokens.
- **Approval gates:** destructive shell commands and non-GET HTTP from a
  teammate BLOCK until the human answers Approve/Deny in chat. Expiry fails
  CLOSED — expired is refused, never silently approved.

## Background workers

- In chat, **Stop** stops the current reply and its workers. **Stop work** in
  the Workers card also works after the reply ends. Workers show **stopped**
  when they finish stopping.
- In the notebook, use `rlm.cancel(nameOrId)` to stop one worker or
  `rlm.cancel()` to stop that chat's workers. Check `rlm.wait()` or
  `rlm.observe(nameOrId)` before saying a worker has stopped.

## Asking the agent about itself

Do not answer from memory about the runtime's current state — ask it:

- `self_tools` — every tool registered right now, with descriptions. Read
  from the live registry, so it is never out of date.
- `self_describe` — full runtime identity, all subsystems at once.
- `self_status` / `self_health` — per-subsystem heartbeat, availability.
- `self_subsystem <name>` — deep dive on one subsystem.
- `token_usage` — what we sent by category vs what the provider charged,
  cache hits included (TUI: `/usage`).
- `self_runtime`, `self_providers`, `self_memory`, `self_connectors`,
  `self_genome`, `self_dreams`, `self_lora`, `self_progress` — narrower views.

The rule the substrate is built on: nothing may be invisible to the agent. A
question about what Cinderpaw IS is answered from this document; one about what
this instance is DOING or HAS needs the matching `self_*` tool.

## Chat slash commands

`/help` (all commands + keys), `/model`, `/connectors`, `/memory`, `/dream`,
`/lora`, `/tools` (tool-call browser), `/status`, `/doctor`, `/providers`,
`/compact` (summarize older context), `/think` (toggle reasoning visibility),
`/verbose on|off` (runtime event lines), `/usage off|tokens|full` (per-reply
token footnote), `/restart` (restart the runtime).

## CLI commands

`cinderpaw` (chat), `cinderpaw setup [--classic]`, `cinderpaw gateway start|stop|restart|status`,
`cinderpaw status`, `cinderpaw doctor` (health checks), `cinderpaw logs [-f]`,
`cinderpaw model`, `cinderpaw connectors …`, `cinderpaw dreams`, `cinderpaw meta …`,
`cinderpaw config get|set`, `cinderpaw completion <shell>`.

## Files & troubleshooting

- `~/.cinderpaw/` — settings.json, connectors.json, api-token, gateway.log,
  optional SOUL.md override (personality).
- Something broken? `cinderpaw doctor` runs health checks; `cinderpaw logs` shows
  the gateway log; `cinderpaw gateway restart` restarts the runtime.
- The gateway listens only on 127.0.0.1:11435 with a bearer token — nothing
  is exposed to the network.
- **"cinderpaw-agent not running" in the desktop app, and reinstalling changes
  nothing.** The usual cause is a SECOND Cinderpaw already running on this machine —
  typically a CLI `cinderpaw gateway` started in a terminal. One profile holds one
  exclusive lock on the memory database (`~/.cinderpaw/agent/.writer.lock`, stamped
  with the owning process id), so the app's own sidecar cannot open it and dies
  at startup. Fix: `cinderpaw gateway stop`, or close the other Cinderpaw, then restart
  the app (two coexisting instances need separate `CINDERPAW_HOME` + `api_port`).
- **The "went offline" banner does not clear by itself** after the runtime
  is back: quit from the tray icon (closing the window is not enough), reopen.

## What Cinderpaw is NOT

- Not a cloud service: conversations, memory, and models stay on-device
  unless the user configures a cloud model provider.
- No telemetry of chat content. One install count at setup (version + OS + an optional button for where they heard about Cinderpaw,
  once, refusable) and an opt-in daily usage summary per model, no
  text; see PROMISES.md 4.
- Not unsupervised in the user's project by default: in the default mode,
  writes are refused outside the configured workspace roots (Full access
  widens that, see the permission modes above), and the agent must read a
  file before it may overwrite it.
- The agent cannot edit its own settings, memory database, or identity files
  under `~/.cinderpaw` — configuration changes go through the commands and
  surfaces above. The ONE exception is `~/.cinderpaw/workspace`, its scratchpad,
  which is writable by design and holds nothing of the user's.
