// A Tear host over the operator's pages with all that stands behind them: the
// tab and the edge of `war-room.ts` in front of the built Workers, a game
// session, the provider's answers at the Workers AI boundary and, once the
// Host page is opened, the built host agent over the stand-in Podman of
// `../host-agent/support`, where the app's `HOST_AGENT` binding leads. What a
// page shows and is refused comes from there; the edge answers nothing itself.
// One trial is one tab.
//
// No wait here is judged by the wall clock: a page has shown an answer once
// its own event loop has turned some times with nothing left to answer.
import { host } from "@anomaly/tear/mbt";

import { Agent, type AgentOptions } from "../host-agent/support/agent.ts";
import { type Game, SERVER } from "../host-agent/support/fake-podman.ts";
import { accepted, startMission } from "./owner-tab.ts";
import { FACTION, type Stack, stavka, type TIERS } from "./stack.ts";
import { Follow } from "./stavka-follow.ts";
import { Tunnel } from "./tunnel.ts";
import { Edge, type Look, settled, Tab } from "./war-room.ts";
import { disconnect } from "./wire.ts";

export type Tier = keyof typeof TIERS;

/** The link that leads to each page: the shell's, and the live session's on the session list. */
const LINKS = { models: "Models", host: "Host", session: "Open war room" };

export type Call =
  /** The owner goes to a page, over the session list, so that it opens anew. */
  | { readonly as: "open"; readonly page: keyof typeof LINKS }
  /**
   * Presses the control with this name, in the open dialog when there is one; with `begins` the
   * first one whose name begins with it.
   */
  | { readonly as: "press"; readonly name: string; readonly begins?: true }
  /** Types over the `nth` field with this name. */
  | { readonly as: "fill"; readonly name: string; readonly nth: number; readonly value: string }
  /** Days pass for the tab alone, whose clock says noon of the day it was opened on. */
  | { readonly as: "days"; readonly days: number }
  /** A mission starts: the first one, or the next epoch over the running one. */
  | { readonly as: "mission" }
  /** The provider refuses every call to this model, or none any more. */
  | { readonly as: "refuse"; readonly model: string | null }
  /** The Commander makes a model call, for which the provider reports these input tokens. */
  | { readonly as: "spend"; readonly tier: Tier; readonly tokens: number }
  /**
   * The first tier's Probe button is pressed; the provider reports these input
   * tokens, unless the service restarts while it works on them.
   */
  | { readonly as: "probe"; readonly tokens: number; readonly restart: boolean }
  /** Another caller of the host agent begins to restart the game server, or is done with it. */
  | { readonly as: "server-taken"; readonly taken: boolean }
  /** What the game server's next processes do, or those that run this build. */
  | { readonly as: "game"; readonly game: Game; readonly build?: string }
  /** The game server writes these lines to its log. */
  | { readonly as: "server-writes"; readonly lines: ReadonlyArray<string> }
  /** The install under way ends, and the page has read that, if it still reads. */
  | { readonly as: "install-ends" }
  /** The owner asks for an install without the page: the operator API, or the `stavka` CLI. */
  | { readonly as: "operator"; readonly path: string; readonly body: unknown }
  | { readonly as: "stavka"; readonly args: ReadonlyArray<string> };

/** What the operator API answered (its status), or a `stavka` command said (its exit code). */
export interface Answered {
  readonly status: number;
  readonly said: string;
}

export interface Pressed {
  /** Whether the control was there and could be pressed. */
  readonly pressed: boolean;
  /** The control's whole name. */
  readonly name: string;
  /** The title of the dialog that was open at the time. */
  readonly dialog: string | null;
  /** The page once it has shown what came of it. */
  readonly after: string;
}

export interface Refusal {
  readonly code: string;
  readonly message: string;
  /** Only for a mapping that was not saved: how the probe of each new model went. */
  readonly probes?: ReadonlyArray<{ readonly status: string }>;
}

/** A write of the tab, as the app received it and answered it. */
export interface Sent {
  readonly method: string;
  readonly path: string;
  /** Its body, with an expiry in whole minutes from its arrival. */
  readonly body: unknown;
  readonly refusal: Refusal | null;
}

export type Mapping = Readonly<
  Record<Tier, { readonly model: string; readonly daily_spend_cap_usd: number } | null>
>;

export interface UsageRow {
  readonly day: string;
  readonly tier: Tier;
  readonly spend_usd: number;
}

/** What probes used of one model on one day; a probe belongs to no tier. */
export interface ProbeRow {
  readonly day: string;
  readonly calls: number;
  readonly spend_usd: number;
}

