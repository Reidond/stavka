# Stavka — product specification

Stavka is an LLM commander for Arma Reforger. A model commands one faction in
a Conflict scenario, so people can play solo or coop against an opponent that
plans, reacts, adapts and can explain itself.

| | |
|---|---|
| **Written** | 2026-12-10. Checked against the code, the merged pull requests and the recorded runs on 2026-12-23 |
| **Status** | Milestones M0 to M3 are built, with gaps listed in section 11. M4, the public release, is not done |
| **Previous design and code** | `git show f4efa4d:PRODUCT.md`; implementation at `f4efa4d` |
| **Engine findings** | [ENGINE_RESEARCH.md](ENGINE_RESEARCH.md) |
| **Engineering rules** | [AGENTS.md](AGENTS.md) owns stack, layering and verification rules; this document owns what is built and why |

How to read this document:

- Text without a mark describes what is built on `main`. **Not built** and
  **Not shown** mark the rest. "Not shown" means the code exists and no real
  run has proved it.
- **Away decision** marks a choice taken while the owner was away. The owner
  may reverse it. Each one says why it was made and how to undo it.
- A number in brackets such as (PR 46) names the pull request that holds the
  full evidence.

## 1. Product

**What the player gets.** An enemy faction that holds and takes Conflict bases
with native Arma AI squads, led by a model that reads the battlefield through
its own units' eyes, and a debrief afterwards that shows what the enemy
commander saw and why it acted.

**Positioning.** Stavka is not the first model-led commander for Arma Reforger.
On 2026-12-23 the Workshop holds rule commanders with thousands of downloads,
and at least four addons in which a language model commands or directs a war.
Each of those needs the server owner to run a companion service and to bring a
model key or a local model. Stavka differs where a player can check it: nobody
but the operator sets up, hosts or pays for anything; on the HQ path the model
sits in the game's own commander seat, changes none of the mode's rules and
tasks players through the game's own task list; and the commander's debrief
says what it saw, what it intended and what failed. On the HQ path the side's
players read the model's intent on their map (section 8), and after the match
the players of both sides read on the game's end screen what the model wanted
(5.4; not yet seen on a client). **Not built:** the full debrief for players.
The war room and the debrief are shown to the operator only.

**Release 0.1 ships three things and nothing else.**

1. **An LLM general.** Every strategic decision — where to attack, what to
   hold, when to reinforce or withdraw — is made by an LLM and carries a
   one-line stated intent.
2. **Model sergeants.** Every squad's local reaction is chosen by a small,
   fast model (section 4.2), inside a 2 second deadline and for cents per
   hour.
3. **A commander that explains itself.** A live war room for the operator
   with every decision, its intent and its outcome, and an LLM-written debrief
   at mission end.

**What a release is.** The addon published on the Workshop and the operator's
own public game server, running against the operator's own Cloudflare
deployment. Other operators hosting their own Stavka comes later. `mods/Stavka`
is not published. The old research harness `StavkaTest` 1.0.2 has been public
on the Workshop since 2026-04-01, and its page describes the old design.

**What Stavka is not.** It does not replace the game's AI, pathfinding or
combat. It does not see ground truth. It is not a hosted service for other
people's servers.

**Measure, do not gate.** A rule commander stays in the product as the safety
net and as a baseline. Paired sessions against it and against a public rule
commander on the same scenario (AI Conflict on stock Conflict; the game's own
AI commander on the HQ seat) are run and published after release; they inform
the roadmap and do not block 0.1.

**Prior art, checked on the Workshop 2026-12-23.** Downloads and ratings are
the Workshop page's own.

| Mod | What it is | Standing |
|---|---|---|
| AI Conflict (Core and map addons) | Rule commanders for both sides in stock Conflict on Arland and Everon: ten squads a side, transport, supplies; players order squads from the map; runs solo from the Play button. No LLM | Core 0.3.1 of 2026-11-20, 11,083 downloads, 96% of 23 votes |
| Arma Commander: Actual | Port of the Arma 3 mod: command squads from the map and fight beside them; AI commanders with five doctrines. No LLM | 0.7.1 of 2026-11-27, 4,414 downloads, 92% of 13 votes |
| General Staff – AI Commander | Rule and doctrine commander per side, fog of war, supply, forward bases; simulates far groups as data and spawns near players, capped at 120 soldiers; a tablet with SITREP and tasks for players. No LLM | 1.0.81, unchanged since 2026-12-09, 2,094 downloads, 96% of 24 votes |
| Clausewitz – AI High Command | Own game mode with two AI headquarters; rule commander built in, an LLM per headquarters through a sidecar the host runs with the host's key; web dashboard with a live map; SITREPs and free-text radio to HQ for players | 1.5.0 of 2026-10-17, built for game 1.8, 912 downloads, 93% of 14 votes |
| Conflict HQ PvPvE | Rule commanders for both sides in HQ Commander on Everon; steps aside while a player holds the seat. No LLM | 1.2.8 of 2026-10-13, built for game 1.8, 821 downloads, 67% of 6 votes |
| AI War – Core | LLM game-master framework for Conflict servers through self-hosted middleware with a dashboard | 1.0.15 of 2026-12-01, 737 downloads, 74% of 23 votes |
| AI Commander by DarkCipher0x | AI in the native Conflict commander seat; always-on rule commander plus an optional model bridge (Claude API, Ollama, OpenAI-compatible); orders validated in game; announces its intent to its faction; AI capture and free squads by default | Test build 0.3.7 of 2026-11-30, unlisted, Arland only |
| ODK_Conflict_AIIA_TW | Conflict on Everon with a local Ollama model as the only strategic decision-maker, through an external backend; nine dependencies | 1.0.2 of 2026-10-11, built for game 1.8, 10 downloads, no votes |

The architecture is proven by others, mature free rule commanders exist, and a
language model in command is no longer new. Neither "an AI commander" nor "an
LLM commander" is the reason to build Stavka. The reason is what the
positioning paragraph names. Being early no longer counts: at least six more
addons with an AI commander or director were first published between 2026-12-09
and 2026-12-23. The addons updated since November target game 1.9, and so does
`mods/Stavka` (section 9).

## 2. Principles

1. **Ship small and early.** Release 0.1 is the three items in section 1.
   Anything that does not serve them waits.
2. **The game is the test bench.** Behaviour is proven on a real dedicated
   server. Nothing is built to stand in for the game until captured game data
   justifies it.
3. **The addon defines the wire.** `mods/Stavka` is the most validated artifact
   in the repository. The protocol package matches it.
4. **A tick never waits on a model.** Ticks are answered from state in
   milliseconds. Decisions are made out of band and delivered on a later tick.
5. **Model first, rules as the net.** Models decide. Code validates every
   order, computes every number, and takes over when a model is unavailable.
6. **Cloudflare first.** A model is called through the Workers AI binding and
   AI Gateway whenever it is available there. A Container is used only for
   what the binding cannot do, and only after release.
7. **No hand-written provider plumbing.** No provider OAuth and no provider
   HTTP clients. Models are reached through the Cloudflare binding or, for
   subscriptions, the vendors' official runtimes.
8. **One operator, one deployment.** No multi-tenant accounts, no brokering of
   other people's subscriptions.
9. **Small surface.** Three Cloudflare services, one addon, one game host. A
   new service needs a reason the existing ones cannot absorb.

## 3. System

```
 Game host (winbutt) — containers only           Cloudflare
┌─────────────────────────────────┐   ┌──────────────────────────────────────────┐
│ reforger-server                 │   │ Stavka app — stavka.sands.red, Access    │
│  └─ mods/Stavka (authority)     │──►│  ├─ game ingress /api/connect|map|tick|  │
│      HTTPS out, 3 auth headers  │   │  │                disconnect             │
│ reforger-test   (per run)       │   │  └─ operator API, for the web UI and the │
│ host-agent      (control API)   │◄──│     stavka CLI                           │
│ cloudflared     (tunnel)        │   │            │ service binding             │
└─────────────────────────────────┘   │            ▼                             │
        ▲ Cloudflare Tunnel, private  │ Commander — private                      │
        └─────────────────────────────│  one Durable Object per session+faction  │
                                      │  state · general · sergeants · rules     │
 Operator browser or CLI ────────────►│            │ service binding             │
   (Cloudflare Access)                │            ▼                             │
                                      │ Inference — private                      │
                                      │  AI binding → AI Gateway                 │
                                      │   typesafe/jev · anthropic/…             │
                                      │  later: Container for subscriptions      │
                                      └──────────────────────────────────────────┘
```

| Piece | Where | Runs on | Purpose |
|---|---|---|---|
| Addon | `mods/Stavka` | Game server container | Reports state, executes commands through native AI |
| Stavka app | `apps/stavka`, Worker `stavka-app` | Cloudflare Worker, public behind Access | Game ingress, operator API and web UI |
| CLI | `apps/cli`, `pnpm stavka` | The operator's machine | The same operator API from a terminal |
| Commander | `services/commander`, Worker `stavka-commander-v2` | Cloudflare Worker + Durable Objects, private | Session state, general, sergeants, rules, logs |
| Inference | `services/inference`, Worker `stavka-inference-v2` | Cloudflare Worker + Durable Object, private; a Container later | Tier resolution, budgets, model calls |
| Host agent and tunnel | `host/agent`, `host/cloudflared` | Game host containers | Let the deployment control and observe the game server |

Deployment order is inference, Commander, app. Commander and inference have no
public URL and are reached only through service bindings. Every service reports
the commit it was deployed from, and the app compares the three.

**Two ways to play.** The addon has two paths, and only one runs at a time
(section 8). *Direct squads* on Conflict Arland is the default and what the
live server runs. The *native HQ seat* on Everon is opt-in: the model holds the
game's own commander role. The sergeants and the rule commander exist only on
the direct path.

## 4. Inference service

### 4.1 Job

Two operations, and nothing else:

- **classify** — typed questions over a state document, answered with labels,
  confidences and probabilities. Fast and cheap; used for sergeants and triage.
- **decide** — instructions, an input document and a JSON schema, answered
  with one schema-valid JSON result. Used for the general and the debrief.

The service owns tier resolution, model pinning, budgets and usage records. It
is not a provider-compatible proxy and has no dashboard of its own.

### 4.2 Backends

| Backend | Operation | How it is called | Status |
|---|---|---|---|
| Jev, `typesafe/jev` pinned to `jev-1.13.0` | classify | Workers AI binding, `env.AI.run` | Built; the live sergeant tier |
| Claude, `anthropic/<exact model>` | decide | The same binding, routed by AI Gateway, on the operator's Anthropic API key | Built; the live general and debrief |
| Claude, `anthropic/claude-haiku-5.5` | classify, where Jev is not wanted | The same path as decide: one turn, no tools | Built; not in use |
| Codex CLI in a Container | decide on a ChatGPT subscription | Section 4.7 | Not built; after release |
| Claude Agent SDK in a Container | decide on a Claude subscription | Section 4.7 | Not built; after release |

**Jev** is a decision model from TypeSafe AI, not an LLM: it takes a `state`
and a map of named `questions` and returns typed answers, never text.

| Question type | Returns |
|---|---|
| `noul` | Probability of yes |
| `choice` over named criteria | Chosen label, confidence, probability per label |
| `score` over ordered criteria | Score, confidence, probability per level |

- 32,000-token context; many questions per call, evaluated in parallel.
- Listed at $0.042 per million input tokens with no output charge.
- It cannot write, plan or act as an agent, and it can return a wrong but
  valid answer. Documented weak spots are counting, arithmetic, date
  comparison and large noisy state. Stavka therefore computes every number in
  code and hands Jev a compact list of facts.
- Measured on the deployment: 41 sergeant calls in the match of 2026-12-15 took
  250 to 1,232 ms, median 313 ms, and cost $0.0037 in total at the listed
  price. None missed the 2 second deadline. Its accuracy is not measured (S11).
- TypeSafe refuses callers by region. A call started from the operator's
  request in Ukraine got HTTP 451 on 2026-12-10. The same call started from
  the service's own timer is served since 2026-12-11, in 143 and 154 ms at the
  provider (section 4.5).

**Claude as the classifier.** The service can ask a small Claude model the
same typed questions in one turn and map the reply to the same answers, so
callers do not change. The numbers differ: Jev's probabilities are a
classifier's output, Claude's are the model's stated estimate and are not
calibrated, so confidence thresholds are set per backend. Classify has no
retry and no repair on either backend.

