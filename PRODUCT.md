# Stavka — product specification

Stavka is an LLM commander for Arma Reforger. A model commands one faction in
a Conflict scenario, so people can play solo or coop against an opponent that
plans, reacts, adapts and can explain itself.

| | |
|---|---|
| **Written** | 2026-12-10, replacing revisions A–H |
| **Status** | Specification for the rebuild. Nothing in the TypeScript sections exists yet |
| **Previous design and code** | `git show f4efa4d:PRODUCT.md`; implementation at `f4efa4d` |
| **Engine findings** | [ENGINE_RESEARCH.md](ENGINE_RESEARCH.md) |
| **Engineering rules** | [AGENTS.md](AGENTS.md) owns stack, layering and verification rules; this document owns what is built and why |

## 1. Product

**What the player gets.** An enemy faction that holds and takes Conflict bases
with native Arma AI squads, led by a model that reads the battlefield through
its own units' eyes, and a debrief afterwards that shows what the enemy
commander saw and why it acted.

**Positioning.** The goal is to be the first commander for Arma Reforger where
the model is in charge. In the mods that exist today the model is absent, an
optional bridge on top of a rule engine, or a game master rather than a
commander. Stavka is model-first at both levels of command and shows its
reasoning.

**Release 0.1 ships three things and nothing else.**

1. **An LLM general.** Every strategic decision — where to attack, what to
   hold, when to reinforce or withdraw — is made by an LLM and carries a
   one-line stated intent.
2. **Model sergeants.** Every squad's local reaction is chosen by a small,
   fast model (Jev where it is served, a small Claude model elsewhere; section
   4.2), inside a 2 second deadline and for cents per hour. This is the
   two-speed command that a single LLM cannot do and a rule engine does not
   attempt.
3. **A commander that explains itself.** A live war room for the operator
   with every decision, its intent and its outcome, and an LLM-written debrief
   at mission end.

**What a release is.** The addon published on the Workshop and the operator's
own public game server, running against the operator's own Cloudflare
deployment. Other operators hosting their own Stavka comes later.

**What Stavka is not.** It does not replace the game's AI, pathfinding or
combat. It does not see ground truth. It is not a hosted service for other
people's servers.

**Measure, do not gate.** A rule commander stays in the product as the safety
net and as a baseline. Paired sessions against it and against General Staff
are run and published after release; they inform the roadmap and do not block
0.1.

**Prior art, checked on the Workshop 2026-12-10.**

| Mod | What it is | Standing |
|---|---|---|
| General Staff – AI Commander | Rule and doctrine commander per side, fog of war, supply, forward bases; simulates far groups as data and spawns near players, capped at 120 soldiers. No LLM | Version 1.0.81, about 1,800 downloads, 96% rating |
| AI Commander (DarkCipher0x) | AI in the native Conflict commander seat; always-on rule commander plus an optional model bridge (Claude API, Ollama, OpenAI-compatible); orders validated in game | Test build 0.3.7, Arland only |
| AI War – Core | LLM game-master framework for Conflict servers through self-hosted middleware | Version 1.0.15, about 700 downloads, 74% rating |

The architecture is proven by others, and a mature free rule commander already
exists. "An AI commander" is therefore not the reason to build Stavka. The
reason is the three items above, and speed matters because the nearest
competitor is weeks old. All three mods target game 1.9, while `mods/Stavka`
targets 1.8.0.13.

## 2. Principles

1. **Ship small and early.** Release 0.1 is the three items in section 1.
   Anything that does not serve them waits.
2. **The game is the test bench.** Behaviour is proven on a real dedicated
   server. Nothing is built to stand in for the game until captured game data
   justifies it.
3. **The addon defines the wire.** `mods/Stavka` is the most validated artifact
   in the repository. The protocol package is restored to match it.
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
 Game host (silverblue) — containers only        Cloudflare
┌─────────────────────────────────┐   ┌──────────────────────────────────────────┐
│ reforger-server                 │   │ Stavka app — stavka.sands.red, Access    │
│  └─ mods/Stavka (authority)     │──►│  ├─ game ingress /api/connect|map|tick|  │
│      HTTPS out, 3 auth headers  │   │  │                disconnect             │
│ reforger-test   (per run)       │   │  └─ operator UI  Sessions · Models ·     │
│ host-agent      (control API)   │◄──│                  Host                    │
│ cloudflared     (tunnel)        │   │            │ service binding             │
└─────────────────────────────────┘   │            ▼                             │
        ▲ Cloudflare Tunnel, private  │ Commander — private                      │
        └─────────────────────────────│  one Durable Object per session+faction  │
                                      │  state · general · sergeants · rules     │
 Operator browser ───────────────────►│            │ service binding             │
   (Cloudflare Access)                │            ▼                             │
                                      │ Inference — private                      │
                                      │  AI binding → AI Gateway                 │
                                      │   typesafe/jev · anthropic/…             │
                                      │  later: Container for subscriptions      │
                                      └──────────────────────────────────────────┘
