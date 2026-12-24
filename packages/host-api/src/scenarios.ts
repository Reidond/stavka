/**
 * The check scenarios of the game host: the one list. The image's `check`
 * command (`host/reforger/check.sh`) implements them; the host agent, the
 * agent's CLI, the Host page and `pnpm mod:check` all read this list, so a new
 * scenario of `check.sh` becomes available everywhere by adding one entry.
 *
 * This module imports nothing, so a package that only needs the list can read
 * it without the contract's schemas.
 */
export interface CheckScenarioSpec {
  /** The word `check.sh` takes as its first argument. */
  readonly name: string;
  /** One line for a person choosing a check. */
  readonly summary: string;
  /** How long a passing run takes on the game host, in seconds, sync excluded. */
  readonly expected_seconds: number;
  /**
   * The run's own deadline (`check.sh --timeout`): a run that has not finished
   * by then ends as `timeout`. Whoever started the container waits
   * `CHECK_OUTER_GRACE_SECONDS` longer before removing it.
   */
  readonly timeout_seconds: number;
  /**
   * `none`: the container has no network and the engine runs with `-noBackend`.
   * `outbound`: the engine needs Bohemia's backend for its REST API, so the
   * container gets outbound network and no published port; inside it the
   * addon's origin is pinned to a loopback capture endpoint.
   */
  readonly network: "none" | "outbound";
  /**
   * What `kind` says for this scenario. `kind` is the contract's field from
   * before scenarios had names; it tells a compile-only run from one that
   * runs the game.
   */
  readonly kind: "compile" | "smoke";
}

export const CHECK_SCENARIOS = [
  {
    name: "smoke",
    summary: "Compile, load the Conflict world, run the smoke runner and take the first base",
    expected_seconds: 85,
    timeout_seconds: 240,
    network: "none",
    kind: "smoke",
  },
  {
    name: "compile",
    summary: "Stop as soon as the scripts compile",
    expected_seconds: 3,
    timeout_seconds: 150,
    network: "none",
    kind: "compile",
  },
  {
    name: "chain",
    summary: "The smoke run, then two more bases that were out of radio range at the start",
    expected_seconds: 180,
    timeout_seconds: 480,
    network: "none",
    kind: "smoke",
  },
  {
    name: "seize",
    summary: "The bridge orders two squads to attack the nearest enemy base until it is friendly",
    expected_seconds: 120,
    timeout_seconds: 400,
    network: "outbound",
    kind: "smoke",
  },
  {
    name: "combat",
    summary:
      "Four squads staged out of contact attack a base the FIA patrols defend, by strength rules",
    expected_seconds: 730,
    timeout_seconds: 900,
    network: "outbound",
    kind: "smoke",
  },
  {
    name: "capture",
    summary: "The unmodified bridge against a loopback endpoint that scripts a tour of orders",
    expected_seconds: 60,
    timeout_seconds: 240,
    network: "outbound",
    kind: "smoke",
  },
  {
    name: "stats",
    summary: "The bridge spawns four squads and the server logs its own load figures for a minute",
    expected_seconds: 105,
    timeout_seconds: 240,
    network: "outbound",
    kind: "smoke",
  },
] as const satisfies ReadonlyArray<CheckScenarioSpec>;

export type CheckScenarioName = (typeof CHECK_SCENARIOS)[number]["name"];

/** The names, in the order a person is offered them. */
export const CHECK_SCENARIO_NAMES = CHECK_SCENARIOS.map((scenario) => scenario.name) as [
  CheckScenarioName,
  ...Array<CheckScenarioName>,
];

/** How long after a run's own deadline its container is removed. */
export const CHECK_OUTER_GRACE_SECONDS = 30;

/** The entry for a name, or `undefined` for a name this list does not have. */
export const checkScenario = (name: string): CheckScenarioSpec | undefined =>
  CHECK_SCENARIOS.find((scenario) => scenario.name === name);

/** The entry for a name of the list. */
export const scenarioOf = (name: CheckScenarioName): CheckScenarioSpec =>
  checkScenario(name) ?? CHECK_SCENARIOS[0];

/** The longest a container of any scenario may live. */
export const LONGEST_CHECK_SECONDS =
  Math.max(...CHECK_SCENARIOS.map((scenario) => scenario.timeout_seconds)) +
  CHECK_OUTER_GRACE_SECONDS;

/** "about 5 s", "about 1 min 25 s", "about 3 min". */
export const expectedDuration = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes === 0) return `about ${rest} s`;
  return rest === 0 ? `about ${minutes} min` : `about ${minutes} min ${rest} s`;
};
