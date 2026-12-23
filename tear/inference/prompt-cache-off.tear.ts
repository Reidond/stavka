// Pass 1. `PROMPT_CACHE` unset, as shipped: no request carries a cache marker
// (`tear/support/prompt-cache.ts`).
import { promptCacheModel } from "../support/prompt-cache.ts";

export default promptCacheModel(null);
