// A Tear host over the list of sessions while a match with two sides plays,
// each side with a card of its own under one session id: the built client in the tab of
// `../../support/war-room.ts` and the `stavka` command, both over the built
// Workers. The stack's time is moved, because a game that ticks puts its row
// into the list every 10 s. One trial is one match and one tab.
import { host } from "@anomaly/tear/mbt";

import { accepted } from "../../support/owner-tab.ts";
import { type Stack, stavka } from "../../support/stack.ts";
import { Follow } from "../../support/stavka-follow.ts";
import { Edge, type Look, settled, Tab } from "../../support/war-room.ts";
import { connect, deltaTick, disconnect, fullTick } from "../../support/wire.ts";

export const SIDES = ["BLUFOR", "OPFOR"] as const;

export type Side = (typeof SIDES)[number];

export type Call =
  /** Both games tick, more than ten seconds after they last did, this side's last. */
  | { readonly as: "ticks"; readonly last: Side }
  /** This side's game is refused, which its card then says; the next accepted tick ends that. */
  | { readonly as: "refused"; readonly side: Side }
  /** The owner asks for the list with `stavka sessions list` as well. */
  | { readonly as: "command" };

export interface Snap {
  readonly look: Look;
  /** The sides in the order in which the page shows their cards, and showed them when it was opened. */
  readonly cards: ReadonlyArray<string>;
  readonly opened: ReadonlyArray<string>;
  /** The same of what the last `command` printed, `null` before the first. */
  readonly printed: ReadonlyArray<string> | null;
}

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly edge: Edge;
  readonly tab: Tab;
  tickId: number;
  opened: ReadonlyArray<string>;
  printed: ReadonlyArray<string> | null;
}

const EPOCH = 1;
/** A session publishes its row every 10 s while it ticks (`packages/commander-api/README.md`). */
const APART_SECONDS = 11;
/** The page reads the list every 5 s of its own clock, which runs this much faster than the wall. */
const SPEED = 5;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * The sides of the session's cards, in their order; a card says its side, then
 * its session. The page's text has nothing between one element and the next.
 */
const sidesIn = (text: string, session: string): ReadonlyArray<string> => {
  const named = new RegExp(`(${SIDES.join("|")})|${session}(?!\\d)`, "g");
  const found: string[] = [];
  let side: string | undefined;
  for (const match of text.matchAll(named)) {
    if (match[1] === undefined && side !== undefined) found.push(side);
    side = match[1];
  }
  return found;
};

/** The page has read the list once more and shows it. */
const readOn = async ({ edge, tab }: Trial): Promise<void> => {
  const before = edge.asked.length;
  while (
    !edge.asked
      .slice(before)
      .some((asked) => asked.path === "/api/operator/sessions" && !asked.open)
  ) {
    await sleep(20);
  }
  await settled({ edge, tab });
};

export const twoSidesHost = () =>
  host<Trial, Call, void, Snap>({
    async open() {
      const stack = await stavka({}, true);
      const session = stack.nextSession();
      for (const faction of SIDES) {
        const side = { session_id: session, faction };
        await accepted("connect", stack.game("connect", { ...connect(EPOCH), ...side }));
        await accepted(
          "the first tick",
          stack.game("tick", { ...fullTick({ epoch: EPOCH, tickId: 0, groups: [] }), ...side }),
        );
      }
      const edge = await Edge.open(stack, session);
      const tab = await Tab.open(`${edge.origin}/`, SPEED, stack.now() - Date.now());
      tab.readsThrough(edge);
      const trial: Trial = {
        stack,
        session,
        edge,
        tab,
        tickId: 0,
        opened: [],
        printed: null,
      };
      await readOn(trial);
      trial.opened = sidesIn((await tab.look()).text, session);
      return trial;
    },
    async act(trial, call) {
      const { stack, session } = trial;
      if (call.as === "command") {
        const command = await Follow.start(stack, ["sessions", "list"]);
        while (command.exit === null) await sleep(20);
        await command.close();
        if (command.exit !== 0) throw new Error(`the command failed: ${command.stderr}`);
        // A row of its table begins with the session and the side.
        trial.printed = command.stdout.split("\n").flatMap((line) => {
          const [id, faction] = line.trim().split(/\s+/);
          return id === session && SIDES.some((side) => side === faction) ? [faction!] : [];
        });
        return;
      }
      if (call.as === "ticks") {
        stack.clock!.forward(APART_SECONDS);
        // The edge's answers say the stack's time, as Cloudflare's do.
        trial.edge.aheadMs = stack.now() - Date.now();
        trial.tickId += 1;
        const { tickId } = trial;
        const tick = deltaTick({ epoch: EPOCH, tickId, sinceTick: tickId - 1 });
        for (const faction of [...SIDES.filter((side) => side !== call.last), call.last]) {
          const body = { ...tick, session_id: session, faction };
          await accepted(`tick ${tickId}`, stack.game("tick", body));
        }
      } else {
        const { status } = await stack.game("connect", {
          ...connect(EPOCH),
          session_id: session,
          faction: call.side,
          unknown_key: 1,
        });
        if (status !== 400) throw new Error(`the refused connect answered ${status}`);
      }
      await readOn(trial);
    },
    async observe(trial) {
      const look = await trial.tab.look();
      const { opened, printed } = trial;
      return { look, cards: sidesIn(look.text, trial.session), opened, printed };
    },
    async close(trial) {
      const { stack, session } = trial;
      await trial.tab.close();
      await trial.edge.close();
      for (const faction of SIDES) {
        await stack.game("disconnect", {
          ...disconnect(EPOCH, "trial_over"),
          session_id: session,
          faction,
        });
      }
    },
  });
