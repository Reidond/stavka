// Pass 1. The sergeants (`PRODUCT.md` section 5.3): the tier is asked only
// under the owner's grant and only about squads of the Commander's that have
// a known enemy within 600 m; an answer "is acted on only above a confidence
// threshold and inside the general's standing order"; and a sergeant tier
// that fails leaves the session in `llm`. The sergeants' answers are scripted
// for the whole trial, because their call is cancelled after 2 s.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { ScriptEntry } from "../support/stack.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact, full, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { end } from "./mission.ts";
import { askedOf, decision, grant, isGrantCall, type Standing, tierOf } from "./provider.ts";
import { LATE_MS, sergeants } from "./scripted.ts";

const [HQ] = OBJECTIVES;
/** 350 m from the headquarters; the enemy it sees is 100 m farther out. */
const POST: Vector3 = [1507, 1.2, 3270];
const NEAR: Vector3 = [1607, 1.2, 3270];
const FAR: Vector3 = [2700, 1.2, 3270];
/** How far to the side of the enemy a flank leads. */
const FLANK_METERS = 120;
/** A second squad of the Commander's, out of range of every enemy. */
const REAR: Vector3 = [500, 1.2, 3270];

/** What the general lets the sergeant of g-alpha do; `leash_m` is measured from the headquarters. */
const STANDING = {
  free: { allowed: ["press", "hold", "fall_back", "flank", "call_support"], leash_m: 2000 },
  "hold only": { allowed: ["hold"], leash_m: 2000 },
  "short leash": { allowed: ["press", "hold", "fall_back", "flank", "call_support"], leash_m: 300 },
} as const;
type Orders = keyof typeof STANDING;

type Label = "hold" | "fall_back" | "press" | "flank";
const LABELS: ReadonlyArray<Label> = ["flank", "fall_back", "press", "hold"];

/** The choice of a sergeant that becomes each command. */
const CHOICE: Readonly<Record<string, Label>> = {
  defend_group: "hold",
  move_group: "fall_back",
  attack_group: "press",
  sweep_group: "flank",
};

/**
 * Where each choice leads, in metres. A flank goes to a point beside the
 * enemy: the squad and the enemy stand on a line of the same `z`, and a place
 * on that line, before the enemy or behind it, is no flank.
 */
const LEADS: Readonly<Record<Label, ReadonlyArray<Vector3>>> = {
  hold: [POST],
  fall_back: [HQ.position],
  press: [NEAR],
  flank: [
    [NEAR[0], NEAR[1], NEAR[2] - FLANK_METERS],
    [NEAR[0], NEAR[1], NEAR[2] + FLANK_METERS],
  ],
};
const WITHIN: Readonly<Record<Label, number>> = { hold: 1, fall_back: 1, press: 1, flank: 60 };

/**
 * What each standing order lets the sergeant do with the enemy near. The leash
 * bounds how far a squad goes forward; whether it may stop or withdraw is
 * another matter. `null`: none is given yet.
 */
const permits = (orders: Orders | null): ReadonlyArray<Label> => {
  switch (orders) {
    case "free":
      return LABELS;
    case "hold only":
      return ["hold"];
    case "short leash":
      return ["hold", "fall_back"];
    case null:
      return ["hold", "fall_back", "press"];
  }
};

/**
 * What the sergeant tier answers in a trial. It goes through the labels, one a
 * call, because a squad is not given the order it is carrying out again.
 */
type Tier =
  /** At once, and sure of every label but `unsure`, which comes first. */
  | { readonly answers: "at once"; readonly unsure: Label }
  /** So late that the owner can revoke the grant or end the mission while the call is open. */
  | { readonly answers: "late"; readonly unsure: null }
  /** It refuses the key. */
  | { readonly answers: "refusal"; readonly unsure: null };

/** More calls than a trial makes. */
const CALLS = 48;

const script = ({ answers, unsure }: Tier): ReadonlyArray<ScriptEntry> => {
  if (answers === "refusal") {
    const json = { success: false, errors: [{ code: 2009, message: "Unauthorized" }] };
    return [{ ...sergeants("hold"), answer: { status: 401, json } }];
  }
  const first = unsure === null ? 0 : LABELS.indexOf(unsure);
  return Array.from({ length: CALLS }, (_, call) => {
    const label = LABELS[(first + call) % LABELS.length]!;
    const confidence = label === unsure ? 0.5 : 0.9;
    return { ...sergeants(label, confidence, answers === "late" ? LATE_MS : 0), times: 1 };
  });
};

type Act =
  /** The first action of every trial. */
  | { readonly op: "script"; readonly tier: Tier }
  | { readonly op: "tick"; readonly enemy: "near" | "far" | "none" }
  | { readonly op: "owner"; readonly does: "grant" | "revoke" | "end" }
  | { readonly op: "general"; readonly call: string; readonly orders: Orders };

interface State {
  game: Game;
  tier: Tier | null;
  live: boolean;
  /** The owner ended the mission. */
  over: boolean;
  near: boolean;
  /** The standing order given; `null` before the general's first answer. */
  orders: Orders | null;
  /** What held before this step: a call or an answer may have come just before it. */
  before: { live: boolean; near: boolean; orders: Orders | null };
  /** How many calls of sergeants were seen before this step. */
  asked: number;
  /** Decisions of sergeants shown before this step. */
  judged: string[];
}

// The Commander asks its sergeants when it wakes for the general, so the
// general is asked at every look and each of its answers brings a new round.
const stack = stavkaHost({
  ...GENERAL_ALWAYS_CALLS,
  GENERAL_UNDER_FIRE_SECONDS: "0",
  SERGEANT_HEARTBEAT_SECONDS: "0.1",
  SERGEANT_ROUND_SECONDS: "0",
});

