// A Tear host over the operator's pages as they show what they were told: the
// tab and the edge of `war-room.ts` in front of the built app Worker. The
// app's bindings to the Commander, inference and the host agent lead here, and
// what each of them answers comes from the stand-in of the command line's
// models (`operator-origin.ts`): the app passes a service's answer on as the
// operator API's (`packages/operator-api/README.md`). One visit is one new tab.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { host } from "@anomaly/tear/mbt";

import {
  FACTION,
  SESSION,
  operatorOrigin,
  type OperatorOrigin,
  type Told,
} from "../../support/operator-origin.ts";
import { deployedWith, type StackInfo } from "../../support/stack.ts";
import { Edge, type Look, type Marker, settled, Tab } from "../../support/war-room.ts";
import { signer } from "./gate.ts";

export interface Visit {
  readonly path: string;
  /** What the services answer it, where that is not the stand-in's fixed answer. */
  readonly told: ReadonlyArray<Told>;
  /** The controls the owner presses, in turn, by their names or how those begin. */
  readonly press: ReadonlyArray<string>;
  /** So much of the page's own time passes after that, in which it reads again, and what has changed until then. */
  readonly later?: { readonly ms: number; readonly told: ReadonlyArray<Told> };
  /**
   * The computer or the phone sleeps this long after that, with the page open, and wakes in a
   * network that answers nothing yet.
   */
  readonly sleepsMs?: number;
}

export interface Shown {
  readonly look: Look;
  readonly markers: ReadonlyArray<Marker>;
  /** The controls of `press` that were not to be had. */
  readonly missing: ReadonlyArray<string>;
  /** What the services were asked for it, as `<path>?<query>`, the query's names in alphabetical order. */
  readonly reads: ReadonlyArray<string>;
  /** What they were asked to change. */
  readonly writes: ReadonlyArray<{ readonly route: string; readonly body: object | null }>;
}

export const WAR_ROOM = `/sessions/${SESSION}/${FACTION}`;

/** The app's three services as one stand-in, each under the name of its binding. */
interface Services {
  readonly url: string;
  readonly origin: OperatorOrigin;
  /** The visit the app works for, by its token: a service is not told. */
  readonly asking: { token: string };
}

/** The route of the operator API that passes on what this route of a service answers. */
const passedOnAt = (binding: string, path: string): string => {
  if (path === "/revision" || binding === "COMMANDER") return path;
  if (binding === "INFERENCE") return `/models${path}`;
  return path === "/server" ? "/host/status" : `/host${path}`;
};

/** What the service said, by what the operator API makes of it. */
const said = (binding: string, path: string, passedOn: Record<string, unknown>): unknown => {
  // Every service has `{ code, message }` where the operator API has an envelope.
  if ("error" in passedOn) return passedOn["error"];
  if (path === "/revision") return passedOn[binding.toLowerCase()];
  return binding === "HOST_AGENT" && path === "/server" ? passedOn["server"] : passedOn;
};

const startServices = async (): Promise<Services> => {
  const origin = await operatorOrigin();
  const asking = { token: "" };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://services");
      const [, binding = "", path = ""] = /^\/([A-Z_]+)\/v1(\/.*)$/.exec(url.pathname) ?? [];
      void fetch(`${origin.url}/api/operator${passedOnAt(binding, path)}${url.search}`, {
        method: request.method ?? "GET",
        headers: { "cf-access-token": asking.token },
        ...(chunks.length > 0 ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
      }).then(async (answer) => {
        const own = said(binding, path, (await answer.json()) as Record<string, unknown>);
        // The fixed answer has no revision of the services: a Worker from before that route.
        response.writeHead(own === null ? 404 : answer.status, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify(own));
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, origin, asking };
};

export interface Bench {
  readonly services: Services;
  readonly app: StackInfo;
  readonly jwt: () => Promise<string | null>;
  /** Settles when the app has done all it was asked so far. */
  worked: Promise<unknown>;
  /** What a page shows is decided by the visit alone, so each distinct one happens once per test process. */
  readonly done: Map<string, Promise<Shown>>;
}

const start = async (): Promise<Bench> => {
  const services = await startServices();
  const app = await deployedWith({ services: services.url });
  const { jwt } = await signer(app);
  return { services, app, jwt: () => jwt("owner"), worked: Promise.resolve(), done: new Map() };
};

let bench: Promise<Bench> | undefined;
let visits = 0;

/** How much faster than the wall the clock of a page runs that waits. */
const SPEED = 40;

const visit = async (current: Bench, wanted: Visit): Promise<Shown> => {
  const { path, told, press, later, sleepsMs } = wanted;
  const { origin } = current.services;
  visits += 1;
  const token = `tear.page.${visits}`;
  origin.tell(token, told);
  const edge = await Edge.open(
    {
      info: current.app,
      accessJwt: current.jwt,
      // One request at a time, so that what the app then asks is asked for this visit.
      inTurn: (work) => {
        const answer = current.worked.then(() => {
          current.services.asking.token = token;
          return work();
        });
        current.worked = answer.catch(() => {});
        return answer;
      },
    },
    SESSION,
  );
  const tab = await Tab.open(`${edge.origin}${path}`, later === undefined ? 1 : SPEED);
  if (later !== undefined) tab.readsThrough(edge);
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
    if (later !== undefined) {
      origin.tell(token, [...later.told, ...told]);
      await tab.passes(later.ms);
      await settled({ edge, tab });
    }
    if (sleepsMs !== undefined) {
      await tab.visibility(true);
      await tab.later(sleepsMs);
      edge.link = "hold";
      await tab.visibility(false);
      // The page draws an age once a second.
      await tab.passes(1_500);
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
    open: () => (bench ??= start()),
    act: (current, wanted) => Promise.all(wanted.map((each) => once(current, each))),
    settle: async () => {},
    observe: async () => null,
  });
