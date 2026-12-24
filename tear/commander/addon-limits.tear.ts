// Pass 1. The bodies the shipped addon can write at its own limits
// (`mods/Stavka`: `StavkaSnapshot.c`, `StavkaHq.c`, `StavkaTerrain.c`), in its
// own hand: every list empty, with one entry or as long as it lets it be,
// every text of 128 bytes, in either kind of session. Once a reply has asked
// for them (`report_hq_facts`), the seat's bodies also carry what the game
// says of each base and of the win, the squads and the supplies, from nothing
// to the most a number of the game holds. A body answered with a 4xx stops
// its bridge for the rest of the match.
//
// - a-body-of-the-addon-is-taken: every one is answered 200.
// - the-addon-reads-the-answer: its reader takes the reply and every order in it.
// - the-owner-sees-the-session: whatever its names are, the operator API shows it.
import { assert, choice, type Choice, g, generated, host, test } from "@anomaly/tear/mbt";

import { connectUnread, decimal, list, place, quote, tickUnread } from "../support/addon.ts";
import { FACTION, type HttpReply, type Stack, stavka } from "../support/stack.ts";
import { type Cell, contentHash } from "./map.ts";

/** `StavkaConfig.MAX_GROUPS_CEILING`, and the limits of `StavkaGroups.c`, `StavkaHq.c`. */
const GROUPS = 20;
const OBJECTIVES = 128;
const KEPT = 256;
const LISTED = 32;
const ENDED = 16;

/**
 * What a text of 128 bytes is made of: names of bases come translated from the
 * game and from mods, labels are cut from them.
 */
const TEXTS = {
  ascii: (lead: string) => lead.padEnd(128, "a"),
  /** Two bytes each; the last one's second is 0x85, a control of some one-byte code pages. */
  letters: (lead: string) => lead.padEnd(lead.length + Math.floor((128 - lead.length) / 2), "х"),
  /** Everything a JSON string can carry unescaped or not, and what markup is made of. */
  escapes: (lead: string) => lead.padEnd(128, '"\\/<%#\u007f>'),
  /** A translation or a cut can leave a space there that the game's own trim does not take off. */
  "a wide space last": (lead: string) => `${lead.padEnd(126, "a")}\u00a0`,
} as const;
type Texts = keyof typeof TEXTS;

/** How long each list is: nothing, one entry, or the most the addon keeps. */
type Load = "none" | "one" | "most";
const LOADS: ReadonlyArray<Load> = ["none", "one", "most"];

type Act =
  | { readonly op: "connect"; readonly seat: boolean; readonly texts: Texts }
  | { readonly op: "map"; readonly most: boolean }
  | {
      readonly op: "tick";
      readonly whole: boolean;
      readonly texts: Texts;
      /** Whether everything of the last tick is gone and what is there is new. */
      readonly renew: boolean;
      /** Squads or tasks, and contacts or tasks that ended. */
      readonly own: Load;
      readonly seen: Load;
      /** Objectives or options, and receipts and events. */
      readonly places: Load;
      readonly news: Load;
    }
  | { readonly op: "end"; readonly winner: "BLUFOR" | "OPFOR" | null };

type Tick = Extract<Act, { op: "tick" }>;

/** What is in the world of a tick, by id. */
interface World {
  readonly squads: ReadonlyArray<string>;
  readonly objectives: ReadonlyArray<string>;
  readonly contacts: ReadonlyArray<string>;
}

interface Trial {
  readonly stack: Stack;
  readonly session: string;
  epoch: number;
  seat: boolean;
  /** `config.missionId` and `config.mapName`. */
  mission: string;
  next: number;
  /** The last tick answered with 200 and what it said; `null` when a full one must come. */
  acked: { readonly tick: number; readonly world: World } | null;
  generation: number;
  events: number;
  revision: number;
  /** `StavkaHq.signature`: the seat and options of the revision. */
  options: string;
  /** A reply of this game process asked for the seat's facts (`StavkaHq.reportFacts`). */
  facts: boolean;
}

interface Answered {
  readonly path: string;
  readonly tick: number | null;
  readonly length: number;
  readonly answer: HttpReply;
}

const count = (load: Load, most: number): number =>
  load === "most" ? most : load === "one" ? 1 : 0;

