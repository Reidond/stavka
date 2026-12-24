// Pass 1. What the operator's pages make of an answer (`apps/stavka/README.md`,
// `PRODUCT.md` section 6): the built client on the built app Worker, which
// asks a stand-in for its services (`support/told-pages.ts`), one page in one
// state per case. A case names a service's answer by the route of the operator
// API that passes it on. `cli-states` and `cli-facts` read the command line's
// text of such answers.
//
// - page-says-what-it-was-told: a number stands under its own name and on its
//   own side, and a state is called what it is; a dialog says what its button
//   will do. A thing that could not be read is not shown as a known one.
// - offers-what-can-be-done: a control that the state does not allow cannot be
//   pressed, and the one that it does allow can.
// - asks-first: a page changes something only by the button that says so, and
//   then it sends what that button promised.
// - north-is-up: the map has what lies north above, and east to the right.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { DECISION, FACTION, NATIVE, SESSION, type Told } from "../support/operator-origin.ts";
import { type Shown, toldPages, type Visit, WAR_ROOM } from "./support/told-pages.ts";

const O = "/api/operator";
const S = `GET ${O}/sessions/${SESSION}/factions/${FACTION}`;
const N = `GET ${O}/sessions/${NATIVE}/factions/${FACTION}`;
const SEAT = `/sessions/${NATIVE}/${FACTION}`;
const NOW = Date.now();
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

interface Case extends Visit {
  /** What the open dialog, or the page when there is none, says and does not say. */
  readonly says: ReadonlyArray<string>;
  readonly never?: ReadonlyArray<string>;
  /** Controls that can be used, and that cannot, by the start of their names. */
  readonly offers?: ReadonlyArray<string>;
  readonly withholds?: ReadonlyArray<string>;
  /** What it reads from the API to show that. */
  readonly reads?: string;
  /** The map shows the objective, which lies north-east of the squad. */
  readonly map?: true;
  /** The one change it asks for, and some of its body; without it there is none. */
  readonly sends?: { readonly route: string; readonly holds: Readonly<Record<string, unknown>> };
}

const but = (route: string, change: unknown): Told => ({ route, answers: [{ but: change }] });
const refused = (route: string): Told => ({
  route,
  answers: [{ status: 502, code: "UPSTREAM_UNAVAILABLE" }],
});
/** What the frame of every page shows; a host agent that does not answer at all would be told as unreachable. */
const UNREAD: ReadonlyArray<Told> = [
  refused(`GET ${O}/sessions`),
  refused(`GET ${O}/models/usage`),
  { route: `GET ${O}/host/status`, answers: [{ status: 503, code: "PODMAN_UNAVAILABLE" }] },
];

const room = (
  change: unknown,
  press: ReadonlyArray<string>,
  rest: Omit<Case, keyof Visit>,
): Case => ({ path: WAR_ROOM, told: [but(S, change)], press, ...rest });
const seat = (
  change: unknown,
  press: ReadonlyArray<string>,
  rest: Omit<Case, keyof Visit>,
): Case => ({ path: SEAT, told: [but(N, change)], press, ...rest });

const DEGRADED = {
  mode: "degraded",
  degraded: { reason: "timeout", since_ms: NOW, until_ms: NOW + DAY, flagged: true },
};
const LOST = {
  winner_factions: ["BLUFOR"],
  end_reason: "FACTION_VICTORY_SCORE",
  own_result: "lost",
  reported_at_ms: NOW,
};
/** The line of the grant dialog that opens the whole contract. */
const CONTRACT = "What this grant authorizes";
const GRANT_OVER = { mode: "rule", grant: { expires_at_ms: NOW - MINUTE, later_missions: true } };

/** Inference's words for a tier that may spend nothing more today. */
const CAP_REFUSED = "tier stavka/heavy reached its daily spend cap of 5 USD";
/** Its words when the cap is not reached yet, and the calls on their way can reach it. */
const CAP_HELD =
  "tier stavka/heavy can reach its daily spend cap of 5 USD with the calls being made now; ask again when they have ended";

const debrief = (change: unknown, rest: Omit<Case, keyof Visit>): Case => ({
  path: WAR_ROOM,
  told: [but(`${S}/debrief`, change)],
  press: ["Debrief"],
  ...rest,
});

