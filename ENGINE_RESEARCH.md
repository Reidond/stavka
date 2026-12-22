# Stavka — engine research and Workbench validation log

Historical record, moved out of the pre-reset `PRODUCT.md` on 2026-12-10. It
covers what was learned about Enfusion / Enforce Script, the hands-on Workbench
tests, and the prefab and pattern appendices. Notes marked **2026-12-22** correct
entries that newer work has overtaken; the rest is unchanged.

Read it with these limits in mind:

- The hands-on sessions ran on **Workbench 1.6.0.119** (2026-02-22 → 2026-02-24).
  The addon in `mods/Stavka` runs on **1.9.0.42** and is the newer authority
  wherever the two disagree. So are "Findings on game 1.9.0.47" in
  [host/README.md](host/README.md) and
  [mods/Stavka/README.md](mods/Stavka/README.md), which were read from the 1.9
  scripts and shown on a dedicated server.
- "Part I", "SPEC.md", "RESEARCH.md" and phase numbers refer to the pre-reset
  design. Those files are not in the repository. The current specification is
  [PRODUCT.md](PRODUCT.md), which wins on every product decision.
- The Node.js test commander in Appendix C is a research harness, not the
  product backend.

**What newer versions changed or settled:**

| Entry below | What holds now |
|---|---|
| JSON through string operations (B.8) | Parse with `JsonLoadContext` |
| Wait for `!IsInitializing()` (§12, B.1, quirk 3) | Since 1.8 `SCR_AIGroup.IsInitializing()` always returns false. The addon waits for native expansion and a stable member count |
| REST headers and body (§1, §10) | `RestContext` accepts at most three custom headers and posts as `application/x-www-form-urlencoded`. `RestContext.reset()` is unsupported |
| `AIWaypoint_Move` does not work (§12, Test 3, A.4, quirk 1) | On 1.9.0.42 it works: the HQ squads walk and the trucks drive with it. The direct squads still use `ForcedMove` |
| `GetInSelected` only loads (A.4) | Used on 1.9.0.42 to board a truck, with the game's own load-supplies waypoint and `GetOut` |
| AI cannot attack in Conflict (§3) | The base prefab requires a player in the capture area (`m_bCapturingRequiresPlayer`). With that lifted, AI squads take bases (`PRODUCT.md` section 8) |
| Test 13, Conflict bases, pending | Overtaken: the addon reads bases, factions, radio range and tasks in Conflict on Arland and Everon |
| BattlEye and outbound HTTP (§10) | Tested in Workbench only. On 1.9.0.42 a BattlEye server ran without Stavka; the two together are not shown (`PRODUCT.md` section 11, M4) |
| Commander seat (not covered here) | Conflict has an AI commander seat on its HQ Commander worlds (`mods/Stavka/README.md`, "The native HQ seat") |

---

# Part II — Engine Research (Enfusion / Enforce Script)

## 1. Communication: How Commander ↔ Mod Can Talk

### Available Options in Enforce Script

**REST API (Built-in)**
- AR has a built-in `RestApi` scripting API for HTTP requests
- Created via `GetGame().GetRestApi().GetContext("https://host/")`
- Supports: GET, POST, PUT, DELETE (both async callback and blocking `_now` variants)
- `SetHeaders("Key,Value,Key,Value")` — comma-delimited pairs for custom headers
- Async callbacks via `RestCallback`: `SetOnSuccess()` / `SetOnError()`, read response via `GetData()`
- ⚠️ Blocking `_now` methods unreliable for reading responses — use async callbacks
- `FILE()` / `FILE_now()` methods for file downloads
- **Limitations**: HTTP request/response only, max 1MB data per request
- This is a **client** — the mod can call OUT to external services, not serve them
- **Tested**: Authorization Bearer, Content-Type JSON, POST body all confirmed working

**JsonApiStruct (Built-in)**
- Full JSON serialization/deserialization support
- Can encode/decode script objects to/from JSON
- `RegV()` method to register variables for auto-conversion
- Import/export from files and strings
- This is the data layer for any communication approach

**File I/O**
- Enforce Script can read/write files (JSON, text)
- Used by some mods for data persistence
- Could be used for polling-based communication (crude)

Given that Enforce Script only supports HTTP GET/POST (no raw sockets,
no TCP/UDP access), the **MVP communication** uses **aggressively optimized REST polling**:

**Confirmed: No socket access of any kind in Enforce Script.**
- No raw TCP/UDP sockets
- No low-level networking primitives
- DayZ modding community confirms the same limitation (same Enfusion engine)

**Phase 1 approach: Single-endpoint tick with optimizations**

```
Mod tick (adaptive 300ms–2s):
  POST /api/tick
  Body:    { delta_state, sergeant_reports, events, command_results }
  Response: { commands[], tick_rate_hint, request_full_snapshot }
```

Key optimizations:
1. **Single round-trip per tick** — commands return in the POST response (no separate GET)
2. **Delta state updates** — only changed data sent after initial full snapshot
3. **Compact JSON** — short field names, omit defaults, array-of-arrays for bulk data
4. **Adaptive tick rate** — 2s idle, 750ms active, 300ms burst on priority events
5. **Server-side command batching** — multiple LLM decisions in one response
6. **Tick rate hints** — commander can tell mod to speed up/slow down

Target: <50KB per tick, <500ms round-trip on localhost, <100ms on loopback.

### Native-Plugin Transport — Investigated and Cut

A C++ native-plugin path for real-time transport was researched in depth
(BattlEye implications, plugin templates, script bindings) and **removed from
the product in Revision B**. REST over the engine's built-in `RestApi` is the
sole transport; the full investigation is preserved in the session transcripts.

## 2. AI System — What AR Exposes

### Core AI Classes (from Script API)

**AIAgent** — Base AI entity (individual soldier)
- Has: controlled entity, pathfinding, behavior tree, combat properties
- Can send/receive `AIMessage` and `AIOrder`

**AIGroup / ChimeraAIGroup / SCR_AIGroup** — Group of AI agents
- The primary unit of control (squad level)
- Has: leader, agents list, current waypoint, formation
- Events: `OnLeaderChanged`, `OnWaypointAdded`, `OnWaypointCompleted`, `OnWaypointRemoved`
- Can get player count, agent count, slave/master groups
- Server-side only for events

**AIWaypoint / SCR_AIWaypoint** — Waypoint system
- Types implemented: `SCR_DefendWaypoint`, `SCR_AIWaypointArtillerySupport`,
  `SCR_SuppressWaypoint`, `SCR_SmartActionWaypoint`, `SCR_DeploySmokeCoverWaypoint`,
  `SCR_LoadSuppliesWaypoint`, `SCR_UnloadSuppliesWaypoint`
- Waypoint Cycle: `AIWaypointCycle` for repeated patrol routes
- Completion types: `All` (all members reach), `Leader` (leader reaches), `Any`

**AIOrder** — Order system
- `EAIOrderType`: None, Hold, Move, Follow, Rearm, Defend, GetIn, Attack, Custom
- Can send orders between agents and groups
- This is the key mechanism for commanding AI groups!

**AIFormationComponent** — Formations
- Groups can have formations set via component

**AIDangerEvent** — Threat detection system
- Types: NewEnemy, DamageTaken, ProjectileHit, LostTarget, GrenadeLanding,
  WeaponFire, Vehicle, Explosion, etc.
- This is what drives AI reactions — we can hook into these for sergeant reports!

**AIPathfindingComponent / ChimeraAIPathfindingComponent** — Pathfinding
- Per-agent/vehicle pathfinding
- Vehicle-specific filters can be set

**AIWorld / SCR_AIWorld / ChimeraAIWorld** — World-level AI management
- Contains NavmeshWorldComponent
- Can regenerate navmesh in areas
- Has event for group control mode changes
- TagSystem for spatial queries

**AICommunicationComponent** — AI communication
- Can be used for inter-agent messaging

**EAIUnitType** — Unit classification
- Infantry, VehicleUnarmored, VehicleMedium, VehicleHeavy, Aircraft, Fortification

### Key Waypoint Types for Our Commander

| Waypoint | Purpose |
|---|---|
| Move (AITaskGroupMove) | Move group to position |
| Defend (SCR_DefendWaypoint) | Defend position |
| Attack (implied via AIOrder_Attack) | Attack position/enemy |
| Cycle (AIWaypointCycle) | Repeated patrol routes |
| Smart Action | Context-dependent action at position |
| Suppress | Suppress target area |

### Spawning AI Groups

From SCR_ScenarioFrameworkSlotAI, the spawning process:
1. Create AI group entity with faction
2. Add agents (soldiers) from prefabs to group
3. Set formation, combat parameters
4. Add waypoints to group
5. Group AI takes over using behavior tree

The `SCR_CatalogEntitySpawnerComponent` handles spawning from catalogs:
- Uses supply/resource system
- Returns waypoint for rally point
- Supports preview/visualization

---

## 3. Game Mode — Conflict (Campaign) System

### SCR_GameModeCampaign (Conflict)

The Conflict game mode (internally "Campaign") has:

- **SCR_CampaignMilitaryBaseComponent** — Base/objective system with radio ranges
- **Faction system** — BLUFOR/OPFOR/INDFOR with campaign-specific configs
- **Remnant groups** — AI patrol/defense forces spawned around bases
- **Radio antenna range** — Determines which objectives can be captured (must be in radio range)
- **Supply/resource system** — Building, construction, logistics
- **Vehicle request system** — Request vehicles from depots

### Key Finding: AI Already Defends But Cannot Attack

