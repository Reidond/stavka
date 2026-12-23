import type { HqTask, ObjectiveState } from "@stavka/protocol";

import type { Tactical, World } from "../session/model";

/** The debrief is told at most this many facts, the newest; older ones are counted. */
export const TIMELINE_LIMIT = 100;

/**
 * What the game reported since the mission began, for the debrief: the log of
 * decisions says what the commander wanted, this says what became of it.
 */
export type Timeline = NonNullable<Tactical["timeline"]>;
type Holder = Timeline["holders"][string];

const HOLDER: Readonly<Record<Holder, string>> = {
  friendly: "ours",
  enemy: "the enemy's",
  neutral: "nobody's",
  unknown: "holder unknown",
};

/**
 * Who holds a base, as far as this tick says: `contested` does not, and
 * `neutral` is also how a base out of radio range reads. Only one that can be
 * taken now is known to be nobody's.
 */
const holderOf = (objective: ObjectiveState): Holder =>
  objective.status === "friendly" || objective.status === "enemy"
    ? objective.status
    : objective.status === "neutral" && objective.capturable === true
      ? "neutral"
      : "unknown";

/** Who holds a base this tick; when that is unknown, `known` is said to be old. */
const holderText = (objective: ObjectiveState, known: Holder = "unknown"): string => {
  const is = holderOf(objective);
  return is === "unknown" && known !== "unknown"
    ? `${HOLDER.unknown}, last known ${HOLDER[known]}`
    : HOLDER[is];
};

const count = (number: number, one: string, many = `${one}s`) =>
  `${number} ${number === 1 ? one : many}`;

const force = (world: World): string =>
  `${count(world.groups.length, "squad")}, ${count(
    world.groups.reduce((sum, group) => sum + group.strength.current, 0),
    "man",
    "men",
  )}`;

/** A native task and what the addon last reported doing for it. */
export const taskText = (world: World, task: HqTask): string => {
  const target = world.objectives.find((objective) => objective.id === task.target_id);
  const { activity } = task;
  const doing =
    activity === undefined
      ? ["no activity reported"]
      : [
          ...(activity.stage === undefined ? [] : [activity.stage.replace("_", " ")]),
          `${count(activity.groups, "squad")}, ${count(activity.members_alive, "man", "men")}`,
          ...(activity.supplies === undefined
            ? []
            : [
                `supplies ${activity.supplies.delivered}${activity.supplies.required === undefined ? "" : ` of ${activity.supplies.required}`}`,
              ]),
          ...(activity.build === undefined
            ? []
            : [`built ${activity.build.value} of ${activity.build.required}`]),
        ];
  return `${task.task_id} (${task.kind}${target === undefined ? "" : ` ${target.name}`}): ${doing.join(", ")}`;
};

const opening = (world: World): string => {
  const heldBy = (holder: Holder) =>
    world.objectives
      .filter((objective) => holderOf(objective) === holder)
      .map((objective) => objective.name)
      .join(", ") || "none known";
  return `first report: ours ${heldBy("friendly")}; the enemy's ${heldBy("enemy")}`.slice(0, 600);
};

/**
 * Adds what this tick changed: a base that changed hands or is new on the
 * map, a squad that joined or is no longer reported, and on the native seat
 * the start, each new step and the end of a task. `before` is the world of
 * the tick before.
 */
export const rememberFacts = (
  timeline: Timeline | undefined,
  before: World,
  world: World,
  nowMs: number,
): Timeline => {
  const facts: Array<string> = [];
  const native = world.hq !== undefined;
  const strength = native ? "" : `; ${force(world)}`;
  if (timeline === undefined) facts.push(`${opening(world)}${strength}`);

  const holders: Record<string, Holder> = {};
  for (const objective of world.objectives) {
    const { id, name } = objective;
    const was = timeline?.holders[id];
    const is = holderOf(objective);
    holders[id] = is === "unknown" ? (was ?? is) : is;
    if (timeline === undefined) continue;
    if (was === undefined) {
      facts.push(`new on the map: ${name} (${id}), ${HOLDER[is]}`);
    } else if (is !== "unknown" && is !== was && (was !== "unknown" || is === "friendly")) {
      facts.push(`${name} (${id}) is ${HOLDER[is]}, before: ${HOLDER[was]}${strength}`);
    }
  }

  if (timeline !== undefined && !native) {
    const present = new Set(world.groups.map((group) => group.id));
    const known = new Set(before.groups.map((group) => group.id));
    for (const group of before.groups) {
      if (present.has(group.id)) continue;
      facts.push(
        `squad ${group.id} is no longer reported, last with ${count(group.strength.current, "man", "men")}${strength}`,
      );
    }
    for (const group of world.groups) {
      if (!known.has(group.id)) facts.push(`squad ${group.id} joined${strength}`);
    }
  }

  const tasks: Record<string, Timeline["tasks"][string]> = {};
  for (const task of world.hq?.tasks ?? []) {
    const known = timeline?.tasks[task.task_id];
    const stage = task.activity?.stage;
    const stages = known?.stages ?? [];
    const isNewStage = stage !== undefined && !stages.includes(stage);
    if (known === undefined || isNewStage) facts.push(`task ${taskText(world, task)}`);
    tasks[task.task_id] = {
      since_ms: known?.since_ms ?? nowMs,
      most_men: Math.max(known?.most_men ?? 0, task.activity?.members_alive ?? 0),
      stages: isNewStage ? [...stages, stage] : stages,
    };
  }
  for (const task of before.hq?.tasks ?? []) {
    const known = timeline?.tasks[task.task_id];
    if (known === undefined || tasks[task.task_id] !== undefined) continue;
    const target = world.objectives.find((objective) => objective.id === task.target_id);
    const most =
      task.activity === undefined ? "" : `, at most ${count(known.most_men, "man", "men")} at once`;
    facts.push(
      `task over after ${Math.round((nowMs - known.since_ms) / 1000)} s, last ${taskText(world, task)}${most}${target === undefined ? "" : `; the base: ${holderText(target, holders[target.id])}`}`,
    );
  }

  const all = [...(timeline?.facts ?? []), ...facts.map((text) => ({ at_ms: nowMs, text }))];
  const kept = all.slice(-TIMELINE_LIMIT);
  return {
    facts: kept,
    left_out: (timeline?.left_out ?? 0) + all.length - kept.length,
    holders,
    tasks,
  };
};
