/**
 * How often Podman started the game server again: "Podman had to start the game server again twice …".
 * "By itself" holds while the server's unit says `--restart=on-failure`: with `always` Podman would
 * count a normal exit too.
 */
export const restartsTitle = (restarts: number): string =>
  `Podman had to start the game server again ${restarts === 1 ? "once" : `${restarts} times`}, because it went down by itself`;

/** What each of them cost, and since when Podman counts. */
export const RESTARTS_COST =
  "Each time every player was dropped and a new mission began, which a grant for one mission does not cover. Podman counts since the server was last started by you, by an install or by a boot.";
