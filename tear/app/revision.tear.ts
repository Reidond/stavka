// Pass 1. Which commit each service runs (`apps/stavka/README.md`, "Revision"):
// after a deploy the owner reads there whether all three were deployed. Each
// service has the variables the production task stamps it with, or none.
// `pages-told` reads what the page makes of the answer.
//
// - told-as-stamped: every service is named with its own commit, and they are
//   said to match only when all three name the same one.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { deployedWith, type StackInfo } from "../support/stack.ts";
import { send, signer } from "./support/gate.ts";

const OLD = "0".repeat(40);
const NEW = "1".repeat(40);

interface Deployed {
  readonly app: string;
  readonly commander: string;
  /** Without a stamp its commit is `unknown`. */
  readonly inference: string | null;
  readonly state: "match" | "mismatch" | "unknown";
}
const DEPLOYED = {
  "all three": { app: NEW, commander: NEW, inference: NEW, state: "match" },
  "not the Commander": { app: NEW, commander: OLD, inference: NEW, state: "mismatch" },
  "inference by hand": { app: NEW, commander: NEW, inference: null, state: "unknown" },
} as const satisfies Record<string, Deployed>;
type Name = keyof typeof DEPLOYED;

/** What the app says of one service; `null` when it did not answer. */
type Commit = { readonly commit: string } | null;

const stamp = (commit: string | null) => (commit === null ? {} : { STAVKA_COMMIT: commit });

const started = new Map<Name, Promise<StackInfo>>();
const startedAs = (name: Name): Promise<StackInfo> => {
  const { app, commander, inference } = DEPLOYED[name];
  const stack =
    started.get(name) ??
    deployedWith({
      app: stamp(app),
      commander: stamp(commander),
      inference: stamp(inference),
    });
  started.set(name, stack);
  return stack;
};

const deployments = host<null, Name, unknown, null>({
  open: async () => null,
  async act(_, name) {
    const info = await startedAs(name);
    const { body } = await send(info, {
      method: "GET",
      path: "/api/operator/revision",
      transport: "http",
      jwt: await (await signer(info)).jwt("owner"),
      bearer: "none",
      origin: "none",
    });
    return body;
  },
  settle: async () => {},
  observe: async () => null,
});

export default test<Name, undefined, { deployments: typeof deployments }>({
  id: "app-revision",
  maxSteps: 3,
  hosts: { deployments },
  choices: (): Choice<Name>[] => (Object.keys(DEPLOYED) as Name[]).map((name) => choice(name)),
  act(w, name) {
    w.hosts.deployments.send(name);
  },
  reply(_w, sent, raw) {
    const { app, commander, inference, state } = DEPLOYED[sent.action as Name];
    const said = raw as Partial<Record<"app" | "commander" | "inference", Commit>> & {
      readonly state?: unknown;
    };
    expect(
      {
        app: said.app?.commit,
        commander: said.commander?.commit,
        inference: said.inference?.commit,
        state: said.state,
      },
      "told-as-stamped",
    ).toEqual({ app, commander, inference: inference ?? "unknown", state });
  },
});
