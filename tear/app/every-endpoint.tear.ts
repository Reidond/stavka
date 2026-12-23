// Pass 1. Every endpoint of the operator API is the owner's alone
// (`packages/operator-api/README.md`: every group carries the owner gate).
// `owner-only.tear.ts` draws requests over a few endpoints of each group; here
// one step asks all of them the same way, so a single one left open shows.
//
// - every-endpoint-is-the-owners: no endpoint answers anyone else, by HTTP or
//   as a WebSocket upgrade, and each says why. The verified JWT alone says who
//   asks: the plain headers and the cookie that name the owner say nothing.
// - pages-need-access: without a verified identity not even the UI's page or
//   its script is served.
// - own-origin-writes: the owner's own write is refused from any origin that is
//   not exactly the app's.
// - every-endpoint-is-there: the owner reaches each of them, also when Access
//   writes the email with capitals, so none of the refusals above is that of a
//   path the app does not have.
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { type Stack, stavka } from "../support/stack.ts";
import { errorCode, type Identity, REFUSED, send, signer, type Signer } from "./support/gate.ts";

const API = "/api/operator";
const SESSION = "/sessions/tear-every/factions/OPFOR";

/** Every endpoint of the table in `packages/operator-api/README.md`; the owner's writes change nothing. */
type Endpoint = readonly [method: string, path: string, body?: string | undefined];
const ENDPOINTS: ReadonlyArray<Endpoint> = [
  ["GET", "/me"],
  ["GET", "/alarm"],
  ["GET", "/sessions"],
  ["DELETE", "/sessions/grants"],
  ["GET", SESSION],
  ["DELETE", SESSION],
  ["GET", `${SESSION}/decisions`],
  ["GET", `${SESSION}/commands`],
  ["PUT", `${SESSION}/grant`, "{}"],
  ["DELETE", `${SESSION}/grant`],
  ["PUT", `${SESSION}/mode`, "{}"],
  ["GET", `${SESSION}/decisions/d1-1`],
  ["GET", `${SESSION}/matches`],
  ["GET", `${SESSION}/matches/1`],
  ["POST", `${SESSION}/end`, "{}"],
  ["GET", `${SESSION}/debrief`],
  ["POST", `${SESSION}/debrief/rewrite`, "{}"],
  ["GET", `${SESSION}/debrief/export`],
  ["GET", "/models/tiers"],
  ["PUT", "/models/tiers", "{}"],
  ["POST", "/models/probe", "{}"],
  ["GET", "/models/usage"],
  ["GET", "/host/status"],
  ["POST", "/host/server/start"],
  ["POST", "/host/server/stop"],
  ["POST", "/host/server/restart"],
  ["POST", "/host/server/addon", "{}"],
  ["POST", "/host/server/addon/start", "{}"],
  ["GET", "/host/server/addon"],
  ["GET", "/host/builds"],
  ["POST", "/host/checks", "{}"],
  ["GET", "/host/checks"],
  ["GET", "/host/checks/r-1"],
  ["GET", "/host/logs?source=server"],
  ["GET", "/host/doctor"],
  ["GET", "/revision"],
];

/** Of the UI: its page, by two addresses, and the script that page names. */
const pagesOf = async ({ stack, signer: signs }: Trial): Promise<ReadonlyArray<string>> => {
  const page = await send(stack.info, {
    method: "GET",
    path: "/",
    transport: "http",
    jwt: await signs.jwt("owner"),
    bearer: "none",
    origin: "none",
  });
  const script = / src="(\/[^"]+)"/.exec(page.text)?.[1];
  if (script === undefined)
    throw new Error(`the page names no script: ${page.status} ${page.text}`);
  return ["/", "/models", script];
};

const OTHERS = ["stranger", "service", "none", "forged"] as const satisfies ReadonlyArray<Identity>;

/** Origins that are not the app's: another site, a look-alike of its address, a sandboxed frame. */
const ORIGINS = {
  other: () => "https://elsewhere.example",
  longer: (own: string) => `${own}.elsewhere.example`,
  otherPort: (own: string) => own.replace(/:\d+$/, ":1"),
  opaque: () => "null",
} as const satisfies Record<string, (own: string) => string>;

