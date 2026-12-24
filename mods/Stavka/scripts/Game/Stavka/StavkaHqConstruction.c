// Native construction for the HQ seat (`hq_construction`, mods/Stavka/README.md
// "Construction"): the game's own Establish task, HQ placement from a real
// engineer truck and build work by present AI soldiers.
//
// Why (game 1.9.0.42, HQC Everon): every harbour, pier, dock and wharf is a
// Source base (ConflictSourceBase.et, RelayTransceiver range 1, no building
// provider), so capturing them never extends a faction's radio. A human
// commander grows the network with the game's Establish flow:
//   1. the commander's Establish task (SCR_EstablishBaseTaskEntity), legal
//      where SCR_FactionCommanderEstablishBaseMenuHandlerHelper.CanEstablishBase
//      says so (distance only: 420 m from Source bases, 450 m from other bases
//      and Establish tasks);
//   2. an engineer truck (Vehicle_EngineerBox: a SERVICE_HQ building provider,
//      35 m radius) within 100 m of the task;
//   3. the faction's HQ composition placed from that provider: the game takes
//      its catalog price (CAMPAIGN 500) from the truck's own supplies and puts
//      down a layout (hologram), not the building;
//   4. soldiers with an entrenching tool build it: every completed build
//      action adds the tool's construction value until the layout's build
//      value is reached and the game spawns the composition;
//   5. the composition's military base registers, the game spawns
//      ConflictMilitaryBase (relay 1000 m), recalculates radio coverage and
//      completes the Establish task. New bases in range become legal Seize
//      targets through the game's own rules.
// Steps 3 and 4 are player-only in the game (the building editor mode and a
// client user action). This file is the disclosed adaptation, and the only
// one: the server does what those two player paths do, with the same checks,
// prices and rates, for AI soldiers that are really there:
//   - placement repeats SCR_CampaignBuildingPlacingEditorComponent's server
//     side (spawn with SCR_EditorLinkComponent.IgnoreSpawning and
//     SCR_ServicePointComponent.SpawnAsOffline, provider set on the
//     composition, refusal unless the provider's IsThereEnoughBudgetToSpawn);
//     the debit is the game's own budget hook on that provider;
//   - work adds, per present soldier and per completed action duration, the
//     construction value of the tool that soldier carries, through the same
//     SCR_CampaignBuildingLayoutComponent.AddBuildingValue the client action's
//     RPC calls (x2 only for the stock qualified role and label). No soldier
//     there, no progress. Never SetBuildingValue, never instant.
// No range is set, no base is spawned, no supply is created here. Only
// layouts this file placed are ever touched; a player commander or a release
// stops everything at once and leaves what exists.

// The typed seam to vehicle and supply delivery (the logistics layer
// subclasses it and registers itself; this file never names it). The base
// class serves nothing, so without a registered source no Establish option is
// ever listed.
class StavkaHqTruckSource
{
  static const string AGAIN = "again";

  // Could a stock starter engineer truck no player holds, with a live or
  // recruitable worker group, bring `supplies` to placePos now? Cheap, no
  // side effect: asked on every refresh to gate the options.
  bool Ready(string faction, vector placePos, int supplies, out string why)
  {
    why = "no_truck_source";
    return false;
  }

  // Can a truck get from the roads to placePos at all? 1 yes, 2 no road near
  // enough to tell, 0 not known yet, ask again on a later refresh, -1 no.
  int Way(string faction, vector placePos)
  {
    return 1;
  }

  // No other site is left: Way answers 2 for placePos from now on, whatever the
  // roads around it say, so that a drive tells.
  void Doubt(vector placePos)
  {
  }

  // Metres from the truck to the site's HQ point when the delivery ended on its
  // last leg, the drive there with the load aboard, or at the site; 0 when the
  // truck is gone, -1 when it ended before.
  float LastLeg(string faction, string taskId)
  {
    return -1;
  }

  // Start delivering for the game's Establish task `taskId`.
  void Want(string faction, string taskId, vector sitePos, vector placePos, int supplies)
  {
  }

  // Construction is finished with this task: "placed_built" (the game
  // completed its task and made the base), "base_unconfirmed" (a base was
  // seen but the game's COMPLETED was not), "cancelled", "player",
  // "released" or "unserviceable". Before an accepted OfferTruck the
  // source still holds the squad lease and returns it once; after one,
  // construction holds it (StavkaHqSquads.Transfer) and returns it itself.
  // With AGAIN the task goes on: a player ended this delivery, and Want comes
  // once more for it.
  void Done(string faction, string taskId, string why)
  {
  }

  // Asked once more immediately before placement: is this truck still one
  // the source may use (intact, no player in it or owning it, not selected
  // by the game's own transport groups)? False makes the task unserviceable
  // with `why`.
  bool Usable(IEntity truck, out string why)
  {
    why = "";
    return true;
  }

  // While the truck is on its way (before OfferTruck): the vehicles assigned,
  // the supplies delivered (match-contract v1), and the squad the source
  // holds for the task with its living members, as the engine reports them.
  void Activity(string faction, string taskId, out int vehicles, out float delivered, out int groups, out int membersAlive)
  {
    vehicles = 0;
    delivered = 0;
    groups = 0;
    membersAlive = 0;
  }
}

// A site, or a point with no way to it, given up after a failed build: how
// often, and until when at least. It is back only once no other site is left
// (Lift).
class StavkaHqSetback
{
  vector at;
  int times;
  float until;
  bool off;
}

// One candidate Establish site, fixed for the match: its id always names the
// same position (own base callsign, control point callsign, bearing step).
class StavkaHqSite
{
  string id;
  // Where the HQ goes, and where the task for it is ordered (OrderPoint).
  vector position;
  vector order;
  // From the own base it was computed from.
  float link;
  string targetId;
  string targetName;
  float targetDistance;
}

// One own base and one control point of a look: the HQ points between them,
// the next to look at, and the first with no road near.
class StavkaHqPair
{
  SCR_CampaignMilitaryBaseComponent base;
  SCR_CampaignMilitaryBaseComponent target;
  ref array<vector> points = {};
  int next;
  ref StavkaHqSite fallback;
}

// A look at the points under way (StavkaHqConstruction.Look). Nothing of it
// shows before it is done.
class StavkaHqLook
{
  bool shorter;
  int relays;
  int targets;
  int looked;
  ref map<string, string> turnedDown = new map<string, string>();
  ref array<ref StavkaHqPair> pairs = {};
  int next;
  ref array<ref StavkaHqSite> found = {};
  // Set while a frame's share runs: still set in the next one, a script error
  // ended it.
  bool running;
}

class StavkaHqBuild
{
  string taskId;
  string siteId;
  vector sitePos;
  vector placePos;
  // The wire's stage (match-contract v1): "idle", "moving" or "building".
  string stage = "idle";
  string targetId;
  IEntity truck;
  SCR_AIGroup crew;
  // The squads lease, held by construction from an accepted OfferTruck until
  // its one Return (or the squads layer ends it).
  string squadId;
  bool leaseHeld;
  // The waypoints construction gave the crew; only these are ever removed.
  ref array<AIWaypoint> waypoints = {};
  IEntity composition;
  int suppliesRequired;
  // The payment, measured on the provider's own resource consumer (the pool
  // the game's budget hook charges): "", "pending", "paid" or "unpaid".
  string payment;
  float paid;
  // What the game's budget hook took for this composition, seen inside the
  // hook itself (modded SCR_CampaignBuildingManagerComponent below).
  float charged;
  int charges;
  IEntity chargedRoot;
  // A charge event whose root was not the first one's.
  bool rootMismatch;
  // The pool the game charged, kept for any later event of this composition.
  SCR_ResourceConsumer payPool;
  // The run was marked invalid for this build (once).
  bool invalid;
  string faction;
  // Placement is attempted once, ever: set before the spawn.
  bool placeAttempted;
  float placedAt = -1;
  // Own bases that existed at placement; success needs one more, near here.
  ref array<SCR_CampaignMilitaryBaseComponent> basesBefore = {};
  // The base the game made from this HQ, once seen.
  SCR_CampaignMilitaryBaseComponent madeBase;
  // Did the game's own Establish task take this layout as its HQ
  // (its m_mPlacedHQs)? Set at placement, read-only.
  bool hqRecorded;
  // The terminal state the game set on this task (SCR_Task's state event),
  // seen before its deletion: -1 until one is observed.
  int endState = -1;
  float endStateAt = -1;
  // Why the build cannot advance right now (log and smoke only; the wire
  // carries `stage`), and since when: a block that outlasts STALL_SECONDS
  // makes the task unserviceable.
  string blocked;
  float blockedSince = -1;
  // Since when the live seat has not been Stavka's (no seat event yet).
  float pausedSince = -1;
  // Released during a lapse before placement: the game's cancel is still
  // owed, done once the seat is Stavka's again.
  bool cancelPending;
  // Stavka stopped on it only because the seat was not its own: settled once
  // the live seat is Stavka's again under the same grant (TakeBack), and what
  // it waits for, logged once.
  bool takeBack;
  string takeBackWait;
  // The source is asked to deliver (Want) once, on the first Tick after
  // Select returned, so the bridge has recorded the task (its
  // GetOnProvidedTaskMade fires only after Select) before any Lease.
  bool wantStarted;
  bool moved;
  // Seconds of build action each present soldier has done towards their next
  // completed action.
  ref map<IEntity, float> progress = new map<IEntity, float>();
  // Who was at the layout, able and with a tool, on the last labour tick:
  // time counts only between two consecutive such ticks.
  ref map<IEntity, bool> wasPresent = new map<IEntity, bool>();
  int contributors;
  int actions;
  bool done;
  // Real progress only: the build value rose, or the nearest able crew
  // member came at least PROGRESS_METRES closer to the layout than ever
  // before. Re-sending or repeating a move is not progress.
  float bestDistance = -1;
  float lastBuildValue = -1;
  float lastProgressAt = -1;
  // In-control seconds since the last real progress, whatever the block
  // reason and whoever comes and goes; paused time never counts. Past
  // STALL_SECONDS the build is given up once (see Tick).
  float noProgressFor;
  // Why construction finished with this task (Finish), for the checks.
  string doneWhy;
  string doneDetail;
  // When the game's base was first seen (a physical observation only; the
  // task's own end confirms it, see Conclude).
  float baseSeenAt = -1;
  // The capacity log line (every CAPACITY_SECONDS) and the bounded
  // no-worker diagnostics (every DIAG_SECONDS, at most DIAG_LIMIT).
  float capacityAt = -1;
  float diagAt = -1;
  int diagCount;
  // The tick the labour loop last ran on (see StavkaHqConstruction.tickCount).
  int labourTick = -1;
  // Bounded re-approach once the crew's own Move is done and they drifted.
  int reapproaches;
  float reapproachAt = -1;
  // Obstruction evidence: the last blocker logged, and how many lines.
  string blockerKey;
  int blockerLogs;
  // Build value when the last post-half return was sent: another one only
  // after real progress since.
  float lastReturnValue = -1;
  // Where the crew works from: a navigable spot on the truck side, within
  // the build action's context radius and clear of the HQ point. Chosen
  // before spending from the prefab's stock constraints, revalidated
  // against the live layout's context before any order or labour.
  vector workPos;
  bool workPosSet;
  bool workPosLive;
  // Work spots the crew was sent to and nobody could work from, and the
  // build actions done when it was last sent to the present one.
  ref array<vector> triedSpots = {};
  int actionsAtOrder = -1;
  // The soldier who leads the walk to it. Every other one has a place of his
  // own beside it, the walk that takes him there, and a count of them; who
  // stands at work is told to stay (Join).
  AIAgent lead;
  ref map<IEntity, vector> places = new map<IEntity, vector>();
  ref map<IEntity, ref SCR_AIMoveIndividuallyBehavior> walks = new map<IEntity, ref SCR_AIMoveIndividuallyBehavior>();
  ref map<IEntity, int> joins = new map<IEntity, int>();
  ref map<IEntity, ref SCR_AIWaitBehavior> stays = new map<IEntity, ref SCR_AIWaitBehavior>();
  // The crew was told to get out of the truck; the walk is ordered after it.
  // Since when it is getting out, and what was done about it (HelpOut).
  bool gotOut;
  float gettingOutAt = -1;
  int helpedOut;
  // The paid layout has no crew and is waiting for the next one; how many
  // crews in a row left it without a gain in build value, and the last one.
  bool relief;
  int crewsFailed;
  // How often a player ended its delivery (AskAgain), and since when players
  // near a paid layout hold up its next crew (CrewWaits).
  int interrupted;
  bool askedAgain;
  float askedAt;
  float heldSince = -1;
  string lastCrew;
  // The present crew added build value.
  bool gained;
  // Stavka is through with it: only the game's task is left to cancel (Close).
  bool closing;
  // The seat was not Stavka's while the truck was on its way.
  bool lapsed;
  // The run from danger each soldier is on, and since when (EndFlight).
  ref map<IEntity, SCR_AIMoveFromDangerBehavior> flights = new map<IEntity, SCR_AIMoveFromDangerBehavior>();
  ref map<IEntity, float> flightSince = new map<IEntity, float>();
  // The live layout's build action context (UserActionContext "userAction"
  // of the action really used): world position and radius.
  vector contextPos;
  float contextRadius;
  // Per-action evidence for the checks: every credited action's 3D
  // distance to the context, against the radius allowed.
  int actionsBeyond;
  float maxActionDistance = -1;
}

class StavkaHqConstruction
{
  static const ResourceName ESTABLISH_TASK = "{FF81AEB7D26E6742}Prefabs/Tasks/Campaign/EstablishBaseTaskEntity.et";
  static const ResourceName HQ_US = "{16AF2FE47A6C297B}PrefabsEditable/Auto/Compositions/Slotted/SlotFlatSmall/E_Headquarters_S_Conflict_US_01.et";
  static const ResourceName HQ_USSR = "{D70BF977E6D6300C}PrefabsEditable/Auto/Compositions/Slotted/SlotFlatSmall/E_Headquarters_S_Conflict_USSR_01.et";
  static const ResourceName MOVE_WAYPOINT = "{750A8D1695BD6998}Prefabs/AI/Waypoints/AIWaypoint_Move.et";
  // Not AIWaypoint_GetOut.et: that one first gathers the whole group at the
  // point, so a soldier the truck left behind keeps everyone else in it.
  static const ResourceName GET_OUT_WAYPOINT = "{E5002E8CD9D1F4AF}Prefabs/AI/Waypoints/AIWaypoint_GetOutInstant.et";
  // ConflictMilitaryBase.et's RelayTransceiver range: what the game gives the
  // base it creates. Used only to rank sites; the range itself is the game's.
  static const float NEW_BASE_RANGE = 1000;
  static const float SITE_MARGIN = 100;
  // The game's base stands up to this far from the HQ point, so an HQ point
  // brings a control point into radio reach only from that much nearer
  // (OptionJson); the sites chosen for it lie REACH_MARGIN nearer. Height does
  // not count: the game links two radios by their flat distance
  // (SCR_RadioCoverageSystem.HandleRanges).
  static const float BASE_OFFSET = 7;
  static const float REACH_MARGIN = 10;
  // CONSTRUCTION_TRUCK_BUILDING_RADIUS of SCR_EstablishBaseMapCommandCursor.
  static const float TRUCK_RADIUS = 35;
  static const int MAX_OPTIONS = 4;
  // What OrderPoint and SiteRefusal say when it is the game that refuses.
  static const string GAME_REFUSES = " no_campaign base_limit out_of_radio too_far too_close establishing_disabled task_limit ";
  // A live Seize task keeps the sites toward a control point its base's own
  // radio reaches back for this long. In the two live matches of 23 December
  // the six control points that were taken fell 406 to 935 s after the order.
  static const float OPENING_SECONDS = 1200;
  static const float TICK_SECONDS = 1;
  static const float BACKOFF_SECONDS = 300;
  // How long a site is out after its first failed build. Twice as long after
  // the second, and so on.
  static const float SETBACK_SECONDS = 600;
  // A drive that ends UNREACHABLE this near to the HQ point had a way there:
  // the truck parks 20 m from it.
  static const float NEAR_METRES = 50;
  // What keeps an HQ from being placed or built that is the site's own.
  static const string SITE_REFUSES = " water slope obstructed outside_establish_radius outside_provider_radius no_work_position ";
  // Ends of a delivery, or of a build before its placement, that speak against
  // the site when they come on the truck's last leg or at the site.
  static const string ON_THE_WAY = "|unreachable|stuck|lost|no_squad|the truck is gone|the truck was destroyed|";
  // How often the points are looked at while no site is left, only short steps
  // are, or there is no truck to send.
  static const float SITELESS_SECONDS = 10;
  // Milliseconds of each frame for a look at the points: hundreds of them at a
  // time, and the first one in a place makes the game load the ground there.
  static const int LOOK_FRAME_MS = 2;
  // The first minutes of a match, by its own clock (Played), in which a side's
  // players may want its truck.
  static const float PLAYERS_FIRST_SECONDS = 300;
  // The same for a side with no base in reach: only a new base gets it further.
  static const float PLAYERS_FIRST_STUCK_SECONDS = 120;
  // After a drive the game's path finding refused (UNREACHABLE): the truck
  // and the squad are free and sound, so another site is offered soon, and
  // nothing within NO_WAY_METRES of the refused point is.
  static const float NO_WAY_BACKOFF_SECONDS = 30;
  static const float NO_WAY_METRES = 200;
  // How far a soldier may stand from the layout's footprint to be working on
  // it (the client action is used at arm's length around the outline).
  // How long a placement or work block may last before the task is given up.
  static const float STALL_SECONDS = 240;
  // How long after placement the game's charge may still arrive.
  static const float PAYMENT_SECONDS = 5;
  // How long the live seat may be lost without a seat event before the
  // crew and lease go back (the same bound logistics keeps).
  static const float CAPACITY_SECONDS = 30;
  static const float DIAG_SECONDS = 10;
  static const int DIAG_LIMIT = 12;
  static const float PROGRESS_METRES = 2;
  static const int REAPPROACH_LIMIT = 8;
  static const float REAPPROACH_SECONDS = 20;
  // Members further apart than this are not together (Scattered).
  static const float SCATTER_METRES = 60;
  // A soldier this long in one run from danger hangs in it.
  static const float FLIGHT_SECONDS = 20;
  // A crew is out of its truck in 6 to 8 s; whoever still sits in it after
  // this long hangs there.
  static const float GET_OUT_SECONDS = 15;
  // Crews in a row that may leave a paid layout with no build value gained
  // before it is given up.
  static const int CREW_LIMIT = 3;
  // How long a task a player left without its truck or crew waits for another.
  static const float AGAIN_SECONDS = 60;
  // Two work spots closer than this are the same one.
  static const float SPOT_METRES = 2;
  // How long a base the game made may wait for the game's own task end
  // (stock event ordering) before the build stops as unconfirmed.
  static const float CONFIRM_SECONDS = 30;
  static const int OBSTRUCTION_LOG_LIMIT = 4;
  // The stock layout both Conflict HQs (HQ_US, HQ_USSR) are built on:
  // CampaignBuildingCompositionOutline.conf has no Headquarters entry, so
  // SCR_CampaignBuildingCompositionOutlineManager falls back by the
  // SLOT_FLAT_SMALL label to this layout. Its "userAction" context
  // overrides CompositionLayoutBase's Radius 10 with 7.5 (metres).
  static const ResourceName STOCK_LAYOUT = "{7FD4E6A668B4537A}Prefabs/Compositions/Misc/FreeRoamBuilding/Layouts/FRB_SlotFLatSmall.et";
  static const float STOCK_CONTEXT_RADIUS = 7.5;
  // The live context must match it: same radius, at the layout origin.
  static const float CONTEXT_TOLERANCE = 0.05;
  static const float CONTEXT_OFFSET_LIMIT = 0.5;
  // The work target: 6.5 to 7.0 m from the HQ point (horizontal, clear of
  // the finished HQ's objects), and 3D at most the radius minus 0.5 m. The
  // 3D distance of each worker is what counts for labour, whatever the
  // Move tolerance.
  static const float WORK_CLEAR = 6.5;
  static const float WORK_MARGIN = 0.5;
  static const float WORK_WAYPOINT_RADIUS = 0.5;
  // Metres a soldier with a vehicle in the way counts as farther off when the
  // one to lead the walk is chosen, and half the width a walk needs.
  static const float DETOUR_METRES = 15;
  static const float WALK_CLEAR = 0.6;
  // How near the layout a soldier must be to be sent to a place of his own (the
  // truck parks up to 30 m from it), and how often.
  static const float JOIN_METRES = 40;
  static const int JOIN_LIMIT = 3;
  // Clear ground around the spot itself, both sides.
  static const float WORK_SPOT_CLEAR = 1;
  static const float LAPSE_SECONDS = 10;
  static const string LESSEE = "construction";

  protected static ref map<string, ref StavkaHqConstruction> s_Live;
  protected static ref StavkaHqTruckSource s_Source;
  // Compositions this file placed, by entity, with the engine faction key.
  protected static ref map<IEntity, string> s_Placed;
  // The build whose composition is being spawned right now.
  protected static StavkaHqBuild s_Charging;
  // The crews construction chose a leader for (Approach, LeadFromBehind).
  protected static ref array<SCR_AIGroup> s_Led = {};

