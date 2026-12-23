// `pnpm player` as a Tear host: the real command line between a stand-in for
// the client's keyboard and mouse (the JSON lines of `host/client/hand.py`) and
// a small world that obeys them: a mouse movement turns the player, a held W
// moves them the way they look, and a wall stops them. The world writes the report the test server
// writes (`mods/StavkaTools/README.md`, "The report about the players").
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const RUN = "tear";
/** The view turns by a degree for so many mouse points, as measured in the game. */
const POINTS_PER_DEGREE = 12.6;
/** Nobody looks further up or down than this. */
const HIGHEST = 80;
const METRES_PER_SECOND = 4;
const TICK_MS = 50;
/** On the straight way north from where the player starts; a body slides along it. */
const WALL = { north: 207, west: 98.5, east: 101.5, body: 0.3 };

/** `left`: the report has stopped, as it does when they leave or the server ends. */
export type Player = "alive" | "dead" | "left";
export type Call =
  | { readonly as: "player"; readonly is: Player }
  | { readonly as: "run"; readonly args: ReadonlyArray<string> };

/** What one command did. */
export interface Ran {
  readonly args: ReadonlyArray<string>;
  readonly code: number | null;
  readonly said: string;
  /** Steps that reached the keyboard and mouse, but for a wait or letting go of a key. */
  readonly steps: number;
  /** Keys still down when the command hung up. */
  readonly held: ReadonlyArray<string>;
}

export interface Trial {
  readonly root: string;
  readonly server: Server;
  readonly timer: ReturnType<typeof setInterval>;
  readonly down: Set<string>;
  player: Player;
  at: [number, number];
  looks: number;
  up: number;
  steps: number;
  held: ReadonlyArray<string>;
  ran: Ran | null;
}

export interface Snap {
  readonly player: Player;
  readonly at: readonly [number, number];
  readonly looks: number;
  readonly up: number;
  /** Of the last action, when that ran a command. */
  readonly ran: Ran | null;
}

const report = (root: string) =>
  join(root, "stavka/test", RUN, "profile/profile/stavka-report.jsonl");

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const tick = (trial: Trial): void => {
  if (trial.player === "alive" && trial.down.has("w")) {
    const way = (trial.looks * Math.PI) / 180;
    const far = (METRES_PER_SECOND * TICK_MS) / 1000;
    const [east, before] = [trial.at[0] + far * Math.sin(way), trial.at[1]];
    const north = before + far * Math.cos(way);
    const side = before < WALL.north ? -WALL.body : WALL.body;
    const through = (north - WALL.north - side) * side < 0;
    const beside = east > WALL.west - WALL.body && east < WALL.east + WALL.body;
    trial.at = [east, through && beside ? WALL.north + side : north];
  }
  if (trial.player === "left") return;
  const body = {
    deployed: true,
    alive: trial.player === "alive",
    at: [trial.at[0], 10, trial.at[1]],
    looks: trial.looks,
    up: trial.up,
    vehicle: null,
  };
  const line = {
    kind: "player",
    t: Date.now() / 1000,
    utc: Math.floor(Date.now() / 1000),
    id: 1,
    faction: "US",
    group: { id: 3, leader: true, players: 1, recruits: 0 },
    ...body,
  };
  appendFileSync(report(trial.root), `${JSON.stringify(line)}\n`);
};

const step = async (trial: Trial, words: ReadonlyArray<string>): Promise<void> => {
  const [name = "", one = "0", two = "0", three = "0"] = words;
  if (name !== "up" && name !== "wait") trial.steps++;
  if (name === "down") trial.down.add(one);
  if (name === "up") trial.down.delete(one);
  if (name === "turn") {
    trial.looks = (((trial.looks + Number(one) / POINTS_PER_DEGREE) % 360) + 360) % 360;
    const up = trial.up - Number(two) / POINTS_PER_DEGREE;
    trial.up = Math.max(-HIGHEST, Math.min(HIGHEST, up));
    await sleep(Number(three));
  }
  if (name === "wait") await sleep(Number(one));
  if (name === "hold" || name === "key") {
    trial.down.add(one);
    await sleep(Number(two));
    trial.down.delete(one);
  }
};