```

| Piece | Runs on | Purpose |
|---|---|---|
| Addon `mods/Stavka` | Game server container | Reports state, executes commands through native AI |
| Stavka app | Cloudflare Worker, public behind Access | Game ingress and operator UI |
| Commander | Cloudflare Worker + Durable Objects, private | Session state, general, sergeants, rules, logs |
| Inference | Cloudflare Worker, private; a Container later | Tier resolution, budgets, model calls |
| Host agent and tunnel | Game host containers | Let the deployment control and observe the game server |

Deployment order is inference, Commander, app. Commander and inference have no
public URL and are reached only through service bindings.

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

| Backend | Operation | How it is called | When |
|---|---|---|---|
| Jev, `typesafe/jev` pinned to `jev-1.13.0` | classify | Workers AI binding, `env.AI.run` | Release 0.1 |
| Claude, `anthropic/<exact model>` | decide | The same binding, routed by AI Gateway, on the operator's Anthropic API key | Release 0.1 |
| Claude, `anthropic/claude-haiku-5.5` | classify, where Jev is not served | The same path as decide: one turn, no tools | Release 0.1 |
| Codex CLI in a Container | decide on a ChatGPT subscription | Section 4.7 | After release |
| Claude Agent SDK in a Container | decide on a Claude subscription | Section 4.7 | After release |

**Jev**, from Cloudflare's model page on 2026-12-10. It is a decision model
from TypeSafe AI, not an LLM: it takes a `state` and a map of named
`questions` and returns typed answers, never text.

| Question type | Returns |
|---|---|
| `noul` | Probability of yes |
| `choice` over named criteria | Chosen label, confidence, probability per label |
| `score` over ordered criteria | Score, confidence, probability per level |

- 32,000-token context; many questions per call, evaluated in parallel.
- Listed at $0.042 per million input tokens with no output charge.
- Reported latency is 70–500 ms. That is vendor- and user-reported, not an
  independent benchmark (spike S11).
- It cannot write, plan or act as an agent, and it can return a wrong but
  valid answer. Documented weak spots are counting, arithmetic, date
  comparison and large noisy state. Stavka therefore computes every number in
  code and hands Jev a compact list of facts.
- TypeSafe does not serve every region. Measured 2026-12-10: the deployment
  got HTTP 451, "Typesafe is not available in your region", for the operator
  in Ukraine. That call was started from the operator's request and carried
  the operator's country, as the Anthropic calls did that were refused the
  same day (section 4.5). Measured again 2026-12-11 with the call started
  from the Inference service's timer: TypeSafe answered with HTTP 200 in 143
  and 154 ms at the provider. The refusal was of the caller's location, and
  Jev is served from the timer path. The sergeant tier stays on a small
  Claude model until a Jev probe reads "ok" on the Models page and the owner
  saves it; Jev's accuracy is not measured (spike S11).

**Claude as the classifier.** Where Jev is not served, the sergeant tier maps
to a small Claude model instead. The service asks the same typed questions in
one turn and maps the reply to the same answers, so callers do not change.
The difference is in the numbers: Jev's probabilities are a classifier's
output, Claude's are the model's stated estimate and are not calibrated, so
confidence thresholds are set per backend. Classify has no retry and no
repair on either backend.

**Claude through the binding.** Cloudflare documents calling third-party
models with `env.AI.run` and an `<author>/<model>` id, routed by AI Gateway,
with the provider key stored in the gateway or billed through Cloudflare. How
structured output behaves for Anthropic models on that path is unverified
(spike S12); the service validates every result against the schema either way.

### 4.3 Tiers

Callers name a tier, never a model.

| Tier | Operation | Used by |
|---|---|---|
| `stavka/sergeant` | classify | Squad reactions and event triage |
| `stavka/commander` | decide | The general |
| `stavka/heavy` | decide | The debrief; never in live play |

The owner maps each tier to an exact, pinned model on the Models page. A
model is saved for a tier only after a probe of that exact model succeeds. A
save probes only the tiers whose model changed, so a cap can be changed or a
tier unmapped at once, also while a provider is failing. Nothing
picks "the first available model", and nothing follows a moving alias such as
`jev-latest`.

### 4.4 Request contract

Internal HTTP over the service binding, defined contract-first.

| Operation | Purpose |
|---|---|
| `POST /v1/classify` | Ask typed questions about a state |
| `POST /v1/decide` | Run one structured decision |
| `POST /v1/probe` | One minimal call to an exact model |
| `GET` / `PUT /v1/tiers` | Read or replace the tier mapping |
| `GET /v1/usage` | Calls, tokens and spend per tier and day |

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
| `limited` | Rate-limited, out of subscription usage, or over the spend cap | Switch to `degraded` until the reported reset |
| `unauthenticated` | Key rejected, or a subscription login expired | Switch to `degraded`, flag it |
| `timeout` | Deadline passed; the call was cancelled | Stay on rules this cycle |
| `failed` | Provider or platform error, including a provider's refusal by region or caller location and a call the service's timer did not start; the message says which | Stay on rules this cycle |

### 4.5 Execution rules

- No tools, no file or network access for any model, one turn per request.
- Target deadlines are 2 seconds for classify and 60 seconds for decide.
- Every model call, Jev or Claude, decide, classify or a probe from the
  Models page, is started from the service's own timer, not from the request
  that asked for it, so it carries the data centre's location and not the
  caller's. Anthropic's edge refused calls whose chain started in Ukraine
  while the key was valid (measured 2026-12-10), and TypeSafe refused Jev
  the same way and serves it from the timer (measured 2026-12-11, section
  4.2). The wait for that timer is
  bounded: a call it has not started within half the deadline (0.5 to 5
  seconds) is `failed` with its own message and is never sent from the
  request instead.
- `request_id` is idempotent: a repeat returns the stored result.
- Each tier carries an owner-set daily spend cap; reaching it returns
  `limited`.
- There is no automatic fall-through between providers or from a subscription
  to metered billing. The fallback is always the rule commander.

### 4.6 Credentials in release 0.1

- The Anthropic API key is stored in AI Gateway's key store or as a Worker
  secret, set out of band. It is never entered in Stavka's UI, returned by an
  endpoint or logged. The Models page shows what the last call or probe to
  each provider showed (answering, key rejected, limited, refused by region,
  failing) and when. The deployment's own statement that a key is stored is
  shown only until the first call.
- Jev is called with the Cloudflare account's own binding. Whether it also
  needs a TypeSafe key or is billed through Cloudflare is not stated on the
  model page (spike S11).

### 4.7 Later: subscription runtimes

After release, the same `decide` contract gains two backends that run on the
operator's subscriptions instead of a metered key. They need a real process
and filesystem, so they live in a Cloudflare Container fronted by the
inference service's Durable Object.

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

One Durable Object per `session_id` + `faction`. `mission_epoch` fences out a
previous game process: a tick or connect with an older epoch is rejected, and
tick receipts are immutable per epoch.

### 5.2 Ticks

A tick does three things and returns: merge the full or delta snapshot into
state, collect any decision that finished since the last tick, and reply with
queued commands, the cadence hint and commander status.

- Idempotent by `tick_id`: a repeated tick returns the same reply.
- A delta whose `since_tick` does not match the last acknowledged tick is
  answered with `request_full_snapshot: true`.
- A command stays pending until the addon reports a terminal receipt.
- The addon times a request out after 20 seconds and stops on most 4xx
  responses, so the handler is fast and returns 4xx only for errors the
  operator must fix.

### 5.3 Decisions

| Mode | Who decides | When |
|---|---|---|
| `rule` | Deterministic rule commander | Before a grant; always available |
| `llm` | The LLM general through `stavka/commander` and model sergeants through `stavka/sergeant`, rules as safety net | Owner has granted AI for this session, epoch and faction |
| `degraded` | Rules, while the general's tier is unavailable | `stavka/commander` limited, its key rejected, or repeated failures |

**The general** runs on a Durable Object alarm, about every 45 seconds, and
early when triage says an event warrants it. Triggers coalesce; at most one
decision is in flight per faction. Its output is a set of orders, each with a
one-line intent, plus a standing order per group that bounds what that group's
sergeant may do.

**Under fire the general is paced to its grant.** A grant of 60 requests for
30 minutes must last the whole 30 minutes of a fight. While any squad has a
known enemy within 600 m, the general is called at most every 90 s
(`GENERAL_UNDER_FIRE_SECONDS`): triage, a sergeant's escalation and an urgent
event mark it due, and everything that arrives meanwhile waits for that call.
Only hard events are answered sooner, 10 s after the last call: a squad
destroyed (`group_destroyed`) and a held objective lost. The sergeants are
asked in at most one classify round a minute (`SERGEANT_ROUND_SECONDS`, 60),
one request for up to six squads. Over 30 minutes that is at most 20 calls of
the general and 30 rounds, 50 requests, which leaves 10 for hard events, the
first call and the debrief. On top, no call but a hard event's runs ahead of
the grant's pace: by a share of the grant's time the requests used may not
exceed six plus the same share of the budget, so a grant spent faster than its
time stops early calls and keeps its last requests for later. *Decision of
2026-12-11, taken while the owner was away; the owner may reverse it: set
`GENERAL_UNDER_FIRE_SECONDS` and `SERGEANT_ROUND_SECONDS` to 0 for the old
cadence. Before it, in the live granted match of 2026-12-11 (session
`live-arland-20261210`), triage woke the general on almost every event, it
decided every 15 to 30 s, and the grant of 60 requests for 30 minutes was
spent in eight minutes. The scripted session `under-fire` replays ten minutes
of such a fight: before, 20 general calls and 40 sergeant requests spent the
grant in 3 min 25 s; after, 8 general calls, one of them for a squad
destroyed, and 10 sergeant rounds in the ten minutes.*

**The general is called only when there is something new.** On its interval
the Commander compares a digest of the situation with the one the general's
last applied decision was given, and makes no model call while they are equal.
The digest holds each objective's status, whether it can be taken now and
whether a capture is running; each group's order state (idle, ordered and with
what, failed), whether it can be ordered, whether it is at or below half
strength and whether a known enemy is within 300 m of it; whether an objective
not held has known defenders; how many enemies are known, in bands of none,
1 to 4, 5 to 11 and 12 or more; whether manpower is at the reserve and
whether a squad can be spawned; and the doctrine. Positions, the clock, capture
progress and contact ages are not in it. A grant, a change of mode, a
reconnect, and any order that failed or was rejected are answered by a call at
the next look whatever the digest says, and so is every early trigger. After
five minutes without a decision the general is called anyway
(`GENERAL_MAX_SILENCE_SECONDS`, default 300). A look without a call spends no
request and writes no decision; the session's log carries one line per run of
such looks, with the time of the last one. *Decision of 2026-12-10, taken
while the owner was away; the owner may reverse it: with
`GENERAL_MAX_SILENCE_SECONDS` at or below the interval every look is a call
again. Before it, a general with nothing to do spent twelve requests in ten
minutes answering "hold".*

**Sergeants are a small classify model.** For each group, on an urgent or
notable event and on a slow heartbeat, the Commander asks the sergeant tier
(Jev or a small Claude model, section 4.2) a few typed questions:
press, hold, fall back, flank or call for support; is this contact a threat to
the objective; how urgent is it. The state it sees is a short list of facts
computed in code — strength ratio, distances, time since contact — never raw
snapshots. An answer is acted on only above a confidence threshold and inside
the general's standing order; otherwise the group keeps its order. Several
groups are batched into one call where they fit.

The threshold stays at 0.6 (`SERGEANT_CONFIDENCE`). A sergeant's confidence
is the probability the model gives the label it chose among five, so 0.6 means
that label is more likely than the other four together. In the live granted
match of 2026-12-11, 8 of 19 answers fell below it, all `press` or
`call_support`; each kept the general's order, which is the safe outcome, and
lowering the threshold would act on answers the model itself rated a near tie.
*Decision of 2026-12-11, taken while the owner was away; the owner may reverse
it. Whether Jev's stated probabilities can be trusted as thresholds is still
open (spike S11).*

**Triage** uses the same model: does this event warrant an early decision from
the general. It keeps the LLM off routine noise and on what matters. No
classify request is sent while no group has a known enemy in range: an urgent
event then wakes the general directly and the rest wait for its interval.

**A failing sergeant tier suspends only the sergeants.** When
`stavka/sergeant` is limited, has its key rejected, or fails five times in a
row, the sergeants and triage stop, with the same backoff and one-call
probation as `degraded`. The session stays in `llm`, the general keeps
deciding, urgent events go to it directly, and the operator sees the
suspension and its reason. `degraded` is only what happens when the general's
own tier is limited, unauthenticated or failing. *Decision of 2026-12-10,
taken while the owner was away; the owner may reverse it. Before it, five
sergeant failures put the whole session in `degraded`.*

All model calls run off the tick path. At the listed price, twelve groups each
asking six times a minute cost roughly ten cents an hour; that estimate is
checked in spike S11.

**The planner checks every order** before it is queued: the group exists and
is controllable, the position is finite, inside the map and traversable, the
manpower reserve and group cap allow a spawn, an attack does not aim at an
objective that says it cannot be taken now (`objective_not_capturable`), a
squad at or below half strength is not sent against an objective with known
defenders (`group_too_weak`), ids
are unique, and no reply carries more than 64 commands. Rejected orders are logged with a reason and
never sent. While no map briefing is stored, a position must lie no farther
than 500 m outside the rectangle of everything the snapshots have reported
(groups, objectives, contacts) and not west or south of the world origin.
The manpower reserve (12) binds every decider's spawn, not only the rules'.
The general's situation states the reserve and whether a reinforcement would be
accepted now, so it does not keep ordering one that is refused.

**Objectives that can be taken now.** The Commander asks the addon for
`capturable` on every reply (section 7). The rule commander attacks only
objectives that are not held and do not say `capturable: false`, nearest first,
and holds what it has when none is left; a base of another owner that its own
squads contest is a target when it can be taken and nothing when it cannot.
The general is told per objective whether it can be taken now, the capture
timer, and what `contested` means. An objective that does not say is treated
as before the field existed.

**Orders are stable.** A new order makes the addon fail the group's running
one as `superseded`, so an order is sent only when it changes something. The
rule commander leaves a group on the order it holds while that order is
queued, sent or accepted and still has a point (an attack on an objective not
yet held, a defence of one that is held or contested), and orders only groups
without one: idle, finished, failed, or stale — the group idle two minutes
after the order, or a move, attack or sweep older than sixteen minutes, one
more than the addon's own deadline. It gives up a kept order in three cases
only: a garrison above the doctrine's share returns its newest defenders to
the attack, a held objective threatened with nobody on it and nobody free
calls the nearest attacker home, and an assault that is lost or a squad too
weak for it withdraws (below). The planner drops any decider's order that
repeats the one its group is carrying out (same kind, same place within 25 m)
and never one that changes the kind or the target. An order sent without a
receipt is resent only while its group is still in the snapshot. The rules
reinforce one squad at a time, and not while a squad stands idle or is still
forming within 150 m of where the new one would appear.

**The rules fight by strength.** The only measure of the enemy is the contacts:
one per enemy soldier a squad has seen (section 8). An objective's known
defenders are the most contacts seen at once within 300 m of it, remembered for
ten minutes after the last one is out of sight, because contacts expire when
nobody sees them and a squad that pulls back would otherwise find every
defended base empty. The rule commander:

- never sends a squad at or below half strength into an assault, and withdraws
  one that falls to it to the nearest held objective;
- attacks an objective with known defenders only with squads ordered in
  together that count at least twice the defenders (`ASSAULT_RATIO`); until it
  has them it gathers its squads at the held objective nearest the target
  ("Gather … for a stronger assault");
- withdraws the whole assault when the squads in it are outnumbered by the
  known defenders while no capture is running;
- calls an attacker home to a threatened held objective (a known enemy within
  300 m) only when that attacker is not itself in contact and is no farther
  than 1,000 m;
- raises no squad where a known enemy is within 300 m of where it would appear.

*Decision of 2026-12-11, taken while the owner was away; the owner may
reverse it. Before it, in the `combat` check of 2026-12-11 (run
`20261211T124433Z-32269`), the rule commander sent squads reported at one
soldier of six against Airport Base, and called a squad in contact back across
the map to a headquarters "threatened" by an enemy 600 m away.*

**An attack that is held up ends.** An attack or sweep the addon accepted whose
squad has stood within 300 m of the objective for five minutes while no capture
ran is closed by the Commander as failed, `attack_stalled`, and the objective's
known defenders are raised to at least the strength of the squads that were
held there. The general is told and called at its next look; the rule
commander withdraws and gathers for a stronger assault. Under fire the
engine's own deadline, the addon's fifteen minutes, would otherwise leave an
assault running, and losing, with nothing to act on. *Decision of 2026-12-11,
taken while the owner was away; the owner may reverse it.*

**A squad that cannot get there goes elsewhere.** When the addon ends a
squad's move, attack, sweep or hold `destination_not_reached` (the engine found
no way there, and the addon's second try ended the same way), or ends two of
its orders to the same objective in a row `order_timeout`, the rule commander
does not send that squad to that objective for fifteen minutes, as long as the
addon gives one attack. Meanwhile the squad attacks the next-best objective or,
with none, holds the nearest held objective it can get to; a squad that can get
to none stays where it is with no order. The order's intent names the objective
it could not get to, and the session's notes say when the wait began. An order
to the objective that completes forgets it. What the rules remember of it is
the squad's own memory, so the same input still gives the same orders. *Issue
71: before, in a live session, the rule commander sent one squad the same
unreachable attack on every decision, 45 s apart, for an hour and forty
minutes. Issue 73: the same squad was then sent to hold a base 900 m away every
2 minutes, and the addon answered each hold `completed` while it never moved.*

**AI is opt-in per mission.** A signed-in owner grants a bounded
authorization — session, epoch, faction, a request budget and an expiry.
Game-server credentials never authorize model use. The budget counts model
calls that reached a provider: a request is charged when it is made and the
charge is returned when inference refused it before calling one (the tier has
no saved model or no price, or its daily spend cap is reached). *Decision of
2026-12-10, taken while the owner was away; the owner may reverse it. Before
it, every request made was charged.*

**The debrief and the grant.** The final debrief (the owner's "End mission" or
the game's `mission_ended`) may make its one `stavka/heavy` call after the
grant's expiry: the grant covered the mission the debrief describes. A grant
the owner revoked, or one whose budget is spent, gives no model; an interim
debrief still needs a live grant. A debrief written without a model says why,
and the owner may have the model rewrite it once ("Rewrite the debrief with
the model"): that click authorizes one heavy call outside any grant. *Decision
of 2026-12-10, taken while the owner was away; the owner may reverse it.
Before it, a debrief due after the expiry was written without a model and
could not be replaced for the epoch.*

### 5.4 Memory, log and replay

- **Working** — a compact rendering of current state: objectives, groups,
  contacts with age and confidence, reserve, pending orders.
- **Short-term** — rolling summaries of recent decisions and their outcomes.
- **Log** — every decision in full, for the general and the sergeants:
  trigger, input, raw output, intent, validated orders, rejections, exact
  model, tokens, latency. Stored in the Durable Object; export to R2 is added
  when a session outgrows it. The war room opens one decision end to end from
  it: the facts given, the raw answer, each order with the planner's verdict
  and reason, the command it became and its receipt.

**The debrief** is written at mission end by `stavka/heavy` from the log: what
the commander believed, what it ordered and why, where it was wrong, and how
the fight turned. It is stored with the session and exported as Markdown.
The mission ends when the addon says so on disconnect or when the owner ends
it from the war room; the owner's end also stops the Commander deciding for
the rest of that epoch. An ended mission stays ended for its epoch: a
`connect` in the same epoch, as the addon sends after a lost connection, does
not revive it; only the next epoch starts afresh. A granted session that made decisions and then timed
out or disconnected for another reason gets one interim debrief per epoch,
which a real end replaces; a session with no grant or no decisions gets none.

Replay lives here, not in inference. Each decision request has a canonical
hash. In replay mode the Commander answers from recorded outputs and a miss
fails without calling a provider. That is what `pnpm eval -- --replay` runs,
on fixtures captured from real sessions.

### 5.5 Fog of war

The Commander knows only what its own groups perceive. Contacts carry a
reporter, a last-seen position, an age and a confidence, and they expire.
Ground-truth enemy positions never leave the addon.

## 6. Stavka app

One public Worker on `https://stavka.sands.red`, entirely behind Cloudflare
Access.

