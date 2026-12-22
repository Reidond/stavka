// A Tear host over the operator's pages on their own: the tab of `war-room.ts`
// reads the stand-in of the operator API (`operator-origin.ts`), which answers
// what a test tells it and keeps what it was sent, so that a page can meet any
// answer (`owner-tab.ts` has the same tab over the built Workers). One trial is
// one tab.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { host } from "@anomaly/tear/mbt";

import {
  BUILD,
  type OperatorOrigin,
  operatorOrigin,
  type Seen,
  type Told,
} from "./operator-origin.ts";
import { body, type Look, serveClient, Tab } from "./war-room.ts";

/** The host has one build, and it is not the installed one. */
export const ONE_BUILD: Told = {
  route: "GET /api/operator/host/builds",
  answers: [
    {
      but: {
        builds: [
          {
            build: BUILD,
            created_at_ms: Date.now() - 86_400_000,
            size_bytes: 2_048,
            installed: false,
            commit: null,
            label: null,
            dirty: null,
          },
        ],
      },
    },
  ],
};

/** The link that leads to each page: the shell's, and the live session's on the session list. */
const LINKS = { sessions: "Sessions", models: "Models", host: "Host", session: "Open war room" };

export interface Visit {
  /** The page the tab goes to from the session list. */
  readonly page: keyof typeof LINKS;
  /** What the API answers from now on. */
  readonly told: ReadonlyArray<Told>;
  /** The controls pressed before the fields are filled, to open a dialog. */
  readonly open: ReadonlyArray<string>;
  readonly fill: ReadonlyArray<{
    readonly name: string;
    readonly nth?: number;
    readonly value: string;
  }>;
  /** The controls pressed after that. */
  readonly press: ReadonlyArray<string>;
  /** What the page is given time to show after that: texts, and a control that can be used. */
  readonly until: { readonly texts: ReadonlyArray<string>; readonly control: string };
}

export interface Visited extends Pick<Look, "text" | "controls"> {
  /** Whether every control could be pressed. */
  readonly pressed: boolean;
  /** What the visit asked the API to do, reads left out. */
  readonly sent: ReadonlyArray<Pick<Seen, "method" | "path" | "body">>;
}

export interface Trial {
  readonly origin: OperatorOrigin;
  readonly token: string;
  readonly edge: Edge;
  readonly tab: Tab;
}

const POLL_MS = 50;
/** How long a page may take to show what it was given: a read, a render. */
const SHOWN_MS = 9_000;
/** How long a control is waited for that the page may rightly keep disabled. */
const PRESSABLE_MS = 1_000;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const within = async (ms: number, holds: () => Promise<boolean>): Promise<boolean> => {
  const end = Date.now() + ms;
  while (!(await holds())) {
    if (Date.now() >= end) return false;
    await sleep(POLL_MS);
  }
  return true;
};

interface Edge {
  readonly server: Server;
  /** The writes the tab has the answer of. */
  answered: number;
}

let shared: Promise<OperatorOrigin> | null = null;
let trials = 0;

/** The origin the tab talks to: the client's files, and the stand-in behind the owner's Access session. */
const edgeOf = async (origin: OperatorOrigin, token: string): Promise<Edge> => {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    const answer = async (): Promise<void> => {
      if (!url.pathname.startsWith("/api/")) {
        await serveClient(url.origin, url.pathname, response);
        return;
      }
      const sent = await body(request);
      const upstream = await fetch(`${origin.url}${url.pathname}${url.search}`, {
        method: request.method ?? "GET",
        headers: { "cf-access-token": token },
        ...(sent.length > 0 ? { body: new Uint8Array(sent) } : {}),
      });
      const type = upstream.headers.get("content-type") ?? "application/json";
      response.writeHead(upstream.status, { "content-type": type });
      response.end(Buffer.from(await upstream.arrayBuffer()), () => {
        if (request.method !== "GET") edge.answered += 1;
      });
    };
    void answer().catch(() => response.destroy());
  });
  const edge: Edge = { server, answered: 0 };
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return edge;
};

const visit = async ({ origin, token, edge, tab }: Trial, asked: Visit): Promise<Visited> => {
  const press = async (name: string): Promise<void> => {
    if (!(await within(SHOWN_MS, () => tab.press(name)))) {
      throw new Error(`nothing to press by the name "${name}": ${(await tab.look()).text}`);
    }
  };
  // A dialog left open covers the links.
  if ((await tab.look()).dialog !== null) await tab.press("Cancel");
  await press(LINKS.sessions);
  origin.tell(token, asked.told);
  const before = origin.seen.length;
  const answered = edge.answered;
  await press(LINKS[asked.page]);
  for (const name of asked.open) await press(name);
  for (const { name, nth = 0, value } of asked.fill) {
    if (!(await within(SHOWN_MS, () => tab.fill(name, nth, value)))) {
      throw new Error(`no field "${name}": ${(await tab.look()).text}`);
    }
  }
  let pressed = true;
  for (const name of asked.press) {
    pressed &&= await within(PRESSABLE_MS, () => tab.press(name));
  }
  if (pressed && asked.press.length > 0) {
    await within(SHOWN_MS, async () => edge.answered > answered);
  }
  if (pressed) {
    await within(SHOWN_MS, async () => {
      const { text, controls } = await tab.look();
      return (
        asked.until.texts.every((each) => text.includes(each)) &&
        controls.includes(asked.until.control)
      );
    });
  }
  const { text, controls } = await tab.look();
  return {
    text,
    controls,
    pressed,
    sent: origin.seen
      .slice(before)
      .filter((seen) => seen.token === token && seen.method !== "GET")
      .map(({ method, path, body: sent }) => ({ method, path, body: sent })),
  };
};

export const ownerPages = () =>
  host<Trial, Visit, Visited, null>({
    async open() {
      const origin = await (shared ??= operatorOrigin());
      trials += 1;
      const token = `tab-${trials}`;
      const edge = await edgeOf(origin, token);
      const tab = await Tab.open(
        `http://127.0.0.1:${(edge.server.address() as AddressInfo).port}/`,
      );
      return { origin, token, edge, tab };
    },
    act: visit,
    observe: () => null,
    async close({ edge, tab }) {
      await tab.close();
      edge.server.closeAllConnections();
      await new Promise<void>((done) => edge.server.close(() => done()));
    },
  });