const sessions = (
  rows: ReadonlyArray<unknown>,
  press: ReadonlyArray<string>,
  rest: Omit<Case, keyof Visit>,
): Case => ({
  path: "/",
  told: [but(`GET ${O}/sessions`, { sessions: rows })],
  press,
  ...rest,
});
/** The Sessions page with no session on it, and the game server in this state. */
const withoutSession = (state: string, rest: Omit<Case, keyof Visit>): Case => ({
  path: "/",
  told: [
    but(`GET ${O}/sessions`, { sessions: [] }),
    but(`GET ${O}/host/status`, {
      server: { state, uptime_seconds: null, player_count: null, bridge_connected: null },
    }),
  ],
  press: [],
  ...rest,
});
/** The stand-in's first session is one whose server is gone. */
const LIVE = { connected: true };

const usage = (rows: ReadonlyArray<readonly [daysAgo: number, spend: number]>): Told =>
  but(`GET ${O}/models/usage`, {
    rows: rows.map(([days_ago, spend]) => ({
      day: { days_ago },
      tier: "stavka/commander",
      model: "anthropic/claude-x-1",
      calls: 1,
      input_tokens: 10,
      output_tokens: 5,
      spend_usd: spend,
    })),
  });
const models = (told: ReadonlyArray<Told>, rest: Omit<Case, keyof Visit>): Case => ({
  path: "/models",
  told,
  press: [],
  ...rest,
});

const host = (
  server: unknown,
  press: ReadonlyArray<string>,
  rest: Omit<Case, keyof Visit>,
  more: ReadonlyArray<Told> = [],
): Case => ({
  path: "/host",
  // Without a session there is no `Stop all AI` above the page, whose name begins like `Stop`.
  told: [
    but(`GET ${O}/host/status`, { server }),
    but(`GET ${O}/sessions`, { sessions: [] }),
    ...more,
  ],
  press,
  ...rest,
});
const BUILDS = but(`GET ${O}/host/builds`, {
  builds: [
    {
      build: "b-new",
      created_at_ms: NOW - DAY,
      size_bytes: 1000,
      installed: false,
      commit: null,
      label: null,
      dirty: null,
    },
  ],
});