> **2026-12-22:** the cause is `m_bCapturingRequiresPlayer` on the base prefab;
> with it lifted, AI squads take bases. See the table at the top.

From official docs:
> "Currently BLUFOR & OPFOR AI forces are only assigned to base defence and cannot
> capture bases on their own."

**This is exactly the gap we're filling!** AR's existing AI can defend but lacks
strategic offensive capability. Our AI Commander adds the attacking brain.

### What We Can Reuse from Conflict
- Base/objective system (positions, capture state, radio range)
- Faction management
- AI defense group spawning (already works)
- Supply/resource system
- Vehicle depot system
- Respawn system

---

## 4. NavMesh & Terrain

### NavMesh System
- Managed by `NavmeshWorldComponent` on `SCR_AIWorld` entity
- Separate navmeshes: **Soldiers** (infantry), **BTRLike** (vehicles), **LowRes** (overview)
- Vehicle navmesh is functional as of 1.2 (AI driving works)
- NavMesh streaming available for memory optimization
- **Can regenerate navmesh at runtime** via `SCR_AIWorld`

### Terrain Data
- `World.GetSurfaceY(x, z)` — Get terrain height at position
- Raycasting available via physics system
- TagSystem provides spatial indexing
- Cover system: `ChimeraCoverManagerComponent` / `CoverManagerComponent`
  - Can query cover points at runtime!
  - AI uses this for tactical positioning

### What We Can Extract for Commander
- Terrain height grid (via sampling `GetSurfaceY`)
- Cover density (via CoverManager queries)
- NavMesh accessibility (via pathfinding queries)
- Road network (used for vehicle AI)

---

## 5. Multiplayer & Networking

### Architecture
- Classical server-client (no peer-to-peer, no headless client)
- Server is authoritative
- RPC (Remote Procedure Call) for network messages
- Replication system for entity sync
- Player-hosted (listen server) or dedicated server
- **No distributed server support**

### Implications for Our Mod
- Our mod must run **server-side only** (authority)
- State reporting, command execution, AI spawning — all server authority
- REST API calls from mod → commander server must happen on server
- Players don't need the mod installed (server-side only) — BUT they do need it
  for any client-side UI (task markers, commander orders display)

---

## 6. Scenario Framework

### SCR_GameModeSFManager
- Built-in framework for creating dynamic scenarios
- Supports: task creation, objective management, AI spawning, triggers
- Task types: Move, Kill, Destroy, Interact, custom
- Layers system for organizing content
- Actions system for trigger → response logic
- Debug suite for testing

### Relevance
This is the existing "mission building" framework. We can potentially:
- Use its task system to assign objectives to players
- Leverage its AI spawning slots
- Hook into its event system for triggers

---

## 7. Existing Mods of Interest

### Game Master Enhanced (GME)
- Expands GM capabilities
- Adds: save/load, AI formation/stance/skill attributes, cycle waypoints
- Shows what's possible with modding the editor systems

### Conflict: Escalation
- Major Conflict overhaul with dynamic systems
- Squad XP, suppression, MHQ deployment
- Shows how to deeply modify the Conflict game mode
- Configurable scenarios, auto-faction patrols

### Enforce Script Extensions (ESE)
- Utility library with entity management, file I/O, math helpers
- Potential dependency for convenience functions

---

## 8. Critical Findings & Architecture Impact

### Communication: REST, Full Stop

The mod dials out over the engine's first-party `RestApi` (HTTP only — no raw
sockets exist in Enforce Script). A single `POST /api/tick` carries state up
and commands back in one round trip — validated end-to-end in Workbench,
BattlEye-safe by construction. There is no second transport phase.

### Game Master Is the Right Abstraction Layer
The Game Master (Editor) system is the "god mode" interface for Arma Reforger.
It already supports:
- Spawning any entity
- Setting waypoints
- Modifying entity properties
- Managing objectives

Our AI Commander essentially automates Game Master actions. The mod should
interface with the editor/GM systems rather than lower-level entity APIs.

### SCR_GameModeCampaign Is the Base
The Conflict game mode is our starting point. We:
1. Keep the Conflict game mode (bases, objectives, factions, supplies)
2. Add our orchestration component as a server-side mod
3. The AI Commander drives the OPFOR faction using existing campaign systems
4. Players experience a "smarter" enemy that actually attacks and maneuvers

### Fog of War Is Natural
AR's AI perception system (DangerEvents, target tracking) already limits
what individual AI units "know". Sergeant reports can be built from:
- Group's known contacts (from perception system)
- DangerEvent history
- Waypoint completion status
- Casualty tracking

This is not simulated fog of war — it's built on actual game-state perception.

---

## 9. Updated Tech Stack for Mod Side

| Component | AR System | Notes |
|---|---|---|
| Communication | RestApi + JsonApiStruct | HTTP GET/POST to commander (CF Workers) |
| AI Groups | SCR_AIGroup + AIWaypoint | Standard group/waypoint system |
| Spawning | SCR_CatalogEntitySpawnerComponent | Or direct prefab spawning |
| Orders | AIOrder (Attack, Defend, Move, etc.) | Sent to groups |
| Game Mode | SCR_GameModeCampaign (Conflict) | Base game mode |
| Objectives | SCR_CampaignMilitaryBaseComponent | Existing objective system |
| Terrain | World surface queries + CoverManager | Height, cover, navmesh |
| Perception | AIDangerEvent + perception system | For sergeant reports |
| Tasks (Players) | SCR_GameModeSFManager tasks | Show objectives to players |

---

## 10. BattlEye + Outbound HTTP from Server Mods

### Question

Will BattlEye block or flag the mod's outbound HTTP calls from the AR dedicated
server to a remote Cloudflare Workers endpoint?

### Finding: LOW RISK — Almost certainly safe

> **2026-12-22:** everything below was tested in Workbench or read in documents.
> Stavka has not yet run on a server with BattlEye on.


**Evidence strongly suggests BattlEye does NOT interfere with server-side outbound HTTP
using the engine's built-in RestApi.**

#### 1. RestApi is a first-party Enfusion engine feature

The `RestContext` class is part of the Enfusion engine's `GameLib` (implemented in C++,
exposed to Enforce Script). It supports GET, POST, PUT, DELETE, custom headers via
`SetHeaders()`, async callbacks, and file downloads. The official BI wiki example uses
`https://httpbin.org/` as the target URL — confirming arbitrary remote endpoints are
supported by design.

Source: BI Community Wiki "Arma_Reforger:REST_API_Usage", Enfusion Script API reference
for `RestContext` interface (GameLib/generated/online/RestContext.c).

#### 2. Existing AR mods already make outbound HTTP calls on BE-enabled servers

- **PG - RestApi** (Workshop ID: 626F012CCC661DFA) — Sends HTTP requests to Discord
  channels for logging player joins, spawns, chat. Requires a companion JS server.
  Published Sep 2024, listed for game version 1.2.0.
- **ReforgerWhitelist** — Server-side mod that makes HTTP calls to an external API
  for player whitelist verification. Multiple implementations on GitHub.
- These mods would not exist or function if BattlEye blocked outbound HTTP.

#### 3. DayZ (same engine, same BattlEye) uses RestApi extensively

DayZ uses the same Enfusion engine and BattlEye integration. The DayZ modding ecosystem
has widespread RestApi usage for external server communication:

- **CRDTN Core** — Framework mod with full RestApi wrapper for external databases,
  authentication servers, and shop systems. Used across many DayZ servers.
- **DayZ Universal API** (Steam Workshop) — Complete backend API framework allowing
  mods to communicate with external web services for cross-server data, player
  statistics, and authentication. 600+ favorites on Steam Workshop.
- **Multiple commercial DayZ mods** use RestApi to phone-home for license verification,
  connecting to developer-operated backend servers.

All of these work on BattlEye-enabled servers (BattlEye is mandatory on DayZ and
cannot be disabled on public servers).

#### 4. BattlEye's architecture targets client-side cheating, not server HTTP

BattlEye's documented architecture focuses on:
- **Client-side**: DLL injection blocking, memory scanning, process monitoring,
  kernel-mode driver for anti-tamper. This is where all the protective scanning happens.
- **Server-side**: RCon administration, player monitoring, ban enforcement,
  client response verification. The server component does NOT scan or restrict
  the game server process's own network activity.

BattlEye blocks things like unauthorized DLLs loading into the game process (see:
opentrack/NPClient64.dll being blocked on client-side). But server-side scripts using
the engine's own built-in HTTP client are fundamentally different — they're using a
sanctioned engine API, not injecting foreign code.

#### 5. The HTTP calls originate from the engine itself

When our mod calls `GetGame().GetRestApi().GetContext(url).POST(...)`, the actual HTTP
request is made by the C++ Enfusion engine code, not by injected or external code.
From BattlEye's perspective, this is indistinguishable from the game's own network
activity (which already makes HTTP calls for Workshop downloads, server browser
registration, and other built-in features).

### Remaining Minor Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| Server firewall blocks outbound HTTPS | Low | Standard Hetzner config allows outbound; verify port 443 |
| AR RestApi has undocumented URL restrictions | Very Low | Official example uses httpbin.org; PG-RestApi uses Discord URLs |
| BattlEye update adds server-side HTTP monitoring | Very Low | Would break existing ecosystem of mods; extremely unlikely |
| RestApi reliability under high-frequency polling | Unknown | Needs stress testing — separate concern from BE |

### Risk Downgrade

**Previous assessment**: BattlEye blocking REST calls — **High risk**
**Revised assessment**: **No risk** — Hands-on testing confirms all RestApi features work
from Workbench. GET, POST, custom headers, Authorization Bearer, JSON content-type all
verified against both httpbin.org (HTTPS) and localhost (HTTP). Multiple existing mods
confirm this works on BE-enabled dedicated servers.

