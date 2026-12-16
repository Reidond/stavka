// Pass 1. Squads on the native seat's tasks (`packages/protocol/README.md`,
// "Squads on the seat's tasks"): `hq_squads` comes only with `hq_mode`, is
// fixed by the epoch's first connect, and is shown to the owner. A grant on
// such an epoch is accepted only when it acknowledges the squads, and a grant
// that acknowledges squads an epoch does not run is refused, so no grant
// made without seeing them lets squads act.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, type Detail, errorCode, fullTick } from "../support/wire.ts";

type Flags = "plain" | "hq" | "hq+squads" | "squads-only";

type Act =
  | { readonly op: "connect"; readonly epoch: number; readonly flags: Flags }
  | { readonly op: "grant"; readonly acknowledges: boolean }
  | { readonly op: "tick-with-reach" };

interface State {
  next: number;
  /** The flags the current epoch's first accepted connect set, and that epoch. */
  epoch: number | null;
  flags: Flags | null;
  /** A grant the Commander accepted in the current epoch, and whether it acknowledged squads. */
  granted: boolean | null;
}

const bodyOf = (flags: Flags) => ({
  ...(flags === "hq" || flags === "hq+squads" ? { hq_mode: true } : {}),
  ...(flags === "hq+squads" || flags === "squads-only" ? { hq_squads: true } : {}),
});

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-squads",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ next: 0, epoch: null, flags: null, granted: null }),
  choices: (w): Choice<Act>[] => {
    const epoch = w.state.epoch ?? 1;
    return [
      choice<Act>({ op: "connect", epoch, flags: "hq+squads" }, 2),
      choice<Act>({ op: "connect", epoch, flags: "hq" }, 1),
      choice<Act>({ op: "connect", epoch, flags: "squads-only" }, 1),
      choice<Act>({ op: "connect", epoch: epoch + 1, flags: "hq+squads" }, 1),
      choice<Act>({ op: "connect", epoch: epoch + 1, flags: "plain" }, 1),
      choice<Act>({ op: "grant", acknowledges: true }, 2),
      choice<Act>({ op: "grant", acknowledges: false }, 2),
      choice<Act>({ op: "tick-with-reach" }, 1),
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
    if (action.op === "tick-with-reach") {
      // A full tick whose option says AI squads cannot take its base.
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
                  option_id: "seize:saules",
                  kind: "seize",
                  target_id: "base-Farm",
                  label: "Saules",
                  squads: "cannot_capture",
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
        ...(action.acknowledges ? { hq_squads: true } : {}),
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
        call.body["hq_mode"] === true
          ? call.body["hq_squads"] === true
            ? "hq+squads"
            : "hq"
          : call.body["hq_squads"] === true
            ? "squads-only"
            : "plain";
      const fresh = state.epoch === null || epoch > state.epoch;
      const allowed = flags !== "squads-only" && (fresh || flags === state.flags);
      assert(
        allowed ? got.status === 200 : got.status === 400 && errorCode(got) !== null,
        "squads-fixed-by-the-first-connect-and-only-with-hq",
        `a connect with ${flags} in epoch ${epoch} (epoch ${String(state.epoch)} has ${String(state.flags)}) was answered ${got.status}`,
      );
      if (got.status === 200 && fresh) {
        state.epoch = epoch;
        state.flags = flags;
        state.granted = null;
      }
    } else if (call.as === "game" && call.call === "tick") {
      assert(
        state.flags === "hq+squads" ? got.status === 200 : got.status === 400,
        "squad-reach-only-in-a-squads-epoch",
        `a tick with squads on an option in an epoch with ${String(state.flags)} was answered ${got.status}`,
      );
    } else if (call.as === "operator") {
      const acknowledges = call.body?.["hq_squads"] === true;
      const squads = state.flags === "hq+squads";
      assert(
        acknowledges === squads ? got.status === 200 : got.status === 400,
        "grant-acknowledges-exactly-the-squads-the-epoch-runs",
        `a grant ${acknowledges ? "acknowledging" : "not acknowledging"} squads on an epoch ${squads ? "with" : "without"} squads was answered ${got.status}`,
      );
      if (got.status === 200) state.granted = acknowledges;
    }
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.flags === null) return;
    assert(
      (detail.summary.hq_squads === true) === (state.flags === "hq+squads"),
      "owner-sees-the-squads",
      `the owner's view shows hq_squads ${String(detail.summary.hq_squads)}; the epoch connected with ${state.flags}`,
    );
  },
});