  string faction;
  bool stopped;
  string stopReason;
  // Fail closed: after an unknown or partial charge, Stavka places nothing
  // more for this faction this match.
  bool placementDisabled;
  string disabledWhy;
  ref array<ref StavkaHqSite> sites = {};
  ref array<ref StavkaHqBuild> builds = {};
  // Sites the truck source says no truck can get to.
  ref map<string, bool> barred = new map<string, bool>();
  // Sites with no road near to tell if a truck can get there.
  ref map<string, bool> noRoad = new map<string, bool>();
  // Since when a live Seize task has kept the sites toward a control point
  // back, by "<task id>><that point's callsign>", and those whose time is over.
  ref map<string, float> openingSince = new map<string, float>();
  ref map<string, bool> openingOver = new map<string, bool>();
  // Sites one failed build speaks against (Verdict): given up the second time.
  ref map<string, bool> faulted = new map<string, bool>();
  // Builds that failed, by the base they were to reach. The Commander reads
  // the count in the labels and chooses.
  ref map<string, int> failedBuilds = new map<string, int>();
  // Points the game found no way to for a truck of ours.
  ref array<ref StavkaHqSetback> noWay = {};
  // Sites given up after a build there failed, by site id.
  ref map<string, ref StavkaHqSetback> failedSites = new map<string, ref StavkaHqSetback>();
  // The side's relaying bases seen so far, by callsign: a new one is another
  // place to drive from.
  ref map<int, bool> relaysSeen = new map<int, bool>();
  // The look under way, and whether one has ended since options were last off.
  ref StavkaHqLook look;
  bool seen;
  // The last look that ended was one at ShortSteps too.
  bool shortSteps;
  // What that look saw: own bases that relay the radio, control
  // points to build toward, points for that, and by site id why a point was
  // turned down. One the truck source is still judging is not (SiteState).
  int relays;
  int targets;
  int looked;
  // Sites the truck source is still judging.
  int judging;
  ref map<string, string> turnedDown = new map<string, string>();
  // The points on water or a slope, by site id: that never changes.
  ref map<string, string> badLand = new map<string, string>();
  // It was said that no site is left, and when to look again.
  bool siteless;
  float lookAt;
  // The sites last offered (evidence for the smoke).
  ref array<ref StavkaHqSite> listed = {};
  // Every site ever computed this match, by id: ids, positions and targets
  // never change once offered. A label may gain a note (OptionJson).
  ref map<string, ref StavkaHqSite> known = new map<string, ref StavkaHqSite>();
  float backoffUntil;
  string lastReady;
  // A player of the side has deployed, and the side had a player ever since.
  bool playersCame;
  float lastTick;
  // Ticks run so far; labour time counts only between consecutive ones.
  int tickCount;

  // A new world starts with nothing of the last one (the truck source is
  // the logistics layer's and stays registered).
  static void ResetWorld()
  {
    s_Live = null;
    s_Placed = null;
    s_Charging = null;
    s_Led.Clear();
  }

  // Once per world, after the game mode started (and after StavkaHq.ResetWorld):
  // the "establish" provider and the listeners. The bridge asks the provider
  // only in an epoch whose connect declared hq_construction and got a 200.
  static void StartWorld()
  {
    ResetWorld();
    // First registration per world wins (StavkaHq.RegisterProvider): if
    // "establish" is already registered this world, that provider stays and
    // this one is not added. The lifecycle below runs either way.
    if (!StavkaHq.RegisterProvider("establish", new StavkaHqEstablishProvider()))
      Print("[Stavka] build: another \"establish\" provider is already registered this world; it stays.", LogLevel.NORMAL);
    StavkaHq.GetOnSeatChanged().Remove(OnSeatChanged);
    StavkaHq.GetOnSeatChanged().Insert(OnSeatChanged);
    StavkaHq.GetOnReleased().Remove(OnReleased);
    StavkaHq.GetOnReleased().Insert(OnReleased);
    StavkaHqSquads.GetOnLeaseEnded().Remove(OnLeaseEnded);
    StavkaHqSquads.GetOnLeaseEnded().Insert(OnLeaseEnded);
    SCR_Task.GetOnTaskStateChanged().Remove(OnTaskState);
    SCR_Task.GetOnTaskStateChanged().Insert(OnTaskState);
    GetGame().GetCallqueue().Remove(TickAll);
    GetGame().GetCallqueue().CallLater(TickAll, TICK_SECONDS * 1000, true);
  }

  // Work goes on only for a seat whose epoch negotiated hq_construction.
  static void TickAll()
  {
    if (!s_Live) return;
    foreach (string key, StavkaHqConstruction live : s_Live)
    {
      StavkaHq hq = StavkaHq.ForFaction(key);
      if (!hq || !hq.ConstructionAccepted()) continue;
      live.Tick();
    }
  }

  // (engineFaction, seat): a player in the role stops Stavka at once; the
  // role back to the AI lets new intents start again.
  static void OnSeatChanged(string engineFaction, string seat)
  {
    if (!s_Live || !s_Live.Contains(engineFaction)) return;
    StavkaHqConstruction live = s_Live.Get(engineFaction);
    if (seat == "player") live.Stop("player");
    else if (seat == "vacant") live.Resume();
  }

  // (engineFaction, why): the seat went back to the game for good.
  static void OnReleased(string engineFaction, string why)
  {
    if (!s_Live || !s_Live.Contains(engineFaction)) return;
    s_Live.Get(engineFaction).Stop("released");
  }

  // Read-only: the game set a terminal state on one of Stavka's Establish
  // tasks (it does so just before deleting the task). Recorded once; the
  // first terminal state wins.
  static void OnTaskState(SCR_Task task, SCR_ETaskState state)
  {
    if (!task || !s_Live) return;
    if (state != SCR_ETaskState.COMPLETED && state != SCR_ETaskState.FAILED && state != SCR_ETaskState.CANCELLED) return;
    string taskId = task.GetTaskID();
    foreach (string key, StavkaHqConstruction live : s_Live)
    {
      StavkaHqBuild build = live.Record(taskId);
      if (!build || build.endState != -1) continue;
      build.endState = state;
      build.endStateAt = Now();
      Print("[Stavka] build " + key + ": the game set " + typename.EnumToString(SCR_ETaskState, state) + " on " + taskId + ".", LogLevel.NORMAL);
    }
  }

  StavkaHqBuild Record(string taskId)
  {
    foreach (StavkaHqBuild build : builds)
    {
      if (build.taskId == taskId) return build;
    }
    return null;
  }

