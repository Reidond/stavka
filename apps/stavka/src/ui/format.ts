/** Less is the time an answer is under way, and the whole seconds of its `Date`. */
const CLOCK_ERROR_MS = 2_000;

/** How far the deployment's clock is ahead of this computer's. */
let ahead = 0;

/** Every answer of the deployment says when it was sent, in its `Date` header. */
export const heardAt = (date: string | undefined): void => {
  const heard = Date.parse(date ?? "") - Date.now();
  if (Math.abs(heard - ahead) > CLOCK_ERROR_MS) ahead = heard;
};

/** What the deployment's clock said at a time of this computer's. */
export const serverTime = (own: number | undefined): number | undefined =>
  own === undefined ? undefined : own + ahead;

/**
 * The time by the deployment's clock, which wrote every time it is compared
 * with: this computer's own may be minutes off.
 */
export const serverNow = (): number => Date.now() + ahead;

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

/** "154 ms", "1.8 s", "2 min 5 s": how long an answer or a step took. */
export const latency = (milliseconds: number): string =>
  milliseconds < 1000
    ? `${Math.max(0, Math.round(milliseconds))} ms`
    : milliseconds < 60_000
      ? `${(milliseconds / 1000).toFixed(1)} s`
      : span(milliseconds / 1000);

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

/** "42 s", "12 min 5 s", "3 h 20 min", "2 d 4 h": how long something has lasted. */
export const span = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const days = Math.floor(whole / 86_400);
  const hours = Math.floor((whole % 86_400) / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${whole % 60} s`;
  return `${whole} s`;
};

/** "512 B", "1.4 GiB": a size in binary units. */
export const bytes = (value: number): string => {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let scaled = Math.max(0, value);
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? String(scaled) : scaled.toFixed(1)} ${units[unit] ?? "B"}`;
};
