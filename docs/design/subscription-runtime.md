# The general on a subscription account

Decision paper for `PRODUCT.md` section 4.7 and spikes S2, S3, S6 and S7.
Terms, help pages and documentation were read on 2026-12-22. This is a reading
of published text, not legal advice.

## Answer

**No. Do not build the subscription Container, for either vendor.** What
section 4.7 describes is a login relayed through Stavka, credentials kept
encrypted in a Durable Object, and an unattended general that reacts to
everyone on the server. The published terms rule that out:

|                                                           | Verdict for Stavka        | Deciding sentence                                                                                                                                       |
| --------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude plan, Agent SDK or CLI                             | **Forbidden** as designed | "developers may not collect, store, or intermediate Claude.ai credentials or session tokens"                                                            |
| ChatGPT plan, `codex app-server` login                    | **Forbidden**             | "App-server authentication has never been permitted for commercial or hosted services."                                                                 |
| ChatGPT plan, Sign in with ChatGPT (OpenAI's replacement) | **Forbidden** as designed | Tokens may not be stored "in a remote or managed environment"; "Another user's activity must not trigger requests to the authenticated user's account." |

**Do this instead: use the API credit that comes with the Claude plan.** Since
2026-10-07 Claude Max includes $100 and Ultra $200 of API credit a month, meant
for "your own apps and agents". It is spent through an ordinary API key, so
Stavka's existing path (Workers AI binding, AI Gateway, stored key) can use it.
No Container, no login relay and no new backend are needed. At today's prices
$100 pays for about 35 to 77 match hours a month.

So there is no Container design in this paper. The rest gives the evidence, the
alternative in steps, and what was measured.

## 1. Terms (S7)

### Anthropic

**Allowed.** The owner may run Claude Code or the Agent SDK in their own
scripts on their own plan.

- "when you're signed in with your Claude plan, the Claude Agent SDK and
  claude -p still draw from your subscription limits"
  ([help center][a-sdk-plan], update of 2026-10-07).
- "For CI pipelines, scripts, or other environments where interactive browser
  login isn't available, generate a one-year OAuth token with
  `claude setup-token`" ([authentication][a-auth]).

This matters because the [Consumer Terms][a-consumer] forbid access "through
automated or non-human means" except with an API key "or where we otherwise
explicitly permit it".

**Forbidden.** From [Legal and compliance][a-legal], "Authentication and
credential use":

- "Developers building products or services that interact with Claude's
  capabilities, including those using the Agent SDK, should use API key
  authentication".
- "Anthropic does not permit third-party developers to offer Claude.ai login
  into their own applications".
- "Moreover, developers may not collect, store, or intermediate Claude.ai
  credentials or session tokens — sign-in to a Claude account must complete
  through Anthropic's own flow."

A "connect" button on the Models page is a Claude.ai login in our own
application. The relay intermediates it, and the Durable Object snapshot stores
it.

**Unclear.** Whether a service with one operator is a "product or service", if
that operator puts a `setup-token` in place by hand. Stavka is published, has a
public server and has players, and the same page says plan limits "assume
ordinary, individual usage". We should not rest on the doubt. Only Anthropic
can settle it; the page points such questions to its sales contact.

`PRODUCT.md` 4.7 says the operator running the agent under their own
subscription is the supported case. The present text is narrower than that.

### OpenAI

**Codex login.** The [app-server page][o-appserver] says of the login that
section 4.7 is built on: "App-server authentication has never been permitted
for commercial or hosted services." The same paragraph lets local and
open-source applications continue to use it. Stavka is open source, but its
general is a hosted service, so the stricter sentence applies.

A [separate guide][o-ci] covers `codex exec` with a saved `auth.json` in
automation. It is meant for "enterprise and other trusted private automation",
and it says "The right way to authenticate automation is with an API key" and
"Do not use this workflow for public or open-source repositories". Moving
from `app-server` to `exec` to escape the first sentence would be a way around
it, so it is not proposed.

**Sign in with ChatGPT** is the official route for other applications to use a
ChatGPT plan. It is open to ["open-source tools and personal projects that run
locally"][o-cookbook]; a "paid or remotely hosted app" has to join a waitlist.
Its [terms][o-siwc] (effective 2026-11-04) decide the matter:

| Clause                                                                                                                                | Effect on Stavka                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| "Any persistent storage of Authentication Tokens must be local and under the user's control, not in a remote or managed environment." | Rules out the snapshot in Durable Object storage                                       |
| "Another user's activity must not trigger requests to the authenticated user's account."                                              | Rules out any session with other players: their contacts and captures wake the general |
| "Using one user's subscription to fulfill another user's requests" is prohibited                                                      | The same, for an opponent on a public server                                           |
| "Requests must originate from the user's local runtime or a remote runtime only that user controls."                                  | Would be met                                                                           |
| Background use needs "express consent"                                                                                                | Would be met by the grant                                                              |

OpenAI's [self-hosted VM guide][o-vm] does describe moving the tokens to a VM
the user runs. It does not name a managed platform. Where the guide and the
terms differ, we follow the terms.

What these terms do leave open is a tool on the owner's own machine, with the
tokens on that machine, in matches without other players. That is not Stavka's
general, and it is not designed here.

**Codex access tokens** are allowed for "trusted app-server-based automation",
but only in [ChatGPT Business and Enterprise workspaces][o-tokens]. That is not
a personal subscription and is not proposed.

## 2. The alternative: plan credit through the existing path

[Monthly API credits][a-credits], in short:

- Max $100, Ultra $200, Team $20 or $100 per seat. **Pro, Free and Enterprise
  get none.**
- They cover the Claude API with any available Claude model. They do not cover
  interactive Claude Code, and they do not touch the plan's own limits.
- API use falls under the [Commercial Terms][a-commercial], which allow it "to
  power products and services Customer makes available to its own customers and
  end users". A public server is therefore no problem.
- They expire each billing cycle and are spent before purchased credit.
- One Console organization can be linked, and only support can change it later.
- When they run out and there is no other credit, "API requests stop until your
  next monthly credits arrive. Usage is never charged to your Claude plan."

The last point is the behaviour section 4.5 asks for: no fall-through to
metered billing, and the rule commander takes over.

**Not proven:** that a call through AI Gateway with the stored key draws on the
credit. It should, because the gateway passes the owner's own key to the Claude
API and the list of exclusions does not name this case. The first probe settles
it: the credit on the Console's Billing page must go down.

### Cost per match hour

| Item                                           | Basis                                                                            | Cost             |
| ---------------------------------------------- | -------------------------------------------------------------------------------- | ---------------- |
| One general's decision, Opus 5.6               | 3,529 tokens in (S5 median), 821 to 1,046 out (PR #102), $4 / $20 per million    | $0.031 to $0.035 |
| An hour under fire                             | 40 decisions (one per 90 s), 60 sergeant rounds at $0.0004, one debrief at $0.04 | $1.29 to $1.47   |
| An hour out of contact, at most                | 80 decisions (one per 45 s), otherwise the same                                  | $2.51 to $2.87   |
| Container `basic` (1 GiB, 1/4 vCPU, 4 GB)      | [Cloudflare's rates][c-price], CPU fully busy                                    | at most $0.03    |
| Container `standard-1` (4 GiB, 1/2 vCPU, 8 GB) | the same                                                                         | at most $0.07    |

| Monthly credit | Hours, all out of contact | Hours, all under fire |
| -------------- | ------------------------- | --------------------- |
| $100 (Max)     | 35 to 40                  | 68 to 77              |
| $200 (Ultra)   | 70 to 80                  | 136 to 155            |

Two cautions. The input size was measured on Sonnet 5.5, and the same text may
count differently on Opus 5.6. The number of decisions is a planning figure: a
general with nothing new is not called, which lowers it, and a destroyed squad
or a lost objective adds a call. The native seat replies with 81 to 90 tokens
instead of about 900 and should cost less; its input size is not published.

So the Container was never the expensive part. A subscription would save at
most $1.30 to $2.90 an hour, and the plan credit covers that already.

### Decisions

1. **Stop auto-reload in the Console organization.** Then an empty balance
   means rules, not a bill.
2. **Turn on "Require provider credentials" on the gateway**, if it is not on
   already. Without it, a missing `default` key [falls through to Cloudflare's
   Unified Billing][c-byok], which spends other money and carries a 5% fee on
   purchased credit. With it, the call fails with 2044, which the service already reports as
   `unauthenticated`.
3. **Keep the month inside the credit with the daily caps that exist.** For
   $100: commander $3.00, heavy $0.15, sergeant $0.05. That is $99.20 in a
   31-day month. $3.00 buys 85 to 98 decisions a day: about one hour out of
   contact, or two under fire.
4. **Nothing new on the Models page.** It shows spend against each cap. The
   remaining credit and its expiry are on the Console's Billing page. No weekly
   limit applies, because plan usage is not involved.

### One gap to close first

Read in the code, not reproduced. An empty Anthropic balance is a
[`billing_error`, HTTP 402][a-errors]. The service knows only Cloudflare's own
balance codes, 2021 and 2052
(`services/inference/src/workers-ai-backend.ts:63`). Any other gateway code, and
any text without 429 or 401, becomes `failed` (lines 132 and 142).

The game stays safe: after three failures in a row the session is `degraded`
and rules play (`services/commander/src/config.ts:82`). But the operator reads
"failing" when the truth is "out of credit until the next cycle". It should be
`limited` with reason `usage`. How the gateway words this error is not
documented, so the fix has to match the provider's `billing_error` text and be
checked once against a real empty balance.

### Order of work

1. Owner: link the Console organization, create a key there, store it as the
   gateway's `default` Anthropic key, set decisions 1 and 2, save the caps, and
   probe `anthropic/claude-opus-5.6` on the Models page. Then check in the
   Console that the credit was used.
2. One small PR in `services/inference`: report an empty provider balance as
   `limited`. Its Tear model has the provider stand-in answer 402
   `billing_error`, and must fail on the present source.
3. One documentation PR, once this paper is accepted: mark the subscription
   runtimes as cut in `PRODUCT.md` (principles 6 and 7, sections 3, 4.2, 4.4,
   4.5, 4.7, 10, 11 and 12, and S2, S3, S6 and S7) and remove the exception for
   subscription accounts in `AGENTS.md` (lines 75 and 76).

## 3. Measurements and the other spikes

Recorded so that nobody repeats them if the terms change.

Setup: a Boat VM with 2 vCPU and 4 GB, Docker, one run per cell, no login and
no network in the container. "Ready" is the time from starting the process to
its answer to the first protocol message, with the disk cache dropped before
each run, and includes `docker exec`. Memory was read 4 seconds later. The CPU
and memory limits copy two Cloudflare instance types; Cloudflare itself was not
used.

|                                                   | Codex CLI 0.179.0 (`app-server`) | Claude Agent SDK 0.3.355                    |
| ------------------------------------------------- | -------------------------------- | ------------------------------------------- |
| Image, gzip                                       | 203 MB (Debian slim)             | 258 MB (Node 24 slim); both together 431 MB |
| Largest file                                      | 314 MB, the `codex` binary       | 326 MB, the bundled `claude` binary         |
| Ready, one home, `basic` limits                   | 0.6 s                            | 1.4 s                                       |
| Ready, one home, `standard-1` limits              | 0.5 s                            | 0.8 s                                       |
| Ready, four homes at once, `basic` limits         | 1.8 s                            | 4.7 s                                       |
| Process memory, one home (RSS)                    | 72 MB                            | 109 MB, plus 75 MB for Node                 |
| Private memory, one / four homes                  | 14 / 55 MB                       | 58 / 233 MB                                 |
| Container total with file cache, one / four homes | 123 / 173 MB                     | 248 / 430 MB                                |

Not measured: memory during a decision, and a real Cloudflare cold start, which
Cloudflare puts at "often" [1 to 3 seconds][c-faq].

| Spike                    | Answer                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S2, Claude login         | From documentation only. The CLI prints a login URL and takes a code pasted back. On Linux the login is in `.credentials.json` (mode 0600) under `~/.claude` or `CLAUDE_CONFIG_DIR`. It has a fixed end date: "Using Claude Code doesn't extend the login". `setup-token` gives a one-year token and saves it nowhere. Relaying either through Stavka is what the terms forbid, so no relay was tried |
| S3, Codex in a Container | Technically easy: four homes side by side fit the `basic` type at rest, each with its own `CODEX_HOME`. Not permitted for a hosted service                                                                                                                                                                                                                                                            |
| S6, sleep and refresh    | From documentation only. The disk is [new after every sleep][c-faq]; the time to clean up after `SIGTERM` is not fixed. Codex rewrites `auth.json` when it refreshes, and restoring an old copy can end the session. A copy would therefore have to be saved after every refresh, not at sleep. Storing that copy remotely is what the terms forbid                                                   |
| S7, terms                | Section 1                                                                                                                                                                                                                                                                                                                                                                                             |

The options for a plain decision without tools were not tested, because no
design follows.

## 4. Questions for the owner

1. **Do you accept the no?** Recommended: yes. Reopen it only if a vendor
   publishes terms that allow a hosted service with other players, or answers
   in writing.
2. **Which Claude plan do you have?** On Max, Ultra or Team: claim the credit.
   On Pro: stay on pay per call with a daily cap. Moving from Pro to Max for
   Stavka alone pays only if you would spend the price difference on the API.
3. **Which Console organization should be linked?** Recommended: the one that
   will hold Stavka's key, with nothing else in it, because everyone with a key
   there shares the credit and you cannot change the link yourself.
4. **Should play stop using the model when the credit is empty?** Recommended:
   yes, auto-reload off. The rule commander takes over until the next cycle.
5. **Should we ask the vendors for permission?** Recommended: not now. Consider
   it if two months in a row need more than the credit.

[a-sdk-plan]: https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
[a-auth]: https://code.claude.com/docs/en/authentication
[a-consumer]: https://www.anthropic.com/legal/consumer-terms
[a-commercial]: https://www.anthropic.com/legal/commercial-terms
[a-legal]: https://code.claude.com/docs/en/legal-and-compliance
[a-credits]: https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans
[a-errors]: https://platform.claude.com/docs/en/api/errors
[o-appserver]: https://learn.chatgpt.com/docs/app-server
[o-ci]: https://learn.chatgpt.com/docs/auth/ci-cd-auth
[o-cookbook]: https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt
[o-siwc]: https://openai.com/policies/sign-in-with-chatgpt-terms/
[o-vm]: https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms
[o-tokens]: https://learn.chatgpt.com/docs/enterprise/access-tokens
[c-price]: https://developers.cloudflare.com/containers/platform/pricing/
[c-faq]: https://developers.cloudflare.com/containers/faq/
[c-byok]: https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/
