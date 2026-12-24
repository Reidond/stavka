// Pass 1. `stavka session decisions --follow` (`apps/cli/README.md`,
// "Following") against the built stack: while the game ticks, the owner grants
// and the network between the command and the deployment comes and goes, it
// keeps running and prints every decision the operator API lists, each as it
// last stands, and says on stderr who commands: by the mode, or on a native
// commander seat by who holds it, which the mode does not tell. It ends with
// exit 0 when the mission ends, and only then, and its last notice says ENDED.
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { FACTION, type Stack, stavka } from "../support/stack.ts";
import { Follow, type Link } from "../support/stavka-follow.ts";
import { connect, fullTick, group, type Receipt, tickReply } from "../support/wire.ts";

type Seat = "vacant" | "player";

type Act =
  /** The game connects, with squads or on the native commander seat, and the command starts. */
  | { readonly op: "start"; readonly native: boolean }
  /** The game's next tick, which carries a receipt for every command of the last reply. */
  | { readonly op: "tick" }
  /** A tick with which a player takes the native seat, or leaves it. */
  | { readonly op: "seat"; readonly seat: Seat }
  /** The owner grants one model request, which the general spends on a decision. */
  | { readonly op: "grant" }
  | { readonly op: "link"; readonly link: Link }
  | { readonly op: "end" };

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  follow: Follow | null;
  /** The native seat as the game last reported it, or `null` in a session of squads. */
  hq: { readonly revision: number; readonly seat: Seat } | null;
  next: number;
  receipts: Receipt[];
  ended: boolean;
}

interface Snap {
  readonly exit: number | null;
  /** The last line printed of each decision, by id, or `null` when a line is not one decision. */
  readonly printed: Readonly<Record<string, unknown>> | null;
  /** Lines that say what the line before of the same decision said. */
  readonly repeats: number;
  /** The decisions the operator API lists now, by id. */
  readonly listed: Readonly<Record<string, unknown>>;
  /** Who commands, in the word the last notice on stderr says it with. */
  readonly said: string | null;
  /** The words for who commands now, from the operator API. */
  readonly commands: ReadonlyArray<string>;
  readonly stderr: string;
}

interface Decision {
  readonly id: string;
}

interface Detail {
  readonly summary: {
    readonly mode: "llm" | "rule" | "degraded";
    readonly hq_mode?: boolean;
    readonly mission_ended: boolean;
  };
  readonly hq?: { readonly seat: Seat };
  /** The mode the reply to the game's last tick said, by which the game goes until the next. */
  readonly told_mode?: "llm" | "rule" | "degraded";
  readonly decisions: ReadonlyArray<Decision>;
}

const MISSION = 1;

const path = (trial: Pick<Trial, "session">): string =>
  `/sessions/${trial.session}/factions/${FACTION}`;

const tick = async (trial: Trial): Promise<void> => {
  const { hq } = trial;
  const body = fullTick({
    epoch: MISSION,
    tickId: trial.next,
    groups: hq === null ? [group("g-alpha"), group("g-bravo", 1)] : [],
    receipts: trial.receipts,
  });
  const snapshot = hq === null ? body.snapshot : { ...body.snapshot, hq: { ...hq, options: [] } };
  trial.next += 1;
  const reply = await trial.stack.game("tick", { ...body, snapshot, session_id: trial.session });
  if (reply.status !== 200) throw new Error(`a tick was refused: ${JSON.stringify(reply.body)}`);
  trial.receipts = (tickReply(reply)?.commands ?? []).map((command) => ({
    command_id: command.command_id,
    status: "accepted",
  }));
};

/** The words of `apps/cli/README.md`, "Following", for who commands. */
const wordsOf = ({ summary, hq, told_mode }: Detail): ReadonlyArray<string> => {
  if (summary.mission_ended) return ["ENDED"];
  if (summary.hq_mode !== true) {
    return [{ llm: "AI", rule: "RULES", degraded: "DEGRADED" }[summary.mode]];
  }
  if (hq?.seat === "player") return ["PLAYER"];
  if (summary.mode !== "llm") return ["GAME AI", "WAITING"];
  return [told_mode === "rule" ? "WAITING" : "AI"];
};