### Also Fixed: Custom Headers

Previous research noted "no custom headers" as a limitation. This was incorrect.
`RestContext.SetHeaders()` exists in the API. This means we CAN send an
`Authorization: Bearer <key>` header directly — no need for URL params or body-based auth.

### Hands-On RestApi Testing (Workbench 1.6.0.119)

Conducted live testing from Enfusion Workbench against both httpbin.org and localhost
Node.js server to confirm exact behavior. Results:

**SetHeaders format**: Comma-delimited key,value pairs as a single string.
```csharp
ctx.SetHeaders("Content-Type,application/json,Authorization,Bearer sk-stavka-test123");
```
The wiki says "no support for custom headers" — **this is wrong**. SetHeaders works.
Error message `"Number of strings must be even!"` confirms internal parsing splits on commas
and expects paired entries.

**Confirmed on the wire** (Node.js server logs):
```
authorization: Bearer sk-stavka-test123
content-type: application/json
```
Both headers arrive correctly. JSON POST body arrives intact.

**Blocking `_now` methods are unreliable for responses:**
- `GET_now()` returns empty string after `reset()` or context reuse
- `POST_now()` returns the sent body, not the server response
- These may work for fire-and-forget but cannot be used to read responses

**Async callbacks work correctly:**
```csharp
class StavkaRestCallback : RestCallback
{
    void StavkaRestCallback()
    {
        SetOnSuccess(OnSuccess);
        SetOnError(OnError);
    }
    void OnSuccess() { string data = GetData(); }  // Contains server response
    void OnError()   { /* handle error */ }
}

ctx.GET(callback, "/endpoint");           // Async GET
ctx.POST(callback, "/endpoint", body);    // Async POST
```
`GetData()` returns the full server response body. Callbacks fire on subsequent frames.

**Summary of RestApi capabilities (confirmed by testing):**

| Feature | Status | Notes |
|---------|--------|-------|
| GET | ✅ | Works with async callback |
| POST + JSON body | ✅ | Body arrives intact |
| PUT / DELETE | ✅ | In API, not yet tested |
| Custom headers | ✅ | `SetHeaders("K,V,K,V")` comma format |
| Authorization header | ✅ | Bearer token arrives correctly |
| Content-Type header | ✅ | application/json works |
| Async callbacks | ✅ | `RestCallback` + `GetData()` |
| Blocking `_now` response | ⚠️ | Unreliable — don't use for reading responses |
| HTTPS (remote) | ✅ | httpbin.org works |
| HTTP (localhost) | ✅ | localhost:3000 works |
| File download | Untested | `FILE` / `FILE_now` methods exist |

**For stavka**: Use async `POST(callback, ...)` for all mod→commander communication.
Set headers once on context creation. Read responses via `GetData()` in success callback.

---

## 11. Risk Assessment

| Risk | Impact | Mitigation |
|---|---|---|
| REST API 1MB limit | Medium | Compress/paginate state snapshots |
| REST API latency (polling) | Low | Strategic decisions don't need <1s latency |
| REST API reliability under load | Medium | Stress test early; adaptive tick rate + retry logic |
| Navmesh/terrain data volume | Medium | One-time extraction, cache in CF KV/DO |
| BattlEye blocking REST calls | ~~High~~ **None** | Hands-on tested: GET, POST, headers, auth all confirmed working (see §10) |
| Conflict mode complexity | Medium | Start with minimal hooks, expand gradually |
| AI group limits | Medium | Hard cap + performance testing |
| Enforce Script debugging | Medium | Use Diag executables + Workbench debugger |

---

## 12. AI Group Spawning & Waypoint Testing (Hands-On)

Tested in Workbench 1.6.0.119, Game Master scenario on Arland.

### Group Spawning

- **Prefab**: `{E552DABF3636C2AD}Prefabs/Groups/OPFOR/Group_USSR_RifleSquad.et`
- `GetGame().SpawnEntityPrefab()` returns `SCR_AIGroup` entity
- **Agents spawn asynchronously** — ~1 second (60 frames) after group entity creation
- Must poll `GetAgentsCount() > 0 && !IsInitializing()` before assigning orders
- Group spawns with 6 agents (rifle squad)
- `GetLeaderAgent()` → `GetControlledEntity()` → `GetOrigin()` works for position tracking
- `SCR_AIGroupUtilityComponent` present and accessible via `GetGroupUtilityComponent()`
- Cannot use `ref` keyword with `SCR_AIGroup` (managed class)

### Waypoint Assignment — Critical Finding

> **2026-12-22:** seen on 1.6. On 1.9.0.42 `AIWaypoint_Move` works on foot and
> for a truck.


**`AIWaypoint_Move` DOES NOT WORK.** The AI group stays in `SCR_AIIdleActivity` and
does not execute normal move waypoints assigned via `AddWaypoint()`. This appears to be
an engine/behavior tree issue — the utility component never transitions from idle to move.

**`AIWaypoint_ForcedMove` WORKS.** Using `{06E1B6EBD480C6E0}Prefabs/AI/Waypoints/AIWaypoint_ForcedMove.et`
makes groups move to the waypoint position reliably.

This matches Game Master behavior — GM uses ForcedMove for its waypoint commands.

### Waypoint API Details

```csharp
// Spawn waypoint
Resource wpRes = Resource.Load("{06E1B6EBD480C6E0}Prefabs/AI/Waypoints/AIWaypoint_ForcedMove.et");
IEntity wpEnt = GetGame().SpawnEntityPrefab(wpRes, world, params);
AIWaypoint wp = AIWaypoint.Cast(wpEnt);

// Configure before adding to group
wp.SetCompletionRadius(30);

// Assign to group (group must be fully initialized)
group.AddWaypoint(wp);

// Verify
AIWaypoint curWP = group.GetCurrentWaypoint();  // Returns the active waypoint
```

### Confirmed Prefab GUIDs

| Prefab | GUID | Status |
|--------|------|--------|
| USSR Rifle Squad | `{E552DABF3636C2AD}Prefabs/Groups/OPFOR/Group_USSR_RifleSquad.et` | ✅ |
| US Fire Team | `{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et` | Untested |
| ForcedMove | `{06E1B6EBD480C6E0}Prefabs/AI/Waypoints/AIWaypoint_ForcedMove.et` | ✅ Works |
| Attack | `{1B0E3436C30FA211}Prefabs/AI/Waypoints/AIWaypoint_Attack.et` | ✅ Works |
| Defend | `{93291E72AC23930F}Prefabs/AI/Waypoints/AIWaypoint_Defend.et` | ✅ Works |
| SearchAndDestroy | `{B3E7B8DC2BAB8ACC}Prefabs/AI/Waypoints/AIWaypoint_SearchAndDestroy.et` | ✅ Works |
| Patrol | `{22A875E30470BD4F}Prefabs/AI/Waypoints/AIWaypoint_Patrol.et` | ✅ Works |
| Move | `{750A8D1695BD6998}Prefabs/AI/Waypoints/AIWaypoint_Move.et` | ❌ Broken (idle) |
| Cycle | `{35BD6541CBB8AC08}Prefabs/AI/Waypoints/AIWaypoint_Cycle.et` | Untested |
| Follow | `{A0509D3C4DD4475E}Prefabs/AI/Waypoints/AIWaypoint_Follow.et` | Untested |
| GetIn | `{712F4795CF8B91C7}Prefabs/AI/Waypoints/AIWaypoint_GetIn.et` | Loads (untested behavior) |
| GetOut | `{C40316EE26846CAB}Prefabs/AI/Waypoints/AIWaypoint_GetOut.et` | ✅ Works (→ SCR_BoardingWaypoint) |
| Wait | `{531EC45063C1F57B}Prefabs/AI/Waypoints/AIWaypoint_Wait.et` | Untested |
| Scout | `{A88F0B6CF25BD1DE}Prefabs/AI/Waypoints/AIWaypoint_Scout.et` | Untested |
| Suppress | `{ED8277F35B46B4AA}Prefabs/AI/Waypoints/AIWaypoint_Suppress.et` | Untested |
| GetInNearest | `{B049D4C74FBC0C4D}Prefabs/AI/Waypoints/AIWaypoint_GetInNearest.et` | ✅ Works (→ SCR_BoardingTimedWaypoint) |
| GetInSelected | `{8AD8C82346156494}Prefabs/AI/Waypoints/AIWaypoint_GetInSelected.et` | Loads (untested behavior) |
| UAZ469 | `{259EE7B78C51B624}Prefabs/Vehicles/Wheeled/UAZ469/UAZ469.et` | ✅ Works (5 slots, 2000 HP) |
| USSR Fire Group (Guard) | `{6F72F05752ED62A8}Prefabs/Groups/OPFOR/Group_USSR_FireGroup_Guard.et` | ✅ Works (4 agents) |

### Waypoint Behavior Observations

Tested 4 waypoint types simultaneously on Arland, 4 USSR Rifle Squads:

- **Attack**: Moves steadily toward waypoint (~6m/3s). Aggressive movement.
- **Defend**: Holds position with minor drift (~8m over 20s). Patrols small area around waypoint.
- **SearchAndDestroy**: Moves toward waypoint (~6m/3s) while scanning. Similar speed to Attack.
- **Patrol**: Wanders around waypoint area, not beelining. Explores the vicinity.

No `ForcedAttack` or `ForcedDefend` variants exist — only `ForcedMove`.
Normal `Move` is the only broken waypoint type; all tactical waypoints work via `AddWaypoint()`.