export interface Snap {
  readonly look: Look;
  readonly sent: ReadonlyArray<Sent>;
  /** The session the trial's missions are played in, and the running mission; 0 before the first. */
  readonly session: string;
  readonly epoch: number;
  /** The tiers as the operator API has them, and when that mapping was saved. */
  readonly tiers: Mapping;
  readonly savedAtMs: number | null;
  /** The day the tab's clock shows, UTC, and the usage of the seven that end with it. */
  readonly today: string;
  readonly usage: ReadonlyArray<UsageRow>;
  readonly probes: ReadonlyArray<ProbeRow>;
  /** Of both, the calls whose cost was never learned: nobody read their answer. */
  readonly lost: { readonly calls: number; readonly spend_usd: number };
  /** The last install as the operator API has it. */
  readonly install: {
    readonly build: string;
    readonly status: string;
    readonly message: string | null;
  } | null;
}

export interface Trial {
  readonly stack: Stack;
  readonly session: string;
  readonly seed: bigint;
  readonly edge: Edge;
  readonly tab: Tab;
  epoch: number;
  /** Noon of the day the tab's clock shows. */
  noon: number;
  spends: number;
  /** What was announced since the last press. */
  alerts: Look["alerts"];
  /** The script entries that refuse a model. */
  refusals: ReadonlyArray<number>;
  /** What is special about the game host, beside the app's bearer. */
  readonly host: AgentOptions;
  /** How long the tunnel to the game host waits for an answer; `null`: for ever. */
  readonly longestMs: number | null;
  tunnel: Tunnel | null;
  agent: Agent | null;
  /** The other caller's restart of the game server. */
  other: Promise<unknown> | null;
}

const DAY_MS = 86_400_000;
const INSTALL = "/api/operator/host/server/addon";

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Waits for something the test itself brought about; Tear ends an action that never does. */
const until = async (met: () => boolean | Promise<boolean>): Promise<void> => {
  while (!(await met())) await sleep(10);
};

const press = async (trial: Trial, wanted: string, begins?: true): Promise<Pressed> => {
  const { dialog, controls } = await trial.tab.look();
  const first = begins ? controls.find((each) => each.startsWith(wanted)) : undefined;
  const name = first ?? wanted;
  const pressed = await trial.tab.press(name);
  await settled(trial);
  // A look takes the alerts with it, and the step's own look comes after this one.
  const { text, alerts } = await trial.tab.look();
  trial.alerts = alerts;
  return { pressed, name, dialog: dialog?.title ?? null, after: text };
};

/** The game host, with its server running, whatever became of it before, and nobody at work on it. */
const gameHost = async (trial: Trial): Promise<void> => {
  if (trial.agent === null) {
    trial.agent = await Agent.start(trial.seed, {
      ...trial.host,
      bearer: trial.stack.info.hostBearer,
    });
    trial.tunnel = await Tunnel.start(trial.agent.url, trial.longestMs);
    await trial.stack.hostAgentAt(trial.tunnel.url);
  }
  const { agent } = trial;
  await until(async () => !(await agent.serverHeld()));
  agent.podman.game = "connects";
  await accepted("the server's start", agent.request("POST", "/v1/server/start"));
};

const agentOf = ({ agent }: Trial): Agent => {
  if (agent === null) throw new Error("the Host page has not been opened yet");
  return agent;
};

const open = async (trial: Trial, page: keyof typeof LINKS): Promise<Pressed> => {
  if (page === "host") await gameHost(trial);
  // A dialog left open covers the links.
  if ((await trial.tab.look()).dialog !== null) await trial.tab.press("Cancel");
  await press(trial, "Sessions");
  // The list may be from before the session's last mission.
  if (page === "session") await press(trial, "Refresh");
  return press(trial, LINKS[page]);
};

/** Jev's answer to a question `clear`, for so many input tokens. */
const jevAnswer = (tokens: number) => ({
  model: "jev-1.13.0",
  answers: { clear: { type: "noul", noul: 0.4 } },
  usage: { input_tokens: tokens, output_tokens: 0 },
});

const probe = async (trial: Trial, tokens: number, restart: boolean): Promise<Pressed> => {
  const { stack } = trial;
  const { received } = await stack.modelCalls();
  await stack.scriptModelCalls([
    {
      model: "typesafe/jev",
      answer: { status: 200, json: jevAnswer(tokens), ...(restart ? { delayMs: 1000 } : {}) },
    },
  ]);
  const pressed = press(trial, "Probe");
  if (restart) {
    await until(async () => (await stack.modelCalls()).received > received);
    await stack.evict();
  }
  return pressed;
};