const range = (length: number): ReadonlyArray<number> => Array.from({ length }, (_, at) => at);

/** An id of 128 bytes; every one the addon makes is ASCII. */
const id = (kind: string, generation: number, at: number): string =>
  `${kind}-${generation}-${at}-`.padEnd(128, "x");

const identity = (trial: Trial): string =>
  `"protocol_version":1,"session_id":${quote(trial.session)},"faction":${quote(FACTION)},"mission_epoch":${trial.epoch}`;

const connectText = (trial: Trial): string =>
  `{${identity(trial)},"mission_id":${quote(trial.mission)},"map_name":"Everon","doctrine":"balanced"` +
  `${trial.seat ? ',"hq_mode":true,"hq_squads":true,"hq_construction":true' : ""}}`;

const mapText = (trial: Trial, most: boolean): string => {
  const name = most ? 'M"\\'.padEnd(128, "~") : "M";
  const side = most ? 64 : 1;
  const terrain = range(side * side).map((at): Cell => ({
    grid: [at % side, Math.floor(at / side)],
    type: at % 3 === 0 ? "water" : "field",
    cover: "none",
    elevation: -(at % 205),
    slope_degrees: at % 91,
    traversable: at % 3 !== 0,
  }));
  const cells = terrain.map(
    (cell) =>
      `{"grid":[${cell.grid.join(",")}],"type":${quote(cell.type)},"cover":"none","elevation":${cell.elevation},` +
      `"slope_degrees":${cell.slope_degrees},"traversable":${cell.traversable}}`,
  );
  return (
    `{${identity(trial)},"mission_id":${quote(trial.mission)},"briefing":{"map_name":${quote(name)},"grid_size":${side},` +
    `"grid_width":${side},"grid_height":${side},"grid_resolution_meters":2000,"source":"arma_extracted","classification_version":1,` +
    `"content_hash":${quote(contentHash(name, [side, side, 2000], terrain))},"terrain_grid":${list(cells)},"key_features":[]}}`
  );
};

const missionText = (trial: Trial, outcome: string): string =>
  `{"id":${quote(trial.mission)},"epoch":${trial.epoch},"name":${quote(trial.mission)},"map":"Everon","time_elapsed_seconds":${decimal(trial.next * 2)},` +
  `"player_count":{"friendly":0,"enemy":0}${outcome}}`;

const STATUSES = ["initializing", "idle", "moving", "engaged", "defending", "patrolling"] as const;
const OWNERS = ["friendly", "enemy", "neutral", "contested"] as const;
const TYPES = ["infantry", "vehicle", "unknown"] as const;
const EDGE = 1_000_000;

const squadText = (squad: string, at: number, texts: Texts): string =>
  `{"id":${quote(squad)},"faction":${quote(FACTION)},"template":${quote(TEXTS[texts](`${at} `))},"position":${place([EDGE, -EDGE, -0.0004])},` +
  `"strength":{"current":${at % 7},"max":6},"behavior":"native","status":${quote(STATUSES[at % 6] ?? "idle")}${at % 5 === 4 ? ',"controllable":false' : ""}}`;

/** The most an `int` of the game holds. */
const MOST = 2_147_483_647;

/**
 * `StavkaObjectiveState.ToJson` for an addon that was asked: whether the base
 * counts for the win, and how far its radio passes the signal on. A base the
 * faction's map does not show says no range, one that relays none says 1.
 */
const baseFacts = (at: number): string =>
  `,"control_point":${at % 2 === 0}${at % 3 === 0 ? "" : `,"radio_range_meters":${decimal(at % 3 === 1 ? 1 : EDGE)}`}`;

/** `facts`: the tick's number once the addon was asked for them, so that one base says each in turn. */
const objectiveText = (objective: string, at: number, texts: Texts, facts: number | null): string =>
  `{"id":${quote(objective)},"name":${quote(TEXTS[texts](`${at} `))},"position":${place([at * 90, 1.5, 6400])},"status":${quote(OWNERS[at % 4] ?? "")},` +
  `"capture_progress":${decimal(at % 4 === 0 ? 1 : 0)}${at % 4 === 1 ? `,"capturable":${at % 8 === 1}` : ""}${facts === null ? "" : baseFacts(at + facts)}}`;

