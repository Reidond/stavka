// A Tear host over the operator's pages as the owner works in them: the tab
// and the edge of `war-room.ts`, with a session the test starts, restarts and
// ends as the game does, and buttons the test presses by their names. One
// trial is one game session and one tab.
import { host } from "@anomaly/tear/mbt";

import { FACTION, LIST_OF_SESSIONS, type Stack, stavka, TIERS } from "./stack.ts";
import { Edge, type Link, type Look, settled, Tab, type Write } from "./war-room.ts";
import {
  connect,
  deltaTick,
  type Detail,
  disconnect,
  fullTick,
  type Group,
  group,
  type Holder,
  type Mode,
  OBJECTIVES,
  type Receipt,
  tickReply,
  type Vector3,
} from "./wire.ts";

/** Who plays the session: the Commander's own squads, or the game's commander seat (`hq_mode`). */
export type Seat = "squads" | "native";

/** Which `/api` requests a fault concerns. */
export type Requests = "all" | "writes" | "usage";

export type Call =
  /** A mission starts: the first one, or the next epoch over the running one. The tab shows it on return. */
  | { readonly as: "mission"; readonly seat: Seat }
  /** The owner grants AI for the running mission, or the later ones too, from elsewhere; `unseen`: the tab need not show it. */
  | {
      readonly as: "grant";
      readonly later?: true;
      readonly lastsMs?: number;
      readonly unseen?: true;
    }
  /** The owner takes the grant back, from elsewhere. */
  | { readonly as: "revoke" }
  /** The Commander's object for the session, or for the list of sessions, fails every call from now on; `null`: none. */
  | { readonly as: "broken"; readonly broken: "session" | "list" | null }
  /** The provider refuses the general's calls from now on, or answers them again. */
  | { readonly as: "model"; readonly refuses: boolean }
  /** The model writes this as the debrief when the mission ends under a grant. */
  | { readonly as: "debrief"; readonly markdown: string }
  /**
   * So many companies of new squads join the mission, one after another, and
   * the game collects an order for each squad; the page has shown the last.
   */
  | { readonly as: "companies"; readonly count: number }
  /** All squads of the companies but the first are lost. */
  | { readonly as: "losses" }
  /** The game answers these commands in one tick: accepted. With none it only ticks. */
  | { readonly as: "accept"; readonly commands: ReadonlyArray<string> }
  /**
   * The game is refused with a 400, and the tab has read on: by the app, for a key the protocol does
   * not have, or by the Commander, for an epoch more than a day ahead of the clock.
   */
  | {
      readonly as: "refused";
      readonly call: "connect" | "tick";
      readonly by: "app" | "commander";
    }
  /** The same for each of these in turn, while the owner looks at another tab. */
  | { readonly as: "accept-unseen"; readonly ticks: ReadonlyArray<ReadonlyArray<string>> }
  /** The game reports who holds each of the mission's three bases now, in one tick. */
  | { readonly as: "holders"; readonly holders: readonly [Holder, Holder, Holder] }
  /** The page has shown this text. */
  | { readonly as: "shows"; readonly text: string }
  /** The game ends the mission and leaves. */
  | { readonly as: "mission-ends" }
  /**
   * Presses the control with this name, in the open dialog when there is one;
   * with `like`, the first control whose name the pattern finds.
   */
  | { readonly as: "press"; readonly name: string; readonly like?: true }
  /** Tab until the keyboard is on one of these, once round the page at most, and then these keys. */
  | {
      readonly as: "keys";
      readonly to: ReadonlyArray<string>;
      readonly keys: ReadonlyArray<string>;
    }
  | { readonly as: "fault"; readonly requests: Requests; readonly link: Link }
  /** `ms` of the tab's own time pass. */
  | { readonly as: "wait"; readonly ms: number }
  /**
   * The same at once, without a tick of the game meanwhile, and the tab has read the session again.
   * It passes for the tab and what it reads only, unless the host was opened with a stack that `moves`.
   */
  | { readonly as: "later"; readonly ms: number }
  /** The clock of the owner's computer goes forward by this much, and no other; the tab has read the session again. */
  | { readonly as: "clock"; readonly ms: number };

