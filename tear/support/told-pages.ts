// A Tear host over the operator's pages as they show what they were told: the
// tab and the edge of `war-room.ts` in front of the stand-in origin of the
// command line's models (`operator-origin.ts`). No Worker runs, so a page is
// read in any state the operator API can answer. One visit is one new tab.
import { host } from "@anomaly/tear/mbt";

import {
  FACTION,
  SESSION,
  operatorOrigin,
  type OperatorOrigin,
  type Told,
} from "./operator-origin.ts";
import { Edge, type Look, type Marker, settled, Tab } from "./war-room.ts";

export interface Visit {
  readonly path: string;
  /** What the operator API answers it, where that is not the stand-in's fixed answer. */
  readonly told: ReadonlyArray<Told>;
  /** The controls the owner presses, in turn, by their names or how those begin. */
  readonly press: ReadonlyArray<string>;
  /** So much of the page's own time passes after that, in which it reads again. */
  readonly passesMs?: number;
}

export interface Shown {
  readonly look: Look;
  readonly markers: ReadonlyArray<Marker>;
  /** The controls of `press` that were not to be had. */
  readonly missing: ReadonlyArray<string>;
  /** What the page read from the API, as `<path>?<query>`, the query's names in alphabetical order. */
  readonly reads: ReadonlyArray<string>;
  /** What the page asked the API to change. */
  readonly writes: ReadonlyArray<{ readonly route: string; readonly body: object | null }>;
}

export const WAR_ROOM = `/sessions/${SESSION}/${FACTION}`;

export interface Bench {
  readonly origin: OperatorOrigin;
  /** What a page shows is decided by the visit alone, so each distinct one happens once per test process. */
  readonly done: Map<string, Promise<Shown>>;
}

let bench: Promise<Bench> | undefined;
let visits = 0;

/** How much faster than the wall the clock of a page runs that waits. */
const SPEED = 40;

const visit = async ({ origin }: Bench, wanted: Visit): Promise<Shown> => {
  const { path, told, press, passesMs } = wanted;
  visits += 1;
  const token = `tear.page.${visits}`;
  origin.tell(token, told);
  const edge = await Edge.open(
    { info: { appUrl: origin.url }, accessJwt: async () => token },
    SESSION,
  );
  const tab = await Tab.open(`${edge.origin}${path}`, passesMs === undefined ? 1 : SPEED);
  if (passesMs !== undefined) tab.readsThrough(edge);
  try {
    // The shell reads who is signed in, and only then opens the page.
    while (!edge.signedIn) await tab.rest();
    await settled({ edge, tab });
    const missing: string[] = [];
    for (const button of press) {
      const { controls } = await tab.look();
      const name = controls.includes(button)
        ? button
        : controls.find((each) => each.startsWith(button));
      if (name === undefined || !(await tab.press(name))) missing.push(button);
      await settled({ edge, tab });
    }
    if (passesMs !== undefined) {
      await tab.passes(passesMs);
      await settled({ edge, tab });
    }
    const asked = origin.seen.filter((request) => request.token === token);
    return {
      look: await tab.look(),
      markers: await tab.markers(),
      missing,
      reads: asked
        .filter(({ method }) => method === "GET")
        .map((request) => {
          const query = new URLSearchParams(request.query);
          query.sort();
          return `${request.path}?${query}`;
        }),
      writes: asked
        .filter(({ method }) => method !== "GET")
        .map(({ method, path: written, body }) => ({
          route: `${method} ${written}`,
          body: body as object | null,
        })),
    };
  } finally {
    await tab.close();
    await edge.close();
  }
};

const once = (current: Bench, wanted: Visit): Promise<Shown> => {
  const key = JSON.stringify(wanted);
  const known = current.done.get(key) ?? visit(current, wanted);
  current.done.set(key, known);
  return known;
};

/** One action is some visits, made together: each is a process of its own. */
export const toldPages = () =>
  host<Bench, ReadonlyArray<Visit>, ReadonlyArray<Shown>, null>({
    open: () => (bench ??= operatorOrigin().then((origin) => ({ origin, done: new Map() }))),
    act: (current, wanted) => Promise.all(wanted.map((each) => once(current, each))),
    settle: async () => {},
    observe: async () => null,
  });
