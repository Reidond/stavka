// Pass 1. The sergeants (`PRODUCT.md` section 5.3): the tier is asked only
// under the owner's grant and only about squads of the Commander's that have
// a known enemy within 600 m; an answer "is acted on only above a confidence
// threshold and inside the general's standing order"; and a sergeant tier
// that fails leaves the session in `llm`.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { contact, full, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import {
  askedOf,
  chosen,
  decision,
  grant,
  isGrantCall,
  refusal,
  type Standing,
  tierOf,
} from "./provider.ts";

const [HQ] = OBJECTIVES;
/** 350 m from the headquarters; the enemy it sees is 100 m farther out. */
const POST: Vector3 = [1507, 1.2, 3270];
const NEAR: Vector3 = [1607, 1.2, 3270];
const FAR: Vector3 = [2700, 1.2, 3270];

/** What the general lets the sergeant of g-alpha do; `leash_m` is measured from the headquarters. */
const STANDING = {
  free: { allowed: ["press", "hold", "fall_back", "flank", "call_support"], leash_m: 2000 },
  "hold only": { allowed: ["hold"], leash_m: 2000 },
  "short leash": { allowed: ["press", "hold", "fall_back", "flank", "call_support"], leash_m: 300 },
} as const;
type Orders = keyof typeof STANDING;

/** The command each of a sergeant's choices becomes. */
const COMMAND: Readonly<Record<string, string>> = {
  press: "attack_group",
  hold: "defend_group",
  fall_back: "move_group",
  flank: "sweep_group",
};

/** The leash bounds how far a squad goes forward; whether it may stop or withdraw is another matter. */
const ADVANCES: ReadonlyArray<string> = ["press", "flank"];

type Act =
  | { readonly op: "tick"; readonly enemy: "near" | "far" | "none" }
  | { readonly op: "owner"; readonly does: "grant" | "revoke" }
  | { readonly op: "general"; readonly call: string; readonly orders: Orders }
  | {
      readonly op: "sergeant";
      readonly call: string;
      readonly says: string;
      readonly confidence: number;
    }
  | { readonly op: "refuse"; readonly call: string };

interface State {
  game: Game;
  live: boolean;
  near: boolean;
  /** The standing order given; `null` before the general's first answer. */
  orders: Orders | null;
  /** The answer of this step, if it was a sergeant's. */
  answer: { step: number; says: string; confidence: number } | null;
  /** What held before this step: a call may have left just before it. */
  before: { live: boolean; near: boolean };
  asked: number;
  /** Commands of sergeants shown before this step. */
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

const distance = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

const sergeantCalls = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "sergeant");

