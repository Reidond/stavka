import type { BridgeStatus } from "./schemas";

/**
 * The usual cause of a bridge stop, by the HTTP status it stopped after. The
 * addon stops on every 4xx except 408 and 429 and logs the status only, so
 * this is where to look first, not a diagnosis.
 */
export const bridgeStopCause = (httpStatus: number | null): string => {
  switch (httpStatus) {
    case null:
      return "The addon stopped the bridge itself, before or without an HTTP answer.";
    case 401:
    case 403:
      return "Usual cause: the credentials in the server's profile, or the Access policy in front of the origin.";
    case 409:
      return "Usual cause: a replayed mission epoch. The Commander has already seen this epoch or tick; the server needs a newer epoch.";
    case 400:
      return "Usual cause: a request body the Commander refused.";
    default:
      return "The Commander answered with a client error the addon does not retry.";
  }
};

/** One line for a `stopped` bridge: what the server log said and the usual cause. */
export const bridgeStopMessage = (bridge: BridgeStatus): string =>
  bridge.stopped_http_status === null
    ? `The bridge stopped: ${bridge.stopped_reason ?? "the server log does not say why"}`
    : `The bridge stopped after HTTP ${bridge.stopped_http_status}. ${bridgeStopCause(bridge.stopped_http_status)}`;
