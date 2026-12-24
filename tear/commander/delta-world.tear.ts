// Pass 1. The Commander's picture is the game's (`PRODUCT.md` section 5.2):
// a delta is merged only when it follows the last acknowledged tick, any
// other one is answered with `request_full_snapshot` until a full snapshot
// comes, as after a connect, and what the war room shows is what the game has
// reported, also when the Commander stopped and started again from its storage
// between two ticks. While it knows of an enemy it asks the game to report more
// often than at rest.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Group,
  group,
  OBJECTIVES,
  tickReply,
  type Vector3,
} from "../support/wire.ts";
import { type Contact, contact, full } from "./field.ts";
import { type Game, newGame } from "./game.ts";

const CHANGES = ["joins", "falls", "moves", "sees", "forgets", "spends", "loses a base"] as const;
type Change = (typeof CHANGES)[number];

type Act =
  | { readonly op: "full" }
  | { readonly op: "evict" }
  /** The game's connection was lost, and it connects again in the same epoch. */
  | { readonly op: "reconnect" }
  /** The next delta, with one thing that happened since the last tick. */
  | { readonly op: "delta"; readonly change: Change }
  /** That tick is lost on the way, or its reply is: `base` is the tick the next delta builds on. */
  | { readonly op: "gap"; readonly base: "unknown" | "older"; readonly change: Change };

/** What is true in the game. */
interface World {
  groups: Group[];
  contacts: Contact[];
  bases: (typeof OBJECTIVES)[number][];
  manpower: number;
}

interface State {
  game: Game;
  world: World;
  born: number;
  /** The Commander holds a snapshot that deltas may build on. */
  synced: boolean;
  /** The pause between two ticks the Commander last asked for, in contact and at rest. */
  pause: { contact: number | null; rest: number | null };
}

// Nobody decides here: the default 45 s of the rule commander outlast a trial.
const stack = stavkaHost();

const happens = (state: State, change: Change) => {
  const { world } = state;
  const changes: Record<string, unknown> = {};
  const [first] = world.groups;
  const [seen] = world.contacts;
  const [base] = world.bases;
  if (change === "joins") {
    state.born += 1;
    const joined = group(`g-${state.born}`, state.born);
    world.groups = [...world.groups, joined];
    changes["groups_upserted"] = [joined];
  } else if (change === "falls" && first !== undefined) {
    world.groups = world.groups.slice(1);
    changes["groups_destroyed"] = [first.id];
  } else if (change === "moves" && first !== undefined) {
    const position: Vector3 = [first.position[0], first.position[1], first.position[2] - 50];
    world.groups = [{ ...first, position }, ...world.groups.slice(1)];
    changes["groups_moved"] = [{ id: first.id, position }];
  } else if (change === "sees" && first !== undefined) {
    state.born += 1;
    const spotted = contact(`e-${state.born}`, first.id, [1000 + state.born, 30, 2900]);
    world.contacts = [...world.contacts, spotted];
    changes["known_enemies_upserted"] = [spotted];
  } else if (change === "forgets" && seen !== undefined) {
    world.contacts = world.contacts.slice(1);
    changes["known_enemies_expired"] = [seen.id];
  } else if (change === "loses a base" && base !== undefined) {
    world.bases = world.bases.slice(1);
    changes["objectives_removed"] = [base.id];
  } else if (change === "spends") {
    world.manpower -= 1;
  }
  return changes;
};

