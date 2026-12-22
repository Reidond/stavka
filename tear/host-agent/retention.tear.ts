// Pass 1. Which builds stay on the host and which one is installed
// (`host/agent/README.md` "Data directory", "Builds and retention"). Builds
// are uploaded into `builds/` with their record, as `pnpm mod:deploy` does,
// newer or older than what is there; installs and `prune-builds` apply the
// retention rule, here with `STAVKA_KEEP_BUILDS=2`.
//
// - keeps-what-the-rule-says: after an install or a prune the host holds the
//   newest two builds and the installed one, and nothing else.
// - lists-newest-first: `GET /v1/builds` lists what is on the host by upload
//   time, newest first, and marks the installed build and no other.
// - runs-the-installed-build: `addons/` holds the installed build's files and
//   no other directory.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { choice, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

const KEEP = 2;

type Act =
  /** A build uploaded at this minute; one minute is one build. */
  | { readonly op: "upload"; readonly minute: number }
  /** The build at this place in the list, counted round. */
  | { readonly op: "install"; readonly place: number }
  | { readonly op: "prune" };

interface Snap {
  readonly listed: ReadonlyArray<string>;
  readonly marked: ReadonlyArray<string>;
  /** The build directories on disk. */
  readonly held: ReadonlyArray<string>;
  readonly installed: string | null;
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
    const listed = await trial.request("GET", "/v1/builds");
    const { builds } = listed.body as { builds: ReadonlyArray<{ build: string }> };
    // Answers when the install has ended, pruning included.
    const reply = await trial.request("POST", "/v1/server/addon", {
      body: { build: builds[action.place % builds.length]?.build, wait_seconds: 0 },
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
    return {
      listed: builds.map((entry) => entry.build),
      marked: builds.filter((entry) => entry.installed).map((entry) => entry.build),
      held: directories(join(trial.data, "builds")),
      installed: (status.body as { addon_build: string | null }).addon_build,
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

export default test<Act, { before: ReadonlyArray<string> | null }, { agent: typeof agent }>({
  id: "host-agent-retention",
  maxSteps: 8,
  hosts: { agent },
  // The builds the rule was applied to in this step, or `null` when it was not.
  state: () => ({ before: null }),
  choices: (): Choice<Act>[] => [
    generated<Act>("upload", g.object({ op: "upload" as const, minute: g.int(0, 9) }) as never, 3),
    generated<Act>("install", g.object({ op: "install" as const, place: g.int(0, 4) }) as never, 2),
    choice<Act>({ op: "prune" }),
  ],
  act(w, action) {
    w.state.before = action.op === "upload" ? null : w.snapshots.agent.held;
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Act;
    if (action.op === "upload") return;
    expect(raw, `${action.op}-succeeds`).toEqual(action.op === "install" ? 200 : 0);
  },
  check(w) {
    const { listed, marked, held, installed, addons } = w.snapshots.agent;
    expect(listed, "lists-newest-first").toEqual(newestFirst(held));
    expect(marked, "lists-newest-first").toEqual(installed === null ? [] : [installed]);
    expect(addons, "runs-the-installed-build").toEqual(
      installed === null ? {} : { Stavka: installed },
    );
    if (w.state.before === null) return;
    const newest = newestFirst(w.state.before);
    expect(held, "keeps-what-the-rule-says").toEqual(
      newest.filter((build, place) => place < KEEP || build === installed).sort(),
    );
  },
});