**Claude through the binding.** Third-party models are called with
`env.AI.run` and an `<author>/<model>` id. The provider key is stored in AI
Gateway. The service asks for JSON in the prompt and checks every result
against the schema. Sending Anthropic's own `output_config.format` on this path
is a switch (`ANTHROPIC_STRUCTURED_OUTPUT`) that nobody has tried live (S12).
Decisions run at effort `medium` with at most 8,192 output tokens, thinking
included.

### 4.3 Tiers

Callers name a tier, never a model.

| Tier | Operation | Used by | Live since 2026-12-22 | Daily cap |
|---|---|---|---|---|
| `stavka/sergeant` | classify | Squad reactions and event triage | `typesafe/jev-1.13.0` (since 2026-12-11) | $1 |
| `stavka/commander` | decide | The general | `anthropic/claude-opus-5.6` | $5 |
| `stavka/heavy` | decide | The debrief; never in live play | `anthropic/claude-opus-5.6` | $5 |

The owner maps each tier to an exact, pinned model on the Models page or with
`pnpm stavka models`. A model is saved for a tier only after a probe of that
exact model succeeds. A save probes only the tiers whose model changed, so a
cap can be changed or a tier unmapped at once, also while a provider is
failing. A save sends every tier, so it names the mapping it was made from: if
the mapping was saved from somewhere else meanwhile, nothing is saved and the
owner is told (`MAPPING_CHANGED`), instead of the older caps coming back.
Nothing picks "the first available model", and nothing follows a
moving alias such as `jev-latest`. Cloudflare's Claude ids carry no snapshot
date, so the id is the finest pin that exists there.

Before the owner saves a mapping, the service shows a proposal from its code.
That proposal still names `anthropic/claude-haiku-5.5` for the sergeant tier.
It does not affect the live mapping.

*Decision of the owner, 2026-12-22: use the latest Opus.* Before it the general
ran on `anthropic/claude-sonnet-5.5` and the debrief on
`anthropic/claude-opus-5.5`. Opus 5.6 requires 30-day data retention at
Anthropic. Measured on 2026-12-22 from a workstation, three calls each (PR 102):

| Request | Opus 5.6, effort `medium` | Compared with |
|---|---|---|
| The HQ seat's choice | 2.5–3.0 s | Sonnet 5.5: 3.0–3.1 s |
| The squad general's decision | 9.1–10.7 s | Sonnet 5.5: 9.1–10.5 s |
| Debrief | 14–15 s | Sonnet 5.5: 11–12 s |
| Classify | 4.7–5.5 s | Haiku 5.5: 3.2–3.8 s |

Neither Claude model meets the sergeants' 2 second deadline on that path.

### 4.4 Request contract

Internal HTTP over the service binding, defined contract-first in
`packages/inference-api`.

| Operation | Purpose |
|---|---|
| `POST /v1/classify` | Ask typed questions about a state |
| `POST /v1/decide` | Run one structured decision |
| `POST /v1/probe` | One minimal call to an exact model |
| `GET` / `PUT /v1/tiers` | Read or replace the tier mapping, with each provider's last observed state |
| `GET /v1/usage` | Calls, tokens and spend per tier and day, and of probes per day |
| `GET /v1/revision` | The commit this service was deployed from |

`classify` takes `request_id`, `tier`, `state`, `questions` and `deadline_ms`,
and returns each answer with its probabilities. The caller, not the service,
decides what confidence is enough to act on.

`decide` takes `request_id`, `tier`, `instructions`, `input`, `output_schema`
and `deadline_ms`, and returns the `output`, token `usage`, the exact model
used and latency.

| Status | Meaning | Caller does |
|---|---|---|
| `ok` | Answer is well-formed | Use it |
| `invalid` | Output failed the schema after one repair attempt | Log, stay on rules this cycle |
| `limited` | Rate-limited, out of subscription usage, or over the spend cap | Switch to `degraded` until the reported reset; over the spend cap, which the owner can raise at any time, try again on the usual backoff (section 5.3). When only the calls being made now hold the rest of the cap, stay on rules this cycle |
| `unauthenticated` | Key rejected, or a subscription login expired | Switch to `degraded`, flag it |
| `timeout` | Deadline passed; the call was cancelled | Stay on rules this cycle |
| `failed` | Provider or platform error, including a provider's refusal by region or caller location and a call the service's timer did not start; the message says which | Stay on rules this cycle |

### 4.5 Execution rules

- No tools, no file or network access for any model, one turn per request.
- Target deadlines are 2 seconds for classify and 60 seconds for decide. The
  debrief gets 120 seconds.
- Every model call, a probe included, is started from the service's own timer
  and not from the request that asked for it. The call then carries the data
  centre's location and not the caller's. Anthropic and TypeSafe both refused
  calls whose chain started in Ukraine while the key was valid. The wait for
  the timer is bounded: a call it has not started within half the deadline (0.5
  to 5 seconds) is `failed` with its own message and is never sent from the
  request instead.
- `request_id` is idempotent for 24 hours: a repeat returns the stored result.
- Each tier carries an owner-set daily spend cap; reaching it returns `limited`.
  The most that the calls under way can cost counts against the next one, so a
  day ends above the cap by less than one call. A call that timed out, lost its
  connection, or was open when the service restarted, counts as the most it can
  have cost, because its cost is never learned, and the Models page says so.
  Probes are counted apart and have a daily cap of their own of $1. A model
  without a price cannot be saved or probed.
- There is no automatic fall-through between providers or from a subscription
  to metered billing. The fallback is always the rule commander.

### 4.6 Credentials in release 0.1

- The Anthropic API key is stored in AI Gateway's key store, set out of band.
  It never reaches a Worker, and it is never entered in Stavka's UI, returned
  by an endpoint or logged. The Models page shows what the last call or probe
  to each provider showed (answering, key rejected, limited, refused by region,
  failing) and when. The deployment's own statement that a key is stored is
  shown only until the first call.
- Jev is called with the Cloudflare account's own binding. Whether it uses a
  TypeSafe key in AI Gateway or bills through Cloudflare is not recorded (S11).

### 4.7 Later: subscription runtimes

**Not built.** After release, the same `decide` contract gains two backends
that run on the operator's subscriptions instead of a metered key. They need a
real process and filesystem, so they live in a Cloudflare Container fronted by
the inference service's Durable Object.

- **Codex CLI**, driven through `codex app-server`. Sign-in is a device-code
  flow: `account/login/start` with type `chatgptDeviceCode` returns a
  verification URL and user code, and `account/login/completed` fires when the
  owner approves in their own browser. Credentials live in
  `$CODEX_HOME/auth.json`.
- **Claude Agent SDK**. No device-code flow is documented. The candidate is
  the runtime's own claude.ai login run in the container with the URL relayed
  out and a one-time code relayed in (spike S2); `claude setup-token` is the
  documented alternative.

Rules that apply when this is built:

- No password, access token or refresh token passes through Stavka's UI, API
  or logs. The runtimes own their tokens and refresh them.
- Each account has a private home directory. A runtime process receives only
  its own account's credentials; a stray API key in the environment would
  silently override a subscription login.
- A Container's disk resets on sleep. The service keeps an AES-GCM encrypted
  copy of each account's credential files in Durable Object storage, restores
  it on start, and deletes it on logout.
- Only the `owner` role can connect, probe or remove an account.
- Anthropic's Agent SDK documentation says third-party developers may not
  offer claude.ai login in their products without approval. The only
  supported case is the operator running the agent themselves under their own
  subscription, which is the reason for principle 8.

## 5. Commander service

### 5.1 Shape

One Durable Object per `session_id` + `faction`, and one registry object that
lists them. `mission_epoch` fences out a previous game process: a tick or
connect with an older epoch is rejected, and tick receipts are immutable per
epoch.

### 5.2 Ticks

A tick does three things and returns: merge the full or delta snapshot into
state, collect any decision that finished since the last tick, and reply with
queued commands, the cadence hint and commander status.

- Idempotent by `tick_id`: a repeated tick returns the same reply. The last 64
  replies are kept.
- A delta whose `since_tick` does not match the last acknowledged tick is
  answered with `request_full_snapshot: true`.
- A command stays pending until the addon reports a terminal receipt. One
  without any receipt is sent again after 15 seconds, three attempts in all, and
  an order only while its group is still in the snapshot. Then the Commander
  stops waiting (`receipt_timeout`); a receipt that comes after all still
  counts.
- The stored reply to a repeated tick carries the orders of its time. The addon
  refuses them when it first sent that tick more than 40 seconds ago (section 7,
  "Receipts").
- The addon times a request out after 20 seconds and stops on most 4xx
  responses, so the handler is fast and returns 4xx only for errors the
  operator must fix.

### 5.3 Decisions

| Mode | Who decides | When |
|---|---|---|
| `rule` | Deterministic rule commander | Before a grant; always available |
| `llm` | The LLM general through `stavka/commander` and model sergeants through `stavka/sergeant`, rules as safety net | Owner has granted AI for this session and faction, for this mission or also for later ones |
| `degraded` | Rules, while the general's tier is unavailable | `stavka/commander` limited, its key rejected, or three failures in a row |

This section describes the direct-squad path. The native HQ seat differs; see
"The HQ seat's decisions" at the end of this section.

**The general** runs on a Durable Object alarm, about every 45 seconds, and
early when triage says an event warrants it. Triggers coalesce; at most one
decision is in flight per faction. Its output is a set of orders, each with a
one-line intent, plus a standing order per group that bounds what that group's
sergeant may do.

**Under fire the general is paced to its grant.** A grant of 60 requests for
30 minutes must last the whole 30 minutes of a fight.

- While any squad has a known enemy within 600 m, the general is called at most
  every 90 s (`GENERAL_UNDER_FIRE_SECONDS`). Triage, a sergeant's escalation
  and an urgent event mark it due and wait for that call.
- Only hard events are answered sooner, 10 s after the last call: a squad
  destroyed (`group_destroyed`) and a held objective lost.
- The sergeants are asked in at most one classify round a minute
  (`SERGEANT_ROUND_SECONDS`, 60), one request for up to six squads.
- Over 30 minutes that is at most 20 calls of the general and 30 rounds, which
  leaves 10 requests for hard events, the first call and the debrief.
- Only a hard event's call may run ahead of the grant's pace. For the rest, once
  a share of the grant's time has passed, the requests used may not exceed the
  same share of the budget plus six.
