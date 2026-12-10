import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const sources = (directory: string): Array<string> =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });

const src = sources(join(root, "src")).map((path) => ({
  path: relative(root, path),
  text: readFileSync(path, "utf8"),
}));

/** `wrangler.jsonc` is JSON with comments; none of its strings hold `//`. */
const wrangler = JSON.parse(
  readFileSync(join(root, "wrangler.jsonc"), "utf8")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
) as Record<string, any>;

describe("architecture", () => {
  it("keeps SQL inside repository modules", () => {
    const sql =
      /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|CREATE INDEX)\b[^`'"]*\b(FROM|INTO|SET|TABLE|INDEX|VALUES)\b/;
    const offenders = src
      .filter((file) => !file.path.endsWith("repository.ts"))
      .filter(
        (file) =>
          sql.test(file.text) ||
          (/\.sql\.exec\(/.test(file.text) && !file.path.startsWith("src/durable/")),
      )
      .map((file) => file.path);
    expect(offenders).toEqual([]);
    expect(
      src.filter((file) => file.path.endsWith("repository.ts")).map((file) => file.path),
    ).toEqual(["src/session/registry-repository.ts", "src/session/session-repository.ts"]);
  });

  it("touches the Cloudflare runtime only in the Durable Object adapters", () => {
    const offenders = src
      .filter((file) => file.text.includes("cloudflare:workers"))
      .map((file) => file.path);
    expect(offenders).toEqual(["src/durable/registry-object.ts", "src/durable/session-object.ts"]);
  });

  it("runs Effects only at the Worker and Durable Object boundary", () => {
    const offenders = src
      .filter((file) => /Effect\.run(Promise|Sync|Fork)/.test(file.text))
      .map((file) => file.path);
    expect(offenders.every((path) => path.startsWith("src/durable/"))).toBe(true);
  });

  it("has no provider client, router framework or model name", () => {
    const banned =
      /from "(hono|effect-http|openai|@anthropic-ai\/[^"]*)"|claude-|gpt-|api\.anthropic|api\.openai/;
    expect(src.filter((file) => banned.test(file.text)).map((file) => file.path)).toEqual([]);
    const tiers = new Set(src.flatMap((file) => file.text.match(/"stavka\/[a-z]+"/g) ?? []));
    expect([...tiers].sort()).toEqual([
      '"stavka/commander"',
      '"stavka/heavy"',
      '"stavka/sergeant"',
    ]);
  });

  it("deploys under the shared names, private, with both objects on SQLite", () => {
    expect(wrangler).toMatchObject({
      name: "stavka-commander-v2",
      main: "src/index.ts",
      workers_dev: false,
      preview_urls: false,
      observability: { enabled: true },
      services: [{ binding: "INFERENCE", service: "stavka-inference-v2" }],
    });
    expect(wrangler["routes"]).toBeUndefined();
    expect(wrangler["durable_objects"].bindings).toEqual([
      { name: "SESSION", class_name: "CommanderSession" },
      { name: "REGISTRY", class_name: "CommanderRegistry" },
    ]);
    expect(wrangler["migrations"]).toEqual([
      { tag: "v1", new_sqlite_classes: ["CommanderSession", "CommanderRegistry"] },
    ]);
    const index = src.find((file) => file.path === "src/index.ts")?.text ?? "";
    expect(index).toContain("CommanderSession");
    expect(index).toContain("CommanderRegistry");
  });
});
