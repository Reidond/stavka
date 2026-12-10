import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const sources = readdirSync(SRC)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, text: readFileSync(join(SRC, name), "utf8") }));

describe("architecture", () => {
  it("keeps SQL inside repository modules", () => {
    const statement =
      /\b(CREATE TABLE|CREATE INDEX|INSERT INTO|DELETE FROM|SELECT\s[\s\S]{0,200}?\sFROM)\b/;
    const offenders = sources
      .filter((source) => !source.name.endsWith("repository.ts"))
      .filter((source) => statement.test(source.text) || /\.exec\(\s*[`'"]/.test(source.text))
      .map((source) => source.name);
    expect(offenders).toEqual([]);
  });

  it("reaches models only through the Workers AI binding", () => {
    const offenders = sources
      .filter((source) => /\bfetch\(\s*[`'"]|globalThis\.fetch|https:\/\/api\./.test(source.text))
      .map((source) => source.name);
    expect(offenders).toEqual([]);
  });

  it("runs no Effect itself: the web handler is the only runtime boundary", () => {
    const offenders = sources
      .filter((source) => /Effect\.run(Promise|Sync|Fork)/.test(source.text))
      .map((source) => source.name);
    expect(offenders).toEqual([]);
  });

  it("keeps the Worker entry free of Node-only modules", () => {
    const entry = ["index.ts", "durable-object.ts", "http.ts", "layers.ts"];
    const offenders = sources
      .filter((source) => entry.includes(source.name))
      .filter((source) =>
        /node:sqlite|node-sqlite|scripted-backend|replay-backend/.test(source.text),
      )
      .map((source) => source.name);
    expect(offenders).toEqual([]);
  });
});