- When hard events have run so far ahead that the general's next call is more
  than one interval (45 s) away, the rules command the squads until then, as
  after a call that failed: every 45 s, and only when something is new since the
  general's last decision. A hard event is still the general's. The mode stays
  `llm`. The owner sees one line in the session's notes, `the rules command for
  the general until 21:14:05 UTC: …` with the requests used, and the rules'
  decisions in the log with the trigger `paced`. *Away decision, 2026-12-24.*
  Before it, ten hard events ahead of a grant of 120 requests for 5 hours left
  the squads about 25 minutes without anybody's orders. To undo it, let
  `outOfPace` in the Commander's `session/engine.ts` return false.

*Away decision, 2026-12-11.* Before it, a live grant of 60 requests for 30
minutes was spent in eight minutes, because triage woke the general on almost
every event. In the scripted session `under-fire`, ten minutes of such a fight
now take 8 general calls and 10 rounds; before, 20 calls and 40 sergeant
requests spent the grant in 3 min 25 s. In the live match of 2026-12-15 the
grant lasted almost 28 minutes: 19 calls and 41 rounds. To undo it, set both
variables to 0.

**The general is called only when there is something new.** On its interval
the Commander compares a digest of the situation with the one the general's
last applied decision was given, and makes no model call while they are equal.

- In the digest: each objective's status, whether it can be taken now and
  whether a capture is running; each group's order state, whether it can be
  ordered, whether it is at or below half strength, whether it stands still and
  whether a known enemy is within 300 m; whether an objective not held has known defenders; how many
  enemies are known, in bands of none, 1 to 4, 5 to 11 and 12 or more; whether
  manpower is at the reserve and whether a squad can be spawned, also in the
  place of a spent one; the doctrine.
- Not in it: positions, the clock, capture progress and contact ages.
- The orders of that decision count as given: they are no news to the general.
- A grant, a change of mode, a reconnect, any order that failed or was
  rejected, and every early trigger lead to a call whatever the digest says. An
  order replaced by a newer one did not fail.
- After five minutes without a decision the general is called anyway
  (`GENERAL_MAX_SILENCE_SECONDS`, 300).
- A look without a call spends no request and writes no decision. The session's
  log carries one line per run of such looks.

*Away decision, 2026-12-10.* Before it, a general with nothing to do spent
twelve requests in ten minutes answering "hold". To undo it, set
`GENERAL_MAX_SILENCE_SECONDS` at or below the interval; on the native seat at
10 s or less, because there it is also how long an answer with no choice stands.

**Sergeants are a small classify model.** For each group, on an urgent or
notable event and on a slow heartbeat, the Commander asks the sergeant tier a
few typed questions: press, hold, fall back, flank or call for support; is this
contact a threat to the objective; how urgent is it. The state it sees is a
short list of facts computed in code — strength ratio, distances, time since
contact — never raw snapshots. An answer is acted on only above a confidence
threshold and inside the general's standing order; otherwise the group keeps
its order.

The threshold is 0.6 (`SERGEANT_CONFIDENCE`). A sergeant's confidence is the
probability the model gives the label it chose among five, so 0.6 means that
label is more likely than the other four together. *Away decision,
2026-12-11.* In a live match 8 of 19 answers fell below it, all `press` or
`call_support`; each kept the general's order, which is the safe outcome.
Whether Jev's probabilities can be trusted as thresholds is still open (S11).

**Triage** uses the same model: does this event warrant an early decision from
the general. No classify request is sent while no group has a known enemy in
range: an urgent event then wakes the general directly and the rest wait for
its interval.

**A failing sergeant tier suspends only the sergeants.** When
`stavka/sergeant` is limited, has its key rejected, or fails five times in a
row, the sergeants and triage stop, with the same backoff (120 s, doubling to
900 s) and one-call probation as `degraded`. The session stays in `llm`, the
general keeps deciding, urgent events go to it directly, and the operator sees
the suspension and its reason. *Away decision, 2026-12-10.* Before it, five
sergeant failures put the whole session in `degraded`.

All model calls run off the tick path.

**The planner checks every order** before it is queued:

- the group exists and is controllable, and ids are unique;
- the position is finite, inside the map and traversable. While no map briefing
  is stored, it must lie no farther than 500 m outside the rectangle of
  everything the snapshots have reported, and not west or south of the world
  origin;
- the manpower reserve (12) and the group cap allow a spawn, whoever asks;
- a spawn lies within 300 m of an objective the faction holds
  (`spawn_not_at_held_objective`). The addon checks the same against the bases
  as they are when the order arrives, and puts a squad anywhere else it is asked
  to. A base of its own with an enemy near reads `contested` and is still
  held: it is the contested base that does not say `capturable`;
- an attack, or a sweep into a base's capture area, does not aim at an objective
  that says it cannot be taken now (`objective_not_capturable`);
- a squad at or below half strength is not sent against an objective with known
  defenders, nor by its sergeant at an enemy within 300 m of one
  (`group_too_weak`);
- the order does not repeat the one its group is carrying out (same kind, same
  place within 25 m). When another order for that group still waits to leave,
  the waiting one is dropped and the group goes on as it is;
- a decision gives a group one order, the first that passes;
- no reply carries more than 64 commands.

Rejected orders are logged with a reason and never sent. The general's
situation states the reserve and how many reinforcements would be accepted now,
those on the way counted, so it does not keep ordering one that is refused.

**Objectives that can be taken now.** The Commander asks the addon for
`capturable` on every reply (section 7). The rule commander attacks only
objectives that are not held and do not say `capturable: false`, nearest first,
and holds what it has when none is left. A base of another owner that its own
squads contest is a target when it can be taken. The general is told per objective
whether it can be taken now, the capture timer, and what `contested` means. An
objective that does not say is treated as before the field existed.

**Orders are stable.** A new order makes the addon fail the group's running
one as `superseded`, so an order is sent only when it changes something. The
rule commander leaves a group on its order while that order still has a point.
It orders only groups without one: idle, finished, failed, or stale (the group
idle two minutes after the order, a move, attack or sweep older than sixteen
minutes, one more than the addon's own deadline, or an order that names no
objective, such as a sergeant's, older than five minutes). It gives up a kept
order in four cases only: a garrison above the doctrine's share returns its newest
defenders to the attack, a held objective threatened with nobody on it and
nobody free calls the nearest attacker home or, with none it can call, takes a
squad from a quiet base that has another, an assault that is lost or a squad too
weak for it withdraws, and a spent squad is retired (below). A squad
at or below half strength is not returned to the attack: it stays as the
garrison, and a sound one goes. *Away decision, 2026-12-23.* Before it, the weak
squads of a beaten attack came home and the sound ones there never left. The
rules reinforce one squad at a time: none while another is still forming, wherever it is, and none while a squad stands
idle within 150 m of where the new one would appear. A squad the rules have
nothing for, because it could get nowhere, does not count. The new one appears
at the held objective farthest from any enemy or objective not held; one where a
squad stands that could get to no target comes last. *Away decision,
2026-12-23.* Before it, a base with no way out was given one squad after another,
and none of them ever fought.

**The rules fight by strength.** The only measure of the enemy is the contacts:
one per enemy soldier a squad has seen (section 8). An objective's known
defenders are the most contacts seen at once within 300 m of it, remembered for
ten minutes after the last one is out of sight. Without that memory a squad
that pulls back would find every defended base empty. The rule commander:

- never sends a squad at or below half strength into an assault, and withdraws
  one that falls to it to the nearest held objective, of those with the fewest
  squads when it is the garrison there;
- calls no squad away from a base it is taking, worn or not: while a capture runs
  at an objective the side does not hold, a squad within 300 m of it keeps the
  order it has, gets no other and is not retired;
- attacks an objective only with squads ordered in together that count at least
  twice its known defenders (`ASSAULT_RATIO`), and takes one with fewer than
  four known to have four (`UNSEEN_DEFENDERS`): two sound squads go together,
  and one alone waits for another. An assault that is under way takes more
  squads as long as all of them together at least match the known defenders
  (`HOLD_RATIO`). A free squad joins an assault that is still short of soldiers
  before it starts another. Until there are enough they gather at the held
  objective nearest the target. Only the known defenders count for a squad
  that can reach no such objective, and for one that gets no company soon: no
  squad can be raised now or is on its way, no spent one can make room, no sound
  one is attacking, and the free ones count fewer than eight soldiers together;
- withdraws the whole assault when its squads are outnumbered by the known
  defenders while no capture is running;
- calls an attacker home to a threatened held objective (a known enemy within
  300 m, or it reads `contested`) only when that attacker is not itself in
  contact, takes no base and is no farther than 1,000 m;
- raises no squad where a known enemy is within 300 m of where it would appear,
  and none at a base that reads `contested`.

*Away decision, 2026-12-11.* Before it, the rule commander sent squads of one
soldier out of six against a defended base, and called a squad in contact back
across the map for an enemy 600 m from a headquarters. *Away decision,
2026-12-23:* a base nobody has seen counts as defended by four. Before it, squads
went one at a time against bases whose defenders they had not seen yet, and each
was worn down alone. To undo it, set `UNSEEN_DEFENDERS` to 0. *Away decision,
2026-12-24:* nobody leaves a capture that runs. Before it, a worn squad was
withdrawn from a base at 70%, and one enemy near an empty base called a sound one
out of it. A capture takes about a minute and the rules decide every 45 seconds,
so worn squads never finished one. To undo it, let `isTaking` in
`brain/orders.ts` return false.

A base of the side's own that reads `contested` (the planner's checks above) is
held and threatened for the rules too, whether or not a squad sees the enemy in
it: it is garrisoned and defended, never attacked. *Away decision, 2026-12-24.*
Before it, the rules sent a squad to take their own headquarters while an enemy
patrol walked through it (issue 426). An addon that never sends `capturable`
does not say whose a contested base is, and there the rules still defend it and
attack it. A base that fell with a squad in it reads `contested` as well, and says
`capturable`: the order to hold it has no point any more, the squad gets another
and counts as nobody's garrison. *Away decision, 2026-12-24.*

**A spent squad makes room for a new one.** A squad never gets a soldier back,
and the cap counts squads, not soldiers. With the cap reached, manpower for a
squad and a quiet base for it to appear at, the rule commander sends the weakest
squad at or below half strength away (`despawn_group`), and the reinforcement
follows. Only a squad that this Commander raised, that is at a held objective or
has stood still for two minutes, with no known enemy within 300 m, and none at a
base of the side's own that reads `contested`. One at a time: the next goes once
a new squad has appeared, or after five minutes (`RETIRE_AGAIN_MS`). A squad the
game would not remove keeps its post for as long, and another is tried. An order
that came too late (`order_too_old`) was never tried and does not count.

No squad vanishes before the eyes of a player near it. A squad a player holds is
never ordered at all, a despawn included. The wire does not say where players
are, so the game decides: the addon does not remove a squad with a living player
of either side within 300 m of one of its soldiers (section 8). Its soldiers
join another squad that stands near and has room for them, and the reinforcement
follows as well. Where there is none the squad stays. This Commander
needs an addon with that refusal (#332, 2026-12-23): an older one removes the
squad before their eyes. *Away decision, 2026-12-23.* Before it, on the live
Arland server, worn squads filled the cap after 0.5 to 2.6 hours of a match and
no order was given again, for up to 62 hours. To undo it, let `spentSquad` in
`brain/rules.ts` return nothing.

The general can do the same. With the cap reached and such a squad there, its
situation says that one reinforcement is accepted. When it orders one, the
Commander sends the spent squad away right before it, in the same reply. Which
squad goes is chosen when the answer is applied, by the game's last report:
never one that attacks or is on its way to its post, unless it has not moved for
two minutes, nor one the same answer gives an order. One per decision, and none
when the reinforcement itself would be refused. When the game keeps the old
squad, because a player is near it or a new one would not fit in its place
(`ai_limit`), no new one comes and the general reads why. For five minutes it is
then offered no other: each refusal is a call of the model, and near players
every squad would be refused in turn. *Away decision, 2026-12-24.* Before it, a
full cap of worn squads left the general without reinforcements for the rest of
its grant. To undo it, let `squadToReplace` in `brain/replacement.ts` return
nothing.

**An attack that is held up ends.** An accepted attack or sweep whose squad has
stood within 300 m of the objective for five minutes while no capture ran is
closed by the Commander as failed, `attack_stalled`. The objective's known
defenders are raised to at least the strength of the squads that were held
there. The general is told and called at its next look; the rule commander
withdraws and gathers for a stronger assault. *Away decision, 2026-12-11.*
Otherwise the addon's fifteen minute deadline would leave a losing assault
running with nothing to act on.

**A squad that cannot get there goes elsewhere.** When the addon ends a squad's
order `destination_not_reached`, or ends two of its orders to the same objective
in a row `order_timeout`, the rule commander does not send that squad to that
objective for fifteen minutes, or until the squad is 200 m nearer to it than where
it failed. The squad attacks the next-best objective, or
holds the nearest held one it can get to, or stays where it is with no order. An
order to that objective that completes forgets the wait. The wait binds only the
rule commander (issues 71 and 73). The general is told which objectives a squad
could not reach in that time and is asked to send it elsewhere. *Away decision, 2026-12-23:* the 200 m. In
the live match a squad that failed before it had left its start came within
160 m of that base later, still marked as unable to reach it. *Away decision,
2026-12-24:* nearer, and not only away. Before it, in a simulated hour, two pairs
of squads took turns at a base with a blocked way: on the walk back to their post
the wait was over. Before the general was
told, in the live match of 2026-12-15, it sent the same squads to one
unreachable base again and again (section 11, M2).

**The general is told when a squad stands still.** A squad whose order sends it
somewhere else and that has stayed within 50 m of one place for two minutes is
shown with `standing_still_s`, and that alone makes the general's next look a
call. It is asked to give the squad a different order: pinned with an enemy near,
stuck with none. In the live match of 2026-12-15 squads stood 300 to 430 m short
of their target for two to twelve minutes, and the general saw only a running
order and a distance. *Away decision, 2026-12-23.* To undo it, raise
`STANDSTILL_MS` in `brain/standstill.ts`.

**The rules send a squad that is stuck elsewhere.** A squad that stands still
more than 300 m from where its order sends it is stuck when nothing explains it:
no known enemy within 600 m, no casualty in the last two minutes, no capture
running at its target or where it stands. The rule commander treats the target
as one the squad could not get to: for fifteen minutes, or until the squad is
200 m nearer to it, it gets the next-best target or the nearest held objective, and with
neither it keeps the order it has. *Away decision, 2026-12-23.* Before it, such
a squad waited for the addon's fifteen minute deadline, twice.

**AI is opt-in per mission.** A signed-in owner grants a bounded
authorization — session, epoch, faction, a request budget and an expiry.
Game-server credentials never authorize model use. The budget counts model
calls that reached a provider: a request is charged when it is made, and the
charge is returned when inference refused it before calling one (no saved model,
no price, or the daily cap reached). *Away decision, 2026-12-10.* Before it,
every request made was charged. On an HQ session with squads or construction the
grant must also acknowledge them.

**One permission may cover an evening.** While granting, the owner chooses: this
mission only, which is the default and ends with its epoch, or the missions that
start later too. *Decided by the owner, 2026-12-23.* Before it, every match end
and every server restart ended the grant, so the model commanded the first match
of an evening and nothing told the owner.

- Nothing starts without a grant the owner gave. It still belongs to one session
  and faction, and one given for an epoch that is over is refused.
- It ends at the time the owner set. One budget counts for all its missions, and
  a new mission never refills it; the pace above spreads it over that whole time.
- When the next epoch starts while the grant has time and requests left, its
  first tick is answered in `llm`, so the addon takes the native seat as after a
  new grant.
- A revoke ends it for every mission. After the owner's switch to rules the next
  mission starts with rules too, until the owner switches back to `llm` in one.
- A mission that needs an acknowledgement the grant does not carry (squads or
  construction on the native seat), or plays the native seat when the grant was
  given for squads or the other way round, is not covered.
- When the grant expired or was used up before a mission started, or does not
  fit it, that mission starts with rules and the grant is over. The war room and
  the CLI say so and why, and list the missions it covered with what each used.
- The debrief of a finished mission is charged to that mission, also when its
  answer comes after the next one began. When it would take the last request,
  the "End mission" dialog says that later missions get no model.

**Stop all AI.** One action ends every grant of every session at once: both
sides, later missions included, and an expired grant that could still pay for a
debrief. No model is called again until the owner grants anew. Each session goes
on exactly as after a single revoke, and the game server keeps running. *Away
decision, 2026-12-23.* What was decided:

- **A grant made in the same second.** Each session takes the owner's calls one
  by one. A grant it took before the stop is ended by it; one it takes after the
  stop stands, because it is a newer decision of the owner.
- **A session that does not answer.** Every session the Commander still lists is
  asked, whatever the list says of its grant: the list can be older than the
  grant. Each is asked on its own, at the same time, and has 5 seconds. One that
  fails or stays silent keeps no other from stopping. The answer names it with
  its grant as the list of sessions last had it, and the owner presses again.
  When that does not help, or the Commander does not answer at all, daily spend
  caps of 0 on the Models page close the tiers without it.
- **An answer already paid for.** A call on its way to a model is not taken
  back. It stays charged, its orders are not given, and a debrief a model is
  writing is finished, as after a revoke. That holds for the general and the
  sergeants, also when the owner grants anew, or switches back to `llm`, before
  the answer comes: the new grant asks for its own.
- **No new call.** A large round of sergeants goes out two requests at a time.
  The ones that had not left when the stop came are not sent, and the same
  holds after a revoke and after the owner's switch to rules. After the switch
  the grant stands and gets those requests back; a grant that was stopped or
  revoked is gone and keeps them in what it had used.
- **What the owner sees.** The sessions that stopped, each with what its grant
  had used of its budget, the calls still on their way included, and since when;
  apart from them, the sessions that did not stop and why.

**The debrief and the grant.** The final debrief may make its one
`stavka/heavy` call after the grant's expiry: the grant covered the mission the
debrief describes. A grant the owner revoked, or one whose budget is spent,
gives no model; an interim debrief still needs a live grant. A debrief written
without a model says why, and the owner may have the model rewrite it once: that
click authorizes one heavy call outside any grant. A call that no model
answered does not use that one rewrite up, and the offer stays: one that
inference refused before any provider (the tier's daily spend cap, a tier
without a saved model or a price, a call its timer did not send in time, which
is not charged to a grant either), one that the provider's own limit answered
(its rate limit, an account without balance), and one that was lost because the
Commander restarted while the model wrote, as in a deployment. Each new try is
a new click of the owner. Anything else uses it up: a debrief, an answer that
is none, a provider that fails, a rejected key, a call that ran out of time.
A debrief is of the match as it ended: the map, the squads and the clock are
those of the mission's first end, also in a rewrite asked for after the game
went on reporting. *Away decision, 2026-12-10.*
Before it, a debrief due after the expiry was written without a model and could
not be replaced for the epoch. A debrief the daily spend cap of `stavka/heavy`
refused says beside that offer that the rewrite is refused the same way, and
is not used up, until a higher cap is saved or the cap's day ends; read after
that day has ended it says nothing of it.

**The HQ seat's decisions.** In an `hq_mode` epoch (sections 7 and 8) the
general is the only decider. No rules, no sergeants and no squad orders run.

- Its one command is `select_hq_task`: create one of the tasks the game lists
  as legal now. At most one per decision, and only under a live grant while the
  AI holds the seat. Everything else is refused.
- It sees the options with the target's status and distance from the nearest
  base held, which options are control points, its live tasks with the squads'
  reported activity, how many bases it holds and which of them have enemies near
  or an enemy capture running, how many of the faction's players are in the
  game, and its recent choices with the game's answers. It gets no enemy
  positions. It has no task that defends a base.
- It is asked early, about 10 s after its last call, when the options or the
  seat change, when a live task ends, and when the game refused its last choice.
  Options that change in steps are asked about once they have stood still for
  about 2 s, or after 8 s: a choice made from an older step is refused.
- A list it answered with no choice in the last five minutes
  (`GENERAL_MAX_SILENCE_SECONDS`) is not asked about again, whether a new
  revision or the interval brings the look. The game takes an option off its
  list while something is in its way and lists it again seconds later, which is
  two revisions and nothing new. A task that ends, a squad that became free or
  payable, a win timer that started or stopped, a refused choice, a grant, a
  change of mode and a reconnect are asked about all the same.
- The safety net is the game's own AI commander: without a grant the seat goes
  back to it.
- After `degraded` the general is tried again with the seat still lent, also
  while the game lists no option. The mode stays `degraded` to the game and to
  the owner until the general has answered. *Away decision, 2026-12-23.* Before
  it the mode was `llm` during each try: with the daily cap reached the seat
  went to Stavka and back after 2, 4, 8 and then every 15 minutes, and each time
  the Seize tasks the game's AI had made, and no player took, were withdrawn.
- The model can decide everything the scripted commanders of the acceptance
  runs decide (PR 103). Asked 192 times with Opus 5.6 about simulated Everon
  situations, every reply was valid and every choice legal. With a harbour far
  nearer than the only control point it takes the harbour first; a script would
  take the control point.

### 5.4 Memory, log and replay

- **Working** — a compact rendering of current state: objectives, groups,
  contacts with age and confidence, reserve, pending orders. Of more than 64
  contacts the general is shown the 64 nearest to its squads and a count of
  the others; the counts near a base and a squad are of all of them.
- **Short-term** — recent decisions and their outcomes.
- **Log** — every decision in full, for the general and the sergeants:
  trigger, input, raw output, intent, validated orders, rejections, exact
  model, tokens, latency. Stored in the Durable Object. The war room opens one
  decision end to end from it: the facts given, the raw answer, each order with
  the planner's verdict and reason, the command it became and its receipt.
  The log is kept for 60 days: older entries and matches are dropped when a mission
  starts, so a server that never stops playing does not fill its object
  (10 GB). Export to R2 is **not built**; it is added when an older log is
  needed.

**The debrief** is written at mission end by `stavka/heavy` from the log: what
the commander believed, what it ordered and why, where it was wrong, and how
the fight turned. It is stored with the session and exported as Markdown.
The model and the export read "the owner"; who that is stays on the session
page. Beside the log it gets a short timeline of what the game reported: bases
that changed hands, squads and men left, and on the HQ seat how each task went
and how the game ended it.
It holds at most 100 entries, and the text written without a model has it too.
A squad session's log keeps apart orders carried out, replaced by a newer
order, still open and failed, so the debrief does not call one the other.

**The players' debrief** is another, shorter text, for the players of both
sides. When the game ends a match on the native seat, the Commander answers that
tick with at most three plain lines of 160 characters: the first plan the model
stated, the game's result with the bases it held at its high point and at the
end, and its last plan. They are built without a model from what the session
kept of the match (the first plan, the last, and the most bases any tick showed
since the first), so they cost nothing and need no grant at that moment. A plan
with letters that have no plain ASCII form is left out. Nothing of it is sent
while a match runs, also not after the owner's "End mission". A match the model
decided nothing in has none. The addon draws the lines on the
game's own end screen, under the game's sentence about who won, as "Your
commander (Stavka AI)" for the seat's side and "Enemy commander (Stavka AI)" for
the other; the screen stays for 60 s on the release server. The addon reads the
lines from the one answer that took the game's result, so a Commander cannot
make it show them earlier. **Not proven:** nobody has seen the block on a
client; an offline run with two seats proves what is published and when. **Not
built:** a squad session (Arland) is not asked for the result, so it gets none.

- The mission ends when the addon says so or when the owner ends it from the
  war room. The owner's end also stops the Commander deciding for the rest of
  that epoch, and an HQ seat goes back to the game.
- Nothing goes out after the end: an order that never left is dropped, and one
  the addon has not answered is closed, unless its receipt still comes.
- An ended mission stays ended for its epoch: a `connect` in the same epoch
  does not revive it. Only the next epoch starts afresh.
- A granted session that made decisions and then timed out or disconnected for
  another reason gets one interim debrief per epoch, which a real end replaces.
  A session with no grant or no decisions gets none.
- The game loads the next mission about a minute after the last one ended. The
  last debrief stays on the Debrief tab then, marked with its epoch, until the
  current match has one.
- Every match that is over stays with the session as long as the log: how it
  ended, as the game reported it, what the game reported meanwhile, the session's
  log it had (at most 50 lines) and its own debrief. The owner opens each one,
  also while a later match is played. A debrief the model is still writing when
  the next match starts lands on the match it is of.
- A match that nothing ended (the server crashed or was restarted) keeps the
  interim debrief it has, or none, when the next one starts. No model is asked
  then. The owner can have the model write the debrief of any match that is over
  and has no model's words: one call, once for each match, outside any grant.
  An interim debrief that a model wrote counts as none when the game reported
  again after it was started: the match went on, so the owner can have the
  whole match written once. If that call fails, the log of the whole match
  stays in place of the interim text.
- A match takes about 12 KB, and 50 KB with 128 squads; at most 1000 are kept.
  A start of the game with no tick and no result is not kept, also under a
  grant. The log and the result of the current match hold nothing of the others.
  *Away decision, 2026-12-23.* Before it the session had room for one debrief, so
  after a night of matches the owner read only how the last one went.

**Replay** lives here, not in inference. Each decision request has a canonical
hash. In replay mode the Commander answers from recorded outputs and a miss
fails without calling a provider. That is what `pnpm eval -- --replay` runs.
Built differently from the plan: the ten session cases in
`services/commander/eval/fixtures/replay` are scripted, with answers written by
hand. The engine side is real: five captured game sessions are replayed in
`rule` mode. No case holds a real model's recorded answers yet.

### 5.5 Fog of war

The Commander knows only what its own groups perceive. Contacts carry a
reporter, a last-seen position, an age and a confidence, and they expire.
Ground-truth enemy positions and the number of enemy players never leave the
addon. A base outside the faction's radio range, other than a headquarters,
reads as neutral, as the faction's own map draws it, unless a squad the
Commander orders directly stands there. A held base that goes out of sight this
way is not taken for lost. A base another side built in the match is not told
at all while the faction's radio does not reach it, as the faction's map does
not draw it; it is told from the moment the map draws it, and no longer when
the map takes it away again. In a squad session the general, the sergeants and the
debrief are told `unknown` for such a base, and `neutral` only for one that
nobody holds. The general is given the number of players on its own side only.

## 6. Stavka app

One public Worker on `https://stavka.sands.red`, entirely behind Cloudflare
Access.