const contactText = (contact: string, at: number, reporter: string): string =>
  `{"id":${quote(contact)},"reported_by":${quote(reporter)},"type":${quote(TYPES[at % 3] ?? "")},"estimated_count":1,"last_known_position":${place([at, 0, at])},` +
  `"confidence":"${at > 15 ? "stale" : "confirmed"}","age_seconds":${decimal(at)}}`;

/** The first tick that carries the facts has the most of each, the next one of each, the third none. */
const FACTS: ReadonlyArray<Load> = ["most", "one", "none"];

/**
 * `StavkaHq.VictoryJson` and `StavkaHqSquads.FactsJson`: the win rule with the
 * timer only while it runs, the squads, and the supplies only when the catalog
 * prices a squad.
 */
const seatFacts = (tick: number): string => {
  const load = FACTS[(tick + 2) % 3] ?? "none";
  const whole = count(load, MOST);
  const seconds = decimal(count(load, EDGE));
  return (
    `,"victory":{"needed":${whole},"total":${whole},"hold_seconds":${seconds},"held":${whole}${load === "none" ? "" : `,"seconds_left":${seconds}`}}` +
    `,"squads":{"total":${whole},"free":${whole}}` +
    `${load === "none" ? "" : `,"supplies":{"available":${whole},"kept":${whole},"squad_price":${whole}}`}`
  );
};

/** `StavkaHq.ToJson`, with what the construction part adds. */
const seatText = (trial: Trial, action: Tick): string => {
  const { generation } = trial;
  const label = (at: number) => quote(TEXTS[action.texts](`Seize ${at} `));
  const options = list(
    range(count(action.places, LISTED)).map((at) =>
      at % 2 === 0
        ? `{"option_id":${quote(id("seize:", generation, at))},"kind":"seize","target_id":${quote(id("base", 0, at))},"label":${label(at)},"squads":"can_capture"}`
        : `{"option_id":${quote(id("establish:", generation, at))},"kind":"establish","label":${label(at)},"position":[-0,204,12800],"target_id":${quote(id("base", 0, at))}}`,
    ),
  );
  if (options !== trial.options) trial.revision += 1;
  trial.options = options;
  const tasks = range(count(action.own, LISTED)).map((at) =>
    at % 2 === 0
      ? `{"task_id":${quote(id("Seize", generation, at))},"kind":"seize","target_id":${quote(id("base", 0, at))},"state":"created","squads":"cannot_capture","activity":{"groups":0,"members_alive":0}}`
      : `{"task_id":${quote(id("Establish", generation, at))},"kind":"establish","state":"assigned","activity":{"groups":20,"members_alive":128,"stage":"awaiting_capacity",` +
        `"supplies":{"delivered":0,"required":100000},"vehicles":1,"build":{"value":0,"required":100000}}}`,
  );
  const ended = range(count(action.seen, ENDED)).map(
    (at) =>
      `{"task_id":${quote(id("Ended", generation, at))},"kind":"seize","target_id":${quote(id("base", 0, at))},"outcome":"cancelled"` +
      `${at % 2 === 0 ? `,"reason":${quote(TEXTS[action.texts]("Stavka cancelled it: "))}` : ""}}`,
  );
  return (
    `,"hq":{"revision":${trial.revision},"seat":"vacant","options":${options},"tasks":${list(tasks)}` +
    `${ended.length === 0 ? "" : `,"ended_tasks":${list(ended)}`}${trial.facts ? seatFacts(trial.next) : ""}}`
  );
};

