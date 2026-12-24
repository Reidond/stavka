/** The code of a call that Cloudflare answered in the deployment's place. */
export const DEPLOYMENT_DOWN = "DEPLOYMENT_DOWN";

/**
 * What a reply outside the contract says when its status is one Cloudflare
 * sends while the deployment does not answer; `null` for any other. The app's
 * own 502 to 504 are errors of the contract and never get here.
 */
export const outageText = (status: number): string | null =>
  (status >= 502 && status <= 504) || (status >= 520 && status <= 530)
    ? `The deployment does not answer (HTTP ${status}).`
    : null;

/** What the owner does about it, on the pages and in the CLI. */
export const OUTAGE_NEXT =
  "The game goes on. Leave its server running: it connects again by itself. If this lasts longer than a few minutes, look at www.cloudflarestatus.com and at what was deployed last.";