const byId = <T extends { readonly id: string }>(rows: ReadonlyArray<T>): T[] =>
  [...rows].sort((left, right) => (left.id < right.id ? -1 : 1));

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-delta-world",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    world: {
      groups: [group("g-0")],
      contacts: [contact("e-0", "g-0", [1000, 30, 2900])],
      bases: [...OBJECTIVES],
      manpower: 48,
    },
    born: 0,
    synced: false,
    pause: { contact: null, rest: null },
  }),
  choices(w): Choice<Act>[] {
    const { game } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "full" })];
    return [
      choice<Act>({ op: "full" }, 6),
      choice<Act>({ op: "evict" }, 6),
      choice<Act>({ op: "reconnect" }, 4),
      ...CHANGES.flatMap((change) => [
        choice<Act>({ op: "delta", change }, 4),
        choice<Act>({ op: "gap", base: "unknown", change }),
        ...(game.acked === 0 ? [] : [choice<Act>({ op: "gap", base: "older", change })]),
      ]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const { game, world } = state;
    if (action.op === "evict") {
      w.hosts.stavka.send({ as: "evict" });
      return;
    }
    if (action.op === "reconnect") {
      w.hosts.stavka.send({ as: "game", call: "connect", body: connect(game.epoch) });
      return;
    }
    if (action.op === "full" || game.acked === null) {
      const { groups, contacts, bases, manpower } = world;
      const call = full(game, { groups, contacts, resources: { manpower } });
      if (call.as !== "game") return;
      const snapshot = { ...(call.body["snapshot"] as object), objectives: bases };
      w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot } });
      return;
    }
    if (action.op === "gap") {
      // The tick that carried this never arrived.
      happens(state, action.change);
      if (action.base === "unknown") game.next += 1;
    }
    const tickId = game.next;
    game.next += 1;
    const sinceTick =
      action.op === "delta" ? game.acked : action.base === "unknown" ? tickId - 1 : game.acked - 1;
    const changes = action.op === "delta" ? happens(state, action.change) : {};
    const body = deltaTick({ epoch: game.epoch, tickId, sinceTick, manpower: world.manpower });
    w.hosts.stavka.send({
      as: "game",
      call: "tick",
      body: { ...body, changes: { ...body.changes, ...changes } },
    });
  },
  reply(w, sent, got) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as !== "game") return;
    const reply = got as { status: number; body: unknown };
    if (call.call === "connect") {
      const { request_full_snapshot: wants } = reply.body as { request_full_snapshot: boolean };
      expect([reply.status, wants], "full-snapshot-asked-until-it-comes").toEqual([200, true]);
      state.synced = false;
      return;
    }
    const answered = tickReply(reply);
    assert(answered !== null, "tick-accepted", `a tick was answered ${JSON.stringify(reply)}`);
    if (answered === null) return;
    const follows =
      call.body["type"] === "full" ||
      (state.synced && call.body["since_tick"] === state.game.acked);
    assert(
      answered.request_full_snapshot === !follows,
      "full-snapshot-asked-until-it-comes",
      `tick ${answered.tick_id} (${String(call.body["type"])}, since ${String(call.body["since_tick"])}) ${answered.request_full_snapshot ? "was" : "was not"} answered with a request for a full snapshot; the last one applied was ${String(state.game.acked)}${state.synced ? "" : ", and one was already asked for"}`,
    );
    state.synced = follows;
    state.game.acked = answered.tick_id;
    if (!follows) return;
    const { pause, world } = state;
    const { tick_rate_hint: hint } = reply.body as { tick_rate_hint: number };
    pause[world.contacts.length > 0 ? "contact" : "rest"] = hint;
    assert(
      pause.contact === null || pause.rest === null || pause.contact < pause.rest,
      "reports-come-faster-in-contact",
      `the game is asked for a tick every ${pause.contact} ms in contact and every ${pause.rest} ms at rest`,
    );
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as {
      groups: { id: string }[];
      contacts: { id: string }[];
      objectives: { id: string }[];
      resources: { manpower: number } | null;
    } | null;
    if (detail === null || !state.synced) return;
    const { world } = state;
    const shown: unknown = {
      groups: byId(detail.groups),
      contacts: byId(detail.contacts).map((one) => one.id),
      bases: byId(detail.objectives).map((one) => one.id),
      manpower: detail.resources?.manpower,
    };
    expect(shown, "war-room-shows-what-the-game-reported").toEqual({
      groups: byId(world.groups),
      contacts: byId(world.contacts).map((one) => one.id),
      bases: byId(world.bases).map((one) => one.id),
      manpower: world.manpower,
    });
  },
});
