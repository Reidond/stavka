import { CommanderApi } from "@stavka/commander-api";
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  disconnectBody,
  fullTick,
  grantRequest,
  group,
  identity,
  mapBody,
  objective,
} from "../eval/support/bodies";
import { makeLocalSessions } from "../eval/support/local-sessions";
import { makeWebHandler } from "../src/api/handlers";
import { Sessions } from "../src/api/sessions";
import { layerScripted, newReplayJournal } from "../src/inference/inference";
import { noModel, okDecide } from "./support/session";

/**
 * The whole Commander in one process, with scripted inference: the app's
 * typed client speaks HTTP to the real `HttpApiBuilder` handlers, which reach
 * real session engines over SQLite. No Cloudflare, no provider.
 */
const address = { session_id: identity.session_id, faction: identity.faction };
const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];

const journal = newReplayJournal();
let local: Awaited<ReturnType<typeof makeLocalSessions>>;
const web = makeWebHandler();
let context: Context.Context<Sessions>;

beforeAll(async () => {
  local = await makeLocalSessions(
    layerScripted(
      {
        ...noModel,
        decide: (request) =>
          request.tier === "stavka/heavy"
            ? okDecide({ markdown: "# Debrief\n\nThe farm was taken." })
            : okDecide({
                intent: "Take the farm.",
                orders: [
                  // The rule commander already has g-b attacking the farm; the
                  // general changes the kind of order, which is a decision.
                  {
                    action: "sweep",
                    group_id: "g-b",
                    objective_id: "obj-farm",
                    intent: "Clear it.",
                  },
                ],
                standing_orders: [],
              }),
      },
      journal,
      {},
    ),
  );
  context = Context.make(Sessions, local.service);
});

afterAll(async () => {
  await local.dispose();
  await web.dispose();
});

const makeClient = HttpApiClient.make(CommanderApi, { baseUrl: "https://commander.internal" });
type Client = Effect.Success<typeof makeClient>;

const withClient = <A, E>(use: (client: Client) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.flatMap(makeClient, use).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provide(
        Layer.succeed(FetchHttpClient.Fetch, ((input: RequestInfo | URL, init?: RequestInit) =>
          web.handler(new Request(input as never, init), context)) as typeof globalThis.fetch),
      ),
    ),
  );

const raw = (path: string, init?: RequestInit) =>
  web.handler(new Request(`https://commander.internal${path}`, init), context);

describe("in-process smoke: connect to disconnect over the HTTP contract", () => {
  it("runs a session from connect to a written debrief", async () => {
    const connect = await withClient((client) => client.game.connect({ payload: connectBody() }));
    expect(connect).toMatchObject({ accepted: true, request_full_snapshot: true });

    const map = await withClient((client) => client.game.map({ payload: mapBody() }));
    expect(map.accepted).toBe(true);

    const first = await withClient((client) =>
      client.game.tick({ payload: fullTick({ tickId: 1, groups: squads, objectives }) }),
    );
    expect(first.commander_status).toMatchObject({ mode: "rule", active_groups: 2 });
    expect(first.commands).toEqual([]);

    // The rule commander decides on the alarm; its orders ride the next tick.
    await local.alarm(address);
    const second = await withClient((client) =>
      client.game.tick({ payload: deltaTick({ tickId: 2, sinceTick: 1, objectives }) }),
    );
    expect(second.commands.length).toBeGreaterThan(0);
    expect(new Set(second.commands.map((command) => command.command_id)).size).toBe(
      second.commands.length,
    );

    const list = await withClient((client) => client.operator.listSessions());
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0]).toMatchObject({ ...address, mode: "rule", connected: true });

    const refused = await withClient((client) =>
      Effect.flip(client.operator.setMode({ params: address, payload: { mode: "llm" } })),
    );
    expect(refused).toMatchObject({ code: "GRANT_REQUIRED" });

    const granted = await withClient((client) =>
      client.operator.grantAi({ params: address, payload: grantRequest(local.clock.now) }),
    );
    expect(granted).toMatchObject({ mode: "llm", grant: { requests_used: 0 } });

    local.clock.now += 46_000;
    await withClient((client) =>
      client.game.tick({
        payload: deltaTick({
          tickId: 3,
          sinceTick: 2,
          objectives,
          receipts: second.commands.map((command) => ({
            command_id: command.command_id,
            status: "accepted" as const,
          })),
        }),
      }),
    );
    await local.alarm(address);
    const fourth = await withClient((client) =>
      client.game.tick({ payload: deltaTick({ tickId: 4, sinceTick: 3, objectives }) }),
    );
    expect(fourth.commander_status.mode).toBe("llm");
    expect(fourth.commands).toMatchObject([
      { type: "sweep_group", params: { group_id: "g-b", destination: [1500, 20, 800] } },
    ]);

    const detail = await withClient((client) => client.operator.getSession({ params: address }));
    expect(detail.summary.grant?.requests_used).toBe(1);
    expect(detail.decisions[0]).toMatchObject({ actor: "general", status: "applied" });
    expect(detail.groups).toHaveLength(2);

    const bye = await withClient((client) => client.game.disconnect({ payload: disconnectBody() }));
    expect(bye.accepted).toBe(true);

    const debrief = await withClient((client) => client.operator.getDebrief({ params: address }));
    expect(debrief).toMatchObject({ status: "ready", model: "test/general" });
    expect(debrief.markdown).toContain("The farm was taken.");
    expect(journal.requests.map((entry) => entry.entry.request.tier)).toEqual([
      "stavka/commander",
      "stavka/heavy",
    ]);

    const revoked = await withClient((client) => client.operator.revokeAi({ params: address }));
    expect(revoked).toMatchObject({ mode: "rule", grant: null, mission_ended: true });
  });

  it("answers the contract's status codes", async () => {
    const json = (body: unknown): RequestInit => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const stale = await raw("/v1/game/tick", json(fullTick({ tickId: 50, epoch: 6 })));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "STALE_EPOCH" });

    const replayed = await raw(
      "/v1/game/tick",
      json(fullTick({ tickId: 1, groups: [squads[0]!], objectives })),
    );
    expect(replayed.status).toBe(409);
    expect(await replayed.json()).toMatchObject({ code: "TICK_REPLAYED" });

    const malformed = await raw("/v1/game/tick", json({ protocol_version: 1 }));
    expect(malformed.status).toBe(400);

    const missing = await raw("/v1/sessions/nobody/factions/US");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "SESSION_NOT_FOUND" });

    const noGrant = await raw(
      `/v1/sessions/${address.session_id}/factions/${address.faction}/mode`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "llm" }),
      },
    );
    expect(noGrant.status).toBe(409);
    expect(await noGrant.json()).toMatchObject({ code: "GRANT_REQUIRED" });

    expect((await raw("/v1/nowhere")).status).toBe(404);
  });
});
