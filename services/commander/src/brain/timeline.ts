import { type HqState, type HqTask, MAX_HQ_OPTIONS, type ObjectiveState } from "@stavka/protocol";

import type { Tactical, World } from "../session/model";

/** The debrief is told at most this many facts, the newest; older ones are counted. */
export const TIMELINE_LIMIT = 100;

/** The general is shown at most this many of the tasks that ended, the newest. */
export const ENDED_TASKS_LIMIT = 8;

/** This many are kept, as many as a tick can carry, so that all it repeats are known. */
export const ENDED_TASKS_KEPT = MAX_HQ_OPTIONS;

export type EndedTask = NonNullable<Tactical["ended_tasks"]>[number];

const has = (tasks: ReadonlyArray<{ readonly task_id: string }> = [], id: string) =>
  tasks.some((task) => task.task_id === id);

/**
 * The tasks a tick reports as ended that are news. The addon repeats one until
 * a tick that carried it is acknowledged; one already kept is a repeat unless
 * its task was seen live again since and is gone only now.
 */
export const newlyEnded = (
  kept: ReadonlyArray<EndedTask>,
  hq: HqState | undefined,
  timeline: Timeline | undefined,
  nowMs: number,
): ReadonlyArray<EndedTask> =>
  (hq?.ended_tasks ?? [])
    .filter(
      ({ task_id }) =>
        !has(kept, task_id) || (timeline?.tasks[task_id] !== undefined && !has(hq?.tasks, task_id)),
    )
    .map((task) => ({ ...task, at_ms: nowMs }));

/** How the game ended a task, and what it showed then. */
const endText = ({ outcome, reason }: EndedTask): string =>
  `${outcome}${reason === undefined ? "" : ` (${reason})`}`;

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

/** A task the timeline knew is over, and how, when the addon said it. */
const overText = (
  world: World,
  task: HqTask,
  known: Timeline["tasks"][string],
  end: EndedTask | undefined,
  holders: Timeline["holders"],
  nowMs: number,
): string => {
  const target = world.objectives.find((objective) => objective.id === task.target_id);
  const most =
    task.activity === undefined ? "" : `, at most ${count(known.most_men, "man", "men")} at once`;
  return `task over after ${Math.round((nowMs - known.since_ms) / 1000)} s${end === undefined ? "" : `, ${endText(end)}`}, last ${taskText(world, task)}${most}${target === undefined ? "" : `; the base: ${holderText(target, holders[target.id])}`}`;
};

/** One that was made and over between two ticks was never among the tasks. */
const unseenText = (world: World, task: EndedTask): string => {
  const target = world.objectives.find((objective) => objective.id === task.target_id);
  return `task over: ${task.task_id} (${task.kind}${target === undefined ? "" : ` ${target.name}`}), ${endText(task)}`;
};

const added = (timeline: Timeline | undefined, facts: ReadonlyArray<string>, nowMs: number) => {
  const all = [...(timeline?.facts ?? []), ...facts.map((text) => ({ at_ms: nowMs, text }))];
  const kept = all.slice(-TIMELINE_LIMIT);
  return { facts: kept, left_out: (timeline?.left_out ?? 0) + all.length - kept.length };
};

/**
 * Adds the ends that came on a delta the Commander could not apply: the addon
 * has said them now and does not say them again. `world` is the last one it
 * knows, and a task that is over is new if it comes back.
 */
export const rememberEnds = (
  timeline: Timeline,
  world: World,
  nowMs: number,
  ended: ReadonlyArray<EndedTask>,
): Timeline => {
  const over = new Set(ended.map((task) => task.task_id));
  const facts = ended.map((end) => {
    const known = timeline.tasks[end.task_id];
    const task = world.hq?.tasks?.find(({ task_id }) => task_id === end.task_id);
    return known === undefined || task === undefined
      ? unseenText(world, end)
      : overText(world, task, known, end, timeline.holders, nowMs);
  });
  return {
    ...timeline,
    ...added(timeline, facts, nowMs),
    tasks: Object.fromEntries(Object.entries(timeline.tasks).filter(([id]) => !over.has(id))),
  };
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
 * the tick before, `ended` what the addon said of tasks that ended, oldest
 * first.
 */
export const rememberFacts = (
  timeline: Timeline | undefined,
  before: World,
  world: World,
  nowMs: number,
  ended: ReadonlyArray<EndedTask> = [],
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
    const end = ended
      .filter(({ task_id, at_ms }) => task_id === task.task_id && at_ms >= known.since_ms)
      .at(-1);
    facts.push(overText(world, task, known, end, holders, nowMs));
  }

  // The first report also tells of those that came before it.
  for (const task of ended) {
    if (timeline?.tasks[task.task_id] !== undefined) continue;
    if (timeline === undefined || task.at_ms === nowMs) facts.push(unseenText(world, task));
  }

  return { ...added(timeline, facts, nowMs), holders, tasks };
};