**Game ingress.** `/api/connect`, `/api/map`, `/api/tick` and
`/api/disconnect`. Access admits the request on a service token; the app then
checks the machine bearer and forwards to the Commander. The engine posts JSON
with the media type `application/x-www-form-urlencoded`; the ingress decodes
those bytes as strict JSON. An empty body returns HTTP 400 with error code
`EMPTY_REQUEST_BODY`, which the addon retries up to three times.

**Operator UI.** Four pages, owner-only on day one.

| Page | Shows | Actions |
|---|---|---|
| Sessions | Connected sessions, faction, mode and why it is degraded, tick age, group count | Grant or revoke AI, switch mode |
| Session | The war room: map of groups, objectives and contacts; live decisions with intent and outcome; command receipts; why the session is degraded or its sergeants suspended; the debrief once the mission ends | Inspect a decision end to end, end the mission, export the debrief |
| Models | Tier mapping, key presence, last probe, usage and spend | Probe, edit tiers, set spend caps |
| Host | Game server status, version, addon build, players, recent check runs | Start, stop, restart, install a build, view logs |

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
| `connect` | `mission_id`, `map_name`, `doctrine` | `accepted`, `request_full_snapshot`, `tick_rate_hint` (ms) |
| `map` | `mission_id`, `briefing` (grid cells with type, cover, elevation, slope, traversable; content hash) | Acknowledgement |
| `tick` | `tick_id`, `timestamp`, `full_snapshot_interval`, `events`, `command_results`, `sergeant_reports`, and either `type: "full"` + `snapshot` or `type: "delta"` + `since_tick` + `changes` | `tick_id`, `tick_rate_hint`, `request_full_snapshot`, `config_updates`, `commander_status`, `commands` |
| `disconnect` | `reason` | Acknowledgement; best effort from the addon |

