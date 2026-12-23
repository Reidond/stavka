import { MAX_ADDRESS_LENGTH, MAX_EPOCH_AHEAD_SECONDS } from "@stavka/protocol";

/**
 * Why a body's mission epoch is refused, or `null`. An epoch is the game
 * host's clock in seconds or less (`packages/protocol/README.md`, "The session
 * a game names"), and a session never goes back to a lower one: an epoch far
 * ahead of the clock would shut every later game process out of its session.
 */
export const epochAhead = (epoch: number, nowMs: number): string | null => {
  const clock = Math.floor(nowMs / 1000);
  return epoch > clock + MAX_EPOCH_AHEAD_SECONDS
    ? `mission_epoch ${epoch} is more than a day ahead of the Commander's clock (${clock}); an epoch is at most the time in seconds`
    : null;
};

const unaddressableText = (name: string, text: string): string | null =>
  text === "." || text === ".."
    ? `${name} must not be "." or ".."`
    : text.length > MAX_ADDRESS_LENGTH
      ? `${name} must be at most ${MAX_ADDRESS_LENGTH} characters`
      : // With the `u` flag a pair is one character, so only a half matches.
        /\p{Cs}/u.test(text)
        ? `${name} must not hold half of a surrogate pair`
        : null;

/**
 * Why no session may start under this id and faction, or `null`: the owner's
 * pages and commands name a session in a URL path, and could not open it.
 */
export const unaddressable = (body: {
  readonly session_id: string;
  readonly faction: string;
}): string | null => {
  const why =
    unaddressableText("session_id", body.session_id) ?? unaddressableText("faction", body.faction);
  return why === null ? null : `${why}: the owner could not open the session`;
};