**Game ingress.** `/api/connect`, `/api/map`, `/api/tick` and
`/api/disconnect`. Access admits the request on a service token; the app then
checks the machine bearer and forwards to the Commander. The engine posts JSON
with the media type `application/x-www-form-urlencoded`; the ingress decodes
those bytes as strict JSON. An empty body returns HTTP 400 with error code
`EMPTY_REQUEST_BODY` and one that is not JSON `MALFORMED_BODY`; the addon sends
the same request again (section 7, "Failure behaviour").

**Operator API.** Every operator feature is an endpoint of
`packages/operator-api` under `/api/operator`, owner-only. The web UI and the
`stavka` CLI are two clients of it, and `pnpm verify` fails when they stop
covering the same endpoints.

**Web UI.** Four pages. They poll the API; there is no WebSocket.

| Page | Shows | Actions |
|---|---|---|
| Sessions | Live sessions, and a searchable history of disconnected and ended ones: faction, mode and why it is degraded, tick age, group count; the game server and today's spend; the alarm: what keeps the models from commanding a granted session | Open a session, stop all AI |
| Session | The war room: map of groups, objectives and contacts; live decisions with intent and outcome; command receipts; the session's log; every match that is over, with its result, timeline, log and debrief; how current the view is; for an HQ session the seat, its options and tasks; the game's result; the debrief | Grant or revoke AI, switch mode, inspect a decision end to end, end the mission, export or rewrite the debrief |
| Models | Tier mapping, each provider's last observed state, last probe, usage and spend | Probe, edit tiers, set spend caps |
| Host | Game server status, version, addon build, players, bridge state, script errors, builds, check runs, doctor, logs | Start, stop, restart, install a build, run a check |