- A full `snapshot` holds `mission`, `objectives`, `friendly_groups`,
  `known_enemies` and `resources`.
- An objective holds `id`, `name`, `position`, `status`, `capture_progress`
  and, from an addon that was asked for it, `capturable` on a base the faction
  does not hold: whether the faction can take it now
  (`packages/protocol/README.md`).
- Delta `changes` holds `mission`, `groups_upserted`, `groups_moved`,
  `groups_destroyed`, `objectives_upserted`, `objectives_removed`,
  `known_enemies_upserted`, `known_enemies_expired` and `resources`.
- `commander_status` holds `mode` (`rule`, `llm` or `degraded`), `connected`,
  `decision_pending`, `active_groups` and `doctrine`.
- `config_updates` may set `full_snapshot_interval`,
  `delta_movement_threshold_meters`, `contact_expiry_seconds` and
  `detection_range_meters`, and may ask for `capturable` with
  `report_capturable: true` and for `controllable` with
  `report_player_control: true`. Bodies are decoded closed, so the addon sends
  a key added after release only to a Commander that asked for it.
- A group row carries `controllable: false` while a player has the squad
  (section 8); the key is absent otherwise.
- A `connect` with `hq_mode: true` makes its epoch a native-seat epoch (first
  step of spike S9): every tick carries `hq` (the commander seat, the native
  HQ tasks the game lists as legal, Stavka's live tasks), the only command is
  `select_hq_task`, and rules, sergeants and squad orders do not run. The
  general picks at most one listed option per decision under a live grant,
  only while the seat is the AI's; everything else fails closed
  (`packages/protocol/README.md`, "The native commander seat").

**Commands.** Each has a unique `command_id`, a `type` and `params`.

| Type | Params |
|---|---|
| `spawn_group` | `template`, `position`; optional `faction`, `behavior`, `target_objective` |
| `despawn_group` | `group_id` |
| `move_group`, `attack_group`, `sweep_group` | `group_id`, `destination`; optional `behavior` |
| `defend_group` | `group_id`, `position`; optional `radius` (default 30 m) |
| `patrol_group` | `group_id`, `position`, `radius` |
| `set_objective` | `objective_id`, `action` (`create`, `update`, `remove`, `assign`), then `position`, `status` or `assignee_group_id` as the action requires |

**Receipts.** `command_results` entries carry `command_id`, a `status` of
`accepted`, `completed` or `failed`, and a `reason` on failure such as
`invalid_position`, `reinforcement_limit`, `group_not_controllable`,
`destination_not_reached` or `native_capture_is_engine_owned`.

**Events.** `group_spawned`, `group_despawned`, `group_destroyed`,
`group_control_lost`, `group_control_returned` (only to a Commander that asked
for `controllable`), `casualty` and `enemy_detected`, each with a group, a
position and a significance of `notable` or `urgent`. Events and receipts are
resent until the tick that carried them is acknowledged.

**Limits.** 900,000 bytes per body; 64 commands per reply; 256 receipts per
tick; text fields 1–128 characters with no control characters; coordinates
finite, within ±1,000,000, three decimal places.

**Failure behaviour.** 5xx, 408, 429 and timeouts back off exponentially up to
60 seconds and retry the identical body. Any other 4xx stops the bridge until
the operator fixes configuration.

## 8. Addon

| Addon | Role |
|---|---|
| `mods/Stavka` | The playable bridge, project id `6A4B4D6187F605E0`, depends only on the base game |
| `mods/StavkaTools` | Workbench-only plugins for smoke runs and resource lookup; never packaged |
| `mods/StavkaTest` | The historical research harness behind `ENGINE_RESEARCH.md` |

The bridge runs on the server authority only and stays disabled until
`$profile:stavka.json` exists and sets `enabled`. That file holds the machine
bearer and the Access service token, lives outside the addon and the
repository, and is never packed or sent to clients.

Behaviour that the backend can rely on:

- Squads are spawned from an allowlist of native prefabs; each costs six
  manpower against an abstract reserve, under a group cap (default 12,
  maximum 20: the server stops at 128 AI characters, spike S8, and 20 squads
  of six leave eight for the mission's own). A spawn that ends in a failed
  receipt, by timeout or because its first order was refused, deletes its
  squad and returns the six.
- The reserve refills with ground held: every campaign base the faction holds,
  its headquarters included, returns one manpower a minute, never above the
  manpower the mission started with (48 by default). With the Commander's
  reserve of 12 that is six squads at the start, then one more about every six
  minutes from the headquarters alone and every two minutes with three bases,
  under the same cap on live groups. A world without bases has no income.
  *Decision of 2026-12-10, taken while the owner was away; the owner may
  reverse it (`INCOME_PER_BASE_PER_MINUTE` in `StavkaGroups.c`; 0 restores the
  old rule). Before it, manpower never came back: a match had its six squads
  after five minutes and every later spawn was refused. It stays an abstract
  reserve; real supplies through the HQ Commander seat are spike S9.*
- Every game process plays its own `mission_epoch`: the host image stamps the
  clock in seconds on the command line (`-stavkaEpoch`) and the addon uses it
  in place of the profile's value, so a restart is a new epoch and never a
  replay of the old one's tick ids.
- Movement uses the forced-move waypoint. Attack, defend, patrol and sweep
  use their native waypoints.
- Existing mission groups are adopted only when configured and can never be
  despawned.
- A player joining a group revokes Commander control of it, for as long as
  the player has it. "Has" is any of: a player is in the group (or its master
  or slave group), a player controls one of its characters, or a player
  recruited one of its soldiers, which is how a Conflict player takes AI of a
  squad that is not playable. The addon then fails the squad's order with
  `control_lost`, removes its waypoint, refuses every order to it with
  `group_not_controllable`, sends `group_control_lost`, and reports the squad
  with `controllable: false`. The Commander stops ordering it (rules, general
  and sergeants alike; the planner rejects an order to it), writes one line in
  the session's notes, and calls the general, whose situation marks the squad
  `player_controlled`. When the player lets go, the addon puts recruited
  soldiers still alive back in the squad, sends `group_control_returned` and
  drops the key; the Commander notes it, calls the general again and orders
  the squad as any other. A Commander that never asked for `controllable`
  sees the squad leave the snapshot while held and return afterwards.
- A new squad appears, and the waypoint of every order is put, on the nearest
  open ground to the point asked for, at most 40 m from it: clear of
  structures, vehicles and other soldiers by the engine's own search. A base's
  origin is inside its command post, and a squad spawned or sent there jams in
  the doorway on its next order. The base an order is about is the one at the
  point asked for.
- Conflict bases are reported from the campaign base manager and their
  ownership is never changed by the bridge. An objective's id is `base-` and
  the base's entity name (`base-MossHill`), the same in every game process;
  its name is the map's own ("Moss Hill"), with the owner added for a
  headquarters.
- A commanded squad takes a base the engine's way. Conflict's base prefab
  counts a faction as an attacker only while one of its players stands in the
  capture area (`m_bCapturingRequiresPlayer` on `SCR_CampaignSeizingComponent`);
  the authority that runs the bridge lifts that one requirement for its game
  process, and the engine's timer, radio rule and ownership change do the
  rest. The campaign's other rules stay: a headquarters cannot be taken, and a
  base can be taken only while it is in radio range of the attacker's network,
  which at the start is the one base nearest the headquarters.
- The radio network follows the bases a faction takes. A base's own radio
  reaches 1000 m (`ConflictMilitaryBase.et`), and on Arland that ends the
  network after one or two bases: the next ones are 1084 to 1333 m away. In a
  played match it grows because players build the antenna service at a base,
  which gives the base the antenna's 2000 m
  (`SCR_CampaignMilitaryBaseComponent.RecalculateRadioRange`). No player builds
  for AI squads, so the authority that runs the bridge places that antenna
  (`Prefabs/Props/Military/Compositions/<faction>/Antenna_01_<faction>.et`,
  the one inside the buildable antenna composition) at every base a playable
  faction holds that has none, for either faction, at no supply cost, and the
  engine does the rest: the service registers with the base, the range
  becomes 2000 m, coverage, spawn points and supply income follow as they do
  after a player builds one. The requirement itself is untouched, a
  headquarters gets nothing, and a server that only loads the addon places
  nothing. *Decision of 2026-12-10, taken while the owner was away; the owner
  may reverse it: remove the `EnsureAntenna(id, base)` call in
  `StavkaGroups.RefreshBases` (`mods/Stavka/scripts/Game/Stavka/StavkaGroups.c`)
  and the commander again stops after one or two bases. Before it, nothing
  extended the network.* The log says `[Stavka] Base base-AirportNorth: radio
  antenna placed for USSR, 12 m from the base.` and `radio range 1000 m ->
  2000 m.`
- The enemy is the game's own. Conflict on Arland has 87 FIA ambient patrol
  points, two in every campaign base (`ConflictMilitaryBase.et`) and the rest
  placed between the bases, each a fire team or a larger group of the FIA
  catalog. On the server as Stavka starts it (the world, no mission header, no
  player) none ever appears, for two reasons: `SCR_AmbientPatrolSystem`
  switches itself off without the `SpawnAI` game flag, which only the Conflict
  mission header sets, and it creates a patrol only near an observer
  (`ObserversSystem`), which is a camera or a connected player. The authority
  that runs the bridge sets that flag and keeps one of the engine's temporary
  observers on every squad the commander controls
  (`StavkaOpposition.c`). The engine does the rest as it does around players:
  patrols appear within its despawn distance of a squad (776 m here), defend
  and patrol by their own waypoints, go back to sleep when no squad is near,
  and when their base falls the living ones are sent to retake it. The addon
  places no enemy, gives none an order and changes no strength or distance. A
  server that only loads the addon has no patrols, as before. *Decision of
  2026-12-11, taken while the owner was away; the owner may reverse it: set
  `"opposition": false` in the server profile (`$profile:stavka.json`) and
  restart the server, and every base is undefended again. Before it, six live
  matches on 2026-12-10 met no enemy: `known_enemies` was empty in every tick
  and no squad lost a member.* The patrols share the server's limit of 128 AI
  characters with the commander's squads, and the engine stops creating
  ambient patrols once half of it is in use: with eleven or more squads of six
  alive no new patrol appears (spike S17).
- `capture_progress` is the share of the engine's seizing timer that has run
  while a capture is running (at most 0.99), 1 on a held base, 0 otherwise. A
  capture runs only while the attackers in the base's 50 m seizing area
  outnumber its defenders there; when they stop outnumbering them the engine
  interrupts it, `capture_progress` reads 0, and when they outnumber them
  again it resumes with the time already run (game 1.9.0.47,
  `SCR_CampaignSeizingComponent`). Under fire it therefore goes up and back to
  0 several times; a base whose progress last read 0.36 is not lost ground.
  `contested` means an enemy of the base's owner stands within the base's own
  radius (`SCR_MilitaryBaseComponent.GetRadius`, which the addon logs as
  `contested within … m`), wider than the seizing area, the commander's own
  squads on an enemy base included: a base can be `contested` with no capture
  running, while the squads fight on its edge.
- An attack or sweep order aimed into a base's capture area completes when
  that base is held with no enemy in it. A move, attack or sweep order whose
  waypoint the engine drops while the squad is still far from the destination
  is given again once by the addon, and fails with `destination_not_reached`
  instead of completing if that ends the same way; so is a defend order whose
  post the squad has not reached yet. The log names the engine's move error
  each time.
- An objective says whether the faction can take it now (`capturable`) once
  the Commander has asked for it, from the engine's own radio and faction
  tests.
- Contacts come from friendly agents' perception only: one for each enemy a
  squad member perceives, `infantry` or `vehicle` by the engine's own class of
  the target, gone from the list the moment that enemy is dead and otherwise
  when it has not been seen for the expiry time. A squad whose last member
  dies is reported destroyed (`group_destroyed`, `groups_destroyed`); a squad
  a player takes over is `group_control_lost`.

Known gaps, in the order they hurt:

1. One template, `infantry_squad`. No vehicles (`vehicle_pool` is always 0).
2. Terrain classifier v1 reports only field or water, with no cover, roads,
   buildings or key features.
3. Contacts are always `estimated_count: 1`, one per perceived enemy; nothing
   groups them into units. The addon does not group them, by decision: the
   only thing that ties two perceived soldiers into one unit is the enemy's
   own group, which is ground truth (section 5.5), and a grouping by distance
   would only restate positions the Commander already has. The Commander
   makes the estimate itself: an objective's known defenders, a squad's
   enemies within 300 m, and the general's band of known enemies (section
   5.3). An enemy nobody has seen is in none of them, so a base's real
   garrison is at least its known defenders. *Decision of 2026-12-11, taken
   while the owner was away; the owner may reverse it.*
4. Planning objectives create no player task UI.
5. `sergeant_reports` is always empty; group summaries are derived in the
   Commander from events.

Not yet accepted on a real server: simultaneous clients, BattlEye, Workshop
installation, graceful disconnect, and load.

**Scale.** The old target of 30–50 groups is 180–300 soldiers. Server hosts
recommend roughly 30–100 AI characters in total, and the addon keeps every
managed soldier active. The realistic live ceiling is therefore nearer the
default of 12 groups until measured (spike S8). Reaching battalion scale needs
far groups simulated as data and spawned only near players, which is how
General Staff does it; that is a design change to the addon, not a tuning
knob.

**Native commander seat.** Conflict has had an official HQ Commander role with
logistics and supplies since 1.6. The owner's target, as clarified on
2026-12-15: use the existing game mode, put the model in the place of the
faction's commander, and have it work only with what the game exposes, adding a
missing piece only where one is needed. The addon has two paths, and only one
runs at a time:

- *Direct squads (Arland prototype, the default).* This is the bridge
  described above, on the addon's Conflict Arland world. It spawns its own
  squads and gives them waypoints, using an abstract manpower reserve that
  refills with held bases. To make AI-only play work, it lifts the
  player-in-area capture rule, places radio antennas and wakes the ambient
  patrols. It does not use the commander role.
- *Native HQ seat (opt-in, `hq_mode`).* This path runs on the stock
  `worlds/MP/CTI_Campaign_HQC_Eden.ent` ("Conflict: HQ Commander – Everon").
  The world is started with `-server` and with the profile's `hq_mode`, or
  with the start parameter `-stavkaHqMode 1`. The Commander takes the seat the
  game already gives an AI while no player holds the faction's commander role
  (`SCR_Faction.GetCommanderId() == AI_COMMANDER_ID`). That AI seat's one
  action in stock Conflict is a Seize task on every enemy base the faction's
  radio reaches (`SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks`).
  - What changes: the model chooses which of those bases gets the task. The
    task is made by the game's own call (`CreateSeizeTask`, author
    `AI_COMMANDER_ID`), so the faction's players see it in their task list
    and on the map. The game's own conditions are checked again before every
    selection.
  - The one adaptation: while the bridge is healthy, the AI seat's automatic
    fill is paused for that faction.
  - What does not happen: no squad, waypoint, player or role is created or
    claimed, and the AI-only capture, antenna, patrol and reserve changes are
    all off. The model sees only what the faction's map shows: which bases are
    control points, each option's status and distance from the nearest base
    held, and bases outside radio range as neutral.
  - Human takeover: a player who volunteers or wins the vote holds the role
    through the game. The seat then reports `player`, and every selection is
    refused. A player commander's own tasks never pass through the addon.
  - The seat goes back to the game when the bridge stops or fails, when a
    granted Commander leaves mode `llm`, or when no grant arrives within 300 s
    of the bridge starting. The game's fill then resumes. No task is ever
    cancelled or deleted.
  - Limitations: the only task kind is Seize. The AI seat cannot assign
    player groups or spend supplies; players pick the tasks up themselves.
  - Contract and acceptance run: `mods/Stavka/README.md`, "The native HQ
    seat".

