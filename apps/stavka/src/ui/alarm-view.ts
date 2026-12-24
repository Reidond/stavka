import type { Alarm } from "../api";
import { clock, count } from "./format";

/** What the alarm's last check found, on the Sessions page and in `stavka alarm`. */
export const alarmView = (alarm: Alarm) => {
  const { watched, troubles } = alarm;
  const sessions = watched.length === 1 ? "session" : `${count(watched.length)} sessions`;
  return {
    title:
      troubles.length > 0
        ? "Something is wrong"
        : watched.length === 0
          ? "No session is watched"
          : `Nothing is wrong with the ${sessions} the alarm watches`,
    note:
      watched.length === 0 && troubles.length === 0
        ? "The alarm watches a session while it has a grant that has not expired."
        : null,
    troubles: troubles.map(({ message, since_ms }) =>
      since_ms === null ? message : `${message} (since ${clock(since_ms)})`,
    ),
    /** How often what is counted has happened, for beside the troubles: they stay as it grows. Empty when nothing is. */
    so_far: troubles
      .flatMap(({ so_far }) => (so_far === undefined ? [] : [`${so_far}.`]))
      .join(" "),
  };
};
