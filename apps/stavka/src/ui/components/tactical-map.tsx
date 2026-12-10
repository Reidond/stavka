import type { SessionDetail } from "@stavka/commander-api";
import { useMemo, useState } from "react";

import { fitMap, type WorldPosition } from "../map-projection";

const WIDTH = 960;
const HEIGHT = 640;

type Selection =
  | { readonly kind: "group"; readonly id: string }
  | { readonly kind: "objective"; readonly id: string }
  | { readonly kind: "contact"; readonly id: string };

const coordinates = (position: WorldPosition): string =>
  `${position[0].toFixed(0)} E, ${position[2].toFixed(0)} N`;

/**
 * The battlefield as this faction knows it: its own groups, the objectives,
 * and the contacts its groups perceive. Nothing here is ground truth about
 * the enemy.
 */
export function TacticalMap(props: { readonly detail: SessionDetail }) {
  const { groups, objectives, contacts } = props.detail;
  const [selection, setSelection] = useState<Selection | null>(null);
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
  const select = (next: Selection) => ({
    tabIndex: 0,
    role: "button" as const,
    onClick: () => setSelection(next),
    onKeyDown: (event: { readonly key: string }) => {
      if (event.key === "Enter" || event.key === " ") setSelection(next);
    },
  });
  const chosenGroup =
    selection?.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined;
  const chosenObjective =
    selection?.kind === "objective" ? objectives.find((o) => o.id === selection.id) : undefined;
  const chosenContact =
    selection?.kind === "contact" ? contacts.find((c) => c.id === selection.id) : undefined;

  return (
    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-kumo-recessed">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid meet"
        className="block size-full"
        role="img"
        aria-label={`Map with ${groups.length} groups, ${objectives.length} objectives and ${contacts.length} contacts`}
      >
        <g className="stroke-kumo-line" strokeWidth={1} opacity={0.5}>
          {view.gridX.map((line) => (
            <line key={`x${line.label}`} x1={line.at} y1={0} x2={line.at} y2={HEIGHT} />
          ))}
          {view.gridY.map((line) => (
            <line key={`y${line.label}`} x1={0} y1={line.at} x2={WIDTH} y2={line.at} />
          ))}
        </g>
        <g className="fill-current text-kumo-subtle" fontSize={10}>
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
                className={
                  active
                    ? "fill-kumo-warning stroke-kumo-contrast"
                    : "fill-kumo-base stroke-kumo-warning"
                }
                strokeWidth={2}
              />
              <text
                y={-16}
                textAnchor="middle"
                fontSize={11}
                className="fill-current text-kumo-default"
              >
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
                className={
                  active
                    ? "fill-kumo-danger stroke-kumo-contrast"
                    : "fill-kumo-danger stroke-kumo-base"
                }
                strokeWidth={2}
              />
            </g>
          );
        })}
        {groups.map((group) => {
          const at = view.project(group.position);
          const active = chosenGroup?.id === group.id;
          return (
            <g
              key={group.id}
              transform={`translate(${at.x} ${at.y})`}
              className="cursor-pointer outline-none"
              {...select({ kind: "group", id: group.id })}
            >
              <rect
                x={-11}
                y={-8}
                width={22}
                height={16}
                rx={2}
                className={
                  active
                    ? "fill-kumo-brand stroke-kumo-contrast"
                    : "fill-kumo-brand stroke-kumo-base"
                }
                strokeWidth={2}
              />
              <text
                y={22}
                textAnchor="middle"
                fontSize={11}
                className="fill-current text-kumo-default"
              >
                {group.id}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="absolute top-3 left-3 flex gap-3 rounded-md border border-kumo-hairline bg-kumo-base px-3 py-1.5 text-xs text-kumo-subtle">
        <span>
          <span className="mr-1 inline-block size-2 rounded-sm bg-kumo-brand" />
          Groups {groups.length}
        </span>
        <span>
          <span className="mr-1 inline-block size-2 rotate-45 border border-kumo-warning" />
          Objectives {objectives.length}
        </span>
        <span>
          <span className="mr-1 inline-block size-2 rounded-full bg-kumo-danger" />
          Contacts {contacts.length}
        </span>
        <span>Grid {view.gridStep} m</span>
      </div>
      {groups.length + objectives.length + contacts.length === 0 ? (
        <p className="absolute inset-x-0 top-1/2 m-0 text-center text-sm text-kumo-subtle">
          No positions yet. The map fills in with the first full snapshot.
        </p>
      ) : null}
      {chosenGroup === undefined ? null : (
        <dl className="absolute bottom-3 left-3 m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-kumo-hairline bg-kumo-base px-3 py-2 text-xs">
          <dt className="text-kumo-subtle">Group</dt>
          <dd className="m-0 font-medium">{chosenGroup.id}</dd>
          <dt className="text-kumo-subtle">Template</dt>
          <dd className="m-0">{chosenGroup.template}</dd>
          <dt className="text-kumo-subtle">Strength</dt>
          <dd className="m-0">
            {chosenGroup.strength.current} / {chosenGroup.strength.max}
          </dd>
          <dt className="text-kumo-subtle">Status</dt>
          <dd className="m-0">
            {chosenGroup.status}, {chosenGroup.behavior}
          </dd>
          <dt className="text-kumo-subtle">Position</dt>
          <dd className="m-0">{coordinates(chosenGroup.position)}</dd>
        </dl>
      )}
      {chosenObjective === undefined ? null : (
        <dl className="absolute bottom-3 left-3 m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-kumo-hairline bg-kumo-base px-3 py-2 text-xs">
          <dt className="text-kumo-subtle">Objective</dt>
          <dd className="m-0 font-medium">
            {chosenObjective.name} ({chosenObjective.id})
          </dd>
          <dt className="text-kumo-subtle">Status</dt>
          <dd className="m-0">{chosenObjective.status}</dd>
          <dt className="text-kumo-subtle">Capture</dt>
          <dd className="m-0">{Math.round(chosenObjective.capture_progress * 100)}%</dd>
          <dt className="text-kumo-subtle">Position</dt>
          <dd className="m-0">{coordinates(chosenObjective.position)}</dd>
        </dl>
      )}
      {chosenContact === undefined ? null : (
        <dl className="absolute bottom-3 left-3 m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-kumo-hairline bg-kumo-base px-3 py-2 text-xs">
          <dt className="text-kumo-subtle">Contact</dt>
          <dd className="m-0 font-medium">
            {chosenContact.id}, {chosenContact.type} × {chosenContact.estimated_count}
          </dd>
          <dt className="text-kumo-subtle">Reported by</dt>
          <dd className="m-0">{chosenContact.reported_by}</dd>
          <dt className="text-kumo-subtle">Confidence</dt>
          <dd className="m-0">
            {chosenContact.confidence}, seen {chosenContact.age_seconds.toFixed(0)} s ago
          </dd>
          <dt className="text-kumo-subtle">Last position</dt>
          <dd className="m-0">{coordinates(chosenContact.last_known_position)}</dd>
        </dl>
      )}
    </div>
  );
}
