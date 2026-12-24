#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect } from "effect";

import { commands, usage } from "./commands";
import { Usage } from "./failure";

const program = Effect.gen(function* () {
  const [name, ...args] = process.argv.slice(2).filter((word) => word !== "--");
  // Wherever it stands: `down --help` must not end somebody's session.
  if (name === undefined || name === "help" || [name, ...args].includes("--help")) {
    return yield* Console.log(usage);
  }
  const command = commands[name];
  if (command === undefined) {
    return yield* new Usage({ message: `there is no command '${name}'\n\n${usage}` });
  }
  yield* command.run(args);
}).pipe(
  Effect.tapError((error) => {
    const what = error._tag === "SkillFailed" ? `${error.skill} failed: ` : "";
    return Console.error(`player: ${what}${error.message}`);
  }),
  Effect.scoped,
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