/** `StavkaSnapshot.Build`. */
const tickText = (trial: Trial, action: Tick, outcome = ""): { text: string; world: World } => {
  if (action.renew) trial.generation += 1;
  const { generation, seat, next, acked } = trial;
  const ids = (kind: string, load: Load, most: number) =>
    range(count(load, most)).map((at) => id(kind, generation, at));
  const world: World = {
    squads: seat ? [] : ids("g", action.own, GROUPS),
    objectives: ids("base", action.places, OBJECTIVES),
    contacts: seat ? [] : ids("contact", action.seen, KEPT),
  };
  const squads = world.squads.map((squad, at) => squadText(squad, at, action.texts));
  const objectives = world.objectives.map((one, at) =>
    objectiveText(one, at, action.texts, trial.facts ? next : null),
  );
  const contacts = world.contacts.map((one, at) =>
    contactText(one, at, id("g", generation, at % GROUPS)),
  );
  const receipts = range(count(action.news, KEPT)).map(
    (at) =>
      `{"command_id":"c${trial.epoch}-${900_000 + next * KEPT + at}","status":"${at % 2 === 0 ? "failed" : "completed"}"` +
      `${at % 3 === 0 ? "" : `,"reason":${quote(TEXTS[action.texts](""))}`}}`,
  );
  const events = seat
    ? []
    : range(count(action.news, KEPT)).map((at) => {
        trial.events += 1;
        return (
          `{"id":${quote(`${trial.session}:${trial.epoch}:${trial.events}`)},"type":"casualty","timestamp":1796926017,"significance":"notable",` +
          `"group_id":${quote(id("g", generation, at % GROUPS))},"position":${place([at, 0, -at])}}`
        );
      });
  const head =
    `{${identity(trial)},"tick_id":${next},"timestamp":${1_796_926_017 + next * 2},"full_snapshot_interval":12,"sergeant_reports":[],` +
    `"events":${list(events)},"command_results":${list(receipts)}`;
  const tail =
    `"resources":{"manpower":10000,"vehicle_pool":0,"reinforcement_cooldown_seconds":0,"max_active_units":20}` +
    `${seat ? seatText(trial, action) : ""}}}`;
  const mission = missionText(trial, outcome);
  if (action.whole || acked === null) {
    return {
      world,
      text:
        `${head},"type":"full","snapshot":{"mission":${mission},"objectives":${list(objectives)},"friendly_groups":${list(squads)},` +
        `"known_enemies":${list(contacts)},${tail}`,
    };
  }
  const before = acked.world;
  const gone = (now: ReadonlyArray<string>, then: ReadonlyArray<string>) =>
    list(then.filter((one) => !now.includes(one)).map(quote));
  const moved = world.squads
    .filter((squad) => before.squads.includes(squad))
    .map((squad, at) => `{"id":${quote(squad)},"position":${place([at, 0, -at])}}`);
  return {
    world,
    text:
      `${head},"type":"delta","since_tick":${acked.tick},"changes":{"mission":${mission},` +
      `"groups_upserted":${list(squads.filter((_, at) => !before.squads.includes(world.squads[at] ?? "")))},"groups_moved":${list(moved)},` +
      `"groups_destroyed":${gone(world.squads, before.squads)},"objectives_upserted":${list(objectives)},` +
      `"objectives_removed":${gone(world.objectives, before.objectives)},"known_enemies_upserted":${list(contacts)},` +
      `"known_enemies_expired":${gone(world.contacts, before.contacts)},${tail}`,
  };
};

const post = async (trial: Trial, call: string, text: string): Promise<Answered> => {
  const answer = await trial.stack.request("POST", `/api/${call}`, {
    identity: "service",
    bearer: "game",
    contentType: "application/x-www-form-urlencoded",
    body: text,
  });
  return {
    path: call,
    tick: call === "tick" ? trial.next : null,
    length: Buffer.byteLength(text, "utf8"),
    answer,
  };
};

const postTick = async (trial: Trial, action: Tick, outcome = ""): Promise<Answered> => {
  const { text, world } = tickText(trial, action, outcome);
  const answered = await post(trial, "tick", text);
  if (answered.answer.status === 200) {
    const { request_full_snapshot: again, config_updates: asked } = answered.answer.body as {
      request_full_snapshot?: unknown;
      config_updates?: { readonly report_hq_facts?: unknown };
    };
    trial.acked = again === true ? null : { tick: trial.next, world };
    trial.next += 1;
    if (asked?.report_hq_facts === true) trial.facts = true;
  }
  return answered;
};

const QUIET: Tick = {
  op: "tick",
  whole: false,
  texts: "ascii",
  renew: false,
  own: "one",
  seen: "none",
  places: "one",
  news: "none",
};

/** The status of the owner's list of sessions and of the trial's own page. */
type Shown = readonly [number, number] | null;