### For Stavka

- All `move_group` commands must use `ForcedMove` waypoint
- Always wait for `IsInitializing() == false` before assigning waypoints
- Track group positions via leader agent polling
- Waypoint GUIDs should be configurable (in case they change across versions)

### Group Despawn & Order Reassignment

Tested multi-group lifecycle: spawn 3 groups, despawn one, reassign another.

**Despawn procedure** (confirmed working):
```csharp
// 1. Delete all agent entities
array<AIAgent> agents = {};
group.GetAgents(agents);
foreach (AIAgent agent : agents)
{
    IEntity ent = agent.GetControlledEntity();
    if (ent)
        SCR_EntityHelper.DeleteEntityAndChildren(ent);
}
// 2. Delete the group entity
SCR_EntityHelper.DeleteEntityAndChildren(group);
group = null;
```

- Delete agents first, then group entity
- No crashes or side effects — other groups continue unaffected
- Null check on group reference works after deletion

**Order reassignment** (confirmed working):
```csharp
// Remove old waypoint
AIWaypoint curWP = group.GetCurrentWaypoint();
group.RemoveWaypoint(curWP);
SCR_EntityHelper.DeleteEntityAndChildren(curWP);

// Assign new waypoint
AIWaypoint newWP = SpawnWaypoint(prefab, pos, radius);
group.AddWaypoint(newWP);
```

- `RemoveWaypoint()` + `AddWaypoint()` works for changing orders
- Group immediately transitions to new behavior (e.g. ForcedMove → Defend)
- Clean up old waypoint entity to avoid leaks

**`CallLater()` confirmed**: `GetGame().GetCallqueue().CallLater(method, ms, false)` works
for delayed execution — cleaner than frame-counting for timed sequences.

### State Extraction (World → JSON)

Full state extraction tested: enumerate all AI groups, build JSON payload.

**Working APIs**:
- `GetGame().GetAIWorld()` → `AIWorld` (not null)
- `group.GetFaction().GetFactionKey()` → `"USSR"`, `"US"` etc.
- `group.GetLeaderAgent().GetControlledEntity().GetOrigin()` → leader position
- `group.GetCurrentWaypoint()` → `AIWaypoint` with `.Type()` and `.GetOrigin()`
- `group.GetAgents(array<AIAgent>)` → per-agent enumeration
- `agent.GetControlledEntity().GetOrigin()` → individual soldier position
- `ent.GetPrefabData().GetPrefabName()` → full prefab path (e.g. `Character_USSR_SL.et`)
- `System.GetTickCount()` → engine tick as integer

**JSON payload size**: ~890 bytes per group (6 agents with positions + prefabs).
20-group battle ≈ 18KB per tick — trivially small.

**Squad roles visible from prefabs**: SL (Squad Leader), AR (Automatic Rifleman),
AT (Anti-Tank), AAT (Assistant AT), SR (Sharpshooter), LAT (Light AT).

**Production optimization**: Per-member positions likely unnecessary for commander decisions.
Group-level payload (leader pos, agent count, waypoint, faction) ≈ 200 bytes/group.
Send member details only on demand or at lower frequency.

### Group Enumeration — What Works and What Doesn't

**APIs that DO NOT EXIST in Enforce Script** (compile errors):
- `AIWorld.GetAIGroupCount()` / `AIWorld.GetAIGroup(i)` — no indexed group access
- `QueryEntitiesByClassName("SCR_AIGroup")` — method doesn't exist
- Groups are NOT spatial entities — `QueryEntitiesBySphere` doesn't find them

**Working discovery method** — Character → Group trace:
```
QueryEntitiesBySphere → find SCR_ChimeraCharacter
  → FindComponent(AIControlComponent) → GetAIAgent()
    → GetParentGroup() → SCR_AIGroup (deduplicate in set)
```
Works but scans 21,540 entities to find 16 characters → 3 groups. Too expensive per tick.

**`SCR_AIWorld`** is accessible: `SCR_AIWorld.Cast(GetGame().GetAIWorld())` succeeds.

[DECISION] **Mod must maintain its own group registry.** When the commander issues
`spawn_group`, the mod tracks the `SCR_AIGroup` reference in an internal array.
State extraction iterates this array — never scans the world. Character→Group trace
is a fallback/debug tool only.

### Confirmed Faction Keys & Squad Compositions

**OPFOR — USSR Rifle Squad** (`Group_USSR_RifleSquad.et`): 6 agents
- SL (Squad Leader), AR (Auto Rifleman), AT (Anti-Tank)
- AAT (Assistant AT), SR (Sharpshooter), LAT (Light AT)

**BLUFOR — US Fire Team** (`Group_US_FireTeam.et`): 4 agents
- TL (Team Leader), AR (Auto Rifleman), GL (Grenadier), LAT (Light AT)

### Health & Alive Status

**Working health APIs** (all on `SCR_CharacterDamageManagerComponent`):
- `GetHealth()` → float (100 = full)
- `GetMaxHealth()` → float (100)
- `GetState()` → EDamageState enum: 0=healthy, 2=destroyed
- `IsDestroyed()` → bool
- `Kill(Instigator.CreateInstigator(null))` → instant kill

**Alternative**: `CharacterControllerComponent.IsDead()` → bool (also works)

**Component hierarchy**: `DamageManagerComponent` (base) → `SCR_DamageManagerComponent` → `SCR_CharacterDamageManagerComponent`. Characters have the most specific subclass. All three are findable via `FindComponent()`.

**Dead agent behavior**:
- Dead agents are **automatically removed** from `GetAgents()` — agent count drops immediately
- `Kill()` warning about instigator context is harmless (cosmetic log)
- No need to manually clean up dead agent references

[CRITICAL] **Group auto-deletes when all agents die.** After killing all members,
the `SCR_AIGroup` reference becomes null. The mod's group registry must null-check
before accessing any group. Pattern:
```csharp
if (!m_aGroups[i]) { m_aGroups.Remove(i); i--; continue; }
```

**For state extraction**: `group.GetAgentsCount()` is sufficient — already excludes
dead agents. No need to probe individual health unless the commander needs
wounded/healthy breakdown.

### Vehicle Spawning & Boarding

**Confirmed vehicle prefab**:
- UAZ469: `{259EE7B78C51B624}Prefabs/Vehicles/Wheeled/UAZ469/UAZ469.et`
- 5 compartments: 1 `PilotCompartmentSlot` + 4 `CargoCompartmentSlot`
- Health: 2000/2000

**Confirmed group prefab for vehicles**:
- USSR Fire Group (Guard, 4 agents): `{6F72F05752ED62A8}Prefabs/Groups/OPFOR/Group_USSR_FireGroup_Guard.et`
- Fits UAZ exactly (4 agents → 4 cargo slots, pilot empty)

**GetIn waypoints** — all 3 prefabs exist and load:
- `{712F4795CF8B91C7}` AIWaypoint_GetIn
- `{B049D4C74FBC0C4D}` AIWaypoint_GetInNearest → resolves to `SCR_BoardingTimedWaypoint`
- `{8AD8C82346156494}` AIWaypoint_GetInSelected

**GetInNearest confirmed working**:
- Place waypoint at vehicle position, assign to group via `AddWaypoint()`
- AI walks to vehicle (~50m in test), boards over ~25-30s
- `REPORT_MOUNT_AS` callsign error is cosmetic, doesn't affect behavior
- "Stuck trying to get into vehicle" warning self-resolves

**Boarding detection APIs**:
- `BaseCompartmentManagerComponent.GetCompartments(array)` → enumerate all slots
- `BaseCompartmentSlot.GetOccupant()` → null if empty, entity if occupied
- `BaseCompartmentSlot.Type()` → `PilotCompartmentSlot` or `CargoCompartmentSlot`
- `CompartmentAccessComponent.IsInCompartment()` → bool per agent
- `VehicleControllerComponent` present on vehicles

**Vehicle health**: `SCR_DamageManagerComponent.GetHealth()/GetMaxHealth()` works (same as characters).

[DECISION] For stavka vehicle commands: spawn vehicle → spawn group → assign GetInNearest
at vehicle pos → ForcedMove after boarding complete → GetOut at destination → infantry orders.
Full lifecycle confirmed working. See "Vehicle Drive + Dismount" section below.

### Vehicle Drive + Dismount (Full Lifecycle)

Tested complete mechanized cycle: board → drive 500m → dismount.

**Full sequence works**:
1. Spawn vehicle + group → `GetInNearest` waypoint → ~25s boarding
2. `RemoveWaypoint` boarding WP → `ForcedMove` 500m east → AI drives vehicle
3. Poll `vector.DistanceXZ()` until within completion radius → `GetOut` waypoint → ~9s dismount

**ForcedMove works for mounted movement** — no special "drive" waypoint needed.
AI driver navigates terrain/roads autonomously with squad aboard.

**GetOut waypoint**: `{C40316EE26846CAB}` → resolves to `SCR_BoardingWaypoint`.
All agents dismount within ~9 seconds.

**Observed behaviors**:
- Vehicle occasionally stalls briefly (~15-30s), agents may dismount/re-board (occupied 3/4 → 4/4). Self-recovers.
- AI doesn't drive in a straight line — follows terrain, weaves around obstacles
- Overshoots waypoint slightly (~45m) but stays within completion radius
- Drive speed: ~500m in ~3 minutes (~10 km/h average including stalls)

**Stavka mechanized command sequence**:
```
spawn_vehicle → spawn_group → GetInNearest (at vehicle pos)
  → poll occupied == agentCount
  → RemoveWaypoint + ForcedMove (to destination)
  → poll DistanceXZ < radius
  → RemoveWaypoint + GetOut
  → poll occupied == 0
  → assign infantry waypoint (Attack/Defend/etc.)
```