  // The seat as the game holds it right now, not as the last 1 s poll saw
  // it: negotiated, granted, AI commander, Stavka's hold. Checked again at
  // every step that changes the game (task, transfer, placement, work).
  bool SeatInControl()
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    return hq && hq.ConstructionAccepted() && hq.InControl();
  }

  static StavkaGroups Registry(string engineFaction)
  {
    StavkaHq hq = StavkaHq.ForFaction(engineFaction);
    if (!hq) return null;
    return hq.registry;
  }

  static void RegisterTruckSource(StavkaHqTruckSource source)
  {
    s_Source = source;
    Print("[Stavka] build: truck source registered.", LogLevel.NORMAL);
  }

  static StavkaHqConstruction ForFaction(string engineFaction)
  {
    if (!s_Live) s_Live = new map<string, ref StavkaHqConstruction>();
    StavkaHqConstruction live = s_Live.Get(engineFaction);
    if (!live)
    {
      live = new StavkaHqConstruction();
      live.faction = engineFaction;
      s_Live.Set(engineFaction, live);
    }
    return live;
  }

  // The engine faction whose Stavka placement made this composition, or "".
  static string PlacedBy(IEntity composition)
  {
    if (!s_Placed || !composition) return "";
    return s_Placed.Get(composition);
  }

  static float Now()
  {
    if (!GetGame().GetWorld()) return 0;
    return GetGame().GetWorld().GetWorldTime() / 1000.0;
  }

  SCR_CampaignFaction OwnFaction()
  {
    if (!GetGame().GetFactionManager()) return null;
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(faction));
  }

  ResourceName HqPrefab()
  {
    if (faction == "US") return HQ_US;
    if (faction == "USSR") return HQ_USSR;
    return ResourceName.Empty;
  }

  // The catalog budget of a composition prefab, read from its editable entity.
  static int Cost(ResourceName prefab, EEditableEntityBudget type)
  {
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return -1;
    IEntitySource source = SCR_BaseContainerTools.FindEntitySource(resource);
    if (!source) return -1;
    IEntityComponentSource editable = SCR_BaseContainerTools.FindComponentSource(source, SCR_EditableEntityComponent);
    if (!editable) return -1;
    array<ref SCR_EntityBudgetValue> budgets = {};
    SCR_EditableEntityComponentClass.GetEntitySourceBudgetCost(editable, budgets);
    foreach (SCR_EntityBudgetValue budget : budgets)
    {
      if (budget.GetBudgetType() == type) return budget.GetBudgetValue();
    }
    return 0;
  }

  static array<ref SCR_EntityBudgetValue> Costs(ResourceName prefab)
  {
    array<ref SCR_EntityBudgetValue> budgets = {};
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return budgets;
    IEntitySource source = SCR_BaseContainerTools.FindEntitySource(resource);
    if (!source) return budgets;
    IEntityComponentSource editable = SCR_BaseContainerTools.FindComponentSource(source, SCR_EditableEntityComponent);
    if (editable) SCR_EditableEntityComponentClass.GetEntitySourceBudgetCost(editable, budgets);
    return budgets;
  }

  static SCR_CampaignBuildingManagerComponent Manager()
  {
    if (!GetGame().GetGameMode()) return null;
    return SCR_CampaignBuildingManagerComponent.Cast(GetGame().GetGameMode().FindComponent(SCR_CampaignBuildingManagerComponent));
  }

  // ---------------------------------------------------------------------
  // Candidates

  // The game's own legality of an Establish task at `position` for this
  // faction, plus land the composition can stand on.
  string SiteRefusal(vector position)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    SCR_CampaignFaction own = OwnFaction();
    if (!campaign || !own) return "no_campaign";
    if (!campaign.GetEstablishingBasesEnabled()) return "establishing_disabled";
    SCR_GroupTaskManagerComponent manager = SCR_GroupTaskManagerComponent.GetInstance();
    if (!manager || !manager.CanCreateNewTaskWithResourceName(ESTABLISH_TASK, own)) return "task_limit";
    string text;
    if (!SCR_FactionCommanderEstablishBaseMenuHandlerHelper.CanEstablishBase(own, 0, position, null, text)) return "too_close";
    return LandRefusal(position);
  }

  // Where the game lets a commander order a base from `from` that is then built
  // at `position` (SCR_EstablishBaseMapCommandCursor.CanExecuteCommand): the
  // task no farther out than the base's radio range less the task's radius and
  // the truck's, the HQ anywhere in the task's radius. "" when it does, else why not.
  string OrderPoint(SCR_CampaignMilitaryBaseComponent from, vector position, out vector order)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    if (!handler) return "no_campaign";
    vector a = from.GetOwner().GetOrigin();
    float radius = handler.GetBaseEstablishingRadius();
    float limit = from.GetRadioRange() - radius - TRUCK_RADIUS - 1;
    order = position;
    if (vector.Distance(a, position) > limit)
    {
      // The game measures in 3D.
      vector heading = Vector(position[0] - a[0], 0, position[2] - a[2]).Normalized();
      float rise = SCR_TerrainHelper.GetTerrainY(a + heading * limit, GetGame().GetWorld(), true) - a[1];
      order = a + heading * Math.Sqrt(Math.Max(0, limit * limit - rise * rise));
      order[1] = SCR_TerrainHelper.GetTerrainY(order, GetGame().GetWorld(), true);
    }
    if (vector.DistanceXZ(order, position) >= radius) return "too_far";
    return OrderRefusal(order);
  }

  // Too far from `from` for any such order, even over level ground: told without
  // reading the ground, which the game loads slowly far from everybody.
  static bool TooFar(SCR_CampaignMilitaryBaseComponent from, vector position)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    return handler && vector.DistanceXZ(from.GetOwner().GetOrigin(), position) >= from.GetRadioRange() - TRUCK_RADIUS - 1;
  }

  // The rest of that check, at the point the task is ordered.
  string OrderRefusal(vector order)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    SCR_CampaignFaction own = OwnFaction();
    if (!campaign || !campaign.GetBaseManager() || !handler || !own) return "no_campaign";
    if (!campaign.GetBaseManager().CanFactionBuildNewBase(own)) return "base_limit";
    if (!campaign.GetBaseManager().IsPositionInFactionRadioSignal(order, own, -handler.GetBaseEstablishingRadius() - TRUCK_RADIUS)) return "out_of_radio";
    string text;
    if (!SCR_FactionCommanderEstablishBaseMenuHandlerHelper.CanEstablishBase(own, 0, order, null, text)) return "too_close";
    return "";
  }

  // Own bases the faction's radio reaches, with their range.
  void Network(SCR_CampaignFaction own, notnull array<SCR_CampaignMilitaryBaseComponent> into)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsInitialized() || base.GetCampaignFaction() != own) continue;
      if (base.GetRadioRange() <= 1) continue;
      if (!base.IsHQRadioTrafficPossible(own)) continue;
      into.Insert(base);
    }
  }

  // The HQ points toward the control point at `b` from the base at `a`, best
  // first. The first 11 lie where the new base's own radio reaches the control
  // point, seen from it up to 45 degrees off the line: that one build opens it.
  // The other 7 are a step of a longer way: just inside both that base's range
  // and the new base's, on the line or turned by up to 45 degrees.
  static void Points(vector a, vector b, float range, notnull array<vector> into)
  {
    vector direction = Vector(b[0] - a[0], 0, b[2] - a[2]).Normalized();
    array<int> around = {0, 4, -4, 8, -8, 15, -15, 30, -30, 45, -45};
    foreach (int angle : around) into.Insert(b - Rotate(direction, angle) * (NEW_BASE_RANGE - REACH_MARGIN));
    array<int> turns = {0, 15, -15, 30, -30, 45, -45};
    foreach (int turn : turns) into.Insert(a + Rotate(direction, turn) * (Math.Min(range, NEW_BASE_RANGE) - SITE_MARGIN));
  }

  // More steps, shorter ones and ones turned farther, for when nothing else is
  // left. The game wants 450 m between two bases.
  static void ShortSteps(vector a, vector b, notnull array<vector> into)
  {
    vector direction = Vector(b[0] - a[0], 0, b[2] - a[2]).Normalized();
    array<float> steps = {800, 700, 600, 500};
    array<int> turns = {0, 15, -15, 30, -30, 45, -45, 60, -60};
    foreach (float step : steps) foreach (int turn : turns) into.Insert(a + Rotate(direction, turn) * step);
  }

  // The bases the faction has a live Seize task on, and each task's id.
  static void Wanted(SCR_CampaignFaction own, notnull array<SCR_CampaignMilitaryBaseComponent> into, notnull array<string> by)
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return;
    array<SCR_Task> tasks = {};
    system.GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, own.GetFactionKey(), -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    foreach (SCR_Task task : tasks)
    {
      SCR_CampaignMilitaryBaseTaskEntity seize = SCR_CampaignMilitaryBaseTaskEntity.Cast(task);
      if (!seize) continue;
      SCR_CampaignMilitaryBaseComponent base = SCR_CampaignMilitaryBaseComponent.Cast(seize.GetMilitaryBase());
      if (!base) continue;
      into.Insert(base);
      by.Insert(task.GetTaskID());
    }
  }

  // Whether the faction's radio comes to reach `target` with no build. It
  // does when the target lies in the own range of a base of the network: the
  // game passes the signal on from every base that hears it. It will when it
  // lies in the own range of a base the faction has a live Seize task on,
  // which is itself in reach. Such a task counts for OPENING_SECONDS: a
  // capture that fails ends its task, and one that takes longer gives the
  // sites back for as long as that task lives.
  bool Opening(SCR_CampaignFaction own, SCR_CampaignMilitaryBaseComponent target, notnull array<SCR_CampaignMilitaryBaseComponent> network, notnull array<SCR_CampaignMilitaryBaseComponent> wanted, notnull array<string> wantedBy, notnull map<string, bool> waited)
  {
    vector b = target.GetOwner().GetOrigin();
    foreach (SCR_CampaignMilitaryBaseComponent held : network)
    {
      if (vector.DistanceXZ(held.GetOwner().GetOrigin(), b) <= held.GetRadioRange()) return true;
    }
    bool opening;
    foreach (int index, SCR_CampaignMilitaryBaseComponent base : wanted)
    {
      if (base == target || !base.IsInitialized() || base.GetCampaignFaction() == own || !base.IsHQRadioTrafficPossible(own)) continue;
      float gap = vector.DistanceXZ(base.GetOwner().GetOrigin(), b);
      if (gap > base.GetRadioRange()) continue;
      string wait = wantedBy[index] + ">" + target.GetCallsign().ToString();
      waited.Set(wait, true);
      string names = StavkaGroups.BaseName(target, "base " + target.GetCallsign().ToString()) + " while the Seize task " + wantedBy[index] + " on " + StavkaGroups.BaseName(base, "base " + base.GetCallsign().ToString());
      float since;
      if (!openingSince.Find(wait, since))
      {
        since = Now();
        openingSince.Set(wait, since);
        Print("[Stavka] build " + faction + ": no site toward " + names + " is live: that base's own radio (" + Math.Round(base.GetRadioRange()).ToString() + " m) reaches it, " + Math.Round(gap).ToString() + " m away.", LogLevel.NORMAL);
      }
      if (Now() - since > OPENING_SECONDS)
      {
        if (!openingOver.Contains(wait)) Print("[Stavka] build " + faction + ": sites toward " + names + " is live are listed again: it was not taken in " + OPENING_SECONDS.ToString() + " s.", LogLevel.NORMAL);
        openingOver.Set(wait, true);
        continue;
      }
      opening = true;
    }
    return opening;
  }

  // Sites toward every control point the faction does not own, cannot
  // already seize and will not reach with no build (Opening): from each own
  // relaying base the first of Points that the game lets a commander order
  // and an HQ stand on.
  // A look begins with the bases and control points to look between.
  StavkaHqLook Begin(bool shorter)
  {
    StavkaHqLook begun = new StavkaHqLook();
    begun.shorter = shorter;
    SCR_CampaignFaction own = OwnFaction();
    if (!own || stopped) return begun;
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return begun;
    array<SCR_CampaignMilitaryBaseComponent> network = {};
    Network(own, network);
    begun.relays = network.Count();
    foreach (SCR_CampaignMilitaryBaseComponent held : network) NewRelay(held.GetCallsign());
    array<SCR_CampaignMilitaryBaseComponent> wanted = {};
    array<string> wantedBy = {};
    Wanted(own, wanted, wantedBy);
    map<string, bool> waited = new map<string, bool>();
    array<SCR_CampaignMilitaryBaseComponent> all = {};
    campaign.GetBaseManager().GetBases(all);
    foreach (SCR_CampaignMilitaryBaseComponent target : all)
    {
      if (!target || !target.IsInitialized() || !target.IsControlPoint()) continue;
      if (target.GetCampaignFaction() == own) continue;
      if (target.IsHQRadioTrafficPossible(own)) continue;
      if (Opening(own, target, network, wanted, wantedBy, waited)) continue;
      begun.targets++;
      foreach (SCR_CampaignMilitaryBaseComponent from : network)
      {
        vector a = from.GetOwner().GetOrigin();
        vector b = target.GetOwner().GetOrigin();
        if (vector.DistanceXZ(a, b) <= from.GetRadioRange()) continue;
        StavkaHqPair pair = new StavkaHqPair();
        pair.base = from;
        pair.target = target;
        Points(a, b, from.GetRadioRange(), pair.points);
        if (shorter) ShortSteps(a, b, pair.points);
        begun.pairs.Insert(pair);
      }
    }
    array<string> ended = {};
    foreach (string wait, float since : openingSince) if (!waited.Contains(wait)) ended.Insert(wait);
    foreach (string gone : ended)
    {
      openingSince.Remove(gone);
      openingOver.Remove(gone);
    }
    return begun;
  }

  // The points of the look from where it stopped, until that tick count; false
  // when some are left. One at least, however long it takes.
  bool Walk(StavkaHqLook walk, StavkaGroups registry, int until)
  {
    int before = walk.looked;
    for (; walk.next < walk.pairs.Count(); walk.next++)
    {
      StavkaHqPair pair = walk.pairs[walk.next];
      SCR_CampaignMilitaryBaseComponent from = pair.base;
      SCR_CampaignMilitaryBaseComponent target = pair.target;
      // Taken down since the look began.
      if (!from || !target) continue;
      vector a = from.GetOwner().GetOrigin();
      vector b = target.GetOwner().GetOrigin();
      StavkaHqSite settled = null;
      while (pair.next < pair.points.Count())
      {
        if (walk.looked > before && System.GetTickCount() >= until) return false;
        int index = pair.next;
        pair.next++;
        string id = "establish:" + from.GetCallsign().ToString() + "-" + target.GetCallsign().ToString() + "-" + index.ToString();
        string why = "";
        walk.looked++;
        if (failedSites.Contains(id) && failedSites.Get(id).off) why = "build_failed";
        else if (barred.Contains(id)) why = "no_drive";
        else if (badLand.Contains(id)) why = badLand.Get(id);
        if (!why.IsEmpty()) { walk.turnedDown.Set(id, why); continue; }
        // An id names one position and target for the whole match:
        // the first one computed. Later it is only listed again if the
        // game still accepts that same point.
        StavkaHqSite site = known.Get(id);
        if (site)
        {
          why = OrderRefusal(site.order);
          if (why.IsEmpty()) why = PlaceRefusal(site.position);
          if (!why.IsEmpty()) { walk.turnedDown.Set(id, why); continue; }
          if (noRoad.Contains(id))
          {
            if (!pair.fallback) pair.fallback = site;
            continue;
          }
          settled = site;
          break;
        }
        vector position = pair.points[index];
        if (TooFar(from, position)) { walk.turnedDown.Set(id, "too_far"); continue; }
        vector order;
        position[1] = SCR_TerrainHelper.GetTerrainY(position, GetGame().GetWorld(), true);
        why = OrderPoint(from, position, order);
        if (why.IsEmpty()) why = PlaceRefusal(position);
        if (why == "water" || why == "slope") badLand.Set(id, why);
        if (!why.IsEmpty()) { walk.turnedDown.Set(id, why); continue; }
        site = new StavkaHqSite();
        site.id = id;
        site.position = position;
        site.order = order;
        site.link = vector.DistanceXZ(a, position);
        site.targetName = StavkaGroups.BaseName(target, "base " + target.GetCallsign().ToString());
        site.targetDistance = vector.DistanceXZ(position, b);
        if (registry)
        {
          foreach (string baseId, SCR_CampaignMilitaryBaseComponent mapped : registry.bases)
          {
            if (mapped == target) { site.targetId = baseId; break; }
          }
        }
        known.Set(id, site);
        settled = site;
        break;
      }
      if (!settled) settled = pair.fallback;
      if (settled) walk.found.Insert(settled);
    }
    return true;
  }

  // The look is done: its sites are the ones now.
  void End(StavkaHqLook done)
  {
    seen = true;
    shortSteps = done.shorter;
    relays = done.relays;
    targets = done.targets;
    looked = done.looked;
    turnedDown = done.turnedDown;
    judging = 0;
    sites.Clear();
    array<ref StavkaHqSite> found = done.found;
    // Nearest to its control point first, then nearest to its own base; sites
    // the game would refuse as one another's neighbours (450 m) are not both
    // listed. A site no truck can get to from a road is barred, and one with no
    // road near steps back (the next refresh tries the next point); one the
    // truck source is still judging keeps its place and is not listed yet. One
    // with no road near is listed only when there is no other.
    array<ref StavkaHqSite> roadless = {};
    while (!found.IsEmpty() && sites.Count() + judging < MAX_OPTIONS)
    {
      int best = 0;
      for (int i = 1; i < found.Count(); i++)
      {
        float nearer = Math.Round(found[best].targetDistance) - Math.Round(found[i].targetDistance);
        if (nearer > 0 || (nearer == 0 && found[i].link < found[best].link)) best = i;
      }
      StavkaHqSite chosen = found[best];
      found.Remove(best);
      bool near = false;
      foreach (StavkaHqSite taken : sites)
      {
        if (vector.DistanceXZ(taken.position, chosen.position) < 450) { near = true; break; }
      }
      if (near) continue;
      int way = 1;
      if (s_Source) way = s_Source.Way(faction, chosen.position);
      if (way < 0) barred.Set(chosen.id, true);
      else if (way == 0) judging++;
      else if (way == 2 && !noRoad.Contains(chosen.id))
      {
        noRoad.Set(chosen.id, true);
        judging++;
      }
      else if (way == 2) roadless.Insert(chosen);
      else sites.Insert(chosen);
    }
    if (!sites.IsEmpty() || judging > 0) return;
    foreach (StavkaHqSite remote : roadless)
    {
      bool beside = false;
      foreach (StavkaHqSite other : sites) if (vector.DistanceXZ(other.position, remote.position) < 450) beside = true;
      if (!beside && sites.Count() < MAX_OPTIONS) sites.Insert(remote);
    }
  }

  // Why no site is offered at `position`, or "". A point placement would
  // refuse (the same obstruction trace), or one beside a point no truck could
  // drive to, is never offered.
  string PlaceRefusal(vector position)
  {
    string why = SiteRefusal(position);
    if (!why.IsEmpty()) return why;
    if (NoWay(position)) return "no_way_near";
    if (Obstructed(position)) return "obstructed";
    return "";
  }

  // Looks for the sites now, a share each frame (LookAll), those of ShortSteps
  // only when every other point is turned down. Until it is done the sites are
  // those of the look before. Not every second when that would find little new:
  // with no site left, only short steps, or no truck, unless a site is still
  // judged. Select asks the game about its site again.
  void Look()
  {
    if (look) return;
    if (judging == 0 && (siteless || shortSteps || lastReady == "no_truck") && Now() < lookAt) return;
    lookAt = Now() + SITELESS_SECONDS;
    look = Begin(false);
    GetGame().GetCallqueue().Remove(LookAll);
    GetGame().GetCallqueue().CallLater(LookAll, 0, true);
  }

  // Every frame while a side's look is under way, one side after the other.
  static void LookAll()
  {
    if (s_Live)
    {
      foreach (string side, StavkaHqConstruction live : s_Live)
      {
        if (!live.look) continue;
        live.LookOn();
        return;
      }
    }
    GetGame().GetCallqueue().Remove(LookAll);
  }

  void LookOn()
  {
    // Still running: a script error ended the last frame's share. The next look
    // starts anew.
    if (look.running || stopped) { look = null; return; }
    look.running = true;
    bool all = Walk(look, Registry(faction), System.GetTickCount() + LOOK_FRAME_MS);
    if (all && !look.shorter && look.looked == look.turnedDown.Count()) look = Begin(true);
    else if (all)
    {
      End(look);
      look = null;
      SiteState();
      return;
    }
    look.running = false;
  }

  // Every point of the last look was turned down.
  bool Nowhere()
  {
    return sites.IsEmpty() && looked == turnedDown.Count();
  }

  // A build at that place failed: it is out, each time for twice as long.
  void SetBack(notnull StavkaHqSetback place)
  {
    place.until = Now() + SETBACK_SECONDS * Math.Pow(2, place.times);
    place.times++;
    place.off = true;
  }

  // `paid`: supplies were spent there, so it is out for the match.
  void SetBackSite(string siteId, bool paid, string why)
  {
    StavkaHqSetback place = failedSites.Get(siteId);
    if (!place)
    {
      place = new StavkaHqSetback();
      failedSites.Set(siteId, place);
    }
    SetBack(place);
    if (paid) place.until = float.MAX;
    string time = "for the match";
    if (!paid) time = "for " + Math.Round((place.until - Now()) / 60).ToString() + " min and while there is another";
    Print("[Stavka] build " + faction + ": " + SiteName(siteId) + " is given up " + time + ": " + why + ".", LogLevel.NORMAL);
  }

  string SiteName(string siteId)
  {
    StavkaHqSite site = known.Get(siteId);
    if (!site) return "the site " + siteId;
    return "the site at grid " + SCR_MapEntity.GetGridLabel(site.position) + " toward " + site.targetName + " (" + siteId + ")";
  }

  // What a failed build says against its site: 2 enough, 1 something, the
  // second time enough, 0 nothing. Of a delivery only its last leg and the time
  // at the site count: a truck that never left, a crew that could not board or
  // one lost on the way to its load would have failed at any site.
  int Verdict(StavkaHqBuild build, string why)
  {
    if (build.payment == "paid") return 2;
    if (ON_THE_WAY.Contains("|" + why + "|"))
    {
      float left = -1;
      if (s_Source) left = s_Source.LastLeg(faction, build.taskId);
      if (why == "unreachable" && left > NEAR_METRES) return 2;
      if (why == "unreachable" || left >= 0) return 1;
      return 0;
    }
    if (!why.StartsWith("stalled_") && !why.StartsWith("no_progress_")) return 0;
    if (SITE_REFUSES.Contains(" " + build.blocked + " ")) return 2;
    if (build.blocked.IsEmpty() || build.blocked == "no_crew_at_truck") return 1;
    return 0;
  }

  void SetBackPoint(vector at)
  {
    StavkaHqSetback place;
    foreach (StavkaHqSetback refused : noWay) if (vector.DistanceXZ(refused.at, at) < 1) place = refused;
    if (!place)
    {
      place = new StavkaHqSetback();
      place.at = at;
      noWay.Insert(place);
    }
    SetBack(place);
  }

  // The first time a base relays the side's radio, the trucks have a new place
  // to drive from: what was out only for a time need not wait for it.
  void NewRelay(int callsign)
  {
    if (relaysSeen.Contains(callsign)) return;
    relaysSeen.Set(callsign, true);
    foreach (StavkaHqSetback point : noWay) point.until = Math.Min(point.until, Now());
    foreach (string id, StavkaHqSetback site : failedSites) if (site.until < float.MAX) site.until = Math.Min(site.until, Now());
  }

  // No other site is left: those whose time is over are back until a build
  // there fails again. Not before, so that the seat's options change no more
  // often than they have to. When there are none, those the truck source said
  // no to: nobody has driven there yet.
  bool Lift()
  {
    int lifted;
    foreach (StavkaHqSetback point : noWay)
    {
      if (!point.off || point.until > Now()) continue;
      point.off = false;
      lifted++;
    }
    foreach (string id, StavkaHqSetback site : failedSites)
    {
      if (!site.off || site.until > Now()) continue;
      site.off = false;
      lifted++;
    }
    string back = " site(s) or point(s) given up earlier are looked at again";
    if (lifted == 0 && s_Source)
    {
      back = " site(s) with no way for a truck by the roads around them are offered, so that a drive tells";
      foreach (string refused, bool judged : barred)
      {
        s_Source.Doubt(known.Get(refused).position);
        noRoad.Set(refused, true);
        lifted++;
      }
      barred.Clear();
    }
    if (lifted == 0) return false;
    Print("[Stavka] build " + faction + ": no other site for a new base is left; " + lifted.ToString() + back + ".", LogLevel.NORMAL);
    lookAt = 0;
    return true;
  }

  // Said once when every point is turned down, with why, and once when there
  // is a site again.
  void SiteState()
  {
    if (siteless && !sites.IsEmpty())
    {
      siteless = false;
      Print("[Stavka] build " + faction + ": there is a site for a new base again.", LogLevel.NORMAL);
    }
    if (!Nowhere() || Lift() || siteless) return;
    siteless = true;
    Print("[Stavka] build " + faction + ": no site for a new base: " + TurnedDown() + ".", LogLevel.NORMAL);
  }

  // The points turned down, counted by why.
  string TurnedDown()
  {
    if (relays == 0) return "no base of the side's relays its radio";
    if (targets == 0) return "no control point to build toward: each is held, in radio reach, or opened by a running capture";
    map<string, int> counts = new map<string, int>();
    foreach (string id, string why : turnedDown) counts.Set(why, counts.Get(why) + 1);
    string game;
    string other;
    foreach (string word, int count : counts)
    {
      if (word == "build_failed" || word == "no_way_near" || word == "no_drive") continue;
      string said = ", " + count.ToString() + " " + word;
      if (GAME_REFUSES.Contains(" " + word + " ")) game += said;
      else other += said;
    }
    if (game.IsEmpty()) game = ", none";
    if (other.IsEmpty()) other = ", none";
    return looked.ToString() + " points toward " + targets.ToString() + " control point(s): " + counts.Get("build_failed").ToString() + " given up after a failed build, " + counts.Get("no_way_near").ToString()
      + " near a point with no way, " + counts.Get("no_drive").ToString() + " with no way for a truck; refused by the game" + game + "; other" + other;
  }

  // Beside a point the game found no way to.
  bool NoWay(vector position)
  {
    foreach (StavkaHqSetback refused : noWay) if (refused.off && vector.DistanceXZ(refused.at, position) < NO_WAY_METRES) return true;
    return false;
  }

  static vector Rotate(vector direction, float degrees)
  {
    float radians = degrees * Math.DEG2RAD;
    float c = Math.Cos(radians);
    float s = Math.Sin(radians);
    return Vector(direction[0] * c - direction[2] * s, 0, direction[0] * s + direction[2] * c);
  }

  // The stage the Commander hears, and the side's players: "idle", "moving"
  // from the truck's first drive on, while the source still has it, or
  // "building".
  string Stage(StavkaHqBuild build)
  {
    if (build.stage == "built") return "building";
    if (build.leaseHeld || build.truck || !s_Source) return build.stage;
    int vehicles;
    int crews;
    int living;
    float aboard;
    s_Source.Activity(faction, build.taskId, vehicles, aboard, crews, living);
    if (vehicles > 0) return "moving";
    return build.stage;
  }

  // Open: Stavka still works on it, or the game's Establish task Stavka made
  // still lives (after a takeover, a release or a lost worker, nothing more
  // is spent while it does).
  bool HasOpenBuild()
  {
    foreach (StavkaHqBuild build : builds)
    {
      if (!build.done) return true;
      if (Live(SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false))) return true;
    }
    return false;
  }

  // The side has one starter engineer truck. Once a player of the side has
  // deployed it is left to the side's players for the first minutes of the
  // match: a crew would drive it off before they can get to it. Not while
  // nobody has deployed, and no longer when the side's last player is gone.
  bool LeftToPlayers()
  {
    SeePlayers();
    return playersCame && Played() < PlayersFirst();
  }

  // Each tick, whatever else holds a build up: a player may deploy and fall
  // before a truck and a worker are ready.
  void SeePlayers()
  {
    if (StavkaSnapshot.PlayersOf(faction) == 0) playersCame = false;
    else if (!playersCame) playersCame = PlayerDeployed();
  }

  // The match's clock. The game stops it while nobody is on the server
  // (SCR_BaseGameMode.m_bAdvanceTimeRequiresPlayers), so a match that ran
  // without players still has its first minutes when the first one comes.
  float Played()
  {
    SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
    if (!mode) return PLAYERS_FIRST_SECONDS;
    return mode.GetElapsedTime();
  }

  float PlayersFirst()
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    if (hq && !hq.AnyToSeize()) return PLAYERS_FIRST_STUCK_SECONDS;
    return PLAYERS_FIRST_SECONDS;
  }

  // Is a living player of the side in the world?
  bool PlayerDeployed()
  {
    PlayerManager players = GetGame().GetPlayerManager();
    array<int> ids = {};
    players.GetPlayers(ids);
    foreach (int id : ids)
    {
      Faction side = SCR_FactionManager.SGetPlayerFaction(id);
      if (side && side.GetFactionKey() == faction && Alive(SCR_ChimeraCharacter.Cast(players.GetPlayerControlledEntity(id)))) return true;
    }
    return false;
  }

  // The Establish options listed now: none while one is open, while backing
  // off after an unserviceable site, while the truck is left to the players, or
  // while the truck source cannot serve.
  void Options(StavkaGroups registry, notnull array<ref StavkaHqSite> into)
  {
    into.Clear();
    listed.Clear();
    if (stopped || placementDisabled || HasOpenBuild() || Now() < backoffUntil)
    {
      look = null;
      seen = false;
      return;
    }
    int supplies = Cost(HqPrefab(), EEditableEntityBudget.CAMPAIGN);
    if (supplies < 0) return;
    Look();
    // The sites from before the last build are no longer the ones now.
    if (!seen) return;
    foreach (StavkaHqSite site : sites)
    {
      string why = "no_truck_source";
      bool ready = s_Source && s_Source.Ready(faction, site.position, supplies, why);
      if (ready && LeftToPlayers())
      {
        ready = false;
        why = "left_to_players";
      }
      if (!ready)
      {
        if (why != lastReady) Print("[Stavka] build " + faction + ": no Establish option: " + why + ".", LogLevel.NORMAL);
        lastReady = why;
        into.Clear();
        return;
      }
      into.Insert(site);
    }
    foreach (StavkaHqSite shown : into) listed.Insert(shown);
    if (lastReady != "ready" && !into.IsEmpty()) Print("[Stavka] build " + faction + ": " + into.Count().ToString() + " Establish option(s) serviceable.", LogLevel.NORMAL);
    if (!into.IsEmpty()) lastReady = "ready";
  }

  string OptionJson(StavkaHqSite site)
  {
    string label = "Establish base at grid " + SCR_MapEntity.GetGridLabel(site.position) + " toward " + site.targetName + " (" + Math.Round(site.targetDistance).ToString() + " m)";
    string notes;
    if (site.targetDistance <= NEW_BASE_RANGE - BASE_OFFSET) notes = "; brings it into radio reach";
    StavkaGroups registry = Registry(faction);
    if (registry && StavkaHqSquads.CaptureVerdict(registry.bases.Get(site.targetId)) == "cannot_capture") notes += "; only players can take it";
    int failures = failedBuilds.Get(site.targetId);
    if (failures == 1) notes += "; 1 build toward it failed";
    else if (failures > 1) notes += "; " + failures.ToString() + " builds toward it failed";
    // The notes are never cut: a long base name is.
    label = StavkaWire.Cut(label, 128 - notes.Length()) + notes;
    string json = "{\"option_id\":" + StavkaWire.Quote(site.id) + ",\"kind\":\"establish\",\"label\":" + StavkaWire.Quote(label)
      + ",\"position\":[" + Math.Round(site.position[0]).ToString() + "," + Math.Round(site.position[1]).ToString() + "," + Math.Round(site.position[2]).ToString() + "]";
    if (!site.targetId.IsEmpty()) json += ",\"target_id\":" + StavkaWire.Quote(site.targetId);
    return json + "}";
  }

  // ---------------------------------------------------------------------
  // The Establish task

  // A selection of an option listed at the revision the Commander saw. Every
  // condition is asked again; the task is the game's, made by the same calls
  // as SCR_EstablishBaseAIFactionCommander.CreateTask. "" and the native task
  // id on success, else the refusal.
  string Select(StavkaGroups registry, string optionId, out string taskId)
  {
    taskId = "";
    if (stopped || !SeatInControl()) return "hq_option_unavailable";
    array<ref StavkaHqSite> offered = {};
    Options(registry, offered);
    StavkaHqSite site;
    foreach (StavkaHqSite candidate : offered)
    {
      if (candidate.id == optionId) { site = candidate; break; }
    }
    if (!site) return "hq_option_unavailable";
    SCR_CampaignFaction own = OwnFaction();
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    SCR_GroupTaskManagerComponent manager = SCR_GroupTaskManagerComponent.GetInstance();
    if (!own || !system || !manager) return "hq_native_refused";
    if (!OrderRefusal(site.order).IsEmpty() || !SiteRefusal(site.position).IsEmpty()) return "hq_option_unavailable";
    string id = string.Format(SCR_FactionCommanderPlayerComponent.TASK_ID, own.GetFactionKey(), SCR_FactionCommanderPlayerComponent.GenerateTaskID());
    SCR_Task task = system.CreateTask(ESTABLISH_TASK, id, "", "", site.order);
    if (!task) return "hq_native_refused";
    system.SetTaskOwnership(task, SCR_ETaskOwnership.EXECUTOR);
    system.SetTaskVisibility(task, SCR_ETaskVisibility.GROUP);
    system.AddTaskFaction(task, own.GetFactionKey());
    SCR_TaskUIInfo info = task.GetTaskUIInfo();
    if (info) task.SetTaskName(info.GetName(), {SCR_MapEntity.GetGridLabel(site.position)});
    manager.SetGroupTask(task, SCR_Faction.AI_COMMANDER_ID);
    SCR_EstablishBaseTaskEntity made = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(id, false));
    if (!made || !Live(made) || !made.GetOwnerFactionKeys() || !made.GetOwnerFactionKeys().Contains(own.GetFactionKey()))
    {
      Print("[Stavka] build " + faction + ": the game made no Establish task for " + optionId + ".", LogLevel.WARNING);
      return "hq_native_refused";
    }
    StavkaHqBuild build = new StavkaHqBuild();
    build.taskId = id;
    build.siteId = site.id;
    build.faction = faction;
    build.targetId = site.targetId;
    build.sitePos = made.GetOrigin();
    build.placePos = site.position;
    build.suppliesRequired = Cost(HqPrefab(), EEditableEntityBudget.CAMPAIGN);
    builds.Insert(build);
    // No option is on offer while this task lives: the list is empty from now,
    // not from the bridge's next Options call.
    listed.Clear();
    taskId = id;
    Print("[Stavka] build " + faction + ": native task " + id + " (" + optionId + ", grid " + SCR_MapEntity.GetGridLabel(site.position) + ", toward " + site.targetName + ", " + Math.Round(site.targetDistance).ToString() + " m from it, " + Math.Round(site.link).ToString() + " m from its own base) made by the AI commander seat; HQ costs " + build.suppliesRequired.ToString() + " supplies.", LogLevel.NORMAL);
    // Want comes on the next Tick (StartDelivery), never from inside Select.
    return "";
  }

  static bool Live(SCR_Task task)
  {
    if (!task) return false;
    SCR_ETaskState state = task.GetTaskState();
    return state == SCR_ETaskState.CREATED || state == SCR_ETaskState.ASSIGNED;
  }

  StavkaHqBuild Find(string taskId)
  {
    foreach (StavkaHqBuild build : builds)
    {
      if (build.taskId == taskId && !build.done) return build;
    }
    return null;
  }

  // The game's own cancel of a task Stavka made, as stock task entities do it.
  void Cancel(StavkaHqBuild build, string why, string doneWhy = "cancelled")
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false);
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    // A crew or truck loss can land before the 1 s seat poll sees a player
    // in the commander role: then the task is the player's now, and it stays.
    if (!SeatInControl())
    {
      Print("[Stavka] build " + faction + ": " + build.taskId + " not cancelled (" + why + "); the commander seat is not Stavka's, the task stays with it.", LogLevel.NORMAL);
      build.takeBack = true;
      Finish(build, "player", why + "; seat not Stavka's");
      return;
    }
    // Only the same live Establish task of this faction that Stavka made.
    string taskRefusal = TaskRefusal(build);
    if (!taskRefusal.IsEmpty())
    {
      Print("[Stavka] build " + faction + ": " + build.taskId + " not cancelled (" + why + "); " + taskRefusal + ".", LogLevel.NORMAL);
      Finish(build, "released", why + "; " + taskRefusal);
      return;
    }
    if (task && system)
    {
      StavkaHq.s_sCancelling = why;
      system.SetTaskState(task, SCR_ETaskState.CANCELLED);
      StavkaHq.s_sCancelling = "";
      system.DeleteTask(task);
    }
    Finish(build, doneWhy, why);
  }

  // Stavka is through with a build whose task the game may still hold. Left
  // live, that task would be the one Establish the cap allows for the rest of
  // the match, so the game cancels it; while a player may be at work on it,
  // that waits (TakeBack).
  void Close(StavkaHqBuild build, string doneWhy, string why)
  {
    build.closing = true;
    string players;
    if (TaskRefusal(build).IsEmpty()) players = PlayersTask(build);
    if (players.IsEmpty()) { Cancel(build, why, doneWhy); return; }
    build.takeBack = true;
    Finish(build, doneWhy, why + "; its task stays for now: " + players);
  }

  void Finish(StavkaHqBuild build, string doneWhy, string detail)
  {
    if (build.done) return;
    // Leaving a placed layout before its charge was verified (truck lost,
    // stop, a player, lease end): the charge can no longer be proven.
    if (build.placeAttempted && build.payment == "pending") MarkInvalid(build, "exit_before_verified_charge_" + doneWhy);
    build.done = true;
    build.doneWhy = doneWhy;
    build.doneDetail = detail;
    build.stage = "idle";
    RemoveOwnWaypoints(build);
    ReturnLease(build);
    Print("[Stavka] build " + faction + ": task " + build.taskId + " " + doneWhy + " (" + detail + "); " + build.actions.ToString() + " build actions by AI.", LogLevel.NORMAL);
    if (s_Source) s_Source.Done(faction, build.taskId, doneWhy);
  }

  // ---------------------------------------------------------------------
  // Seam calls from the truck source

  // The source offers its truck and leased crew. After every check passes,
  // construction itself moves the lease (StavkaHqSquads.Transfer(squadId,
  // fromLessee, "construction")) and only then takes the truck: true means
  // construction holds the lease and returns it exactly once; false means
  // nothing changed hands and the source still owns (and returns) it.
  static bool OfferTruck(string engineFaction, string taskId, IEntity truck, SCR_AIGroup crew, string squadId, string fromLessee)
  {
    StavkaHqConstruction live = ForFaction(engineFaction);
    StavkaHqBuild build = live.Find(taskId);
    string why = live.TruckRefusal(build, truck, crew);
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(engineFaction);
    if (why.IsEmpty() && (squadId.IsEmpty() || fromLessee.IsEmpty())) why = "no_squad_id";
    if (why.IsEmpty() && !squads) why = "no_squads";
    if (why.IsEmpty() && squads.Lessee(squadId) != fromLessee) why = "not_lessee";
    if (why.IsEmpty() && squads.LeasedGroup(squadId) != crew) why = "crew_not_leased_group";
    if (why.IsEmpty() && !squads.Transfer(squadId, fromLessee, LESSEE)) why = "transfer_refused";
    if (!why.IsEmpty())
    {
      Print("[Stavka] build " + engineFaction + ": truck for " + taskId + " refused (" + why + ").", LogLevel.WARNING);
      return false;
    }
    // Ownership is recorded before anything else runs, so no callback sees
    // the lease moved without construction holding it.
    build.squadId = squadId;
    build.leaseHeld = true;
    build.truck = truck;
    build.crew = crew;
    build.stage = "moving";
    // No evidence yet: since_progress_s and the no-progress bound count
    // from taking the crew.
    live.Progress(build);
    Print("[Stavka] build " + engineFaction + ": truck accepted for " + taskId + " at " + Math.Round(vector.DistanceXZ(truck.GetOrigin(), build.placePos)).ToString() + " m from the HQ point; " + Math.Round(Supplies(truck)).ToString() + " supplies aboard.", LogLevel.NORMAL);
    return true;
  }

  // The delivery outlived a time in which the seat was not Stavka's.
  static void DeliveryGoesOn(string engineFaction, string taskId)
  {
    StavkaHqBuild build = ForFaction(engineFaction).Find(taskId);
    if (build) build.lapsed = false;
  }

  static void TruckUnavailable(string engineFaction, string taskId, string why)
  {
    StavkaHqConstruction live = ForFaction(engineFaction);
    StavkaHqBuild build = live.Find(taskId);
    if (!build) return;
    // Placed already: the game took the supplies; the truck is no longer
    // needed, so its loss changes nothing (the squad's is GetOnLeaseEnded).
    if (build.placeAttempted && build.payment == "paid")
    {
      Print("[Stavka] build " + engineFaction + ": truck for " + taskId + " gone after the game's charge (" + why + "); work goes on.", LogLevel.NORMAL);
      build.truck = null;
      return;
    }
    live.Unserviceable(build, why);
  }

  void Unserviceable(StavkaHqBuild build, string why)
  {
    // Paid for and standing: that is this crew's failure, not the site's.
    if (Standing(build)) { NextCrew(build, why); return; }
    if (!build.placeAttempted && (why == "player" || why.StartsWith("a player"))) { AskAgain(build); return; }
    // No other truck or crew can be had now: no failure of the site's either.
    // Options come back once there is one (Ready).
    if (build.askedAgain) { Cancel(build, "a player took its truck or crew and there is no other now (" + why + ")"); return; }
    // Logistics stops a delivery for good once the seat is not Stavka's. That
    // is nobody's failure: the task goes and the Commander chooses anew.
    if (build.lapsed && why == "no_squad") { Cancel(build, "the delivery ended while the commander seat was not Stavka's"); return; }
    Print("[Stavka] build " + faction + ": task " + build.taskId + " unserviceable (" + why + ").", LogLevel.NORMAL);
    failedBuilds.Set(build.targetId, failedBuilds.Get(build.targetId) + 1);
    int verdict = Verdict(build, why);
    if (verdict == 2 || (verdict == 1 && faulted.Contains(build.siteId))) SetBackSite(build.siteId, build.payment == "paid", why);
    else if (verdict == 1)
    {
      faulted.Set(build.siteId, true);
      Print("[Stavka] build " + faction + ": " + SiteName(build.siteId) + " stays, and is given up the next time: " + why + ".", LogLevel.NORMAL);
    }
    else Print("[Stavka] build " + faction + ": " + SiteName(build.siteId) + " stays: " + why + " says nothing against it.", LogLevel.NORMAL);
    backoffUntil = Now() + BACKOFF_SECONDS;
    if (why == "unreachable")
    {
      if (verdict == 2) SetBackPoint(build.placePos);
      backoffUntil = Now() + NO_WAY_BACKOFF_SECONDS;
    }
    if (build.placeAttempted) Close(build, "unserviceable", why);
    else Cancel(build, why);
  }

  // A player took the truck or the crew before the layout was placed. That is
  // no failure of the site's: the task stays and the source is asked once more
  // for a truck and a crew, up to CREW_LIMIT times, then the Commander chooses
  // anew after the back-off.
  void AskAgain(StavkaHqBuild build)
  {
    build.interrupted++;
    if (build.interrupted >= CREW_LIMIT)
    {
      backoffUntil = Now() + BACKOFF_SECONDS;
      Cancel(build, "players took its truck or crew " + build.interrupted.ToString() + " times");
      return;
    }
    Print("[Stavka] build " + faction + ": " + build.taskId + ": a player took its truck or crew; the task stays and another truck and crew are asked for.", LogLevel.NORMAL);
    RemoveOwnWaypoints(build);
    ReturnLease(build);
    build.crew = null;
    build.truck = null;
    build.stage = "idle";
    build.lapsed = false;
    build.noProgressFor = 0;
    Unblock(build);
    if (s_Source) s_Source.Done(faction, build.taskId, StavkaHqTruckSource.AGAIN);
    build.askedAgain = true;
    build.askedAt = Now();
    build.wantStarted = false;
  }

  // A layout the game charged for in full stands there, not built yet.
  static bool Standing(StavkaHqBuild build)
  {
    return build.payment == "paid" && !build.invalid && !LayoutGone(build);
  }

  // The crew is lost or got nowhere on a paid layout. The payment and the
  // build value are in the layout, so it is handed to the next crew where it
  // stands; only CREW_LIMIT crews in a row with nothing gained give it up.
  void NextCrew(StavkaHqBuild build, string why)
  {
    if (!build.gained) build.crewsFailed++;
    build.lastCrew = build.squadId;
    RemoveOwnWaypoints(build);
    ReturnLease(build);
    build.crew = null;
    build.contributors = 0;
    if (build.crewsFailed >= CREW_LIMIT) { GiveUp(build, why); return; }
    build.relief = true;
    Print("[Stavka] build " + faction + ": " + build.taskId + " is without its crew " + build.lastCrew + " (" + why + "; " + build.crewsFailed.ToString() + "/" + CREW_LIMIT.ToString() + " in a row with nothing gained); the paid layout stands and another crew is asked for.", LogLevel.NORMAL);
  }

  // The paid layout is written off: what that loses is said, the site is not
  // offered again and the game cancels the task, so another may be chosen.
  void GiveUp(StavkaHqBuild build, string why)
  {
    SCR_CampaignBuildingLayoutComponent layout = Layout(build.composition);
    string value = "0/0";
    if (layout) value = Math.Round(layout.GetCurrentBuildValue()).ToString() + "/" + layout.GetToBuildValue().ToString();
    Print("[Stavka] build " + faction + ": " + build.taskId + " given up after " + build.crewsFailed.ToString() + " crews in a row gained nothing (last: " + why + "). Lost: " + Math.Round(build.paid).ToString() + " supplies and build value " + value + " in the HQ layout at grid " + SCR_MapEntity.GetGridLabel(build.placePos) + ", which stays for a player to finish.", LogLevel.WARNING);
    failedBuilds.Set(build.targetId, failedBuilds.Get(build.targetId) + 1);
    SetBackSite(build.siteId, true, why);
    backoffUntil = Now() + BACKOFF_SECONDS;
    Close(build, "unserviceable", why);
  }

  // The next crew for a paid layout: true once Work may go on, with a crew or
  // because nothing is left for one to do.
  bool Relieved(StavkaHqBuild build)
  {
    if (!SeatInControl()) { Paused(build); return false; }
    if (build.blocked == "not_in_control") Unblock(build);
    if (!TaskRefusal(build).IsEmpty() || !Standing(build)) { build.relief = false; return true; }
    string wait = CrewWaits(build);
    if (!wait.IsEmpty()) { TakeBackWaits(build, wait); return false; }
    Reopen(build);
    return !build.relief;
  }

  // The one Return of a lease construction holds.
  void ReturnLease(StavkaHqBuild build)
  {
    if (!build.leaseHeld) return;
    build.leaseHeld = false;
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
    if (squads) squads.Return(build.squadId, LESSEE);
  }

  // The squads layer ended a lease (a player took the squad, the seat was
  // suspended or released, or the squad is lost). The lease is already gone:
  // no Return. A lost squad makes the task unserviceable; otherwise Stavka
  // only stops on it.
  static void OnLeaseEnded(string engineFaction, string squadId, string lessee, string why)
  {
    if (lessee != LESSEE || !s_Live) return;
    StavkaHqConstruction live = s_Live.Get(engineFaction);
    if (!live) return;
    foreach (StavkaHqBuild build : live.builds)
    {
      if (build.done || !build.leaseHeld || build.squadId != squadId) continue;
      build.leaseHeld = false;
      live.RemoveOwnWaypoints(build);
      build.crew = null;
      Print("[Stavka] build " + engineFaction + ": lease of " + squadId + " ended (" + why + ") for " + build.taskId + ".", LogLevel.NORMAL);
      if (why == "lost") live.Unserviceable(build, "lost");
      // A player took the worker squad (not the seat): nothing placed yet,
      // so the task goes through the game's cancel; a paid layout gets
      // another crew.
      else if (why == "player" && !build.placeAttempted) live.AskAgain(build);
      else if (why == "player" && Standing(build)) live.NextCrew(build, "a player took the squad");
      else if (why == "player") live.Close(build, "player", "a player took the squad");
      else
      {
        // The squads heard of the lost seat first: this is that stop.
        build.takeBack = why == "suspended";
        live.Finish(build, "released", "the squads layer ended the lease (" + why + ")");
      }
      return;
    }
  }

  string TruckRefusal(StavkaHqBuild build, IEntity truck, SCR_AIGroup crew)
  {
    if (stopped) return stopReason;
    if (!SeatInControl()) return "not_in_control";
    if (!build) return "no_open_task";
    if (build.truck) return "already_has_truck";
    if (!truck || !crew) return "missing";
    if (HasPlayer(truck)) return "player_in_truck";
    if (ForeignOrders(null, crew)) return "group_has_orders";
    SCR_CampaignBuildingProviderComponent provider = Provider(truck);
    if (!provider) return "not_a_building_provider";
    array<EEditableEntityLabel> traits = provider.GetAvailableTraits();
    if (!traits || !traits.Contains(EEditableEntityLabel.SERVICE_HQ)) return "no_hq_trait";
    return "";
  }

  // The building provider an engineer truck carries in its EngineerBox slot.
  static SCR_CampaignBuildingProviderComponent Provider(IEntity entity)
  {
    if (!entity) return null;
    SCR_CampaignBuildingProviderComponent own = SCR_CampaignBuildingProviderComponent.Cast(entity.FindComponent(SCR_CampaignBuildingProviderComponent));
    if (own) return own;
    IEntity child = entity.GetChildren();
    while (child)
    {
      SCR_CampaignBuildingProviderComponent found = Provider(child);
      if (found) return found;
      child = child.GetSibling();
    }
    return null;
  }

  // The supplies the provider would pay from (its own resource container).
  static float Supplies(IEntity truck)
  {
    SCR_CampaignBuildingProviderComponent provider = Provider(truck);
    if (!provider) return -1;
    SCR_ResourceComponent resources = SCR_ResourceComponent.FindResourceComponent(provider.GetOwner());
    if (!resources) return -1;
    SCR_ResourceContainer container = resources.GetContainer(EResourceType.SUPPLIES);
    if (!container) return -1;
    return container.GetResourceValue();
  }

  static bool HasPlayer(IEntity vehicle)
  {
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(vehicle.FindComponent(BaseCompartmentManagerComponent));
    if (!compartments) return false;
    array<BaseCompartmentSlot> slots = {};
    compartments.GetCompartments(slots);
    foreach (BaseCompartmentSlot slot : slots)
    {
      IEntity occupant = slot.GetOccupant();
      if (occupant && GetGame().GetPlayerManager().GetPlayerIdFromControlledEntity(occupant) > 0) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------
  // Placement: the server side of the building editor's placement

  // A crew member stands within the provider's building radius, as the player
  // who opens the truck's building mode must.
  bool CrewAtProvider(StavkaHqBuild build, SCR_CampaignBuildingProviderComponent provider)
  {
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character) || PlayerControlled(character)) continue;
      if (vector.DistanceXZ(character.GetOrigin(), provider.GetOwner().GetOrigin()) <= provider.GetBuildingRadius()) return true;
    }
    return false;
  }

  string PlacementRefusal(StavkaHqBuild build, out SCR_CampaignBuildingProviderComponent provider)
  {
    if (stopped) return stopReason;
    if (!SeatInControl()) return "not_in_control";
    if (!build.leaseHeld || !build.crew) return "no_lease";
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
    if (!squads || squads.Lessee(build.squadId) != LESSEE || squads.LeasedGroup(build.squadId) != build.crew) return "no_lease";
    if (ForeignOrders(build, build.crew)) return "other_orders";
    provider = Provider(build.truck);
    if (!provider) return "not_a_building_provider";
    if (HasPlayer(build.truck)) return "player_in_truck";
    string land = LandRefusal(build.placePos);
    if (!land.IsEmpty()) return land;
    if (Obstructed(build.placePos, build)) return "obstructed";
    // The same live Establish task of this faction, right before spending.
    string taskRefusal = TaskRefusal(build);
    if (!taskRefusal.IsEmpty()) return taskRefusal;
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false);
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    if (!handler) return "no_handler";
    if (vector.DistanceXZ(build.placePos, task.GetOrigin()) > handler.GetBaseEstablishingRadius()) return "outside_establish_radius";
    if (vector.DistanceXZ(build.placePos, provider.GetOwner().GetOrigin()) > provider.GetBuildingRadius()) return "outside_provider_radius";
    if (!CrewAtProvider(build, provider)) return "no_crew_at_truck";
    // The verified stock layout, and somewhere to work from, before anything
    // is spent.
    float stockRadius;
    string stockWhy;
    if (!StockContext(stockRadius, stockWhy))
    {
      Print("[Stavka] build " + faction + ": no placement for " + build.taskId + ": stock layout " + STOCK_LAYOUT + " not as verified (" + stockWhy + ").", LogLevel.WARNING);
      return "no_stock_context";
    }
    vector spot;
    string spotNote;
    if (!WorkSpot(build, build.placePos, stockRadius, build.truck.GetOrigin(), spot, spotNote))
    {
      Print("[Stavka] build " + faction + ": no work position for " + build.taskId + " before placement (" + spotNote + "; radius " + stockRadius.ToString() + ").", LogLevel.NORMAL);
      return "no_work_position";
    }
    build.workPos = spot;
    build.workPosSet = true;
    array<ref SCR_EntityBudgetValue> costs = Costs(HqPrefab());
    if (costs.IsEmpty()) return "no_catalog_cost";
    if (!provider.IsThereEnoughBudgetToSpawn(costs)) return "not_enough_budget";
    // The charge must be one the game will really take: supplies on, a
    // consuming pool, and enough in it now.
    if (!SCR_ResourceSystemHelper.IsGlobalResourceTypeEnabled(EResourceType.SUPPLIES)) return "supplies_disabled";
    SCR_ResourceConsumer pool = Pool(provider);
    if (!pool) return "no_supply_pool";
    if (!pool.IsConsuming()) return "pool_not_consuming";
    SCR_ResourceConsumtionResponse response = pool.RequestAvailability(build.suppliesRequired, true);
    if (!response || response.GetReason() != EResourceReason.SUFFICIENT) return "not_enough_supplies";
    return "";
  }

  // The pool the game's budget hook charges for this provider
  // (SCR_CampaignBuildingManagerComponent.OnEntityCoreBudgetUpdated).
  static SCR_ResourceConsumer Pool(SCR_CampaignBuildingProviderComponent provider)
  {
    if (!provider) return null;
    SCR_ResourceComponent resources = SCR_ResourceComponent.FindResourceComponent(provider.GetOwner());
    if (!resources || !resources.IsResourceTypeEnabled()) return null;
    return resources.GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
  }

  // The game's charge for this composition, as its budget hook took it:
  // exactly the catalog price, from this truck's pool, is paid. Nothing yet:
  // pending for PAYMENT_SECONDS (only events of this composition count, so
  // other supply changes cannot pass for it). Anything else fails closed.
  void CheckPayment(StavkaHqBuild build)
  {
    if (build.payment != "pending" || build.done) return;
    if (build.rootMismatch) { FailClosed(build, "charge_on_other_entity"); return; }
    if (build.charges > 0)
    {
      if (Math.AbsFloat(build.charged - build.suppliesRequired) <= 0.5)
      {
        build.payment = "paid";
        build.paid = build.charged;
        Print("[Stavka] build " + faction + ": the game charged " + Math.Round(build.charged).ToString() + " supplies (catalog " + build.suppliesRequired.ToString() + ") for " + build.taskId + "; work may start.", LogLevel.NORMAL);
        return;
      }
      FailClosed(build, "charged_" + Math.Round(build.charged).ToString());
      return;
    }
    if (Now() - build.placedAt >= PAYMENT_SECONDS) FailClosed(build, "not_charged");
  }

  // Ground the game would let a player place on: dry land, not steep.
  static string LandRefusal(vector position)
  {
    BaseWorld world = GetGame().GetWorld();
    float y = SCR_TerrainHelper.GetTerrainY(position, world, true);
    if (y <= world.GetOceanBaseHeight() + 1) return "water";
    vector probe = Vector(position[0], y, position[2]);
    if (ChimeraWorldUtils.TryGetWaterSurfaceSimple(world, probe)) return "water";
    vector normal = SCR_TerrainHelper.GetTerrainNormal(probe, world, true);
    if (normal[1] < 0.94) return "slope";
    return "";
  }

  // The building editor's obstruction test for the composition's protection
  // radius (SCR_CampaignBuildingPlacingObstructionEditorComponent
  // .TraceEntityOnPosition / TraceCilinderUtil): four diagonal traces through
  // a 0.5 m cylinder just above the ground; characters and bushes a hand can
  // clear do not block.
  //
  // An approximation, not the editor's own per-entity check: one cylinder
  // at the HQ point with the composition's protection radius (5 m when the
  // prefab sets none). With a build, a refusal is logged (see
  // ObstructionLog); the check itself is the same either way.
  bool Obstructed(vector position, StavkaHqBuild build = null)
  {
    BaseWorld world = GetGame().GetWorld();
    float radius = ProtectionRadius(HqPrefab());
    if (radius <= 0) radius = 5;
    position[1] = world.GetSurfaceY(position[0], position[2]) + 0.3 + 0.25;
    array<vector> directions = { Vector(radius, 0.25, 0), Vector(-radius, 0.25, 0), Vector(0, 0.25, radius), Vector(0, 0.25, -radius) };
    foreach (int index, vector direction : directions)
    {
      TraceParam trace = new TraceParam();
      trace.Flags = TraceFlags.ENTS;
      trace.Start = position + direction;
      trace.End = position - direction;
      float hit = world.TraceMove(trace, Blocking);
      if (hit < 1)
      {
        if (build) ObstructionLog(build, index, hit, radius, trace.TraceEnt);
        return true;
      }
    }
    return false;
  }

  // Server console only, never options or the wire: which trace hit, where
  // along it, and what the engine says about the entity hit (class, prefab,
  // map-loaded, the STATIC scene flag). No ids, owner, controller or
  // faction, and no object position. Logged on the first refusal of a
  // build and when the blocker changes, at most OBSTRUCTION_LOG_LIMIT lines.
  void ObstructionLog(StavkaHqBuild build, int index, float hit, float radius, IEntity entity)
  {
    array<string> traces = {"east to west", "west to east", "north to south", "south to north"};
    string traceName = "trace " + index.ToString();
    if (index >= 0 && index < traces.Count()) traceName = traces[index];
    string className = "none";
    string prefab = "none";
    string loaded = "unknown";
    string sceneStatic = "unknown";
    if (entity)
    {
      className = entity.ClassName();
      EntityPrefabData data = entity.GetPrefabData();
      if (data && !data.GetPrefabName().IsEmpty()) prefab = data.GetPrefabName();
      loaded = entity.IsLoaded().ToString();
      sceneStatic = ((entity.GetFlags() & EntityFlags.STATIC) != 0).ToString();
    }
    string key = traceName + "|" + className + "|" + prefab;
    if (key == build.blockerKey || build.blockerLogs >= OBSTRUCTION_LOG_LIMIT) return;
    build.blockerKey = key;
    build.blockerLogs++;
    float along = hit * radius * 2;
    Print("[Stavka] build " + faction + ": obstruction " + build.blockerLogs.ToString() + "/" + OBSTRUCTION_LOG_LIMIT.ToString() + " " + build.taskId + ": " + traceName + " trace of " + (Math.Round(radius * 20) / 10).ToString() + " m hit at " + (Math.Round(along * 10) / 10).ToString() + " m; class=" + className + " prefab=" + prefab + " map_loaded=" + loaded + " scene_static=" + sceneStatic + ".", LogLevel.NORMAL);
  }

  static bool Blocking(notnull IEntity entity)
  {
    if (SCR_ChimeraCharacter.Cast(entity)) return false;
    Tree tree = Tree.Cast(entity);
    if (!tree) return true;
    TreeClass treeClass = TreeClass.Cast(tree.GetPrefabData());
    return !treeClass || !treeClass.m_bDestructibleByHand;
  }

  static float ProtectionRadius(ResourceName prefab)
  {
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return 0;
    IEntitySource source = SCR_BaseContainerTools.FindEntitySource(resource);
    if (!source) return 0;
    IEntityComponentSource component = SCR_CampaignBuildingCompositionComponentClass.GetCampaignBuildingCompositionSource(source);
    if (!component) return 0;
    return SCR_CampaignBuildingCompositionComponentClass.GetProtectionRadius(component);
  }

  // Real progress only (a stage advance, a new closest approach, a build
  // value gain): restarts since_progress_s and the no-progress bound.
  void Progress(StavkaHqBuild build)
  {
    build.lastProgressAt = Now();
    build.noProgressFor = 0;
  }

  // A build that cannot advance: logged once per reason; past STALL_SECONDS
  // the task is given up (bar, back off, cancel or stop) instead of waiting
  // for ever.
  void Block(StavkaHqBuild build, string why)
  {
    if (build.blocked != why)
    {
      build.blocked = why;
      build.blockedSince = Now();
      Print("[Stavka] build " + faction + ": " + build.taskId + " waits (" + build.stage + ": " + why + ").", LogLevel.NORMAL);
      return;
    }
    if (Now() - build.blockedSince >= STALL_SECONDS) Unserviceable(build, "stalled_" + why);
  }

  // Logged once per pause; the stall clock does not run while paused.
  void Paused(StavkaHqBuild build)
  {
    if (build.blocked == "not_in_control")
    {
      if (Now() - build.pausedSince >= LAPSE_SECONDS && !StavkaHqSquads.Lent(faction)) LapseRelease(build);
      return;
    }
    build.blocked = "not_in_control";
    build.blockedSince = -1;
    build.pausedSince = Now();
    Print("[Stavka] build " + faction + ": " + build.taskId + " paused; the commander seat is not Stavka's right now.", LogLevel.NORMAL);
  }

  // The seat stayed away past LAPSE_SECONDS with no seat event, and is not only
  // lent (StavkaHqSquads.Lent): the crew and lease go back; a placed layout and
  // its task stay for anyone until the seat is back (TakeBack); an unplaced task
  // is then cancelled through the game.
  void LapseRelease(StavkaHqBuild build)
  {
    if (build.done) return;
    if (build.placeAttempted) build.takeBack = true;
    else build.cancelPending = true;
    Finish(build, "released", "the commander seat was not Stavka's for " + LAPSE_SECONDS.ToString() + " s");
  }

  void Unblock(StavkaHqBuild build)
  {
    build.pausedSince = -1;
    if (build.blocked.IsEmpty()) return;
    build.blocked = "";
    build.blockedSince = -1;
  }

  bool Place(StavkaHqBuild build)
  {
    SCR_CampaignBuildingProviderComponent provider;
    string refusal = PlacementRefusal(build, provider);
    if (refusal.IsEmpty())
    {
      string lost;
      bool usable = s_Source && s_Source.Usable(build.truck, lost);
      if (!s_Source) lost = "no_truck_source";
      if (!usable && lost.IsEmpty()) lost = "truck_unusable";
      if (!usable)
      {
        Unserviceable(build, lost);
        return false;
      }
    }
    // The seat between two polls is not Stavka's: wait this tick, no stall
    // counted (the seat change, when it lands, stops or resumes).
    if (refusal == "not_in_control") { Paused(build); return false; }
    // The task ended or is no longer this faction's: stop on it, never
    // cancel a task that is not Stavka's to cancel.
    if (refusal == "task_ended" || refusal == "task_not_ours")
    {
      Finish(build, "released", "the Establish task is no longer this faction's live task (" + refusal + ") before placement");
      return false;
    }
    if (!refusal.IsEmpty())
    {
      Block(build, refusal);
      return false;
    }
    if (placementDisabled) { Block(build, "placement_disabled"); return false; }
    SCR_CampaignBuildingManagerComponent manager = Manager();
    Resource resource = Resource.Load(HqPrefab());
    if (!manager || !resource || !resource.IsValid()) { Block(build, "no_building_manager"); return false; }
    // Someone else's placement is between its provider and its spawn: never
    // overwrite it.
    if (manager.GetTemporaryProvider()) { Block(build, "temporary_provider_busy"); return false; }
    Bases(build.basesBefore);
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    Math3D.MatrixIdentity4(parameters.Transform);
    parameters.Transform[3] = build.placePos;
    SCR_TerrainHelper.SnapAndOrientToTerrain(parameters.Transform, GetGame().GetWorld(), true);
    // One attempt, ever: whatever happens next, this build never spawns again.
    build.placeAttempted = true;
    build.placedAt = Now();
    build.stage = "building";
    build.payment = "pending";
    Progress(build);
    Unblock(build);
    // As SCR_CampaignBuildingPlacingEditorComponent.CreateEntityServer: the
    // layout instead of the building, services offline until it is built,
    // and the provider named the way OnBeforeEntityCreatedServer names it, so
    // the game's budget hook charges the composition's cost to it as the
    // composition registers.
    SCR_EditorLinkComponent.IgnoreSpawning(true);
    SCR_ServicePointComponent.SpawnAsOffline(true);
    manager.SetTemporaryProvider(provider.GetOwner());
    s_Charging = build;
    IEntity composition = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters);
    s_Charging = null;
    // Never left for someone else's placement to be charged to this truck.
    if (manager.GetTemporaryProvider() == provider.GetOwner()) manager.SetTemporaryProvider(null);
    SCR_ServicePointComponent.SpawnAsOffline(false);
    SCR_EditorLinkComponent.IgnoreSpawning(false);
    SCR_CampaignBuildingCompositionComponent placed;
    SCR_EditableEntityComponent editable;
    if (composition)
    {
      placed = SCR_CampaignBuildingCompositionComponent.Cast(composition.FindComponent(SCR_CampaignBuildingCompositionComponent));
      editable = SCR_EditableEntityComponent.Cast(composition.FindComponent(SCR_EditableEntityComponent));
    }
    if (!composition || !placed || !editable)
    {
      // Kept so a later charge to whatever spawned is still witnessed.
      build.composition = composition;
      if (build.charges > 0 || Math.AbsFloat(build.charged) > 0.5) FailClosed(build, "charged_without_layout");
      // Something spawned but is not the composition: it exists and could
      // still be charged, so it is never a clean refusal.
      else if (composition) FailClosed(build, "spawned_not_a_composition");
      else
      {
        // Nothing spawned and nothing charged: a clean refusal, not a pending charge.
        build.payment = "none";
        Unserviceable(build, "no_layout_spawned");
      }
      return false;
    }
    build.composition = composition;
    if (build.chargedRoot && build.chargedRoot != composition)
    {
      FailClosed(build, "charge_on_other_entity");
      return false;
    }
    // The provider owns the composition, as the editor's SetProviderAndBuilder sets it.
    placed.SetProviderEntity(provider.GetOwner());
    if (!s_Placed) s_Placed = new map<IEntity, string>();
    s_Placed.Set(composition, faction);
    CheckPayment(build);
    if (build.done) return false;
    // The editor raises GetOnEntitySpawnedByProvider after a player's
    // placement; no editor ran here. Only this build's own Establish task is
    // told, through the game's own handler (distance and SERVICE_HQ checks
    // unchanged); no other listener hears an AI placement.
    int prefabId = manager.GetCompositionId(HqPrefab());
    SCR_EstablishBaseTaskEntity establish = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false));
    if (establish) build.hqRecorded = establish.StavkaPlacedHq(prefabId, editable, provider);
    if (!build.hqRecorded) Print("[Stavka] build " + faction + ": the game's Establish task " + build.taskId + " did not take the layout as its HQ.", LogLevel.WARNING);
    Print("[Stavka] build " + faction + ": HQ layout placed for " + build.taskId + " at grid " + SCR_MapEntity.GetGridLabel(build.placePos) + " from the truck provider; payment " + build.payment + " (" + Math.Round(build.charged).ToString() + " of " + build.suppliesRequired.ToString() + " charged by the game's budget hook).", LogLevel.NORMAL);
    return true;
  }

  // The build a budget event of the game belongs to: the one being spawned
  // right now, or the one whose composition (or a child of it) changed.
  static StavkaHqBuild ChargeFor(SCR_EditableEntityComponent entity)
  {
    if (!entity) return null;
    IEntity root = SCR_EntityHelper.GetMainParent(entity.GetOwner(), true);
    if (s_Charging)
    {
      if (!s_Charging.chargedRoot) s_Charging.chargedRoot = root;
      else if (root != s_Charging.chargedRoot) s_Charging.rootMismatch = true;
      return s_Charging;
    }
    if (!s_Live || !root) return null;
    // Finished builds too: a later charge to a Stavka layout must be seen.
    foreach (string key, StavkaHqConstruction live : s_Live)
    {
      foreach (StavkaHqBuild build : live.builds)
      {
        if (build.composition == root) return build;
      }
    }
    return null;
  }

  // The pool the build's truck pays from, read around the game's own hook.
  static SCR_ResourceConsumer ChargePool(StavkaHqBuild build)
  {
    if (!build) return null;
    if (!build.payPool && build.truck) build.payPool = Pool(Provider(build.truck));
    return build.payPool;
  }

  // Called from inside the game's budget hook: records only, never finishes,
  // returns or deletes anything there. A charge after the payment was
  // verified (or after the build ended) is unexpected: the run is marked
  // invalid and Tick ends any open build outside the hook.
  static void RecordCharge(StavkaHqBuild build, float before, float after)
  {
    float taken = before - after;
    if (Math.AbsFloat(taken) <= 0.001) return;
    build.charges++;
    build.charged += taken;
    if (build.payment != "paid" && !build.done) return;
    StavkaHqConstruction live = ForFaction(build.faction);
    live.MarkInvalid(build, "further_charge_" + Math.Round(taken).ToString());
  }

  // Own bases now, to tell a base the game made for this HQ from the rest.
  void Bases(notnull array<SCR_CampaignMilitaryBaseComponent> into)
  {
    into.Clear();
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return;
    campaign.GetBaseManager().GetBases(into);
  }

  // Positive evidence that the game built this HQ: a base of the faction,
  // initialized, within the establish radius of the HQ point, that did not
  // exist at placement.
  SCR_CampaignMilitaryBaseComponent NewBase(StavkaHqBuild build)
  {
    SCR_CampaignFaction own = OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    if (!own || !handler) return null;
    array<SCR_CampaignMilitaryBaseComponent> now = {};
    Bases(now);
    foreach (SCR_CampaignMilitaryBaseComponent base : now)
    {
      if (!base || build.basesBefore.Contains(base)) continue;
      if (!base.IsInitialized() || base.GetCampaignFaction() != own) continue;
      if (vector.DistanceXZ(base.GetOwner().GetOrigin(), build.placePos) > handler.GetBaseEstablishingRadius()) continue;
      return base;
    }
    return null;
  }

  // Unknown or partial charge: Stavka never touches this layout again, places
  // nothing more for this faction this match, and says the run cannot prove
  // a victory. The layout stays as the game left it (deleting it would run
  // the game's refund on a charge never verified).
  void FailClosed(StavkaHqBuild build, string why)
  {
    MarkInvalid(build, why);
    Close(build, "unserviceable", "unverified charge: " + why);
  }

  // Once per build: no further placement for this faction this match, the
  // layout left alone, and the marker the run checks for.
  void MarkInvalid(StavkaHqBuild build, string why)
  {
    if (build.invalid) return;
    build.invalid = true;
    placementDisabled = true;
    disabledWhy = why;
    if (build.payment != "paid") build.payment = "unpaid";
    else build.payment = "overcharged";
    Print("[Stavka] build " + faction + ": HQ layout for " + build.taskId + " at grid " + SCR_MapEntity.GetGridLabel(build.placePos) + " has no verified charge (" + why + "; " + build.charges.ToString() + " charge(s), " + Math.Round(build.charged).ToString() + " taken, catalog " + build.suppliesRequired.ToString() + "). Stavka places nothing more for " + faction + " this match and leaves the layout alone; players could still finish it. RUN INVALID FOR VICTORY PROOF.", LogLevel.ERROR);
  }

  // ---------------------------------------------------------------------
  // Work

  static bool Alive(SCR_ChimeraCharacter character)
  {
    if (!character) return false;
    CharacterControllerComponent controller = character.GetCharacterController();
    return controller && controller.GetLifeState() != ECharacterLifeState.DEAD;
  }

  // Fit to do the work: alive and conscious (not incapacitated).
  static bool Able(SCR_ChimeraCharacter character)
  {
    if (!character) return false;
    CharacterControllerComponent controller = character.GetCharacterController();
    return controller && controller.GetLifeState() == ECharacterLifeState.ALIVE;
  }

  static bool PlayerControlled(IEntity character)
  {
    PlayerManager players = GetGame().GetPlayerManager();
    return players && players.GetPlayerIdFromControlledEntity(character) != 0;
  }

  // "" while work may go on: the game's Establish task Stavka made is still
  // live and this faction's, and the lease is construction's for this group.
  // "" while the build's task is the same live Establish task of this
  // faction that Stavka made, with no terminal state seen.
  string TaskRefusal(StavkaHqBuild build)
  {
    SCR_EstablishBaseTaskEntity task = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false));
    if (!task || task.GetTaskID() != build.taskId || build.endState != -1 || !Live(task)) return "task_ended";
    if (!task.GetOwnerFactionKeys() || !task.GetOwnerFactionKeys().Contains(faction)) return "task_not_ours";
    return "";
  }

  string WorkRefusal(StavkaHqBuild build)
  {
    string taskRefusal = TaskRefusal(build);
    if (!taskRefusal.IsEmpty()) return "task_ended";
    if (!build.leaseHeld || !build.crew) return "no_lease";
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
    if (!squads || squads.Lessee(build.squadId) != LESSEE) return "not_lessee";
    if (squads.LeasedGroup(build.squadId) != build.crew) return "other_group";
    return "";
  }

  static SCR_CampaignBuildingLayoutComponent Layout(IEntity composition)
  {
    if (!composition) return null;
    SCR_CampaignBuildingCompositionComponent placed = SCR_CampaignBuildingCompositionComponent.Cast(composition.FindComponent(SCR_CampaignBuildingCompositionComponent));
    if (!placed) return null;
    return placed.GetCompositionLayout();
  }

  // The live layout's "userAction" context and the stock build action in
  // it; false (with why) if either cannot be established: no labour then.
  static bool BuildContext(SCR_CampaignBuildingLayoutComponent layout, out SCR_CampaignBuildingBuildUserAction action, out vector position, out float radius, out string why)
  {
    why = "";
    if (!layout) { why = "no_layout"; return false; }
    ActionsManagerComponent actions = ActionsManagerComponent.Cast(layout.GetOwner().FindComponent(ActionsManagerComponent));
    if (!actions) { why = "no_actions_manager"; return false; }
    UserActionContext context = actions.GetContext("userAction");
    if (!context) { why = "no_user_action_context"; return false; }
    array<BaseUserAction> list = {};
    context.GetActionsList(list);
    foreach (BaseUserAction candidate : list)
    {
      action = SCR_CampaignBuildingBuildUserAction.Cast(candidate);
      if (action) break;
    }
    if (!action) { why = "no_build_action_in_context"; return false; }
    if (context.IsCapsule()) { why = "capsule_context"; return false; }
    radius = context.GetRadius();
    if (radius <= 0) { why = "no_context_radius"; return false; }
    vector world[4];
    if (!context.GetTransformationWorld(world)) { why = "no_context_transform"; return false; }
    position = world[3];
    return true;
  }

  // The "userAction" radius of the stock layout prefab, read from its
  // source (inheritance resolved), and whether that context holds the stock
  // build action; false with why if it cannot be read or is not the
  // verified value.
  static bool StockContext(out float radius, out string why)
  {
    radius = 0;
    Resource resource = Resource.Load(STOCK_LAYOUT);
    if (!resource || !resource.IsValid()) { why = "no_stock_layout"; return false; }
    IEntityComponentSource actions = SCR_BaseContainerTools.FindComponentSource(resource, ActionsManagerComponent);
    if (!actions) { why = "no_stock_actions_manager"; return false; }
    BaseContainerList contexts = actions.GetObjectArray("ActionContexts");
    if (!contexts) { why = "no_stock_contexts"; return false; }
    bool found;
    for (int i = 0; i < contexts.Count(); i++)
    {
      BaseContainer context = contexts.Get(i);
      string name;
      if (!context || !context.Get("ContextName", name) || name != "userAction") continue;
      if (!context.Get("Radius", radius)) { why = "no_stock_radius"; return false; }
      found = true;
      break;
    }
    if (!found) { why = "no_stock_user_action_context"; return false; }
    BaseContainerList additional = actions.GetObjectArray("additionalActions");
    bool hasBuild;
    if (additional)
    {
      for (int j = 0; j < additional.Count(); j++)
      {
        BaseContainer entry = additional.Get(j);
        if (entry && entry.GetClassName() == "SCR_CampaignBuildingBuildUserAction") hasBuild = true;
      }
    }
    if (!hasBuild) { why = "no_stock_build_action"; return false; }
    if (Math.AbsFloat(radius - STOCK_CONTEXT_RADIUS) > CONTEXT_TOLERANCE) { why = "stock_radius_" + radius.ToString(); return false; }
    why = "";
    return true;
  }

  // A navigable spot to work from: on the truck side of `centre`, between
  // WORK_CLEAR and radius - WORK_MARGIN of it (3D), on the crew's navmesh
  // within 1 m of the point asked, with clear ground around it. Tries the
  // truck's bearing, then angles either side all the way round; never a spot
  // the crew already failed to get to.
  bool WorkSpot(StavkaHqBuild build, vector centre, float radius, vector truckAt, out vector spot, out string note)
  {
    note = "no_spot";
    BaseWorld world = GetGame().GetWorld();
    if (!world || !build.crew) return false;
    float far = radius - WORK_MARGIN;
    if (far < WORK_CLEAR) { note = "radius_too_small"; return false; }
    vector toward = truckAt - centre;
    toward[1] = 0;
    if (toward.Length() < 0.1) toward = "1 0 0";
    toward.Normalize();
    float base = Math.Atan2(toward[2], toward[0]);
    array<float> angles = {0, 20, -20, 40, -40, 60, -60, 80, -80, 100, -100, 120, -120, 140, -140, 160, -160, 180};
    array<float> distances = {};
    distances.Insert((WORK_CLEAR + far) * 0.5);
    distances.Insert(WORK_CLEAR + 0.1);
    distances.Insert(far - 0.1);
    foreach (float angle : angles)
    {
      float turn = base + angle * Math.DEG2RAD;
      foreach (float distance : distances)
      {
        vector asked = centre + Vector(Math.Cos(turn) * distance, 0, Math.Sin(turn) * distance);
        asked[1] = world.GetSurfaceY(asked[0], asked[2]);
        string snapNote;
        vector snapped = StavkaHqSquads.NavPoint(build.crew, asked, "0.5 3 0.5", snapNote);
        if (snapNote != "on navmesh") { note = snapNote; continue; }
        if (vector.DistanceXZ(snapped, asked) > 0.5) { note = "snap_far"; continue; }
        if (vector.Distance(snapped, centre) > far) { note = "spot_out_of_reach"; continue; }
        if (vector.DistanceXZ(snapped, centre) < WORK_CLEAR) { note = "spot_too_close"; continue; }
        if (Tried(build, snapped)) { note = "spot_tried"; continue; }
        if (Taken(build, snapped)) { note = "spot_taken"; continue; }
        if (!SpotClear(snapped)) { note = "spot_obstructed"; continue; }
        spot = snapped;
        note = "angle " + angle.ToString() + ", " + Math.Round(distance * 10).ToString() + " dm";
        return true;
      }
    }
    return false;
  }

  static bool Tried(StavkaHqBuild build, vector position)
  {
    foreach (vector tried : build.triedSpots) if (vector.DistanceXZ(tried, position) < SPOT_METRES) return true;
    return false;
  }

  // The crew's work spot, or the place of one of its soldiers.
  static bool Taken(StavkaHqBuild build, vector position)
  {
    if (build.workPosLive && vector.DistanceXZ(build.workPos, position) < SPOT_METRES) return true;
    foreach (IEntity soldier, vector place : build.places) if (vector.DistanceXZ(place, position) < SPOT_METRES) return true;
    return false;
  }

  // Another spot to work from, the nearest side to the crew first. With every
  // one tried they are all open again.
  void OtherSpot(StavkaHqBuild build, vector contextPos, float contextRadius)
  {
    build.triedSpots.Insert(build.workPos);
    vector crewAt = build.workPos;
    float nearest = -1;
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character)) continue;
      float distance = vector.Distance(character.GetOrigin(), contextPos);
      if (nearest >= 0 && distance >= nearest) continue;
      nearest = distance;
      crewAt = character.GetOrigin();
    }
    vector spot;
    string note;
    bool found = WorkSpot(build, contextPos, contextRadius, crewAt, spot, note);
    if (!found)
    {
      build.triedSpots.Clear();
      found = WorkSpot(build, contextPos, contextRadius, crewAt, spot, note);
    }
    if (!found) return;
    build.workPos = spot;
    Print("[Stavka] build " + faction + ": nobody got to the work spot of " + build.taskId + "; the crew tries another (" + note + ", " + build.triedSpots.Count().ToString() + " tried).", LogLevel.NORMAL);
  }

  // Clear ground for a soldier at `position`: two crossing traces through
  // a cylinder WORK_SPOT_CLEAR wide either side, just above the ground.
  bool SpotClear(vector position)
  {
    BaseWorld world = GetGame().GetWorld();
    position[1] = world.GetSurfaceY(position[0], position[2]) + 0.5;
    array<vector> directions = { Vector(WORK_SPOT_CLEAR, 0.5, WORK_SPOT_CLEAR), Vector(WORK_SPOT_CLEAR, 0.5, -WORK_SPOT_CLEAR) };
    foreach (vector direction : directions)
    {
      TraceParam trace = new TraceParam();
      trace.Flags = TraceFlags.ENTS;
      trace.Start = position + direction;
      trace.End = position - direction;
      if (world.TraceMove(trace, Blocking) < 1) return false;
    }
    return true;
  }

  // Is this soldier running from a danger (the stock layout's unsafe-area
  // event past half built, among others)? No labour while so.
  static bool Fleeing(AIAgent agent)
  {
    return Flight(agent) != null;
  }

  static SCR_AIMoveFromDangerBehavior Flight(AIAgent agent)
  {
    if (!agent) return null;
    SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
    if (!utility) return null;
    return SCR_AIMoveFromDangerBehavior.Cast(utility.GetCurrentAction());
  }

  // The game ends such a run itself after ten seconds. Now and then it does
  // not: the soldier stands still in it for good and takes no order. The crew
  // then never returns to the layout, and a truck it drives may not move.
  // So it is ended here the game's way. True when that was done.
  static bool EndFlight(notnull map<IEntity, SCR_AIMoveFromDangerBehavior> flights, notnull map<IEntity, float> since, AIAgent agent, IEntity soldier)
  {
    SCR_AIMoveFromDangerBehavior flight = Flight(agent);
    if (flights.Get(soldier) != flight)
    {
      flights.Set(soldier, flight);
      since.Set(soldier, StavkaHqSquads.Now());
      return false;
    }
    if (!flight || StavkaHqSquads.Now() - since.Get(soldier) < FLIGHT_SECONDS) return false;
    flights.Remove(soldier);
    flight.Fail();
    return true;
  }

  // The construction value of the building tool a soldier carries, else 0.
  static int ToolValue(SCR_ChimeraCharacter character)
  {
    string where;
    SCR_CampaignBuildingGadgetToolComponent component = Tool(character, where);
    if (!component) return 0;
    return component.GetToolConstructionValue();
  }

  // DISCLOSED ADAPTATION: the stock action needs the tool in hand (the
  // player's held-gadget animation); an AI job only checks that the soldier
  // really carries one, and does not equip it or play the animation. The
  // tool's value, the action duration and the reach stay the game's.
  // The building tool the soldier really carries: the gadget manager's
  // first, else one anywhere in the inventory. where: "gadget",
  // "inventory" or "none".
  static SCR_CampaignBuildingGadgetToolComponent Tool(SCR_ChimeraCharacter character, out string where)
  {
    where = "none";
    if (!character) return null;
    SCR_GadgetManagerComponent gadgets = SCR_GadgetManagerComponent.GetGadgetManager(character);
    if (gadgets)
    {
      IEntity gadget = gadgets.GetGadgetByType(EGadgetType.BUILDING_TOOL);
      if (gadget)
      {
        SCR_CampaignBuildingGadgetToolComponent held = SCR_CampaignBuildingGadgetToolComponent.Cast(gadget.FindComponent(SCR_CampaignBuildingGadgetToolComponent));
        if (held) { where = "gadget"; return held; }
      }
    }
    SCR_InventoryStorageManagerComponent inventory = SCR_InventoryStorageManagerComponent.Cast(character.FindComponent(SCR_InventoryStorageManagerComponent));
    if (!inventory) return null;
    array<IEntity> items = {};
    inventory.FindItemsWithComponents(items, {SCR_CampaignBuildingGadgetToolComponent}, EStoragePurpose.PURPOSE_ANY);
    foreach (IEntity item : items)
    {
      SCR_CampaignBuildingGadgetToolComponent found = SCR_CampaignBuildingGadgetToolComponent.Cast(item.FindComponent(SCR_CampaignBuildingGadgetToolComponent));
      if (found) { where = "inventory"; return found; }
    }
    return null;
  }

  // The stock action's qualified personnel (SCR_CampaignBuildingBuildUserAction
  // GetQualifiedRoles / GetQualifiedLabels): engineers and sappers work twice as fast.
  static bool Qualified(SCR_ChimeraCharacter character)
  {
    return character.HasRole({SCR_EGroupRole.ENGINEER}) || character.HasLabel({EEditableEntityLabel.ROLE_SAPPER});
  }

  void Work(StavkaHqBuild build, float elapsed)
  {
    // No labour, and no success, before the game's own charge is verified.
    if (build.payment != "paid")
    {
      CheckPayment(build);
      if (build.done || build.payment != "paid") { if (!build.done) Block(build, "payment_pending"); return; }
      Progress(build);
    }
    // A base the game made is a physical observation, not completion.
    SCR_CampaignMilitaryBaseComponent base = NewBase(build);
    if (base && !build.madeBase)
    {
      build.madeBase = base;
      build.baseSeenAt = Now();
      Progress(build);
      Print("[Stavka] build " + faction + ": the game made base " + base.GetBaseName() + " (radio " + base.GetRadioRange().ToString() + " m) near the HQ point for " + build.taskId + "; waiting for the game's own task end.", LogLevel.NORMAL);
    }
    // The game ended its task (observed state, or the task gone): no more
    // labour; how it ended decides the outcome.
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false);
    if (build.endState != -1 || !Live(task)) { build.contributors = 0; Conclude(build); return; }
    if (build.madeBase)
    {
      build.contributors = 0;
      if (Now() - build.baseSeenAt >= CONFIRM_SECONDS) Close(build, "base_unconfirmed", "a base exists but the game did not end its Establish task within " + CONFIRM_SECONDS.ToString() + " s");
      else Block(build, "awaiting_task_end");
      return;
    }
    if (!build.composition) { Unserviceable(build, "the HQ layout is gone and the game made no base; its " + Math.Round(build.paid).ToString() + " supplies are lost"); return; }
    SCR_CampaignBuildingCompositionComponent placed = SCR_CampaignBuildingCompositionComponent.Cast(build.composition.FindComponent(SCR_CampaignBuildingCompositionComponent));
    if (placed && placed.IsCompositionSpawned())
    {
      build.contributors = 0;
      if (build.blocked != "awaiting_base") Progress(build);
      Block(build, "awaiting_base");
      return;
    }
    SCR_CampaignBuildingLayoutComponent layout = Layout(build.composition);
    if (!layout) { Block(build, "no_layout"); return; }
    // Before any further order or labour: the same live Establish task of
    // this faction, and the lease still construction's for this group. The
    // game cancelling or failing its task (a player commander, a base built
    // too close) ends Stavka's work; the layout stays as the game left it.
    string ended = WorkRefusal(build);
    if (!ended.IsEmpty())
    {
      build.contributors = 0;
      if (ended == "task_ended") Finish(build, "cancelled", "the game ended its Establish task after placement; the layout stays");
      else NextCrew(build, "the lease is no longer construction's (" + ended + ")");
      return;
    }
    // No order and no build value while the live seat is not Stavka's.
    if (!SeatInControl()) { build.contributors = 0; Paused(build); return; }
    // The live build context; without it, no orders and no labour.
    SCR_CampaignBuildingBuildUserAction action;
    vector contextPos;
    float contextRadius;
    string contextWhy;
    bool contextRead = BuildContext(layout, action, contextPos, contextRadius, contextWhy);
    if (contextRead && !build.workPosLive)
    {
      // Layout identity and live geometry, once, before any order or labour.
      if (layout.GetOwner().GetPrefabData().GetPrefabName() != STOCK_LAYOUT) { contextRead = false; contextWhy = "layout_not_stock"; }
      else if (Math.AbsFloat(contextRadius - STOCK_CONTEXT_RADIUS) > CONTEXT_TOLERANCE) { contextRead = false; contextWhy = "radius_mismatch"; }
      else if (vector.DistanceXZ(contextPos, layout.GetOwner().GetOrigin()) > CONTEXT_OFFSET_LIMIT) { contextRead = false; contextWhy = "context_offset"; }
    }
    if (!contextRead)
    {
      build.contributors = 0;
      LiveMismatch(build, layout, contextWhy);
      return;
    }
    build.contextPos = contextPos;
    build.contextRadius = contextRadius;
    if (!build.workPosLive)
    {
      // Revalidate the pre-spend spot against the live context, once.
      string spotNote = "kept";
      if (!build.workPosSet || vector.Distance(build.workPos, contextPos) > contextRadius - WORK_MARGIN || vector.DistanceXZ(build.workPos, contextPos) < WORK_CLEAR)
      {
        vector truckNow = build.placePos;
        if (build.truck) truckNow = build.truck.GetOrigin();
        vector liveSpot;
        if (!WorkSpot(build, contextPos, contextRadius, truckNow, liveSpot, spotNote))
        {
          // Not a wrong layout, and maybe only navmesh not streamed in yet.
          build.contributors = 0;
          Block(build, "no_work_position");
          return;
        }
        build.workPos = liveSpot;
        build.workPosSet = true;
        spotNote = "re-chosen, " + spotNote;
      }
      build.workPosLive = true;
      Measure(build, layout, action, spotNote);
    }
    float duration = Math.AbsFloat(action.GetActionDuration());
    if (duration <= 0) { Block(build, "no_action_duration"); return; }
    if (!build.crew || !build.leaseHeld) { build.contributors = 0; Block(build, "no_crew"); return; }
    // Someone else (a player commander, the game) gave this group orders:
    // construction does not work through them, it waits.
    if (ForeignOrders(build, build.crew))
    {
      build.contributors = 0;
      Block(build, "other_orders");
      return;
    }
    if (!build.moved)
    {
      if (!build.gotOut && StavkaHqSquads.Riding(build.crew)) build.gotOut = GetOut(build);
      else if (OwnWaypointsLeft(build) == 0) build.moved = Approach(build);
      else if (Now() - build.gettingOutAt >= GET_OUT_SECONDS) HelpOut(build);
      if (build.moved) Print("[Stavka] build " + faction + ": crew sent to the HQ layout for " + build.taskId + "; action duration " + duration.ToString() + " s, build value " + layout.GetToBuildValue().ToString() + ".", LogLevel.NORMAL);
    }
    IEntity site = layout.GetOwner();
    float now = Now();
    // Time counts only between two consecutive labour ticks a normal tick
    // apart: never time before arrival, while paused or blocked, or across
    // a gap with no ticks (no control, no negotiated seat).
    bool continuous = build.labourTick == tickCount - 1 && elapsed <= TICK_SECONDS * 2;
    build.labourTick = tickCount;
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    int present;
    int able;
    int fleeing;
    float nearest = -1;
    ref map<IEntity, bool> nowPresent = new map<IEntity, bool>();
    int index;
    foreach (AIAgent agent : agents)
    {
      index++;
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      // Only conscious AI soldiers on their feet work; never one a player controls.
      if (!Able(character) || PlayerControlled(character)) continue;
      able++;
      // The stock reach: true 3D distance to the action context, within its radius.
      float distance = vector.Distance(character.GetOrigin(), contextPos);
      if (nearest < 0 || distance < nearest) nearest = distance;
      if (Fleeing(agent))
      {
        fleeing++;
        if (EndFlight(build.flights, build.flightSince, agent, character)) Print("[Stavka] build " + faction + ": m" + index.ToString() + " of the crew for " + build.taskId + " hung in one run from danger for " + FLIGHT_SECONDS.ToString() + " s (the game's own limit is 10 s); that run is ended.", LogLevel.WARNING);
        continue;
      }
      if (character.IsInVehicle() || distance > contextRadius) continue;
      int toolValue = ToolValue(character);
      if (toolValue <= 0) continue;
      present++;
      nowPresent.Set(character, true);
      // Arrival tick: present from now on, no time credited for it.
      if (!continuous || !build.wasPresent.Contains(character)) { build.progress.Set(character, 0); continue; }
      float factor = 1;
      if (Qualified(character)) factor = 2;
      float done = build.progress.Get(character) + elapsed * factor;
      bool finished;
      while (done >= duration)
      {
        done -= duration;
        if (distance > contextRadius) build.actionsBeyond++;
        if (distance > build.maxActionDistance) build.maxActionDistance = distance;
        layout.AddBuildingValue(toolValue);
        build.actions++;
        // Per-action evidence (no personal data: the member's index only).
        Print("[Stavka] build " + faction + ": action " + build.actions.ToString() + " for " + build.taskId + " by m" + index.ToString() + ": dist_m=" + (Math.Round(distance * 10) / 10).ToString() + " allowed_m=" + contextRadius.ToString() + " tool=" + toolValue.ToString() + " factor=" + factor.ToString() + " member=1 able=1 on_foot=1 fleeing=0.", LogLevel.NORMAL);
        // The last action may spawn the composition there and then, and the
        // layout with it: no further call or read on it.
        if (LayoutGone(build)) { finished = true; break; }
      }
      if (finished)
      {
        build.contributors = present;
        Progress(build);
        Print("[Stavka] build " + faction + ": the last build action for " + build.taskId + " completed the layout; " + build.actions.ToString() + " actions by AI.", LogLevel.NORMAL);
        return;
      }
      build.progress.Set(character, done);
    }
    // Whoever left loses their partial action.
    foreach (IEntity left, bool wasThere : build.wasPresent)
    {
      if (!nowPresent.Contains(left)) build.progress.Remove(left);
    }
    build.wasPresent = nowPresent;
    // Real progress: build value up, or a new closest approach.
    float buildValue = layout.GetCurrentBuildValue();
    bool progressed;
    if (build.lastBuildValue >= 0 && buildValue > build.lastBuildValue)
    {
      progressed = true;
      build.crewsFailed = 0;
      build.gained = true;
    }
    build.lastBuildValue = buildValue;
    if (nearest >= 0 && (build.bestDistance < 0 || nearest <= build.bestDistance - PROGRESS_METRES))
    {
      if (build.bestDistance >= 0) progressed = true;
      build.bestDistance = nearest;
    }
    if (progressed) Progress(build);
    if (present != build.contributors) Print("[Stavka] build " + faction + ": " + present.ToString() + " soldier(s) working on " + build.taskId + "; build " + Math.Round(buildValue).ToString() + "/" + layout.GetToBuildValue().ToString() + ".", LogLevel.NORMAL);
    build.contributors = present;
    if (build.moved) Join(build, contextPos, contextRadius, agents);
    // Return to the site: only when nobody is working, construction's own
    // waypoints are all done, and there was no real progress for
    // REAPPROACH_SECONDS; one Move to the layout, bounded and spaced, so it
    // never disturbs a soldier at work. Only here, so only in control and
    // with no foreign orders.
    // Past half (the stock layout's unsafe-area event sends AI away on each
    // action) also right after real progress since the last return, and never
    // while one is still running from the danger. Both share the cap and
    // spacing; a return is never progress.
    bool pastHalf = buildValue > layout.GetToBuildValue() * 0.5;
    bool due = now - build.lastProgressAt >= REAPPROACH_SECONDS;
    if (pastHalf) due = fleeing == 0 && (due || buildValue > build.lastReturnValue);
    if (due && present == 0 && able > 0 && OwnWaypointsLeft(build) == 0 && build.reapproaches < REAPPROACH_LIMIT && (build.reapproachAt < 0 || now - build.reapproachAt >= REAPPROACH_SECONDS))
    {
      // The last move ended and nobody ever worked from that spot: the crew
      // cannot get to it, so it goes to another one.
      if (build.actionsAtOrder == build.actions) OtherSpot(build, contextPos, contextRadius);
      if (Approach(build))
      {
        build.reapproaches++;
        build.reapproachAt = now;
        if (pastHalf) build.lastReturnValue = buildValue;
        Print("[Stavka] build " + faction + ": crew back to the HQ layout for " + build.taskId + " (" + build.reapproaches.ToString() + "/" + REAPPROACH_LIMIT.ToString() + "); " + present.ToString() + " of " + able.ToString() + " able at work.", LogLevel.NORMAL);
      }
    }
    if (present > 0) Unblock(build);
    else
    {
      Block(build, "no_one_working");
      if (build.done || build.relief) return;
      // Walking in is not a stall: the stall clock restarts on real progress.
      if (progressed) build.blockedSince = now;
      Diagnose(build, site, contextPos, contextRadius);
    }
  }

  // The game ended this build's task; no worker orders or labour from here.
  // Only an observed COMPLETED, a base the game made, and the task having
  // held the layout as its HQ is a built HQ. COMPLETED before the base is
  // registered (stock event order) is watched read-only for up to
  // CONFIRM_SECONDS. FAILED or CANCELLED end as the game's cancel; anything
  // else with a base is unconfirmed.
  void Conclude(StavkaHqBuild build)
  {
    if (!build.madeBase)
    {
      SCR_CampaignMilitaryBaseComponent base = NewBase(build);
      if (base) { build.madeBase = base; build.baseSeenAt = Now(); }
    }
    if (build.endState == SCR_ETaskState.COMPLETED)
    {
      if (build.madeBase && build.hqRecorded) { Finish(build, "placed_built", "the game completed its Establish task and made base " + build.madeBase.GetBaseName()); return; }
      if (build.madeBase) { Finish(build, "base_unconfirmed", "the game completed its Establish task, but its task never held this layout as its HQ"); return; }
      if (Now() - build.endStateAt < CONFIRM_SECONDS) { Block(build, "awaiting_base"); return; }
      Finish(build, "base_unconfirmed", "the game completed its Establish task but no new base was seen within " + CONFIRM_SECONDS.ToString() + " s");
      return;
    }
    if (build.endState == SCR_ETaskState.FAILED || build.endState == SCR_ETaskState.CANCELLED)
    {
      Finish(build, "cancelled", "the game set " + typename.EnumToString(SCR_ETaskState, build.endState) + " on its Establish task; the layout stays");
      return;
    }
    if (build.madeBase) Finish(build, "base_unconfirmed", "the task is gone with no end state observed");
    else Finish(build, "cancelled", "the game ended its Establish task after placement; the layout stays");
  }

  // Construction's own waypoints the group still holds.
  int OwnWaypointsLeft(StavkaHqBuild build)
  {
    if (!build.crew) return 0;
    array<AIWaypoint> current = {};
    build.crew.GetWaypoints(current);
    int left;
    foreach (AIWaypoint waypoint : build.waypoints)
    {
      if (waypoint && current.Contains(waypoint)) left++;
    }
    return left;
  }

  // The live layout is not what preflight verified: full context
  // diagnostics, no orders or labour, no further placement for the faction
  // this match (no second spend), the paid layout left, no refund.
  void LiveMismatch(StavkaHqBuild build, SCR_CampaignBuildingLayoutComponent layout, string why)
  {
    ContextDiag(build, layout, why);
    placementDisabled = true;
    disabledWhy = "live_layout_mismatch";
    Close(build, "unserviceable", "live build context not as verified (" + why + "); the paid layout stays, nothing more is placed");
  }

  // Everything the live layout shows about its build context. Log only.
  void ContextDiag(StavkaHqBuild build, SCR_CampaignBuildingLayoutComponent layout, string why)
  {
    string prefab = "none";
    string contextName = "none";
    string radius = "-";
    string capsule = "-";
    string offset = "-";
    string transform = "-";
    string actionClass = "none";
    string visibility = "-";
    string duration = "-";
    if (layout && layout.GetOwner())
    {
      IEntity site = layout.GetOwner();
      if (site.GetPrefabData()) prefab = site.GetPrefabData().GetPrefabName();
      ActionsManagerComponent actions = ActionsManagerComponent.Cast(site.FindComponent(ActionsManagerComponent));
      UserActionContext context;
      if (actions) context = actions.GetContext("userAction");
      if (context)
      {
        contextName = context.GetContextName();
        radius = context.GetRadius().ToString();
        capsule = context.IsCapsule().ToString();
        vector world[4];
        bool hasTransform = context.GetTransformationWorld(world);
        transform = hasTransform.ToString();
        if (hasTransform) offset = (Math.Round(vector.Distance(world[3], site.GetOrigin()) * 100) / 100).ToString();
        array<BaseUserAction> list = {};
        context.GetActionsList(list);
        foreach (BaseUserAction candidate : list)
        {
          SCR_CampaignBuildingBuildUserAction found = SCR_CampaignBuildingBuildUserAction.Cast(candidate);
          if (!found) continue;
          actionClass = found.ClassName();
          visibility = found.GetVisibilityRange().ToString();
          duration = Math.AbsFloat(found.GetActionDuration()).ToString();
          break;
        }
      }
    }
    Print("[Stavka] build " + faction + ": context " + build.taskId + ": why=" + why + " layout=" + prefab + " expected=" + STOCK_LAYOUT + " context=" + contextName + " radius_m=" + radius + " expected_radius_m=" + STOCK_CONTEXT_RADIUS.ToString() + " capsule=" + capsule + " transform=" + transform + " offset_m=" + offset + " action=" + actionClass + " visibility_m=" + visibility + " duration_s=" + duration + ".", LogLevel.WARNING);
  }

  // One line per build, once the live context is read: the measurements
  // behind reach and the work spot. Log only.
  void Measure(StavkaHqBuild build, SCR_CampaignBuildingLayoutComponent layout, SCR_CampaignBuildingBuildUserAction action, string spotNote)
  {
    IEntity site = layout.GetOwner();
    vector mins, maxs;
    site.GetWorldBounds(mins, maxs);
    float diagonal = vector.DistanceXZ(mins, maxs);
    float truckDistance = -1;
    if (build.truck) truckDistance = vector.DistanceXZ(build.truck.GetOrigin(), site.GetOrigin());
    Print("[Stavka] build " + faction + ": measure " + build.taskId + ": layout=" + site.GetPrefabData().GetPrefabName() + " context_radius_m=" + build.contextRadius.ToString() + " context_offset_m=" + (Math.Round(vector.Distance(build.contextPos, site.GetOrigin()) * 100) / 100).ToString() + " action_visibility_m=" + action.GetVisibilityRange().ToString() + " action_duration_s=" + Math.AbsFloat(action.GetActionDuration()).ToString() + " layout_diagonal_m=" + (Math.Round(diagonal * 10) / 10).ToString() + " unsafe_radius_m=" + (Math.Round(diagonal * 12.5) / 10).ToString() + " protection_radius_m=" + ProtectionRadius(HqPrefab()).ToString() + " work_spot_m=" + (Math.Round(vector.Distance(build.workPos, build.contextPos) * 10) / 10).ToString() + " work_spot_xz_m=" + (Math.Round(vector.DistanceXZ(build.workPos, build.contextPos) * 10) / 10).ToString() + " truck_m=" + Math.Round(truckDistance).ToString() + " spot=" + spotNote + ".", LogLevel.NORMAL);
  }

  // Bounded diagnostics while nobody can work: every DIAG_SECONDS, at most
  // DIAG_LIMIT times per build. Log only.
  void Diagnose(StavkaHqBuild build, IEntity site, vector contextPos, float contextRadius)
  {
    float now = Now();
    if (build.diagCount >= DIAG_LIMIT || (build.diagAt >= 0 && now - build.diagAt < DIAG_SECONDS)) return;
    build.diagAt = now;
    build.diagCount++;
    array<AIWaypoint> current = {};
    build.crew.GetWaypoints(current);
    string currentKind = "none";
    AIWaypoint head = build.crew.GetCurrentWaypoint();
    if (head)
    {
      if (build.waypoints.Contains(head)) currentKind = "own";
      else currentKind = "foreign";
    }
    float truckDistance = -1;
    if (build.truck) truckDistance = vector.DistanceXZ(build.truck.GetOrigin(), site.GetOrigin());
    Print("[Stavka] build " + faction + ": diag " + build.diagCount.ToString() + "/" + DIAG_LIMIT.ToString() + " " + build.taskId + " no one working: waypoints " + current.Count().ToString() + " (own left " + OwnWaypointsLeft(build).ToString() + ", current " + currentKind + "), moved " + build.moved.ToString() + ", reapproaches " + build.reapproaches.ToString() + ", allowed " + contextRadius.ToString() + " m of the build context, work spot " + (Math.Round(vector.Distance(build.workPos, contextPos) * 10) / 10).ToString() + " m from it, truck " + Math.Round(truckDistance).ToString() + " m from the layout.", LogLevel.NORMAL);
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    int index;
    foreach (AIAgent agent : agents)
    {
      index++;
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!character) { Print("[Stavka] build " + faction + ": diag   m" + index.ToString() + " no character", LogLevel.NORMAL); continue; }
      string life = "dead";
      if (Able(character)) life = "able";
      else if (Alive(character)) life = "incapacitated";
      string where;
      SCR_CampaignBuildingGadgetToolComponent tool = Tool(character, where);
      int toolValue;
      if (tool) toolValue = tool.GetToolConstructionValue();
      string held = "none";
      SCR_GadgetManagerComponent gadgets = SCR_GadgetManagerComponent.GetGadgetManager(character);
      if (gadgets && gadgets.GetHeldGadget()) held = gadgets.GetHeldGadget().GetPrefabData().GetPrefabName();
      Print("[Stavka] build " + faction + ": diag   m" + index.ToString() + " " + life + ", player " + PlayerControlled(character).ToString() + ", in vehicle " + character.IsInVehicle().ToString() + ", fleeing " + Fleeing(agent).ToString() + ", " + (Math.Round(vector.Distance(character.GetOrigin(), contextPos) * 10) / 10).ToString() + " m of " + contextRadius.ToString() + " allowed, tool " + where + " value " + toolValue.ToString() + ", held " + held + ".", LogLevel.NORMAL);
    }
  }

  // The sparse, parseable per-lease line agreed with capacity, every
  // CAPACITY_SECONDS while construction holds the crew. Log only. stage:
  // paused (the seat is not Stavka's), building (someone worked this tick),
  // moving (own waypoints left), else waiting. since_progress_s counts from
  // taking the crew or the last real progress (see Work), whichever is later.
  void CapacityLog(StavkaHqBuild build)
  {
    float now = Now();
    if (build.capacityAt >= 0 && now - build.capacityAt < CAPACITY_SECONDS) return;
    build.capacityAt = now;
    SCR_CampaignBuildingLayoutComponent layout;
    if (build.placeAttempted && !LayoutGone(build)) layout = Layout(build.composition);
    vector target = build.placePos;
    if (layout) target = layout.GetOwner().GetOrigin();
    int distance = -1;
    if (build.crew)
    {
      array<AIAgent> agents = {};
      build.crew.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
        if (!Able(character) || PlayerControlled(character)) continue;
        int metres = Math.Round(vector.DistanceXZ(character.GetOrigin(), target));
        if (distance < 0 || metres < distance) distance = metres;
      }
    }
    string state = "waiting";
    if (build.blocked == "not_in_control") state = "paused";
    else if (build.contributors > 0) state = "building";
    else if (OwnWaypointsLeft(build) > 0) state = "moving";
    string progress = "-1/-1";
    if (layout) progress = Math.Round(layout.GetCurrentBuildValue()).ToString() + "/" + Math.Round(layout.GetToBuildValue()).ToString();
    float since = 0;
    if (build.lastProgressAt >= 0) since = now - build.lastProgressAt;
    string why = build.blocked;
    if (why.IsEmpty()) why = "-";
    Print("[Stavka] Capacity v1 lease f=" + faction + " squad=" + build.squadId + " lessee=" + LESSEE + " task=" + build.taskId + " stage=" + state + " dist_m=" + distance.ToString() + " build=" + progress + " workers=" + build.contributors.ToString() + " since_progress_s=" + Math.Round(since).ToString() + " why=" + why, LogLevel.NORMAL);
  }

  // The layout is no longer there to work on (built or removed).
  static bool LayoutGone(StavkaHqBuild build)
  {
    if (!build.composition) return true;
    SCR_CampaignBuildingCompositionComponent placed = SCR_CampaignBuildingCompositionComponent.Cast(build.composition.FindComponent(SCR_CampaignBuildingCompositionComponent));
    if (placed && placed.IsCompositionSpawned()) return true;
    return !Layout(build.composition);
  }

  // Construction only ever adds waypoints, never replaces: a group with
  // anyone else's orders gets none.
  bool Give(StavkaHqBuild build, ResourceName prefab, vector position, float radius, bool passing = false)
  {
    AIWaypoint waypoint = Waypoint(prefab, position, radius);
    if (!waypoint)
    {
      Print("[Stavka] build " + faction + ": could not make the crew's waypoints for " + build.taskId + ".", LogLevel.WARNING);
      return false;
    }
    // On the way to somewhere else: nobody waits there for the others.
    if (passing) waypoint.SetCompletionType(EAIWaypointCompletionType.Any);
    build.waypoints.Insert(waypoint);
    build.crew.AddWaypoint(waypoint);
    return true;
  }

  bool GetOut(StavkaHqBuild build)
  {
    vector truckAt = build.placePos;
    if (build.truck) truckAt = build.truck.GetOrigin();
    build.gettingOutAt = Now();
    build.helpedOut = 0;
    return Give(build, GET_OUT_WAYPOINT, truckAt, 10);
  }

  // Now and then the game's get-out never ends: the soldier sits on in the
  // truck, which nobody can use again, and the crew's walk is never ordered.
  // Then, GET_OUT_SECONDS apart: his get-out is ended the game's way and he
  // gets another; he is put out at the door, as the game's editor does; the
  // crew walks without him.
  void HelpOut(StavkaHqBuild build)
  {
    build.gettingOutAt = Now();
    build.helpedOut++;
    if (build.helpedOut > 2) LeaveBehind(build);
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    foreach (int index, AIAgent agent : agents)
    {
      if (!agent) continue;
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character) || PlayerControlled(character) || !character.IsInVehicle()) continue;
      SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (!utility) continue;
      SCR_AIGetOutVehicle hung = SCR_AIGetOutVehicle.Cast(utility.GetCurrentAction());
      if (hung) hung.Fail();
      string how = "the crew walks without him";
      if (build.helpedOut == 1)
      {
        utility.AddAction(new SCR_AIGetOutVehicle(utility, null, CompartmentAccessComponent.GetVehicleIn(character), priority: SCR_AIActionBase.PRIORITY_BEHAVIOR_GET_OUT_VEHICLE_HIGH_PRIORITY));
        how = "told to get out again";
      }
      else if (build.helpedOut == 2)
      {
        character.GetCompartmentAccessComponent().GetOutVehicle(EGetOutType.TELEPORT, -1, ECloseDoorAfterActions.INVALID, false);
        how = "put out at the door";
      }
      Print("[Stavka] build " + faction + ": m" + (index + 1).ToString() + " of the crew for " + build.taskId + " is still in the truck after " + (build.helpedOut * GET_OUT_SECONDS).ToString() + " s; " + how + ".", LogLevel.WARNING);
    }
  }

  // Ends the get-out for the whole crew. The truck is no longer the group's to
  // use, as after a get-out that ended by itself: the walk would board it.
  void LeaveBehind(StavkaHqBuild build)
  {
    RemoveOwnWaypoints(build);
    if (!build.truck) return;
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(build.crew.FindComponent(SCR_AIGroupUtilityComponent));
    SCR_AIVehicleUsageComponent usage = SCR_AIVehicleUsageComponent.FindOnNearestParent(build.truck, build.truck);
    if (utility && usage && utility.IsUsableVehicle(usage)) utility.RemoveUsableVehicle(usage);
  }

  // Sends the crew to the work spot. A group walks in formation on its leader:
  // left alone that is whoever never sat in the truck, so the others first run
  // back to him. The game's path also ignores parked vehicles and ends stuck
  // against one, so the soldier with the shortest open way leads, and if a
  // vehicle is in his way he goes round it. False with nobody on foot yet.
  bool Approach(StavkaHqBuild build)
  {
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    AIAgent lead;
    vector leadAt;
    bool open;
    float best;
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character) || PlayerControlled(character) || character.IsInVehicle()) continue;
      bool clear = WalkClear(character.GetOrigin(), build.workPos);
      float distance = vector.Distance(character.GetOrigin(), build.workPos);
      if (!clear) distance += DETOUR_METRES;
      if (lead && distance >= best) continue;
      lead = agent;
      leadAt = character.GetOrigin();
      open = clear;
      best = distance;
    }
    if (!lead) return false;
    Lead(build.crew, lead);
    build.lead = lead;
    if (!s_Led.Contains(build.crew)) s_Led.Insert(build.crew);
    vector round;
    if (!open && WayRound(build, leadAt, round) && Give(build, MOVE_WAYPOINT, round, 1, true)) Print("[Stavka] build " + faction + ": a vehicle stands between the crew and the work spot of " + build.taskId + "; it goes round it, " + Math.Round(vector.Distance(leadAt, round) + vector.Distance(round, build.workPos)).ToString() + " m.", LogLevel.NORMAL);
    build.actionsAtOrder = build.actions;
    return Give(build, MOVE_WAYPOINT, build.workPos, WORK_WAYPOINT_RADIUS);
  }

  // The game ends the crew's walk as its leader stands on the work spot, and
  // the others stop where they are, out of reach of the layout. So every other
  // soldier who came with the truck and has an open way walks to a place of his
  // own beside that spot, with the game's move for one soldier, and leaves the
  // formation, which would take him off again. Whoever is within reach stays:
  // the game's idle soldier walks off after 10 to 15 s (Idle.bt).
  void Join(StavkaHqBuild build, vector contextPos, float contextRadius, notnull array<AIAgent> agents)
  {
    foreach (int index, AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (!utility || !Able(character) || PlayerControlled(character) || character.IsInVehicle() || Fleeing(agent)) continue;
      if (build.places.Contains(character)) utility.SetStateAllActionsOfType(SCR_AIMoveInFormationBehavior, EAIActionState.FAILED);
      float distance = vector.Distance(character.GetOrigin(), contextPos);
      if (distance <= contextRadius && !utility.HasActionOfType(SCR_AIWaitBehavior))
      {
        SCR_AIWaitBehavior stay = new SCR_AIWaitBehavior(utility, null);
        utility.AddAction(stay);
        build.stays.Set(character, stay);
      }
      if (agent == build.lead || distance <= contextRadius || distance > JOIN_METRES || utility.HasActionOfType(SCR_AIMoveIndividuallyBehavior) || build.joins.Get(character) >= JOIN_LIMIT) continue;
      vector place;
      string note;
      build.places.Remove(character);
      if (!WorkSpot(build, contextPos, contextRadius, character.GetOrigin(), place, note) || !WalkClear(character.GetOrigin(), place)) continue;
      SCR_AIMoveIndividuallyBehavior walk = new SCR_AIMoveIndividuallyBehavior(utility, null, place, radius: WORK_WAYPOINT_RADIUS);
      utility.AddAction(walk);
      build.places.Set(character, place);
      build.walks.Set(character, walk);
      build.joins.Set(character, build.joins.Get(character) + 1);
      Print("[Stavka] build " + faction + ": m" + (index + 1).ToString() + " of the crew for " + build.taskId + " walks to a place of his own at the layout, " + Math.Round(vector.Distance(character.GetOrigin(), place)).ToString() + " m (" + note + ").", LogLevel.NORMAL);
    }
  }

  // Is this soldier of a crew building the layout at `at`, and clear of where
  // its composition will stand?
  static bool Builds(IEntity soldier, vector at)
  {
    if (!s_Live || !soldier || vector.DistanceXZ(soldier.GetOrigin(), at) < WORK_CLEAR) return false;
    foreach (string key, StavkaHqConstruction live : s_Live)
    {
      foreach (StavkaHqBuild build : live.builds)
      {
        if (build.done || !build.crew || !build.composition || vector.DistanceXZ(build.composition.GetOrigin(), at) > 1) continue;
        array<AIAgent> agents = {};
        build.crew.GetAgents(agents);
        foreach (AIAgent agent : agents) if (agent && agent.GetControlledEntity() == soldier) return true;
      }
    }
    return false;
  }

  // Makes one soldier the one the group walks behind. The game sets that only
  // on a change of move handler, so he goes through one of his own.
  static void Lead(SCR_AIGroup group, AIAgent lead)
  {
    AIGroupMovementComponent movement = AIGroupMovementComponent.Cast(group.FindComponent(AIGroupMovementComponent));
    if (!movement || movement.GetHandlerLeaderAgent() == lead) return;
    AIFormationDefinition formation = movement.GetFormationDefinition(AIGroupMovementComponent.DEFAULT_HANDLER_ID);
    if (!formation) return;
    int own = movement.CreateGroupMoveHandler(formation.GetName());
    movement.SetMoveHandlerLeader(lead, movement.GetAgentMoveHandlerId(lead), own);
    movement.SetMoveHandlerLeader(lead, own, AIGroupMovementComponent.DEFAULT_HANDLER_ID);
    movement.RemoveGroupMoveHandler(own);
  }

  // A crew construction led has a soldier still far from the others. He comes
  // to them by himself while they stay; walked anywhere now, they part again.
  static bool Scattered(SCR_AIGroup group)
  {
    if (!group || !s_Led.Contains(group)) return false;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    array<vector> places = {};
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character) || character.IsInVehicle()) continue;
      foreach (vector other : places) if (vector.DistanceXZ(other, character.GetOrigin()) > SCATTER_METRES) return true;
      places.Insert(character.GetOrigin());
    }
    return false;
  }

  // The game's next boarding first walks the whole squad to the truck. Led by
  // one who already stands beside it, that walk only runs into the truck; so
  // the lead goes back to the soldier who is farthest away.
  static void LeadFromBehind(SCR_AIGroup group, vector truckAt)
  {
    if (!group || !s_Led.Contains(group)) return;
    s_Led.RemoveItem(group);
    if (group.GetPlayerCount(true) > 0) return;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    AIAgent last;
    float farthest = -1;
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!Able(character) || character.IsInVehicle()) continue;
      float distance = vector.DistanceXZ(character.GetOrigin(), truckAt);
      if (distance <= farthest) continue;
      last = agent;
      farthest = distance;
    }
    if (last) Lead(group, last);
  }

  // The nearest point with an open way both from `from` and to the work spot.
  bool WayRound(StavkaHqBuild build, vector from, out vector round)
  {
    BaseWorld world = GetGame().GetWorld();
    array<float> distances = {5, 8, 11, 14};
    float shortest = -1;
    for (int turn = 0; turn < 360; turn += 20)
    {
      foreach (float distance : distances)
      {
        vector asked = from + Rotate("1 0 0", turn) * distance;
        asked[1] = world.GetSurfaceY(asked[0], asked[2]);
        float way = vector.Distance(from, asked) + vector.Distance(asked, build.workPos);
        if (shortest >= 0 && way >= shortest) continue;
        if (!WalkClear(from, asked) || !WalkClear(asked, build.workPos, WALK_CLEAR) || !SpotClear(asked)) continue;
        string note;
        vector snapped = StavkaHqSquads.NavPoint(build.crew, asked, "0.5 3 0.5", note);
        if (note != "on navmesh") continue;
        shortest = way;
        round = snapped;
      }
    }
    return shortest >= 0;
  }

  // No vehicle on the straight way: a line at chest height and one either
  // side, which start `width` apart from it (none for a soldier, who may stand
  // right against the truck). What the map holds is the navmesh's business.
  static bool WalkClear(vector from, vector to, float width = 0)
  {
    BaseWorld world = GetGame().GetWorld();
    vector side = to - from;
    side = Vector(-side[2], 0, side[0]);
    side.Normalize();
    for (int step = -1; step <= 1; step++)
    {
      TraceParam trace = new TraceParam();
      trace.Flags = TraceFlags.ENTS;
      trace.Start = from + side * (step * width) + "0 1 0";
      trace.End = to + side * (step * WALK_CLEAR) + "0 1 0";
      if (world.TraceMove(trace, IsVehicle) < 1) return false;
    }
    return true;
  }

  static bool IsVehicle(notnull IEntity entity)
  {
    return Vehicle.Cast(entity.GetRootParent()) != null;
  }

  // Does the group hold a waypoint construction did not give it?
  static bool ForeignOrders(StavkaHqBuild build, SCR_AIGroup group)
  {
    if (!group) return false;
    array<AIWaypoint> current = {};
    group.GetWaypoints(current);
    foreach (AIWaypoint waypoint : current)
    {
      if (!build || !build.waypoints.Contains(waypoint)) return true;
    }
    return false;
  }

  // Take back and delete construction's own waypoints, and end its soldiers'
  // own walks and stays; every other order on the group stays.
  void RemoveOwnWaypoints(StavkaHqBuild build)
  {
    foreach (IEntity walker, SCR_AIMoveIndividuallyBehavior walk : build.walks) if (walker) walk.Fail();
    foreach (IEntity worker, SCR_AIWaitBehavior stay : build.stays) if (worker) stay.Fail();
    build.walks.Clear();
    build.stays.Clear();
    build.places.Clear();
    build.joins.Clear();
    build.lead = null;
    foreach (AIWaypoint waypoint : build.waypoints)
    {
      if (!waypoint) continue;
      if (build.crew)
      {
        array<AIWaypoint> current = {};
        build.crew.GetWaypoints(current);
        if (current.Contains(waypoint)) build.crew.RemoveWaypoint(waypoint);
      }
      SCR_EntityHelper.DeleteEntityAndChildren(waypoint);
    }
    build.waypoints.Clear();
  }

  static AIWaypoint Waypoint(ResourceName prefab, vector position, float radius)
  {
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return null;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (waypoint) waypoint.SetCompletionRadius(radius);
    return waypoint;
  }

  // ---------------------------------------------------------------------
  // Life cycle

  void Tick()
  {
    float now = Now();
    // The call queue may call a frame early. Skipping such a tick would leave a
    // gap of two seconds, and Work drops every soldier's begun action on a gap.
    if (now - lastTick < TICK_SECONDS * 0.5) return;
    float elapsed = now - lastTick;
    if (lastTick <= 0) elapsed = TICK_SECONDS;
    lastTick = now;
    tickCount++;
    SeePlayers();
    TakeBack();
    // A cancel owed from a lapse, only with the live seat Stavka's again.
    if (!stopped && SeatInControl())
    {
      foreach (StavkaHqBuild owed : builds)
      {
        if (!owed.cancelPending) continue;
        owed.cancelPending = false;
        SCR_Task stale = SCR_TaskSystem.GetTaskFromTaskID(owed.taskId, false);
        SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
        if (stale && system && !owed.placeAttempted && TaskRefusal(owed).IsEmpty())
        {
          StavkaHq.s_sCancelling = "the commander seat was not Stavka's for " + LAPSE_SECONDS.ToString() + " s";
          system.SetTaskState(stale, SCR_ETaskState.CANCELLED);
          StavkaHq.s_sCancelling = "";
          system.DeleteTask(stale);
          Print("[Stavka] build " + faction + ": " + owed.taskId + " cancelled through the game after the seat lapse.", LogLevel.NORMAL);
        }
      }
    }
    if (stopped) return;
    foreach (StavkaHqBuild build : builds)
    {
      if (build.done) continue;
      if (build.invalid) { Close(build, "unserviceable", "unverified charge: " + disabledWhy); continue; }
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false);
      if (!build.placeAttempted && !Live(task)) { Finish(build, "cancelled", "the game ended the task before placement"); continue; }
      if (!build.wantStarted) { StartDelivery(build, task); continue; }
      if (!build.truck && !build.placeAttempted && !SeatInControl()) build.lapsed = true;
      if (build.relief && !Relieved(build)) continue;
      if (build.truck && !build.placeAttempted) Place(build);
      if (build.done) continue;
      if (build.placeAttempted) Work(build, elapsed);
      if (build.done) continue;
      if (build.leaseHeld) CapacityLog(build);
      // The no-progress bound: in-control time since real progress, from
      // taking the crew, whatever the block reason or who comes and goes;
      // paused time never counts. Once past STALL_SECONDS: the site is given
      // up, or a paid layout handed to the next crew.
      if (build.leaseHeld && build.lastProgressAt >= 0 && build.blocked != "not_in_control" && SeatInControl())
      {
        build.noProgressFor += Math.Min(elapsed, TICK_SECONDS * 2);
        if (build.noProgressFor >= STALL_SECONDS) Unserviceable(build, "no_progress_" + Math.Round(build.noProgressFor).ToString() + "s");
      }
    }
  }

  // Asks the source for the truck, once, after the bridge has the task: the
  // seat, grant and task are read again first; while the live seat is not
  // Stavka's it waits (a seat event stops it, a long lapse releases it).
  void StartDelivery(StavkaHqBuild build, SCR_Task task)
  {
    if (build.done || build.wantStarted || stopped) return;
    if (!SeatInControl())
    {
      Paused(build);
      return;
    }
    SCR_EstablishBaseTaskEntity establish = SCR_EstablishBaseTaskEntity.Cast(task);
    if (!establish || !Live(establish) || establish.GetTaskID() != build.taskId || !establish.GetOwnerFactionKeys() || !establish.GetOwnerFactionKeys().Contains(faction))
    {
      Finish(build, "cancelled", "the game's Establish task is not the one Stavka made");
      return;
    }
    // After a player's action (AskAgain) the next truck or crew may take a
    // moment: the player gets out, the next recruitment is due.
    string wait;
    if (build.askedAgain && s_Source && Now() - build.askedAt < AGAIN_SECONDS && !s_Source.Ready(faction, build.placePos, build.suppliesRequired, wait)) return;
    // Marked before the call: a source that answers inside Want (refusal,
    // TruckUnavailable) finds the request started and the build as it is.
    build.wantStarted = true;
    Unblock(build);
    if (!s_Source)
    {
      Unserviceable(build, "no_truck_source");
      return;
    }
    s_Source.Want(faction, build.taskId, build.sitePos, build.placePos, build.suppliesRequired);
    build.askedAgain = false;
  }

  // A player took the commander seat, or the seat went back to the game:
  // nothing further is placed or worked; tasks, layouts and buildings stay.
  // Only a player's hold can end with the seat Stavka's again (TakeBack).
  void Stop(string why)
  {
    // A real seat handoff or release supersedes every deferred cancel, on
    // finished builds too: what the game holds stays with the seat.
    foreach (StavkaHqBuild pending : builds)
    {
      if (pending.cancelPending) Print("[Stavka] build " + faction + ": owed cancel of " + pending.taskId + " dropped (" + why + "); the task stays.", LogLevel.NORMAL);
      if (why != "player") pending.takeBack = false;
      else if (pending.cancelPending) pending.takeBack = true;
      pending.cancelPending = false;
    }
    if (stopped) return;
    stopped = true;
    stopReason = why;
    foreach (StavkaHqBuild build : builds)
    {
      if (build.done) continue;
      build.takeBack = why == "player";
      Finish(build, why, "Stavka stops; what the game holds stays");
    }
    Print("[Stavka] build " + faction + ": stopped (" + why + ").", LogLevel.NORMAL);
  }

  // Seat back to Stavka after a player left it: new intents may start again,
  // and the tasks the takeover stopped are settled.
  void Resume()
  {
    if (!stopped || stopReason != "player") return;
    stopped = false;
    stopReason = "";
    Print("[Stavka] build " + faction + ": resumed; the AI seat is Stavka's again.", LogLevel.NORMAL);
    TakeBack();
  }

  // The game never ends an Establish task by itself while nothing is built
  // near it, and one live task is the cap: a task Stavka stopped on for a
  // player would block every other for the rest of the match. So once the
  // live seat is Stavka's again, each such task that still lives is either
  // worked on again (a paid layout stands: same layout, no placement, no
  // charge) or cancelled through the game (nothing of Stavka's stands, or it
  // was given up), and the Commander chooses anew. One a player may be at
  // work on is left alone for as long as that lasts.
  void TakeBack()
  {
    if (stopped || !SeatInControl()) return;
    foreach (StavkaHqBuild build : builds)
    {
      if (!build.takeBack) continue;
      // The game ended it meanwhile: nothing is left to settle.
      if (!TaskRefusal(build).IsEmpty()) { build.takeBack = false; continue; }
      string wait = CrewWaits(build);
      if (!wait.IsEmpty()) { TakeBackWaits(build, wait); continue; }
      // Without a verified charge the layout is never touched again
      // (MarkInvalid); only the task goes.
      bool over = build.closing || build.invalid;
      if (!over && (build.composition || build.madeBase)) { Reopen(build); continue; }
      build.takeBack = false;
      // Somebody removed the paid layout: not at that site again.
      if (build.payment == "paid") SetBackSite(build.siteId, true, "somebody removed the paid layout");
      string left = "no HQ layout of Stavka's stands";
      if (over) left = "Stavka gave the build up";
      Print("[Stavka] build " + faction + ": " + build.taskId + " cancelled through the game: the seat is Stavka's and " + left + ".", LogLevel.NORMAL);
      Cancel(build, left);
    }
  }

  // Logged once per reason.
  void TakeBackWaits(StavkaHqBuild build, string why)
  {
    if (build.takeBackWait == why) return;
    build.takeBackWait = why;
    Print("[Stavka] build " + faction + ": " + build.taskId + " left as it is for now (" + why + ").", LogLevel.NORMAL);
  }

  // What keeps the next crew from a task a player may be at work on, or "". At
  // a paid layout a player who is only there holds it up for STALL_SECONDS: the
  // crew works on the same layout and gives nobody else an order. An assigned
  // player or another HQ there holds it up for as long as it lasts.
  string CrewWaits(StavkaHqBuild build)
  {
    string wait = PlayersTask(build);
    if (!wait.StartsWith("a player") || build.closing || !Standing(build)) { build.heldSince = -1; return wait; }
    if (build.heldSince < 0) build.heldSince = Now();
    if (Now() - build.heldSince < STALL_SECONDS) return wait;
    return "";
  }

  // Why a player may be at work on a task Stavka made, or "". The task is
  // Stavka's by its id (a player's own task is never in builds), so this asks
  // only what the game shows: someone is assigned to it, it holds an HQ
  // layout Stavka did not place, or a living player of the faction is within
  // its establish radius or sits in a vehicle that can place an HQ.
  string PlayersTask(StavkaHqBuild build)
  {
    SCR_EstablishBaseTaskEntity task = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false));
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    if (!task || !handler) return "unreadable";
    if (task.GetTaskAssigneeCount() > 0) return "someone is assigned to it";
    if (task.StavkaOthersHq()) return "an HQ layout Stavka did not place stands there";
    PlayerManager players = GetGame().GetPlayerManager();
    array<int> ids = {};
    players.GetPlayers(ids);
    foreach (int id : ids)
    {
      SCR_ChimeraCharacter body = SCR_ChimeraCharacter.Cast(players.GetPlayerControlledEntity(id));
      Faction side = SCR_FactionManager.SGetPlayerFaction(id);
      if (!Alive(body) || !side || side.GetFactionKey() != faction) continue;
      if (vector.DistanceXZ(body.GetOrigin(), task.GetOrigin()) <= handler.GetBaseEstablishingRadius()) return "a player is there";
      SCR_CampaignBuildingProviderComponent provider = Provider(CompartmentAccessComponent.GetVehicleIn(body));
      if (!provider) continue;
      array<EEditableEntityLabel> traits = provider.GetAvailableTraits();
      if (traits && traits.Contains(EEditableEntityLabel.SERVICE_HQ)) return "a player is in a truck that can place an HQ";
    }
    return "";
  }

  // The paid layout is worked on again where it stands: a new lease through
  // the squads' own gates and price, the same build and composition. With the
  // composition built already there is nothing to work on, only the game's
  // own task end to wait for (Work). Without a squad it is asked again.
  void Reopen(StavkaHqBuild build)
  {
    SCR_CampaignBuildingLayoutComponent layout;
    if (!build.madeBase && !LayoutGone(build)) layout = Layout(build.composition);
    if (layout)
    {
      StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
      string why;
      string leased;
      // Rather another squad than the one that got nowhere, if one can be had.
      if (squads && !build.lastCrew.IsEmpty()) leased = squads.Lease(LESSEE, build.placePos, build.taskId, why, build.lastCrew);
      if (squads && leased.IsEmpty()) leased = squads.Lease(LESSEE, build.placePos, build.taskId, why);
      if (leased.IsEmpty()) { TakeBackWaits(build, "no squad to work on it"); return; }
      build.squadId = leased;
      build.leaseHeld = true;
      build.crew = squads.LeasedGroup(leased);
    }
    build.takeBack = false;
    build.takeBackWait = "";
    build.heldSince = -1;
    build.relief = false;
    build.done = false;
    build.doneWhy = "";
    build.doneDetail = "";
    build.stage = "building";
    // Everything the old crew's work was measured by starts again.
    build.contributors = 0;
    build.progress.Clear();
    build.wasPresent.Clear();
    build.labourTick = -1;
    build.bestDistance = -1;
    build.lastBuildValue = -1;
    build.gained = false;
    build.lastReturnValue = -1;
    build.reapproaches = 0;
    build.reapproachAt = -1;
    build.diagCount = 0;
    build.triedSpots.Clear();
    build.actionsAtOrder = -1;
    Unblock(build);
    Progress(build);
    // Paid: the truck is no longer needed, and reported only while free.
    string lost;
    if (build.truck && (!s_Source || !s_Source.Usable(build.truck, lost))) build.truck = null;
    if (!layout)
    {
      Print("[Stavka] build " + faction + ": " + build.taskId + " taken up again; its HQ is built, waiting for the game's own task end.", LogLevel.NORMAL);
      return;
    }
    // Work sends them over, out of a vehicle first if they ride one.
    build.moved = false;
    build.gotOut = false;
    Print("[Stavka] build " + faction + ": " + build.taskId + " taken up again by " + build.squadId + " at build value " + Math.Round(layout.GetCurrentBuildValue()).ToString() + "/" + layout.GetToBuildValue().ToString() + "; the layout stands and is paid, nothing is placed or charged.", LogLevel.NORMAL);
  }

  // Each open Establish task Stavka made, with the engine's activity.
  void Tasks(notnull array<string> into)
  {
    foreach (StavkaHqBuild build : builds)
    {
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false);
      if (!Live(task)) continue;
      string state = "created";
      if (task.GetTaskState() == SCR_ETaskState.ASSIGNED) state = "assigned";
      string head = "{\"task_id\":" + StavkaWire.Quote(build.taskId) + ",\"kind\":\"establish\"";
      if (!build.targetId.IsEmpty()) head += ",\"target_id\":" + StavkaWire.Quote(build.targetId);
      head += ",\"state\":" + StavkaWire.Quote(state);
      // Stavka no longer works on it (a player took over, the seat went back
      // to the game, the worker was lost): read-only, what the game shows.
      if (build.done)
      {
        string readOnly = "{\"groups\":0,\"members_alive\":0,\"stage\":\"idle\"";
        SCR_CampaignBuildingLayoutComponent left;
        if (!LayoutGone(build)) left = Layout(build.composition);
        if (left) readOnly += ",\"build\":{\"value\":" + Math.Floor(left.GetCurrentBuildValue()).ToString() + ",\"required\":" + left.GetToBuildValue().ToString() + "}";
        into.Insert(head + ",\"activity\":" + readOnly + "}}");
        continue;
      }
      string stage = Stage(build);
      int groups, alive, vehicles;
      float aboard = -1;
      if (build.leaseHeld)
      {
        // Construction owns the crew: count it here. A truck lost after the
        // verified charge changes neither the crew nor the stage; its
        // supplies and vehicle are simply no longer reported.
        if (build.crew)
        {
          groups = 1;
          array<AIAgent> agents = {};
          build.crew.GetAgents(agents);
          foreach (AIAgent agent : agents)
          {
            if (Alive(SCR_ChimeraCharacter.Cast(agent.GetControlledEntity()))) alive++;
          }
        }
        if (build.truck)
        {
          vehicles = 1;
          aboard = Supplies(build.truck);
        }
      }
      else if (!build.truck && s_Source)
      {
        // The source still owns the crew and truck (boarding, driving,
        // loading): its own counts.
        s_Source.Activity(faction, build.taskId, vehicles, aboard, groups, alive);
        if (vehicles <= 0) aboard = -1;
      }
      // Built only now, every field collected.
      string activity = "{\"groups\":" + groups.ToString() + ",\"members_alive\":" + alive.ToString() + ",\"stage\":" + StavkaWire.Quote(stage);
      if (aboard >= 0) activity += ",\"supplies\":{\"delivered\":" + Math.Round(aboard).ToString() + ",\"required\":" + build.suppliesRequired.ToString() + "}";
      if (vehicles > 0) activity += ",\"vehicles\":" + vehicles.ToString();
      SCR_CampaignBuildingLayoutComponent layout;
      if (!LayoutGone(build)) layout = Layout(build.composition);
      string extra;
      if (layout) extra = ",\"build\":{\"value\":" + Math.Floor(layout.GetCurrentBuildValue()).ToString() + ",\"required\":" + layout.GetToBuildValue().ToString() + "}";
      // The wire caps activity at 256 bytes: optional parts drop first.
      if (activity.Length() + extra.Length() + 1 <= 256) activity += extra;
      activity += "}";
      if (activity.Length() > 256) activity = "{\"groups\":" + groups.ToString() + ",\"members_alive\":" + alive.ToString() + "}";
      into.Insert(head + ",\"activity\":" + activity + "}");
    }
  }
}

