/** "4 s", "3 min", "2 h", "5 d": the age of something, compactly. */
export const duration = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
};

export const ago = (atMs: number | null | undefined, now: number): string =>
  atMs === null || atMs === undefined ? "never" : `${duration(now - atMs)} ago`;

export const clock = (atMs: number | null | undefined): string =>
  atMs === null || atMs === undefined
    ? "—"
    : new Date(atMs).toLocaleTimeString([], { hour12: false });

export const dateTime = (atMs: number | null | undefined): string =>
  atMs === null || atMs === undefined ? "—" : new Date(atMs).toLocaleString([], { hour12: false });

export const usd = (value: number): string =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

export const count = (value: number): string => value.toLocaleString("en-US");

/** UTC calendar day, `YYYY-MM-DD`, `daysBack` days before `now`. */
export const utcDay = (now: number, daysBack = 0): string =>
  new Date(now - daysBack * 86_400_000).toISOString().slice(0, 10);