**`CallLater` with repeat=true confirmed**: Use for polling loops.
`GetGame().GetCallqueue().Remove(method)` stops the repeating call.

### Event Hooks

Tested group-level and per-agent event subscriptions.

**Group events (confirmed working)**:
```csharp
// Subscribe to agent removal (death/removal)
group.GetOnAgentRemoved().Insert(OnAgentRemoved);
// Callback signature:
void OnAgentRemoved(AIGroup group, AIAgent agent)
{
    int remaining = group.GetAgentsCount();
    IEntity ent = agent.GetControlledEntity(); // still valid at callback time
}

// Subscribe to agent addition
group.GetOnAgentAdded().Insert(OnAgentAdded);
// Same signature: void OnAgentAdded(AIGroup group, AIAgent agent)
```

- `GetOnAgentRemoved()` fires immediately on death — provides group, agent, and remaining count
- `GetOnAgentAdded()` hooks successfully (untriggered in test — no dynamic additions)
- Agent's controlled entity is still accessible at callback time (prefab name readable)
- Fires once per death: killing 4 agents → 4 sequential callbacks with decreasing count (3→2→1→0)

**Per-agent damage events**:
- `SCR_CharacterDamageManagerComponent.GetOnDamage().Insert()` — hooks successfully
- **Callback signature is NOT the 8-param version** — engine passes `BaseDamageContext` as first param
- Error: `expected 'int', got 'BaseDamageContext'` — correct signature likely:
  `void OnDamaged(BaseDamageContext ctx)` or similar
- Not critical for Phase 1 — agent removal events are sufficient

**Other findings**:
- `EventHandlerManagerComponent` present on all characters
- `SCR_BaseGameMode.OnControllableDestroyed` available as override
- ScriptInvokerBase is a template — call `.Insert()` directly on the return value,
  don't store as a typed variable

[DECISION] **Use `GetOnAgentRemoved()` as the primary event hook.** The mod registers
this callback on every spawned group. When it fires, update the group registry
(decrement count, flag for state report). No polling needed for casualty tracking.
`GetOnDamage` can be explored later for detailed combat reports.

### Combat Engagement Test

Tested two-faction engagement: USSR Rifle Squad (6) vs US Fire Team (4) at 150m.

**AI does NOT auto-engage** — groups spawned 150m apart with no waypoints sat idle
for 10+ seconds. Waypoints are required to initiate movement and combat.

**Attack waypoint triggers engagement**:
- Both sides given `AIWaypoint_Attack` toward each other at t=15s
- Groups advanced, closed from 150m to ~75m over ~30s
- First casualty (BLUFOR GL) at ~76m range, ~90s after attack order
- After first kill, both sides stalled at ~75-85m in cover positions
- Only 1 kill in 2 minutes total — AI is cautious, uses cover

**Combat behavior observations**:
- AI spreads out significantly during advance (50m+ between squad members)
- Groups don't charge — they find cover and engage from positions
- Numerical advantage (6v4) preserved: OPFOR took 0 casualties
- Distance matters: 150m spawn with attack waypoints produces slow, attritional combat
- For faster engagements, use closer spawn distances or `SearchAndDestroy` waypoints

**Event hooks worked during combat**: `OnAgentRemoved` fired correctly with
prefab identification and remaining count. Suitable for real-time casualty reporting.

[DECISION] For stavka: Attack waypoints at moderate range (~100-200m) produce
realistic attritional combat. For decisive engagements, the commander should
maneuver groups closer or use SearchAndDestroy. Auto-engagement without waypoints
does not occur — the commander must always issue explicit orders.

### Full Round-Trip: Mod → REST → Commander → Execute

Tested complete tick cycle: build state JSON → POST to localhost → parse response → execute commands.

**Pipeline confirmed working**:
1. Mod builds state JSON from group registry (faction, agentCount, leaderPos, waypoint)
2. `RestContext.POST(callback, "/api/tick", stateJson)` sends to commander
3. `StavkaTickCallback.OnSuccess(data, dataSize)` receives response
4. Mod parses JSON commands and executes them (move_group, spawn_group)

**REST details**:
- `RestContext` from `GetGame().GetRestApi().GetContext("http://localhost:3000")`
- Headers: `ctx.SetHeaders("Content-Type,application/json,Authorization,Bearer sk-stavka-test123")`
- Callback class must be stored as `ref` member to prevent garbage collection
- `OnSuccess` warning (`Function was not set for event: 'OnSuccess'`) is cosmetic — callback fires correctly
- Response body available as `string data` param in `OnSuccess`

**JSON parsing in Enforce** (all confirmed working):
- `string.IndexOf()` / `string.IndexOfFrom()` — find keys in JSON
- `string.Substring(start, length)` — extract values
- `string.Split(",", array, false)` — split comma-separated values
- `string.ToInt()` / `string.ToFloat()` / `string.Trim()` — type conversion
- `string.Format()` has **9-parameter limit** — split large formats into multiple calls

**Command execution tested**:
- `move_group`: parse groupId + position → RemoveWaypoint + ForcedMove → ✅
- `spawn_group`: parse prefab + position → SpawnEntityPrefab + registry insert → ✅
- Empty commands array: no action → ✅

**State payload sizes**: 135 bytes (1 group), 274 bytes (2 groups). Scales linearly ~135 bytes/group.

[CRITICAL] Callback must be stored as `ref` class member, not local variable.
Local refs get garbage-collected before the async response arrives.

### State Extraction (Groups → JSON)

Tested building a complete world-state JSON string from spawned groups.

**Working APIs**:
- `System.GetTickCount()` — integer tick counter for state versioning
- `group.GetFaction().GetFactionKey()` — returns faction string (e.g. `"USSR"`)
- `ent.GetPrefabData().GetPrefabName()` — full prefab GUID path per agent
- `group.GetLeaderAgent().GetControlledEntity().GetOrigin()` — leader position
- `group.GetAgents(agents)` — iterate all members with position + prefab
- `group.GetCurrentWaypoint()` — type string + world position

**JSON size**: 3 groups × 6 agents = ~2.7 KB. Estimated ~18 KB for 20 groups (full battlefield).
Dropping individual member positions → ~2 KB for 20 groups (leader pos + count only).

**Production optimization**: The mod should track its own spawned groups in an array rather than
querying `AIWorld` each tick, since we only care about stavka-managed groups. JSON is built
via string concatenation — no JSON library needed in Enforce Script.

**Sample output per group**:
```json
{
  "id": 0,
  "faction": "USSR",
  "agentCount": 6,
  "leaderPos": [2059, 40.81, 2047],
  "waypoint": {"type": "SCR_AIWaypoint", "pos": [2359, 78.98, 2047]},
  "members": [{"pos": [2059, 40.81, 2047], "prefab": "...Character_USSR_SL.et"}, ...]
}
```


---

# Part III — Workbench Validation Log

Chronological record of every hands-on test run in Enfusion Workbench (1.6.0.119),
on the Arland map in Game Master, between 2026-02-22 and 2026-02-24. Each test was a
`modded class SCR_BaseGameMode` script (later refactored into a `StavkaTestBase`
harness with named test runners) with a 5-second auto-trigger after world load.

## Test 1 — Terrain Extraction Benchmark

**Question:** Is `World.GetSurfaceY()` fast enough to extract a full heightmap at load time?

**Method:** Sample the Arland playable area (~4 × 4 km) on progressively finer grids,
timing with `System.GetTickCount()`.

**Results:**

| Grid | Samples | Time | Rate |
|------|---------|------|------|
| 100 m | 1,640 | 1 ms | 1,640/ms |
| 50 m | 6,480 | 2 ms | 3,240/ms |
| 25 m | 25,758 | 3 ms | 8,586/ms |
| **10 m** | **160,785** | **20 ms** | **8,039/ms** |

**Extrapolation:** Everon (~10 × 10 km) ≈ 1M samples in ~120 ms at a 10 m grid.

**Conclusions:** Extract terrain at load time; no cache files needed. `min = -256`
is the out-of-bounds/ocean sentinel — filter during extraction.

## Test 2 — REST API Outbound + Auth

**Question:** Can the mod POST JSON with auth headers to an external server and read the response?

**Method:** Node.js HTTP server on `localhost:3000` logging everything; Workbench
script driving `GetGame().GetRestApi().GetContext(...)`.

**Results:**
- `ctx.SetHeaders("Content-Type,application/json,Authorization,Bearer sk-stavka-test123")`
  — headers are **comma-delimited key,value pairs** in one string. Both headers arrived intact.
- POST body arrives as valid JSON.
- **Blocking `_now` methods are broken**: `GET_now()` returns empty, `POST_now()` echoes
  the *sent* body instead of the server response.
- **Async callbacks work**: subclass `RestCallback`, override `OnSuccess(string data, int dataSize)`
  / `OnError(int errorCode)` / `OnTimeout()`. Response body arrives in `data`.
  (A cosmetic warning `Function was not set for event: 'OnSuccess'` prints but the
  callback fires correctly.)
- BattlEye risk downgraded to **None** — first-party engine API, tested end to end.

## Test 3 — Waypoint Type Validation

**Question:** Which waypoint prefabs actually make AI groups act? (Earlier finding:
`AIWaypoint_Move` leaves AI in `SCR_AIIdleActivity`.)

