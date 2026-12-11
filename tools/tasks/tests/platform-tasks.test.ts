import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CHECK_SCENARIOS } from "../../../packages/host-api/src/scenarios";
import {
  configurationProblems,
  credentialProblems,
  DEPLOYED_SOURCES,
  deployStamp,
  productionDeployTask,
  productionTargets,
  stampArguments,
  stampProblems,
} from "../src/deploy";
import {
  agentCommand,
  blockedResult,
  buildId,
  MOD_CHECK_SCRIPT,
  buildMeta,
  bridgeStopped,
  checkArguments,
  deployDocument,
  modInstallCommand,
  modUploadTask,
  parseDeployArguments,
  shellQuote,
} from "../src/mod";
import { verificationTask, workspaceReplayTask } from "../src/task-plan";

const root = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");

const COMMIT = "52a9d4b0c1d2e3f4a5b6c7d8e9f0011223344556";
const stamp = deployStamp(COMMIT, false, Date.UTC(2026, 11, 10, 16, 5, 9));
const stampWords = [
  "--var",
  `STAVKA_COMMIT:${COMMIT}`,
  "--var",
  "STAVKA_COMMIT_SHORT:52a9d4b",
  "--var",
  "STAVKA_COMMIT_DIRTY:false",
  "--var",
  "STAVKA_DEPLOYED_AT:2026-12-10T16:05:09.000Z",
];

