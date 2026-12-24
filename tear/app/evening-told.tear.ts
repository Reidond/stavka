// Pass 1. A grant for one mission or for the evening, as the owner gives it and
// reads of it in the war room (`apps/stavka/README.md`, "Actions on a mission";
// `PRODUCT.md` section 5.3, "AI is opt-in per mission"), in the built client
// over the built Workers (`../support/owner-tab.ts`).
//
// - sent-as-told: a grant is asked for with the reach that its dialog named when
//   the owner confirmed it.
// - opens-on-what-runs: the dialog opens on this mission only, unless the grant
//   that runs covers later missions or this one has ended: a renewal confirmed as
//   it opens does not take the evening away.
// - no-grant-for-nothing: once the mission has ended its dialog offers no grant
//   for it alone, also when it was open before the end.
// - the-reach-is-told: the page says which missions the grant covers: this one
//   only, later ones too with each one covered so far, or, when it ended
//   before this one, why.
// - an-end-can-be-made: while a grant waits for the next mission it can be revoked.
// - ran-out-is-said: of a running mission that its grant does not cover the
//   page says that the AI is not playing, with the one button that renews the
//   grant.
// - said-only-then: the page says so only beside a grant that it shows as
//   run out.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "ends" }
  | { readonly op: "press"; readonly name: string }
  /** Another tab grants for later missions, for less than a second. */
  | { readonly op: "short" };

interface State {
  seat: Seat;
  /** The grant dialog was opened in this step. */
  opened: boolean;
  /** For each confirmed grant whether its dialog named later missions. */
  confirmed: boolean[];
}

const page = ownerTabHost("{session}", 3);

const OPENS = ["Grant AI", "Renew grant"];
const LATER = "Later missions too";
const THIS = "This mission only";
const NOT_PLAYING = "The AI is not playing: ";

/** The reach that the first line of the open dialog names. */
const namesLater = (snap: Snap): boolean => snap.look.dialog?.text.includes("every later") === true;

export default test<Act, State, { page: typeof page }>({
  id: "app-evening-told",
  maxSteps: 9,
  hosts: { page },
  state: () => ({ seat: "squads", opened: false, confirmed: [] }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    if (snap === undefined || snap.epoch === 0) {
      return [
        choice<Act>({ op: "start", seat: "squads" }, 2),
        choice<Act>({ op: "start", seat: "native" }),
      ];
    }
    const { dialog, controls } = snap.look;
    const over = snap.summary?.mission_ended === true;
    if (dialog !== null) {
      return [
        ...(namesLater(snap) ? [] : [choice<Act>({ op: "press", name: LATER }, 4)]),
        ...[THIS, "Grant"]
          .filter((name) => controls.includes(name))
          .map((name) => choice<Act>({ op: "press", name }, name === THIS ? 1 : 4)),
        choice<Act>({ op: "press", name: "Cancel" }),
        ...(over ? [] : [choice<Act>({ op: "ends" })]),
      ];
    }
    const granted = snap.summary?.grant != null;
    return [
      choice<Act>({ op: "start", seat: w.state.seat }, granted ? 5 : 1),
      ...OPENS.filter((name) => controls.includes(name)).map((name) =>
        choice<Act>({ op: "press", name }, granted ? 2 : 4),
      ),
      ...(over ? [] : [choice<Act>({ op: "ends" }), choice<Act>({ op: "short" })]),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.page.send(call);
    };
    state.opened = action.op === "press" && OPENS.includes(action.name);
    switch (action.op) {
      case "start":
        state.seat = action.seat;
        return send({ as: "mission", seat: action.seat });
      case "ends":
        return send({ as: "mission-ends" });
      case "short":
        return send({ as: "grant", later: true, lastsMs: 900 });
      case "press":
        if (action.name === "Grant") state.confirmed.push(namesLater(w.snapshots.page as Snap));
        return send({ as: "press", name: action.name });
    }
  },
  check(w) {
    const { look, writes, summary } = w.snapshots.page;
    const asked = writes
      .filter((write) => write.path.endsWith("/grant"))
      .map((write) => (write.body as { later_missions?: true }).later_missions === true);
    expect(asked, "sent-as-told").toEqual(w.state.confirmed.slice(0, asked.length));
    if (summary === null) return;
    const { grant } = summary;
    const { text } = look;
    if (look.dialog !== null) {
      const evening = grant?.later_missions === true && grant.ended === undefined;
      // Whether a grant of less than a second still ran at the press, nobody can say.
      if (w.state.opened && !(evening && grant.expires_at_ms < Date.now() + 60_000)) {
        expect(namesLater(w.snapshots.page), "opens-on-what-runs").toEqual(
          evening || summary.mission_ended,
        );
      }
      if (summary.mission_ended && text.includes("Mission ended")) {
        assert(
          !look.controls.includes(THIS) &&
            (namesLater(w.snapshots.page) || !look.controls.includes("Grant")),
          "no-grant-for-nothing",
          `the mission has ended, and the dialog offers ${look.controls}: ${look.dialog.text}`,
        );
      }
      return;
    }
    const told =
      grant === null
        ? "Not granted"
        : grant.ended === "expired"
          ? "This mission is not covered: the grant expired before it began."
          : grant.later_missions === true
            ? (grant.missions?.length ?? 0) > 1
              ? /Covered: (\d+ before, \d+ requests; )?from /
              : /Later missions (too|are not covered any more)/
            : "This mission only.";
    assert(
      typeof told === "string" ? text.includes(told) : told.test(text),
      "the-reach-is-told",
      `the page does not say "${told}": ${text}`,
    );
    const live = !summary.mission_ended && summary.connected;
    if (live && summary.mode === "rule" && grant?.ended !== undefined) {
      assert(
        text.includes(NOT_PLAYING) &&
          look.controls.filter((name) => name === OPENS[1]).length === 1,
        "ran-out-is-said",
        `the grant ended (${grant.ended}) before this mission, and the page says: ${text}`,
      );
    }
    assert(
      !text.includes(NOT_PLAYING) || /This mission is not covered|, spent|expired/.test(text),
      "said-only-then",
      `the page shows no grant that ran out, and says: ${text}`,
    );
    if (summary.mission_ended && /Later missions too/.test(text)) {
      assert(
        look.controls.includes("Revoke AI"),
        "an-end-can-be-made",
        `the grant goes on, and the page offers ${look.controls}`,
      );
    }
  },
});