Real supplies remain open (spike S9).


## 9. Game host

`silverblue` is the game host: Fedora Silverblue, 24 cores, 62 GB RAM, Radeon
RX 9070, 1.8 TB free, rootless Podman 6.2.1. Since 2026-12-10 it holds the
`reforger-server` image built from `host/reforger/Dockerfile` and the dedicated
server in the named volume `stavka-reforger-server`, installed by anonymous
SteamCMD: since 2026-12-11 Steam app 1874900 build 26634883, game 1.9.0.42,
the build Steam's public branch serves; before it build 26937022, game
1.9.0.47. Run data lives under `~/stavka`. The host agent and the tunnel
connector run as user units, and the `reforger-server` container plays the
addon's Conflict world with the profile's credentials and publishes no port.
The Tools are not installed (spike S1).

The server runs the game version players have. *Decision of 2026-12-11, taken
while the owner was away; the owner may reverse it: the 1.9.0.47 volume is
kept as an archive on the host and `host/README.md` says how to restore it.
Before it, the server ran 1.9.0.47, which Steam's public branch had served
only until 2026-12-10 15:25 UTC, when Bohemia set the public branch back to
1.9.0.42 (server build 26634883, game build 26639613) while our first install
was downloading. A client on the public branch was then refused by our server
with `RplConnection::ValidationError remote script source code checksum does
not match!` (local 0x5B01A3DC75790A8D, remote 0x6F3D04892725EFEA), so no
player could join. The addon needed no change for 1.9.0.42: every check
scenario passes on it.* The pin in `host/reforger/game.lock` follows the
public branch; `host/README.md` says how to tell when the branch has moved
and what to do then.