const CASES: Readonly<Record<string, Case>> = {
  "who is in control: the model": room({}, [], {
    says: ["In controlLLM"],
    // The strip has that cell only while the view is not current.
    never: ["ViewSTALE", "ViewDISCONNECTED"],
    offers: ["Switch to rules", "End mission", "Revoke AI"],
  }),
  "who is in control: the rules": room({ summary: { mode: "rule" } }, [], {
    says: ["In controlRULES"],
    offers: ["Switch to LLM"],
  }),
  "who is in control: nobody's model": room({ summary: DEGRADED }, [], {
    says: [
      "In controlDEGRADED",
      "The rule commander has the session.",
      "check the tier on the Models page",
      "The general's tier is tried again in",
    ],
    never: ["In controlLLM"],
  }),
  "who is in control: a player": seat({ hq: { revision: 1, seat: "player", options: [] } }, [], {
    says: ["In controlPLAYER"],
    never: ["In controlLLM"],
  }),
  "who is in control: the game's own AI": seat({ summary: DEGRADED }, [], {
    says: ["In controlGAME AI"],
    never: ["In controlLLM"],
  }),
  "who is in control: a game that went silent": seat(
    { summary: { last_tick_at_ms: { ago_ms: 30_000 } } },
    [],
    {
      says: ["In controlSILENT", "The game sends no ticks"],
      never: ["Stavka can create HQ tasks"],
    },
  ),
  "a session whose mission ended": room({ summary: { mission_ended: true, outcome: LOST } }, [], {
    says: ["In controlENDED", `${SESSION}Mission ended`, "Lost · winner BLUFOR"],
    never: ["In controlLLM", `${SESSION}Connected`],
    withholds: ["End mission", "Switch to"],
  }),
  "a native seat whose mission ended": seat({ summary: { mission_ended: true } }, [], {
    says: ["In controlENDED"],
    withholds: ["End mission", "Switch to"],
    offers: ["Renew grant"],
  }),
  "a session whose server is gone": room({ summary: { connected: false } }, [], {
    says: ["In controlLAST KNOWN", "Disconnected"],
    never: ["In controlLLM"],
  }),
  "the numbers of the strip": room(
    { mission: { player_count: { friendly: 2, enemy: 3 }, time_elapsed_seconds: 3900 } },
    [],
    { says: ["Manpower40", "Cap 12 groups", "1 h 5 min · 2 friendly, 3 enemy"] },
  ),
  "a grant that expired": room({ summary: GRANT_OVER }, [], {
    says: ["expired", "Later missions are not covered any more."],
    withholds: ["Switch to LLM"],
    offers: ["Renew grant"],
  }),
  "a grant that is spent": room({ summary: { mode: "rule", grant: { requests_used: 500 } } }, [], {
    says: ["spent"],
    withholds: ["Switch to LLM"],
  }),
  "a session without a grant": room({ summary: { mode: "rule", grant: null } }, [], {
    says: ["In controlRULES"],
    withholds: ["Switch to LLM", "Revoke AI"],
    offers: ["Grant AI"],
  }),
  "an objective, chosen on the map": room(
    { objectives: [{ position: [300, 55, 400], capture_progress: 0.4 }] },
    ["Objective Ridge"],
    { says: ["Capture40%", "300 E, 400 N"], map: true },
  ),
  "a squad a player holds": room({ groups: [{ controllable: false }] }, [], {
    says: ["1 player-held", "No orders until the player lets go"],
    never: ["nativeCommander"],
  }),
  "a command": room({}, ["Commands 1"], { says: ["Move g1 to 100, 251", "unknown_command"] }),
  "a command the game could not carry out": room(
    {
      receipts: [{ status: "failed", order: { answer: { status: "failed", reason: "no_path" } } }],
    },
    ["Commands 1"],
    { says: ["failed: no_path"] },
  ),
  "the decision of an old command": room(
    { receipts: [{ decision_id: "d3-4" }] },
    ["Commands 1", "decision d3-4"],
    // The page of the log that begins with it.
    { says: [], reads: `${S.slice(4)}/decisions?before=d3-5` },
  ),
  "a side whose name the link encodes": {
    path: WAR_ROOM.replace("OPFOR", "%4FPFOR"),
    told: [],
    press: [],
    says: ["In controlLLM"],
  },
  // The page falls back on the list when it cannot read the decision itself.
  "an order without an answer": {
    path: WAR_ROOM,
    told: [but(S, { receipts: [{ status: "pending" }] }), refused(`${S}/decisions/${DECISION}`)],
    press: ["Generalapplied"],
    says: ["no answer yet"],
  },
  "an order the planner rejected": {
    path: WAR_ROOM,
    told: [
      but(`${S}/decisions/${DECISION}`, {
        orders: [{ verdict: "rejected", verdict_reason: "group_busy", command: null }],
      }),
    ],
    press: ["Generalapplied"],
    says: ["The planner rejected it, so no command was queued: group_busy."],
    never: ["queued a command"],
  },
  "a decision that failed": room(
    { decisions: [{ status: "failed", intent: "", inference_status: "timeout", orders: [] }] },
    [],
    { says: ["No decision: the model call ended as timeout."] },
  ),
  // The general is asked again in minutes, and until then the rules give the orders.
  "the decisions while the rules stand in for the general": room(
    {
      summary: DEGRADED,
      decisions: [{}, { id: "d3-8", actor: "rule", intent: "Hold what is ours" }],
    },
    [],
    { says: ["Hold the ridge and probe north", "Hold what is ours"] },
  ),
  "a sergeant's check that failed among others": room(
    {
      decisions: [0, 1, 2, 3, 4, 5, 6].map((at) => ({
        id: `d3-${20 - at}`,
        actor: "sergeant",
        group_id: "g1",
        intent: `Check ${at}`,
        orders: [],
        ...(at === 3 ? { status: "failed", intent: "", inference_status: "timeout" } : {}),
      })),
    },
    ["Everything"],
    {
      says: ["3 sergeant checks", "No decision: the model call ended as timeout."],
      never: ["7 sergeant checks"],
    },
  ),
  "a list of decisions that is cut": room(
    { older: { decisions: { general: "d3-4", rule: null, sergeant: null }, receipts: null } },
    [],
    { says: ["Older decisions are not listed"] },
  ),
  "older decisions of one decider": room(
    { older: { decisions: { general: "d3-4", rule: null, sergeant: null }, receipts: null } },
    ["General", "Older decisions"],
    { says: [], reads: `${S.slice(4)}/decisions?actor=general&before=d3-4` },
  ),
  "revoke on a squad session": room({}, ["Revoke AI"], {
    says: ["The rule commander takes over"],
    never: ["commander seat"],
  }),
  "revoke on the commander seat": seat({}, ["Revoke AI"], {
    says: ["the commander seat goes back to the game's own AI commander"],
    never: ["The rule commander takes over"],
  }),
  "rules on the commander seat": seat({}, ["Switch to rules"], {
    says: ["Switch tear-native", "goes back to the game's own AI commander"],
  }),
  "end a mission with a grant": room({}, ["End mission"], {
    says: ["groups keep their last orders", "Debrief by the model"],
    never: ["Debrief without a model"],
  }),
  "end a mission whose grant is spent": room(
    { summary: { grant: { requests_used: 500, later_missions: true } } },
    ["End mission"],
    {
      says: ["Debrief without a model"],
      never: ["Debrief by the model", "goes on to the next mission"],
    },
  ),
  "end a mission after the one of the grant": room(
    { summary: { mode: "rule", grant: { mission_epoch: 2 } } },
    ["End mission"],
    { says: ["Debrief without a model"], never: ["Debrief by the model"] },
  ),
  "end a mission on the commander seat": seat({}, ["End mission"], {
    says: ["The commander seat goes back to the game's own AI commander"],
    never: ["groups keep their last orders"],
  }),
  "renew for this mission": room({}, ["Renew grant", CONTRACT], {
    says: ["mission epoch 3 only"],
    never: ["in every mission that starts after it"],
  }),
  "renew for later missions": room({}, ["Renew grant", "Later missions too", CONTRACT], {
    says: ["in every mission that starts after it"],
    never: ["mission epoch 3 only"],
  }),
  "a grant after the end on the commander seat": seat(
    { summary: { mission_ended: true, grant: null, mode: "rule" } },
    ["Grant AI", CONTRACT],
    { says: ["this grant only pays for the debrief"], never: ["the model only creates"] },
  ),
  "a grant on a seat with squads": seat(
    { summary: { hq_squads: true, grant: null, mode: "rule" } },
    ["Grant AI", "Grant AI and squads"],
    { says: [], sends: { route: `PUT ${N.slice(4)}/grant`, holds: { hq_squads: true } } },
  ),
  "a switch that is refused": {
    path: WAR_ROOM,
    told: [refused(`PUT ${S.slice(4)}/mode`)],
    press: ["Switch to rules"],
    says: ["(UPSTREAM_UNAVAILABLE)"],
    sends: { route: `PUT ${S.slice(4)}/mode`, holds: { mode: "rule" } },
  },
  "a debrief without the model": debrief(
    {},
    {
      says: ["Held the ridge."],
      never: ["Written by the model"],
      offers: ["Rewrite the debrief with the model", "Export Markdown"],
    },
  ),
  "a debrief that cannot be rewritten": debrief(
    { rewritable: false, without_model: "budget_spent" },
    {
      says: ["Held the ridge.", "request budget was spent"],
      never: ["Written by the model"],
      withholds: ["Rewrite the debrief"],
    },
  ),
  "a debrief the cap refused": debrief(
    {
      without_model: "model_failed",
      model_error: CAP_REFUSED,
      model_limit: { reason: "spend_cap", reset_at_ms: NOW + 60 * MINUTE },
    },
    {
      says: [
        `did not write it: ${CAP_REFUSED}`,
        "a rewrite is refused until 00:00 UTC or until a higher cap is saved on the Models page",
        "A refused rewrite is not used up",
      ],
      never: ["was asked", "calls being made now"],
      // The cap can have been raised since.
      offers: ["Rewrite the debrief with the model"],
    },
  ),
  "a debrief the cap refused on a day that has ended": debrief(
    {
      written_at_ms: NOW - DAY - 60 * MINUTE,
      without_model: "model_failed",
      model_error: CAP_REFUSED,
      model_limit: { reason: "spend_cap", reset_at_ms: NOW - 60 * MINUTE },
    },
    {
      says: [`did not write it: ${CAP_REFUSED}`],
      // A rewrite asked for now would be made.
      never: ["a rewrite is refused", "not used up"],
      offers: ["Rewrite the debrief with the model"],
    },
  ),
  "a debrief refused while other calls hold the cap": debrief(
    {
      written_at_ms: NOW - MINUTE,
      without_model: "model_failed",
      model_error: CAP_HELD,
      model_limit: { reason: "spend_cap", reset_at_ms: null },
    },
    {
      says: [
        `did not write it: ${CAP_HELD}`,
        "a rewrite is refused until they have ended or until a higher cap is saved on the Models page",
        "A refused rewrite is not used up",
      ],
      never: ["00:00 UTC"],
      offers: ["Rewrite the debrief with the model"],
    },
  ),
  "a debrief other calls held the cap for, read a day later": debrief(
    {
      written_at_ms: NOW - DAY,
      without_model: "model_failed",
      model_error: CAP_HELD,
      model_limit: { reason: "spend_cap", reset_at_ms: null },
    },
    {
      says: [`did not write it: ${CAP_HELD}`],
      // Those calls have ended long since.
      never: ["a rewrite is refused", "not used up"],
      offers: ["Rewrite the debrief with the model"],
    },
  ),
  "a failed debrief no text was kept of": debrief(
    { status: "failed", markdown: null, without_model: "model_failed", model_error: CAP_REFUSED },
    {
      says: [
        "The debrief could not be written",
        `did not write it: ${CAP_REFUSED}`,
        "No text of it was kept",
      ],
      // The tier was not asked, and no log stands in for the text.
      never: ["did not return a debrief", "kept as its text"],
    },
  ),
  "a debrief the provider's outage left without a model": debrief(
    { without_model: "model_failed", model_error: "Internal error" },
    {
      says: ["did not write it: Internal error"],
      never: ["a rewrite is refused", "not used up"],
      offers: ["Rewrite the debrief with the model"],
    },
  ),
  "a debrief by the model": debrief(
    { model: "anthropic/claude-x-1", without_model: undefined },
    { says: ["Written by the model anthropic/claude-x-1"], withholds: ["Rewrite the debrief"] },
  ),
  "a debrief that gets written": {
    path: WAR_ROOM,
    told: [but(`${S}/debrief`, { status: "writing", markdown: null, rewritable: false })],
    press: ["Debrief"],
    // The tab reads it again every 10 s.
    later: { ms: 12_000, told: [but(`${S}/debrief`, {})] },
    says: ["Held the ridge."],
  },
  "a decision of the model": room({}, ["Generalapplied"], { says: ["anthropic/claude-x-1"] }),
  "three live sessions": sessions(
    [
      { ...LIVE, session_id: "one" },
      { ...LIVE, ...DEGRADED, session_id: "two" },
      { ...LIVE, mode: "rule", session_id: "three" },
      { ...LIVE, session_id: "over", mission_ended: true },
      { session_id: "gone" },
    ],
    [],
    {
      says: [
        "Live sessions3",
        "1 LLM · 1 rules · 1 degraded",
        ...["LLM", "Degraded", "Rules"].map((mode) => `In control${mode}`),
        "Session history 2",
        "Live now",
      ],
    },
  ),
  "live sessions that can no longer be read": {
    path: "/",
    told: [but(`GET ${O}/sessions`, { sessions: [LIVE] })],
    press: [],
    later: { ms: 15_000, told: [refused(`GET ${O}/sessions`)] },
    says: ["Last known live sessions"],
    never: ["Live now"],
  },
  "a native seat in the list": sessions([{ ...LIVE, hq_mode: true }], [], {
    says: ["None: native HQ"],
  }),
  "no live session and a server that failed": withoutSession("failed", {
    says: ["The game server failed"],
  }),
  "no live session and a server the owner stopped": withoutSession("stopped", {
    says: ["No live sessions"],
    never: ["server failed"],
  }),
  "a session of the history": sessions([{ session_id: "gone" }], ["Details"], {
    says: ["Last modeLLM"],
    never: ["In control"],
  }),
  "sessions without a live grant": sessions(
    // The second has a grant, for its own mission alone, and that is over.
    [
      { ...LIVE, grant: null },
      { ...LIVE, session_id: "over", mission_ended: true },
    ],
    [],
    { says: ["Live now"], withholds: ["Stop all AI"] },
  ),
  "a stop of all AI that one session missed": {
    path: "/",
    told: [
      but(`GET ${O}/sessions`, { sessions: [LIVE] }),
      but(`DELETE ${O}/sessions/grants`, {
        stopped: [],
        not_stopped: [
          { session_id: "stuck", faction: FACTION, grant: null, message: "no answer within 5 s" },
        ],
      }),
    ],
    press: ["Stop all AI", "Stop all AI"],
    says: ["1 session did not stop", "stuck · OPFOR", "no answer within 5 s"],
    never: ["AI stopped in", "No AI was running"],
    offers: ["Try again"],
    sends: { route: `DELETE ${O}/sessions/grants`, holds: {} },
  },
  "sessions, spend and host that cannot be read": {
    path: "/models",
    told: UNREAD,
    press: [],
    says: ["Sessions—", "Host—", "Spend today—"],
    never: ["$0.00 of", "Total $0.00", "0 live"],
  },
  "sessions, spend and host that can no longer be read": {
    path: WAR_ROOM,
    told: [],
    press: [],
    // The slowest of the three, the spend, is read once a minute.
    later: { ms: 70_000, told: UNREAD },
    says: ["Sessions—", "Host—", "Spend today—"],
  },
  "spend of today and of the week": models(
    [
      usage([
        [0, 0.25],
        [1, 3],
        [6, 4],
      ]),
    ],
    {
      says: ["$0.25 of $10.00", "Total $7.25"],
      never: ["Cap reached"],
    },
  ),
  "a small spend": models([usage([[0, 0.0042]])], { says: ["Spend today$0.0042"] }),
  "a tier at its cap": models([usage([[0, 10]])], { says: ["$10.00 of $10.00", "Cap reached"] }),
  "a provider that fails": models(
    [
      but(`GET ${O}/models/tiers`, {
        credentials: {
          providers: [
            {
              provider: "anthropic",
              outcome: "unauthenticated",
              observed_at_ms: NOW,
              source: "call",
              model: "anthropic/claude-x-1",
              message: "invalid key",
              last_ok_at_ms: NOW - DAY,
            },
          ],
        },
      }),
    ],
    { says: ["Anthropic: key rejected", "invalid key"], never: ["Anthropic: answering"] },
  ),
  "services of different commits": {
    path: "/",
    told: [
      but(`GET ${O}/revision`, {
        state: "mismatch",
        commander: {
          commit: "b".repeat(40),
          commit_short: "bbbbbbb",
          dirty: false,
          deployed_at: null,
        },
        inference: {
          commit: "a".repeat(40),
          commit_short: "aaaaaaa",
          dirty: false,
          deployed_at: null,
        },
      }),
    ],
    press: ["Deployed revision"],
    says: ["The services run different commits.", "bbbbbbb"],
    never: ["All three services run the same commit."],
  },
  "a running server": host({}, [], {
    says: ["Staterunning", "Stavka bridgeConnected"],
    withholds: ["Start"],
    offers: ["Restart", "Stop"],
  }),
  "a stopped server": host(
    { state: "stopped", uptime_seconds: null, player_count: null, bridge_connected: null },
    [],
    { says: ["Statestopped"], withholds: ["Stop"], offers: ["Start"] },
  ),
  "a bridge that stopped": host(
    { bridge_connected: false, bridge: { state: "stopped", stopped_http_status: 401 } },
    [],
    { says: ["Stopped after HTTP 401"], never: ["bridgeConnected"] },
  ),
  "restart with players on it": host({ player_count: 3 }, ["Restart"], {
    says: ["3 connected players are dropped", "the running mission ends"],
  }),
  "stop with players on it": host({ player_count: 3 }, ["Stop"], {
    says: ["Stop the game server?", "3 connected players are dropped", "stays stopped"],
  }),
  "install and wait": host({}, ["Install"], { says: ["waits up to 90 s"] }, [BUILDS]),
  "install on a Workshop server": host(
    { addon_source: "workshop" },
    [],
    { says: ["This server loads the addon from the Workshop"], withholds: ["Install"] },
    [BUILDS],
  ),
  "an install that failed": host(
    {},
    [],
    { says: ["Build b-new was not installed", "no space"], never: ["b-new is installed"] },
    [
      but(`GET ${O}/host/server/addon`, {
        install: { status: "failed", message: "no space" },
      }),
    ],
  ),
  "a log the host searched in part": host({}, [], { says: ["older lines may match too"] }, [
    but(`GET ${O}/host/logs`, {
      lines: [{ at_ms: NOW, level: "error", text: "no space" }],
      truncated: true,
    }),
  ]),
  "a doctor with a failed finding": host(
    {},
    [],
    { says: ["host not ready"], never: ["host ready"] },
    [
      but(`GET ${O}/host/doctor`, {
        ok: false,
        findings: [{ name: "disk", status: "failed", message: "full" }],
      }),
    ],
  ),
  "a check that failed": host({}, [], { says: ["1 of 1 assertion failed"] }, [
    but(`GET ${O}/host/checks`, {
      runs: [
        {
          status: "failed",
          assertions: [{ name: "bridge connects", passed: false, message: "no bridge" }],
        },
      ],
    }),
  ]),
  "a check that runs": host({}, [], { says: ["running"], withholds: ["Run check"] }, [
    but(`GET ${O}/host/checks`, { runs: [{ status: "running", finished_at_ms: null }] }),
  ]),
};
const NAMES = Object.keys(CASES);
/** Read together in one step. */
const TOGETHER = 4;
const GROUPS = Array.from({ length: Math.ceil(NAMES.length / TOGETHER) }, (_, at) => at);
const inGroup = (group: number): ReadonlyArray<string> =>
  NAMES.slice(group * TOGETHER, (group + 1) * TOGETHER);

