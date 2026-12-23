// A Tear host over the operator's pages as the owner works in them: the tab
// and the edge of `war-room.ts`, with a session the test starts, restarts and
// ends as the game does, and buttons the test presses by their names. One
// trial is one game session and one tab.
import { host } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "./stack.ts";
import { Edge, type Link, type Look, Tab, type Write } from "./war-room.ts";
import {
  connect,
  type Detail,
  disconnect,
  fullTick,
  group,
  OBJECTIVES,
  type Vector3,
} from "./wire.ts";

/** Who plays the session: the Commander's own squads, or the game's commander seat (`hq_mode`). */
export type Seat = "squads" | "native";

/** Which `/api` requests a fault concerns. */
export type Requests = "all" | "writes" | "usage";

export type Call =
  /** A mission starts: the first one, or the next epoch over the running one. The tab shows it on return. */
  | { readonly as: "mission"; readonly seat: Seat }
  /** The owner grants AI for the running mission, from elsewhere. */
  | { readonly as: "grant" }
  /** The game ends the mission and leaves. */
  | { readonly as: "mission-ends" }
  /** Presses the control with this name, in the open dialog when there is one. */
  | { readonly as: "press"; readonly name: string }
  | { readonly as: "fault"; readonly requests: Requests; readonly link: Link }
  /** `ms` of the tab's own time pass. */
  | { readonly as: "wait"; readonly ms: number };

export interface Snap {
  readonly look: Look;
  /** Every write the tab sent. */
  readonly writes: ReadonlyArray<Write>;
  /** The running mission's epoch; 0 before the first. */
  readonly epoch: number;
  /** The session as the Commander has it, or `null` before the first mission. */
  readonly summary: Detail["summary"] | null;
}

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly speed: number;
  readonly tab: Tab;
  epoch: number;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The tab reads the session every 3 s of its own time; a page opens within the same. */
const SHOWN_WITHIN_MS = 9_000;

const until = async (trial: Trial, what: string, met: (look: Look) => boolean): Promise<Look> => {
  const deadline = Date.now() + SHOWN_WITHIN_MS;
  for (;;) {
    const look = await trial.tab.look();
    if (met(look)) return look;
    if (Date.now() > deadline) throw new Error(`the tab never showed ${what}: ${look.text}`);
    await sleep(50);
  }
};

export const accepted = async (what: string, reply: Promise<{ readonly status: number }>) => {
  const { status } = await reply;
  if (status !== 200) throw new Error(`${what} answered ${status}`);
};

/** A contact a squad perceives (`packages/protocol/README.md`, known enemies). */
const contact = {
  id: "enemy-1",
  type: "infantry",
  estimated_count: 4,
  last_known_position: [1300, 1.2, 3300] satisfies Vector3,
  confidence: "confirmed",
  age_seconds: 3,
  reported_by: "g-alpha",
};

export const startMission = async (
  trial: Pick<Trial, "stack" | "session" | "epoch">,
  seat: Seat,
): Promise<void> => {
  const { stack, session } = trial;
  const epoch = trial.epoch + 1;
  const native = seat === "native";
  await accepted(
    "connect",
    stack.game("connect", {
      ...connect(epoch),
      session_id: session,
      ...(native ? { hq_mode: true } : {}),
    }),
  );
  const full = fullTick({ epoch, tickId: 0, groups: native ? [] : [group("g-alpha")] });
  const hq = {
    revision: 0,
    seat: "vacant",
    options: [
      { option_id: "seize:1", kind: "seize", target_id: OBJECTIVES[1].id, label: "Airport Base" },
    ],
  };
  await accepted(
    "the first tick",
    stack.game("tick", {
      ...full,
      session_id: session,
      snapshot: {
        ...full.snapshot,
        ...(native ? { hq } : { known_enemies: [contact] }),
      },
    }),
  );
  trial.epoch = epoch;
};

const summaryOf = async (trial: Trial): Promise<Detail["summary"] | null> => {
  if (trial.epoch === 0) return null;
  const reply = await trial.stack.operator("GET", `/sessions/${trial.session}/factions/${FACTION}`);
  return reply.status === 200 ? (reply.body as Detail).summary : null;
};

const inWarRoom = (look: Look): boolean => look.path.startsWith("/sessions/");

/**
 * The tab opens on `page`; `{session}` is the war room of the trial's
 * session, which then has a mission from the start. `speed`: how many times
 * faster than the wall the tab's clock runs.
 */
export const ownerTabHost = (page: string, speed: number) =>
  host<Trial, Call, boolean, Snap>({
    async open() {
      const stack = await stavka();
      const session = stack.nextSession();
      const path = page.replace("{session}", `/sessions/${session}/${FACTION}`);
      const edge = await Edge.open(stack, session);
      const tab = await Tab.open(`${edge.origin}${path}`, speed);
      const trial: Trial = { stack, session, edge, speed, tab, epoch: 0 };
      await until(trial, "the shell", (look) => look.text !== "");
      return trial;
    },
    async act(trial, call) {
      const { stack, session, edge } = trial;
      switch (call.as) {
        case "mission":
          await startMission(trial, call.seat);
          await until(
            trial,
            `mission epoch ${trial.epoch}`,
            (look) => !inWarRoom(look) || look.text.includes(`epoch ${trial.epoch},`),
          );
          return true;
        case "grant":
          await accepted(
            "the grant",
            stack.operator("PUT", `/sessions/${session}/factions/${FACTION}/grant`, {
              mission_epoch: trial.epoch,
              request_budget: 100,
              expires_at_ms: Date.now() + 3_600_000,
            }),
          );
          await until(trial, "the grant", (look) => look.text.includes("/ 100 requests"));
          return true;
        case "mission-ends":
          await accepted(
            "disconnect",
            stack.game("disconnect", {
              ...disconnect(trial.epoch, "mission_ended"),
              session_id: session,
            }),
          );
          await until(trial, "the end", (look) => look.text.includes("Mission ended"));
          return true;
        case "press": {
          const pressed = await trial.tab.press(call.name);
          // The page answers a press at once; a write it sends comes back within this.
          await sleep(250);
          return pressed;
        }
        case "fault": {
          const { requests, link } = call;
          edge.fault = (method, path) =>
            requests === "all" ||
            (requests === "writes" && method !== "GET") ||
            (requests === "usage" && path === "/api/operator/models/usage")
              ? link
              : null;
          return true;
        }
        case "wait":
          await sleep(call.ms / trial.speed);
          return true;
      }
    },
    async observe(trial) {
      return {
        look: await trial.tab.look(),
        writes: [...trial.edge.writes],
        epoch: trial.epoch,
        summary: await summaryOf(trial),
      };
    },
    async close(trial) {
      await trial.tab.close();
      await trial.edge.close();
      if (trial.epoch === 0) return;
      await trial.stack.game("disconnect", {
        ...disconnect(trial.epoch, "trial_over"),
        session_id: trial.session,
      });
    },
  });
