// Pass 1. A deployment whose secrets were not set, or are blank, is closed, not
// open (`apps/stavka/README.md`, "Configuration"): each setting names who gets
// in, so without it nobody does.
//
// - unset-lets-nobody-in: without `ACCESS_AUD` every request is 503; without
//   `OWNER_EMAILS` nobody is an owner; without `GAME_BEARER` the game ingress
//   is 503, whatever bearer comes.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { deployedWith, type StackInfo } from "../support/stack.ts";
import {
  type Bearer,
  errorCode,
  type Identity,
  send,
  signer,
  type Signer,
} from "./support/gate.ts";

type Unset = "ACCESS_AUD" | "OWNER_EMAILS and GAME_BEARER";
type Answered = readonly [status: number, code: string | null];

interface Act {
  readonly unset: Unset;
  readonly as: Identity;
  readonly path: string;
  readonly bearer: Bearer | "blank";
}

const INGRESS = "/api/tick";

interface App {
  readonly info: StackInfo;
  readonly signer: Signer;
}
const apps = new Map<Unset, Promise<App>>();
const appOf = (unset: Unset): Promise<App> => {
  const known = apps.get(unset);
  if (known !== undefined) return known;
  const app = deployedWith({
    app:
      unset === "ACCESS_AUD"
        ? { ACCESS_AUD: null }
        : // A secret with nothing but white space in it is as good as unset.
          { OWNER_EMAILS: null, GAME_BEARER: "\n" },
  }).then(async (info) => ({ info, signer: await signer(info) }));
  apps.set(unset, app);
  return app;
};

const deployments = host<null, Act, Answered, null>({
  async open() {
    await Promise.all([appOf("ACCESS_AUD"), appOf("OWNER_EMAILS and GAME_BEARER")]);
    return null;
  },
  async act(_, { unset, as, path, bearer }) {
    const app = await appOf(unset);
    const ingress = path === INGRESS;
    const answer = await send(app.info, {
      method: ingress ? "POST" : "GET",
      path,
      transport: "http",
      jwt: await app.signer.jwt(as),
      bearer: bearer === "blank" ? "none" : bearer,
      origin: "none",
      headers: bearer === "blank" ? { authorization: "Bearer  " } : {},
      ...(ingress ? { body: "{}", contentType: "application/x-www-form-urlencoded" } : {}),
    });
    return [answer.status, errorCode(answer.body)];
  },
  settle: async () => {},
  observe: async () => null,
});

const PEOPLE = ["owner", "stranger"] as const;
const BEARERS = ["game", "wrong", "none", "blank"] as const;

export default test<Act, undefined, { deployments: typeof deployments }>({
  id: "app-unset-settings",
  maxSteps: 10,
  hosts: { deployments },
  choices: (): Choice<Act>[] => [
    // The JWT of another application of the same team is the one to fear.
    ...(["owner", "wrong-audience", "none"] as const).flatMap((as) =>
      ["/", "/api/operator/me"].map((path) =>
        choice<Act>({ unset: "ACCESS_AUD", as, path, bearer: "none" }),
      ),
    ),
    ...PEOPLE.flatMap((as) =>
      ["/api/operator/me", "/api/operator/sessions"].map((path) =>
        choice<Act>({ unset: "OWNER_EMAILS and GAME_BEARER", as, path, bearer: "none" }),
      ),
    ),
    ...BEARERS.map((bearer) =>
      choice<Act>({
        unset: "OWNER_EMAILS and GAME_BEARER",
        as: "service",
        path: INGRESS,
        bearer,
      }),
    ),
  ],
  act(w, act) {
    w.hosts.deployments.send(act);
  },
  reply(_w, sent, raw) {
    const act = sent.action as Act;
    const [status, code] = raw as Answered;
    const noOwner = act.unset === "OWNER_EMAILS and GAME_BEARER" && act.path !== INGRESS;
    expect({ ...act, status, code }, "unset-lets-nobody-in").toEqual({
      ...act,
      status: noOwner ? 403 : 503,
      code: noOwner ? "OWNER_REQUIRED" : code,
    });
  },
});
