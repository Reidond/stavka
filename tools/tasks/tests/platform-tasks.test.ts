import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  configurationProblems,
  credentialProblems,
  productionDeployTask,
  productionTargets,
} from "../src/deploy";
import {
  agentCommand,
  blockedResult,
  buildId,
  MOD_CHECK_SCRIPT,
  buildMeta,
  deployDocument,
  modInstallCommand,
  modUploadTask,
  parseDeployArguments,
  shellQuote,
} from "../src/mod";
import { verificationTask, workspaceReplayTask } from "../src/task-plan";

const root = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");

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

  it("builds everything, then runs one wrangler deploy per service in order", () => {
    const deploys = productionDeployTask.filter((command) => command.arguments.includes("deploy"));
    expect(deploys.map((command) => command.arguments)).toEqual([
      ["--filter", "./services/inference", "exec", "wrangler", "deploy"],
      ["--filter", "./services/commander", "exec", "wrangler", "deploy"],
      ["--filter", "./apps/stavka", "exec", "wrangler", "deploy"],
    ]);
    const firstDeploy = productionDeployTask.indexOf(deploys[0] as never);
    const builds = productionDeployTask.slice(0, firstDeploy);
    expect(builds.map((command) => command.arguments[1])).toEqual([
      "./services/inference",
      "./services/commander",
      "./apps/stavka",
    ]);
    expect(builds.every((command) => command.arguments.at(-1) === "build")).toBe(true);
    expect(productionDeployTask).toHaveLength(6);
    expect(productionDeployTask.every((command) => command.executable === "pnpm")).toBe(true);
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

  it("has single-command root aliases for every platform task", () => {
    const manifest = JSON.parse(root("package.json")) as { scripts: Record<string, string> };
    for (const name of ["deploy:production", "mod:check", "mod:deploy", "mod:logs", "mod:doctor"]) {
      expect(manifest.scripts[name]).toBe(`pnpm --filter @stavka/tasks ${name}`);
    }
  });
});