/** The commands that came of a sergeant's answer. */
const bySergeants = (detail: Detail | null): string[] =>
  (detail?.decisions ?? [])
    .filter((entry) => entry.actor === "sergeant")
    .flatMap((entry) => entry.orders)
    .flatMap((order) =>
      order.outcome !== "rejected" && order.command_id !== null ? [order.command_id] : [],
    );

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeants",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    live: false,
    near: false,
    orders: null,
    answer: null,
    before: { live: false, near: false },
    asked: 0,
    judged: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const near = choice<Act>({ op: "tick", enemy: "near" }, 2);
    if (state.game.acked === null) return [near, choice<Act>({ op: "tick", enemy: "none" })];
    // A sergeant's call is given up after 2 s, and three in a row suspend the
    // tier: an open one is answered next.
    const asked = sergeantCalls(w.calls);
    if (asked.length > 0) {
      const answers = (confidence: number, weight: number) =>
        asked.flatMap(({ id: call }) =>
          ["press", "hold", "fall_back", "flank"].map((says) =>
            choice<Act>({ op: "sergeant", call, says, confidence }, weight),
          ),
        );
      // The owner revoked the grant while the call was open.
      if (!state.live) return answers(0.9, 1);
      return [
        ...answers(0.9, 6),
        ...answers(0.5, 2),
        ...asked.map(({ id: call }) => choice<Act>({ op: "refuse", call }, 2)),
        choice<Act>({ op: "owner", does: "revoke" }, state.orders === null ? 2 : 16),
      ];
    }
    if (!state.live) return [choice<Act>({ op: "owner", does: "grant" }, 12), near];
    const general = w.calls.filter((call) => tierOf(call) === "general");
    return [
      near,
      choice<Act>({ op: "tick", enemy: "far" }),
      choice<Act>({ op: "tick", enemy: "none" }),
      choice<Act>({ op: "owner", does: "revoke" }),
      ...general.flatMap(({ id: call }) =>
        (Object.keys(STANDING) as Orders[]).map((orders) =>
          choice<Act>({ op: "general", call, orders }, orders === "short leash" ? 4 : 8),
        ),
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.before = { live: state.live, near: state.near };
    state.judged = bySergeants(w.snapshots.stavka.detail as Detail | null);
    state.asked = Math.max(state.asked, 0, ...w.calls.map((call) => sequence(call.id)));
    const open = "call" in action ? w.calls.find((call) => call.id === action.call) : undefined;
    switch (action.op) {
      case "tick": {
        state.near = action.enemy === "near";
        const groups: Row[] = [
          { ...group("g-alpha"), position: POST },
          { ...group("g-taken"), position: POST, controllable: false },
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
        w.hosts.stavka.send(
          state.live
            ? grant(state.game.epoch, 1000, 60_000)
            : { as: "operator", method: "DELETE", path: "{session}/grant" },
        );
        return;
      case "general": {
        if (open === undefined) return;
        const standing: Standing = {
          group_id: "g-alpha",
          anchor_objective_id: HQ.id,
          ...STANDING[action.orders],
        };
        if (state.live) state.orders = action.orders;
        w.services["llm"]?.reply(open.id, decision([], [standing]));
        return;
      }
      case "sergeant":
        if (open === undefined) return;
        state.answer = { step: w.step, says: action.says, confidence: action.confidence };
        w.services["llm"]?.reply(open.id, chosen(open, action.says, action.confidence));
        return;
      case "refuse":
        if (open !== undefined) w.services["llm"]?.reply(open.id, refusal());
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
    if (detail === null) return;
    for (const call of sergeantCalls(w.calls)) {
      if (sequence(call.id) <= state.asked) continue;
      const about = Object.values(askedOf(call).state?.groups ?? {}).map((one) => one.group_id);
      const live = state.live || state.before.live;
      const near = state.near || state.before.near;
      assert(
        live && near && about.every((id) => id === "g-alpha"),
        "sergeants-are-asked-only-about-a-fight-the-owner-pays-for",
        `the sergeant tier was asked about ${about.join(", ")} ${live ? "under" : "without"} a grant and with ${near ? "an" : "no"} enemy in range`,
      );
    }
    for (const id of bySergeants(detail)) {
      if (state.judged.includes(id)) continue;
      const row = ordered(detail).find((one) => one.command_id === id);
      const command = row?.order.command;
      const given = state.answer?.step === w.step ? state.answer : null;
      const target = (command?.params["destination"] ?? command?.params["position"]) as
        | Vector3
        | undefined;
      const standing = state.orders === null ? null : STANDING[state.orders];
      const inside =
        standing === null
          ? given?.says !== "flank"
          : (standing.allowed as ReadonlyArray<string>).includes(given?.says ?? "") &&
            (!ADVANCES.includes(given?.says ?? "") ||
              (target !== undefined && distance(target, HQ.position) <= standing.leash_m + 1));
      assert(
        state.live &&
          given !== null &&
          given.confidence >= 0.6 &&
          command?.type === COMMAND[given.says] &&
          inside,
        "a-sergeant-acts-only-when-sure-and-allowed",
        `${id} (${String(command?.type)} to ${JSON.stringify(target)}) came of ${JSON.stringify(given)} with the standing order "${String(state.orders)}", ${state.live ? "under a grant" : "without a grant"}`,
      );
    }
    assert(
      !state.live || detail.summary.mode === "llm",
      "a-failing-sergeant-tier-leaves-the-general",
      `the session is ${detail.summary.mode} though the general never failed`,
    );
  },
});
