// Pass 1. The forms by which the owner spends money and ends games
// (`PRODUCT.md` section 6, `apps/stavka/README.md`): a tier's model and daily
// cap, an AI grant, the end of a mission, and the game server's restart, stop
// and install. The tab is the built client over the built Workers and the
// built host agent (`../support/owner-pages.ts`), so what refuses a form is
// what refuses it in production: the provider a new model's probe, the
// Commander an epoch that is over, the host agent a server that is taken.
//
// - sent-as-filled: a form sends one request with what the owner typed, and
//   none while a field is not a valid number.
// - refusal-shown: a refusal's message and code are on the page, and nothing
//   of the kind when the form was taken. A refused save names the model.
// - ready-again: once there is an answer, good or bad, the form can be used
//   again.
// - a-button-says-which-build: each build has its own install button, and its
//   name is the build that the dialog then asks about.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  type Call,
  type Mapping,
  ownerPages,
  type Pressed,
  sessionPath,
  type Snap,
  type Tier,
} from "../support/owner-pages.ts";

const H = "/api/operator/host/server";

/** The tiers in the order of the page's fields. */
const TIERS: ReadonlyArray<Tier> = ["stavka/sergeant", "stavka/commander", "stavka/heavy"];
/** For each tier, a model with a listed price that the stack does not start with. */
const OTHER_MODEL: Readonly<Record<Tier, string>> = {
  "stavka/sergeant": "typesafe/jev-1.14.0",
  "stavka/commander": "anthropic/claude-haiku-5.5",
  "stavka/heavy": "anthropic/claude-haiku-5.5",
};

type Act =
  | {
      readonly op: "save";
      readonly tier: Tier;
      readonly cap: string;
      /** The model typed over the saved one, if any, and what the provider says to its probe. */
      readonly model: "kept" | "answers" | "refused";
    }
  /** `over`: the next mission begins while the dialog is open. */
  | {
      readonly op: "grant";
      readonly budget: string;
      readonly minutes: string;
      readonly over: boolean;
    }
  | { readonly op: "end"; readonly over: boolean }
  /** `taken`: somebody else is at work on the server. */
  | { readonly op: "restart" | "stop"; readonly taken: boolean }
  | { readonly op: "install"; readonly wait: string; readonly taken: boolean };

/** What the page must have sent, and how it must stand after that. */
interface Due {
  /** The request; `null` while a field is not valid. */
  readonly sent: { readonly method: string; readonly path: string; readonly body: unknown } | null;
  readonly refusal: string | null;
  /** The button that can be used again; `null` where the form is over with. */
  readonly again: string | null;
}

interface State {
  act: Act | null;
  /** The writes before this form, the mission and the mapping it was filled in for. */
  before: {
    readonly sent: number;
    readonly epoch: number;
    readonly tiers: Mapping;
    readonly savedAtMs: number | null;
  } | null;
  /** The last button pressed: whether it could be, and in which dialog. */
  last: Pressed | null;
  /** The name of the button that asked for the install. */
  asked: string | null;
}

const number = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text));
const wholeFrom = (least: number, most: number, text: string): boolean =>
  Number.isInteger(number(text)) && number(text) >= least && number(text) <= most;

/** What the owner does for each form: the page, the dialog, the fields, then the button that sends it. */
const steps = (act: Act): ReadonlyArray<Call> => {
  const press = (name: string): Call => ({ as: "press", name });
  const fill = (name: string, value: string, nth = 0): Call => ({ as: "fill", name, nth, value });
  switch (act.op) {
    case "save": {
      const nth = TIERS.indexOf(act.tier);
      return [
        { as: "refuse", model: act.model === "refused" ? OTHER_MODEL[act.tier] : null },
        { as: "open", page: "models" },
        ...(act.model === "kept" ? [] : [fill("Exact model", OTHER_MODEL[act.tier], nth)]),
        fill("Daily cap, USD", act.cap, nth),
        press("Save mapping"),
      ];
    }
    case "grant":
      return [
        { as: "mission" },
        { as: "open", page: "session" },
        press("Grant AI"),
        fill("Request budget", act.budget),
        fill("Expires after (minutes)", act.minutes),
        ...(act.over ? [{ as: "mission" } as const] : []),
        press("Grant"),
      ];
    case "end":
      return [
        { as: "mission" },
        { as: "open", page: "session" },
        press("End mission"),
        ...(act.over ? [{ as: "mission" } as const] : []),
        press("End mission and write the debrief"),
      ];
    default: {
      const buttons = {
        restart: [press("Restart"), press("Restart server")],
        stop: [press("Stop"), press("Stop server")],
        install: [
          { as: "press", name: "Install", begins: true } as const,
          press("Install and restart"),
        ],
      }[act.op];
      return [
        { as: "open", page: "host" },
        ...(act.op === "install" ? [fill("Wait for the bridge, seconds", act.wait)] : []),
        ...(act.taken ? [{ as: "server-taken", taken: true } as const] : []),
        ...buttons,
        ...(act.taken ? [{ as: "server-taken", taken: false } as const] : []),
      ];
    }
  }
};