// The game's Establish task knows its HQ's faction from the player who
// placed it (SCR_CampaignBuildingCompositionComponent.GetBuilderId). An HQ
// Stavka placed has no player: its faction is the one Stavka placed it for.
// Every other check, the distance rule included, stays the game's.
modded class SCR_EstablishBaseTaskEntity
{
  // The provider placement notice for one AI placement, to this task only:
  // the game's own handler, with no player id. True if the task now holds
  // the composition as an HQ.
  bool StavkaPlacedHq(int prefabId, notnull SCR_EditableEntityComponent editable, notnull SCR_CampaignBuildingProviderComponent provider)
  {
    OnEntitySpawnedByProvider(prefabId, editable, 0, provider);
    SCR_CampaignBuildingCompositionComponent composition = SCR_CampaignBuildingCompositionComponent.Cast(editable.GetOwner().FindComponent(SCR_CampaignBuildingCompositionComponent));
    return composition && m_mPlacedHQs && m_mPlacedHQs.Contains(composition);
  }

  // Does this task hold an HQ layout that Stavka did not place? Read only.
  bool StavkaOthersHq()
  {
    if (!m_mPlacedHQs) return false;
    foreach (SCR_CampaignBuildingCompositionComponent composition, float radius : m_mPlacedHQs)
    {
      if (composition && StavkaHqConstruction.PlacedBy(composition.GetOwner()).IsEmpty()) return true;
    }
    return false;
  }

  override protected void OnHQCompositionSpawned(bool spawned)
  {
    super.OnHQCompositionSpawned(spawned);
    if (m_bHasHQSameFactionAsTask) return;
    FactionManager factions = GetGame().GetFactionManager();
    if (!factions || !m_TaskData) return;
    foreach (SCR_CampaignBuildingCompositionComponent composition, float radius : m_mPlacedHQs)
    {
      if (!composition || !composition.IsCompositionSpawned()) continue;
      string placedBy = StavkaHqConstruction.PlacedBy(composition.GetOwner());
      if (placedBy.IsEmpty()) continue;
      if (!m_TaskData.m_aOwnerFactionKeys.Contains(placedBy)) continue;
      SCR_CampaignFaction builder = SCR_CampaignFaction.Cast(factions.GetFactionByKey(placedBy));
      if (!builder) continue;
      m_bHasHQSameFactionAsTask = true;
      m_BuilderFaction = builder;
      m_fProviderBuildingRadius = radius;
      return;
    }
  }
}