type Act =
  | { readonly op: "others"; readonly as: (typeof OTHERS)[number]; readonly ws: boolean }
  | { readonly op: "elsewhere"; readonly origin: keyof typeof ORIGINS }
  | { readonly op: "owner"; readonly capitals: boolean };

interface Trial {
  readonly stack: Stack;
  readonly signer: Signer;
}

interface Answered {
  readonly endpoint: string;
  readonly status: number;
  readonly code: string | null;
}

const app = host<Trial, Act, Answered[], null>({
  async open() {
    const stack = await stavka();
    return { stack, signer: await signer(stack.info) };
  },
  async act(trial, action) {
    const { signer: signs } = trial;
    const { info } = trial.stack;
    const jwt = await (action.op === "others"
      ? signs.jwt(action.as)
      : action.op === "owner" && action.capitals
        ? signs.jwt("owner", info.ownerEmail.toUpperCase())
        : signs.jwt("owner"));
    const upgrade = action.op === "others" && action.ws;
    const asked: ReadonlyArray<Endpoint> = [
      ...ENDPOINTS.map(([method, path, body]): Endpoint => [method, `${API}${path}`, body]),
      ...(action.op === "others" && REFUSED.has(action.as)
        ? (await pagesOf(trial)).map((path): Endpoint => ["GET", path])
        : []),
    ].filter(
      ([method]) =>
        (action.op !== "elsewhere" || method !== "GET") && (!upgrade || method === "GET"),
    );
    return Promise.all(
      asked.map(async ([method, path, body]) => {
        const answer = await send(info, {
          method,
          path,
          transport: upgrade ? "ws" : "http",
          jwt,
          bearer: action.op === "others" ? "game" : "none",
          origin: "none",
          ...(body === undefined ? {} : { body }),
          headers:
            action.op === "others"
              ? {
                  "cf-access-authenticated-user-email": info.ownerEmail,
                  "x-forwarded-email": info.ownerEmail,
                  cookie: `CF_Authorization=${await signs.jwt("owner")}`,
                }
              : action.op === "elsewhere"
                ? { origin: ORIGINS[action.origin](new URL(info.appUrl).origin) }
                : {},
        });
        return {
          endpoint: `${method} ${path}`,
          status: answer.status,
          code: errorCode(answer.body),
        };
      }),
    );
  },
  settle: async () => {},
  observe: async () => null,
});

export default test<Act, undefined, { app: typeof app }>({
  id: "app-every-endpoint",
  maxSteps: 6,
  hosts: { app },
  choices: (): Choice<Act>[] => [
    ...OTHERS.flatMap((as) => [false, true].map((ws) => choice<Act>({ op: "others", as, ws }, 2))),
    ...(Object.keys(ORIGINS) as Array<keyof typeof ORIGINS>).map((origin) =>
      choice<Act>({ op: "elsewhere", origin }, 2),
    ),
    choice<Act>({ op: "owner", capitals: false }),
    choice<Act>({ op: "owner", capitals: true }),
  ],
  act(w, action) {
    w.hosts.app.send(action);
  },
  reply(_w, sent, raw) {
    const answers = raw as Answered[];
    const action = sent.action as Act;
    if (action.op === "owner") {
      assert(
        answers.every(
          ({ status, code }) => status !== 401 && status !== 403 && code !== "NOT_FOUND",
        ),
        "every-endpoint-is-there",
        JSON.stringify(answers),
      );
      return;
    }
    const [status, code] =
      action.op === "elsewhere"
        ? [403, "CROSS_ORIGIN"]
        : REFUSED.has(action.as)
          ? [401, "ACCESS_REQUIRED"]
          : [403, "OWNER_REQUIRED"];
    const wrong = answers.filter((answer) => answer.status !== status || answer.code !== code);
    const ofApi = (answer: Answered): boolean => answer.endpoint.includes(` ${API}/`);
    expect(
      wrong.filter(ofApi),
      action.op === "elsewhere" ? "own-origin-writes" : "every-endpoint-is-the-owners",
    ).toEqual([]);
    expect(
      wrong.filter((answer) => !ofApi(answer)),
      "pages-need-access",
    ).toEqual([]);
  },
});
