// Pass 1. The player tool (`host/README.md` "Playing it") in a small world
// that obeys the keyboard and mouse: `turn` and `walk` end where they were
// asked to, also when a wall is in the way, and have let go of the keys by
// then; words that make no sense move nothing, and neither does `--help`; and
// while the test server has no player, when the game shows its main menu, no
// command types or clicks anything, but keys can be let go.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, player } from "./support/player.ts";

const game = player();

const run = (...args: ReadonlyArray<string>): Call => ({ as: "run", args });
const BEARINGS = ["5", "181"];
/** The player starts at 100 200, and a wall is between there and the first of them. */
const PLACES = [
  ["100", "214"],
  ["88", "191"],
];
const GOOD: ReadonlyArray<Call> = [
  run("act", "hold w 200", "wait 50"),
  ...BEARINGS.map((to) => run("turn", to)),
  run("turn", "90", "40"),
  ...PLACES.map((to) => run("walk", ...to)),
];
const NONSENSE: ReadonlyArray<Call> = [
  run("act", "hold w 200", "click sideways"),
  run("turn", "north"),
  run("walk", "100"),
  run("board"),
  run("watch", "soon"),
];
/** With `--help` a command only says what there is. */
const HELP: ReadonlyArray<Call> = [
  run("act", "hold w 200", "--help"),
  run("walk", "100", "214", "--help"),
  run("--help"),
];

/** Higher than the game lets anybody look. */
const TOO_HIGH = run("turn", "90", "89");
const RELEASE = run("act", "up w", "wait 20");
/** Skills that begin with the keyboard or the mouse; here only for a player who has gone. */
const MENUS: ReadonlyArray<Call> = [run("deploy"), run("alight"), run("leave")];

const apart = (one: number, other: number): number =>
  Math.abs(((((one - other + 180) % 360) + 360) % 360) - 180);

export default test<Call, undefined, { game: typeof game }>({
  id: "player-cli",
  maxSteps: 5,
  hosts: { game },
  choices(w): Choice<Call>[] {
    const { player: is } = w.snapshots.game;
    return [
      ...(["alive", "dead", "left"] as const)
        .filter((next) => next !== is)
        .map((next) => choice<Call>({ as: "player", is: next })),
      ...GOOD.map((call) => choice<Call>(call)),
      ...[...NONSENSE, ...HELP].map((call) => choice<Call>(call)),
      ...[TOO_HIGH, RELEASE].map((call) => choice<Call>(call)),
      ...(is === "left" ? MENUS : []).map((call) => choice<Call>(call)),
    ];
  },
  act(w, action) {
    w.hosts.game.send(action);
  },
  check(w) {
    const { player: is, at, looks, up, ran } = w.snapshots.game;
    if (ran === null) return;
    const now = `player ${is} at ${at.map(Math.round).join(" ")} looks ${Math.round(looks)}, ${Math.round(up)} up; ${JSON.stringify(ran)}`;
    const { args, code, held, steps } = ran;
    const [name, one, two] = args;
    const asked = (call: Call) => call.as === "run" && call.args.join() === args.join();
    assert(held.length === 0, "it-lets-go-itself", now);
    if (NONSENSE.some(asked)) {
      assert(code !== 0 && steps === 0, "nonsense-moves-nothing", now);
    } else if (HELP.some(asked)) {
      assert(code === 0 && steps === 0, "help-moves-nothing", now);
    } else if (asked(RELEASE)) {
      assert(code === 0, "keys-can-always-be-let-go", now);
    } else if (is === "left") {
      assert(code !== 0 && steps === 0, "no-player-no-input", now);
    } else if (name !== "act" && is === "dead") {
      assert(code !== 0 && steps === 0, "the-dead-do-not-walk", now);
    } else if (asked(TOO_HIGH)) {
      assert(code !== 0, "a-turn-not-made-is-said", now);
    } else {
      assert(code === 0, "it-can-be-done", now);
      if (name === "turn") {
        const high = two === undefined || Math.abs(up - Number(two)) <= 2;
        assert(apart(looks, Number(one)) <= 2 && high, "turned-to-it", now);
      }
      if (name === "walk")
        assert(Math.hypot(at[0] - Number(one), at[1] - Number(two)) <= 2, "walked-to-it", now);
    }
  },
});
