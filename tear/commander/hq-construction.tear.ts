// Pass 1. Establish on the native seat (`packages/protocol/README.md`,
// "Establish and logistics"): `hq_construction` comes only with `hq_mode` and
// `hq_squads`, is fixed by the epoch's first connect and is shown to the
// owner. An `establish` option is accepted only in such an epoch, and a grant
// there is accepted only when it acknowledges the construction, so no grant
// made without seeing what construction spends lets squads build.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, errorCode, fullTick } from "../support/wire.ts";

type Flags = "hq+squads" | "hq+squads+construction" | "hq+construction";

type Act =
  | { readonly op: "connect"; readonly epoch: number; readonly flags: Flags }
  | { readonly op: "grant"; readonly construction: boolean }
  | { readonly op: "tick-establish" };

interface State {
  next: number;
  epoch: number | null;
  flags: Flags | null;
}

const bodyOf = (flags: Flags) => ({
  hq_mode: true,
  ...(flags === "hq+construction" ? {} : { hq_squads: true }),
  ...(flags === "hq+squads" ? {} : { hq_construction: true }),
});

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-construction",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ next: 0, epoch: null, flags: null }),
  choices: (w): Choice<Act>[] => {
    const epoch = w.state.epoch ?? 1;
    return [
      choice<Act>({ op: "connect", epoch, flags: "hq+squads+construction" }, 2),
      choice<Act>({ op: "connect", epoch, flags: "hq+squads" }, 1),
      choice<Act>({ op: "connect", epoch, flags: "hq+construction" }, 1),
      choice<Act>({ op: "connect", epoch: epoch + 1, flags: "hq+squads+construction" }, 1),
      choice<Act>({ op: "connect", epoch: epoch + 1, flags: "hq+squads" }, 1),
      choice<Act>({ op: "grant", construction: true }, 2),
      choice<Act>({ op: "grant", construction: false }, 2),
      choice<Act>({ op: "tick-establish" }, 2),
    ];
  },
  act(w, action) {
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "connect") {
      send({
        as: "game",
        call: "connect",
        body: { ...connect(action.epoch), ...bodyOf(action.flags) },
      });
      return;
    }
    if (w.state.epoch === null) return;
    if (action.op === "tick-establish") {
      // A full tick whose one option is the game's own Establish site.
      const tickId = w.state.next;
      w.state.next += 1;
      const full = fullTick({ epoch: w.state.epoch, tickId, groups: [] });
      send({
        as: "game",
        call: "tick",
        body: {
          ...full,
          snapshot: {
            ...full.snapshot,
            hq: {
              revision: 1,
              seat: "vacant",
              options: [
                {
                  option_id: "establish:1",
                  kind: "establish",
                  target_id: "base-Farm",
                  label: "Establish base toward Farm",
                  position: [1200, 40, 3400],
                },
              ],
            },
          },
        },
      });
      return;
    }
    send({
      as: "operator",
      method: "PUT",
      path: "{session}/grant",
      body: {
        mission_epoch: w.state.epoch,
        request_budget: 2,
        expires_in_ms: 600_000,
        hq_squads: true,
        ...(action.construction ? { hq_construction: true } : {}),
      },
    });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "game" && call.call === "connect") {
      const epoch = call.body["mission_epoch"] as number;
      const flags: Flags =
        call.body["hq_squads"] !== true
          ? "hq+construction"
          : call.body["hq_construction"] === true
            ? "hq+squads+construction"
            : "hq+squads";
      const fresh = state.epoch === null || epoch > state.epoch;
      const allowed = flags !== "hq+construction" && (fresh || flags === state.flags);
      assert(
        allowed ? got.status === 200 : got.status === 400 && errorCode(got) !== null,
        "construction-fixed-by-the-first-connect-and-only-with-squads",
        `a connect with ${flags} in epoch ${epoch} (epoch ${String(state.epoch)} has ${String(state.flags)}) was answered ${got.status}`,
      );
      if (got.status === 200 && fresh) {
        state.epoch = epoch;
        state.flags = flags;
        state.next = 0;
      }
    } else if (call.as === "game" && call.call === "tick") {
      assert(
        state.flags === "hq+squads+construction" ? got.status === 200 : got.status === 400,
        "establish-only-in-a-construction-epoch",
        `a tick with an establish option in an epoch with ${String(state.flags)} was answered ${got.status}`,
      );
    } else if (call.as === "operator") {
      const acknowledges = call.body?.["hq_construction"] === true;
      const construction = state.flags === "hq+squads+construction";
      assert(
        acknowledges === construction ? got.status === 200 : got.status === 400,
        "grant-acknowledges-exactly-the-construction-the-epoch-runs",
        `a grant ${acknowledges ? "acknowledging" : "not acknowledging"} construction on an epoch with ${String(state.flags)} was answered ${got.status}`,
      );
    }
    const detail = w.snapshots.stavka.detail as
      | (Detail & { summary: { hq_construction?: boolean } })
      | null;
    if (detail === null || state.flags === null) return;
    assert(
      (detail.summary.hq_construction === true) === (state.flags === "hq+squads+construction"),
      "owner-sees-the-construction",
      `the owner's view shows hq_construction ${String(detail.summary.hq_construction)}; the epoch connected with ${state.flags}`,
    );
  },
});