### 9.1 Containers only

Everything Stavka runs on the host runs in a container. Nothing is installed
on the host itself.

| Container | Lifetime | Purpose |
|---|---|---|
| `reforger-server` | Long-running | The public game server with the released addon |
| `reforger-test` | One per check run | A throwaway server for compile and smoke checks |
| `workbench` | One per run | Workbench command-line validate and pack under Proton (spike S1) |
| `host-agent` | Long-running | Control API and CLI for the containers above |
| `cloudflared` | Long-running | The Cloudflare Tunnel connector |

- Images are standard Docker-format images built from Dockerfiles in the
  repository. The host runs them with Podman, which Silverblue ships;
  installing Docker Engine would mean layering packages onto an immutable OS
  (spike S14). Long-running containers are systemd units, so they restart on
  failure and on boot. The game server's unit is a oneshot that defines the
  container at boot and leaves restart on failure to Podman's own policy,
  because the host agent stops and starts that container through the Podman
  API, which an ordinary container service neither survives nor notices.
- One image, `localhost/stavka/reforger-server:latest`, serves
  `reforger-server` and `reforger-test`, and its `check` command is the one
  implementation of a check for both `mod:check` and the host agent. The game
  version is a label on the image and is
  pinned in `host/reforger/game.lock`; server files live in a named volume
  that check containers mount read-only and that changes only on the explicit
  `host/bin/host-setup --install-game`, never during a run. A check reports
  `blocked` when the volume's Steam build differs from the pin.
- The server profile holding `stavka.json` is mounted as a secret. No
  credential is ever baked into an image, and the server command refuses to
  start the game until that file holds the bearer and the Access service
  token.
- The only published ports are the game's own. None is published until the
  operator opens them.

### 9.2 Connectivity

Two directions, two mechanisms.

- **Game to Cloudflare.** The addon calls `https://stavka.sands.red` over
  ordinary outbound HTTPS, admitted by its Access service token and machine
  bearer. A tunnel does not carry this direction and none is needed for it.
- **Cloudflare to host.** `cloudflared` publishes the host agent to the
  deployment over a Cloudflare Tunnel, so the app can start, stop, update and
  observe the game server with no inbound port and no SSH. The agent is
  reached through a private binding from the app, not a new public hostname
  (spike S13). The host agent also checks a machine bearer of its own.

Tailscale SSH stays as the developer path to the host and is not part of the
running product.

### 9.3 Host agent

One small program used two ways: as an HTTP API behind the tunnel, and as a
CLI run over SSH during development. Both call the same code.

| Capability | Notes |
|---|---|
| Server status, start, stop, restart | Reports game version, addon build, uptime, player count |
| Install an addon build | Packs or copies, restarts, waits for the bridge's connected marker |
| Run a check | Starts `reforger-test`, returns a run id; result fetched by id |
| Logs | Filtered and bounded; errors only by default |
| Doctor | Versions, disk, stale containers, held locks |

It drives Podman's API, exposes no shell, and accepts only these operations.

Every operation was run against the real game image on 2026-12-10 through the
CLI on the host (game 1.9.0.47):

| Operation | Result | Time |
|---|---|---|
| `status`, `doctor`, `checks`, `check-result`, `logs` | Game version from the image label, installed build, no doctor warning | 0.2–0.4 s |
| `check compile` | `passed`; a seeded compile error is `failed` with file, line and message | 2.6 s; 2.2 s |
| `check smoke` | `passed`, 35 assertions | 23.7 s |
| `install` | Build copied, server restarted; `installed`, not `connected`, with no backend to connect to | 0.4 s plus the wait |
| `start`, `stop`, `restart` | On a server with `-noBackend` and no network: `running` with uptime and player count 0, then `stopped` | 0.3 s, 1–7 s, 1.1 s |

Not yet shown: `connected` after an install, which needs the profile, the
deployed app and the session; and the same operations through the tunnel.

### 9.4 Agent modding loop

The goal is a loop a coding agent can run unattended: change the addon, check
it on a real server, read one structured result, fix, repeat — in about two
minutes.

| Command | Does |
|---|---|
| `pnpm mod:check` | Sync sources, compile, run the smoke scenario on a throwaway server, print one JSON result |
| `pnpm mod:deploy` | Install the current build on `reforger-server` and wait until the bridge connects |
| `pnpm mod:logs` | Bounded, filtered server log |
| `pnpm mod:docs <symbol>` | Search an index of the offline Enforce API reference |
| `pnpm mod:resources <query>` | Look up prefab paths and GUIDs |
| `pnpm mod:doctor` | Check the host is ready |

`mod:check`, `mod:deploy`, `mod:logs` and `mod:doctor` work from a developer
machine; `mod:docs` and `mod:resources` are not built yet. `mod:check` runs
`host/bin/mod-check`; the other three call the host agent's CLI over SSH.
Each prints exactly one JSON document on standard output. Time budget,
measured on 2026-12-10 on game 1.9.0.47 (passing runs from a laptop over
Tailscale SSH):

| Step | Target | Measured |
|---|---|---|
| Sync sources to the host | 5 s | 1.0–2.9 s |
| Start the server and compile scripts | 30 s | 1.6 s |
| Load the world | — | 5.1 s |
| Run the smoke scenario | 60 s | 17.2–17.4 s |
| Collect the result and tear down | 5 s | 0.7–0.8 s |
| Whole run | about 120 s | 26–29 s |

A compile error is reported with file, line and message in about 3 s, before
any world loads. The whole commands, including pnpm and SSH: `pnpm mod:check`
29–31 s, `pnpm mod:check -- --scenario compile` 8–9 s, `pnpm mod:deploy` 6 s
plus the wait for the bridge (none while the server has no profile; 28 s with
a 20 s wait on a server with no backend), `pnpm mod:logs` and
`pnpm mod:doctor` 4–6 s.

What makes it fast:

- The server's own startup compiles the scripts, so a compile error is found
  without Workbench. Workbench is needed only for resource registration and
  packing, outside the inner loop — provided the Linux server loads the addon
  from loose files (spike S4).
- The addon's child of the base game's Conflict world on Arland, started
  directly with `-server <world>`; the long-running server plays the same
  world. It loads in about 5.5 s, so no dedicated tiny world was needed; a
  custom world would also need Workbench to build its navmesh. The campaign's
  bases exist there, so the smoke run asserts that they are reported as
  objectives with an owner on each side.
- `-noBackend` with a container that has no network: the server skips
  Bohemia's backend (otherwise a 60 s wait, then exit when offline) and has no
  REST API, so a smoke or compile check cannot reach any backend.
- A warm image and a pinned game version: no Steam update, download or image
  build inside a run.
