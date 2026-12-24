// Pass 1. Which builds stay on the host and which one is installed
// (`host/agent/README.md` "Data directory", "Builds and retention"). Builds
// are uploaded into `builds/` with their record, as `pnpm mod:deploy` does,
// newer or older than what is there; installs and `prune-builds` apply the
// retention rule, here with `STAVKA_KEEP_BUILDS=2`.
//
// - keeps-what-the-rule-says: after an install or a prune the host holds the
//   newest two builds, the installed one, the one that was being installed when
//   the server crashed on it and the host went back, and the one a running check
//   is mounted from, and nothing else.
// - lists-newest-first: `GET /v1/builds` lists what is on the host by upload
//   time, newest first, and marks the installed build and no other.
// - runs-the-installed-build: `addons/` holds the installed build's files and
//   no other directory.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { choice, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";
import { CHECK_PREFIX } from "./support/fake-podman.ts";

const KEEP = 2;

type Act =
  /** A build uploaded at this minute; one minute is one build. */
  | { readonly op: "upload"; readonly minute: number }
  /** The build at this place in the list, counted round. */
  | { readonly op: "install"; readonly place: number; readonly crashes: boolean }
  /** A check of the build at this place starts, or the one that runs ends. */
  | { readonly op: "check"; readonly place: number }
  | { readonly op: "prune" };

interface Snap {
  readonly listed: ReadonlyArray<string>;
  readonly marked: ReadonlyArray<string>;
  /** The build directories on disk. */
  readonly held: ReadonlyArray<string>;
  readonly installed: string | null;
  /** The build a check container that runs now is mounted from. */
  readonly checked: string | null;
  /** The directories of `addons/`, each with the build its files name. */
  readonly addons: Readonly<Record<string, string>>;
}

/** Ids do not sort as upload times do: only the record says when a build came. */
const uploaded = (minute: number): string => `up-${(minute * 7) % 10}-${minute}`;
const uploadedAt = (build: string): number =>
  build.startsWith("up-")
    ? Date.UTC(2026, 11, 2, 9, 30 + Number(build.split("-")[2]) * 20)
    : Date.UTC(2026, 11, 1 + BUILDS.indexOf(build as (typeof BUILDS)[number]), 10);

const upload = (data: string, build: string): void => {
  mkdirSync(join(data, "builds", build), { recursive: true });
  writeFileSync(join(data, "builds", build, "addon.gproj"), `${build}\n`);
  writeFileSync(
    join(data, "builds", ".meta", `${build}.json`),
    JSON.stringify({ commit: null, dirty: true, label: null, uploaded_at_ms: uploadedAt(build) }),
  );
};

const until = async (condition: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("the check did not start or end within 5 s");
    await new Promise((done) => setTimeout(done, 10));
  }
};

const directories = (path: string): ReadonlyArray<string> =>
  existsSync(path)
    ? readdirSync(path)
        .filter((name) => !name.startsWith("."))
        .sort()
    : [];