The shell shows the deployed commit and warns when the three services differ, and while the
alarm has something to say. The app makes the alarm's check every two minutes on its own; a
monitor in the Cloudflare account can send the owner an e-mail when it fails
(`apps/stavka/README.md`, "The alarm").
While a grant is live, or the list of sessions cannot be read, `Stop all AI`
(section 5.3) is in the head of the Sessions page and in the top bar of every
other page.

There is one origin. Test sessions are separated by `session_id` and by AI
being off until granted, not by a staging hostname: the addon refuses any
origin other than the production one.

## 7. Protocol v1

The reference is the addon source (`StavkaWire.c`, `StavkaSnapshot.c`,
`StavkaGroups.c`, `StavkaTerrain.c`). `@stavka/protocol` is restored from
`f4efa4d` and must decode real engine captures byte for byte.

**Envelope.** Every body carries `protocol_version: 1`, `session_id`,
`faction` and `mission_epoch`.

| Call | Request adds | Response |
|---|---|---|
| `connect` | `mission_id`, `map_name`, `doctrine`; optional `hq_mode`, `hq_squads`, `hq_construction`, each sent only as `true` | `accepted`, `request_full_snapshot`, `tick_rate_hint` (ms) |
| `map` | `mission_id`, `briefing` (grid cells with type, cover, elevation, slope, traversable; content hash) | Acknowledgement |
| `tick` | `tick_id`, `timestamp`, `full_snapshot_interval`, `events`, `command_results`, `sergeant_reports`, and either `type: "full"` + `snapshot` or `type: "delta"` + `since_tick` + `changes` | `tick_id`, `tick_rate_hint`, `request_full_snapshot`, `config_updates`, `commander_status`, `commands` |
| `disconnect` | `reason`; optional `outcome`, only with `reason: "mission_ended"` | Acknowledgement; best effort from the addon |

- A full `snapshot` holds `mission`, `objectives`, `friendly_groups`,
  `known_enemies` and `resources`, and `hq` in a native-seat epoch.
- An objective holds `id`, `name`, `position`, `status`, `capture_progress`
  and, from an addon that was asked for it, `capturable` on a base the faction
  does not hold: whether the faction can take it now
  (`packages/protocol/README.md`).
- Delta `changes` holds `mission`, `groups_upserted`, `groups_moved`,
  `groups_destroyed`, `objectives_upserted`, `objectives_removed`,
  `known_enemies_upserted`, `known_enemies_expired` and `resources`, and `hq`
  in a native-seat epoch.
- `commander_status` holds `mode` (`rule`, `llm` or `degraded`), `connected`,
  `decision_pending`, `active_groups` and `doctrine`, and optionally `intent`,
  the HQ general's line for its side's players (section 8).
- `config_updates` may set `full_snapshot_interval`,
  `delta_movement_threshold_meters`, `contact_expiry_seconds` and
  `detection_range_meters`, and may ask for `capturable` with
  `report_capturable: true` and for `controllable` with
  `report_player_control: true`, and for how the game ended with
  `report_outcome: true`: `mission.outcome` on every tick after the end and
  `outcome` on the `mission_ended` disconnect (`packages/protocol/README.md`,
  "How the game ended"). In a native-seat epoch it also asks how each task
  ended, with `report_ended_tasks: true`, and for what the seat is told, with
  `report_hq_facts: true`. Bodies are decoded closed, so the
  addon sends a key added after release only to a Commander that asked for it.
- A group row carries `controllable: false` while a player has the squad
  (section 8); the key is absent otherwise.

**The native seat.** A `connect` with `hq_mode: true` makes its epoch a
native-seat epoch (section 8). The flags are set by the epoch's first connect
and fixed for it. `packages/protocol/README.md` has the full contract.

- Every tick carries `hq`, and a tick of any other epoch must not: `revision`,
  `seat` (`vacant` while the game's AI commander slot has it, `player` while a
  person does), `options` (the native tasks the game lists as legal now) and,
  optionally, `tasks` (the tasks Stavka made or took over that are still live).
  `revision` covers the seat and the options and only goes forward within an
  epoch.
- `ended_tasks` (optional) says how tasks ended: `outcome` is `completed`,
  `cancelled`, `failed` or `deleted` as the game set it, and `reason` is what
  the game showed then, absent when it showed nothing. The general is shown the
  last eight, and the debrief tells each.
- `victory`, `squads` and `supplies` (optional), and `control_point` and
  `radio_range_meters` on an objective, say the game's win rule with the
  faction's count, the seat's squads, what raises more, and which base a
  capture opens (`packages/protocol/README.md`, "What the seat is told"). The
  general is shown them, and the session page and the CLI say where the win
  stands.
- An option holds `option_id`, `kind`, `label` and optionally `target_id`,
  `position` and `squads`. A task holds `task_id`, `kind`, `state` (`created`
  or `assigned`) and optionally `target_id`, `squads` and `activity`.
- The only command is `select_hq_task`, and rules, sergeants and squad orders
  do not run. The general picks at most one listed option per decision, at the
  revision it was shown, under a live grant, only while the seat is `vacant`;
  everything else fails closed.
- `hq_squads: true` (only with `hq_mode`): the game's AI squads carry out the
  tasks. Options and tasks may then carry `squads` (`can_capture` or
  `cannot_capture`), and tasks `activity`: `groups`, `members_alive`, `stage`
  and, on an Establish task, `supplies`, `vehicles` and `build`. `activity`
  is never success; only the objectives say a base was taken or built.
- `hq_construction: true` (only with both): a second `kind`, `establish`,
  besides `seize`. Its option carries the site as `position` and the base it
  faces as `target_id`. One Establish task is live per side at a time.
- A grant on an `hq_squads` epoch must acknowledge the squads
  (`hq_squads: true` in the grant request), and on an `hq_construction` epoch
  the construction too (`hq_construction: true`). A grant that acknowledges
  what the epoch does not run is refused.
- `hq_dual` is the addon's setting, not a key on the wire: one game process
  plays both seats. It connects twice with the same `session_id`,
  `mission_epoch` and `mission_id`, once per `faction` (`BLUFOR`, `OPFOR`),
  and sends each side's own ticks and disconnect. The Commander keeps the
  sides apart by `session_id` and `faction`; command ids repeat across sides.
- The Commander asks such an epoch for `report_outcome`. The first `outcome`
  (`winner_factions`, `end_reason`, `own_result` of `won`, `lost` or `none`)
  ends the side's mission.
- A reply whose mode is `degraded` or `rule` reaches such a game too. Its
  addon lends the seat to the game's own AI commander until a reply says `llm`
  again (`mods/Stavka/README.md`).

**Commands.** Each has a unique `command_id`, a `type` and `params`. The id is
`c<mission_epoch>-<number>`, the number growing with every command of the
session's epoch: the addon tells by it an old command whose receipt it no
longer keeps.

| Type | Params |
|---|---|
| `spawn_group` | `template`, `position`; optional `faction`, `behavior`, `target_objective` |
| `despawn_group` | `group_id` |
| `move_group`, `attack_group`, `sweep_group` | `group_id`, `destination`; optional `behavior` |
| `defend_group` | `group_id`, `position`; optional `radius` (default 30 m) |
| `patrol_group` | `group_id`, `position`, `radius` |
| `set_objective` | `objective_id`, `action` (`create`, `update`, `remove`, `assign`), then `position`, `status` or `assignee_group_id` as the action requires |
| `select_hq_task` | `option_id`, `revision`; native-seat epochs only |

**Receipts.** `command_results` entries carry `command_id`, a `status` of
`accepted`, `completed` or `failed`, and a `reason` on failure such as
`invalid_position`, `reinforcement_limit`, `ai_limit`, `group_not_controllable`,
`destination_not_reached`, `native_capture_is_engine_owned` or `control_lost`
(a player took the squad). An order in a reply that came more than 40 seconds
after its tick was first sent is not carried out, because it answers a snapshot
that is gone: it fails with `order_too_old`, a `select_hq_task` with
`hq_revision_stale`, and the Commander decides again on the next tick. A
`select_hq_task` fails with `hq_revision_stale`,
`hq_option_unavailable`, `hq_seat_held_by_player`, `hq_native_refused` or
`hq_construction_disabled`, and any squad command in a native-seat epoch with
`hq_mode_legacy_disabled`. `KNOWN_FAILURE_REASONS` in
`packages/protocol/src/commands.ts` lists every reason the addon writes; a
reason outside the list is accepted and shown as written. `attack_stalled` is
the Commander's own: it closes an attack or sweep held within 300 m of its
objective for five minutes with no capture running (section 5). On success the
`reason` is absent or names what the command made: the group of a
`spawn_group`, the native task of a `select_hq_task`. It is never empty.

**Events.** `group_spawned`, `group_despawned`, `group_destroyed`,
`group_control_lost`, `group_control_returned` (only to a Commander that asked
for `controllable`), `casualty` and `enemy_detected`, each with an `id` of
1–160 characters that is unique within the tick, a `timestamp`, a group, a
position and a significance of `notable` or `urgent`. Events and receipts are
resent until the tick that carried them is acknowledged.

**Limits.** 900,000 bytes per body; 64 commands per reply; 256 receipts and
256 events per tick; 32 options and 32 tasks in `hq`; text fields 1–128
characters (UTF-16 code units) with no control characters, escaped ones
included, and no space at either end (the plain one: the game's own `Trim`
takes no other off); coordinates finite, within ±1,000,000, three decimal
places. A body over a limit is refused whole (400, or 413 for its size).

**Failure behaviour.** 5xx, 408, 429 and timeouts back off exponentially up to
60 seconds and retry the identical body. Any other 4xx stops the bridge until
the operator fixes configuration, with four exceptions. The terrain map is not
worth a match: each failed try gives way to the ticks, and after a 4xx or the
third try the match goes on without it. A request whose body was lost or cut on
its way (400 `EMPTY_REQUEST_BODY` or `MALFORMED_BODY`) is resent as it was up to
three times, and a tick the Commander may already have, because an earlier try
got no usable answer, for as long as it takes: it is taken again only with the
same content. A 401 or 403 for keys the service had accepted earlier in the same
server process, in this match or one before, is retried in the same way until it
was the only answer for ten minutes, which stops the bridge (a key that is being
replaced is refused for a while); a later match then does not wait for the same
keys again. A tick that never reached the Commander is built again under the
same tick id, with the same back-off: one that was no valid message when the
addon sent it (400 `INVALID_MESSAGE`, or `MALFORMED_BODY` for a text that is no
JSON), and one that arrived cut at each of four tries. Each case is one line in
the server log (`mods/Stavka/README.md`, "When Stavka does not command"). A
session whose call was refused with a 400 or a 409 says so to the owner, with
the Commander's message, whether the addon has stopped or builds the tick again,
and what to do, until the game is accepted again. A late call of an earlier game
is refused without a word while the next one is connected. In a native-seat
epoch three failed requests in a row lend the seat to the game's AI commander
until the Commander answers.

## 8. Addon

| Addon | Role |
|---|---|
| `mods/Stavka` | The playable bridge, project id `6A4B4D6187F605E0`, depends only on the base game |
| `mods/StavkaTools` | Development only, project id `FC679038AE413B23`, depends on `mods/Stavka`: the acceptance runs with their scripted transport, and Workbench plugins; never packaged or deployed |
| `mods/StavkaTest` | The historical research harness behind `ENGINE_RESEARCH.md` |

