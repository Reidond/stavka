// Pass 1. The forms by which the owner spends money and ends games
// (`PRODUCT.md` section 6, `packages/operator-api/README.md`), in the built
// web client: a daily cap, an AI grant, the end of a mission, the game
// server's restart and stop, and a build's install. The API takes each or
// refuses it.
//
// - sent-as-filled: the form sends one request with what the owner typed, and
//   none while a field is not a valid number.
// - refusal-shown: a refusal's code and message are on the page.
// - ready-again: once there is an answer, good or bad, the button can be
//   pressed again.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { BUILD, FACTION, SESSION } from "../support/operator-origin.ts";
import { ONE_BUILD, ownerPages, type Visit, type Visited } from "../support/owner-page.ts";

const O = "/api/operator";
const H = `${O}/host`;
const S = `${O}/sessions/${SESSION}/factions/${FACTION}`;
/** The epoch and the mapping the stand-in origin has. */
const EPOCH = 3;
const SERGEANT = { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 2 };
const COMMANDER = { model: "anthropic/claude-x-1", daily_spend_cap_usd: 10 };

interface Form {
  readonly page: Visit["page"];
  readonly open: ReadonlyArray<string>;
  readonly fill: Visit["fill"];
  /** The button that sends it. */
  readonly press: string;
  readonly route: readonly [method: string, path: string];
  /** The body it sends; `undefined` while a field is not valid. */
  readonly body: unknown;
  /** How the API may refuse it. */
  readonly refusal: { readonly status: number; readonly code: string; readonly probes?: true };
  /** The button that is there again after an answer. */
  readonly again: { readonly taken: string; readonly refused: string };
}

const cap = (typed: string, value: number | undefined): Form => ({
  page: "models",
  open: [],
  // The fields are in the order of the tiers: sergeant, commander, heavy.
  fill: [{ name: "Daily cap, USD", nth: 1, value: typed }],
  press: "Save mapping",
  route: ["PUT", `${O}/models/tiers`],
  body:
    value === undefined
      ? undefined
      : {
          "stavka/sergeant": SERGEANT,
          "stavka/commander": { ...COMMANDER, daily_spend_cap_usd: value },
          "stavka/heavy": null,
        },
  refusal: { status: 409, code: "PROBE_REJECTED", probes: true },
  again: { taken: "Save mapping", refused: "Save mapping" },
});

const grant = (budget: string, minutes: string, valid = true): Form => ({
  page: "session",
  open: ["Renew grant"],
  fill: [
    { name: "Request budget", value: budget },
    { name: "Expires after (minutes)", value: minutes },
  ],
  press: "Grant",
  route: ["PUT", `${S}/grant`],
  body: valid
    ? {
        mission_epoch: EPOCH,
        request_budget: Number(budget),
        expires_in_minutes: Number(minutes),
      }
    : undefined,
  refusal: { status: 409, code: "STALE_EPOCH" },
  again: { taken: "Renew grant", refused: "Grant" },
});

const server = (opens: string, press: string, path: string): Form => ({
  page: "host",
  open: [opens],
  fill: [],
  press,
  route: ["POST", `${H}/server/${path}`],
  body: null,
  refusal: { status: 409, code: "BUSY" },
  again: { taken: opens, refused: opens },
});

const FORMS: Readonly<Record<string, Form>> = {
  "raise a cap": cap("12.5", 12.5),
  "close a tier": cap("0", 0),
  "no cap": cap("", undefined),
  "a cap below zero": cap("-1", undefined),
  "grant for two hours": grant("500", "120"),
  "grant one request": grant("1", "5"),
  "grant no request": grant("0", "5", false),
  "grant for no time": grant("5", "0", false),
  "end the mission": {
    page: "session",
    open: ["End mission"],
    fill: [],
    press: "End mission and write the debrief",
    route: ["POST", `${S}/end`],
    body: { mission_epoch: EPOCH },
    refusal: { status: 409, code: "STALE_EPOCH" },
    again: { taken: "End mission", refused: "End mission and write the debrief" },
  },
  "restart the server": server("Restart", "Restart server", "restart"),
  "stop the server": server("Stop", "Stop server", "stop"),
  "install a build": {
    page: "host",
    open: [],
    fill: [{ name: "Wait for the bridge, seconds", value: "30" }],
    press: "Install and restart",
    route: ["POST", `${H}/server/addon/start`],
    body: { build: BUILD, wait_seconds: 30 },
    refusal: { status: 409, code: "BUSY" },
    again: { taken: "Install", refused: "Install" },
  },
};
const NAMES = Object.keys(FORMS);

interface Act {
  readonly form: string;
  readonly refused: boolean;
}

const page = ownerPages();

export default test<Act, { last: Act | null }, { page: typeof page }>({
  id: "app-owner-forms",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ last: null }),
  choices: (): Choice<Act>[] =>
    NAMES.flatMap((form) =>
      FORMS[form]?.body === undefined
        ? [choice<Act>({ form, refused: false })]
        : [choice<Act>({ form, refused: false }), choice<Act>({ form, refused: true })],
    ),
  act(w, action) {
    w.state.last = action;
    const form = FORMS[action.form] as Form;
    const said = action.refused ? form.refusal : null;
    w.hosts.page.send({
      page: form.page,
      told: [
        ONE_BUILD,
        ...(said === null ? [] : [{ route: form.route.join(" "), answers: [said] }]),
      ],
      open: form.open,
      fill: form.fill,
      press: form.press === "Install and restart" ? ["Install", form.press] : [form.press],
      until: {
        texts: said === null ? [] : [said.code],
        control: action.refused ? form.again.refused : form.again.taken,
      },
    });
  },
  reply(w, _sent, raw) {
    const { pressed, sent, text, controls } = raw as Visited;
    const action = w.state.last;
    if (action === null) return;
    const { route, body, refusal, again } = FORMS[action.form] as Form;
    const [method, path] = route;
    expect({ pressed, sent }, "sent-as-filled").toEqual(
      body === undefined
        ? { pressed: false, sent: [] }
        : { pressed: true, sent: [{ method, path, body }] },
    );
    if (body === undefined) return;
    const shown = `the stand-in says ${refusal.code} (${refusal.code})`;
    expect(text.includes(shown), "refusal-shown").toEqual(action.refused);
    const button = action.refused ? again.refused : again.taken;
    expect({ button, ready: controls.includes(button) }, "ready-again").toEqual({
      button,
      ready: true,
    });
  },
  check() {},
});
