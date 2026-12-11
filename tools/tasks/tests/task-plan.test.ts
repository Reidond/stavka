import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  parseEvalArguments,
  tailwindLintTask,
  verificationTask,
  workspaceReplayTask,
} from "../src/task-plan";

describe("task plans", () => {
  it("verifies in the contract's order", () => {
    expect(verificationTask.map((command) => command.label)).toEqual([
      "lint",
      "format check",
      "Stavka app Tailwind diagnostics",
      "typecheck",
      "operator parity",
      "build",
      "unit tests",
      "Stavka app Worker bundle",
      "Host agent bundle",
      "Tear models",
    ]);
  });

  it("runs the same Tailwind diagnostics as `pnpm lint:tailwind`", () => {
    expect(tailwindLintTask).toHaveLength(1);
    for (const command of tailwindLintTask) expect(verificationTask).toContain(command);
    expect(tailwindLintTask[0]?.arguments).toEqual([
      "--filter",
      "@stavka/app",
      "run",
      "lint:tailwind",
    ]);
    const app = JSON.parse(
      readFileSync(new URL("../../../apps/stavka/package.json", import.meta.url), "utf8"),
    ) as { name: string; scripts: Record<string, string> };
    expect(app.name).toBe("@stavka/app");
    expect(app.scripts["lint:tailwind"]).toContain("--config tailwind.oxlintrc.json");
    expect(app.scripts["lint:tailwind"]).toContain("--deny-warnings");
  });

  it("never deploys or records", () => {
    const words = [...verificationTask, ...workspaceReplayTask].flatMap((c) => c.arguments);
    for (const forbidden of ["deploy", "deploy:production", "wrangler", "--record", "--live"]) {
      expect(words).not.toContain(forbidden);
    }
  });

  it("parses eval arguments forwarded through pnpm", () => {
    expect(parseEvalArguments(["--", "--replay"])).toEqual({ replay: true, fixtures: undefined });
    expect(parseEvalArguments(["--replay", "--fixtures", "x"])).toEqual({
      replay: true,
      fixtures: "x",
    });
    expect(parseEvalArguments([])).toEqual({ replay: false, fixtures: undefined });
    expect(parseEvalArguments(["--record"])).toBe("unknown eval argument: --record");
    expect(parseEvalArguments(["--fixtures"])).toBe("--fixtures needs a directory");
  });

  it("keeps root scripts as single-command aliases", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    for (const name of ["verify", "eval", "build", "test", "typecheck", "lint:tailwind"]) {
      expect(manifest.scripts[name]).toBeTypeOf("string");
    }
    for (const script of Object.values(manifest.scripts)) {
      expect(script).not.toMatch(/&&|\|\||;|\|/);
    }
  });
});
