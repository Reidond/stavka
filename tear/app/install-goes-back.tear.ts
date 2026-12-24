// Pass 1. What the owner reads when the host left a new build again for the
// one before (`PRODUCT.md` section 9.3, "The way back"): the Host page and
// both `stavka` commands say that the build was not installed, why, and which
// build the server runs now, and the commands fail. While the install runs, the
// page and the command that follows it say that this can happen. So does the operator API
// to a caller that waits inside one request, although the way to the host
// carries no request as long as such an install (`packages/host-api/README.md`,
// `startInstall`). A good build runs first; the tab, the CLI and the API lead
// through the built app to the built agent.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILDS } from "../host-agent/support/agent.ts";
import type { Game } from "../host-agent/support/fake-podman.ts";
import { type Answered, type Call, ownerPages, type Pressed } from "../support/owner-pages.ts";

const GOOD = BUILDS[0];
/** The newest build: the first one the page offers. */
const BAD = BUILDS[2];
const REASONS = {
  crashes: "The game server crashed on it",
  unanswered: "Its bridge did not connect",
  refused: "The bridge stopped after HTTP 401",
} as const satisfies Partial<Record<Game, string>>;

const cli = (command: string): ReadonlyArray<Call> => [
  { as: "stavka", args: ["host", command, BAD, "--wait-seconds", "1", "--yes"] },
];
const WAYS = {
  page: [
    { as: "fill", name: "Wait for the bridge, seconds", nth: 0, value: "1" },
    { as: "press", name: `Install build ${BAD}` },
    { as: "press", name: "Install and restart" },
    { as: "install-ends" },
  ],
  install: cli("install"),
  "install-wait": cli("install-wait"),
  api: [{ as: "operator", path: "/host/server/addon", body: { build: BAD, wait_seconds: 1 } }],
} as const satisfies Readonly<Record<string, ReadonlyArray<Call>>>;

interface Act {
  readonly op: "install";
  readonly by: keyof typeof WAYS;
  readonly game: keyof typeof REASONS;
}

/** A bridge that stays silent is given longer than the way to the host carries a request. */
const page = ownerPages({
  speed: 3,
  host: { env: { STAVKA_WAY_BACK_SECONDS: "3" } },
  longestMs: 2000,
});

const NOT_INSTALLED = `Build ${BAD} was not installed`;

const told = (text: string, game: Act["game"], ended: string): void => {
  for (const part of [
    ended,
    REASONS[game],
    `The host went back to build ${GOOD}, and its bridge connected`,
  ]) {
    assert(text.includes(part), "the-way-back-is-told", `not told "${part}": ${text}`);
  }
};

export default test<Act, { last: Act | null }, { page: typeof page }>({
  id: "app-install-goes-back",
  maxSteps: 2,
  hosts: { page },
  state: () => ({ last: null }),
  choices: (): Choice<Act>[] =>
    (Object.keys(WAYS) as ReadonlyArray<Act["by"]>).flatMap((by) =>
      (Object.keys(REASONS) as ReadonlyArray<Act["game"]>).map((game) =>
        choice<Act>({ op: "install", by, game }),
      ),
    ),
  act(w, action) {
    w.state.last = action;
    const body = { build: GOOD, wait_seconds: 1 };
    const calls: ReadonlyArray<Call> = [
      { as: "open", page: "host" },
      { as: "operator", path: "/host/server/addon", body },
      { as: "game", game: action.game, build: BAD },
      ...WAYS[action.by],
    ];
    for (const call of calls) w.hosts.page.send(call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const running =
      call.as === "press" && call.name === "Install and restart"
        ? (raw as Pressed).after
        : call.as === "stavka" && call.args[1] === "install"
          ? (raw as Answered).said
          : null;
    if (running !== null) {
      const at = running.indexOf(`Installing build ${BAD}`);
      assert(
        at >= 0 && running.slice(at).includes("goes back to the build before"),
        "a-running-install-says-it-may-go-back",
        running,
      );
    }
    if ((call.as !== "operator" && call.as !== "stavka") || w.state.last === null) return;
    const { status, said } = raw as Answered;
    if (call.as === "stavka") {
      expect(status, "the-command-fails").toEqual(1);
      told(said, w.state.last.game, NOT_INSTALLED);
      return;
    }
    expect({ status, said }, "a-wait-is-answered").toEqual({ status: 200, said });
    // The first one installed the good build.
    if (said.includes(`"build":"${BAD}"`)) told(said, w.state.last.game, '"status":"failed"');
  },
  check(w) {
    if (w.state.last?.by === "page") {
      told(w.snapshots.page.look.text, w.state.last.game, NOT_INSTALLED);
    }
  },
});
