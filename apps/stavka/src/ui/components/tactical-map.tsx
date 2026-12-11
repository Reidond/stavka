import type { SessionDetail } from "@stavka/commander-api";
import { type ReactNode, useMemo } from "react";

import { cn, label } from "../kit/cn";
import { fitMap, type WorldPosition } from "../map-projection";
import { PLAYER_HELD, playerHold } from "../session-view";

const WIDTH = 960;
const HEIGHT = 640;

/** What the operator picked on the map or in the roster under it. */
export type MapSelection =
  | { readonly kind: "group"; readonly id: string }
  | { readonly kind: "objective"; readonly id: string }
  | { readonly kind: "contact"; readonly id: string };

export const coordinates = (position: WorldPosition): string =>
  `${position[0].toFixed(0)} E, ${position[2].toFixed(0)} N`;

const float = "absolute rounded-sm border border-line-strong bg-panel/95 text-xs";

function Inspector(props: {
  readonly rows: ReadonlyArray<readonly [string, ReactNode]>;
  readonly onClose: () => void;
}) {
  return (
    <div className={cn(float, "right-2.5 bottom-2.5 flex max-w-80 flex-col gap-1.5 px-2.5 py-2")}>
      <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1">
        {props.rows.map(([name, value], index) => (
          <div key={name} className="contents">
            <dt className={label}>{name}</dt>
            <dd className={index === 0 ? "m-0 font-mono font-medium text-fg" : "m-0 text-fg-muted"}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        onClick={props.onClose}
        className="cursor-pointer self-end border-0 bg-transparent p-0 text-xs text-fg-subtle hover:text-fg"
      >
        Clear selection
      </button>
    </div>
  );
}

/**
 * The battlefield as this faction knows it: its own groups, the objectives,
 * and the contacts its groups perceive. Nothing here is ground truth about
 * the enemy. Friendly groups are blue rectangles, objectives amber diamonds,
 * contacts orange triangles: shape and colour both tell them apart. A squad
 * a player has taken is a hollow, dashed rectangle in the warning colour with
 * a P, labelled `player-held`; the Commander gives it no orders.
 */
export function TacticalMap(props: {
  readonly detail: SessionDetail;
  readonly selection: MapSelection | null;
  readonly onSelect: (selection: MapSelection | null) => void;
}) {
  const { groups, objectives, contacts } = props.detail;
  const { selection, onSelect } = props;
  const view = useMemo(
    () =>
      fitMap(
        [
          ...groups.map((group) => group.position),
          ...objectives.map((objective) => objective.position),
          ...contacts.map((contact) => contact.last_known_position),
        ],
        WIDTH,
        HEIGHT,
      ),
    [groups, objectives, contacts],
  );
  const select = (next: MapSelection) => ({
    tabIndex: 0,
    role: "button" as const,
    onClick: () => onSelect(next),
    onKeyDown: (event: { readonly key: string }) => {
      if (event.key === "Enter" || event.key === " ") onSelect(next);
    },
  });
  const chosenGroup =
    selection?.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined;
  const chosenHold = chosenGroup === undefined ? null : playerHold(chosenGroup);
  const heldCount = groups.filter((group) => playerHold(group) !== null).length;
  const chosenObjective =
    selection?.kind === "objective" ? objectives.find((o) => o.id === selection.id) : undefined;
  const chosenContact =
    selection?.kind === "contact" ? contacts.find((c) => c.id === selection.id) : undefined;
  const clear = () => onSelect(null);

  return (
    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-sunken">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid meet"
        className="block size-full"
        role="img"
        aria-label={`Map with ${groups.length} groups, ${objectives.length} objectives and ${contacts.length} contacts`}
      >
        <g className="stroke-line" strokeWidth={1}>
          {view.gridX.map((line) => (
            <line key={`x${line.label}`} x1={line.at} y1={0} x2={line.at} y2={HEIGHT} />
          ))}
          {view.gridY.map((line) => (
            <line key={`y${line.label}`} x1={0} y1={line.at} x2={WIDTH} y2={line.at} />
          ))}
        </g>
        <g className="fill-fg-subtle font-mono" fontSize={10}>
          {view.gridX.map((line) => (
            <text key={`lx${line.label}`} x={line.at + 3} y={HEIGHT - 4}>
              {line.label}
            </text>
          ))}
          {view.gridY.map((line) => (
            <text key={`ly${line.label}`} x={4} y={line.at - 3}>
              {line.label}
            </text>
          ))}
        </g>
        {objectives.map((objective) => {
          const at = view.project(objective.position);
          const active = chosenObjective?.id === objective.id;
          return (
            <g
              key={objective.id}
              transform={`translate(${at.x} ${at.y})`}
              className="cursor-pointer outline-none"
              {...select({ kind: "objective", id: objective.id })}
            >
              <rect
                x={-9}
                y={-9}
                width={18}
                height={18}
                transform="rotate(45)"
                className={active ? "fill-warn stroke-fg" : "fill-sunken stroke-warn"}
                strokeWidth={2}
              />
              <text y={-16} textAnchor="middle" fontSize={11} className="fill-fg">
                {objective.name}
              </text>
            </g>
          );
        })}
        {contacts.map((contact) => {
          const at = view.project(contact.last_known_position);
          const active = chosenContact?.id === contact.id;
          return (
            <g
              key={contact.id}
              transform={`translate(${at.x} ${at.y})`}
              opacity={contact.confidence === "stale" ? 0.45 : 1}
              className="cursor-pointer outline-none"
              {...select({ kind: "contact", id: contact.id })}
            >
              <path
                d="M0 -10 L9 7 L-9 7 Z"
                className={active ? "fill-contact stroke-fg" : "fill-contact stroke-sunken"}
                strokeWidth={2}
              />
            </g>
          );
        })}
        {groups.map((group) => {
          const at = view.project(group.position);
          const active = chosenGroup?.id === group.id;
          const held = playerHold(group);
          return (
            <g
              key={group.id}
              transform={`translate(${at.x} ${at.y})`}
              className="cursor-pointer outline-none"
              {...select({ kind: "group", id: group.id })}
            >
              {held === null ? (
                <rect
                  x={-11}
                  y={-8}
                  width={22}
                  height={16}
                  rx={2}
                  className={active ? "fill-info stroke-fg" : "fill-info stroke-sunken"}
                  strokeWidth={2}
                />
              ) : (
                // A player's squad: the same rectangle, hollow and dashed in the
                // warning colour, with a P, so neither colour nor shape alone tells it.
                <>
                  <title>{`${group.id}: ${held.word}. ${held.reason}`}</title>
                  <rect
                    x={-11}
                    y={-8}
                    width={22}
                    height={16}
                    rx={2}
                    className={active ? "fill-raised stroke-fg" : "fill-sunken stroke-warn"}
                    strokeWidth={2}
                    strokeDasharray="4 2"
                  />
                  <text
                    y={4}
                    textAnchor="middle"
                    fontSize={11}
                    className="fill-warn font-mono font-semibold"
                  >
                    P
                  </text>
                </>
              )}
              <text
                y={22}
                textAnchor="middle"
                fontSize={11}
                className={held === null ? "fill-fg font-mono" : "fill-warn font-mono"}
              >
                {held === null ? group.id : `${group.id} · ${held.word}`}
              </text>
            </g>
          );
        })}
      </svg>
      <div
        className={cn(
          float,
          "top-2.5 right-2.5 flex items-center gap-3 px-2.5 py-1.5 text-fg-muted",
        )}
      >
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2 w-3 rounded-xs bg-info" />
          Groups {groups.length}
        </span>
        {heldCount === 0 ? null : (
          <span className="flex items-center gap-1.5 text-warn" title={PLAYER_HELD.reason}>
            <span
              aria-hidden
              className="inline-block h-2 w-3 rounded-xs border border-dashed border-warn"
            />
            Player-held {heldCount}
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 rotate-45 border border-warn" />
          Objectives {objectives.length}
        </span>
        <span className="flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 10 10" className="size-2.5 fill-contact">
            <path d="M5 0 L10 10 L0 10 Z" />
          </svg>
          Contacts {contacts.length}
        </span>
        <span className="font-mono text-fg-subtle">Grid {view.gridStep} m</span>
      </div>
      {groups.length + objectives.length + contacts.length === 0 ? (
        <p className="absolute inset-x-0 top-1/2 m-0 text-center text-sm text-fg-muted">
          No positions yet. The map fills in with the first full snapshot.
        </p>
      ) : null}
      {chosenGroup === undefined ? null : (
        <Inspector
          onClose={clear}
          rows={[
            ["Group", chosenGroup.id],
            ["Template", chosenGroup.template],
            ["Strength", `${chosenGroup.strength.current} / ${chosenGroup.strength.max}`],
            ["Status", `${chosenGroup.status}, ${chosenGroup.behavior}`],
            [
              "Control",
              chosenHold === null ? (
                "The Commander"
              ) : (
                <span className="text-warn">
                  {chosenHold.word}. {chosenHold.reason}
                </span>
              ),
            ],
            ["Position", coordinates(chosenGroup.position)],
          ]}
        />
      )}
      {chosenObjective === undefined ? null : (
        <Inspector
          onClose={clear}
          rows={[
            ["Objective", `${chosenObjective.name} (${chosenObjective.id})`],
            ["Status", chosenObjective.status],
            ["Capture", `${Math.round(chosenObjective.capture_progress * 100)}%`],
            ["Position", coordinates(chosenObjective.position)],
          ]}
        />
      )}
      {chosenContact === undefined ? null : (
        <Inspector
          onClose={clear}
          rows={[
            [
              "Contact",
              `${chosenContact.id}, ${chosenContact.type} × ${chosenContact.estimated_count}`,
            ],
            ["Reported by", chosenContact.reported_by],
            [
              "Confidence",
              `${chosenContact.confidence}, seen ${chosenContact.age_seconds.toFixed(0)} s ago`,
            ],
            ["Last position", coordinates(chosenContact.last_known_position)],
          ]}
        />
      )}
    </div>
  );
}