// Past half built the game sends every AI away from a layout, so that nobody
// stands where its composition will appear. The crew at work on it stands clear
// of that already and goes on working; everyone else still runs.
modded class SCR_AIDangerReaction_UnsafeArea
{
  override bool PerformReaction(notnull SCR_AIUtilityComponent utility, notnull SCR_AIThreatSystem threatSystem, AIDangerEvent dangerEvent, int dangerEventCount)
  {
    if (dangerEvent && StavkaHqConstruction.Builds(utility.m_OwnerEntity, dangerEvent.GetPosition())) return false;
    return super.PerformReaction(utility, threatSystem, dangerEvent, dangerEventCount);
  }
}

// Read-only witness of the game's own charge: the budget hook runs as stock;
// for a composition Stavka placed, the drop of the paying truck's pool across
// that one call is recorded. Every other composition passes untouched.
modded class SCR_CampaignBuildingManagerComponent
{
  override protected void OnEntityCoreBudgetUpdated(EEditableEntityBudget entityBudget, int originalBudgetValue, int budgetChange, int updatedBudgetValue, SCR_EditableEntityComponent entity)
  {
    StavkaHqBuild build;
    if (budgetChange > 0) build = StavkaHqConstruction.ChargeFor(entity);
    SCR_ResourceConsumer pool = StavkaHqConstruction.ChargePool(build);
    float before;
    if (pool) before = pool.GetAggregatedResourceValue();
    super.OnEntityCoreBudgetUpdated(entityBudget, originalBudgetValue, budgetChange, updatedBudgetValue, entity);
    if (pool) StavkaHqConstruction.RecordCharge(build, before, pool.GetAggregatedResourceValue());
  }
}

