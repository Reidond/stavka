// Pass 1. The score of a war counts each match once
// (`packages/protocol/README.md`, "The war a match belongs to"): a tick the
// addon sends again, a result it sends until one is answered, a connect of the
// same mission epoch once more and a match the game starts again before its end
// add nothing, and a session the owner forgot starts at none to none. The
// invariants are in `./war.ts`.
import { warModel } from "./war.ts";

export default warModel({ id: "commander-hq-war-score", maxSteps: 16, hurried: false });
