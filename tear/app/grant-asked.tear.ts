// Pass 1. What the war room's grant dialog says before the owner confirms, in
// the built client over the built Workers (`../support/owner-tab.ts`). A grant
// spends money and hands the model the faction: the dialog says both at once,
// and keeps the whole contract one press away.
//
// - lead-names-the-grant: an open grant dialog says, with nothing opened,
//   whether the model takes the commander seat or commands the squads and that
//   its requests are paid for, and says that later missions are covered exactly
//   when the owner chose them.
// - contract-a-press-away: the dialog offers "What this grant authorizes", and
//   once that is pressed it names the mission epoch the grant is for.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { ownerTabHost, type Seat, type Snap } from "../support/owner-tab.ts";

type Act =
  | { readonly op: "start"; readonly seat: Seat }
  | { readonly op: "press"; readonly name: string };

/** What the owner chose in the open dialog; its controls do not say it back. */
interface State {
  later: boolean;
  opened: boolean;
}

const page = ownerTabHost("{session}", 3);

const OPENS = "Grant AI";
const LATER = "Later missions too";
const THIS = "This mission only";
const CONTRACT = "What this grant authorizes";

export default test<Act, State, { page: typeof page }>({
  id: "app-grant-asked",
  maxSteps: 8,
  hosts: { page },
  state: () => ({ later: false, opened: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.page as Snap | undefined;
    const starts = (["squads", "native"] as const).map((seat) =>
      choice<Act>({ op: "start", seat }),
    );
    if (snap === undefined || snap.epoch === 0) return starts;
    const { dialog, controls } = snap.look;
    if (dialog !== null) {
      return [
        choice<Act>({ op: "press", name: LATER }, 3),
        choice<Act>({ op: "press", name: THIS }, 2),
        ...controls
          .filter((name) => name.startsWith(CONTRACT))
          .map((name) => choice<Act>({ op: "press", name }, 3)),
        choice<Act>({ op: "press", name: "Cancel" }),
      ];
    }
    return [
      ...(controls.includes(OPENS) ? [choice<Act>({ op: "press", name: OPENS }, 6)] : []),
      ...starts,
    ];
  },
  act(w, action) {
    const { state } = w;
    const { page: tab } = w.hosts;
    if (action.op === "start") return void tab.send({ as: "mission", seat: action.seat });
    if (action.name === OPENS) Object.assign(state, { later: false, opened: false });
    if (action.name === LATER) state.later = true;
    if (action.name === THIS) state.later = false;
    if (action.name.startsWith(CONTRACT)) state.opened = !state.opened;
    tab.send({ as: "press", name: action.name });
  },
  check(w) {
    const { look, epoch, summary } = w.snapshots.page;
    const { later, opened } = w.state;
    const { dialog } = look;
    if (dialog === null || summary === null) return;
    const does =
      summary.hq_mode === true ? "takes the commander seat" : "commands this faction's squads";
    assert(
      dialog.text.includes(does) && dialog.text.includes("paid model call"),
      "lead-names-the-grant",
      `the dialog does not say that the model ${does}, for paid calls: ${dialog.text}`,
    );
    assert(
      dialog.text.includes("every later") === later,
      "lead-names-the-grant",
      `the owner chose ${later ? LATER : THIS}, and the dialog says: ${dialog.text}`,
    );
    assert(
      look.controls.some((name) => name.startsWith(CONTRACT)),
      "contract-a-press-away",
      `the dialog offers no "${CONTRACT}": ${look.controls.join(", ")}`,
    );
    if (opened) {
      assert(
        dialog.text.includes(`mission epoch ${epoch}`),
        "contract-a-press-away",
        `"${CONTRACT}" is open and does not name mission epoch ${epoch}: ${dialog.text}`,
      );
    }
  },
});