const engine = host<Trial, Act, ReadonlyArray<Answered>, Shown>({
  async open() {
    const stack = await stavka({ RULE_INTERVAL_SECONDS: "0.1" });
    return {
      stack,
      session: stack.nextSession(),
      epoch: 0,
      seat: false,
      mission: "",
      next: 0,
      acked: null,
      generation: 0,
      events: 0,
      revision: 0,
      options: "",
      facts: false,
    };
  },
  async act(trial, action) {
    if (action.op === "connect") {
      // The next match of the server: another game process, another epoch.
      Object.assign(trial, {
        epoch: trial.epoch + 1,
        next: 0,
        acked: null,
        revision: 0,
        options: "",
        facts: false,
      });
      trial.seat = action.seat;
      trial.mission = TEXTS[action.texts]("mission ");
      return [await post(trial, "connect", connectText(trial))];
    }
    if (action.op === "map") return [await post(trial, "map", mapText(trial, action.most))];
    if (action.op === "tick") return [await postTick(trial, action)];
    const { winner } = action;
    const own = winner === null ? "none" : winner === FACTION ? "won" : "lost";
    const outcome = `,"outcome":{"winner_factions":${list(winner === null ? [] : [quote(winner)])},"end_reason":"FACTION_VICTORY_SCORE","own_result":"${own}"}`;
    return [
      await postTick(trial, QUIET, outcome),
      await post(trial, "disconnect", `{${identity(trial)},"reason":"mission_ended"${outcome}}`),
    ];
  },
  settle: async () => {},
  async observe({ stack, session, epoch }) {
    if (epoch === 0) return null;
    const [all, own] = await Promise.all([
      stack.operator("GET", "/sessions"),
      stack.operator("GET", `/sessions/${session}/factions/${FACTION}`),
    ]);
    return [all.status, own.status];
  },
});

const load = g.element(LOADS);
const texts = g.element(Object.keys(TEXTS) as Texts[]);

const connects = generated<Act>(
  "connect",
  g.object({ op: "connect" as const, seat: g.bool(), texts }) as never,
);
const ticks = generated<Act>(
  "tick",
  g.object({
    op: "tick" as const,
    whole: g.bool(),
    texts,
    renew: g.bool(),
    own: load,
    seen: load,
    places: load,
    news: load,
  }) as never,
);

export default test<Act, { stage: "off" | "on" | "over" }, { engine: typeof engine }>({
  id: "commander-addon-limits",
  maxSteps: 10,
  hosts: { engine },
  state: () => ({ stage: "off" }),
  choices({ state }): Choice<Act>[] {
    if (state.stage !== "on") return [connects];
    return [
      ticks,
      ticks,
      choice<Act>({ op: "map", most: true }),
      choice<Act>({ op: "map", most: false }),
      choice<Act>({ op: "end", winner: "OPFOR" }),
      choice<Act>({ op: "end", winner: "BLUFOR" }),
      choice<Act>({ op: "end", winner: null }),
    ];
  },
  act({ state, hosts }, action) {
    if (action.op === "connect") state.stage = "on";
    if (action.op === "end") state.stage = "over";
    hosts.engine.send(action);
  },
  reply(_w, sent, raw) {
    for (const { path, tick, length, answer } of raw as ReadonlyArray<Answered>) {
      const what = `${path} of ${length} bytes, ${JSON.stringify(sent.action)},`;
      const said = JSON.stringify(answer.body).slice(0, 400);
      assert(length <= 900_000, "the-addon-would-send-it", `${what} is over its limit`);
      assert(
        answer.status === 200,
        "a-body-of-the-addon-is-taken",
        `${what} was answered ${answer.status} ${said}`,
      );
      const unread =
        path === "connect"
          ? connectUnread(answer.body)
          : tick === null
            ? null
            : tickUnread(answer.body, tick);
      assert(
        unread === null,
        "the-addon-reads-the-answer",
        `the addon cannot read ${unread} of the answer to ${what} ${said}`,
      );
    }
  },
  check(w) {
    const shown = w.snapshots.engine as Shown;
    assert(
      shown === null || shown.every((status) => status === 200),
      "the-owner-sees-the-session",
      `the operator API answered ${JSON.stringify(shown)}`,
    );
  },
});