describe("production deployment", () => {
  it("is exactly three services in dependency order", () => {
    expect(productionTargets.map((target) => [target.worker, target.directory])).toEqual([
      ["stavka-inference-v2", "services/inference"],
      ["stavka-commander-v2", "services/commander"],
      ["stavka-app", "apps/stavka"],
    ]);
    expect(productionTargets.map((target) => target.visibility)).toEqual([
      "private",
      "private",
      "public",
    ]);
  });

  it("builds everything, then runs one stamped wrangler deploy per service in order", () => {
    const task = productionDeployTask(stamp);
    const deploys = task.filter((command) => command.arguments.includes("deploy"));
    expect(deploys.map((command) => command.arguments)).toEqual([
      ["--filter", "./services/inference", "exec", "wrangler", "deploy", ...stampWords],
      ["--filter", "./services/commander", "exec", "wrangler", "deploy", ...stampWords],
      ["--filter", "./apps/stavka", "exec", "wrangler", "deploy", ...stampWords],
    ]);
    const firstDeploy = task.indexOf(deploys[0] as never);
    const builds = task.slice(0, firstDeploy);
    expect(builds.map((command) => command.arguments[1])).toEqual([
      "./services/inference",
      "./services/commander",
      "./apps/stavka",
    ]);
    expect(builds.every((command) => command.arguments.at(-1) === "build")).toBe(true);
    expect(task).toHaveLength(6);
    expect(task.every((command) => command.executable === "pnpm")).toBe(true);
  });

  it("stamps the commit, its short form, the dirty flag and the time as wrangler variables", () => {
    expect(stamp).toEqual({
      commit: COMMIT,
      commitShort: "52a9d4b",
      dirty: false,
      deployedAt: "2026-12-10T16:05:09.000Z",
    });
    expect(stampArguments(stamp)).toEqual(stampWords);
    // Wrangler splits `--var` at the first colon only; the time keeps its own.
    for (const word of stampWords.filter((_, index) => index % 2 === 1)) {
      const [name, ...value] = word.split(":");
      expect(name).toMatch(/^STAVKA_[A-Z_]+$/);
      expect(value.join(":")).not.toBe("");
    }
    expect(stampArguments(deployStamp(COMMIT, true, 0))).toContain("STAVKA_COMMIT_DIRTY:true");
  });

  it("judges the tree by what a Worker is built from", () => {
    expect(DEPLOYED_SOURCES).toEqual([
      "apps",
      "packages",
      "services",
      "tools",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "vite.config.ts",
    ]);
    // Every deployed service, and every workspace glob a Worker can import from, is covered.
    for (const target of productionTargets) {
      expect(DEPLOYED_SOURCES).toContain(target.directory.split("/")[0]);
    }
    for (const file of DEPLOYED_SOURCES.filter((source) => source.includes("."))) {
      expect(root(file).length).toBeGreaterThan(0);
    }
  });

  it("writes the stamp into no tracked configuration", () => {
    for (const target of productionTargets) {
      expect(root(`${target.directory}/wrangler.jsonc`)).not.toContain("STAVKA_COMMIT");
    }
  });

  it("refuses a dirty tree unless the operator allows it, and a checkout without a commit", () => {
    expect(stampProblems({ commit: COMMIT, changes: "", allowDirty: false })).toEqual([]);
    const dirty = stampProblems({
      commit: COMMIT,
      changes: "M apps/stavka/src/ui/shell.tsx\n?? services/commander/notes.txt",
      allowDirty: false,
    });
    expect(dirty).toHaveLength(1);
    expect(dirty[0]).toContain(
      "2 uncommitted or untracked path(s): M apps/stavka/src/ui/shell.tsx, ?? services/commander/notes.txt.",
    );
    expect(dirty[0]).toContain("DEPLOY_ALLOW_DIRTY=true");
    const many = Array.from({ length: 8 }, (_, index) => `?? apps/stavka/f${index}`).join("\n");
    expect(stampProblems({ commit: COMMIT, changes: many, allowDirty: false })[0]).toContain(
      "?? apps/stavka/f4 and 3 more.",
    );
    expect(stampProblems({ commit: COMMIT, changes: " M a", allowDirty: true })).toEqual([]);
    expect(stampProblems({ commit: undefined, changes: "", allowDirty: false })).toHaveLength(1);
    expect(stampProblems({ commit: "HEAD", changes: "", allowDirty: true })).toHaveLength(1);
    expect(stampProblems({ commit: COMMIT, changes: undefined, allowDirty: true })).toHaveLength(1);
  });

  it("stays out of verification and replay", () => {
    const words = [...verificationTask, ...workspaceReplayTask].flatMap((c) => c.arguments);
    expect(words).not.toContain("wrangler");
    expect(words).not.toContain("deploy");
  });

  it("refuses a missing or misnamed service before anything is uploaded", () => {
    const [inference, , app] = productionTargets;
    if (inference === undefined || app === undefined) throw new Error("targets");
    expect(configurationProblems(inference, undefined)).toHaveLength(1);
    const good = `{
      // the private inference service
      "name": "stavka-inference-v2",
      "workers_dev": false, /* no workers.dev */
      "preview_urls": false
    }`;
    expect(configurationProblems(inference, good)).toEqual([]);
    expect(configurationProblems(inference, good.replace("-v2", ""))).toHaveLength(1);
    expect(
      configurationProblems(inference, good.replace('"workers_dev": false', '"workers_dev": true')),
    ).toHaveLength(1);
    // A commented-out setting does not count.
    expect(
      configurationProblems(
        inference,
        good.replace('"preview_urls": false', '// "preview_urls": false'),
      ),
    ).toHaveLength(1);
    expect(configurationProblems(app, '{ "name": "stavka-app" }')).toEqual([]);
    expect(configurationProblems(app, '{ "name": "stavka-app-staging" }')).toHaveLength(1);
  });

  it("accepts a token with an account, or neither for a local Wrangler login", () => {
    expect(credentialProblems({ token: true, account: true })).toEqual([]);
    expect(credentialProblems({ token: false, account: false })).toEqual([]);
    expect(credentialProblems({ token: true, account: false })).toHaveLength(1);
    expect(credentialProblems({ token: false, account: true })).toHaveLength(1);
  });

  it("has a manual workflow restricted to main and the production environment", () => {
    const workflow = root(".github/workflows/deploy.yml");
    expect(workflow).toMatch(/^on:\n  workflow_dispatch:\n\n/m);
    for (const trigger of ["push:", "pull_request:", "schedule:", "workflow_run:"]) {
      expect(workflow).not.toContain(trigger);
    }
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(workflow).toContain("environment: production");
    expect(workflow).toContain("run: pnpm run deploy:production");
    expect(root(".github/workflows/ci.yml")).not.toContain("deploy");
  });
});

