// Pass 1. As shipped, `PROMPT_CACHE` is `1h`: the general's instructions are
// cached and priced as cached (`tear/support/prompt-cache.ts`).
import { promptCacheModel } from "../support/prompt-cache.ts";

export default promptCacheModel("shipped");