const listen = (trial: Trial, socket: Socket): void => {
  let text = "";
  socket.on("error", () => {});
  socket.on("close", () => {
    trial.held = [...trial.down];
    trial.down.clear();
  });
  socket.on("data", (chunk) => {
    text += chunk.toString("utf8");
    if (!text.includes("\n")) return;
    const { steps } = JSON.parse(text) as { readonly steps: ReadonlyArray<string> };
    text = "";
    const wrong = steps.find((line) => line.includes("sideways"));
    if (wrong !== undefined) {
      socket.write(`${JSON.stringify({ ok: false, refused: `step: ${wrong}` })}\n`);
      return;
    }
    void (async () => {
      const done = [];
      for (const line of steps) {
        await step(trial, line.split(" "));
        done.push({ step: line, at_utc_ns: Date.now() * 1e6, took_ms: 0 });
      }
      socket.write(`${JSON.stringify({ ok: true, done, held: [...trial.down] })}\n`);
    })();
  });
};

const command = (trial: Trial, args: ReadonlyArray<string>) =>
  new Promise<{ readonly code: number | null; readonly said: string }>((done) => {
    // What `pnpm player` runs. pnpm itself would install its own version into the new HOME.
    const child = spawn("node", ["--import", "tsx", "src/cli.ts", ...args], {
      cwd: join(REPOSITORY, "tools/player"),
      env: {
        ...process.env,
        HOME: trial.root,
        STAVKA_PLAYER_SESSION: join(trial.root, "session.json"),
        STAVKA_HAND_SOCKET: join(trial.root, "hand.sock"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    child.once("close", (code) => done({ code, said: said.trim() }));
  });

export const player = () =>
  host<Trial, Call, null, Snap>({
    async open() {
      const root = mkdtempSync(join(tmpdir(), "tear-player-"));
      mkdirSync(dirname(report(root)), { recursive: true });
      const world = { commander: { US: 0, USSR: 0 }, bases: [], tasks: [], squads: [], near: [] };
      const now = Date.now() / 1000;
      writeFileSync(
        report(root),
        `${JSON.stringify({ kind: "world", t: now, utc: Math.floor(now), ...world })}\n`,
      );
      writeFileSync(
        join(root, "session.json"),
        JSON.stringify({ run: RUN, recording: RUN, launcher: { pid: 0, began: "" } }),
      );
      const server = createServer((socket) => listen(trial, socket));
      const trial: Trial = {
        root,
        server,
        timer: setInterval(() => tick(trial), TICK_MS),
        down: new Set(),
        player: "alive",
        at: [100, 200],
        looks: 30,
        up: 0,
        steps: 0,
        held: [],
        ran: null,
      };
      await new Promise<void>((ready) => server.listen(join(root, "hand.sock"), ready));
      return trial;
    },
    async act(trial, call) {
      trial.ran = null;
      if (call.as === "player") {
        trial.player = call.is;
        // Longer than a report may be old.
        await sleep(call.is === "left" ? 6200 : 150);
        return null;
      }
      trial.steps = 0;
      trial.held = [];
      const { code, said } = await command(trial, call.args);
      await sleep(100);
      trial.ran = { args: call.args, code, said, steps: trial.steps, held: trial.held };
      return null;
    },
    settle: () => Promise.resolve(),
    observe: ({ player: is, at, looks, up, ran }) =>
      Promise.resolve({ player: is, at: [...at] as const, looks, up, ran }),
    close(trial) {
      clearInterval(trial.timer);
      trial.server.close();
      rmSync(trial.root, { recursive: true, force: true });
      return Promise.resolve();
    },
  });