const pages = toldPages();

/** Every trial reads every case, in an order the seed picks. */
export default test<number, { done: number[] }, { pages: typeof pages }>({
  id: "app-pages-told",
  maxSteps: GROUPS.length,
  hosts: { pages },
  state: () => ({ done: [] }),
  choices: (w): Choice<number>[] =>
    GROUPS.filter((group) => !w.state.done.includes(group)).map((group) => choice(group)),
  act(w, group) {
    w.state.done.push(group);
    w.hosts.pages.send(
      inGroup(group).map((name) => {
        const { path, told, press, later } = CASES[name] as Case;
        return { path, told, press, ...(later === undefined ? {} : { later }) };
      }),
    );
  },
  reply(w, _sent, raw) {
    const shown = raw as ReadonlyArray<Shown>;
    inGroup(w.state.done.at(-1) as number).forEach((name, at) => {
      const { says, never = [], offers = [], withholds = [] } = CASES[name] as Case;
      const { map, reads: wanted, sends } = CASES[name] as Case;
      const { look, markers, missing, reads, writes } = shown[at] as Shown;
      const text = look.dialog?.text ?? look.text;
      expect(
        {
          name,
          missing,
          unread: wanted === undefined || reads.includes(wanted) ? null : wanted,
          unsaid: says.filter((each) => !text.includes(each)),
          said: never.filter((each) => text.includes(each)),
        },
        "page-says-what-it-was-told",
      ).toEqual({ name, missing: [], unread: null, unsaid: [], said: [] });
      const asked = Object.keys(sends?.holds ?? {});
      expect(
        {
          name,
          sent: writes.map(({ route, body }) => ({
            route,
            holds: Object.fromEntries(
              Object.entries(body ?? {}).filter(([key]) => asked.includes(key)),
            ),
          })),
        },
        "asks-first",
      ).toEqual({ name, sent: sends === undefined ? [] : [sends] });
      const usable = (wanted: string): boolean =>
        look.controls.some((control) => control === wanted || control.startsWith(`${wanted} `));
      expect(
        {
          name,
          withheld: offers.filter((each) => !usable(each)),
          offered: withholds.filter(usable),
        },
        "offers-what-can-be-done",
      ).toEqual({ name, withheld: [], offered: [] });
      if (map === undefined) return;
      // An objective's name goes on with who holds it.
      const place = (marker: string) =>
        markers.find(({ name: of }) => of === marker || of.startsWith(`${marker},`));
      const [ridge, squad] = [place("Objective Ridge"), place("Group g1")];
      assert(ridge !== undefined && squad !== undefined, "north-is-up");
      expect({ north: ridge.y < squad.y, east: ridge.x > squad.x }, "north-is-up").toEqual({
        north: true,
        east: true,
      });
    });
  },
  check() {},
});
