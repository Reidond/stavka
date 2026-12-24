import type { SessionDetail } from "@stavka/commander-api";
import type { ObjectiveStatus } from "@stavka/protocol";
import { createListboxController, Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn, label } from "../kit/cn";
import { Panel } from "../kit/layout";
import { type Box, fitMap, placeLabels, type WorldPosition } from "../map-projection";
import { hqTargetIds, PLAYER_HELD, playerHold } from "../session-view";

/** The drawing's size until its pane is measured, and where nothing is laid out. */
const UNMEASURED = { width: 960, height: 640 } as const;

/**
 * The map pane's size in CSS pixels. The drawing takes it as its own, so one
 * unit is one pixel and a name is as large on a phone as on a wide screen.
 */
function usePaneSize() {
  const pane = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>(UNMEASURED);
  useLayoutEffect(() => {
    const element = pane.current;
    if (element === null) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width === 0 || height === 0) return;
      setSize((was) => (was.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [pane, size] as const;
}

/**
 * How much smaller a small pane draws the marks and the margin around the
 * ground, so the ground keeps its room there: full size from 400 px up.
 */
const fitOf = (width: number, height: number) =>
  Math.max(0.6, Math.min(1, Math.min(width, height) / 400));

/** Who holds an objective, in the order and the words of the map's key. */
const STATUSES: ReadonlyArray<readonly [ObjectiveStatus, string]> = [
  ["friendly", "Friendly"],
  ["enemy", "Enemy"],
  ["contested", "Contested"],
  ["neutral", "Neutral"],
];

const statusFill = {
  friendly: "fill-info",
  enemy: "fill-bad",
  contested: "fill-none",
  neutral: "fill-sunken",
} as const;

const statusEdge = {
  friendly: "stroke-info",
  enemy: "stroke-bad",
  contested: "stroke-warn",
  neutral: "stroke-fg-subtle",
} as const;

/**
 * An objective's diamond. Its fill says who holds it as well as its colour
 * does: full for a side, both sides' halves when contested, empty when neutral.
 */
function ObjectiveMark(props: { readonly status: ObjectiveStatus; readonly active?: boolean }) {
  return (
    <g transform="rotate(45)">
      {props.status === "contested" ? (
        <>
          <path d="M-9 -9 L9 9 L-9 9 Z" className="fill-info" />
          <path d="M-9 -9 L9 -9 L9 9 Z" className="fill-bad" />
        </>
      ) : null}
      <rect
        x={-9}
        y={-9}
        width={18}
        height={18}
        className={cn(
          statusFill[props.status],
          props.active === true ? "stroke-fg" : statusEdge[props.status],
        )}
        strokeWidth={props.active === true ? 3 : 2}
      />
    </g>
  );
}

/** What the operator picked on the map or in the roster under it. */
export type MapSelection =
  | { readonly kind: "group"; readonly id: string }
  | { readonly kind: "objective"; readonly id: string }
  | { readonly kind: "contact"; readonly id: string };

const markerKey = (marker: MapSelection): string => `${marker.kind}/${marker.id}`;

export const coordinates = (position: WorldPosition): string =>
  `${position[0].toFixed(0)} E, ${position[2].toFixed(0)} N`;

/** To the nearest 100 m, for a marker's name: that is read out again when it changes, and a contact moves. */
const near = ([east, height, north]: WorldPosition): string =>
  coordinates([Math.round(east / 100) * 100, height, Math.round(north / 100) * 100]);

/** How a contact nobody sees any more is drawn; its edge keeps 3:1 against the ground. */
const FADED = 0.6;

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

/** A squad, an objective or a contact on the map: an option of its list, drawn in the map's SVG. */
function Marker(props: {
  readonly of: MapSelection;
  readonly at: { readonly x: number; readonly y: number };
  /** What a screen reader calls it. */
  readonly name: string;
  /** What typing finds it by. */
  readonly find: string;
  readonly faded?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <ListboxItem
      value={props.of}
      label={props.find}
      aria-label={props.name}
      className="cursor-pointer"
      render={
        <g
          transform={`translate(${props.at.x} ${props.at.y})`}
          opacity={props.faded === true ? FADED : 1}
        />
      }
    >
      {props.children}
    </ListboxItem>
  );
}

/**
 * The battlefield as this faction knows it: its own groups, the objectives,
 * and the contacts its groups perceive. Nothing here is ground truth about
 * the enemy. Friendly groups are blue rectangles, objectives diamonds,
 * contacts orange triangles: shape and colour both tell them apart. A diamond
 * shows who holds the objective (`ObjectiveMark`), and the key counts them by
 * holder. A squad a player has taken is a hollow, dashed rectangle in the
 * warning colour with a P, labelled `player-held`; the Commander gives it no
 * orders.
 *
 * Objective names never overlap: the selected objective and the targets of
 * live native HQ tasks are labelled first, then held bases, then the rest,
 * each where it fits. A marker whose name finds no room keeps its marker,
 * its accessible name and its tooltip. A native task's target is ringed. The
 * key to the shapes, with their counts, is in the panel's header, where it
 * covers no marker.
 *
 * The drawing is as large as its pane (`usePaneSize`), not a fixed sheet
 * scaled to fit: text keeps its size and the whole pane is used.
 *
 * The markers are one list and one stop for Tab: the arrow keys, Home, End and
 * typing a name go through them, and Enter chooses one. What it is stands in
 * the corner; clearing that gives the keyboard back to the marker.
 */
export function TacticalMap(props: {
  readonly detail: SessionDetail;
  readonly selection: MapSelection | null;
  readonly onSelect: (selection: MapSelection | null) => void;
  readonly className: string;
}) {
  const { groups, objectives, contacts } = props.detail;
  const { selection, onSelect } = props;
  const [pane, { width, height }] = usePaneSize();
  const fit = fitOf(width, height);
  const marks = `scale(${fit})`;
  const view = useMemo(
    () =>
      fitMap(
        [
          ...groups.map((group) => group.position),
          ...objectives.map((objective) => objective.position),
          ...contacts.map((contact) => contact.last_known_position),
        ],
        width,
        height,
        Math.round(48 * fit),
      ),
    [groups, objectives, contacts, width, height, fit],
  );
  const [markers] = useState(() => createListboxController<MapSelection>());
  const chosenGroup =
    selection?.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined;
  const chosenHold = chosenGroup === undefined ? null : playerHold(chosenGroup);
  const heldCount = groups.filter((group) => playerHold(group) !== null).length;
  const staleCount = contacts.filter((contact) => contact.confidence === "stale").length;
  const chosenObjective =
    selection?.kind === "objective" ? objectives.find((o) => o.id === selection.id) : undefined;
  const chosenContact =
    selection?.kind === "contact" ? contacts.find((c) => c.id === selection.id) : undefined;
  const clear = () => {
    markers.focus();
    onSelect(null);
  };
  const hqMode = props.detail.summary.hq_mode === true;
  const targets = hqTargetIds(props.detail.hq);
  const labels = placeLabels(
    objectives.map((objective) => {
      const at = view.project(objective.position);
      return {
        id: objective.id,
        x: at.x,
        y: at.y,
        text: objective.name,
        priority:
          objective.id === chosenObjective?.id
            ? 3
            : targets.has(objective.id)
              ? 2
              : objective.status === "neutral"
                ? 0
                : 1,
      };
    }),
    [
      ...objectives.map((objective): Box => {
        const at = view.project(objective.position);
        return { x: at.x - 13, y: at.y - 13, w: 26, h: 26 };
      }),
      ...contacts.map((contact): Box => {
        const at = view.project(contact.last_known_position);
        return { x: at.x - 10, y: at.y - 11, w: 20, h: 20 };
      }),
      ...groups.flatMap((group): ReadonlyArray<Box> => {
        const at = view.project(group.position);
        const text = playerHold(group) === null ? group.id : `${group.id} · player-held`;
        const w = text.length * 7;
        return [
          { x: at.x - 12, y: at.y - 9, w: 24, h: 18 },
          { x: at.x - w / 2, y: at.y + 12, w, h: 13 },
        ];
      }),
      // The scale's numbers, along the bottom and up the left edge.
      ...view.gridX.map((line): Box => ({
        x: line.at,
        y: height - 14,
        w: 4 + String(line.label).length * 6.2,
        h: 14,
      })),
      ...view.gridY.map((line): Box => ({
        x: 0,
        y: line.at - 14,
        w: 6 + String(line.label).length * 6.2,
        h: 14,
      })),
    ],
    width,
    height,
  );

  const legend = (
    <>
      {hqMode && groups.length === 0 ? null : (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2 w-3 rounded-xs bg-info" />
          Groups {groups.length}
        </span>
      )}
      {heldCount === 0 ? null : (
        <span className="flex items-center gap-1.5 text-warn" title={PLAYER_HELD.reason}>
          <span
            aria-hidden
            className="inline-block h-2 w-3 rounded-xs border border-dashed border-warn"
          />
          Player-held {heldCount}
        </span>
      )}
      {objectives.length === 0 ? <span>Objectives 0</span> : null}
      {STATUSES.map(([status, word]) => {
        const count = objectives.filter((objective) => objective.status === status).length;
        return count === 0 ? null : (
          <span key={status} className="flex items-center gap-1.5">
            <svg aria-hidden viewBox="-15 -15 30 30" className="size-3">
              <ObjectiveMark status={status} />
            </svg>
            {word} {count}
          </span>
        );
      })}
      {targets.size === 0 ? null : (
        <span className="flex items-center gap-1.5 text-accent">
          <span aria-hidden className="inline-block size-2.5 rounded-full border-2 border-accent" />
          Task target {targets.size}
        </span>
      )}
      <span className="flex items-center gap-1.5">
        <svg aria-hidden viewBox="0 0 10 10" className="size-2.5 fill-contact">
          <path d="M5 0 L10 10 L0 10 Z" />
        </svg>
        Contacts {contacts.length}
      </span>
      {staleCount === 0 ? null : (
        <span className="flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 10 10" className="size-2.5 fill-contact">
            <path d="M5 0 L10 10 L0 10 Z" opacity={FADED} />
          </svg>
          Stale {staleCount}
        </span>
      )}
      <span className="font-mono text-fg-subtle">Grid {view.gridStep} m</span>
    </>
  );

  return (
    <Panel title="Map" className={props.className} aside={legend}>
      <div ref={pane} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-sunken">
        <Listbox<MapSelection>
          value={selection}
          onValueChange={onSelect}
          itemToValue={markerKey}
          activation="manual"
          loop={false}
          controller={markers}
          render={<svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" />}
          // Out of the flow: the pane's size decides the drawing's, never the other way.
          className="absolute inset-0 block size-full"
          aria-label={`Map with ${hqMode && groups.length === 0 ? "" : `${groups.length} groups, `}${objectives.length} objectives and ${contacts.length} contacts`}
        >
          <g aria-hidden className="stroke-line" strokeWidth={1}>
            {view.gridX.map((line) => (
              <line key={`x${line.label}`} x1={line.at} y1={0} x2={line.at} y2={height} />
            ))}
            {view.gridY.map((line) => (
              <line key={`y${line.label}`} x1={0} y1={line.at} x2={width} y2={line.at} />
            ))}
          </g>
          <g aria-hidden className="fill-fg-subtle font-mono" fontSize={10}>
            {view.gridX.map((line) => (
              <text key={`lx${line.label}`} x={line.at + 3} y={height - 4}>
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
            const target = targets.has(objective.id);
            const spot = labels.get(objective.id) ?? null;
            const name = `${objective.name}, ${objective.status}${target ? ", native task target" : ""}`;
            return (
              <Marker
                key={objective.id}
                of={{ kind: "objective", id: objective.id }}
                at={at}
                name={`Objective ${name}, ${near(objective.position)}`}
                find={objective.name}
              >
                <title>{name}</title>
                <g transform={marks}>
                  {target ? (
                    <circle r={17} className="fill-none stroke-accent" strokeWidth={2} />
                  ) : null}
                  <ObjectiveMark status={objective.status} active={active} />
                </g>
                {spot === null ? null : (
                  <text
                    aria-hidden
                    x={spot.dx}
                    y={spot.dy}
                    textAnchor={spot.anchor}
                    fontSize={11}
                    className={
                      target
                        ? "fill-accent font-semibold"
                        : objective.status === "neutral"
                          ? "fill-fg-muted"
                          : "fill-fg"
                    }
                  >
                    {objective.name}
                  </text>
                )}
              </Marker>
            );
          })}
          {contacts.map((contact) => {
            const at = view.project(contact.last_known_position);
            const active = chosenContact?.id === contact.id;
            return (
              <Marker
                key={contact.id}
                of={{ kind: "contact", id: contact.id }}
                at={at}
                name={`Contact ${contact.id}, ${contact.type} × ${contact.estimated_count}, ${contact.confidence}, ${near(contact.last_known_position)}`}
                find={contact.id}
                faded={contact.confidence === "stale"}
              >
                <path
                  transform={marks}
                  d="M0 -10 L9 7 L-9 7 Z"
                  className={active ? "fill-contact stroke-fg" : "fill-contact stroke-sunken"}
                  strokeWidth={2}
                />
              </Marker>
            );
          })}
          {groups.map((group) => {
            const at = view.project(group.position);
            const active = chosenGroup?.id === group.id;
            const held = playerHold(group);
            return (
              <Marker
                key={group.id}
                of={{ kind: "group", id: group.id }}
                at={at}
                name={`Group ${group.id}${held === null ? "" : `, ${held.word}`}`}
                find={group.id}
              >
                {held === null ? (
                  <rect
                    transform={marks}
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
                      transform={marks}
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
                      transform={marks}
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
              </Marker>
            );
          })}
        </Listbox>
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
    </Panel>
  );
}
