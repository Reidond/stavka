import { alarmView } from "@stavka/app/view/alarm";
import { Effect } from "effect";

import { Operator } from "../client";
import { define } from "../command";
import { emit } from "../output";
import { blocks } from "../text";

export const alarm = define({
  path: ["alarm"],
  page: "Sessions",
  control: "the alarm above the live sessions",
  summary: "What keeps the models from commanding the sessions you granted",
  details: [
    "Watches the sessions with a grant that has not expired: the host, the game server, its bridges, the addon's scripts, the disk, the grant's budget and the models.",
    "A grant that ran out in the middle of a match is told for 15 minutes, as long as that match runs.",
    "A crash of the game server is told without such a session too, also when the server stays down, for 15 minutes after the game last sent something: it ends a grant for one mission.",
    "Exit 0 when the check could be made, whatever it found; `troubles` in the answer lists what is wrong.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const found = yield* operator.call((api) => api.alarm.get());
      yield* emit(found, (value) => {
        const view = alarmView(value);
        return blocks(
          `${view.title}.${view.note === null ? "" : ` ${view.note}`}`,
          view.troubles.length === 0 ? null : view.troubles.map((line) => `- ${line}`).join("\n"),
          view.so_far === "" ? null : view.so_far,
        );
      });
    }),
});
