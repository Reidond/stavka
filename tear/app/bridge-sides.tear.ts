// Pass 1. What the owner is told of a server with both HQ seats on
// (`docs/release/server.md`, `hq_dual`), whose addon runs one bridge for each
// side (`packages/host-api/README.md`, `ServerStatus.bridges`): the Host page
// and `stavka host status` show the bridge of each side by its name, a stopped
// one as such whatever the other does. A server with one seat has the one
// "Stavka bridge". The tab and the CLI lead through the built app to the built
// agent, which reads the server's log.
//
// - each-bridge-shown: the page names every bridge with its own state, the
//   mission epoch, and every stop with the bridges it ended.
// - each-bridge-told: so does the command.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Answered, ownerPages } from "../support/owner-pages.ts";

const SIDES = ["US", "USSR"] as const;
type Side = (typeof SIDES)[number];

/** What a bridge says (`mods/Stavka`, `StavkaRuntime.c`), and what that makes of it. */
const SAID = {
  "Commander connected.": "Connected",
  "Bridge stopped after HTTP 403: the service refused access_client_id and access_client_secret. The game goes on without the AI commander. Check access_client_id and access_client_secret in $profile:stavka.json and restart the server. The service gives keys to its author's server only.":
    "Stopped after HTTP 403",
  "Bridge stopped after HTTP 401: the service refused api_key for 10 minutes. The game goes on without the AI commander. Check api_key in $profile:stavka.json and restart the server.":
    "Stopped after HTTP 401",
  "HQ: last receipts delivered; bridge stopped.": "Stopped",
} as const;
type Said = keyof typeof SAID;
type State = "Connecting" | (typeof SAID)[Said];

type Act =
  /** A mission starts, with one seat or with both. */
  | { readonly op: "mission"; readonly both: boolean }
  /** The bridge says something; of a server with both seats on, the one of this side. */
  | { readonly op: "says"; readonly side: Side; readonly said: Said };

interface Mission {
  epoch: number;
  both: boolean;
  /** By side; of a mission with one seat, the first is the only one. */
  states: Record<Side, State>;
}

const namesOf = ({ both }: Mission): ReadonlyArray<readonly [name: string, side: Side]> =>
  both ? SIDES.map((side) => [`${side} bridge`, side]) : [["Stavka bridge", "US"]];

/** How the page and the command say that bridges stopped. */
const stopsOf = (mission: Mission): ReadonlyArray<string> => {
  const stopped = namesOf(mission).filter(([, side]) => mission.states[side].startsWith("Stopped"));
  const [first, second] = stopped;
  if (first === undefined) return [];
  const how = (side: Side) => mission.states[side].replace("S", "s");
  return second !== undefined && how(first[1]) === how(second[1])
    ? [`The US and USSR bridges ${how(first[1])}`]
    : stopped.map(([name, side]) => `The ${name} ${how(side)}`);
};

const page = ownerPages();

export default test<Act, { mission: Mission | null }, { page: typeof page }>({
  id: "app-bridge-sides",
  maxSteps: 5,
  hosts: { page },
  state: () => ({ mission: null }),
  choices: (w): Choice<Act>[] => {
    const { mission } = w.state;
    const missions = [
      choice<Act>({ op: "mission", both: true }, mission === null ? 3 : 1),
      choice<Act>({ op: "mission", both: false }),
    ];
    // A bridge that stopped says nothing until the next mission.
    const up =
      mission === null
        ? []
        : namesOf(mission)
            .map(([, side]) => side)
            .filter((side) => !mission.states[side].startsWith("Stopped"));
    if (up.length === 0) return missions;
    return [
      ...missions,
      generated<Act>(
        "says",
        g.object({
          op: "says" as const,
          side: g.element(up),
          said: g.element(Object.keys(SAID) as ReadonlyArray<Said>),
        }) as never,
        6,
      ),
    ];
  },
  act(w, action) {
    // The Host page starts the game server, whose own addon says nothing here.
    if (w.state.mission === null) {
      w.hosts.page.send({ as: "open", page: "host" });
      w.hosts.page.send({ as: "game", game: "no-addon" });
      w.hosts.page.send({ as: "press", name: "Restart" });
      w.hosts.page.send({ as: "press", name: "Restart server" });
    }
    const line = (both: boolean, side: Side, text: string) =>
      `SCRIPT       : [Stavka] ${both ? `${side}: ` : ""}${text}`;
    const lines: Array<string> = [];
    if (action.op === "mission") {
      const { both } = action;
      const epoch = (w.state.mission?.epoch ?? 6) + 1;
      w.state.mission = { epoch, both, states: { US: "Connecting", USSR: "Connecting" } };
      if (both) lines.push("SCRIPT       : [Stavka] HQ dual: both commander seats, session s-1.");
      for (const side of both ? SIDES : SIDES.slice(0, 1)) {
        lines.push(
          line(both, side, "Authority bridge enabled; protocol 1."),
          line(both, side, `Mission epoch ${epoch}.`),
        );
      }
    } else if (w.state.mission !== null) {
      w.state.mission.states[action.side] = SAID[action.said];
      lines.push(line(w.state.mission.both, action.side, action.said));
    }
    w.hosts.page.send({ as: "server-writes", lines });
    w.hosts.page.send({ as: "open", page: "host" });
    w.hosts.page.send({ as: "stavka", args: ["host", "status"] });
  },
  reply(w, sent, raw) {
    const { mission } = w.state;
    if ((sent.action as { readonly as: string }).as !== "stavka" || mission === null) return;
    const { status, said } = raw as Answered;
    const rows = said.split("\n").map((row) => row.trim().replace(/:\s+/, " "));
    expect(
      {
        status,
        bridges: rows
          .filter((row) => /^\w+ bridge /.test(row))
          .map((row) => row.replace(/ \(last bridge line.*/, "")),
        epoch: rows.includes(`Mission epoch ${mission.epoch}`),
        stops: (said.match(/^The [\w ]+ bridges? stopped(?: after HTTP \d+)?/gm) ?? []).length,
        missing: stopsOf(mission).filter((stop) => !said.includes(`${stop}.`)),
      },
      "each-bridge-told",
    ).toEqual({
      status: 0,
      bridges: namesOf(mission).map(([name, side]) => `${name} ${mission.states[side]}`),
      epoch: true,
      stops: stopsOf(mission).length,
      missing: [],
    });
  },
  check(w) {
    const { mission } = w.state;
    const { text } = w.snapshots.page.look;
    if (mission === null) return;
    const others = ["Stavka bridge", "US bridge", "USSR bridge"].filter(
      (name) => !namesOf(mission).some(([shown]) => shown === name),
    );
    expect(
      {
        missing: [
          ...namesOf(mission).map(([name, side]) => `${name}${mission.states[side]}`),
          `Mission epoch${mission.epoch}`,
          // The banner of a stop begins its explanation right after its title.
          ...stopsOf(mission).map(
            (stop) => `${stop}${stop.includes("HTTP") ? "Usual cause" : "The addon"}`,
          ),
        ].filter((said) => !text.includes(said)),
        // The install form names the only bridge of a server too.
        untrue: others.filter((name) => new RegExp(`${name}(?:Conn|Stop|Unk)`).test(text)),
      },
      "each-bridge-shown",
    ).toEqual({ missing: [], untrue: [] });
  },
});