/** The notices among the lines of stderr that say who commands; others are about the network. */
const lastSaid = (stderr: string, session: string): string | null => {
  const said = [...stderr.matchAll(/"note":"([^ "]+) \/ [^:"]+: ([A-Z ]+),/g)];
  return said.filter((match) => match[1] === session).at(-1)?.[2] ?? null;
};

const byId = (decisions: ReadonlyArray<Decision>): Readonly<Record<string, unknown>> =>
  Object.fromEntries(decisions.map((decision) => [decision.id, decision]));

const observe = async (trial: Trial): Promise<Snap> => {
  if (trial.follow === null) {
    return {
      exit: null,
      printed: {},
      repeats: 0,
      listed: {},
      said: null,
      commands: [],
      stderr: "",
    };
  }
  const detail = (await trial.stack.operator("GET", path(trial))).body as Detail;
  const { exit, stdout, stderr } = trial.follow;
  let printed: Record<string, unknown> | null = {};
  let repeats = 0;
  for (const line of stdout.split("\n").slice(0, -1)) {
    try {
      const decision = JSON.parse(line) as Decision;
      if (JSON.stringify(printed[decision.id]) === JSON.stringify(decision)) repeats += 1;
      printed[decision.id] = decision;
    } catch {
      printed = null;
      break;
    }
  }
  return {
    exit,
    printed,
    repeats,
    listed: byId(detail.decisions),
    said: lastSaid(stderr, trial.session),
    commands: wordsOf(detail),
    stderr,
  };
};

const saysWhoCommands = (snap: Snap): boolean =>
  snap.said !== null && snap.commands.includes(snap.said);

const same = (snap: Snap): boolean =>
  snap.printed !== null &&
  saysWhoCommands(snap) &&
  Object.keys(snap.listed).length === Object.keys(snap.printed).length &&
  Object.entries(snap.listed).every(
    ([id, decision]) => JSON.stringify(decision) === JSON.stringify(snap.printed?.[id]),
  );

/** After the mission's end there is one thing to wait for: the command's own end. */
const settle = async (trial: Trial): Promise<void> => {
  await trial.follow?.settle(async () => !trial.ended && same(await observe(trial)));
};

const decisions = host<Trial, Act, null, Snap>({
  async open() {
    const stack = await stavka({
      GENERAL_INTERVAL_SECONDS: "0.1",
      GENERAL_MAX_SILENCE_SECONDS: "0.1",
    });
    return {
      stack,
      session: stack.nextSession(),
      follow: null,
      hq: null,
      next: 0,
      receipts: [],
      ended: false,
    };
  },
  async act(trial, action) {
    switch (action.op) {
      case "start": {
        const { stack, session } = trial;
        const native = action.native ? { hq_mode: true } : {};
        await stack.game("connect", { ...connect(MISSION), ...native, session_id: session });
        if (action.native) trial.hq = { revision: 0, seat: "vacant" };
        await tick(trial);
        const words = ["session", "decisions", session, FACTION, "--follow", "--json"];
        trial.follow = await Follow.start(stack, words);
        break;
      }
      case "seat":
        trial.hq = { revision: (trial.hq?.revision ?? 0) + 1, seat: action.seat };
        await tick(trial);
        break;
      case "tick":
        await tick(trial);
        break;
      case "grant":
        await trial.stack.operator("PUT", `${path(trial)}/grant`, {
          mission_epoch: MISSION,
          request_budget: 1,
          expires_at_ms: Date.now() + 600_000,
        });
        break;
      case "link":
        trial.follow?.setLink(action.link);
        break;
      case "end":
        await trial.stack.operator("POST", `${path(trial)}/end`, { mission_epoch: MISSION });
        trial.ended = true;
    }
    return null;
  },
  settle,
  observe,
  async close(trial) {
    await trial.follow?.close();
  },
});

/** What the test did; the command cannot say. */
interface State {
  /** `null` before the game has connected. */
  native: boolean | null;
  seat: Seat;
  link: Link;
  ended: boolean;
}

export default test<Act, State, { decisions: typeof decisions }>({
  id: "cli-follow-decisions",
  maxSteps: 8,
  hosts: { decisions },
  state: () => ({ native: null, seat: "vacant", link: "up", ended: false }),
  choices(w): Choice<Act>[] {
    const { native, seat, link, ended } = w.state;
    if (native === null) {
      return [
        choice<Act>({ op: "start", native: false }),
        choice<Act>({ op: "start", native: true }),
      ];
    }
    const mend = choice<Act>({ op: "link", link: "up" }, 3);
    if (ended) return link === "up" ? [] : [mend];
    return [
      choice<Act>({ op: "tick" }, 2),
      choice<Act>({ op: "grant" }, 2),
      ...(native
        ? [choice<Act>({ op: "seat", seat: seat === "vacant" ? "player" : "vacant" }, 3)]
        : []),
      ...(link === "up"
        ? [
            choice<Act>({ op: "link", link: "reset" }),
            choice<Act>({ op: "link", link: "bad-gateway" }),
          ]
        : [mend]),
      choice<Act>({ op: "end" }),
    ];
  },
  act(w, action) {
    if (action.op === "start") w.state.native = action.native;
    if (action.op === "seat") w.state.seat = action.seat;
    if (action.op === "link") w.state.link = action.link;
    if (action.op === "end") w.state.ended = true;
    w.hosts.decisions.send(action);
  },
  check(w) {
    if (w.state.native === null) return;
    const { exit, printed, repeats, listed, said, commands, stderr } = w.snapshots.decisions;
    if (w.state.link === "up" && w.state.ended) {
      assert(exit === 0, "ends-with-the-mission", `exit ${String(exit)}: ${stderr.slice(-300)}`);
    } else {
      assert(exit === null, "keeps-following", `exit ${String(exit)}: ${stderr.slice(-300)}`);
    }
    assert(printed !== null, "one-decision-per-line", "a line on stdout is not JSON");
    expect(repeats, "prints-changes-only").toEqual(0);
    if (w.state.link !== "up") return;
    expect(printed, "prints-every-decision").toEqual(listed);
    assert(
      said !== null && commands.includes(said),
      "says-who-commands",
      `the last notice says ${String(said)}; the operator API ${commands.join(" or ")}`,
    );
  },
});
