// Pass 1. `PROMPT_CACHE=off`: no request carries a cache marker
// (`tear/support/prompt-cache.ts`).
import { promptCacheModel } from "../support/prompt-cache.ts";

export default promptCacheModel("off");
