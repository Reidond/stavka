// Pass 1. `host/bin/agent-update` and its `--rollback` (`host/agent/README.md`
// "Update and roll back"): however many updates in a row gave an agent that
// does not answer, a rollback goes back to the last one that did, and a
// rollback of a sound update to the one before it; from a developer machine and
// on the host itself. The image is the real `git archive` of this checkout;
// `podman` and `systemctl` are stand-ins that keep the tags and what the
// agent's container runs.
import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { type Bench, benchVariables, type Desk, makeBench, SSH } from "./support/scripts.ts";

const SCRIPT = fileURLToPath(new URL("../../host/bin/agent-update", import.meta.url));
const NAME = "localhost/stavka/host-agent";

interface Images {
  /** Image id by tag, without the image's name. */
  readonly tags: Readonly<Record<string, string>>;
  /** The images whose agent never answers. */
  readonly dead: ReadonlyArray<string>;
  /** The image the agent's container runs. */
  readonly runs: string;
  readonly built: number;
}

/** The commands of Podman and of systemd the script uses, over the images in `TEAR_IMAGES`. */
const HOST = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.TEAR_IMAGES;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const args = process.argv.slice(2);
const id = (name) => (name.includes(":") ? state.tags[name.split(":")[1]] : name);
const format = () => args[args.indexOf("--format") + 1];
if (process.argv[1].endsWith("systemctl")) {
  state.runs = state.tags.latest;
  save();
} else if (args[0] === "build") {
  state.built += 1;
  const image = "image-" + state.built;
  state.tags[args[args.indexOf("-t") + 1].split(":")[1]] = image;
  if (process.env.TEAR_BUILD === "dead") state.dead.push(image);
  save();
} else if (args[0] === "tag") {
  if (id(args[1]) === undefined) process.exit(125);
  state.tags[args[2].split(":")[1]] = id(args[1]);
  save();
} else if (args[0] === "image" && args[1] === "exists") {
  process.exit(id(args[2]) === undefined ? 1 : 0);
} else if (args[0] === "image" && args[1] === "inspect") {
  if (id(args[2]) === undefined) process.exit(125);
  console.log(format().replace("{{.Id}}", id(args[2])));
} else if (args[0] === "exec") {
  process.exit(state.dead.includes(state.runs) ? 1 : 0);
} else if (args[0] === "inspect") {
  console.log(format().replace("{{.Image}}", state.runs).replace("{{.ImageName}}", "${NAME}:latest"));
} else process.exit(125);
`;

type Act =
  | { readonly op: "update"; readonly agent: "answers" | "dead"; readonly desk: Desk }
  | { readonly op: "rollback"; readonly desk: Desk };

interface Snap {
  readonly runs: string;
  readonly answers: boolean;
}

const DESK = g.element<Desk>(["away", "on-the-host", "new-host"]);

const images = (bench: Bench): Images =>
  JSON.parse(readFileSync(join(bench.dir, "images.json"), "utf8")) as Images;

const desk = host<Bench, Act, number | null, Snap>({
  async open() {
    const bench = makeBench("tear-update-", {
      ssh: SSH,
      podman: HOST,
      systemctl: HOST,
      // The script gives an agent 20 s to answer.
      sleep: "#!/bin/sh\n",
    });
    const first: Images = { tags: { latest: "image-0" }, dead: [], runs: "image-0", built: 0 };
    writeFileSync(join(bench.dir, "images.json"), JSON.stringify(first));
    return bench;
  },
  act: (bench, action) =>
    new Promise((done, fail) => {
      const child = spawn(SCRIPT, action.op === "rollback" ? ["--rollback"] : [], {
        env: {
          ...benchVariables(bench, action.desk),
          TEAR_IMAGES: join(bench.dir, "images.json"),
          TEAR_BUILD: action.op === "update" ? action.agent : "",
        },
        stdio: "ignore",
      });
      child.once("error", fail);
      child.once("close", done);
    }),
  async observe(bench) {
    const { runs, dead } = images(bench);
    return { runs, answers: !dead.includes(runs) };
  },
  close: async (bench) => rmSync(bench.dir, { recursive: true, force: true }),
});

export default test<Act, { back: string | null; rolledBack: boolean }, { desk: typeof desk }>({
  id: "host-agent-update",
  maxSteps: 6,
  hosts: { desk },
  // The image a rollback goes back to, `null` before the first update; and
  // whether the last step was one.
  state: () => ({ back: null, rolledBack: false }),
  choices: (w): Choice<Act>[] => [
    generated<Act>(
      "update",
      g.object({ op: "update" as const, agent: "answers" as const, desk: DESK }) as never,
    ),
    generated<Act>(
      "update-dead",
      g.object({ op: "update" as const, agent: "dead" as const, desk: DESK }) as never,
      2,
    ),
    ...(w.state.back === null
      ? []
      : [
          generated<Act>("rollback", g.object({ op: "rollback" as const, desk: DESK }) as never, 2),
        ]),
  ],
  act(w, action) {
    const { runs, answers } = w.snapshots.desk;
    if (action.op === "update" && answers) w.state.back = runs;
    w.state.rolledBack = action.op === "rollback";
    w.hosts.desk.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Act;
    if (action.op === "rollback") return;
    // 69: the new agent did not answer.
    expect(raw, "update-says-whether-it-answers").toEqual(action.agent === "answers" ? 0 : 69);
  },
  check(w) {
    if (!w.state.rolledBack) return;
    const { runs, answers } = w.snapshots.desk;
    assert(answers, "rollback-to-one-that-answers", `${runs} does not answer`);
    assert(
      runs === w.state.back,
      "rollback-to-one-that-answers",
      `${runs} runs after the rollback, not ${String(w.state.back)}`,
    );
  },
});
