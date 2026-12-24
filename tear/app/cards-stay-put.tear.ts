// Pass 1. The two sides of one match on the list of sessions
// (`packages/commander-api/README.md`, `listSessions`), while both games tick
// and one or the other is refused, in the built client and in
// `stavka sessions list` (`support/two-sides.ts`). "Switch to AI" and "Switch
// to rules" of a card act at a press: a card that moves puts the other side's
// button under the finger.
//
// - both-are-shown: each side has its card.
// - cards-stay-put: the two cards keep the places they had when the page was opened.
// - the-command-has-the-same: the command prints the sides in the page's order.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, SIDES, twoSidesHost } from "./support/two-sides.ts";

const page = twoSidesHost();

export default test<Call, Record<string, never>, { page: typeof page }>({
  id: "app-cards-stay-put",
  maxSteps: 8,
  hosts: { page },
  state: () => ({}),
  choices: (): Choice<Call>[] => [
    ...SIDES.map((last) => choice<Call>({ as: "ticks", last }, 3)),
    ...SIDES.map((side) => choice<Call>({ as: "refused", side })),
    choice<Call>({ as: "command" }),
  ],
  act(w, action) {
    w.hosts.page.send(action);
  },
  check(w) {
    const { cards, opened, printed } = w.snapshots.page;
    expect([...cards].sort(), "both-are-shown").toEqual([...SIDES]);
    expect(cards, "cards-stay-put").toEqual(opened);
    if (printed !== null) expect(printed, "the-command-has-the-same").toEqual(opened);
  },
});