/** One model call as the Commander sends it, to a provider that reports `tokens`. */
const spend = async (trial: Trial, tier: Tier, tokens: number): Promise<void> => {
  trial.spends += 1;
  const id = `${trial.session}-spend-${trial.spends}`;
  const sergeant = tier === "stavka/sergeant";
  await trial.stack.scriptModelCalls([
    {
      contains: id,
      answer: {
        status: 200,
        json: sergeant
          ? jevAnswer(tokens)
          : {
              content: [{ type: "text", text: '{"ok":true}' }],
              stop_reason: "end_turn",
              usage: { input_tokens: tokens, output_tokens: 0 },
            },
      },
    },
  ]);
  await accepted(
    "the model call",
    sergeant
      ? trial.stack.inference("POST", "/v1/classify", {
          request_id: id,
          tier,
          state: { marker: id },
          questions: { clear: { type: "noul", text: "Is the objective clear?" } },
          deadline_ms: 5000,
        })
      : trial.stack.inference("POST", "/v1/decide", {
          request_id: id,
          tier,
          instructions: "Answer with an object whose `ok` is true.",
          input: { marker: id },
          output_schema: {
            type: "object",
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
          deadline_ms: 5000,
        }),
  );
};

/** How many rests with no answer due the page gets to read that an install ended: over two of its reads. */
const INSTALL_RESTS = 100;

const installEnds = async (trial: Trial): Promise<void> => {
  const agent = agentOf(trial);
  let endedAt = 0;
  await until(async () => {
    const { install } = (await agent.request("GET", "/v1/server/addon")).body as {
      install: { finished_at_ms: number | null } | null;
    };
    endedAt = install?.finished_at_ms ?? 0;
    return endedAt > 0 && !(await agent.serverHeld());
  });
  const readSince = () =>
    trial.edge.asked.some(
      ({ method, path, atMs }) => method === "GET" && path === INSTALL && atMs >= endedAt,
    );
  for (let rests = 0; rests < INSTALL_RESTS && !readSince();) {
    await trial.tab.rest();
    if (trial.edge.asked.every(({ open }) => !open)) rests += 1;
  }
  await settled(trial);
};

const act = async (trial: Trial, call: Call): Promise<Pressed | Answered | null> => {
  const { stack, tab } = trial;
  switch (call.as) {
    case "open":
      return open(trial, call.page);
    case "press":
      return press(trial, call.name, call.begins);
    case "fill":
      if (!(await tab.fill(call.name, call.nth, call.value))) {
        throw new Error(`no field "${call.name}": ${(await tab.look()).text}`);
      }
      return null;
    case "days":
      trial.noon += call.days * DAY_MS;
      trial.edge.aheadMs += call.days * DAY_MS;
      await tab.later(call.days * DAY_MS);
      return null;
    case "mission":
      await startMission(trial, "squads");
      return null;
    case "refuse":
      await stack.clearScript(trial.refusals);
      trial.refusals =
        call.model === null
          ? []
          : await stack.scriptModelCalls([
              {
                model: call.model,
                times: 0,
                answer: { status: 401, json: { errors: [{ code: 2009, message: "invalid key" }] } },
              },
            ]);
      return null;
    case "spend":
      await spend(trial, call.tier, call.tokens);
      return null;
    case "probe":
      return probe(trial, call.tokens, call.restart);
    case "server-taken": {
      const agent = agentOf(trial);
      if (call.taken) {
        agent.podman.hold("restart");
        trial.other = agent.request("POST", "/v1/server/restart");
        await until(() => agent.podman.waitingHeld > 0);
      } else {
        agent.podman.release();
        await trial.other;
      }
      return null;
    }
    case "game":
      if (call.build === undefined) agentOf(trial).podman.game = call.game;
      else agentOf(trial).podman.games.set(call.build, call.game);
      return null;
    case "server-writes": {
      const log = agentOf(trial).podman.container(SERVER)?.log;
      for (const text of call.lines) log?.push({ atMs: Date.now(), text });
      return null;
    }
    case "install-ends":
      await installEnds(trial);
      return null;
    case "operator": {
      const { status, body } = await stack.operator("POST", call.path, call.body);
      return { status, said: JSON.stringify(body) };
    }
    case "stavka": {
      const run = await Follow.start(stack, call.args);
      await until(() => run.exit !== null);
      await run.close();
      return { status: run.exit ?? -1, said: run.stdout + run.stderr };
    }
  }
};

const read = async (stack: Stack, path: string): Promise<unknown> => {
  const { status, body } = await stack.operator("GET", path);
  if (status !== 200) throw new Error(`${path} answered ${status}: ${JSON.stringify(body)}`);
  return body;
};

const observe = async (trial: Trial): Promise<Snap> => {
  const { stack, edge, agent } = trial;
  const today = utcDay(trial.noon);
  const [look, tiers, usage, install] = await Promise.all([
    trial.tab.look(),
    read(stack, "/models/tiers"),
    read(stack, `/models/usage?from=${utcDay(trial.noon - 6 * DAY_MS)}&to=${today}`),
    agent === null ? null : read(stack, "/host/server/addon"),
  ]);
  const alerts = [...trial.alerts, ...look.alerts];
  trial.alerts = [];
  return {
    look: { ...look, alerts },
    sent: edge.asked
      .filter(({ method }) => method !== "GET")
      .map(({ method, path, body, atMs, refusal }) => ({
        method,
        path,
        body: withMinutes(body, atMs),
        refusal: refusal === null ? null : (JSON.parse(refusal) as { error: Refusal }).error,
      })),
    session: trial.session,
    epoch: trial.epoch,
    tiers: Object.fromEntries(
      Object.entries((tiers as { tiers: Mapping }).tiers).map(([tier, saved]) => [
        tier,
        saved === null
          ? null
          : { model: saved.model, daily_spend_cap_usd: saved.daily_spend_cap_usd },
      ]),
    ) as Mapping,
    savedAtMs: (tiers as { updated_at_ms: number | null }).updated_at_ms,
    today,
    usage: (usage as { rows: ReadonlyArray<UsageRow> }).rows.map(({ day, tier, spend_usd }) => ({
      day,
      tier,
      spend_usd,
    })),
    probes: (usage as { probes: ReadonlyArray<ProbeRow> }).probes.map(
      ({ day, calls, spend_usd }) => ({ day, calls, spend_usd }),
    ),
    lost: (usage as Pick<Snap, "lost">).lost,
    install: endOf((install as { install: Snap["install"] } | null)?.install ?? null),
  };
};

const endOf = (install: Snap["install"]): Snap["install"] =>
  install && { build: install.build, status: install.status, message: install.message };

const withMinutes = (body: unknown, atMs: number): unknown => {
  if (typeof body !== "object" || body === null || !("expires_at_ms" in body)) return body;
  const { expires_at_ms: at, ...rest } = body as { expires_at_ms: number };
  return { ...rest, expires_in_minutes: Math.round((at - atMs) / 60_000) };
};

/**
 * `speed`: how many times faster than the wall the tab's clock runs. `noon`:
 * its clock starts at noon of today, so that no trial runs over midnight.
 * `host`: how the game host differs from the one every other trial has.
 */
export const ownerPages = (
  options: {
    readonly speed?: number;
    readonly noon?: boolean;
    readonly host?: AgentOptions;
    readonly longestMs?: number;
  } = {},
) =>
  host<Trial, Call, Pressed | Answered | null, Snap>({
    async open(ctx) {
      const stack = await stavka();
      await stack.withinOneDay();
      const session = stack.nextSession();
      await stack.clearScript();
      await stack.saveTiers();
      const now = Date.now();
      const noon = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS / 2;
      const edge = await Edge.open(stack, session);
      const ahead = options.noon === true ? noon - now : 0;
      const tab = await Tab.open(`${edge.origin}/`, options.speed ?? 1, ahead);
      tab.readsThrough(edge);
      const trial: Trial = {
        stack,
        session,
        seed: ctx.seed,
        edge,
        tab,
        epoch: 0,
        noon,
        spends: 0,
        alerts: [],
        refusals: [],
        host: options.host ?? {},
        longestMs: options.longestMs ?? null,
        tunnel: null,
        agent: null,
        other: null,
      };
      await until(() => edge.signedIn);
      await settled(trial);
      return trial;
    },
    act,
    observe,
    async close(trial) {
      await trial.tab.close();
      await trial.edge.close();
      await trial.stack.clearScript();
      if (trial.agent !== null) {
        await trial.stack.hostAgentAt(null);
        await trial.tunnel?.close();
        await trial.agent.close();
      }
      if (trial.epoch === 0) return;
      await trial.stack.game("disconnect", {
        ...disconnect(trial.epoch, "trial_over"),
        session_id: trial.session,
      });
    },
  });

/** The operator API's path of the trial's session. */
export const sessionPath = (session: string): string =>
  `/api/operator/sessions/${session}/factions/${FACTION}`;