describe("mod tasks", () => {
  it("quotes every word handed to the remote shell", () => {
    expect(shellQuote("plain")).toBe("'plain'");
    expect(shellQuote("a b; rm -rf ~")).toBe("'a b; rm -rf ~'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    const command = agentCommand("silverblue", "logs", ["logs", "--contains", "x'; reboot #"]);
    expect(command.executable).toBe("ssh");
    expect(command.arguments.slice(0, 5)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "silverblue",
    ]);
    expect(command.arguments[5]).toBe(
      "'podman' 'exec' 'stavka-host-agent' 'host-agent' 'logs' '--contains' 'x'\\''; reboot #'",
    );
  });

  it("names a build the host agent accepts", () => {
    const id = buildId("52a9d4b0c1d2e3f4a5b6c7d8", true, Date.UTC(2026, 11, 10, 16, 5, 9));
    expect(id).toBe("b-20261210T160509-52a9d4b0c1d2-dirty");
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    expect(buildId("52a9d4b0c1d2e3f4", false, 0)).toBe("b-19700101T000000-52a9d4b0c1d2");
  });

  const source = {
    commit: "52a9d4b0c1d2e3f4a5b6c7d8",
    dirty: false,
    label: "it's a label",
    uploadedAtMs: 1_796_918_000_000,
  };

  it("deploys by copying the sources, recording their origin and asking the agent to install", () => {
    const task = modUploadTask("silverblue", "b-1", source);
    expect(task.map((command) => command.executable)).toEqual(["ssh", "rsync"]);
    expect(buildMeta(source)).toBe(
      '{"commit":"52a9d4b0c1d2e3f4a5b6c7d8","dirty":false,"label":"it\'s a label","uploaded_at_ms":1796918000000}',
    );
    expect(task[0]?.arguments.at(-1)).toBe(
      "mkdir -p 'stavka/agent/builds/b-1' 'stavka/agent/builds/.meta' && " +
        `printf %s ${shellQuote(buildMeta(source))} > 'stavka/agent/builds/.meta/b-1.json'`,
    );
    expect(task[1]?.arguments.slice(-2)).toEqual([
      "mods/Stavka/",
      "silverblue:stavka/agent/builds/b-1/",
    ]);
    expect(modInstallCommand("silverblue", "b-1", 120).arguments.at(-1)).toBe(
      "'podman' 'exec' 'stavka-host-agent' 'host-agent' 'install' 'b-1' '--wait' '120'",
    );
  });

  it("prints the uploaded build id whether or not the agent installed it", () => {
    const result = {
      build: "b-1",
      status: "installed",
      waited_ms: 400,
      server: { state: "stopped" },
    };
    expect(deployDocument("b-1", source, JSON.stringify(result))).toEqual({
      ...result,
      commit: source.commit,
      dirty: false,
      label: "it's a label",
    });
    for (const output of [null, "", "not json", "[]", "null"]) {
      expect(deployDocument("b-1", source, output)).toMatchObject({
        build: "b-1",
        commit: source.commit,
        status: "not_installed",
      });
    }
  });

  it("fails a deploy whose bridge stopped, with the agent's reason", () => {
    const stopped = {
      build: "b-1",
      status: "installed",
      waited_ms: 9000,
      message: "The bridge stopped after HTTP 409. Usual cause: a replayed mission epoch.",
      server: {
        state: "running",
        bridge_connected: false,
        bridge: { state: "stopped", mission_epoch: 7, stopped_http_status: 409 },
      },
    };
    expect(bridgeStopped(deployDocument("b-1", source, JSON.stringify(stopped)))).toBe(
      stopped.message,
    );
    const { message: _dropped, ...bare } = stopped;
    expect(bridgeStopped(bare)).toBe("The bridge stopped after HTTP 409.");
    // Connected, still connecting when the wait ran out, an older agent, not installed.
    for (const state of ["connected", "connecting", "unknown"]) {
      expect(bridgeStopped({ ...stopped, server: { bridge: { state } } }), state).toBeNull();
    }
    expect(bridgeStopped({ status: "installed", server: { bridge_connected: false } })).toBeNull();
    expect(bridgeStopped(deployDocument("b-1", source, null))).toBeNull();
  });

  it("reads --wait and --label and refuses anything else", () => {
    expect(parseDeployArguments([])).toEqual({ waitSeconds: 120, label: null });
    expect(parseDeployArguments(["--label", " night build ", "--wait", "0"])).toEqual({
      waitSeconds: 0,
      label: "night build",
    });
    for (const bad of [
      ["--wait"],
      ["--wait", "301"],
      ["--wait", "1.5"],
      ["--wait", ""],
      ["--label", " "],
      ["--label", "x".repeat(129)],
      ["--build", "b-1"],
    ]) {
      expect(typeof parseDeployArguments(bad), bad.join(" ")).toBe("string");
    }
  });

  it("reports a missing mod-check script as a blocked result", () => {
    expect(MOD_CHECK_SCRIPT).toBe("host/bin/mod-check");
    expect(blockedResult("why")).toEqual({
      status: "blocked",
      message: "why",
      source_hash: null,
      game_version: null,
      diagnostics: [],
      assertions: [],
      timings: [],
    });
  });

  it("gives every scenario of the list to mod-check with a limit that fits it", () => {
    // No scenario named: the smoke check, with its limit.
    expect(checkArguments([])).toEqual(["--timeout", "240"]);
    for (const scenario of CHECK_SCENARIOS) {
      expect(checkArguments(["--scenario", scenario.name]), scenario.name).toEqual([
        "--scenario",
        scenario.name,
        "--timeout",
        String(scenario.timeout_seconds),
      ]);
    }
    expect(checkArguments(["--scenario", "chain"])).toContain("480");
    expect(checkArguments(["--scenario", "seize"])).toContain("400");
    // The operator's own limit and the script's other options pass through.
    expect(checkArguments(["--scenario", "chain", "--timeout", "600", "--fail"])).toEqual([
      "--scenario",
      "chain",
      "--timeout",
      "600",
      "--fail",
    ]);
    expect(checkArguments(["--host", "other", "--scenario", "stats", "--groups", "8"])).toEqual([
      "--host",
      "other",
      "--scenario",
      "stats",
      "--groups",
      "8",
      "--timeout",
      "240",
    ]);
    expect(checkArguments(["--scenarios"])).toBe("list");
    for (const bad of [["--scenario", "shell"], ["--scenario"], ["--scenario", "chain; ls"]]) {
      const refused = checkArguments(bad);
      expect(typeof refused, bad.join(" ")).toBe("string");
      expect(refused).toContain("usage: pnpm mod:check");
    }
  });

  it("names in the mod-check script every scenario of the list", () => {
    const script = root(MOD_CHECK_SCRIPT);
    for (const scenario of CHECK_SCENARIOS) expect(script, scenario.name).toContain(scenario.name);
  });

  it("has single-command root aliases for every platform task", () => {
    const manifest = JSON.parse(root("package.json")) as { scripts: Record<string, string> };
    for (const name of ["deploy:production", "mod:check", "mod:deploy", "mod:logs", "mod:doctor"]) {
      expect(manifest.scripts[name]).toBe(`pnpm --filter @stavka/tasks ${name}`);
    }
  });
});
