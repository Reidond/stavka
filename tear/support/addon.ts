// The shipped addon's end of the wire, written after its own code
// (`mods/Stavka`, `StavkaWire.c`, `StavkaSnapshot.c`): how it writes a value
// into a body by hand, and what it takes of a reply. The game's strings are
// UTF-8 and counted in bytes, so every length here is one of bytes.
import type { Vector3 } from "./wire.ts";

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** `StavkaWire.Quote`: quotes, backslashes and control characters escaped, all else as it is. */
export const quote = (text: string): string => {
  let out = '"';
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (character === '"' || character === "\\") out += `\\${character}`;
    else if (code < 32) out += `\\u00${code.toString(16).padStart(2, "0")}`;
    else out += character;
  }
  return `${out}"`;
};

/** `StavkaWire.Number`: three decimals, never an exponent, so also `-0.000`. */
export const decimal = (value: number): string => value.toFixed(3);

/** `StavkaWire.Position`. */
export const place = ([x, y, z]: Vector3): string => `[${decimal(x)},${decimal(y)},${decimal(z)}]`;

/** `StavkaSnapshot.Join`. */
export const list = (items: ReadonlyArray<string>): string => `[${items.join(",")}]`;

type Json = Readonly<Record<string, unknown>>;

const object = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

/** `StavkaWire.IsText`: 1 to 128 bytes, no space at an end, no control character. */
const text = (value: unknown): boolean =>
  typeof value === "string" &&
  value !== "" &&
  bytes(value) <= 128 &&
  !value.startsWith(" ") &&
  !value.endsWith(" ") &&
  [...value].every((character) => character >= " ");

const number = (value: unknown): value is number =>
  typeof value === "number" && Math.abs(value) < 1e30;

const position = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((part) => number(part) && Math.abs(part) <= 1_000_000);

const optional = (holder: Json, key: string, good: (value: unknown) => boolean): boolean =>
  !(key in holder) || good(holder[key]);

/** `StavkaCommand.ReadParams`: whether the addon reads the order, or answers it `failed`. */
const readable = (kind: unknown, params: Json): boolean => {
  switch (kind) {
    case "select_hq_task":
      return text(params["option_id"]) && number(params["revision"]) && params["revision"] >= 0;
    case "spawn_group":
      return (
        text(params["template"]) &&
        optional(params, "faction", text) &&
        optional(params, "behavior", text) &&
        optional(params, "target_objective", text) &&
        position(params["position"])
      );
    case "despawn_group":
      return text(params["group_id"]);
    case "move_group":
    case "attack_group":
    case "sweep_group":
      return (
        text(params["group_id"]) &&
        optional(params, "behavior", text) &&
        position(params["destination"])
      );
    case "defend_group":
    case "patrol_group":
      return (
        text(params["group_id"]) &&
        ("radius" in params || kind === "defend_group") &&
        optional(params, "radius", (radius) => number(radius) && radius > 0 && radius <= 2000) &&
        position(params["position"])
      );
    default:
      // `set_objective`, which this Commander never orders, and anything new.
      return false;
  }
};

/** `StavkaWire.DecodeConnect`: why the addon would not take the reply, or `null`. */
export const connectUnread = (body: unknown): string | null => {
  const reply = object(body);
  if (reply === null) return "it is not a JSON object";
  if (reply["protocol_version"] !== 1) return "protocol_version";
  if (reply["accepted"] !== true) return "accepted";
  if (typeof reply["request_full_snapshot"] !== "boolean") return "request_full_snapshot";
  const interval = reply["tick_rate_hint"];
  return number(interval) && interval > 0 ? null : "tick_rate_hint";
};

/**
 * `StavkaWire.DecodeTick`: why the addon would not take the reply to `tickId`,
 * or an order in it, or `null`. A reply it does not take it asks for again,
 * and gets the same one.
 */
export const tickUnread = (body: unknown, tickId: number): string | null => {
  const reply = object(body);
  if (reply === null) return "it is not a JSON object";
  if (reply["protocol_version"] !== 1) return "protocol_version";
  if (reply["tick_id"] !== tickId) return "tick_id";
  const interval = reply["tick_rate_hint"];
  if (!number(interval) || interval <= 0) return "tick_rate_hint";
  if (typeof reply["request_full_snapshot"] !== "boolean") return "request_full_snapshot";
  const updates = object(reply["config_updates"]);
  if (updates === null) return "config_updates";
  const above = (least: number) => (value: unknown) => number(value) && value > least;
  if (
    !optional(updates, "full_snapshot_interval", above(0)) ||
    !optional(updates, "delta_movement_threshold_meters", (value) => number(value) && value >= 0) ||
    !optional(updates, "contact_expiry_seconds", above(0)) ||
    !optional(updates, "detection_range_meters", above(0))
  ) {
    return "a number of config_updates";
  }
  for (const key of [
    "capturable",
    "player_control",
    "outcome",
    "ended_tasks",
    "hq_facts",
    "no_option",
  ]) {
    if (!optional(updates, `report_${key}`, (value) => typeof value === "boolean")) return key;
  }
  const status = object(reply["commander_status"]);
  if (status === null) return "commander_status";
  if (!["rule", "llm", "degraded"].includes(String(status["mode"]))) return "mode";
  if (typeof status["connected"] !== "boolean") return "connected";
  if (typeof status["decision_pending"] !== "boolean") return "decision_pending";
  if (!number(status["active_groups"]) || status["active_groups"] < 0) return "active_groups";
  if (!text(status["doctrine"])) return "doctrine";
  const commands = reply["commands"];
  if (!Array.isArray(commands) || commands.length > 64) return "commands";
  const seen = new Set<unknown>();
  for (const entry of commands) {
    const command = object(entry);
    const params = object(command?.["params"]);
    if (command === null || params === null) return "a command";
    const { command_id: id, type } = command;
    if (!text(id) || seen.has(id) || !text(type)) return `the command ${JSON.stringify(id)}`;
    seen.add(id);
    if (!readable(type, params)) return `the order ${JSON.stringify(command)}`;
  }
  return bytes(JSON.stringify(body)) <= 900_000 ? null : "its length";
};
