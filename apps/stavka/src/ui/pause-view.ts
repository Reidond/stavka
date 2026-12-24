import type { ModelPause } from "@stavka/commander-api";

/** The Commander's reason for a tier whose daily spend cap is reached. */
export const SPEND_CAP_REASON = "limited (spend_cap)";
/** The Commander's reason for a key the provider rejects. */
export const KEY_REJECTED_REASON = "unauthenticated";

/**
 * Why a tier is not asked, in the owner's words: the war room's notices, the
 * alarm and the CLI all say it with these. A reason that has no words of its
 * own is shown as the Commander gives it. The Worker's alarm imports this
 * module, so it stays small and takes nothing from the page.
 */
export const pauseCause = (
  pause: Pick<ModelPause, "reason">,
  tier: "commander" | "sergeant",
): string =>
  pause.reason === SPEND_CAP_REASON
    ? "daily spend cap reached"
    : pause.reason === KEY_REJECTED_REASON
      ? `the provider rejects the key for the ${tier} tier`
      : pause.reason;