const agent = host<Agent, Act, number, Snap>({
  open: (ctx) => Agent.start(ctx.seed, { env: { STAVKA_KEEP_BUILDS: String(KEEP) } }),
  async act(trial, action) {
    if (action.op === "upload") {
      upload(trial.data, uploaded(action.minute));
      return 0;
    }
    if (action.op === "prune") return (await trial.cli(["prune-builds"])).code;
    const [running] = trial.podman.runningChecks();
    if (action.op === "check" && running !== undefined) {
      trial.podman.exitCheck(running, "passed");
      await until(async () => {
        const run = await trial.request("GET", `/v1/checks/${running.slice(CHECK_PREFIX.length)}`);
        return (run.body as { status: string }).status === "passed";
      });
      return 202;
    }
    const listed = await trial.request("GET", "/v1/builds");
    const { builds } = listed.body as { builds: ReadonlyArray<{ build: string }> };
    const build = builds[action.place % builds.length]?.build;
    if (action.op === "check") {
      const reply = await trial.request("POST", "/v1/checks", { body: { kind: "compile", build } });
      await until(() => trial.podman.runningChecks().length > 0);
      return reply.status;
    }
    // Answers when the install has ended, pruning included. Only one that waits
    // sees the server crash.
    trial.podman.games.set(String(build), action.crashes ? "crashes" : "connects");
    const reply = await trial.request("POST", "/v1/server/addon", {
      body: { build, wait_seconds: action.crashes ? 1 : 0 },
    });
    return reply.status;
  },
  async observe(trial) {
    const [list, status] = await Promise.all([
      trial.request("GET", "/v1/builds"),
      trial.request("GET", "/v1/server"),
    ]);
    const { builds } = list.body as {
      builds: ReadonlyArray<{ build: string; installed: boolean }>;
    };
    const addons = join(trial.data, "addons");
    const mounted = trial.podman
      .view()
      .containers.find(({ name, state }) => name.startsWith(CHECK_PREFIX) && state === "running")
      ?.create?.mounts?.find((mount) => mount.destination === "/addons/Stavka")?.source;
    return {
      listed: builds.map((entry) => entry.build),
      marked: builds.filter((entry) => entry.installed).map((entry) => entry.build),
      held: directories(join(trial.data, "builds")),
      installed: (status.body as { addon_build: string | null }).addon_build,
      checked: mounted?.split("/").at(-1) ?? null,
      addons: Object.fromEntries(
        directories(addons).map((name) => [
          name,
          readFileSync(join(addons, name, "addon.gproj"), "utf8").trim(),
        ]),
      ),
    };
  },
  close: (trial) => trial.close(),
});

const newestFirst = (builds: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...builds].sort((a, b) => uploadedAt(b) - uploadedAt(a));

interface State {
  /** The builds the rule was applied to in this step, or `null` when it was not. */
  before: ReadonlyArray<string> | null;
  /** The build that was installed in this step, whether the host went back from it or not. */
  asked: string | null;
}

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-retention",
  maxSteps: 10,
  hosts: { agent },
  state: () => ({ before: null, asked: null }),
  choices(w): Choice<Act>[] {
    const { listed, installed, checked } = w.snapshots.agent;
    // The newest build that goes at the next prune, unless a check or an install keeps it.
    const spare = listed.findIndex(
      (build, place) => place >= KEEP && ![installed, checked].includes(build),
    );
    return [
      generated<Act>(
        "upload",
        g.object({ op: "upload" as const, minute: g.int(0, 9) }) as never,
        3,
      ),
      generated<Act>(
        "install",
        g.object({ op: "install" as const, place: g.int(0, 4), crashes: g.bool() }) as never,
        installed === null ? 6 : 2,
      ),
      generated<Act>("check", g.object({ op: "check" as const, place: g.int(0, 4) }) as never),
      choice<Act>({ op: "prune" }),
      ...(spare < 0 || checked !== null ? [] : [choice<Act>({ op: "check", place: spare }, 3)]),
      ...(spare < 0 || installed === null
        ? []
        : [choice<Act>({ op: "install", place: spare, crashes: true }, 5)]),
    ];
  },
  act(w, action) {
    const applies = action.op === "install" || action.op === "prune";
    const { held, listed } = w.snapshots.agent;
    w.state.before = applies ? held : null;
    w.state.asked = action.op === "install" ? (listed[action.place % listed.length] ?? null) : null;
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Act;
    if (action.op === "upload") return;
    expect(raw, `${action.op}-succeeds`).toEqual({ install: 200, check: 202, prune: 0 }[action.op]);
  },
  check(w) {
    const { listed, marked, held, installed, checked, addons } = w.snapshots.agent;
    expect(listed, "lists-newest-first").toEqual(newestFirst(held));
    expect(marked, "lists-newest-first").toEqual(installed === null ? [] : [installed]);
    expect(addons, "runs-the-installed-build").toEqual(
      installed === null ? {} : { Stavka: installed },
    );
    const { before, asked } = w.state;
    if (before === null) return;
    const newest = newestFirst(before);
    expect(held, "keeps-what-the-rule-says").toEqual(
      newest
        .filter((build, place) => place < KEEP || [installed, asked, checked].includes(build))
        .sort(),
    );
  },
});