export interface Snap {
  readonly look: Look;
  /** What the last `keys` found with Tab, and what the keyboard was on after each of them. */
  readonly walked: ReadonlyArray<string | null>;
  /** Every write the tab sent. */
  readonly writes: ReadonlyArray<Write>;
  /** The running mission's epoch; 0 before the first. */
  readonly epoch: number;
  /**
   * The id of a command each time the game received it or answered it, in that
   * order. All of one tick have one time, and stand by their number.
   */
  readonly commands: ReadonlyArray<string>;
  /** The session as the Commander has it, or `null` before the first mission. */
  readonly summary: Detail["summary"] | null;
  /** The mode that the reply to the game's last tick said; `null` before the first mission. */
  readonly told: Mode | null;
  /** How long ago that tick was, by the stack's time. */
  readonly quietMs: number;
  /** The mission's objectives as the Commander has them. */
  readonly objectives: ReadonlyArray<Objective>;
}

export interface Objective {
  readonly name: string;
  readonly status: Holder;
}

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly tab: Tab;
  epoch: number;
  seat: Seat;
  /** The running mission's last tick, when it was answered, and the mode its reply said. */
  tickId: number;
  tickedAt: number;
  told: Mode | null;
  readonly commands: string[];
  walked: ReadonlyArray<string | null>;
  /** The squads of every company so far. */
  readonly squads: Group[];
  /** The script entries that refuse the general. */
  refusals: ReadonlyArray<number>;
  /** The script entry that writes the debrief. */
  debriefs: ReadonlyArray<number>;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * The tab reads the session every 3 s; a page opens within the same. By the
 * tab's own clock, which a slow machine does not use up (`Tab.readsThrough`).
 */
const SHOWN_WITHIN_MS = 27_000;

const until = async (trial: Trial, what: string, met: (look: Look) => boolean): Promise<Look> => {
  const deadline = (await trial.tab.now()) + SHOWN_WITHIN_MS;
  for (;;) {
    const late = (await trial.tab.now()) > deadline;
    const look = await trial.tab.look();
    if (met(look)) return look;
    if (late) throw new Error(`the tab never showed ${what}: ${look.text}`);
    await sleep(50);
  }
};

/**
 * The page has read what a press made it read, however long the machine takes
 * over it. One that never says so is left to the model's own check.
 */