const due = (act: Act, { before, last }: State, session: string): Due => {
  const { epoch, tiers, savedAtMs } = before!;
  // Each form of a mission starts one of its own.
  const mission = { mission_epoch: epoch + 1 };
  switch (act.op) {
    case "save": {
      const cap = number(act.cap);
      const saved = tiers[act.tier]!.model;
      const model = act.model === "kept" ? saved : OTHER_MODEL[act.tier];
      return {
        sent:
          Number.isFinite(cap) && cap >= 0
            ? {
                method: "PUT",
                path: "/api/operator/models/tiers",
                // A save names the mapping the page read (`packages/inference-api/README.md`).
                body: {
                  ...tiers,
                  [act.tier]: { model, daily_spend_cap_usd: cap },
                  expected_updated_at_ms: savedAtMs,
                },
              }
            : null,
        // Only a model that is not the saved one is probed.
        refusal: act.model === "refused" && model !== saved ? "PROBE_REJECTED" : null,
        again: "Save mapping",
      };
    }
    case "grant":
      return {
        sent:
          wholeFrom(1, Infinity, act.budget) && wholeFrom(1, Infinity, act.minutes)
            ? {
                method: "PUT",
                path: `${sessionPath(session)}/grant`,
                body: {
                  ...mission,
                  request_budget: number(act.budget),
                  expires_in_minutes: number(act.minutes),
                },
              }
            : null,
        refusal: act.over ? "STALE_EPOCH" : null,
        again: act.over ? "Grant" : "Renew grant",
      };
    case "end":
      return {
        sent: { method: "POST", path: `${sessionPath(session)}/end`, body: mission },
        refusal: act.over ? "STALE_EPOCH" : null,
        again: act.over ? "End mission and write the debrief" : null,
      };
    case "install": {
      // The dialog names the build that is installed.
      const build = /^Install build (\S+)\?$/.exec(last?.dialog ?? "")?.[1];
      return {
        sent: wholeFrom(0, 300, act.wait)
          ? {
              method: "POST",
              path: `${H}/addon/start`,
              body: { build, wait_seconds: number(act.wait) },
            }
          : null,
        refusal: act.taken ? "BUSY" : null,
        again: act.taken ? `Install build ${build}` : null,
      };
    }
    default:
      return {
        sent: { method: "POST", path: `${H}/${act.op}`, body: null },
        refusal: act.taken ? "BUSY" : null,
        // A server that has been stopped can be started.
        again: act.op === "restart" ? "Restart" : act.taken ? "Stop" : "Start",
      };
  }
};

const page = ownerPages();

export default test<Act, State, { page: typeof page }>({
  id: "app-owner-forms",
  maxSteps: 7,
  hosts: { page },
  state: () => ({ act: null, before: null, last: null, asked: null }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "save",
      g.object({
        op: "save" as const,
        tier: g.element(TIERS),
        cap: g.element(["12.5", "0", "100", "-1", ""]),
        model: g.element(["kept", "answers", "refused"] as const),
      }) as never,
      2,
    ),
    generated<Act>(
      "grant",
      g.object({
        op: "grant" as const,
        budget: g.element(["500", "1", "0"]),
        minutes: g.element(["120", "5", "0.5"]),
        over: g.bool(),
      }) as never,
      2,
    ),
    choice<Act>({ op: "end", over: false }),
    choice<Act>({ op: "end", over: true }),
    generated<Act>(
      "server",
      g.object({
        op: g.element(["restart", "stop"] as const),
        taken: g.bool(),
      }) as never,
    ),
    generated<Act>(
      "install",
      g.object({
        op: "install" as const,
        wait: g.element(["30", "0", "301"]),
        taken: g.bool(),
      }) as never,
    ),
  ],
  act(w, action) {
    const { sent, epoch, tiers, savedAtMs } = w.snapshots.page as Snap;
    w.state.act = action;
    w.state.before = { sent: sent.length, epoch, tiers, savedAtMs };
    for (const call of steps(action)) w.hosts.page.send(call);
  },
  reply(w, sent, raw) {
    if (sent.action.as !== "press") return;
    w.state.last = raw as Pressed;
    if (sent.action.begins) w.state.asked = w.state.last.name;
  },
  check(w) {
    const { act, before, last } = w.state;
    if (act === null || before === null) return;
    const { look, sent, session } = w.snapshots.page;
    const { sent: request, refusal, again } = due(act, w.state, session);
    const made = sent.slice(before.sent);
    if (act.op === "install" && last?.dialog) {
      expect(`${w.state.asked}?`, "a-button-says-which-build").toEqual(last.dialog);
    }
    expect(
      {
        pressed: last?.pressed,
        sent: made.map(({ method, path, body }) => ({ method, path, body })),
      },
      "sent-as-filled",
    ).toEqual({ pressed: request !== null, sent: request === null ? [] : [request] });
    if (request === null) return;
    const said = made[0]?.refusal ?? null;
    // The stand-in answers a probe at once: one that ran into its deadline
    // says that the machine stood still (`Stack.saveTiers`), nothing of the page.
    if (said?.probes?.some(({ status }) => status === "timeout") === true) return;
    expect(
      {
        refusal: said?.code ?? null,
        shown:
          said === null ||
          (look.text.includes(`${said.message} (${said.code})`) &&
            (act.op !== "save" || said.message.includes(OTHER_MODEL[act.tier]))),
        // A failed call's alert ends with its code; the End mission dialog has one of its own.
        failures: look.alerts.some((said) => /\([A-Z_]+\)$/.test(said)),
      },
      "refusal-shown",
    ).toEqual({ refusal, shown: true, failures: refusal !== null });
    if (again === null) return;
    expect({ again, usable: look.controls.includes(again) }, "ready-again").toEqual({
      again,
      usable: true,
    });
  },
});
