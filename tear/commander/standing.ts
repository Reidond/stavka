// What a squad is doing now, for the models of the rule commander's stable
// orders (`PRODUCT.md` section 5.3), and a tick that says who holds a base.
import type { Call } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { full, type Ordered, ordered, type Report } from "./field.ts";
import type { Game } from "./game.ts";

export type Base = (typeof OBJECTIVES)[number]["id"];

/** What the game says of a base instead of its row in `OBJECTIVES`. */
export type Bases = Partial<
  Record<
    Base,
    {
      readonly status?: "friendly" | "enemy" | "neutral" | "contested";
      /** `undefined`: the key is left out. */
      readonly capturable?: boolean | undefined;
      readonly capture_progress?: number;
    }
  >
>;

/** The next full tick with these changes to the bases. */
export const report = (game: Game, says: Report, bases: Bases = {}): Call => {
  const call = full(game, says) as Extract<Call, { as: "game" }>;
  const objectives = OBJECTIVES.map((base) => {
    const { status, capturable, capture_progress } = { ...base, ...bases[base.id] } as {
      readonly status: string;
      readonly capturable?: boolean;
      readonly capture_progress: number;
    };
    // The addon says `capturable` only of a base the faction does not hold.
    const { id, name, position } = base;
    const row = { id, name, position, status, capture_progress };
    return status === "friendly" || capturable === undefined ? row : { ...row, capturable };
  });
  const snapshot = { ...(call.body["snapshot"] as Record<string, unknown>), objectives };
  return { ...call, body: { ...call.body, snapshot } };
};

/** The newest order of this epoch shown for each squad: the addon ends an older one as `superseded`. */
export const standing = (detail: Detail): ReadonlyArray<Ordered & { readonly squad: string }> => {
  const newest = new Map<string, Ordered & { readonly squad: string }>();
  for (const row of ordered(detail)) {
    if (!row.command_id.startsWith(`c${detail.summary.mission_epoch}-`)) continue;
    const squad = row.order.group_id;
    if (squad === null) continue;
    const other = newest.get(squad);
    if (other === undefined || sequence(other.command_id) < sequence(row.command_id)) {
      newest.set(squad, { ...row, squad });
    }
  }
  return [...newest.values()];
};

/** The base an order sends its squad to; `null` when it is none. */
export const baseOf = (row: Ordered): Base | null => {
  const { params } = row.order.command;
  const to = (params["destination"] ?? params["position"]) as Vector3 | undefined;
  if (to === undefined) return null;
  const at = (base: (typeof OBJECTIVES)[number]) =>
    Math.hypot(base.position[0] - to[0], base.position[2] - to[2]) <= 50;
  return OBJECTIVES.find(at)?.id ?? null;
};

export const attacks = (row: Ordered): boolean => row.order.command.type === "attack_group";
export const defends = (row: Ordered): boolean => row.order.command.type === "defend_group";