**Method:** Spawn four USSR rifle squads in a line, assign Attack / Defend /
SearchAndDestroy / Patrol simultaneously, track leader positions every 3 s for 20 s.
The full 43-waypoint prefab catalog was dumped from the Resource Browser first
(see Appendix A) — notably **no ForcedAttack or ForcedDefend variants exist**.

**Results:** all four tactical waypoints work via plain `AddWaypoint()`:

| Waypoint | Runtime class | Observed behavior |
|----------|--------------|-------------------|
| Attack | `SCR_EntityWaypoint` | Steady aggressive advance (~6 m / 3 s) |
| Defend | `SCR_DefendWaypoint` | Holds position, small-radius patrol drift |
| SearchAndDestroy | `SCR_SearchAndDestroyWaypoint` | Advances while scanning, Attack-like speed |
| Patrol | `SCR_AIWaypoint` | Wanders the vicinity, no beeline |
| ForcedMove | `SCR_AIWaypoint` | Beeline to position (validated earlier) |
| Move | — | ❌ **Broken — AI stays idle. Never use.** |

**Conclusion:** the commander gets a native 5-order vocabulary (move / attack /
defend / sweep / patrol) with zero custom AI work.

## Test 4 — Multi-Group Spawn + Despawn + Order Reassignment

**Method:** Spawn 3 groups with different orders; at t+8 s delete Group 2 entirely;
at t+14 s swap Group 1's ForcedMove for a Defend.

**Results:**
- **Despawn**: delete each agent's controlled entity via
  `SCR_EntityHelper.DeleteEntityAndChildren(ent)`, then the group entity itself.
  All 6 agents + group deleted cleanly; the other two groups continued their orders
  untouched; the nulled reference reads as null afterward.
- **Reassignment**: `group.RemoveWaypoint(curWP)` → delete the old waypoint entity →
  `AddWaypoint(newWP)`. The group transitions immediately (ForcedMove → Defend, holds).
- `GetGame().GetCallqueue().CallLater(method, ms, repeat)` confirmed for timed
  sequencing; far cleaner than frame counting.

## Test 5 — State Extraction (World → JSON)

**Method:** Spawn 3 squads with distinct waypoints, then serialize everything into a
JSON string by hand (string concatenation — no JSON library exists in Enforce).

**Results:** 2,675-byte payload for 3 groups × 6 agents. Confirmed APIs:
`GetFaction().GetFactionKey()` (`"USSR"`/`"US"`), `GetLeaderAgent()`,
`GetCurrentWaypoint()` (+ `.Type()`, `.GetOrigin()`), `GetAgents(array)`,
`GetControlledEntity().GetOrigin()`, `GetPrefabData().GetPrefabName()`,
`System.GetTickCount()`. Squad roles are readable straight from member prefab names
(SL, AR, AT, AAT, SR, LAT…). ~890 B/group with member detail, ~135 B/group without —
a 20-group battle is ≈ 18 KB or ≈ 3 KB respectively.

## Test 6 — Group Enumeration

**Question:** Can the mod discover all AI groups in the world from scratch?

**Results:**
- `AIWorld.GetAIGroupCount()` / `GetAIGroup(i)` — **do not exist** (compile error).
- `QueryEntitiesByClassName()` — **does not exist**.
- Groups are **not spatial entities**; sphere queries never return them.
- Working fallback: sphere-query characters → `AIControlComponent` → `GetAIAgent()`
  → `GetParentGroup()` → dedupe. Correct, but scanned **21,540 entities** to find 16
  characters → 3 groups. Too expensive per tick.
- `SCR_AIWorld.Cast(GetGame().GetAIWorld())` succeeds (object exists, just no group list).

**Decision:** the mod maintains its **own group registry** (`ref array<SCR_AIGroup>`),
populated on `spawn_group`, null-swept every tick. The character→group trace is a
debug tool only. Bonus: BLUFOR US Fire Team roster confirmed (TL/AR/GL/LAT, 4 agents).

## Test 7 — Health / Alive Status

**Method:** Probe every damage API on a healthy squad, kill one agent, then wipe the squad.

**Results:**
- Component chain on characters: `DamageManagerComponent` →
  `SCR_DamageManagerComponent` → `SCR_CharacterDamageManagerComponent` (all findable).
- Healthy: `GetHealth()=100/100`, `GetState()=0`, `IsDestroyed()=false`,
  `CharacterControllerComponent.IsDead()=false`.
- `dmgMgr.Kill(Instigator.CreateInstigator(null))` → instant: hp 0, state 2, destroyed.
  (The "No instigator type" warning is cosmetic.)
- **Dead agents auto-remove from `GetAgents()`** — count drops immediately; no cleanup needed.
- **A fully wiped group auto-deletes** — the `SCR_AIGroup` reference becomes null.
  Registry code must null-check every access.
- `EDamageState`: 0 = healthy, 2 = destroyed.
- Consequence: `GetAgentsCount()` alone is a sufficient per-group health metric.

## Test 8 — Vehicle Spawn + Boarding

**Method:** Spawn a UAZ469, spawn a 4-man USSR Guard fire group 30 m away, assign
`GetInNearest` at the vehicle.

**Results:**
- UAZ469 `{259EE7B78C51B624}`: 5 compartments (1 `PilotCompartmentSlot` +
  4 `CargoCompartmentSlot`), 2000/2000 HP, has `VehicleControllerComponent`.
- All three GetIn prefabs load (GetIn, GetInNearest, GetInSelected).
  `GetInNearest` resolves to `SCR_BoardingTimedWaypoint`.
- Squad walked ~50 m and fully boarded in ~25–30 s. One
  `Stuck trying to get into vehicle. Reseting..` warning self-resolved.
- Boarding detection: `BaseCompartmentManagerComponent.GetCompartments()` +
  `BaseCompartmentSlot.GetOccupant()`, and per-agent
  `CompartmentAccessComponent.IsInCompartment()`.
- The 4-agent Guard group `{6F72F05752ED62A8}` pairs perfectly with the UAZ's capacity.

## Test 9 — Vehicle Drive + Dismount (Full Mechanized Lifecycle)

**Method:** Three-phase state machine — board (GetInNearest) → drive (`ForcedMove`
500 m east) → dismount (`GetOut`) — with `CallLater(..., repeat=true)` polling and
`GetCallqueue().Remove(method)` to stop each poller.

**Results:**
- **`ForcedMove` drives the vehicle** — the AI driver navigates terrain/roads with
  the squad mounted; no special drive waypoint exists or is needed.
- ~500 m covered in ~3 min (≈10 km/h average incl. stalls). The vehicle briefly
  stalled twice (an agent hopped out and re-boarded; occupied dipped 4→3→4) and
  self-recovered both times. It weaves with terrain, overshot the waypoint ~45 m
  but finished inside the 60 m completion radius.
- `GetOut` `{C40316EE26846CAB}` resolves to `SCR_BoardingWaypoint`; all 4 agents
  dismounted in ~9 s; final check `IsInCompartment()=false` for all.
- Production sequence: spawn vehicle → spawn group → GetInNearest → poll occupied ==
  agents → swap to ForcedMove → poll `vector.DistanceXZ()` < radius → swap to GetOut
  → poll occupied == 0 → issue infantry orders.

## Test 10 — Event Hooks

**Method:** Hook group and per-agent events, then kill one agent and later a whole group.

**Results:**
- `group.GetOnAgentRemoved().Insert(cb)` — ✅ fires immediately per death with
  signature `void cb(AIGroup group, AIAgent agent)`; the agent's controlled entity is
  still readable inside the callback; killing 4 agents produced 4 sequential
  callbacks with remaining 3→2→1→0.
- `group.GetOnAgentAdded().Insert(cb)` — hooks fine (no dynamic joins to trigger it).
- `SCR_CharacterDamageManagerComponent.GetOnDamage().Insert(cb)` — hook attaches, but
  the engine invokes it with a **`BaseDamageContext`** argument, not an unpacked
  parameter list (`ScriptInvoker::Invoke: expected 'int', got 'BaseDamageContext'`).
- `ScriptInvokerBase` is a template — call `.Insert()` on the returned invoker
  directly; don't store it in a bare-typed variable.
- `EventHandlerManagerComponent` exists on every character;
  `SCR_BaseGameMode.OnControllableDestroyed` is available as an override.

**Decision:** `GetOnAgentRemoved` is the primary casualty feed — event-driven, no polling.

## Test 11 — Combat Engagement (OPFOR vs BLUFOR)

**Method:** USSR Rifle Squad (6) vs US Fire Team (4) spawned 150 m apart. Phase 1: no
waypoints — observe. Phase 2 (t+15 s): mutual `Attack` waypoints on each other's positions.

**Results:**
- **AI does not auto-engage at 150 m** — 10+ s of total inactivity without orders.
- Attack orders → both sides advanced, closing 150 m → ~75 m in ~30 s.
- First casualty (the US grenadier) at ~76 m, ~90 s after the order; both sides then
  went to ground in cover, 75–85 m apart. Squad members dispersed 50 m+ during the advance.
- Final after 2 min: OPFOR 6/6 alive, BLUFOR 3/4 — slow, attritional, realistic combat.
- `OnAgentRemoved` fired correctly mid-combat with prefab ID + remaining count.

**Implication:** the commander has time to react, reinforce, and redirect —
engagements are decided over minutes, not seconds, and *nothing happens without
explicit orders*.

## Test 12 — Full Round-Trip (Mod ↔ Commander)

**Method:** A scripted Node.js "commander" on `localhost:3000` returning canned
commands per tick; the mod runs a real tick loop: build state JSON → POST with auth →
parse the JSON response → execute commands → repeat (3 ticks, 8 s apart).

**Results:**