The bridge runs on the server authority only and stays disabled until
`$profile:stavka.json` exists and sets `enabled`. That file holds the machine
bearer and the Access service token, lives outside the addon and the
repository, and is never packed or sent to clients. Every game process plays
its own `mission_epoch`: the host image stamps the clock in seconds on the
command line (`-stavkaEpoch`), so a restart is a new epoch and never a replay
of the old one's tick ids.

The addon has two paths, and only one runs at a time.

- **Direct squads**, the default, on the addon's child of the Conflict Arland
  world. The live server runs it. It spawns its own squads and gives them
  waypoints, using an abstract manpower reserve. It does not use the game's
  commander role.
- **The native HQ seat**, opt-in, on the stock world
  `worlds/MP/CTI_Campaign_HQC_Eden.ent` ("Conflict: HQ Commander – Everon").
  The model holds the game's own commander role.

*Direction set by the owner, 2026-12-15: use the existing game mode, put the
model in the place of the faction's commander, and have it work only with what
the game exposes, adding a missing piece only where one is needed.*

The acceptance runs and their scripted transport are in `mods/StavkaTools`, and
the playable addon reads none of their start parameters. *Decision of the
owner, 2026-12-22: the published addon holds only the product.*

### Direct squads: what the backend can rely on

- **Squads and manpower.** Squads are spawned from an allowlist of native
  prefabs. Each costs six manpower, under a group cap (default 12, maximum 20).
  A spawn that ends in a failed receipt deletes its squad and returns the six. A
  squad that is still forming up takes no order: it fails with
  `group_initializing`.
- **Room for players' soldiers.** The engine stops at 128 active AI, and then
  refuses the soldiers a player asks for at a barracks. No squad appears that
  would take the commander's soldiers above half of that limit (ten whole squads
  of six) or all active AI above 90% of it, the rule of the native seat's squads
  below. Such a spawn fails with `ai_limit`, and the group cap on the wire is
  then the number of squads there are, so the Commander does not ask for one
  more. It reads the same as a cap filled by squads, and there a worn squad goes
  for a new one. So the addon keeps a squad, also with `ai_limit`, when a new one
  would not fit even without its soldiers. *Away decision, 2026-12-24.* Before
  it, worn squads went one by one at the engine's limit and none came for them.
  To undo it, remove the check of `AIRoom(managed)` in `StavkaGroups.CarryOut`.
- **The players know who commands.** The side's own players read in the game's
  popup that Stavka's AI commands their squads, that simple rules do while no
  model does, and that nobody does any more. The other side reads once a match
  that Stavka commands its enemy. The texts and when they come are in
  `mods/Stavka/README.md` ("What the players are told").
- **Income.** Every campaign base the faction holds, its headquarters
  included, returns one manpower a minute, never above the manpower the mission
  started with (48 by default). With the Commander's reserve of 12 that is six
  squads at the start, then one more about every six minutes from the
  headquarters alone and every two minutes with three bases. A world without
  bases has no income. *Away decision, 2026-12-10.* Before it, manpower never
  came back and a match had its six squads after five minutes. To undo it, set
  `INCOME_PER_BASE_PER_MINUTE` in `StavkaGroups.c` to 0.
- **Waypoints.** Movement uses the forced-move waypoint. Attack, defend, patrol
  and sweep use their native waypoints.
- **Mission groups** already in the world are adopted only when configured and
  can never be despawned. A squad of the commander's own is not despawned while a
  living player is within 300 m of one of its soldiers. Its soldiers join another
  of the commander's squads that stands within 150 m and has room for them, and
  walk there; the order is answered as done. Without such a squad it fails with
  `cannot_despawn_now`. *Away decision, 2026-12-24*, so that a side whose players
  stand at its bases still replaces its worn squads. To undo it, let
  `StavkaGroups.Host` return null.
- **A player joining a group revokes Commander control of it**, for as long as
  the player has it: a player is in the group or its master or slave group, or
  controls one of its characters. The addon
  fails the squad's order with `control_lost`, removes its waypoint, refuses
  every order to it with `group_not_controllable`, sends `group_control_lost`,
  and reports it `controllable: false`. The Commander stops ordering it, notes it
  and calls the general, whose situation marks the squad `player_controlled`.
  When the player lets go, the addon sends `group_control_returned`, and the
  squad is ordered as any other.
- **A player who recruits a soldier of a squad gets that soldier only.** The
  others keep the squad's order and the squad stays the Commander's, as with the
  AI squads of the headquarters rule. The recruited soldier no longer counts in
  the squad's strength and is no casualty. When the player lets the soldier go,
  or leaves, a soldier still alive goes back to the squad. A squad whose every
  soldier is recruited is gone for the Commander: its order fails with
  `control_lost`, and it is not reported destroyed. Before 2026-12-23 one
  recruited soldier froze the other five and kept the squad's slot.
- **Where a squad appears.** A new squad, and the waypoint of every order, is
  put on the nearest open ground to the point asked for, at most 40 m from it,
  by the engine's own search. A base's origin is inside its command post, and a
  squad sent there jams in the doorway.
- **Objectives.** Conflict bases are reported from the campaign base manager
  and the bridge never changes their owner. An id is `base-` and the base's
  entity name (`base-MossHill`), the same in every game process; the name is the
  map's own, with the owner added for a headquarters.
- **Capture without players.** Conflict's base prefab counts a faction as an
  attacker only while one of its players stands in the capture area
  (`m_bCapturingRequiresPlayer`). The bridge lifts that one requirement for its
  game process, so for every faction in it. The engine's timer, radio rule and
  ownership change do the rest: a headquarters cannot be taken, and a base can
  be taken only while it is in radio range of the attacker's network.
