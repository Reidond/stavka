// Pass 1. A war ends (`packages/protocol/README.md`, "The war a match belongs
// to"): a trial plays match after match to their ends, most of them won, so
// that one side reaches the five wins. No score the Commander tells has reached
// them, and the match after the deciding one starts at none to none. The
// invariants are in `./war.ts`.
import { warModel } from "./war.ts";

export default warModel({ id: "commander-hq-war-ends", maxSteps: 48, hurried: true });