// The "establish" kind of the HQ seat (StavkaHq.RegisterProvider): the
// bridge asks it only in an epoch whose connect declared hq_construction
// and got a 200. Options and Select refuse unless Stavka holds the seat;
// Tasks reports Stavka's live Establish tasks read-only whatever the seat,
// a player's control included.
class StavkaHqEstablishProvider : StavkaHqProvider
{
  override void Options(SCR_CampaignFaction faction, notnull array<string> optionJson)
  {
    if (!faction) return;
    string key = faction.GetFactionKey();
    StavkaHqConstruction live = StavkaHqConstruction.ForFaction(key);
    array<ref StavkaHqSite> sites = {};
    live.Options(StavkaHqConstruction.Registry(key), sites);
    foreach (StavkaHqSite site : sites) optionJson.Insert(live.OptionJson(site));
  }

  override string Select(SCR_CampaignFaction faction, string optionId, out string taskId)
  {
    taskId = "";
    if (!faction) return "hq_native_refused";
    string key = faction.GetFactionKey();
    return StavkaHqConstruction.ForFaction(key).Select(StavkaHqConstruction.Registry(key), optionId, taskId);
  }

  override void Tasks(SCR_CampaignFaction faction, notnull array<string> taskJson)
  {
    if (!faction) return;
    StavkaHqConstruction.ForFaction(faction.GetFactionKey()).Tasks(taskJson);
  }
}

modded class SCR_BaseGameMode
{
  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (!Replication.IsServer()) return;
    // Next frame: after every OnGameModeStart of the addon, StavkaHq.ResetWorld
    // included, whatever order the modded classes run in.
    GetGame().GetCallqueue().CallLater(StavkaHqConstruction.StartWorld, 0, false);
  }
}