const bySergeants = (detail: Detail | null) =>
  (detail?.decisions ?? []).filter((entry) => entry.actor === "sergeant");

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeants",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    tier: null,
    live: false,
    over: false,
    near: false,
    orders: null,
    before: { live: false, near: false, orders: null },
    asked: 0,
    judged: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.tier === null) {
      return [
        ...LABELS.map((unsure) =>
          choice<Act>({ op: "script", tier: { answers: "at once", unsure } }, 3),
        ),
        choice<Act>({ op: "script", tier: { answers: "late", unsure: null } }, 4),
        choice<Act>({ op: "script", tier: { answers: "refusal", unsure: null } }, 2),
      ];
    }
    const near = choice<Act>({ op: "tick", enemy: "near" }, state.near ? 2 : 12);
    if (state.game.acked === null) return [near, choice<Act>({ op: "tick", enemy: "none" })];
    if (state.over) return [near];
    const late = state.tier.answers === "late";
    if (!state.live) {
      // A late answer comes after the revoke, not after the next grant.
      const wait = late && state.asked > 0;
      return [near, choice<Act>({ op: "owner", does: "grant" }, wait ? 1 : 12)];
    }
    const general = w.calls.filter((call) => tierOf(call) === "general");
    return [
      near,
      choice<Act>({ op: "tick", enemy: "far" }),
      choice<Act>({ op: "tick", enemy: "none" }),
      choice<Act>({ op: "owner", does: "revoke" }, late ? 6 : 1),
      ...(late ? [choice<Act>({ op: "owner", does: "end" }, 6)] : []),
      ...general.flatMap(({ id: call }) =>
        (Object.keys(STANDING) as Orders[]).map((orders) =>
          choice<Act>({ op: "general", call, orders }, orders === "free" ? 13 : 4),
        ),
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.before = { live: state.live, near: state.near, orders: state.orders };
    state.judged = bySergeants(w.snapshots.stavka.detail as Detail | null).map(({ id }) => id);
    state.asked = w.snapshots.stavka.scripted.length;
    switch (action.op) {
      case "script":
        state.tier = action.tier;
        w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(action.tier) });
        return;
      case "tick": {
        state.near = action.enemy === "near";
        const groups: Row[] = [
          { ...group("g-alpha"), position: POST },
          { ...group("g-taken"), position: POST, controllable: false },
          { ...group("g-rear"), position: REAR },
        ];
        const contacts =
          action.enemy === "none"
            ? []
            : [contact("e-1", "g-alpha", action.enemy === "near" ? NEAR : FAR)];
        w.hosts.stavka.send(full(state.game, { groups, contacts }));
        return;
      }
      case "owner":
        state.live = action.does === "grant";
        if (action.does === "end") {
          state.over = true;
          w.hosts.stavka.send(end(state.game.epoch));
          return;
        }
        w.hosts.stavka.send(
          state.live
            ? grant(state.game.epoch, 1000, 60_000)
            : { as: "operator", method: "DELETE", path: "{session}/grant" },
        );
        return;
      case "general": {
        const open = w.calls.find((call) => call.id === action.call);
        if (open === undefined) return;
        const standing: Standing = {
          group_id: "g-alpha",
          anchor_objective_id: HQ.id,
          ...STANDING[action.orders],
        };
        if (state.live) state.orders = action.orders;
        w.services["llm"]?.reply(open.id, decision([], [standing]));
      }
    }
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, call, answer);
    if (isGrantCall(call)) assert(answer.status === 200, "granted", JSON.stringify(answer));
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.tier === null) return;
    const live = state.live || state.before.live;
    for (const call of w.snapshots.stavka.scripted.slice(state.asked)) {
      const about = Object.values(askedOf(call).state?.groups ?? {}).map((one) => one.group_id);
      const near = state.near || state.before.near;
      assert(
        live && near && about.every((id) => id === "g-alpha"),
        "sergeants-are-asked-only-about-a-fight-the-owner-pays-for",
        `the sergeant tier was asked about ${about.join(", ")} ${live ? "under" : "without"} a grant and with ${near ? "an" : "no"} enemy in range`,
      );
    }
    const permitted = [...permits(state.orders), ...permits(state.before.orders)];
    for (const { id, orders } of bySergeants(detail)) {
      if (state.judged.includes(id)) continue;
      for (const { type } of orders) {
        const label = CHOICE[type];
        assert(
          live && label !== undefined && label !== state.tier.unsure && permitted.includes(label),
          "a-sergeant-acts-only-when-sure-and-allowed",
          `${id} gave the order ${type} with the standing order "${String(state.orders)}", ${live ? "under a grant" : "without a grant"}; the tier's answers: ${JSON.stringify(state.tier)}`,
        );
      }
    }
    const theirs = bySergeants(detail).flatMap(({ orders }) => orders.map((one) => one.command_id));
    for (const { command_id: id, order } of ordered(detail)) {
      const label = CHOICE[order.command.type];
      if (label === undefined || !theirs.includes(id)) continue;
      const { params } = order.command;
      const [x, , z] = (params["destination"] ?? params["position"]) as Vector3;
      assert(
        LEADS[label].some((to) => Math.hypot(x - to[0], z - to[2]) <= WITHIN[label]),
        "a-squad-is-sent-where-its-sergeant-said",
        `${id} (${label}) sends the squad to ${x}, ${z}`,
      );
    }
    assert(
      !state.live || detail.summary.mode === "llm",
      "a-failing-sergeant-tier-leaves-the-general",
      `the session is ${detail.summary.mode} though the general never failed`,
    );
  },
});