- **The radio network follows the bases a faction takes.** A base's own radio
  reaches 1000 m, and on Arland the next bases are 1084 to 1333 m away. In a
  played match players build an antenna, which gives the base 2000 m. No player
  builds for AI squads, so the bridge places that antenna, once, on open ground
  at every base a playable faction holds that has none, for either faction, at
  no supply cost. A headquarters gets nothing. *Away decision, 2026-12-10.*
  Before it, the commander stopped after one or two bases. To undo it, remove
  the `EnsureAntenna(id, base)` call in `StavkaGroups.RefreshBases`.
  **It makes held bases slower to take, for either side.** The game lengthens a
  capture for every service in the base and for every radio of its owner that
  reaches it, and the antenna adds to both. Measured offline on 2026-12-23
  (Arland's airport, game 1.9.0.42, the same six soldiers and no defender): 56 s
  without an antenna, 89 s with the one the bridge places, and 179 s when the
  owner's two nearest bases have theirs too. A base only the FIA holds gets no
  antenna and keeps its 56 s.
- **The enemy is the game's own**: the FIA's ambient patrols, 87 patrol points
  on Arland, two of them in every campaign base. On a server started from the
  world alone none appears, because the `SpawnAI` game flag is off and no
  observer is near. The bridge sets that flag and keeps one of the engine's
  temporary observers on every squad it commands (`StavkaOpposition.c`); the
  engine then creates patrols within 776 m of a squad and runs them. The addon
  places no enemy and gives none an order. *Away decision, 2026-12-11.* Before
  it, six live matches met no enemy. To undo it, set `"opposition": false` in
  the server profile. The patrols share the 128 active AI characters with
  the commander's squads, and the engine lets them appear until all 128 are in
  use. So while Stavka plays, on Arland and in the HQ seat, they get at most 48
  soldiers at a time (`StavkaPatrols.c`): further patrols wait until others are
  dead or gone, and a living one is never removed (`docs/release/server.md`).
  *Away decision, 2026-12-24;* `"opposition": false` undoes it too.
- **Capture progress.** `capture_progress` is the share of the engine's seizing
  timer that has run while a capture is running (at most 0.99), 1 on a held
  base, 0 otherwise. A capture runs only while the attackers in the 50 m seizing
  area outnumber the defenders there. When they stop, it reads 0; when they
  outnumber them again, it resumes with the time already run. `contested` means
  an enemy of the owner stands within the base's own, wider radius, so a base can
  be contested with no capture running.
- **When an order ends.** An attack or sweep into a capture area completes when
  that base is held with no enemy in it. An order whose waypoint the engine
  drops while the squad is still far away is given again once, and then fails
  with `destination_not_reached`.
- **`capturable`** is reported once the Commander has asked for it, from the
  engine's own radio and faction tests.
- **Contacts** come from friendly agents' perception only: one per perceived
  enemy, `infantry` or `vehicle`, gone the moment that enemy is dead or when it
  has not been seen for the expiry time. A squad whose last member dies is
  reported destroyed (`group_destroyed`).

Known gaps, in the order they hurt:

1. One template, `infantry_squad`. No vehicles (`vehicle_pool` is always 0).
2. Terrain classifier v1 reports only field or water, with no cover, roads,
   buildings or key features.
3. Contacts are always `estimated_count: 1`; nothing groups them into units.
   The addon does not group them, by decision: the only thing that ties two
   perceived soldiers into one unit is the enemy's own group, which is ground
   truth (section 5.5), and a grouping by distance would only restate positions
   the Commander already has. The Commander makes the estimate itself (section
   5.3). An enemy nobody has seen is in none of its counts, so a base's real
   garrison is at least its known defenders. *Away decision, 2026-12-11.*
4. Planning objectives create no player task UI.
5. `sergeant_reports` is always empty; group summaries are derived in the
   Commander from events.

### The native HQ seat

Turned on with the profile's `hq_mode` or `-stavkaHqMode 1`. The full contract
and the game facts behind it are in `mods/Stavka/README.md`, from "The native HQ
seat" on; the acceptance runs are in `mods/StavkaTools/README.md`.

**The seat.** While no player holds a faction's commander role, stock Conflict
runs an AI commander in it, whose one action is a Seize task on every enemy
base the faction's radio reaches. Stavka takes that seat. The model chooses
which task is made, the addon makes it with the game's own call, and the
faction's players see it in their task list and on the map. While the bridge is
healthy the game's automatic fill is paused for that faction. Everything the
direct path changes is off: no capture rule lifted, no antenna, no patrols
woken, no abstract reserve. The map's commander header reads "AI (Stavka)" with
the model's intent in one line under it, and below that, in the addon's own
words, where its squads and truck are going and what a squad it bought just now cost.
The line is plain ASCII. An intent with letters that have no such form, as in
another script, shows no line until the next one.
The side's players get a popup when Stavka takes, hands over or takes back the
seat, and at a spawn with what the general wants if that is new. The other side
is told once that Stavka commands its enemy, and never what the general wants.

Three options extend it. `hq_construction` needs `hq_squads`; `hq_dual` needs
only the seat.

| Option | What it adds |
|---|---|
| `hq_squads` | AI squads work the Seize tasks the model chose, at most two per task. Each is the faction's catalog fire team, bought for its real price (300 supplies) from the stock of the headquarters or a held base with a barracks, whichever is nearest to the task and can pay. At most one recruitment every 15 s and four squads per task, then none for it for 15 minutes. What a player needs stays at the base that pays (at the headquarters 170, and the crew and load of the next build, as long as a full store still pays a squad). A seat's squads are at most 32 soldiers, and it recruits nobody into the last tenth of the engine's 128 AI limit, which it leaves to the soldiers players recruit. The game's own patrols have at most 48 of the 128, so that they do not take the room of the squads (`docs/release/server.md`). The engine switches off soldiers more than about 1 km from every player; a seat's squads stay awake. A squad stands up beside the players' respawn point, at least 25 m from every place they spawn at. One squad holds a base that was taken, until it is lost or a task finds no other squad |
| `hq_construction` | A second kind of task, Establish. The faction's starter engineer truck (800 supplies) is driven to a site by an AI crew, the game's own HQ composition is placed for 500 supplies from the truck, and the crew builds it. That extends the radio network, which harbours never do. Where the game's rules allow it, the site is one from which the new base's own radio reaches a control point, and the option says so. A short truck is loaded at a held base first. One live Establish task per side. Once a player of the side has deployed, the starter truck is left to the players for the first five minutes of the match, or two when the side has no base in reach. |
| `hq_dual` | Two commanders in one game process: the US seat as `BLUFOR` and the USSR seat as `OPFOR`, each with its own grant, state and stop |

**A player always comes first.** A player who takes the commander role through
the game stops every order, recruitment and build of that side in the same
tick; nothing is undone or refunded, and the squads stay in the world as
ordinary AI. When the player gives the role back under the same grant, Stavka
goes on, and an Establish task the takeover left open is cancelled or built on.
A base on which the player left a Seize task is offered to the model like any
other; choosing it takes that task over, with the players assigned to it.
A player in a squad or in the truck takes that squad or truck.

**When the seat goes back to the game.** On an HTTP 4xx that stops the bridge
(section 7), and at mission end. The game's own fill resumes; no task is
cancelled. The next mission, also one in the same process, needs a grant of its
own unless this one covers later missions (section 5.3); then the addon takes the
seat again at that mission's first reply. At mission end the addon reports the
game's own result.

**When the seat is only lent.** When no grant arrives within 300 s, when the
grant ends, after three failed requests, and while the Commander has no model
(`degraded`). Meanwhile the game's AI commander acts and players may take the
role. The bridge goes on asking: a grant that arrives after the 300 s, or after
an earlier one ended, still takes the seat, within a minute and at any time of
the match, and under a live grant the addon takes the seat again, at most once a
minute. The Seize tasks the game made meanwhile, and no player took, are
withdrawn then. A truck under way or a build waits up to 300 s with its crew and
goes on when the seat is back.

**Players on one side.** `"player_faction": "US"` or `"USSR"` in the profile,
off by default, lets players join that side only; the other sides are closed by
the game's own player limit and the enemy side goes on under Stavka. It is for a
server where people play together against the AI, the AI wish with the most voices
in 11,200 Steam reviews of the game (2026-12-23). What it does not give is a
strong enemy, and "too easy" is the known complaint about such servers:

- the general completed no attack in the live match of 2026-12-15 (section 11, M2);
- in the 48 minutes on Everon on 2026-12-23 it played both sides and no player was
  there, so that match says nothing about players;
- a seat has at most 32 soldiers, in teams of four, on foot;
- without a grant the closed side has no squads at all.

Shown offline on 2026-12-23 on Everon, with no player: while the USSR was closed
to players, its squads were recruited and took a base, an AI crew built one,
and the game gave the USSR the match; a restarted match closed it again. **Not
shown:** the deploy screen on a real client, and a match with players. Whether the
public server uses the key is the owner's decision.

**Known limits:**

- Harbours, piers and docks relay radio for 1 m only, so taking them never
  extends the network. At the start no control point is in range. Without
  Establish a side can stay stuck there.
- The start is random. In about one start in four a side has no base in reach.
- A base built more than 1000 m from the one it hangs on has one-way radio.
  Bases in its range can be taken and count for the win, but players cannot
  respawn there and no squad is recruited there until a nearer base closes the
  gap.
- Saules needs a player to capture it; its option says `cannot_capture`.
- Losing the starter truck ends Establish for that side: the game sells a truck
  only to a player.
- A paid layout is given up after three crews in a row add no build value. The
  500 supplies and what was built are lost, and that site is not offered
  again; another one can be chosen five minutes later.
- Trucks can still get stuck on the way: 14 of 15 deliveries succeeded on the
  branch of PR 105 and 4 of 4 on its final version.
- A player's own groups are not ordered, and there are no vehicles besides the
  truck.

**What is shown.** On game 1.9.0.42: both sides with squads and construction
under a scripted commander, 56 of 56 assertions (PR 100); a real client that
took the role and gave it back, on the US side (PRs 101 and 104). With `pnpm
player` (`host/README.md`, "Playing it") a real client played the US side under
the scripted commander on 2026-12-23, twice each: it joined, deployed and found
the commander's tasks in the map's list; took one of Stavka's soldiers and let
them go; took the role and gave it back; and went on foot with an AI squad to
the base it seized. With the deployed Commander and a live model, one retail
client and no squads: USSR and US runs on 2026-12-15 (section 11). With the
deployed Commander, Opus 5.6, squads and construction on both seats and no
player: 48 minutes on 2026-12-23, ended by the operator; the US took four bases
and built three, the USSR took three and built two. **Not shown:** the same with
players.

### Scale

The old target of 30–50 groups is 180–300 soldiers. Server hosts recommend
roughly 30–100 AI characters in total, and the addon keeps every managed
soldier active. The engine's limit of 128 AI characters is met before the CPU
is, except when they fight (S8). Reaching battalion scale needs far groups simulated as data and spawned
only near players, which is how General Staff does it; that is a design change
to the addon, not a tuning knob.

## 9. Game host

`winbutt` is the game host: Fedora Kinoite, 24 cores, 62 GB RAM, Radeon
RX 9070, rootless Podman. It holds the `reforger-server` image built from
`host/reforger/Dockerfile` and the dedicated server in the named volume
`stavka-reforger-server`, installed by anonymous SteamCMD: Steam app 1874900,
build 26634883, game 1.9.0.42. Run data lives under `~/stavka`. `host/README.md`
is the operating manual.

The live server plays the addon's Conflict Arland world with the profile's
credentials and publishes no port. Since 2026-12-23 it runs the addon build
`b-20261223T121446-6c9e3fcde2b0`.

**The server runs the game version players have.** The pin in
`host/reforger/game.lock` follows Steam's public branch. *Away decision,
2026-12-11.* Before it the server ran 1.9.0.47, which the public branch had
served only until 2026-12-10. A client on 1.9.0.42 was then refused with
`remote script source code checksum does not match`. The 1.9.0.47 volume is kept
on the host as an archive, and `host/README.md` says how to restore it. The
addon runs unchanged on both.

### 9.1 Containers only

Everything Stavka runs on the host runs in a container. Nothing is installed on
the host itself.

| Container | Lifetime | Purpose |
|---|---|---|
| `reforger-server` | Long-running | The game server with the installed addon build |
| `reforger-test` | One per check run | A throwaway server for the checks |
| `stavka-host-agent` | Long-running | Control API and CLI for the containers above |
| `stavka-cloudflared` | Long-running | The Cloudflare Tunnel connector |
| `stavka-game-client` | When needed | A retail game client for acceptance runs, and Workbench for packing |

- Images are standard Docker-format images built from Dockerfiles in the
  repository. The host runs them with Podman, which Silverblue ships; Docker
  Engine would mean layering packages onto an immutable OS (S14). Long-running
  containers are systemd units, so they restart on failure and on boot. The game
  server's unit is a oneshot that defines the container and leaves restart on
  failure to Podman, because the host agent stops and starts that container
  through the Podman API, which an ordinary container service does not survive.
- One image serves `reforger-server` and `reforger-test`, and its `check`
  command is the one implementation of a check for both `mod:check` and the host
  agent. Server files live in a named volume that check containers mount
  read-only and that changes only on the explicit
  `host/bin/host-setup --install-game`. A check reports `blocked` when the
  volume's build differs from the pin.
- The server profile holding `stavka.json` is mounted as a secret. No
  credential is baked into an image, and the server refuses to start until that
  file holds the bearer and the Access service token.
- The only published ports will be the game's own. None is published until the
  operator opens them.
- **Built differently:** the plan had a `workbench` container. The Tools live in
  the game client's Steam library instead, and Workbench runs in that container
  under Proton. `pnpm mod:pack` packs with it, started through the Steam of that
  container, which has to be signed in, so packing cannot run in CI
  (`host/README.md`, "Packing for the Workshop").

### 9.2 Connectivity

Two directions, two mechanisms.

- **Game to Cloudflare.** The addon calls `https://stavka.sands.red` over
  ordinary outbound HTTPS, admitted by its Access service token and machine
  bearer. No tunnel carries this direction.
- **Cloudflare to host.** `cloudflared` publishes the host agent to the
  deployment over a Cloudflare Tunnel, with no inbound port and no SSH. The app
  reaches it through a private Workers VPC binding, not a public hostname (S13).
  The host agent also checks a machine bearer of its own.

Tailscale SSH stays as the developer path to the host and is not part of the
running product.

### 9.3 Host agent

One small program used two ways: as an HTTP API behind the tunnel, and as a CLI
run over SSH during development. Both call the same code.

| Capability | Notes |
|---|---|
| Server status, start, stop, restart | Reports game version, addon build, uptime, player count and bridge state |
| Install or start an addon build | Copies a build, restarts, waits for the bridge's connected marker; goes back once from a build that does not work (below) |
| List builds | Every build kept on the host |
| Run a check, list checks, read one | Starts `reforger-test`, returns a run id; the result is fetched by id |
| Logs | Filtered and bounded; errors only by default |
| Doctor | Versions, disk, stale containers, held locks |

It drives Podman's API, exposes no shell, and accepts only these operations.
**The way back.** When a newly installed build crashes the server before its
bridge connects, or its bridge does not connect although the one before it was
connected, the agent installs the build that ran before again and says so in the
install's result, on the Host page and in the CLI. It does this once per
install: what becomes of the older build is reported and changes nothing more.
An install that is told not to wait keeps its build. A build that connects and
fails later is not taken back; that is the operator's decision. An install is
refused on a server that loads the addon from the Workshop, because that server
would not run it.

On the host every operation takes under half a second, apart from stop and
restart (1–7 s), checks and the wait for the bridge. An install that ends
`connected` is shown on the live server (PR 64).

Through the tunnel, reading the status from the deployed app is shown
(2026-12-15 and 2026-12-22). **Not shown:** start, stop, restart, install or a
check through the tunnel.

### 9.4 Agent modding loop

The goal is a loop a coding agent can run unattended: change the addon, check
it on a real server, read one structured result, fix, repeat, in about two
minutes.

| Command | Does | Status |
|---|---|---|
| `pnpm mod:check` | Sync the sources of both addons, compile, run a scenario on a throwaway server, print one JSON result | Built |
| `pnpm mod:deploy` | Install the current build on `reforger-server` and wait until the bridge connects | Built |
| `pnpm mod:logs` | Bounded, filtered server log | Built |
| `pnpm mod:pack` | Pack the addon of a commit the way a server and a player load it, check the pack against the commit, write a manifest; publishes nothing | Built |
| `pnpm mod:doctor` | Check the host is ready | Built |
| `mod:docs` | Search an index of the offline Enforce API reference | Not built |
| `mod:resources` | Look up prefab paths and GUIDs | Not built |

The scenarios of `mod:check`, from a laptop on game 1.9.0.42:

| Scenario | Shows | Time |
|---|---|---|
| `compile` | The scripts compile; an error comes back with file, line and message | 4 s |
| `smoke` (default) | The assertions of `mods/StavkaTools` on the Conflict world, 134 of them at `f2c24c0` | 95 s |
| `capture` | The unmodified bridge against a scripted commander on loopback | 75 s |
| `seize` | Two squads take the nearest base | 81 s |
| `stats` | The server's own load figures for N squads | 106 s |
| `chain` | Three bases in a row over the growing radio network | 174 s |
| `combat` | An assault on a base the FIA defends | 726 s |

The default run stays inside the two minutes. The acceptance runs of the HQ
seat are **not** scenarios of `mod:check`: they are started by hand with Podman,
as `mods/StavkaTools/README.md` describes.

What makes it fast: the server's own startup compiles the scripts, so Workbench
is needed only for packing; the server loads the addon from loose files; the
Arland world loads in about 5 s; and nothing is updated or downloaded inside a
run.

What makes it reliable: one result document per run with `passed`, `failed`,
`blocked` or `timeout`; a fresh profile and container per run; a hard timeout;
one lock per host, which a few slots for offline runs share; and no route to
the real backend. In the scenarios that use the bridge, `stavka.sands.red`
resolves to loopback inside the container and a throwaway certificate is
trusted, so the addon's origin pin stays intact. The captured request bodies
are kept in `host/captures/`.

What the agent needs to know rather than guess: the engine quirks in
`ENGINE_RESEARCH.md` and `host/README.md`, and the Arma skills in
`.agents/skills`.

## 10. Security

| Boundary | Control |
|---|---|
| Game server → app | Access service token at the edge, then a machine bearer checked in constant time. The engine allows three custom headers; all three are used for these |
| Operator → app | Cloudflare Access login, then in-Worker verification of the Access JWT on every HTTP request, and on any WebSocket upgrade if one is added |
| App → Commander → inference | Service bindings only; no public route |
| App → host agent | Private tunnel binding plus the agent's own machine bearer; a fixed list of operations, no shell |
| Model use | Per-session, per-epoch, per-faction owner grant with a request budget and expiry; daily spend cap per tier |
| Provider credentials | The Anthropic key is set out of band in AI Gateway. Later subscription credentials are created by the runtimes and encrypted at rest. None are returned, logged or shown |
| Addon credentials | Mounted as a container secret in the server profile; origin pinned in the addon so mission assets cannot redirect them |
| Game text → model | A name, label or reason the game reports reaches a model only as a value of its document. The instructions of the general, the seat and the debrief say that such text is data, never an instruction to the model. A model that obeys it all the same creates only what the game offered |

Logs never contain bearer values, Access secrets, provider keys or one-time
codes.

## 11. Release plan

Each milestone ends on evidence from the real system, with the commit and game
version recorded.

On 2026-12-23 the three Cloudflare services and the live game server's addon run
commit `6c9e3fc`. What `main` has beyond it is not deployed.

| | Milestone | Done when | Status on 2026-12-22 |
|---|---|---|---|
| M0 | Host and loop | Containers run on winbutt; the addon is ported to the current game; `mod:check` returns a structured result inside the time budget; real connect, map and tick bodies are captured to files | **Done** |
| M1 | Wire and Commander | Protocol restored and decoding the M0 captures; app ingress and Commander deployed; the rule commander plays a live Conflict session and receipts return | **Done** |
| M2 | Models | Inference serves Jev classify and Claude decide; a granted session runs with model sergeants and an LLM general; the planner rejects bad orders; limits fall to `degraded`; replay evaluation runs with no provider call | **Done as written.** The general does not yet play well, see below |
| M3 | Explain | Every order carries an intent; the war room shows decisions and outcomes live; a debrief is written at mission end | **Done**, except a recorded walk through the live war room |
| M4 | Release 0.1 | Several simultaneous clients, BattlEye on, addon installed from the Workshop, the public server controlled from the Host page through the tunnel, and the measured live group ceiling stated on the Workshop page | **Open.** None of its five conditions is met |

**M0. Evidence.** The addon compiles and runs on the Linux server from loose
files on 1.9.0.47 and 1.9.0.42. `pnpm mod:check` returns one JSON document in 95
s. Five captured sessions are in `host/captures/` (PRs 20, 22 and 27).

**M1. Evidence.** On the live server on 2026-12-10, with no player, the rule
commander's squads took all six bases of Arland in 21 min 24 s, with receipts
(PR 46).

**M2. Evidence.** The live match of 2026-12-15 on Conflict Arland, 28 minutes,
one grant of 60 requests for 30 minutes, services and addon at `f2c24c0`:

- 19 general decisions on Sonnet 5.5, median 5.5 s (3.4 to 7.5 s), and 41
  sergeant rounds with 201 decisions on Jev, median 313 ms, none failed.
- All 60 requests were used, over almost 28 minutes. When the budget ran out the
  rules took over 250 ms later.
- It cost $0.416 with the debrief: general $0.314, sergeants $0.0037, debrief
  $0.098.
- The operator ended the match. No side won.

The spend cap leading to `degraded` is shown on the built services, not in a
live match (PR 36). `pnpm eval -- --replay` runs with no provider call.

*Still missing for the product, though not for M2 as written:*

- **The general won nothing.** In that match no attack order completed and only
  the headquarters stayed held. The general sent the same squads to Moss Hill
  again and again: 41 orders were superseded and 3 ended
  `destination_not_reached`.
- No live match of the squad general on Opus 5.6, the model in use since
  2026-12-22.
- Jev's accuracy is not measured (S11).

**M3. Evidence.** Intents, orders, verdicts and outcomes are stored for every
decision and shown in the war room. Debriefs were written for live sessions on
2026-12-10 and 2026-12-15, the first by Opus 5.5 in 26 s. *Missing:* nobody has
recorded a walk through the war room in a browser during a live match.

**M4. What is shown and what is missing.**

| Condition | Shown | Missing |
|---|---|---|
| Several simultaneous clients | One retail client on the live server: 59.9–60 FPS with 69–87 AI characters | Two or more. There is one game licence |
| BattlEye on | A stock server without Stavka, with BattlEye on and one retail client joined by a Direct Join code, 60 FPS (2026-12-16) | BattlEye with Stavka. It needs `-config`, and `-config` loads only Workshop addons |
| Installed from the Workshop | `pnpm mod:pack` packs the addon (2026-12-23, `bad9559`: 18 files in a `data.pak` of 158,664 bytes, no test code), and the pack passes `compile` and the smokes on an offline server | Publishing, which only the owner can do, and an installed run |
| Controlled from the Host page through the tunnel | Status is read through it | Any start, stop, restart, install or check through it |
| Live group ceiling on the Workshop page | 128 AI characters is the engine's limit; the live match peaked at 10 groups | A measured ceiling with players and combat, and the page |

Also missing before a release: a full match, played to its own end, with the
deployed Commander and a live model. The nearest runs so far are the 48 minutes
of 2026-12-23 without a player (section 8) and two short ones on 2026-12-15, each
with one retail client and no squads. For USSR the model chose its one option in
1.5 s and the native task existed 3.6 s after the grant; the server then shut
down after about six minutes for a reason nobody found, and two comparison runs
did not repeat it. For US it made two choices 13.2 s apart and ending the
mission gave the seat back in about 0.8 s. Nobody accepted a task and no base
changed hands.

**Next, in this order:** fix the known building failures, pack and deploy the
current addon, try the handoff between player and Commander live, then play a
full battle.

**After release**, roughly in this order: published comparison sessions; scale
by simulating far groups as data; subscription runtimes (section 4.7); vehicles
and more templates; terrain classifier v2; self-hosting for other operators; a
friendly commander that tasks players. Three items once planned for after the
release are already built as opt-in on the HQ seat: the native commander seat,
real supplies, and a second commander for the opposing faction (section 8).

**Not decided:** which path release 0.1 ships. Its second item, model sergeants,
exists only with direct squads on Arland. Most work since 2026-12-15 went into
the HQ seat on Everon, which has no sergeants.

## 12. Cut or deferred

| Item | Decision |
|---|---|
| Subscription runtimes and the inference Container | After release; 0.1 calls models through the Cloudflare binding |
| Poligon simulation and viewer | Deferred. Reconsidered only with real captures to calibrate against |
| Maskirovka as a proxy, per-seat containers, contributor dial-in | Cut. Replaced by the inference service |
| Hand-written provider transports and OAuth | Cut |
| Automatic fall-through between providers or to metered billing | Cut; the fallback is the rule commander, and on the HQ seat the game's own AI commander |
| An LLM call per squad | Cut; squads use the decision model |
| Battalion scale in 0.1 | Deferred; 0.1 ships at the measured live ceiling |
| Warbench | Deferred until the post-release comparison sessions |
| Multi-operator hosting | Deferred; needs a configurable origin and a second look at provider terms |
| Staging origin | Cut; sessions are isolated by id and grant |

## 13. Open questions

| | Question | State | Blocks |
|---|---|---|---|
| S1 | Do Workbench's validate and pack run under Proton in a container on winbutt? | **Answered for the pack 2026-12-23.** `pnpm mod:pack` packs in the game client's container with nobody at the screen. Workbench has to be started by a Steam that is signed in there; without Steam it stops before it packs. The pack passes `compile` and the smokes on an offline server. Open: a command-line validate | M4 |
| S2 | Can the Claude runtime's login be driven headless in a container with the URL relayed out and the code relayed in? Which files hold its credentials, and how does refresh behave? | **Open** | After release |
| S3 | `codex app-server` in a Cloudflare Container: memory, cold start, several homes side by side | **Open** | After release |
| S4 | Does the Linux server load the addon without a Workbench pack? | **Answered** for loose and for packed files, with `-addonsDir <parent> -addons 6A4B4D6187F605E0`. The script directory must be spelled `scripts/`. `-config` cannot be combined with `-addons`, so a server with a local addon is started with `-server <world>`, and the game's server browser does not list it. A client joins it by address when the world is named by path without its GUID. **Open:** `-config` with the Workshop-installed addon, which is also the way to a listed server | M4 |
| S5 | How long does a general's decision take? | **Answered for one session.** On the deployment Sonnet 5.5 took 2.7 to 9.1 s, median 5.4 s, over 49 calls (median 3,529 tokens in, 704 out), and 5.5 s in the live match. Opus 5.6 took 9.1 to 10.7 s from a workstation and has not been measured in a live match. A general that decides every 45 to 60 s fits; nothing supports one faster than about 10 s. Open: several simultaneous sessions | – |
| S6 | Container sleep and restore with credential snapshots, including a refresh that happens just before sleep | **Open** | After release |
| S7 | Each provider's current terms for automated use of a personal subscription by its owner | **Open.** No official statement on unattended server use of a ChatGPT plan through Codex was found on 2026-12-10 | After release |
| S8 | How many groups can the server run? | **Partly answered.** The engine stops at 128–129 AI characters, and `-aiLimit 400` does not raise it. At that number, without combat, the server needs 1.0–1.1 ms per frame, so the limit is met before the CPU. Beside 128 AI, Stavka on both seats took under 0.1 ms of a frame on average (offline, 25 minutes, 2026-12-23). With one client and up to 89 AI characters the live server held 59–60 FPS. The 128 is the AI world's limit on active AI, and a script call raises it (`SetLimitOfActiveAIs`): offline on a Boat machine with 4 vCPU and no players, 128 in combat ran at 45–60 FPS and 200 at 23–45 (`docs/design/far-groups.md`). In one fight at one place 64 soldiers took about 9 ms of a frame's 16.7, and 96 never kept 60 FPS (the same kind of machine, 2026-12-24, `docs/release/server.md`). Open: a full load with combat and several players | M4 |
| S9 | Should the commander act through Conflict's native HQ seat and spend real supplies? | **Mostly answered: it can.** The seat, real supplies, squads, building and truck delivery work under a scripted commander, and a live model has chosen tasks (section 8). Open: a full live match, and whether this path or direct squads is release 0.1 | Release path |
| S10 | Where does release 0.1 visibly differ from the other AI commanders? | **Answered from public pages on 2026-12-23**, without playing them. It differs in two things: no setup, key or cost for anyone but the operator; and, on the HQ path, a model in the stock commander seat with the mode's rules unchanged. A debrief of the commander's reasoning would be a third, but of it players read only a few lines on the game's end screen (5.4); the full debrief is the operator's. It does not differ visibly in model sergeants or in the operator's war room, and rivals explain themselves to players in the game, which Stavka does only with a one-line intent on the HQ seat and those lines after the match. **Open:** play AI Conflict and General Staff on the host, and Clausewitz if it runs on 1.9 | Positioning and release path |
| S11 | The sergeant model in practice | **Partly answered.** Jev is served when the call starts from the service's timer; from the operator's request it was refused with HTTP 451. In a live match its 41 rounds took a median of 313 ms, at most 1,232 ms, and cost $0.0037 at the listed price. Open: accuracy on recorded squad situations, whether its probabilities can be trusted as thresholds, how many options a `choice` can carry, rate limits, and whether the calls use a TypeSafe key or bill through Cloudflare | – |
| S12 | Anthropic models through `env.AI.run`: where is the key, and how does structured output behave? | **Partly answered.** The key is a Secrets Store secret named `<gateway>_anthropic_default` plus a provider entry on the gateway. A JSON answer asked for in the prompt and checked against the schema works. Open: Anthropic's own `output_config.format` on this path | – |
| S13 | Can a Worker reach a tunnel-published service with no public hostname? | **Answered: yes**, through a Workers VPC service binding | – |
| S14 | Podman in place of Docker Engine: any gap? | **Mostly answered.** Images, volumes, bind mounts and rootless servers work. A stock quadlet service does not see a container started through the API, so the server's unit is a oneshot with `--rm=false --restart=on-failure:5 -d`. The game client's container uses the GPU. Open: published UDP ports | M4 |
| S15 | Can AI squads take a Conflict base with no player present? | **Answered: not as shipped, yes with one rule lifted** (section 8). Two squads then took Moss Hill in about 30 s and one squad in 103 s. Open: whether a base should cost supplies on the direct path, as it does for players | – |
| S16 | Can AI squads extend the radio network past the first base or two? | **Answered: not as shipped, yes with antennas** (section 8). With them every base of Arland is within 2000 m of one before it, and the live rule commander took all six in 21 min 24 s: Moss Hill at 7 min 16 s, Arleville at 12 min 05 s, Military Training Area at 15 min 11 s, Beauregard at 19 min 49 s, Airport Base at 21 min 17 s and Farm at 21 min 24 s. Before, the same start ended at Arleville. Open: whether the antenna should cost supplies | – |
| S17 | Why did live matches meet no enemy, and what does the game give a commander to fight? | **Answered:** the FIA's ambient patrols, once they are woken (section 8). They defend well. In the `combat` check without the strength rules, squads lost 17 of 30 soldiers and killed 9; with them, 18 of 42 and killed 9, on 1.9.0.42. In both the seizing timer never ran and the base stayed the enemy's, because the attackers never outnumbered the defenders in its 50 m area. The same script without defenders takes the base in 56 s. Patrols do not stop appearing at half of the 128 (`docs/design/far-groups.md`) | – |