- The smoke runner lives in the addon and runs on the server, enabled by the
  start parameter `-stavkaSmoke 1`, and writes `$profile:stavka-smoke-result.json`.

What makes it reliable:

- One result file per run with a status of `passed`, `failed`, `blocked` or
  `timeout`; compiler diagnostics as file, line and message; assertion
  results; timings; the source hash; and the game version.
- A fresh profile and container per run, a hard timeout, and teardown that
  removes the container whatever happened.
- One lock per host so two runs cannot collide.
- The bridge's networking is suppressed in checks, or pointed at a capture
  endpoint, so a check never touches a live session. The `capture` scenario
  runs the unmodified bridge against a scripted commander on loopback: inside
  that one container `stavka.sands.red` resolves to 127.0.0.1 and a throwaway
  certificate is trusted, so the addon's origin pin stays intact. It needs
  outbound network for Bohemia's backend, without which the engine has no
  REST API. Its request bodies are kept in `host/captures/`.

What the agent needs to know rather than guess: the API index and resource
lookup above, the engine quirks in `ENGINE_RESEARCH.md`, and the Arma skills in
`.agents/skills`. The community `enfusion-mcp` project already targets Linux
under Proton on game 1.9 and is evaluated before any of this is written from
scratch.

What only the operator can do: sign in to Steam once for the Tools, and decide
whether this host's Tailscale SSH policy keeps requiring a browser check,
which an unattended loop cannot answer.

## 10. Security

| Boundary | Control |
|---|---|
| Game server → app | Access service token at the edge, then a machine bearer checked in constant time. The engine allows three custom headers; all three are used for these |
| Operator → app | Cloudflare Access login, then in-Worker verification of the Access JWT on every HTTP request and WebSocket upgrade |
| App → Commander → inference | Service bindings only; no public route |
| App → host agent | Private tunnel binding plus the agent's own machine bearer; a fixed list of operations, no shell |
| Model use | Per-session, per-epoch, per-faction owner grant with a request budget and expiry; daily spend cap per tier |
| Provider credentials | The Anthropic key is set out of band in AI Gateway or as a Worker secret. Later subscription credentials are created by the runtimes and encrypted at rest. None are returned, logged or shown |
| Addon credentials | Mounted as a container secret in the server profile; origin pinned in the addon so mission assets cannot redirect them |

Logs never contain bearer values, Access secrets, provider keys or one-time
codes.

## 11. Release plan

Each milestone ends on evidence from the real system, with the commit and game
version recorded.

| | Milestone | Done when |
|---|---|---|
| M0 | Host and loop | Containers run on silverblue; the addon is ported to the current game; `mod:check` returns a structured result inside the time budget; real connect, map and tick bodies are captured to files |
| M1 | Wire and Commander | Protocol restored and decoding the M0 captures; app ingress and Commander deployed; the rule commander plays a live Conflict session and receipts return |
| M2 | Models | Inference serves Jev classify and Claude decide; a granted session runs with model sergeants and an LLM general; the planner rejects bad orders; limits fall to `degraded`; replay evaluation runs with no provider call |
| M3 | Explain | Every order carries an intent; the war room shows decisions and outcomes live; a debrief is written at mission end |
| M4 | Release 0.1 | Several simultaneous clients, BattlEye on, addon installed from the Workshop, the public server controlled from the Host page through the tunnel, and the measured live group ceiling stated on the Workshop page |

M0 and the inference half of M2 do not depend on each other and proceed in
parallel.

After release, roughly in this order: published comparison sessions; scale by
simulating far groups as data; subscription runtimes (section 4.7); the native
commander seat and real supplies; vehicles and more templates; terrain
classifier v2; self-hosting for other operators; a friendly commander that
tasks players; a second commander for the opposing faction.

## 12. Cut or deferred

| Item | Decision |
|---|---|
| Subscription runtimes and the inference Container | After release; 0.1 calls models through the Cloudflare binding |
| Poligon simulation and viewer | Deferred. Reconsidered only with real captures to calibrate against |
| Maskirovka as a proxy, per-seat containers, contributor dial-in | Cut. Replaced by the inference service |
| Hand-written provider transports and OAuth | Cut |
| Automatic fall-through between providers or to metered billing | Cut; the fallback is the rule commander |
| An LLM call per squad | Cut; squads use the decision model |
| Battalion scale in 0.1 | Deferred; 0.1 ships at the measured live ceiling |
| Warbench | Deferred until the post-release comparison sessions |
| Multi-operator hosting | Deferred; needs a configurable origin and a second look at provider terms |
| Staging origin | Cut; sessions are isolated by id and grant |

## 13. Open questions