| Tick | State sent | Command received | Executed |
|------|-----------|------------------|----------|
| 1 | 1 USSR group (135 B) | `move_group 0 → [2359,0,2047]` | ✅ old WP removed, ForcedMove assigned, group moved |
| 2 | group underway (163 B) | `spawn_group` US Fire Team @ [2059,0,2197] | ✅ spawned, registry → 2 |
| 3 | 2 groups (274 B) | `commands: []` | ✅ no-op |

- Enforce-side JSON parsing works with nothing but `IndexOf`/`IndexOfFrom`,
  `Substring`, `Split`, `Trim`, `ToInt`, `ToFloat`.
- **The `RestCallback` instance must be stored as a `ref` class member** — a local
  ref is garbage-collected before the async response lands. (Bug caught during port.)
- **`string.Format()` caps at 9 parameters** — large formats must be split.
- Final state: Group 0 (USSR, 6 agents) en route under `SCR_AIWaypoint`; Group 1
  (US, 4 agents) idle as ordered. **The complete commander loop is proven.**

## Test 13 — Conflict Bases & Objectives (never run)

> **2026-12-22:** overtaken. The addon has read all of this on dedicated Conflict
> servers since 2026-12-10.

A 6-method probe script is written and ready: game-mode cast to
`SCR_GameModeCampaign`, sphere query for `SCR_CampaignMilitaryBaseComponent`,
`SCR_CampaignMilitaryBaseManager` singleton, `FactionManager` enumeration
(+ `SCR_CampaignFaction` cast), task manager (`SCR_BaseTaskManager`/`GetTasks`),
and world info (`GetBoundBox`, `GetWorldFile`). **Must be run inside a Conflict
scenario** (e.g. Everon Conflict) — Game Master will null most casts. Results pending.

## Engine Quirks Cheat Sheet (discovered the hard way)

1. `AIWaypoint_Move` was broken on 1.6; use `AIWaypoint_ForcedMove` there. On
   1.9.0.42 both work.
2. No engine API enumerates AI groups; groups aren't spatial entities — keep your own registry.
3. Agents spawn asynchronously (~1 s / ~60 frames): wait for a stable
   `GetAgentsCount() > 0` before assigning waypoints. `IsInitializing()` tells
   nothing since 1.8.
4. Groups auto-delete when their last agent dies — null-check every registry access.
5. Dead agents silently vanish from `GetAgents()` — `GetAgentsCount()` is truth.
6. REST `_now` methods don't return server responses — async `RestCallback` only.
7. `SetHeaders` takes one comma-delimited string: `"K,V,K,V"`.
8. Store `RestCallback` instances as `ref` members or they're GC'd pre-response.
9. `string.Format` maxes out at 9 parameters.
10. `ScriptInvokerBase` is a template — chain `.Insert()` on the getter's return value.
11. `GetOnDamage` callbacks receive a single `BaseDamageContext`, not unpacked params.
12. `ref` cannot be applied to `SCR_AIGroup` variables (managed class) — plain refs
    in a `ref array<SCR_AIGroup>` container are the pattern.
13. `SCR_EntityHelper.DeleteEntityAndChildren()` is the deletion workhorse
    (agents first, then the group entity).
14. Cosmetic-noise log lines to ignore: `RestCallback: Function was not set…`,
    `REPORT_MOUNT_AS` callsign errors, instigator suicide warnings,
    `Stuck trying to get into vehicle` (self-recovers).
15. `min = -256` from `GetSurfaceY` marks ocean/out-of-bounds.

---
# Part IV — Appendices

## Appendix A — Master Prefab GUID Registry

All GUIDs verified in Workbench 1.6.0.119 (vanilla data). Keep these configurable in
the mod (`.conf`) in case game updates shift them.

### A.1 AI Groups

| Group | GUID + Path | Agents | Status |
|-------|-------------|--------|--------|
| USSR Rifle Squad | `{E552DABF3636C2AD}Prefabs/Groups/OPFOR/Group_USSR_RifleSquad.et` | 6 (SL, AR, AT, AAT, SR, LAT) | ✅ primary test group |
| USSR Fire Group (Guard) | `{6F72F05752ED62A8}Prefabs/Groups/OPFOR/Group_USSR_FireGroup_Guard.et` | 4 (SL, AR, AT, AAT — Guard variants) | ✅ pairs with UAZ469 |
| US Fire Team | `{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et` | 4 (TL, AR, GL, LAT) | ✅ |

### A.2 Character Prefabs (observed as group members)

| Faction | Role | GUID + Path |
|---------|------|-------------|
| USSR | Squad Leader | `{5436629450D8387A}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_SL.et` |
| USSR | Automatic Rifleman | `{23ADBBC31B6A3DC6}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_AR.et` |
| USSR | Anti-Tank | `{1C78331E156A3D65}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_AT.et` |
| USSR | Assistant AT | `{631158F6898738A4}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_AAT.et` |
| USSR | Sharpshooter | `{333DA6244C7DA34C}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_SR.et` |
| USSR | Light AT | `{BF643BE4ADBDFDD3}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_LAT.et` |
| USSR (Guard) | Squad Leader | `{90D2F1A1CFCA7B5F}Prefabs/Characters/Factions/OPFOR/USSR_Army/Guard/Character_USSR_SL_Guard.et` |
| USSR (Guard) | Automatic Rifleman | `{7C5B742C683F53C6}Prefabs/Characters/Factions/OPFOR/USSR_Army/Guard/Character_USSR_AR_Guard.et` |
| USSR (Guard) | Anti-Tank | `{FDBB366704065748}Prefabs/Characters/Factions/OPFOR/USSR_Army/Guard/Character_USSR_AT_Guard.et` |
| USSR (Guard) | Assistant AT | `{F5CF70B790492C70}Prefabs/Characters/Factions/OPFOR/USSR_Army/Guard/Character_USSR_AAT_Guard.et` |
| US | Team Leader | `{E398E44759DA1A43}Prefabs/Characters/Factions/BLUFOR/US_Army/Character_US_TL.et` |
| US | Automatic Rifleman | `{5B1996C05B1E51A4}Prefabs/Characters/Factions/BLUFOR/US_Army/Character_US_AR.et` |
| US | Grenadier | `{84029128FA6F6BB9}Prefabs/Characters/Factions/BLUFOR/US_Army/Character_US_GL.et` |
| US | Light AT | `{27BF1FF235DD6036}Prefabs/Characters/Factions/BLUFOR/US_Army/Character_US_LAT.et` |

### A.3 Vehicles

| Vehicle | GUID + Path | Notes |
|---------|-------------|-------|
| UAZ469 | `{259EE7B78C51B624}Prefabs/Vehicles/Wheeled/UAZ469/UAZ469.et` | ✅ 5 slots (1 pilot + 4 cargo), 2000 HP |

### A.4 Complete AI Waypoint Catalog (43 prefabs)

Full vanilla catalog under `Prefabs/AI/Waypoints/`. Status legend:
✅ behavior validated · ☑️ prefab loads (behavior untested) · ❌ broken · — untested.

| Waypoint | GUID | Status / Notes |
|----------|------|----------------|
| Animation | `{4481F98AAFA79B1C}` | — |
| Animation_FastMove | `{F6487A024AB9FFD1}` | — |
| Animation_SlowMove | `{FF8730CC23015B41}` | — |
| ArtillerySupport | `{C524700A27CFECDD}` | — |
| AtEase | `{FFB2813D2571B6B8}` | — |
| **Attack** | `{1B0E3436C30FA211}` | ✅ aggressive advance (`SCR_EntityWaypoint`) |
| Base | `{49CED34BBCD060F0}` | — |
| CaptureRelay | `{EAAE93F98ED5D218}` | — |
| Cycle | `{35BD6541CBB8AC08}` | — (waypoint chaining candidate) |
| **Defend** | `{93291E72AC23930F}` | ✅ hold + small patrol (`SCR_DefendWaypoint`) |
| Defend_ConflictBaseTeamBackup | `{3AB6B883AF54D965}` | — |
| Defend_ConflictBaseTeamPatrol | `{06B1B14B6DE3C983}` | — |
| Defend_CP | `{2A81753527971941}` | — |
| Defend_Hierarchy | `{AAE8882E0DE0761A}` | — |
| Defend_Large | `{FAD1D789EE291964}` | — |
| Defend_Large_CO | `{A33AF7FC5004F294}` | — |
| Defend_Small | `{A70634B518C5C3B8}` | — |
| Defend_Small_CO_Interior | `{1E4818C263E3AB78}` | — |
| DefendSmall | `{2FCBE5C76E285A7B}` | — |
| DeploySmokeCover | `{CE97215CE55CF734}` | — |
| Follow | `{A0509D3C4DD4475E}` | — |
| **ForcedMove** | `{06E1B6EBD480C6E0}` | ✅ beeline; drives mounted vehicles too |
| GetIn | `{712F4795CF8B91C7}` | ☑️ loads |
| **GetInNearest** | `{B049D4C74FBC0C4D}` | ✅ boards nearest vehicle (`SCR_BoardingTimedWaypoint`) |
| GetInSelected | `{8AD8C82346156494}` | ☑️ loads |
| **GetOut** | `{C40316EE26846CAB}` | ✅ dismount ~9 s (`SCR_BoardingWaypoint`) |
| GetOutInstant | `{E5002E8CD9D1F4AF}` | — (scripted fallback path) |
| Heal | `{36ED7C150D5BB654}` | — |
| LoadSupplies | `{0F38A8CA489A1B3D}` | — |
| Loiter_CO | `{4ECD14650D82F5CA}` | — |
| Move | `{750A8D1695BD6998}` | ❌ **broken — AI stays idle** |
| ObservationPost | `{97FB527ECC7CA49E}` | — |
| OpenGate | `{1966BC58CE769D69}` | — |
| **Patrol** | `{22A875E30470BD4F}` | ✅ area wander (`SCR_AIWaypoint`) |
| Patrol_Hierarchy | `{FBA8DC8FDA0E770D}` | — |
| Scout | `{A88F0B6CF25BD1DE}` | — |
| **SearchAndDestroy** | `{B3E7B8DC2BAB8ACC}` | ✅ advance + scan (`SCR_SearchAndDestroyWaypoint`) |
| Suppress | `{ED8277F35B46B4AA}` | — |
| Suppress_Commanding | `{70AAB1ABF7469613}` | — |
| Suppress_Editor | `{70FE5AA8B4BCA67A}` | — |
| UnloadSupplies | `{409DE49C64865E30}` | — |
| UserAction | `{04A06A6742FB0AF8}` | — |
| Wait | `{531EC45063C1F57B}` | — |

