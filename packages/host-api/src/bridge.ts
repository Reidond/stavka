import type { BridgeStatus, ServerStatus } from "./schemas";

/**
 * The usual cause of a bridge stop, by the HTTP status it stopped after. The
 * addon stops on a 4xx other than 408 and 429 (on a 401 or 403 after the
 * connect only when it lasts ten minutes, and not for a tick the app could not
 * read) and the agent keeps the status only, so this is where to look first,
 * not a diagnosis.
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

/** A stop, and the sides whose bridges it ended; no side on a server with one bridge. */
export interface BridgeStop {
  readonly sides: ReadonlyArray<string | null>;
  readonly bridge: BridgeStatus;
}

/** Every stop of a server's bridges; sides that stopped for the same reason are one stop. */
export const bridgeStops = (
  server: Pick<ServerStatus, "bridge" | "bridges">,
): ReadonlyArray<BridgeStop> => {
  const { bridge, bridges } = server;
  if (bridges === undefined || bridges === null || bridges.length === 0) {
    return bridge?.state === "stopped" ? [{ sides: [], bridge }] : [];
  }
  const stops = new Map<string, BridgeStop>();
  for (const { side, ...of } of bridges) {
    if (of.state !== "stopped") continue;
    const cause = `${of.stopped_http_status} ${of.stopped_reason}`;
    const same = stops.get(cause);
    stops.set(cause, { sides: [...(same?.sides ?? []), side], bridge: same?.bridge ?? of });
  }
  return [...stops.values()];
};

/** What to call the bridges of these sides: "US bridge", "US and USSR bridges", or `only`. */
export const bridgeName = (sides: ReadonlyArray<string | null>, only = "bridge"): string => {
  const named = sides.filter((side) => side !== null);
  if (named.length > 0) return `${named.join(" and ")} bridge${named.length > 1 ? "s" : ""}`;
  return sides.length === 0 ? only : "bridge of a side the log does not name";
};

/** One line for a stop: what the server log said and the usual cause. */
export const bridgeStopMessage = ({ sides, bridge }: BridgeStop): string =>
  bridge.stopped_http_status === null
    ? `The ${bridgeName(sides)} stopped: ${bridge.stopped_reason ?? "the server log does not say why"}`
    : `The ${bridgeName(sides)} stopped after HTTP ${bridge.stopped_http_status}. ${bridgeStopCause(bridge.stopped_http_status)}`;