| | Question | Blocks |
|---|---|---|
| S1 | Do Workbench's command-line validate and pack run under Proton inside a container on silverblue, as community projects report for bare Linux? What display and GPU access do they need? If they fail, packing needs a Windows machine. Not started: the Tools (Steam app 1874910) cannot be downloaded anonymously, so this needs one operator Steam sign-in inside a container, with Steam Guard. The inner loop no longer depends on it | M4 |
| S2 | Can the Claude runtime's login be driven headless in a container with the URL relayed out and the code relayed in? Which files hold its credentials, and how does refresh behave | After release |
| S3 | `codex app-server` in a Cloudflare Container: memory, cold start, several homes side by side | After release |
| S4 | **Answered 2026-12-10 for loose files.** On game 1.9.0.47 (Steam build 26937022), and on 1.9.0.42 (build 26634883, the public build, see section 9) since 2026-12-11, the Linux dedicated server compiles and loads `mods/Stavka` from loose files with `-addonsDir <parent> -addons 6A4B4D6187F605E0`, no Workbench pack and no `resourceDatabase.rdb`; GUID resources resolve from the `.meta` files. No script needed porting from 1.8.0.13. The one change required: the script directory must be spelled `scripts/` (lower case, as in the base game), because the Linux filesystem is case-sensitive and `Scripts/` is silently ignored. `-config` cannot be combined with `-addons`; a loose addon is started with `-server <world>`. The engine posts with `Transfer-Encoding: chunked` and `Expect: 100-continue` and no `Content-Length`, which the ingress must accept. With `-noBackend` and no network the server also stays up (watched for half a minute) on the loose addon installed by the host agent, which is how the agent's start, stop and restart were shown. `-server` also takes a Conflict world with the loose addon: the base game's `worlds/MP/CTI_Campaign_Arland.ent` and the addon's child of it both run `SCR_GameModeCampaign` with no mission header, and the long-running server has played that child since 2026-12-10, with the rule commander's spawn and attack orders answered by receipts. A retail client on the same game version joins a server started with `-server <world>` through `-client` and the address, when the world is named by path without its `{GUID}`: the client opens the server's `-server` string as a plain path and with the GUID fails with `File not found!` (2026-12-11, `host/README.md`, "The world"); the game's server browser does not find such a server (Direct Join: "No server found"), because it is not a room in Bohemia's backend. Still open: the packed addon on Linux, `-config` with a Workshop-installed addon, and how a server started with `-server <world>` and no config can be listed for players | M4 |
| S5 | **Measured 2026-12-10** on the deployment, from AI Gateway's log, calls started by the inference Durable Object's timer through the binding: a general's decision on `anthropic/claude-sonnet-5.5` took 2.7 to 9.1 s, median 5.4 s, over 49 calls (median 3,529 tokens in, 704 out); the one debrief in that sample on `anthropic/claude-opus-5.5` took 26 s (2,710 in, 2,903 out). A general that decides every 45 to 60 s fits; nothing here supports a decision faster than about 10 s. Still open: latency under several simultaneous sessions | M2 |
| S6 | Container sleep and restore with credential snapshots, including a refresh that happens just before sleep | After release |
| S7 | Each provider's current terms for automated use of a personal subscription by its owner. No official statement on unattended server use of a ChatGPT plan through Codex was found on 2026-12-10 | After release |
| S8 | **First measurement 2026-12-10**, `-logStats`, Arland Game Master, no players, no combat, squads spawned by the bridge and sent on a sweep: 72 AI characters (12 squads) run at 1.0 ms per frame, 128 at 1.0–1.1 ms. The server stops at 128–129 AI characters: 25 and 50 requested squads both end at 22–23, and `-aiLimit 400` does not raise it. The ceiling met first is that native limit, not CPU. Still open: where the 128 limit is set, and frame time with players and combat | M4 |
| S9 | Should the commander act through Conflict's native HQ Commander seat and spend real supplies, as AI Commander does, instead of an abstract reserve? **Answered in part 2026-12-15** for the seat, on game 1.9.0.42. When no player holds a faction's commander role, stock Conflict runs an AI commander in it. On the HQ Commander worlds its only action is a Seize task on every enemy base the faction's radio reaches. The opt-in `hq_mode` (section 8) lets the model choose those tasks through the game's own call, and hands the seat back to the game or to a player. The acceptance run `-stavkaSmoke 1 -stavkaSmokeHq 1` used no network and no players, on `CTI_Campaign_HQC_Eden.ent`, for USSR and for US. It shows: the fill paused for the held faction only; the options are the bases the game would task (one for USSR and two for US at the start); the selected task is the game's own (`USSR_SeizeCampaignMilitaryBase_47`, Spaniards Bay Pier); a player commander set through `SetFactionCommander` refuses selection and changes no task; and release resumes the game's fill and keeps the task. Still open: a retail client's view of the task, a live Commander run, real supplies, and kinds other than Seize | After release |
| S10 | Play General Staff and AI Commander on the host: what do they already do well, and where do the three release items visibly differ | M1 |
| S11 | The sergeant model in practice: latency from a Durable Object, accuracy on recorded squad situations, how many options a `choice` can carry, rate limits, and whether Jev needs a TypeSafe key or bills through Cloudflare. Answered in part: Jev was refused by region (HTTP 451 for the operator in Ukraine, 2026-12-10) on a call started from the operator's request, so the deployment classifies with `anthropic/claude-haiku-5.5` through the decide path. Measured 2026-12-11 with Jev calls started from the service's timer like Anthropic's: TypeSafe answers the Models page probe with HTTP 200 in 143 and 154 ms at the provider (AI Gateway's log), so the refusal was of the caller's location and Jev is served from the timer path. The response comes inside a run object, `{state, result}`, which the service reads since that day; a Jev probe that reads "ok" on the Models page is still to be taken. Not measured for Jev: latency for the caller including the wait for the timer, accuracy, rate limits. Still open, now for Haiku first: latency against the 2 second target, accuracy on recorded squad situations, how far its stated probabilities can be trusted as thresholds, and the hourly cost; for Jev, everything above where it is served | M2 |
| S12 | Anthropic models through `env.AI.run`: structured output behaviour and where the operator's key is stored. Answered in part: the key is a Secrets Store secret named `<gateway>_anthropic_default` plus a provider entry on the gateway; a call whose chain starts from a caller in Ukraine is refused by Anthropic's edge, so decide calls start from a timer. Structured output behaviour is still open | M2 |
| S13 | Can a Worker reach a tunnel-published service through a private binding, with no public hostname? If not, the host agent needs an Access-protected hostname and an exception to the single-origin rule | M4 |
| S15 | **Answered 2026-12-10.** Can the commander's AI squads take a Conflict base with no player present? Not as shipped: `ConflictMilitaryBase.et`, the prefab of every base on Conflict Arland except the two headquarters, sets `m_bCapturingRequiresPlayer` on `SCR_CampaignSeizingComponent`, so a faction with no player in the 50 m capture area is never the prevailing one and the timer never starts. With that requirement lifted by the addon on the bridge's authority, two squads took Moss Hill about 30 s after it was lifted and one squad in 103 s, the owner changed by the engine; on the live server with no player the rule commander's squads took Airport North 4 min 57 s into the match. Since then the objective says whether it can be taken now (`capturable`). Still open: whether a base the commander holds should cost supplies as it does for players | M1 |
| S14 | Podman in place of Docker Engine on Silverblue: any gap for the game's UDP ports, GPU access for the Workbench container, or Compose files. No gap found for building the image, named volumes, SELinux-labelled bind mounts or running the server rootless. **Answered 2026-12-10 for the units:** a stock quadlet service removes its container on stop and does not see one started through the API, which is how the host agent works, so the server unit is a oneshot with `--rm=false --restart=on-failure:5 -d`; on Podman 6.2.1 a stop through the API then stays stopped, a start works, and a non-zero exit is restarted by Podman. Published UDP ports and GPU access are untested | M0 |
| S17 | **Answered 2026-12-11.** Why did six live matches meet no enemy, and what does the game give a commander to fight? Conflict Arland's enemy is the FIA's ambient patrols: 87 `SCR_AmbientPatrolSpawnPointComponent` points, two in every campaign base (`ConflictMilitaryBase.et`) and the rest in the world, with groups from `Configs/EntityCatalog/FIA/Groups_EntityCatalog_FIA.conf`. None appeared because `SCR_AmbientPatrolSystem` disables itself without `EGameFlags.SpawnAI`, which only a mission header sets (`m_eDefaultGameFlags 6` in `Missions/23_Campaign_Arland.conf`; the server starts the world with `-server` and has no header), and because it creates a group only near an observer of `ObserversSystem`, a camera or a connected player. With the flag set and an observer on each commanded squad (section 8), the `combat` check on game 1.9.0.47 (run `20261211T124433Z-32269`, no player): 12 patrols and 45 FIA soldiers appeared within 776 m of three squads spawned 150 m from Airport Base; the first contact was in the tick the squads finished spawning and the first loss 4 s after the attack order; in six and a half minutes the squads and one replacement lost 18 of 24 soldiers, one squad to the last man, and killed 10, one patrol to the last man; the base stayed the enemy's, its seizing timer reaching 0.36 once. The same script without the opposition takes the base in 56 s with two squads (`seize`). An earlier run against Moss Hill woke 26 patrols and 87 soldiers and ended the same way. With the strength rules of section 5.3 (run `20261211T142553Z-68394`, 330 ticks, 713 s): four squads gathered at the held base 440 m from Airport Base and went in together; the first contact came 107 s after the attack order and the first loss 135 s after it; up to 11 defenders were seen at once; each squad that fell to half strength was withdrawn (four) and replaced (three), none was destroyed, and after the assault had stood near the base with no capture running the three full squads left were withdrawn as stalled. 14 of 42 soldiers were lost and 7 FIA killed; the base was `contested` from tick 51 but its seizing timer never ran, because the attackers never outnumbered the defenders in its 50 m area, and it stayed the enemy's. On 1.9.0.42 (section 9) it ended the same way (run `20261211T154242Z-55904`, 713 s): the first contact came 178 s after the attack order; up to 8 defenders were seen at once; four squads were withdrawn at half strength and three replaced, and one withdrawn squad was destroyed before it got back; after the stall at 650 s three squads with 17 soldiers went in again against 7 known defenders; 18 of 42 soldiers were lost and 9 FIA killed, and the seizing timer never ran. The script before the strength rules, on the same build (run `20261211T153208Z-22563`, 390 s), lost 17 of 30 soldiers and two squads and killed 9. Not measured: the engine's own comments (`SCR_EAISpawnImportance.c`) say ambient patrols are admitted only while half the active-AI limit is free, so a commander with eleven or more full squads would meet no new patrols, and patrols already awake count against the 128 the commander's own squads need (S8) | M4 |
| S16 | **Answered 2026-12-10.** Can a faction of AI squads alone extend its radio network past the first base or two? Not as shipped. A base is in a faction's network when a chain of powered radios with the faction's encryption key reaches it from the headquarters (`SCR_RadioCoverageSystem.UpdateCoverage`, `SCR_CoverageRadioComponent.Ping`), each link no longer than the sending base's range, measured on the map. Every base of Conflict Arland sends 1000 m (`RelayTransceiver` in `ConflictBase_Base.et` and `ConflictMilitaryBase.et`); the only thing that raises it is an antenna service in the base (`SCR_AntennaServicePointComponent`, type `RADIO_ANTENNA`), whose 2000 m the base takes over in `SCR_CampaignMilitaryBaseComponent.RecalculateRadioRange`, and only players build one. A captured base brings nothing else: its own 1000 m, no relay, and no supplies are needed for the link. From Headquarters West the chain is Airport Base (440 m), then Military Training Area and Farm at 1138 and 1262 m, out of reach; from Headquarters East, Moss Hill (744 m), Arleville (630 m), then 1310 to 1333 m to the next three. With the antenna placed by the addon at each base a playable faction holds (section 8), every base of Arland is within 2000 m of one before it: in the `chain` check Military Training Area became takeable 2 s after Airport Base fell and Moss Hill 1 s after Military Training Area, and both were taken. On the live server with no player, from Headquarters East, the rule commander's squads took all six bases in 21 min 24 s: Moss Hill at 7 min 16 s, Arleville at 12 min 05 s, Military Training Area at 15 min 11 s, Beauregard at 19 min 49 s, Airport Base at 21 min 17 s and Farm at 21 min 24 s; before, the same start ended at Arleville. Still open: whether the antenna should cost the base supplies, as it does for players (S9) | M1 |