const read = async (trial: Trial): Promise<void> => {
  const deadline = (await trial.tab.now()) + SHOWN_WITHIN_MS;
  while (/Loading|Reading (older|the) /.test((await trial.tab.look()).text)) {
    if ((await trial.tab.now()) > deadline) return;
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

/** The game's commander seat, with one task to choose: every tick of a native seat carries it. */
const HQ = {
  revision: 0,
  seat: "vacant",
  options: [
    { option_id: "seize:1", kind: "seize", target_id: OBJECTIVES[1].id, label: "Airport Base" },
  ],
};

export const startMission = async (
  trial: Pick<Trial, "stack" | "session" | "epoch">,
  seat: Seat,
): Promise<Mode> => {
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
  const reply = await stack.game("tick", {
    ...full,
    session_id: session,
    snapshot: {
      ...full.snapshot,
      ...(native ? { hq: HQ } : { known_enemies: [contact] }),
    },
  });
  const answer = tickReply(reply);
  if (answer === null) throw new Error(`the first tick answered ${reply.status}`);
  trial.epoch = epoch;
  return answer.commander_status.mode;
};

const numberOf = (id: string): number => Number(id.split("-").at(-1));

/**
 * Ticks once more, and keeps the commands it answers and those of the reply;
 * how many of the reply are new. An order without an answer for 15 s is sent again.
 */
const tick = async (
  trial: Trial,
  groups: ReadonlyArray<Group> | null,
  receipts: ReadonlyArray<Receipt> = [],
  holders: ReadonlyArray<Holder> = [],
): Promise<number> => {
  const { epoch, tickId, stack, session } = trial;
  const delta = deltaTick({
    epoch,
    tickId: tickId + 1,
    sinceTick: tickId,
    receipts,
    objectives: OBJECTIVES.slice(0, holders.length).map((objective, at) => ({
      ...objective,
      status: holders[at] ?? objective.status,
    })),
  });
  const reply = await stack.game("tick", {
    ...(groups !== null
      ? fullTick({ epoch, tickId: tickId + 1, groups, receipts })
      : trial.seat === "native"
        ? { ...delta, changes: { ...delta.changes, hq: HQ } }
        : delta),
    session_id: session,
  });
  const answer = tickReply(reply);
  if (answer === null) throw new Error(`tick ${tickId + 1} answered ${reply.status}`);
  trial.tickId += 1;
  trial.tickedAt = stack.now();
  trial.told = answer.commander_status.mode;
  const sent = answer.commands.map((command) => command.command_id);
  const fresh = sent.filter((id) => !trial.commands.includes(id));
  trial.commands.push(
    ...[...receipts.map((receipt) => receipt.command_id), ...sent].sort(
      (a, b) => numberOf(a) - numberOf(b),
    ),
  );
  return fresh.length;
};

const receiptsOf = (commands: ReadonlyArray<string>): ReadonlyArray<Receipt> =>
  commands.map((command_id) => ({ command_id, status: "accepted" }));

/** As many squads as one tick reply has room for orders. */
const COMPANY = 64;

const company = async (trial: Trial): Promise<void> => {
  trial.squads.push(
    ...Array.from({ length: COMPANY }, (_, at) =>
      group(`g-${trial.epoch}-${trial.tickId}-${at}`, at % 20),
    ),
  );
  let ordered = await tick(trial, trial.squads);
  while (ordered < COMPANY) {
    await sleep(100);
    ordered += await tick(trial, null);
  }
};

type Session = Detail & { readonly objectives: ReadonlyArray<Objective> };

const detailOf = async (trial: Trial): Promise<Session | null> => {
  if (trial.epoch === 0) return null;
  const reply = await trial.stack.operator("GET", `/sessions/${trial.session}/factions/${FACTION}`);
  return reply.status === 200 ? (reply.body as Session) : null;
};

const isSession = (path: string): boolean => path.endsWith(`/factions/${FACTION}`);

const inWarRoom = (look: Look): boolean => look.path.startsWith("/sessions/");

/** The tab has read what its page shows, the session or the list of them, once more than it had. */
const readOn = async (trial: Trial, before: number): Promise<void> => {
  const deadline = (await trial.tab.now()) + SHOWN_WITHIN_MS;
  // The war room's frame reads the list as well.
  const read = inWarRoom(await trial.tab.look())
    ? isSession
    : (path: string): boolean => path === "/api/operator/sessions";
  while (!trial.edge.asked.slice(before).some((asked) => read(asked.path) && !asked.open)) {
    if ((await trial.tab.now()) > deadline) {
      throw new Error("the tab never read the session again");
    }
    await sleep(50);
  }
  await trial.tab.rest();
};

/**
 * The tab opens on `page`; `{session}` is the war room of the trial's
 * session, which then has a mission from the start. `speed`: how many times
 * faster than the wall the tab's clock runs. `commanderVars`: the Commander's
 * tuning variables, and `moves`: a stack whose time can be moved, as for `stavka`.
 */
export const ownerTabHost = (
  page: string,
  speed: number,
  commanderVars: Readonly<Record<string, string>> = {},
  moves = false,
) =>
  host<Trial, Call, boolean, Snap>({
    async open() {
      const stack = await stavka(commanderVars, moves);
      const session = stack.nextSession();
      const path = page.replace("{session}", `/sessions/${session}/${FACTION}`);
      const edge = await Edge.open(stack, session);
      // Its answers say the stack's time, as Cloudflare's do.
      edge.aheadMs = stack.now() - Date.now();
      const tab = await Tab.open(`${edge.origin}${path}`, speed, edge.aheadMs);
      tab.readsThrough(edge);
      const trial: Trial = {
        stack,
        session,
        edge,
        tab,
        epoch: 0,
        seat: "squads",
        tickId: 0,
        tickedAt: 0,
        told: null,
        commands: [],
        walked: [],
        squads: [],
        refusals: [],
        debriefs: [],
      };
      await until(trial, "the shell", (look) => look.text !== "");
      return trial;
    },
    async act(trial, call) {
      const { stack, session, edge } = trial;
      switch (call.as) {
        case "mission":
          trial.told = await startMission(trial, call.seat);
          trial.seat = call.seat;
          trial.tickId = 0;
          trial.tickedAt = stack.now();
          await until(
            trial,
            `mission epoch ${trial.epoch}`,
            (look) => !inWarRoom(look) || look.mission?.includes(`epoch ${trial.epoch},`) === true,
          );
          return true;
        case "grant":
          await accepted(
            "the grant",
            stack.operator("PUT", `/sessions/${session}/factions/${FACTION}/grant`, {
              mission_epoch: trial.epoch,
              request_budget: 100,
              expires_at_ms: stack.now() + (call.lastsMs ?? 3_600_000),
              ...(call.later === true ? { later_missions: true } : {}),
            }),
          );
          if (call.unseen !== true) {
            await until(trial, "the grant", (look) => look.text.includes("/ 100 requests"));
          }
          return true;
        case "revoke":
          await accepted(
            "the revoke",
            stack.operator("DELETE", `/sessions/${session}/factions/${FACTION}/grant`),
          );
          return true;
        case "broken":
          await stack.broken(
            call.broken === null
              ? []
              : [
                  {
                    named: call.broken === "list" ? [LIST_OF_SESSIONS] : [session, FACTION],
                    how: "fails",
                  },
                ],
          );
          return true;
        case "model":
          await stack.clearScript(trial.refusals);
          trial.refusals = call.refuses
            ? await stack.scriptModelCalls([
                {
                  model: TIERS["stavka/commander"].model,
                  times: 0,
                  answer: {
                    status: 401,
                    json: { errors: [{ code: 2009, message: "invalid key" }] },
                  },
                },
              ])
            : [];
          return true;
        case "debrief":
          await stack.clearScript(trial.debriefs);
          trial.debriefs = await stack.scriptModelCalls([
            {
              model: TIERS["stavka/heavy"].model,
              answer: {
                status: 200,
                json: {
                  content: [{ type: "text", text: JSON.stringify({ markdown: call.markdown }) }],
                  stop_reason: "end_turn",
                  usage: { input_tokens: 10, output_tokens: 10 },
                },
              },
            },
          ]);
          return true;
        case "companies":
        case "losses":
        case "accept":
        case "holders":
          if (call.as === "companies") {
            for (let at = 0; at < call.count; at += 1) await company(trial);
          } else if (call.as === "losses") {
            trial.squads.splice(1);
            await tick(trial, trial.squads);
          } else if (call.as === "holders") {
            await tick(trial, null, [], call.holders);
          } else {
            await tick(trial, null, receiptsOf(call.commands));
          }
          await until(trial, `tick ${trial.tickId}`, (look) =>
            look.text.includes(`(tick ${trial.tickId})`),
          );
          return true;
        case "refused": {
          const { tickId } = trial;
          const epoch = call.by === "app" ? trial.epoch : 2_147_483_647;
          const { status } = await stack.game(call.call, {
            ...(call.call === "connect"
              ? connect(epoch)
              : deltaTick({ epoch, tickId: tickId + 1, sinceTick: tickId })),
            session_id: session,
            ...(call.by === "app" ? { unknown_key: 1 } : {}),
          });
          if (status !== 400) throw new Error(`the ${call.call} answered ${status}, not 400`);
          await readOn(trial, edge.asked.length);
          return true;
        }
        case "accept-unseen":
          await trial.tab.visibility(true);
          for (const commands of call.ticks) await tick(trial, null, receiptsOf(commands));
          await trial.tab.visibility(false);
          await until(trial, `tick ${trial.tickId}`, (look) =>
            look.text.includes(`(tick ${trial.tickId})`),
          );
          await settled(trial);
          return true;
        case "shows":
          await until(trial, `"${call.text}"`, (look) => look.text.includes(call.text));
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
          const pressed = await trial.tab.press(call.name, call.like);
          await settled(trial);
          await read(trial);
          return pressed;
        }
        case "keys": {
          const { focus, stops } = await trial.tab.look();
          let at = focus;
          for (let left = stops.length; left >= 0; left -= 1) {
            if (at !== null && call.to.includes(at)) break;
            at = await trial.tab.key("Tab");
          }
          const walked = [at];
          for (const key of call.keys) walked.push(await trial.tab.key(key));
          trial.walked = walked;
          await settled(trial);
          await read(trial);
          return true;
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
          await trial.tab.passes(call.ms);
          return true;
        case "later":
        case "clock": {
          const before = edge.asked.length;
          if (call.as === "later") {
            stack.clock?.forward(call.ms / 1000);
            edge.aheadMs += call.ms;
          }
          await trial.tab.later(call.ms);
          await readOn(trial, before);
          return true;
        }
      }
    },
    async observe(trial) {
      const detail = await detailOf(trial);
      return {
        look: await trial.tab.look(),
        walked: trial.walked,
        writes: [...trial.edge.writes],
        epoch: trial.epoch,
        commands: [...trial.commands],
        summary: detail?.summary ?? null,
        told: trial.told,
        quietMs: trial.stack.now() - trial.tickedAt,
        objectives: detail?.objectives ?? [],
      };
    },
    async close(trial) {
      await trial.tab.close();
      await trial.edge.close();
      await trial.stack.clearScript([...trial.refusals, ...trial.debriefs]);
      await trial.stack.broken([]);
      if (trial.epoch === 0) return;
      // A grant that is left would offer the next trial "Stop all AI".
      await trial.stack.operator("DELETE", `/sessions/${trial.session}/factions/${FACTION}/grant`);
      await trial.stack.game("disconnect", {
        ...disconnect(trial.epoch, "trial_over"),
        session_id: trial.session,
      });
    },
  });