There is **no ForcedAttack / ForcedDefend** — only ForcedMove has a forced variant.

## Appendix B — Reusable Enforce Script Patterns

Distilled from the working test scripts. The addon's own versions are in
`mods/Stavka/scripts/Game/Stavka`.

### B.1 Spawn a group (and wait for agents)

```csharp
protected SCR_AIGroup SpawnGroupAtPos(string prefab, vector pos)
{
    EntitySpawnParams params = new EntitySpawnParams();
    params.TransformMode = ETransformMode.WORLD;
    params.Transform[3] = pos;
    Resource res = Resource.Load(prefab);
    if (!res || !res.IsValid()) return null;
    IEntity ent = GetGame().SpawnEntityPrefab(res, GetGame().GetWorld(), params);
    return SCR_AIGroup.Cast(ent);
}

// Agents populate asynchronously (~1 s). Before assigning waypoints:
//   group.GetAgentsCount() > 0 && !group.IsInitializing()
// or simply defer with:
GetGame().GetCallqueue().CallLater(AssignOrders, 2000, false);
```

### B.2 Spawn + assign a waypoint

```csharp
protected AIWaypoint SpawnWaypoint(string prefab, vector pos, float radius)
{
    pos[1] = GetGame().GetWorld().GetSurfaceY(pos[0], pos[2]);
    EntitySpawnParams params = new EntitySpawnParams();
    params.TransformMode = ETransformMode.WORLD;
    params.Transform[3] = pos;
    Resource res = Resource.Load(prefab);
    if (!res || !res.IsValid()) return null;
    IEntity ent = GetGame().SpawnEntityPrefab(res, GetGame().GetWorld(), params);
    AIWaypoint wp = AIWaypoint.Cast(ent);
    if (wp) wp.SetCompletionRadius(radius);
    return wp;
}

group.AddWaypoint(wp);
```

### B.3 Change orders mid-mission

```csharp
AIWaypoint curWP = group.GetCurrentWaypoint();
if (curWP)
{
    group.RemoveWaypoint(curWP);
    SCR_EntityHelper.DeleteEntityAndChildren(curWP); // avoid waypoint-entity leaks
}
group.AddWaypoint(newWP); // transition is immediate
```

### B.4 Despawn a group

```csharp
array<AIAgent> agents = {};
group.GetAgents(agents);
foreach (AIAgent agent : agents)
{
    IEntity ent = agent.GetControlledEntity();
    if (ent) SCR_EntityHelper.DeleteEntityAndChildren(ent);
}
SCR_EntityHelper.DeleteEntityAndChildren(group);
group = null;
```

### B.5 Registry null-sweep (groups auto-delete on wipe)

```csharp
protected ref array<SCR_AIGroup> m_aGroups = {};

for (int i = m_aGroups.Count() - 1; i >= 0; i--)
{
    if (!m_aGroups[i]) m_aGroups.Remove(i);
}
```

### B.6 Event-driven casualty tracking

```csharp
group.GetOnAgentRemoved().Insert(OnAgentRemoved);
group.GetOnAgentAdded().Insert(OnAgentAdded);

void OnAgentRemoved(AIGroup group, AIAgent agent)
{
    int remaining = group.GetAgentsCount();
    IEntity ent = agent.GetControlledEntity(); // still valid here
    // flag registry entry dirty → include in next state report
}
```

### B.7 REST tick (async, GC-safe)

```csharp
// Callback MUST live in a ref member — locals are GC'd before the response arrives.
protected ref StavkaTickCallback m_pCallback;

RestContext ctx = GetGame().GetRestApi().GetContext("http://localhost:3000");
ctx.SetHeaders("Content-Type,application/json,Authorization,Bearer sk-stavka-test123");
m_pCallback = new StavkaTickCallback(this, m_iTick);
ctx.POST(m_pCallback, "/api/tick", stateJson);

class StavkaTickCallback : RestCallback
{
    protected SCR_BaseGameMode m_Owner;
    protected int m_iTick;

    void StavkaTickCallback(SCR_BaseGameMode owner, int tick)
    {
        m_Owner = owner;
        m_iTick = tick;
    }

    override void OnSuccess(string data, int dataSize) { m_Owner.OnCommandResponse(m_iTick, data); }
    override void OnError(int errorCode)  { /* log + retry policy */ }
    override void OnTimeout()             { /* log + retry policy */ }
}
```

### B.8 JSON in Enforce (no library — string ops only)

```csharp
// Build: string concatenation. Mind the 9-parameter string.Format() limit —
// split large formats into multiple calls.

// Parse: locate keys, slice values.
int typeIdx  = json.IndexOfFrom(searchFrom, "\"type\":\"");
int valStart = typeIdx + 8;
int valEnd   = json.IndexOfFrom(valStart, "\"");
string cmdType = json.Substring(valStart, valEnd - valStart);

// Number arrays:  "position":[x,y,z]
array<string> parts = {};
arrStr.Split(",", parts, false);
float x = parts[0].Trim().ToFloat();
int   id = gidStr.ToInt();
```

### B.9 Timed sequencing & polling

```csharp
GetGame().GetCallqueue().CallLater(Method, 2000, false);       // one-shot
GetGame().GetCallqueue().CallLater(PollMethod, 5000, true);    // repeating poll
GetGame().GetCallqueue().Remove(PollMethod);                   // stop the poll
```

## Appendix C — Node.js Test Commander (round-trip harness)

The scripted commander used to prove the full loop (Test 12). Useful as the seed of
the real Worker's `/api/tick` contract and for offline mod testing.

```js
const http = require('http');

let requestCount = 0;

const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
        requestCount++;
        console.log(`\n=== REQUEST #${requestCount} ===`);
        console.log(`${req.method} ${req.url}`);
        console.log(`Auth: ${req.headers.authorization}`);

        let state = {};
        try { state = JSON.parse(body); } catch (e) {}
        console.log(`Groups received: ${state.groups ? state.groups.length : 0}`);

        let commands;
        if (requestCount === 1) {
            commands = { tick: state.tick || 0, commands: [
                { type: "move_group", groupId: 0,
                  position: [2359, 0, 2047], waypointType: "ForcedMove" }
            ]};
        } else if (requestCount === 2) {
            commands = { tick: state.tick || 0, commands: [
                { type: "spawn_group",
                  prefab: "{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et",
                  position: [2059, 0, 2197], faction: "US" }
            ]};
        } else {
            commands = { tick: state.tick || 0, commands: [] };
        }

        const responseBody = JSON.stringify(commands);
        console.log(`Response: ${responseBody}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(responseBody);
    });
});

server.listen(3000, () => console.log('Stavka test commander on :3000'));
```

Wire format proven on the wire:

```jsonc
// Mod → Commander (state)
{ "tick": 3, "groups": [
  { "id": 0, "faction": "USSR", "agentCount": 6,
    "leaderPos": [2133.77, 47.61, 2055.75],
    "waypoint": { "type": "SCR_AIWaypoint", "pos": [2359, 78.98, 2047] } }
]}

// Commander → Mod (commands)
{ "tick": 3, "commands": [
  { "type": "move_group", "groupId": 0, "position": [2359, 0, 2047], "waypointType": "ForcedMove" },
  { "type": "spawn_group", "prefab": "{...}.et", "position": [2059, 0, 2197], "faction": "US" }
]}
```

## Appendix D — Terrain Benchmark Summary

Method: modded `SCR_BaseGameMode`, 5 s auto-trigger, nested loop over the map calling
`GetGame().GetWorld().GetSurfaceY(x, z)`, timed with `System.GetTickCount()`.

- Arland (~4 × 4 km), 10 m grid: **160,785 samples in 20 ms** (≈ 8,000 samples/ms).
- Everon (~10 × 10 km) extrapolates to ~1M samples ≈ **120 ms** — extract at load
  time, ship to the commander once, never cache to disk.
- Filter `-256` (ocean / out-of-bounds sentinel) during extraction.

## Appendix E — Artifacts & Provenance

| Artifact | Role |
|----------|------|
| Test scripts (13) | Enforce Script test suite, evolved into a `StavkaTestBase` harness with named runners (`terrainbench`, `roundtrip`, `multidespawn`, `stateextract`, …); the harness and its tests are in `mods/StavkaTest` |
| Node.js test commander | Appendix C — localhost round-trip harness |

Validation environment: Enfusion Workbench 1.6.0.119, Arland, Game Master mode,
local Node 22 on the same machine. The Conflict-mode probe (Test 13) was the only
scripted test never executed.

*End of the engine research record.*
