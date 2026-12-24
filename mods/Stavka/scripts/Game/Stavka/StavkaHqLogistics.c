// Supply logistics for the native Establish task (`hq_construction`,
// mods/Stavka/README.md "Logistics").
//
// Conflict establishes a new base from an engineer truck: its EngineerBox
// carries a SCR_CampaignBuildingProviderComponent (SERVICE_HQ, 35 m), and placing the
// faction's HQ composition takes 500 supplies from that box's own
// SCR_ResourceComponent. In the stock game a player brings the truck and loads
// it. Here an AI squad leased from the squad executor (StavkaHqSquads) does it,
// with only what the game already provides:
//
// - The truck is the one the game itself gives the faction at its
//   headquarters at match start (SCR_CampaignMilitaryBaseComponent
//   SpawnStartingVehicles: Ural4320_engineer_filled / M923A1_engineer_MERDC_filled,
//   800 supplies in the box). It is taken only while it is intact, nobody alive
//   is in it, no player owns it (SCR_VehicleSpawnProtectionComponent) and the
//   game's transport groups did not select it (SCR_SuppliesTransportSystem).
// - A side with no such truck left buys one where and as a player of the lowest
//   rank could: at the depot of a base it holds, for the game's price
//   (StavkaHqTruckDepot.c). With nowhere to buy one, Establish ends.
// - Supplies are what the box holds. A short truck is driven to a friendly base
//   and loaded with the game's AI load waypoint (SCR_LoadSuppliesWaypoint), which
//   takes the supplies from that base.
// - The squad boards and drives with the waypoints the game's own resupply
//   solver uses (SCR_ResupplyTaskSolver: GetInSelected, then Move to a road
//   point from RoadNetworkManager.GetReachableWaypointInRoad). No teleport.
//
// The seam is construction's (StavkaHqConstruction.c): this file registers a
// StavkaHqTruckSource; construction asks Ready() before it lists an Establish
// option, Want() when the task exists, and Done() when it is finished with the
// task. Parked within reach of the placement point, the truck is offered with
// its crew (OfferTruck); construction moves the squad's lease to itself inside
// that call (StavkaHqSquads.Transfer) before it orders the crew, so whoever
// orders the crew holds the lease, and true means the move happened. A delivery stopped before that returns the lease exactly
// once (none if the squad executor already ended it). Any
// reason a delivery cannot happen is reported once per task
// (TruckUnavailable); construction cancels that task and lists nothing until
// Ready() is true again.
//
// A player always wins: a player in the commander seat, the seat's release, a
// player in the truck, or the squad executor ending the lease stop the delivery
// at once. Only this file's waypoints are removed; the truck and whatever
// supplies it carries stay where they are. Nothing is despawned or refunded.
// The game's group move-failed event (SCR_AIProcessFailedMovementResult
// -> SCR_AIGroupUtilityComponent.OnMoveFailed) for one leased group, as
// SCR_ResupplyTaskSolver observes it: logged only, never consumed. Only this
// listener is added or removed.
class StavkaHqMoveFailedWatch
{
  StavkaHqDelivery delivery;
  SCR_AIGroupUtilityComponent utility;

  void Watch(StavkaHqDelivery owner, SCR_AIGroup group)
  {
    Unwatch();
    delivery = owner;
    if (!group) return;
    utility = SCR_AIGroupUtilityComponent.Cast(group.FindComponent(SCR_AIGroupUtilityComponent));
    if (utility) utility.GetOnMoveFailed().Insert(OnMoveFailed);
  }

  void Unwatch()
  {
    if (utility) utility.GetOnMoveFailed().Remove(OnMoveFailed);
    utility = null;
  }

  void OnMoveFailed(int moveResult, IEntity vehicleUsed, bool isWaypointRelated, vector moveLocation)
  {
    if (!delivery) return;
    IEntity truck = delivery.truck;
    string at = "gone";
    if (truck) at = string.Format("%1 bearing %2", truck.GetOrigin(), Math.Round(truck.GetYawPitchRoll()[0]));
    Print(string.Format("[Stavka] Logistics: %1 task %2: the game's group move failed (%3), stage %4, vehicle is the truck %5, waypoint related %6, move location %7, truck %8, goal %9.", delivery.faction, delivery.taskId, typename.EnumToString(EMoveError, moveResult), delivery.stage, truck && vehicleUsed == truck, isWaypointRelated, moveLocation, at, delivery.target), LogLevel.WARNING);
    // Besides the line above, only recorded here (no order is given and no
    // waypoint added or removed in this callback): a stock STUCK of this
    // delivery's own truck on its current drive order, that order's waypoint
    // still the group's current one, the move location its issued point, and
    // the order issued on an earlier game time than this event.
    // Limitation: the event names no waypoint, so a STUCK of an earlier order
    // to the same point, delivered after a newer order was issued on a later
    // tick, cannot be told apart from one of the newer order. Its effect is
    // bounded: it only marks the next boarding tries as recovery tries, which
    // still need 30 s of idle evidence to end early.
    // UNREACHABLE of the same current drive order is recorded the same way:
    // the game's path finding has no way to the point. Watch acts on it.
    if (moveResult != EMoveError.STUCK && moveResult != EMoveError.UNREACHABLE) return;
    if (!truck || !isWaypointRelated) return;
    // The same said of the squad as a whole: no vehicle is named.
    if (moveResult == EMoveError.UNREACHABLE && !vehicleUsed && vector.DistanceXZ(moveLocation, delivery.issuedPoint) <= 1) delivery.refusedOrder = delivery.orders;
    if (vehicleUsed != truck) return;
    if (delivery.stage != "to_site" && delivery.stage != "to_load") return;
    float now = StavkaHqSquads.Now();
    if (delivery.issuedAt < 0 || now <= delivery.issuedAt) return;
    // Of a back-off's own move too.
    if (moveResult == EMoveError.STUCK) delivery.putOut = delivery.orders;
    if (!delivery.group || !delivery.current || delivery.group.GetCurrentWaypoint() != delivery.current) return;
    if (vector.DistanceXZ(moveLocation, delivery.issuedPoint) > 1) return;
    if (moveResult == EMoveError.UNREACHABLE)
    {
      delivery.unreachableOrder = delivery.orders;
      return;
    }
    delivery.stuckOrder = delivery.orders;
    delivery.stuckAt = now;
    Print(string.Format("[Stavka] Logistics: %1 task %2: recorded the stock STUCK of this truck on drive order %3 (%4) at %5 s.", delivery.faction, delivery.taskId, delivery.orders, delivery.stage, delivery.stuckAt), LogLevel.NORMAL);
  }

  void ~StavkaHqMoveFailedWatch()
  {
    Unwatch();
  }
}

class StavkaHqDelivery
{
  string faction;
  string taskId;
  vector sitePos;
  vector placePos;
  float needed;
  Vehicle truck;
  string squadId;
  SCR_AIGroup group;
  // The lease is ours until Return or until the squad executor ends it.
  bool leased;
  // crew (leased, waiting for a living member), board, to_load, loading,
  // to_site, offered, paused (control lapsed, may
  // resume), halted (ordering stopped, awaiting Done), done
  string stage = "board";
  // The truck was turned to its way out, or left as it stood (Face).
  bool faced;
  ref array<AIWaypoint> mine = {};
  AIWaypoint current;
  SCR_CampaignMilitaryBaseComponent loadBase;
  vector target;
  float targetRadius;
  float bestDistance = float.MAX;
  float sinceProgress;
  float stopped;
  int retries;
  float loadedFrom;
  // Seconds a boarding or load waypoint has been pending without progress.
  float waited;
  float loadedLast;
  // A load base that stops serving is replaced once, then given up.
  int replans;
  // paused: the stage to pick up again when Stavka is back in control.
  string resume;
  // Seconds spent paused, or halted while Stavka is in control.
  float idle;
  // Exactly the agents this delivery kept off the AI's maximum LOD, once each.
  ref array<AIAgent> lodAgents = {};
  // Real progress for the capacity line, from the lease on: the truck at
  // least 10 m closer to the current goal than ever (the best is reset only
  // when the goal changes, never by a re-issued move), a boarding with a
  // squad driver, or supplies loaded.
  float leasedAt = -1;
  float progressAt = -1;
  vector goal;
  float goalBest = float.MAX;
  float capacityAt = -1;
  string why = "-";
  // Sparse driving evidence and the driver's presence en route.
  float driveLogBest = float.MAX;
  float driveLogAt = -1;
  float noDriver;
  int reboards;
  // Moves clear of the HQ point after stopping on top of it.
  int reparks;
  // Continuous crewed standstill inside the parking band around the HQ
  // point (PARK_MIN..PARK_RADIUS), measured in game time from the first
  // valid observation (no credit for it): the drive order it belongs to,
  // the first and last valid sample, their count and the widest gap. Any
  // invalid or missing sample, new order, stage change or loss of control
  // starts it again.
  int orders;
  int parkOrder = -1;
  float parkFirstAt = -1;
  float parkLastAt = -1;
  int parkSamples;
  float parkMaxGap;
  // The issued drive point (after any road snap) of the current order, kept
  // after the waypoint is removed.
  vector issuedPoint;
  float issuedRadius;
  // The site leg's own stall budget, apart from the boarding and load
  // counters: the one new move and the detour allowance survive reboarding,
  // resume and retargets.
  int siteRetries;
  float siteDetour;
  // A near-site stall's one new move took another parking approach, at most
  // once per delivery: the point, the failed issued point it avoids, how it
  // was chosen. From then on progress no longer renews the site's new move.
  bool altPark;
  vector altPoint;
  vector altFailed;
  string altWhy;
  // A stock STUCK of this truck on drive order stuckOrder (-1: none), when
  // and where; recorded by the move-failed callback, never acted on there.
  // Boarding tries made while that order is still the last one issued (no
  // drive since, no pause) are a recovery after it.
  int stuckOrder = -1;
  float stuckAt = -1;
  // The drive order on which the game gave up on this truck and ordered the
  // crew out (-1: none). Once they are in again it is backed off first.
  int putOut = -1;
  // The drive order the game reported UNREACHABLE for this truck (-1: none).
  int unreachableOrder = -1;
  // The same for the squad as a whole, how many orders in a row the game
  // ended so with the truck on one spot, and that spot.
  int refusedOrder = -1;
  int refusals;
  vector refusedAt;
  // Is the crewed truck getting anywhere at all on its way.
  ref StavkaHqTruckJam jam = new StavkaHqTruckJam();
  // The truck waits for a soldier at a gate; where, and the seconds it has
  // waited at that place.
  bool atGate;
  vector gatePlace;
  int gateWaited;
  // Game time the current drive order was issued (-1: none).
  float issuedAt = -1;
  // Where the truck stood then; whether it has moved since; and whether the
  // order was already given again because it had not (Starting).
  vector issuedFrom;
  bool departed;
  bool repeated;
  // The game ended a drive order: whoever is on foot now moves as one of the
  // truck's crew (Along).
  bool along;
  bool recovery;
  // Inside a recovery try only: continuous positive evidence that the group
  // get-in is pending while the on-foot crew, the leader among them, stands
  // idle and safe with membership and seats unchanged, in game time from the
  // first valid sample. At the first sample: the leader, the truck's place,
  // each member (in group order) with the vehicle it is in, its place and
  // its distance to the truck, and each truck slot with its occupant; the
  // members' places at the last sample.
  float idleFirstAt = -1;
  float idleLastAt = -1;
  int idleSamples;
  float idleMaxGap;
  IEntity idleLeader;
  vector idleTruckAt;
  ref array<IEntity> idleMembers = {};
  ref array<IEntity> idleVehicles = {};
  ref array<vector> idleFirst = {};
  ref array<float> idleFirstDistance = {};
  ref array<vector> idleLast = {};
  ref array<BaseCompartmentSlot> idleSlots = {};
  ref array<IEntity> idleOccupants = {};
  // Tries ended early on that evidence, and the last one's evidence line.
  int idleEnds;
  string idleEvidence;
  float idleEndFirstAt = -1;
  float idleEndSpan;
  int idleEndSamples;
  float idleEndGap;
  float idleEndStuckAt = -1;
  // The current boarding waypoint and how it left the group's list:
  // completed, removed, or "" while pending.
  AIWaypoint boardWaypoint;
  string boardEnd;
  // The AI actions last logged while boarding (diagnostics, logged on change).
  string boardActions;
  float actionsAt = -1;
  // A failed boarding try waits this long (from settleAt) for a stock
  // unsafe-area reaction of a member to end before the next try.
  float settleAt = -1;
  // The run from danger each soldier is on, and since when (EndFlights).
  ref map<IEntity, SCR_AIMoveFromDangerBehavior> flights = new map<IEntity, SCR_AIMoveFromDangerBehavior>();
  ref map<IEntity, float> flightSince = new map<IEntity, float>();
  // Seconds the first boarding waited for the squad to come together.
  float gathered;
  // The squad's walk to the truck (Walk): since when, how long it may take,
  // when it was last ordered, when the first soldier was there, how near the
  // squad has come and when it last came nearer, and that it is over.
  float walkFrom = -1;
  float walkLimit;
  float walkOrderAt;
  float walkThereAt = -1;
  float walkBest;
  float walkAt;
  bool walked;
  // Detour evidence for one drive goal: where the truck stood when the
  // stall window last began, and detour time already granted.
  vector stallAnchor;
  float windowAt = -1;
  float detourSpent;
  ref StavkaHqMoveFailedWatch moveFailed = new StavkaHqMoveFailedWatch();
  // The next or current boarding try completes on the leader (stock
  // EAIWaypointCompletionType.Leader) instead of All: a disclosed
  // adaptation, only after All failed with the real leader at the truck and
  // a non-leader member held by the stock unsafe-area reaction or apart from
  // it, or after a walk that not everybody ended. The leader must then be in
  // this truck for any leg.
  bool leaderGate;
  // Seconds a try that ended on the leader has waited for the driver.
  int climbing;
  // Seconds of this try with some of the squad in the cab and nobody at the wheel.
  int wheelEmpty;
  // The receipt of the offer: the truck and its box, read right before
  // OfferTruck (before construction places anything).
  IEntity offeredTruck;
  float offeredBox = -1;
  float offeredPool = -1;
  // The load's receipt: the base and the box before and after.
  string loadBaseName;
  // The replication id of the truck the load filled, taken at the load.
  RplId loadTruckId = RplId.Invalid();
  float baseBefore = -1;
  float baseAfter = -1;
  // What the game's regular supplies had brought to that base before it.
  float incomeBefore;
  float boxBefore = -1;
  float boxAfter = -1;
  // A load is open from Load until its receipt; -1 amounts mean unreadable,
  // never open. The receipt's verdict: ok, unverified (the truck or its box
  // could not be read) or invalid (supply from nowhere).
  bool loadOpen;
  string loadVerdict;
}

// Where a headquarters' engineer truck was put down, looked at once per match.
class StavkaHqBerth
{
  string faction;
  Vehicle truck;
  vector from;
  vector stood[4];
  // A better place is known, and the truck could not change to it yet.
  bool waits;
  // The other starting vehicles, where the game put them, and the one whose
  // place is read (-1: the truck's own).
  ref array<Vehicle> others = {};
  ref array<vector> places = {};
  int next = -1;
  ref StavkaHqSiteWay way;
  // Why it stays for now, each said once.
  string told;
  bool done;

  void Read(vector place)
  {
    way = new StavkaHqSiteWay();
    way.at = place;
    way.standing = true;
  }
}

class StavkaHqLogistics : StavkaHqTruckSource
{
  static const ResourceName GET_IN_WAYPOINT = "{A201D854142CB8F0}PrefabsEditable/Auto/AI/Waypoints/E_AIWaypoint_GetInSelected.et";
  static const ResourceName MOVE_WAYPOINT = "{FFF9518F73279473}PrefabsEditable/Auto/AI/Waypoints/E_AIWaypoint_Move.et";
  static const ResourceName LOAD_WAYPOINT = "{B55B4BB9A24B63AF}PrefabsEditable/Auto/AI/Waypoints/E_AIWaypoint_LoadSupplies.et";
  static const string LESSEE = "logistics";
  // The provider reaches 35 m; construction asks for 30.
  static const float PARK_RADIUS = 30;
  // The truck counts as an obstruction to the HQ: it parks clear of the point,
  // aiming for PARK_OFFSET from it on the side it comes from.
  static const float PARK_MIN = 12;
  static const float PARK_OFFSET = 20;
  static const float PARK_TOLERANCE = 8;
  // A stall this close to the HQ point is near-site: its one new move takes
  // another legal parking approach instead of repeating the same target.
  static const float NEAR_SITE = 60;
  // The other approach's waypoint completes within this, and the waypoint
  // sits so that its whole completion circle stays in the parking band:
  // PARK_MIN + ALT_COMPLETION .. PARK_RADIUS - ALT_COMPLETION from the point.
  static const float ALT_COMPLETION = 4;
  // Clear of the target that failed, by at least this.
  static const float ALT_DISTINCT = 8;
  // Land for a parking point without a road: dry and at most this rise per
  // metre between samples 3 m apart.
  static const float ALT_SLOPE = 0.25;
  static const float TICK_SECONDS = 1;
  // A drive that gets no closer by 10 m in this time gets one new move, then is given up.
  static const float STALL_SECONDS = 120;
  static const float STALL_PROGRESS = 10;
  // A stall window in which the truck moved at least this far without
  // getting closer is a detour, granted up to DETOUR_SECONDS per goal.
  static const float DETOUR_METRES = 50;
  static const float DETOUR_SECONDS = 360;
  // From a drive order until the truck has moved this far it is only starting:
  // standing still is no jam before START_SECONDS (seen: about 10 s, the
  // driver's path, the handbrake and the engine come first).
  static const float START_METRES = 1;
  static const float START_SECONDS = 20;
  // The most a truck waits at one gate, over all tries. The game prefers a
  // soldier on foot to one in the truck, from up to about 400 m away.
  static const int GATE_SECONDS = 120;
  static const float STOPPED_SPEED = 0.5;
  static const float STOPPED_SECONDS = 3;
  // Standstill samples further apart than this are a missing sample.
  static const float PARK_SAMPLE_GAP = 1.5;
  // A recovery boarding try after a stock STUCK ends early after this much
  // game time of continuous idle evidence (BoardIdle); idle members move at
  // most IDLE_STEP between samples, IDLE_DRIFT from their first place, and
  // never IDLE_CLOSER nearer the truck than they were at the first sample.
  static const float IDLE_SECONDS = 30;
  static const float IDLE_STEP = 0.3;
  static const float IDLE_DRIFT = 0.5;
  static const float IDLE_CLOSER = 0.1;
  // A boarding waypoint still pending after this counts as a failed try.
  static const float BOARD_SECONDS = 180;
  // Boarding tries before the delivery is given up as stuck.
  static const int BOARD_TRIES = 3;
  // A try that completes on the leader ends as he sits down, often while the
  // driver is still on his way in; a new order would call the driver back.
  static const int CLIMB_SECONDS = 30;
  // Some of the squad have sat in the cab beside the empty wheel for this long:
  // the soldier told to drive does not get in. The whole boarding, walk
  // included, took 12 to 62 s in 150 of 153.
  static const int WHEEL_SECONDS = 30;
  // The game's get-in command's completion radius (Commands.conf).
  static const float BOARD_RADIUS = 20;
  // How long a failed boarding try waits for a member's stock unsafe-area
  // reaction (SCR_CampaignBuildingLayoutComponent) to settle.
  static const float SETTLE_SECONDS = 45;
  // How long the first boarding waits for a soldier of a crew that just built
  // a base and is still far behind the others.
  static const float GATHER_SECONDS = 120;
  // A squad farther than this from the truck walks there before it boards.
  static const float WALK_METRES = 60;
  // To a point this far beside the truck, and everybody this near to it: so
  // within BOARD_RADIUS of the truck.
  static const float WALK_RADIUS = 10;
  // The walk may take one second for each metre (seen: 3 m/s) and
  // WALK_STALL_SECONDS. Coming WALK_PROGRESS nearer is progress; without any
  // for WALK_STALL_SECONDS it is ordered again. With the first soldier at the
  // truck, WALK_LAST_SECONDS without progress of the last one ends it.
  static const float WALK_PROGRESS = 10;
  static const float WALK_STALL_SECONDS = 60;
  static const float WALK_LAST_SECONDS = 20;
  static const float WALK_AGAIN_SECONDS = 10;
  // The stock load waypoint moves supplies every 2 s; no gain for this long
  // ends the load.
  static const float LOAD_SECONDS = 30;
  // A truck is left to the player who is in it, gets into it, or takes
  // supplies out of it: its box lost some with him this close, no longer ago
  // than this. One who only stands or spawns beside it holds nothing back:
  // somebody is at the headquarters most of the time, and its trucks stand there.
  static const float PLAYER_METRES = 15;
  static const float TAKING_SECONDS = 60;
  // Farther than this from its headquarters, and than LEFT_METRES from where
  // Stavka last stopped it, somebody else drove the truck there.
  static const float HOME_METRES = 150;
  static const float LEFT_METRES = 50;
  // That one is the side's again once it has stood there this long with nobody
  // in it, no living player within PLAYER_METRES and nothing taken from its box
  // or put into it: then he left it. But only where the nearest base is the
  // side's and no farther than a crew walks in about 6 minutes.
  static const float ALONE_SECONDS = 300;
  static const float ALONE_METRES = 1000;
  // A truck that ended stuck this often within STUCK_METRES of one place (say
  // in water, without a gearbox) is left alone until it has moved.
  static const int STUCK_TIMES = 2;
  // So many drive orders in a row that the game ended at once, having found no
  // way (UNREACHABLE), are its answer for the goal.
  static const int REFUSALS = 3;
  static const float STUCK_METRES = 20;
  // An empty truck this far off its way (the cosine, about 45 degrees) is
  // turned before the crew boards, unless it leans as far, and it needs this
  // much room.
  static const float FACING = 0.7;
  // No truck is turned or changes places before a player's eyes (Seen): not
  // with one within NEAR_METRES, who stands among the vehicles that move, nor
  // while one nearer than LOOK_METRES has it in view, within LOOK_COSINE (70
  // degrees) of where he looks and with nothing between. Once a drive from
  // where the truck stands has failed, only NEAR_METRES count: that it gets
  // away is worth more than that nobody sees it.
  static const float NEAR_METRES = 30;
  static const float LOOK_METRES = 100;
  static const float LOOK_COSINE = 0.34;
  static const float LOOK_ABOVE = 2;
  static const float FIT_METRES = 0.5;
  static const float FIT_ABOVE = 0.6;
  // Control lapsed this long: the lease goes back, nothing is left working.
  static const float PAUSE_SECONDS = 10;
  // Halted while Stavka is in control this long without construction's Done:
  // the lease goes back and the task is reported, so no build waits forever.
  static const float HALT_GRACE_SECONDS = 5;
  static const float CAPACITY_SECONDS = 30;
  // En route: a line per 200 m gained or 30 s; a wheel empty of the squad
  // for 10 s gets one new boarding, then the delivery is stuck.
  static const float DRIVE_LOG_METRES = 200;
  static const float DRIVE_LOG_SECONDS = 30;
  // The per-member AI action trace is printed on change, at most this often.
  static const float ACTIONS_LOG_SECONDS = 30;
  static const float NO_DRIVER_SECONDS = 10;

  protected static ref StavkaHqLogistics s_Instance;
  // Set once when a load gave the truck more than its base lost, or a gain
  // could not be matched to a base debit: the run is not evidence. It decides
  // nothing in the match: that one delivery ends, the next is offered as ever.
  // Scoped to the match: kept with the world it happened in, never cleared
  // while that world lives, and dropped (with a log line) only when a new
  // world starts the file again.
  protected static string s_Invalid;
  protected static IEntity s_InvalidMatch;
  // The game mode entity of the match this file runs in; a deleted entity
  // reads null, so a new world never matches an old one.
  protected static IEntity s_Match;
  static const string INVALID_MARKER = "RUN INVALID FOR VICTORY PROOF";
  protected ref array<ref StavkaHqSiteWay> m_Ways = {};
  protected ref StavkaHqRoads m_Roads;
  protected float m_JudgedAt = -1;
  // By faction: the navmesh around the place its truck stands on (Face).
  protected ref map<string, ref StavkaHqSiteWay> m_WaysOut = new map<string, ref StavkaHqSiteWay>();
  // By headquarters: whether its engineer truck can get out (Berths).
  protected ref map<IEntity, ref StavkaHqBerth> m_Berths = new map<IEntity, ref StavkaHqBerth>();
  // The point being judged, for whom, and the truck's way of reading the mesh.
  protected ref StavkaHqSiteWay m_Judging;
  protected string m_JudgingFor;
  protected AIPathfindingComponent m_JudgingWith;
  protected ref map<string, ref StavkaHqDelivery> m_Deliveries = new map<string, ref StavkaHqDelivery>();
  // Task ids already answered with a reason: reported once, never retried.
  protected ref map<string, string> m_Refused = new map<string, string>();
  // Where each truck stood when Stavka last stopped ordering it (Halt), or
  // where a squad still in it took it since (Follow).
  protected ref map<IEntity, vector> m_Left = new map<IEntity, vector>();
  // Where a truck last ended stuck, and how often in a row it did there.
  protected ref map<IEntity, vector> m_StuckAt = new map<IEntity, vector>();
  protected ref map<IEntity, int> m_StuckTimes = new map<IEntity, int>();
  // Why no truck can be bought, as last logged, per faction.
  protected ref map<string, string> m_Unsold = new map<string, string>();
  // The trucks held back from the game's clean-up (Keep).
  protected ref set<IEntity> m_Kept = new set<IEntity>();
  // What each free truck's box held a second ago, and when a player last took
  // supplies out of it (Taking).
  protected ref map<IEntity, float> m_Had = new map<IEntity, float>();
  protected ref map<IEntity, float> m_TakenAt = new map<IEntity, float>();
  // What the box of a truck held before a player put supplies into it: more
  // than that is his load, and the truck stays his (Taking).
  protected ref map<IEntity, float> m_Loaded = new map<IEntity, float>();
  // Since when a truck that somebody drove off stands there alone (Alone).
  protected ref map<IEntity, float> m_AloneSince = new map<IEntity, float>();
  // The trucks that changed places after a failed drive: their next turn too
  // is held only by a player within NEAR_METRES.
  protected ref set<IEntity> m_Freed = new set<IEntity>();

  //------------------------------------------------------------------------------------------------
  // Life cycle: the game mode starts and stops it on the server (bottom of this file).

  static void Start(IEntity gameMode)
  {
    // An instance left by a world that ended without its game mode's end.
    if (s_Instance && s_Match != gameMode) Stop("a new match started");
    if (s_Instance) return;
    s_Match = gameMode;
    // A previous match's verdict is never inherited by a new world.
    if (!s_Invalid.IsEmpty() && (!s_InvalidMatch || s_InvalidMatch != s_Match))
    {
      Print("[Stavka] Logistics: a new match starts; the previous match's invalid state (" + s_Invalid + ") is not carried over.", LogLevel.NORMAL);
      s_Invalid = "";
      s_InvalidMatch = null;
    }
    s_Instance = new StavkaHqLogistics();
    StavkaHq.GetOnSeatChanged().Insert(s_Instance.OnSeatChanged);
    StavkaHq.GetOnReleased().Insert(s_Instance.OnReleased);
    StavkaHqSquads.GetOnLeaseEnded().Insert(s_Instance.OnLeaseEnded);
    GetGame().GetCallqueue().CallLater(s_Instance.Tick, TICK_SECONDS * 1000, true);
    StavkaHqConstruction.RegisterTruckSource(s_Instance);
  }

  static void Stop(string why)
  {
    if (!s_Instance) return;
    StavkaHqConstruction.RegisterTruckSource(null);
    GetGame().GetCallqueue().Remove(s_Instance.Tick);
    GetGame().GetCallqueue().Remove(s_Instance.Explore);
    GetGame().GetCallqueue().Remove(s_Instance.Judge);
    StavkaHq.GetOnSeatChanged().Remove(s_Instance.OnSeatChanged);
    StavkaHq.GetOnReleased().Remove(s_Instance.OnReleased);
    StavkaHqSquads.GetOnLeaseEnded().Remove(s_Instance.OnLeaseEnded);
    foreach (string key, StavkaHqDelivery delivery : s_Instance.m_Deliveries)
    {
      s_Instance.Halt(delivery, why);
      s_Instance.ReturnLease(delivery);
    }
    s_Instance = null;
  }

  //------------------------------------------------------------------------------------------------
  // StavkaHqTruckSource: called by construction.

  // Cheap and side-effect free: a free truck or a depot that sells one, a squad the executor
  // would lease now, and enough supplies in the truck or at a friendly base.
  // When the squad would be recruited, its price is counted against the base
  // that pays it, so the same supplies are never promised twice.
  override bool Ready(string faction, vector placePos, int supplies, out string why)
  {
    why = "";
    Vehicle truck = FindTruck(faction);
    StavkaHqDepot depot;
    if (!truck)
    {
      string unsold;
      depot = ForSale(faction, placePos, null, 0, unsold);
      if (unsold != "" && unsold != m_Unsold.Get(faction)) Print("[Stavka] Logistics: " + faction + ": no engineer truck is free and none can be bought: " + unsold + ".", LogLevel.NORMAL);
      m_Unsold.Set(faction, unsold);
    }
    if (!truck && !depot)
    {
      why = "no_truck";
      return false;
    }
    vector at;
    if (truck) at = truck.GetOrigin();
    else at = depot.slot.GetOwner().GetOrigin();
    NavmeshWorldComponent mesh = StavkaHqSiteWay.Mesh();
    if (mesh) WayOut(faction, at).Loaded(mesh, StavkaHqSquads.Now());
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
    string squadWhy;
    SCR_CampaignMilitaryBaseComponent payer;
    int price;
    if (!squads || !squads.WorkerAvailable(at, squadWhy, payer, price))
    {
      why = "no_squad";
      return false;
    }
    // A bought truck comes with an empty box.
    if (!truck)
    {
      depot = ForSale(faction, placePos, payer, price, squadWhy);
      if (!depot || !FindLoadBase(faction, at, supplies, payer, price, depot)) why = "no_supplies";
      return why == "";
    }
    float have = Supplies(truck);
    if (have < supplies && (BoxFault(truck, true) != "" || !FindLoadBase(faction, at, supplies - have, payer, price)))
    {
      why = "no_supplies";
      return false;
    }
    return true;
  }

  // Judged once per point and match, one point at a time and one a second at
  // most, a share each frame (Judge). The verdict is told from the seat's next
  // refresh on: an order that comes before it finds the options it was given for.
  override int Way(string faction, vector placePos)
  {
    return Judged(faction, placePos, FindTruck(faction));
  }

  // For a side without a truck: any vehicle at a headquarters, whosoever's, that
  // drives on the trucks' navmesh can read it.
  protected static AIPathfindingComponent Reader(notnull NavmeshWorldComponent mesh)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsHQ()) continue;
      array<IEntity> vehicles = {};
      base.StavkaStartingVehicles(vehicles);
      foreach (IEntity entity : vehicles)
      {
        AIPathfindingComponent paths = Paths(Vehicle.Cast(entity));
        if (paths && paths.GetNavmeshComponent() == mesh) return paths;
      }
    }
    return null;
  }

  protected int Judged(string faction, vector placePos, Vehicle truck)
  {
    StavkaHqSiteWay way = SiteWay(placePos);
    if (!way)
    {
      way = new StavkaHqSiteWay();
      way.at = placePos;
      m_Ways.Insert(way);
    }
    float now = StavkaHqSquads.Now();
    if (way.state != 0 && now < way.tellAt) return 0;
    if (way.state != 0) return way.state;
    NavmeshWorldComponent mesh = StavkaHqSiteWay.Mesh();
    AIPathfindingComponent paths = Paths(truck);
    if (!paths && mesh) paths = Reader(mesh);
    // Nothing to judge with: the truck the side buys will tell (Step).
    if (!mesh || !paths) return 1;
    if (!way.Loaded(mesh, now) || m_Judging || now - m_JudgedAt < TICK_SECONDS) return 0;
    m_JudgedAt = now;
    way.tellAt = now + TICK_SECONDS;
    m_Judging = way;
    m_JudgingFor = faction;
    m_JudgingWith = paths;
    GetGame().GetCallqueue().CallLater(Judge, 0, true);
    return 0;
  }

  // The truck stands, or will be sold, beside a base of its side and drives by
  // the roads from there: to the base it loads at when its box is short, then
  // to the site. One left on the way drives from where it stands.
  override int Mined(string faction, vector placePos, int supplies, out vector where)
  {
    Vehicle truck = FindTruck(faction);
    StavkaHqDepot depot;
    string unsold;
    if (!truck) depot = ForSale(faction, placePos, null, 0, unsold);
    if (!truck && !depot) return 0;
    vector at;
    if (truck) at = truck.GetOrigin();
    else at = depot.slot.GetOwner().GetOrigin();
    if (!m_Roads) m_Roads = new StavkaHqRoads();
    SCR_CampaignMilitaryBaseComponent start = FindLoadBase(faction, at, 0, null, 0);
    if (!start) return 0;
    vector from = at;
    if (vector.DistanceXZ(at, start.GetOwner().GetOrigin()) <= HOME_METRES) from = start.GetOwner().GetOrigin();
    float have = Supplies(truck);
    if (have < supplies)
    {
      SCR_CampaignMilitaryBaseComponent load = FindLoadBase(faction, at, supplies - have, null, 0, depot);
      if (load && load.GetOwner().GetOrigin() != from)
      {
        int mined = m_Roads.Mined(from, load.GetOwner().GetOrigin(), where);
        if (mined != 0) return mined;
        from = load.GetOwner().GetOrigin();
      }
    }
    return m_Roads.Mined(from, placePos, where);
  }

  // Every frame while a point is being judged. The truck may be lost first:
  // the rest is judged when the point is asked about again.
  protected void Judge()
  {
    if (m_JudgingWith) m_Judging.Judge(m_JudgingWith);
    if (m_JudgingWith && m_Judging.state == 0) return;
    GetGame().GetCallqueue().Remove(Judge);
    StavkaHqSiteWay way = m_Judging;
    m_Judging = null;
    if (way.state == 0) return;
    string verdict = "a truck can get to";
    if (way.state < 0) verdict = "no way for a truck to";
    if (way.state == 2) verdict = "no road near to tell if a truck can get to";
    Print("[Stavka] Logistics: " + m_JudgingFor + ": " + verdict + " the site at grid " + SCR_MapEntity.GetGridLabel(way.at) + ": " + way.evidence + ".", LogLevel.NORMAL);
  }

  protected StavkaHqSiteWay SiteWay(vector placePos)
  {
    foreach (StavkaHqSiteWay seen : m_Ways)
    {
      if (vector.DistanceXZ(seen.at, placePos) < 1) return seen;
    }
    return null;
  }

  // The navmesh around where the truck stands, or will be sold, asked for before a delivery
  // is offered (Ready), so that it is there when one starts.
  protected StavkaHqSiteWay WayOut(string faction, vector at)
  {
    StavkaHqSiteWay way = m_WaysOut.Get(faction);
    if (way && vector.DistanceXZ(way.at, at) < 1) return way;
    way = new StavkaHqSiteWay();
    way.at = at;
    m_WaysOut.Set(faction, way);
    return way;
  }

  // Turning round where it stands is the slowest part of many drives, and jams
  // the driver for good at some headquarters: the game puts every starting
  // vehicle down facing north, whatever stands there. So before the crew walks
  // to it or boards, once per delivery, a truck that faces away from its way is
  // turned on the spot, when it is empty and on its wheels, no player sees it
  // (Seen) and it fits.
  // False: its way out is still being read (Explore).
  protected bool Face(StavkaHqDelivery delivery)
  {
    Vehicle truck = delivery.truck;
    NavmeshWorldComponent mesh = StavkaHqSiteWay.Mesh();
    AIPathfindingComponent paths = Paths(truck);
    StavkaHqSiteWay way = WayOut(delivery.faction, truck.GetOrigin());
    array<IEntity> occupants = {};
    Occupants(truck, occupants);
    vector turned[4];
    float yaw;
    string kept = "";
    if (mesh && paths && way.Loaded(mesh, StavkaHqSquads.Now()) && !way.explored)
    {
      GetGame().GetCallqueue().Remove(Explore);
      GetGame().GetCallqueue().CallLater(Explore, 1, true);
      return false;
    }
    delivery.faced = true;
    if (!mesh || !paths || !way.Loaded(mesh, StavkaHqSquads.Now())) kept = "the vehicle navmesh around it is not loaded";
    else if (!occupants.IsEmpty()) kept = "somebody is in it";
    else if (truck.GetTransformAxis(1)[1] < FACING) kept = "it is not on its wheels";
    else kept = Seen(truck, Failed(truck) || m_Freed.Contains(truck));
    m_Freed.RemoveItem(truck);
    if (kept == "")
    {
      vector goal = delivery.placePos;
      // Within the load base it loads where it stands, and drives from there.
      if (delivery.loadBase && vector.DistanceXZ(truck.GetOrigin(), delivery.loadBase.GetOwner().GetOrigin()) > delivery.loadBase.GetRadius()) goal = delivery.loadBase.GetOwner().GetOrigin();
      vector exit = way.Out(paths, goal);
      if (exit == vector.Zero) kept = "no way out found";
      else
      {
        vector along = vector.Direction(truck.GetOrigin(), exit);
        yaw = along.ToYaw();
        along[1] = 0;
        vector nose = truck.GetTransformAxis(2);
        nose[1] = 0;
        if (vector.Dot(along.Normalized(), nose.Normalized()) >= FACING) kept = "it faces its way out";
        else
        {
          Math3D.AnglesToMatrix(Vector(yaw, 0, 0), turned);
          turned[3] = truck.GetOrigin();
          SCR_TerrainHelper.SnapAndOrientToTerrain(turned);
          if (!Fits(truck, turned)) kept = "something stands in the way of turning it to " + Math.Round(yaw).ToString() + " degrees";
        }
      }
    }
    if (kept != "")
    {
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": the truck at " + truck.GetOrigin().ToString() + " starts as it stands: " + kept + ".", LogLevel.NORMAL);
      return true;
    }
    float before = truck.GetYawPitchRoll()[0];
    PutDown(truck, turned);
    Print(string.Format("[Stavka] Logistics: %1 task %2: the empty truck at %3 is turned from %4 to %5 degrees, its way out.", delivery.faction, delivery.taskId, truck.GetOrigin(), Math.Round(before), Math.Round(yaw)), LogLevel.NORMAL);
    return true;
  }

  // Every frame while a delivery waits for it: a bit of one truck's way out.
  protected void Explore()
  {
    NavmeshWorldComponent mesh = StavkaHqSiteWay.Mesh();
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (delivery.stage != "crew" || delivery.faced || !delivery.truck) continue;
      StavkaHqSiteWay way = WayOut(delivery.faction, delivery.truck.GetOrigin());
      AIPathfindingComponent paths = Paths(delivery.truck);
      if (way.explored || !mesh || !paths || !way.Loaded(mesh, StavkaHqSquads.Now())) continue;
      way.Explore(paths);
      return;
    }
    foreach (IEntity home, StavkaHqBerth berth : m_Berths)
    {
      if (berth.done || !berth.way || berth.way.explored) continue;
      AIPathfindingComponent berthPaths = Paths(berth.truck);
      if (!mesh || !berthPaths || !berth.way.Loaded(mesh, StavkaHqSquads.Now())) continue;
      berth.way.Explore(berthPaths);
      return;
    }
    GetGame().GetCallqueue().Remove(Explore);
  }

  // The game puts a headquarters' starting vehicles down wherever it finds room
  // for one. At some headquarters the engineer truck then stands shut in by a
  // house, trees and the others, and the driver AI, who does not see parked
  // vehicles, drives into them until the delivery is given up. So once per
  // match, as soon as they are there, it is looked at whether any way leads from
  // the truck's place; if none does, it changes places with the first of the
  // others from whose place one does.
  protected void Berths()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    NavmeshWorldComponent mesh = StavkaHqSiteWay.Mesh();
    if (!campaign || !campaign.GetBaseManager() || !mesh) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsHQ() || !base.GetFaction() || !StavkaHq.ForFaction(base.GetFaction().GetFactionKey())) continue;
      StavkaHqBerth berth = m_Berths.Get(base.GetOwner());
      if (!berth)
      {
        berth = new StavkaHqBerth();
        berth.faction = base.GetFaction().GetFactionKey();
        array<IEntity> vehicles = {};
        base.StavkaStartingVehicles(vehicles);
        foreach (IEntity entity : vehicles)
        {
          Vehicle vehicle = Vehicle.Cast(entity);
          if (!vehicle) continue;
          if (!berth.truck && BoxFault(vehicle, false) == "") berth.truck = vehicle;
          else
          {
            berth.others.Insert(vehicle);
            berth.places.Insert(vehicle.GetOrigin());
          }
        }
        if (!berth.truck) continue;
        berth.from = berth.truck.GetOrigin();
        berth.truck.GetTransform(berth.stood);
        berth.Read(berth.from);
        m_Berths.Set(base.GetOwner(), berth);
      }
      if (!berth.done) Berth(berth, mesh);
    }
  }

  protected void Berth(StavkaHqBerth berth, NavmeshWorldComponent mesh)
  {
    if (!berth.truck || Destroyed(berth.truck))
    {
      berth.done = true;
      return;
    }
    // A truck that waits to change places may be taken by a delivery as it
    // stands. If that one fails and leaves it within STUCK_METRES of its place,
    // it changes places after all, and only players within NEAR_METRES hold
    // it then.
    float off = vector.DistanceXZ(berth.truck.GetOrigin(), berth.from);
    bool failed = berth.waits && off <= STUCK_METRES && Failed(berth.truck);
    if (Claimed(berth.truck))
    {
      if (!berth.waits) berth.done = true;
      return;
    }
    // Somebody drove it off, or it got away by itself.
    if (off > 1 && !failed)
    {
      berth.done = true;
      return;
    }
    bool gone = berth.next >= 0 && Gone(berth.others[berth.next], berth.places[berth.next]);
    if (!gone && !berth.way.explored)
    {
      if (!berth.way.Loaded(mesh, StavkaHqSquads.Now())) return;
      GetGame().GetCallqueue().Remove(Explore);
      GetGame().GetCallqueue().CallLater(Explore, 1, true);
      return;
    }
    string place = "[Stavka] Logistics: " + berth.faction + ": the engineer truck at " + berth.from.ToString();
    if (gone || !berth.way.Leads())
    {
      berth.next++;
      while (berth.next < berth.others.Count() && Gone(berth.others[berth.next], berth.places[berth.next])) berth.next++;
      if (berth.next < berth.others.Count())
      {
        berth.Read(berth.places[berth.next]);
        return;
      }
      berth.done = true;
      Print(place + " stands shut in, and no vehicle beside it has a better place.", LogLevel.WARNING);
      return;
    }
    if (berth.next < 0)
    {
      berth.done = true;
      return;
    }
    if (!Allowed(berth.faction)) return;
    Vehicle other = berth.others[berth.next];
    vector better[4];
    other.GetTransform(better);
    string kept = "";
    if (Manned(berth.truck) || Manned(other)) kept = "somebody is in it or in the vehicle whose place is better";
    else if (PlayerOwned(berth.truck) || PlayerOwned(other)) kept = "a player has it or the vehicle whose place is better";
    else kept = Seen(berth.truck, failed);
    if (kept == "") kept = Seen(other, failed);
    if (kept == "" && (!Fits(berth.truck, better, other) || !Fits(other, berth.stood, berth.truck))) kept = "another vehicle or somebody stands where one of the two would go";
    // It is tried again, also after a delivery that took the truck as it stands.
    if (kept != "")
    {
      berth.waits = true;
      if (berth.told.Contains(kept)) return;
      berth.told += kept;
      Print(place + " stands shut in, and stays there for now: " + kept + ".", LogLevel.WARNING);
      return;
    }
    berth.done = true;
    // What it failed at was the place it leaves.
    m_StuckTimes.Remove(berth.truck);
    if (failed) m_Freed.Insert(berth.truck);
    PutDown(berth.truck, better);
    PutDown(other, berth.stood);
    Print(place + " stood shut in; it changed places with " + other.GetPrefabData().GetPrefabName() + " at " + berth.way.at.ToString() + ", from where a way leads out.", LogLevel.NORMAL);
  }

  // For good: deleted, destroyed, or no longer where the game put it.
  protected static bool Gone(Vehicle vehicle, vector place)
  {
    return !vehicle || Destroyed(vehicle) || vector.DistanceXZ(vehicle.GetOrigin(), place) > 1;
  }

  protected static void PutDown(Vehicle vehicle, vector at[4])
  {
    vehicle.Teleport(at);
    // As the game does when it spawns it: the wheels settle on the ground.
    Physics physics = vehicle.GetPhysics();
    if (physics) physics.SetVelocity("0 -0.1 0");
  }

  // Would the truck stand there clear of everything but itself, FIT_METRES to
  // spare on each side? What is lower than its wheels are high does not count.
  // To change places with `other` it need only be clear of other vehicles and
  // people: the game chose both places, but not what came to stand there since.
  protected static bool Fits(Vehicle truck, vector at[4], Vehicle other = null)
  {
    float spare = FIT_METRES;
    if (other) spare = 0;
    vector mins, maxs;
    truck.GetBounds(mins, maxs);
    TraceOBB trace = new TraceOBB();
    trace.Mat[0] = at[0];
    trace.Mat[1] = at[1];
    trace.Mat[2] = at[2];
    trace.Start = at[3];
    trace.Mins = Vector(mins[0] - spare, FIT_ABOVE, mins[2] - spare);
    trace.Maxs = Vector(maxs[0] + spare, maxs[1], maxs[2] + spare);
    trace.Flags = TraceFlags.ENTS;
    trace.LayerMask = EPhysicsLayerPresets.Projectile;
    array<IEntity> own = {};
    own.Insert(truck);
    SCR_EntityHelper.GetHierarchyEntityList(truck, own);
    if (other)
    {
      own.Insert(other);
      SCR_EntityHelper.GetHierarchyEntityList(other, own);
    }
    trace.ExcludeArray = own;
    if (other) GetGame().GetWorld().TracePosition(trace, CameThere);
    else GetGame().GetWorld().TracePosition(trace, null);
    return trace.TraceEnt == null;
  }

  // A vehicle, or somebody alive on foot.
  protected static bool CameThere(notnull IEntity entity, vector start = "0 0 0", vector dir = "0 0 0")
  {
    IEntity root = entity.GetRootParent();
    return Vehicle.Cast(root) || Alive(root);
  }

  protected static AIPathfindingComponent Paths(Vehicle truck)
  {
    if (!truck) return null;
    AICarMovementComponent car = AICarMovementComponent.Cast(truck.FindComponent(AICarMovementComponent));
    if (!car) return null;
    return car.GetPathfindingComponent();
  }

  override void Want(string faction, string taskId, vector sitePos, vector placePos, int supplies)
  {
    string key = Key(faction, taskId);
    // Asked again after a player ended the first delivery (Done).
    if (m_Refused.Get(key) == AGAIN) m_Refused.Remove(key);
    else if (m_Deliveries.Contains(key) || m_Refused.Contains(key)) return;

    StavkaHqDelivery delivery = new StavkaHqDelivery();
    delivery.faction = faction;
    delivery.taskId = taskId;
    delivery.sitePos = sitePos;
    delivery.placePos = placePos;
    delivery.needed = supplies;
    delivery.stage = "halted";
    m_Deliveries.Set(key, delivery);

    // Not in control: nothing is reported now (a player may hold the task);
    // Settle reports it once Stavka is back, unless construction's Done comes.
    if (!Allowed(faction)) return;

    delivery.truck = FindTruck(faction);
    string unsold;
    if (!delivery.truck) delivery.truck = Buy(faction, taskId, placePos, unsold);
    if (!delivery.truck)
    {
      Unavailable(delivery, "no_truck", "no engineer truck of " + faction + " is free (intact, nobody alive in it, where the game or Stavka left it, not stuck there twice, no player beside it, owned by no player, not used by a transport group), and none can be bought: " + unsold);
      return;
    }

    // A short truck must be loadable by the game's own path before anything
    // is borrowed or spent for it.
    float boxed = Supplies(delivery.truck);
    if (boxed < delivery.needed)
    {
      string boxWhy = BoxFault(delivery.truck, true);
      if (boxWhy != "")
      {
        Unavailable(delivery, "no_supplies", boxWhy);
        return;
      }
    }

    // Lease first: a squad recruited for the task is paid before the load base
    // is chosen, so the base is judged on what it holds after that.
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(faction);
    string leaseWhy = "squad execution is not running for " + faction;
    if (squads) delivery.squadId = squads.Lease(LESSEE, delivery.truck.GetOrigin(), taskId, leaseWhy);
    if (delivery.squadId != "")
    {
      delivery.leased = true;
      delivery.leasedAt = StavkaHqSquads.Now();
      delivery.progressAt = delivery.leasedAt;
      delivery.group = squads.LeasedGroup(delivery.squadId);
    }
    if (!delivery.group)
    {
      Unavailable(delivery, "no_squad", "no " + faction + " squad is free to drive the truck (" + leaseWhy + ")");
      return;
    }

    float have = Supplies(delivery.truck);
    if (have < delivery.needed)
    {
      delivery.loadBase = FindLoadBase(faction, delivery.truck.GetOrigin(), delivery.needed - have, null, 0);
      if (!delivery.loadBase)
      {
        Unavailable(delivery, "no_supplies", string.Format("the truck holds %1 of %2 supplies and no %3 base can cover the rest", have, delivery.needed, faction));
        return;
      }
    }

    string kind = "starter";
    if (Home(faction) && Home(faction).m_StavkaBought == delivery.truck) kind = "bought";
    if (Home(faction) && DrivenOff(delivery.truck, Home(faction))) kind += " (driven off by somebody and left)";
    Print(string.Format("[Stavka] Logistics: %1 task %2: %7 truck %3 with %4 supplies, %5 m from the placement point; squad %6 boards it once a member of it is alive.", faction, taskId, delivery.truck.GetPrefabData().GetPrefabName(), Amounts(delivery.truck), vector.DistanceXZ(delivery.truck.GetOrigin(), placePos), delivery.squadId, kind), LogLevel.NORMAL);
    // No order yet: the first one goes out from Step once the squad has a
    // living member (a recruit may still be in the engine's spawn queue).
    PutOutDead(delivery.truck);
    delivery.stage = "crew";
  }

  // Per-task numbers for hq.tasks activity while the truck is on its way
  // (before an accepted offer): trucks held for the task (0 or 1), the supplies
  // in its box once parked in reach, and the leased squad with its living
  // members as the engine reports them. Halted, offered or done: all 0.
  override void Activity(string faction, string taskId, out int vehicles, out float delivered, out int groups, out int membersAlive)
  {
    vehicles = 0;
    delivered = 0;
    groups = 0;
    membersAlive = 0;
    StavkaHqDelivery delivery = m_Deliveries.Get(Key(faction, taskId));
    if (!delivery || !delivery.truck || delivery.stage == "done" || delivery.stage == "halted" || delivery.stage == "offered" || delivery.stage == "paused") return;
    vehicles = 1;
    if (vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.placePos) <= PARK_RADIUS) delivered = Supplies(delivery.truck);
    if (!delivery.leased || !delivery.group) return;
    groups = 1;
    membersAlive = AliveMembers(delivery.group);
  }

  // Construction asks this right before placing the HQ from the truck.
  override bool Usable(IEntity truck, out string why)
  {
    why = "the truck is gone";
    Vehicle vehicle = Vehicle.Cast(truck);
    if (!vehicle) return false;
    why = "the truck was destroyed";
    if (Destroyed(vehicle)) return false;
    why = Unusable(vehicle);
    if (why == "") why = BoxFault(vehicle, false);
    return why == "";
  }

  // Construction is finished with the task. Before an accepted offer the lease
  // is still ours and this is its one Return; after it, construction returns it.
  override void Done(string faction, string taskId, string why)
  {
    if (why == AGAIN) m_Refused.Set(Key(faction, taskId), AGAIN);
    StavkaHqDelivery delivery = m_Deliveries.Get(Key(faction, taskId));
    if (!delivery || delivery.stage == "done") return;
    Halt(delivery, "construction is done (" + why + ")");
    ReturnLease(delivery);
    delivery.stage = "done";
  }

  // Why the run is not evidence (an unexplained refill), or "".
  static string Invalid()
  {
    if (!s_InvalidMatch || s_InvalidMatch != s_Match) return "";
    return s_Invalid;
  }

  // Marks the match invalid as evidence, once; the first reason stays.
  protected static void MarkInvalid(string reason)
  {
    if (Invalid().IsEmpty())
    {
      s_Invalid = reason;
      s_InvalidMatch = s_Match;
    }
    Print("[Stavka] Logistics: " + INVALID_MARKER + ": unexplained refill, " + reason + "; this delivery ends.", LogLevel.ERROR);
  }

  //------------------------------------------------------------------------------------------------
  // Events.

  protected void OnSeatChanged(string faction, string seat)
  {
    if (seat != "player") return;
    HaltFaction(faction, "a player took the commander seat");
  }

  protected void OnReleased(string faction, string why)
  {
    HaltFaction(faction, "the seat was released (" + why + ")");
  }

  // The executor took the squad back ("player" when a player took the squad):
  // it is no longer ours to order or return. Only this file's waypoints come
  // off the group, so whatever a player ordered stays. While Stavka still
  // commands the faction, construction is told once and cancels the task.
  // When the seat was taken or released, in either order with this event,
  // construction has stopped by itself, keeps the task live and calls Done.
  protected void OnLeaseEnded(string faction, string squadId, string lessee, string why)
  {
    if (lessee != LESSEE) return;
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (delivery.faction != faction || delivery.squadId != squadId || !delivery.leased) continue;
      delivery.leased = false;
      AllowMaxLOD(delivery);
      Halt(delivery, "the squad's lease ended (" + why + ")");
      UnwatchWaypoints(delivery.group);
      delivery.moveFailed.Unwatch();
      delivery.group = null;
      string code = "no_squad";
      if (why == "player") code = "player";
      if (delivery.stage != "done" && Allowed(faction)) Unavailable(delivery, code, "the squad's lease ended (" + why + ")");
    }
  }

  //------------------------------------------------------------------------------------------------
  // The delivery, one step a second.

  protected void Tick()
  {
    Follow();
    KeepTrucks();
    Berths();
    array<string> keys = {};
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries) keys.Insert(key);
    foreach (string key : keys)
    {
      StavkaHqDelivery delivery = m_Deliveries.Get(key);
      if (delivery) Step(delivery);
    }
  }

  protected void Step(StavkaHqDelivery delivery)
  {
    if (delivery.stage == "done") return;
    if (delivery.stage == "halted")
    {
      Settle(delivery);
      return;
    }

    string lost;
    // Offered: construction orders the crew; only the truck is still watched.
    if (delivery.stage == "offered")
    {
      lost = Lost(delivery);
      if (lost != "")
      {
        Halt(delivery, lost);
        Unavailable(delivery, Code(lost, "lost"), lost);
      }
      return;
    }

    // Nothing is reported while Stavka does not command the faction: a task a
    // player holds is never cancelled from here.
    if (!Allowed(delivery.faction))
    {
      Pause(delivery);
      return;
    }
    // The truck first, also when resuming: gone, destroyed or claimed by a
    // player during a pause gets no new order.
    lost = Lost(delivery);
    if (lost != "")
    {
      Halt(delivery, lost);
      Unavailable(delivery, Code(lost, "lost"), lost);
      return;
    }
    // The squad every second, before any order: still ours by the executor's
    // book, no player in or over it, no orders but ours.
    string crew = CrewFault(delivery);
    if (crew != "")
    {
      Halt(delivery, crew);
      Unavailable(delivery, Code(crew, "no_squad"), crew);
      return;
    }
    Progress(delivery);
    // A squad just recruited may have no member yet (the engine's spawn
    // queue): wait, ordering nothing and counting no timeout. The executor
    // ends the lease ("lost") if none appear.
    if (AliveMembers(delivery.group) == 0)
    {
      delivery.why = "crew_spawning";
      return;
    }
    // Members are here: the spawn wait is over (progressAt untouched).
    if (delivery.why == "crew_spawning") delivery.why = "-";
    EndFlights(delivery);
    if (delivery.stage == "paused")
    {
      Resume(delivery);
      return;
    }
    // A point offered while the side had no truck is judged with the one bought
    // for it, while its crew boards and loads.
    if (delivery.stage != "to_site" && Judged(delivery.faction, delivery.placePos, delivery.truck) < 0)
    {
      string shut = "no parking place around the HQ point joins a road";
      Halt(delivery, shut);
      Unavailable(delivery, "unreachable", shut);
      return;
    }
    // Members spawned late are kept active too, once each.
    if (delivery.stage != "crew") PreventMaxLOD(delivery);
    // Members are here: boarding starts, once; waiting was no attempt.
    if (delivery.stage == "crew")
    {
      if (delivery.gathered < GATHER_SECONDS && StavkaHqConstruction.Scattered(delivery.group))
      {
        if (delivery.gathered == 0) Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": the squad waits up to " + GATHER_SECONDS.ToString() + " s for its last soldier before it boards; not aboard: " + NotAboard(delivery) + ".", LogLevel.NORMAL);
        delivery.gathered += TICK_SECONDS;
        delivery.why = "crew_gathering";
        return;
      }
      if (delivery.why == "crew_gathering") delivery.why = "-";
      if (!delivery.faced)
      {
        if (!Face(delivery)) return;
        // The ground changes (a base is built beside it): the next one reads anew.
        m_WaysOut.Remove(delivery.faction);
      }
      float nearest;
      float farthest;
      if (Reach(delivery, nearest, farthest) && nearest > WALK_METRES) Walk(delivery, nearest);
      else Board(delivery);
      return;
    }
    if (delivery.stage == "walk")
    {
      Walking(delivery);
      return;
    }

    if (delivery.stage == "board")
    {
      if (!Driving(delivery)) return;
      // The stock load fills the group leader's vehicle: for a reload the
      // leader rides in this truck. Another bounded boarding try, no mount.
      // Every leg leaves with the real leader in this truck: the drive's
      // waypoint completes on the leader (below), and the stock load fills
      // the leader's vehicle.
      bool waitedOut = delivery.current && Pending(delivery, delivery.current);
      if (LeaderVehicle(delivery) != delivery.truck)
      {
        Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": the group leader is not aboard the truck (" + Seats(delivery) + " | " + Access(delivery) + ").", LogLevel.WARNING);
        if (waitedOut && LeaderNear(delivery) && DriverLeads(delivery)) return;
        if (++delivery.retries >= BOARD_TRIES)
        {
          string leg = "the drive to the site";
          if (Supplies(delivery.truck) < delivery.needed) leg = "the reload";
          string aboard = "the group leader could not board the truck for " + leg;
          Halt(delivery, aboard);
          Unavailable(delivery, "stuck", aboard);
          return;
        }
        Board(delivery);
        return;
      }
      delivery.retries = 0;
      delivery.progressAt = StavkaHqSquads.Now();
      delivery.why = "-";
      // Judged on the box now: the base chosen at Want may be gone by now.
      if (Supplies(delivery.truck) < delivery.needed)
      {
        if (KeepLoadBase(delivery)) DriveToLoad(delivery);
      }
      else
      {
        delivery.loadBase = null;
        DriveToPark(delivery);
      }
      return;
    }

    if (delivery.stage == "to_load")
    {
      // Captured, emptied or gone on the way: another base once, or give up.
      if (!KeepLoadBase(delivery)) return;
      if (Arrived(delivery, delivery.loadBase.GetRadius()))
      {
        // The game's load fills the group leader's current vehicle
        // (SCR_SuppliesTransferWaypointState.GetVehicleFromGroupLeader) from
        // the base the waypoint names: the leader must sit in this truck, and
        // the truck must be inside that base.
        if (LeaderVehicle(delivery) != delivery.truck)
        {
          if (++delivery.reboards > 1)
          {
            string away = "the group leader is not in the truck at the load base";
            Halt(delivery, away);
            Unavailable(delivery, "stuck", away);
            return;
          }
          Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": the group leader is not in the truck at the load base (" + Seats(delivery) + "); boarding again.", LogLevel.WARNING);
          delivery.retries = 0;
          Board(delivery);
          return;
        }
        float inside = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.loadBase.GetOwner().GetOrigin());
        if (inside > delivery.loadBase.GetRadius())
        {
          Watch(delivery);
          return;
        }
        Load(delivery);
      }
      else Watch(delivery);
      return;
    }

    if (delivery.stage == "loading")
    {
      // Never keep loading from a base that changed hands or vanished mid-load.
      string fault = LoadBaseFault(delivery, false);
      if (fault != "")
      {
        Halt(delivery, fault);
        Unavailable(delivery, "no_supplies", fault);
        return;
      }
      if (delivery.current && Pending(delivery, delivery.current) && LeaderVehicle(delivery) != delivery.truck)
      {
        Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": the group leader left the truck while loading; the load ends.", LogLevel.WARNING);
        RemoveMine(delivery);
      }
      // One transfer takes all the base can spare: the game's waypoint would
      // make another 2 s later, and so on until the truck is full.
      float loaded = Supplies(delivery.truck);
      if (loaded > delivery.loadedFrom && loaded >= delivery.needed) RemoveMine(delivery);
      if (delivery.current && Pending(delivery, delivery.current))
      {
        float now = Supplies(delivery.truck);
        delivery.why = "loading";
        if (now > delivery.loadedLast)
        {
          delivery.loadedLast = now;
          delivery.waited = 0;
          delivery.progressAt = StavkaHqSquads.Now();
          return;
        }
        delivery.waited += TICK_SECONDS;
        if (delivery.waited < LOAD_SECONDS) return;
        Print(string.Format("[Stavka] Logistics: %1 task %2: no supplies loaded for %3 s; the load ends.", delivery.faction, delivery.taskId, LOAD_SECONDS), LogLevel.WARNING);
        RemoveMine(delivery);
      }
      float have = Supplies(delivery.truck);
      // More in the truck than the base lost is supply from nowhere: stop.
      if (!CloseLoad(delivery, "ended"))
      {
        Halt(delivery, "unexplained refill");
        Unavailable(delivery, "no_supplies", "unexplained refill");
        return;
      }
      if (have < delivery.needed)
      {
        string shortWhy = string.Format("the truck holds %1 of %2 after loading", have, delivery.needed);
        delivery.why = "no_supplies";
        Halt(delivery, shortWhy);
        Unavailable(delivery, "no_supplies", shortWhy);
        return;
      }
      delivery.loadBase = null;
      delivery.retries = 0;
      // The leg to the load is over: a crew that left the truck on it, and
      // what the truck jammed at, do not count against the leg to the site.
      delivery.reboards = 0;
      delivery.jam.Forget();
      // The load is over: the reason ends with it (progressAt untouched).
      if (delivery.why == "loading") delivery.why = "-";
      DriveToPark(delivery);
      return;
    }

    if (delivery.stage == "to_site")
    {
      float fromPoint = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.placePos);
      // The offer needs STOPPED_SECONDS of game time between the first and
      // the latest of unbroken valid samples (crewed, standing, inside the
      // parking band itself, same order), whatever the drive's target; the
      // too-close repark keeps its own standstill count (Arrived), and a truck
      // that is only starting on such a move is not standing yet.
      bool inBand = fromPoint <= PARK_RADIUS && fromPoint >= PARK_MIN;
      float sampleAt = StavkaHqSquads.Now();
      if (!inBand || Speed(delivery.truck) > STOPPED_SPEED || !Crewed(delivery) || (delivery.parkOrder >= 0 && delivery.parkOrder != delivery.orders))
        ResetParked(delivery);
      else if (delivery.parkFirstAt < 0 || sampleAt - delivery.parkLastAt > PARK_SAMPLE_GAP)
      {
        delivery.parkOrder = delivery.orders;
        delivery.parkFirstAt = sampleAt;
        delivery.parkLastAt = sampleAt;
        delivery.parkSamples = 1;
        delivery.parkMaxGap = 0;
      }
      else
      {
        delivery.parkMaxGap = Math.Max(delivery.parkMaxGap, sampleAt - delivery.parkLastAt);
        delivery.parkLastAt = sampleAt;
        delivery.parkSamples++;
      }
      Arrived(delivery, PARK_RADIUS * 2);
      if (delivery.parkFirstAt >= 0 && delivery.parkLastAt - delivery.parkFirstAt >= STOPPED_SECONDS) Offer(delivery);
      else if (delivery.stopped >= STOPPED_SECONDS && fromPoint < PARK_MIN && !Starting(delivery, sampleAt)) Repark(delivery, fromPoint);
      else Watch(delivery);
    }
  }

  // Control lapsed (seat poll pending, capability withdrawn): this file's
  // waypoints come off at once; after PAUSE_SECONDS the lease goes back too,
  // but not while the seat is only lent (StavkaHqSquads.Lent).
  protected void Pause(StavkaHqDelivery delivery)
  {
    if (delivery.stage != "paused")
    {
      RemoveMine(delivery);
      if (delivery.stage == "loading" && !CloseLoad(delivery, "paused"))
      {
        Halt(delivery, "unexplained refill");
        Unavailable(delivery, "no_supplies", "unexplained refill");
        return;
      }
      delivery.resume = delivery.stage;
      delivery.stage = "paused";
      ResetParked(delivery);
      // A lapse ends any recovery after a STUCK.
      delivery.stuckOrder = -1;
      delivery.recovery = false;
      ResetIdle(delivery);
      delivery.idle = 0;
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + " paused at " + delivery.resume + ": Stavka is not in control of " + delivery.faction + ".", LogLevel.NORMAL);
      return;
    }
    delivery.idle += TICK_SECONDS;
    if (delivery.idle >= PAUSE_SECONDS && !StavkaHqSquads.Lent(delivery.faction)) ReturnLease(delivery);
    Capacity(delivery);
  }

  // Control is back before construction's Done: pick up the stage again, or,
  // with the squad already returned, report the task once.
  // Called only after Lost() found the truck usable and CrewFault() the
  // squad still ours, with a member alive.
  protected void Resume(StavkaHqDelivery delivery)
  {
    string stage = delivery.resume;
    StavkaHqConstruction.DeliveryGoesOn(delivery.faction, delivery.taskId);
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + " resumes at " + stage + ".", LogLevel.NORMAL);
    if (stage == "crew" || stage == "walk")
    {
      delivery.stage = "crew";
      // The pause was no time of the walk.
      delivery.walkFrom = -1;
      delivery.walkThereAt = -1;
      return;
    }
    if (stage == "board")
    {
      Board(delivery);
      return;
    }
    // A lapse can change who drives or leads: a drive leg resumes only with
    // a squad driver, and, after a Leader gate or for a reload, with the
    // leader in this truck; otherwise a bounded boarding first (every leg
    // needs both).
    if (!SquadDriver(delivery) || LeaderVehicle(delivery) != delivery.truck)
    {
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": on resume the truck lacks a squad driver or the leader (" + Seats(delivery) + "); boarding first.", LogLevel.WARNING);
      delivery.retries = 0;
      Board(delivery);
      return;
    }
    // A load leg is judged on the box now: a truck loaded enough before the
    // pause goes to the site.
    if ((stage == "to_load" || stage == "loading") && Supplies(delivery.truck) < delivery.needed)
    {
      delivery.stage = "to_load";
      if (KeepLoadBase(delivery)) DriveToLoad(delivery);
      return;
    }
    delivery.loadBase = null;
    DriveToPark(delivery);
  }

  // Why the squad may not be given an order now, or "": the lease is still
  // ours by the executor's own book and its group is the one we hold; no
  // player is in the group or controls a member (checked here as well, not
  // only at the executor's next poll); the group holds no order but ours, so
  // nothing is ever appended behind someone else's.
  protected static string CrewFault(StavkaHqDelivery delivery)
  {
    if (!delivery.leased || !delivery.group) return "the squad is no longer leased to logistics";
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(delivery.faction);
    if (!squads || squads.Lessee(delivery.squadId) != LESSEE || squads.LeasedGroup(delivery.squadId) != delivery.group) return "the squad is no longer leased to logistics";
    if (delivery.group.GetPlayerCount(true) > 0) return "a player is in the squad";
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    PlayerManager players = GetGame().GetPlayerManager();
    foreach (AIAgent agent : agents)
    {
      if (!agent || !players) continue;
      IEntity controlled = agent.GetControlledEntity();
      if (controlled && players.GetPlayerIdFromControlledEntity(controlled) > 0) return "a player controls a member of the squad";
    }
    array<AIWaypoint> orders = {};
    delivery.group.GetWaypoints(orders);
    foreach (AIWaypoint order : orders)
    {
      if (!delivery.mine.Contains(order)) return "the squad holds an order that is not logistics'";
    }
    return "";
  }

  protected static int AliveMembers(SCR_AIGroup group)
  {
    int alive;
    if (!group) return 0;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && Alive(agent.GetControlledEntity())) alive++;
    }
    return alive;
  }

  // Halted and waiting for construction's Done. While a player holds the
  // seat nothing happens here (construction's Stop sends Done). With Stavka in
  // control and no Done after HALT_GRACE_SECONDS, the lease goes back and
  // the task is reported once, so the only build cannot hang.
  protected void Settle(StavkaHqDelivery delivery)
  {
    if (!Allowed(delivery.faction))
    {
      delivery.idle = 0;
      return;
    }
    delivery.idle += TICK_SECONDS;
    if (delivery.idle < HALT_GRACE_SECONDS) return;
    ReturnLease(delivery);
    Unavailable(delivery, "no_squad", "the delivery stopped and construction did not finish the task");
  }

  // As the game's own resupply solver does before it boards a group
  // (SCR_ResupplyTaskSolver.PreventMaxLOD): with no player near, agents at the
  // maximum LOD are disabled and neither board nor drive. Each agent is
  // prevented once and remembered, so a retry never stacks a second call and a
  // member spawned late is added when first seen. AIAgent.PreventMaxLOD /
  // AllowMaxLOD are a per-agent switch (the stock SCR_AIToggleMaxLOD node
  // flips them), and nothing else in Stavka uses them on a leased squad.
  protected static void PreventMaxLOD(StavkaHqDelivery delivery)
  {
    if (!delivery.group) return;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    int nextToLast = AIAgent.GetMaxLOD() - 1;
    foreach (AIAgent agent : agents)
    {
      if (!agent || delivery.lodAgents.Contains(agent)) continue;
      if (agent.GetLOD() == AIAgent.GetMaxLOD()) agent.SetLOD(nextToLast);
      agent.PreventMaxLOD();
      delivery.lodAgents.Insert(agent);
    }
  }

  // Every agent this delivery prevented gets AllowMaxLOD once, whether it is
  // still in the group, the lease ended or the crew was handed over; no other
  // agent is touched. Called at Halt, OnLeaseEnded and ReturnLease (so at
  // Done and Stop): after an accepted offer the crew keeps it while
  // construction works, until construction's Done.
  protected static void AllowMaxLOD(StavkaHqDelivery delivery)
  {
    foreach (AIAgent agent : delivery.lodAgents)
    {
      if (agent) agent.AllowMaxLOD();
    }
    delivery.lodAgents.Clear();
  }

  // The vehicle the group leader sits in now, as the game's load reads it.
  protected static IEntity LeaderVehicle(StavkaHqDelivery delivery)
  {
    if (!delivery.group) return null;
    AIAgent leader = delivery.group.GetLeaderAgent();
    if (!leader) return null;
    ChimeraCharacter character = ChimeraCharacter.Cast(leader.GetControlledEntity());
    if (!character) return null;
    CompartmentAccessComponent access = character.GetCompartmentAccessComponent();
    if (!access) return null;
    return access.GetVehicleIn(character);
  }

  // The leader stood at the truck to the end of a whole boarding try and did
  // not get in, while a member of the squad holds the wheel. The game's AI
  // gives up on a door that opens against a rock or a wall ("Vehicle door
  // obstructed"), and another try meets the same door. So the driver leads
  // the squad from here, by the call the game makes when a leader falls
  // (SCR_AIGroup.SetNewConsciousLeader), and the same get-in order completes
  // on the leader: the game ends it itself and keeps the truck as the squad's
  // (removed instead, it drops the truck, and the driver gets out to walk).
  // Whoever is left outside follows on foot, as the fourth soldier always does.
  protected static bool DriverLeads(StavkaHqDelivery delivery)
  {
    BaseCompartmentSlot pilot = delivery.truck.GetPilotCompartmentSlot();
    if (!pilot || !pilot.GetOccupant() || !delivery.boardWaypoint) return false;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || agent.GetControlledEntity() != pilot.GetOccupant()) continue;
      string old = MemberId(delivery.group, delivery.group.GetLeaderEntity());
      string driver = MemberId(delivery.group, agent.GetControlledEntity());
      delivery.group.SetNewLeader(agent);
      if (LeaderVehicle(delivery) != delivery.truck) return false;
      Print(string.Format("[Stavka] Logistics: %1 task %2: adaptation: the driver %3 leads the squad from here; the leader %4 stood at the truck for %5 s and could not get in.", delivery.faction, delivery.taskId, driver, old, delivery.waited), LogLevel.WARNING);
      delivery.boardWaypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
      delivery.leaderGate = true;
      delivery.waited = 0;
      ResetIdle(delivery);
      return true;
    }
    return false;
  }

  // The same door, but it is the driver who stands outside: others sit
  // in the cab beside the empty wheel, and every try gives the wheel to the
  // one who cannot get in. So one of them moves over, by the call with which the
  // game's own AI changes seats (SCR_AIChangeCompartment), and the get-in order
  // completes on the leader, as above.
  protected static void TakeWheel(StavkaHqDelivery delivery)
  {
    BaseCompartmentSlot wheel = delivery.truck.GetPilotCompartmentSlot();
    if (!wheel || wheel.GetOccupant() || !delivery.boardWaypoint) return;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      ChimeraCharacter soldier = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!soldier || CompartmentAccessComponent.GetVehicleIn(soldier) != delivery.truck) continue;
      if (soldier.GetCharacterController().GetLifeState() != ECharacterLifeState.ALIVE) continue;
      delivery.wheelEmpty += TICK_SECONDS;
      if (delivery.wheelEmpty < WHEEL_SECONDS) return;
      delivery.wheelEmpty = 0;
      wheel.SetReserved(soldier);
      bool moves = soldier.GetCompartmentAccessComponent().GetInVehicle(delivery.truck, wheel, false, -1, ECloseDoorAfterActions.INVALID, false);
      Print(string.Format("[Stavka] Logistics: %1 task %2: adaptation: nobody took the wheel for %3 s beside a manned cab; %4 moves over to it from his seat (%5).", delivery.faction, delivery.taskId, WHEEL_SECONDS, MemberId(delivery.group, soldier), moves), LogLevel.WARNING);
      delivery.boardWaypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
      delivery.leaderGate = true;
      return;
    }
  }

  protected static bool SquadDriver(StavkaHqDelivery delivery)
  {
    if (!delivery.truck) return false;
    BaseCompartmentSlot pilot = delivery.truck.GetPilotCompartmentSlot();
    if (!pilot) return false;
    IEntity driver = pilot.GetOccupant();
    return driver && Member(delivery.group, driver);
  }

  // The goal the truck is going to now: the load base while a load is
  // pending, otherwise the placement point.
  protected static vector Goal(StavkaHqDelivery delivery)
  {
    if (delivery.loadBase && delivery.loadBase.GetOwner()) return delivery.loadBase.GetOwner().GetOrigin();
    return delivery.placePos;
  }

  protected static void Progress(StavkaHqDelivery delivery)
  {
    if (!delivery.truck) return;
    vector goal = Goal(delivery);
    float distance = vector.DistanceXZ(delivery.truck.GetOrigin(), goal);
    if (vector.DistanceXZ(goal, delivery.goal) > 1)
    {
      delivery.goal = goal;
      delivery.goalBest = distance;
    }
    else if (distance <= delivery.goalBest - STALL_PROGRESS)
    {
      delivery.goalBest = distance;
      delivery.progressAt = StavkaHqSquads.Now();
      // Measured progress resumed: no longer stalled, moving or not.
      if (delivery.why == "no_progress") delivery.why = "-";
      // Real progress toward the goal (never a re-issued move: goalBest is
      // kept) renews the drive's one new move.
      // The site's own move only before another parking approach was taken.
      if (delivery.stage == "to_load") delivery.retries = 0;
      if (delivery.stage == "to_site" && !delivery.altPark) delivery.siteRetries = 0;
    }
    Capacity(delivery);
  }

  // The capacity line, every CAPACITY_SECONDS while the lease is ours.
  protected static void Capacity(StavkaHqDelivery delivery)
  {
    if (!delivery.leased) return;
    float now = StavkaHqSquads.Now();
    if (delivery.capacityAt >= 0 && now - delivery.capacityAt < CAPACITY_SECONDS) return;
    delivery.capacityAt = now;
    string stage = "waiting";
    if (delivery.stage == "paused") stage = "paused";
    else if (delivery.current && Pending(delivery, delivery.current)) stage = "moving";
    int distance = -1;
    if (delivery.truck) distance = Math.Round(vector.DistanceXZ(delivery.truck.GetOrigin(), Goal(delivery)));
    float since = now - delivery.progressAt;
    if (delivery.progressAt < 0) since = 0;
    Print(string.Format("[Stavka] Capacity v1 lease f=%1 squad=%2 lessee=%3 task=%4 stage=%5 dist_m=%6 build=-1/-1 workers=0 since_progress_s=%7 why=%8", delivery.faction, delivery.squadId, LESSEE, delivery.taskId, stage, distance, Math.Round(since), delivery.why), LogLevel.NORMAL);
  }

  // Who sits where, for the log when boarding did not give us a driver.
  protected static string Seats(StavkaHqDelivery delivery)
  {
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(delivery.truck.FindComponent(BaseCompartmentManagerComponent));
    if (!compartments) return "no compartments";
    array<BaseCompartmentSlot> slots = {};
    compartments.GetCompartments(slots);
    string seats = "";
    foreach (BaseCompartmentSlot slot : slots)
    {
      IEntity occupant = slot.GetOccupant();
      string who = "empty";
      if (occupant && Member(delivery.group, occupant)) who = "squad";
      else if (occupant) who = "other";
      seats += slot.Type().ToString() + ":" + who + " ";
    }
    int inside;
    array<AIAgent> agents = {};
    if (delivery.group) delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      ChimeraCharacter character = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (character && character.IsInVehicle()) inside++;
    }
    return seats + string.Format("| %1 of %2 members in a vehicle, %3 m from the truck", inside, agents.Count(), vector.Distance(delivery.group.GetOrigin(), delivery.truck.GetOrigin()));
  }

  // How far the squad's nearest and farthest living members are from the
  // truck. False: nobody is alive.
  protected static bool Reach(StavkaHqDelivery delivery, out float nearest, out float farthest)
  {
    nearest = -1;
    farthest = -1;
    if (!delivery.group || !delivery.truck) return false;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || !Alive(agent.GetControlledEntity())) continue;
      float distance = vector.Distance(agent.GetControlledEntity().GetOrigin(), delivery.truck.GetOrigin());
      if (nearest < 0 || distance < nearest) nearest = distance;
      if (distance > farthest) farthest = distance;
    }
    return nearest >= 0;
  }

  // A squad far from its truck comes to it first, so that a boarding try's
  // time is for getting in and no new try breaks into the way. It walks to a
  // point beside the truck: the get-in order leads to the truck's middle, and
  // whoever gets there before the others is stuck against it, which ends the
  // order for all.
  protected void Walk(StavkaHqDelivery delivery, float nearest)
  {
    delivery.stage = "walk";
    delivery.walkOrderAt = StavkaHqSquads.Now();
    if (delivery.walkFrom < 0)
    {
      delivery.walkFrom = delivery.walkOrderAt;
      delivery.walkLimit = WALK_STALL_SECONDS + nearest;
      delivery.walkBest = nearest;
      delivery.walkAt = delivery.walkOrderAt;
    }
    PreventMaxLOD(delivery);
    vector truckAt = delivery.truck.GetOrigin();
    StavkaHqConstruction.LeadFromBehind(delivery.group, truckAt);
    vector side = delivery.group.GetOrigin() - truckAt;
    side[1] = 0;
    side.Normalize();
    vector beside = truckAt + side * WALK_RADIUS;
    beside[1] = GetGame().GetWorld().GetSurfaceY(beside[0], beside[2]);
    AIWaypoint waypoint = SpawnWaypoint(MOVE_WAYPOINT, beside);
    if (!waypoint)
    {
      Board(delivery);
      return;
    }
    waypoint.SetCompletionRadius(WALK_RADIUS);
    waypoint.SetCompletionType(EAIWaypointCompletionType.All);
    if (!Give(delivery, waypoint)) return;
    Print(string.Format("[Stavka] Logistics: %1 task %2: the squad walks to the truck, %3 m; %4 of at most %5 s gone.", delivery.faction, delivery.taskId, Math.Round(nearest), Math.Round(delivery.walkOrderAt - delivery.walkFrom), Math.Round(delivery.walkLimit)), LogLevel.NORMAL);
  }

  // The walk is judged on the first soldier until he is at the truck, then on
  // the last one. Everybody there, no more progress or out of time: boarding.
  protected void Walking(StavkaHqDelivery delivery)
  {
    TraceActions(delivery, "walking actions");
    float nearest;
    float farthest;
    if (!Reach(delivery, nearest, farthest)) return;
    float now = StavkaHqSquads.Now();
    if (delivery.walkThereAt < 0 && nearest <= BOARD_RADIUS)
    {
      delivery.walkThereAt = now;
      delivery.walkBest = farthest;
      delivery.walkAt = now;
    }
    float left = nearest;
    if (delivery.walkThereAt >= 0) left = farthest;
    if (left <= delivery.walkBest - WALK_PROGRESS)
    {
      delivery.walkBest = left;
      delivery.walkAt = now;
    }
    float still = now - delivery.walkAt;
    if (farthest <= BOARD_RADIUS || now - delivery.walkFrom >= delivery.walkLimit || (delivery.walkThereAt >= 0 && still >= WALK_LAST_SECONDS))
    {
      delivery.walked = true;
      Print(string.Format("[Stavka] Logistics: %1 task %2: the walk to the truck ends after %3 s, the squad %4 to %5 m from it.", delivery.faction, delivery.taskId, Math.Round(now - delivery.walkFrom), Math.Round(nearest), Math.Round(farthest)), LogLevel.NORMAL);
      Board(delivery);
      return;
    }
    if (still >= WALK_STALL_SECONDS) delivery.walkAt = now;
    else if (Pending(delivery, delivery.current) || now - delivery.walkOrderAt < WALK_AGAIN_SECONDS) return;
    Walk(delivery, nearest);
  }

  protected void Board(StavkaHqDelivery delivery)
  {
    delivery.stage = "board";
    ResetParked(delivery);
    // Each try starts its idle evidence from nothing.
    ResetIdle(delivery);
    delivery.recovery = delivery.stuckOrder >= 0 && delivery.stuckOrder == delivery.orders;
    // As the game's own get-in command (SCR_ContextGetInGroupCommand in
    // Configs/Commanding/Commands.conf): at the truck's position, with that
    // command's completion radius. The prefab's 5 m can leave the group's
    // move to the truck failing or pending (seen: SCR_AIMoveActivity failed,
    // the waypoint completed and get-in never started). No player priority.
    vector gather = delivery.truck.GetOrigin();
    StavkaHqConstruction.LeadFromBehind(delivery.group, gather);
    SCR_BoardingEntityWaypoint waypoint = SCR_BoardingEntityWaypoint.Cast(SpawnWaypoint(GET_IN_WAYPOINT, gather));
    if (!waypoint)
    {
      Halt(delivery, "the boarding waypoint could not be made");
      Unavailable(delivery, "stuck", "the boarding waypoint could not be made");
      return;
    }
    waypoint.SetCompletionRadius(BOARD_RADIUS);
    waypoint.SetEntity(delivery.truck);
    // Driver and cargo seats; the engineer truck has no turret. The stock
    // get-in activity fails as a whole (OnActionFailed completes the waypoint
    // and drops the truck from the group's vehicles) when a member cannot
    // take the seat given to it: after a failed try, only the wheel is asked
    // for while nobody of ours holds it, so one member boards, the others
    // keep their stock orders. Cargo follows once the wheel is ours.
    BaseCompartmentSlot wheel = delivery.truck.GetPilotCompartmentSlot();
    bool driverHeld;
    if (wheel && wheel.GetOccupant()) driverHeld = Member(delivery.group, wheel.GetOccupant());
    // The first try is the stock All gate. After a failed try with the
    // leader at the truck and a non-leader held by the unsafe-area reaction
    // or apart from the truck, the stock Leader gate: the try completes once
    // the leader sits in a vehicle. Driver and cargo are asked for then, so
    // the leader can board; the leg still needs a squad driver and the
    // leader in this truck.
    delivery.leaderGate = false;
    delivery.climbing = 0;
    delivery.wheelEmpty = 0;
    string apart = Stragglers(delivery);
    if ((delivery.retries > 0 || delivery.walked) && apart != "" && LeaderNear(delivery))
    {
      delivery.leaderGate = true;
      waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
      string since = "the All gate failed";
      if (delivery.retries == 0) since = "the walk to the truck";
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": adaptation: this boarding try completes on the leader (stock Leader gate) after " + since + "; apart: " + apart + ".", LogLevel.WARNING);
    }
    if (delivery.retries > 0 && !driverHeld && !delivery.leaderGate) waypoint.SetAllowance(true, false, false);
    else waypoint.SetAllowance(true, false, true);
    PreventMaxLOD(delivery);
    WatchWaypoints(delivery.group);
    delivery.moveFailed.Watch(delivery, delivery.group);
    delivery.boardWaypoint = waypoint;
    delivery.boardEnd = "";
    if (!Give(delivery, waypoint)) return;
    delivery.waited = 0;
    string after = "";
    if (delivery.recovery) after = string.Format(" (after the stock STUCK of drive order %1 at %2 s)", delivery.stuckOrder, delivery.stuckAt);
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": boarding try " + (delivery.retries + 1).ToString() + " of " + BOARD_TRIES.ToString() + after + string.Format(", waypoint at the truck, radius %1, gate %2: ", waypoint.GetCompletionRadius(), typename.EnumToString(EAIWaypointCompletionType, waypoint.GetCompletionType())) + Access(delivery) + ".", LogLevel.NORMAL);
  }

  // A member's stable identity within the squad for the log: its index in
  // the group and its replication id (no player or user id).
  protected static string MemberId(SCR_AIGroup group, IEntity character)
  {
    if (!character) return "none";
    int index = -1;
    if (group)
    {
      array<AIAgent> agents = {};
      group.GetAgents(agents);
      foreach (int i, AIAgent agent : agents)
        if (agent.GetControlledEntity() == character) index = i;
    }
    return string.Format("m%1/rpl%2", index, Replication.FindId(character));
  }

  // A soldier who hangs in a run from danger, for example since the last
  // build, can hold up the whole group: the truck stands still with its driver
  // at the wheel.
  protected void EndFlights(StavkaHqDelivery delivery)
  {
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      IEntity body = agent.GetControlledEntity();
      if (body && StavkaHqConstruction.EndFlight(delivery.flights, delivery.flightSince, agent, body)) Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": " + MemberId(delivery.group, body) + " hung in one run from danger for " + StavkaHqConstruction.FLIGHT_SECONDS.ToString() + " s (the game's own limit is 10 s); that run is ended.", LogLevel.WARNING);
    }
  }

  // Non-leader members running the stock unsafe-area reaction, "" if none.
  protected static string Unsafe(StavkaHqDelivery delivery)
  {
    if (!delivery.group || !delivery.truck) return "";
    string text;
    IEntity leader = delivery.group.GetLeaderEntity();
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      IEntity body = agent.GetControlledEntity();
      if (!body || body == leader) continue;
      SCR_AIUtilityComponent member = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (!member || !SCR_AIMoveFromUnsafeAreaBehavior.Cast(member.GetCurrentAction())) continue;
      if (text != "") text += ", ";
      text += string.Format("%1 at %2, %3 m from the truck", MemberId(delivery.group, body), body.GetOrigin(), Math.Round(vector.Distance(body.GetOrigin(), delivery.truck.GetOrigin()) * 10) / 10);
    }
    return text;
  }

  // Non-leader members outside a vehicle and held by the unsafe-area
  // reaction or farther than BOARD_RADIUS from the truck, "" if none.
  protected static string Stragglers(StavkaHqDelivery delivery)
  {
    if (!delivery.group || !delivery.truck) return "";
    string text;
    IEntity leader = delivery.group.GetLeaderEntity();
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      ChimeraCharacter body = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!body || body == leader || body.IsInVehicle()) continue;
      float distance = vector.Distance(body.GetOrigin(), delivery.truck.GetOrigin());
      SCR_AIUtilityComponent member = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      bool reacting = member && SCR_AIMoveFromUnsafeAreaBehavior.Cast(member.GetCurrentAction()) != null;
      if (!reacting && distance <= BOARD_RADIUS) continue;
      if (text != "") text += ", ";
      string held = "apart";
      if (reacting) held = "unsafe-area reaction";
      text += string.Format("%1 (%2) at %3, %4 m from the truck", MemberId(delivery.group, body), held, body.GetOrigin(), Math.Round(distance * 10) / 10);
    }
    return text;
  }

  // Every member not in this truck: id, where, how far, and whether in
  // another vehicle; "none" when all ride in it.
  protected static string NotAboard(StavkaHqDelivery delivery)
  {
    if (!delivery.group || !delivery.truck) return "unknown";
    string text;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      ChimeraCharacter body = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!body) continue;
      IEntity vehicle;
      CompartmentAccessComponent access = body.GetCompartmentAccessComponent();
      if (access) vehicle = access.GetVehicleIn(body);
      if (vehicle == delivery.truck) continue;
      string where = "on foot";
      if (vehicle) where = "in another vehicle";
      if (text != "") text += ", ";
      text += string.Format("%1 (%2) at %3, %4 m from the truck", MemberId(delivery.group, body), where, body.GetOrigin(), Math.Round(vector.Distance(body.GetOrigin(), delivery.truck.GetOrigin()) * 10) / 10);
    }
    if (text == "") return "none";
    return text;
  }

  // The real leader stands within BOARD_RADIUS of the truck.
  protected static bool LeaderNear(StavkaHqDelivery delivery)
  {
    if (!delivery.group || !delivery.truck) return false;
    IEntity leader = delivery.group.GetLeaderEntity();
    return leader && vector.Distance(leader.GetOrigin(), delivery.truck.GetOrigin()) <= BOARD_RADIUS;
  }

  // The current AI action of the group and of each member, by class name
  // (diagnostics only).
  protected static string Actions(StavkaHqDelivery delivery)
  {
    if (!delivery.group) return "no group";
    string text = "group ";
    SCR_AIGroupUtilityComponent utility = delivery.group.GetGroupUtilityComponent();
    AIActionBase action;
    if (utility) action = utility.GetCurrentAction();
    if (action) text += action.Type().ToString();
    else text += "none";
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (int i, AIAgent agent : agents)
    {
      string name = "none";
      SCR_AIUtilityComponent member = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (member)
      {
        AIActionBase own = member.GetCurrentAction();
        if (own) name = own.Type().ToString();
      }
      else name = "no utility";
      text += string.Format(", m%1 %2 lod %3", i, name, agent.GetLOD());
    }
    return text;
  }

  // What the group and each member are doing, logged when it changed, at most
  // once in ACTIONS_LOG_SECONDS (diagnostics only).
  protected static void TraceActions(StavkaHqDelivery delivery, string label)
  {
    float now = StavkaHqSquads.Now();
    if (delivery.actionsAt >= 0 && now - delivery.actionsAt < ACTIONS_LOG_SECONDS) return;
    string actions = Actions(delivery);
    if (actions == delivery.boardActions) return;
    delivery.boardActions = actions;
    delivery.actionsAt = now;
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": " + label + ": " + actions + ".", LogLevel.NORMAL);
  }

  // How a boarding waypoint left the group: diagnostics only.
  protected void WatchWaypoints(SCR_AIGroup group)
  {
    if (!group) return;
    group.GetOnWaypointCompleted().Remove(OnWaypointCompleted);
    group.GetOnWaypointCompleted().Insert(OnWaypointCompleted);
    group.GetOnWaypointRemoved().Remove(OnWaypointRemoved);
    group.GetOnWaypointRemoved().Insert(OnWaypointRemoved);
  }

  protected void UnwatchWaypoints(SCR_AIGroup group)
  {
    if (!group) return;
    group.GetOnWaypointCompleted().Remove(OnWaypointCompleted);
    group.GetOnWaypointRemoved().Remove(OnWaypointRemoved);
  }

  protected void OnWaypointCompleted(AIWaypoint waypoint)
  {
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (waypoint && delivery.boardWaypoint == waypoint && delivery.boardEnd == "") delivery.boardEnd = "completed";
      DriveEnd(delivery, waypoint, "completed");
    }
  }

  protected void OnWaypointRemoved(AIWaypoint waypoint)
  {
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (waypoint && delivery.boardWaypoint == waypoint && delivery.boardEnd == "") delivery.boardEnd = "removed";
      DriveEnd(delivery, waypoint, "removed");
    }
  }

  // How the truck's drive waypoint left the group: driver, leader, and every
  // member's distance to the waypoint (evidence only; arrival is judged on
  // the truck).
  protected static void DriveEnd(StavkaHqDelivery delivery, AIWaypoint waypoint, string how)
  {
    if (!waypoint || delivery.current != waypoint || !delivery.truck) return;
    if (delivery.stage != "to_site" && delivery.stage != "to_load") return;
    vector at = waypoint.GetOrigin();
    string members;
    if (delivery.group)
    {
      array<AIAgent> agents = {};
      delivery.group.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        IEntity body = agent.GetControlledEntity();
        if (!body) continue;
        members += string.Format(" %1 %2 m", MemberId(delivery.group, body), Math.Round(vector.DistanceXZ(body.GetOrigin(), at)));
      }
    }
    BaseCompartmentSlot pilot = delivery.truck.GetPilotCompartmentSlot();
    IEntity driver;
    if (pilot) driver = pilot.GetOccupant();
    Print(string.Format("[Stavka] Logistics: %1 task %2: drive waypoint %3 (%4): truck %5 m from it, driver %6, leader in the truck %7; members to it:%8.", delivery.faction, delivery.taskId, how, delivery.stage, Math.Round(vector.DistanceXZ(delivery.truck.GetOrigin(), at)), MemberId(delivery.group, driver), LeaderVehicle(delivery) == delivery.truck, members), LogLevel.NORMAL);
  }

  // What the game reads when the squad boards: the waypoint's allowance, the
  // pilot seat's locks, reservation and doors, whether the AI may drive the
  // truck, the vehicles the group knows, and where the leader is.
  protected static string Access(StavkaHqDelivery delivery)
  {
    string text;
    SCR_BoardingWaypoint boarding = SCR_BoardingWaypoint.Cast(delivery.boardWaypoint);
    SCR_AIBoardingParameters allowance;
    if (boarding) allowance = boarding.GetAllowance();
    if (allowance) text = string.Format("allowance driver=%1 gunner=%2 cargo=%3", allowance.m_bIsDriverAllowed, allowance.m_bIsGunnerAllowed, allowance.m_bIsCargoAllowed);
    else text = "allowance none";
    IEntity leader;
    if (delivery.group) leader = delivery.group.GetLeaderEntity();
    BaseCompartmentSlot pilot = delivery.truck.GetPilotCompartmentSlot();
    if (pilot)
    {
      array<int> doors = {};
      pilot.GetAvailableDoorIndices(doors);
      int open;
      foreach (int door : doors)
      {
        if (pilot.IsAvailableFromDoor(door)) open++;
      }
      bool lockedForLeader;
      bool reservedByLeader;
      if (leader)
      {
        lockedForLeader = pilot.IsGetInLockedFor(leader);
        reservedByLeader = pilot.IsReservedBy(leader);
      }
      text += string.Format(", pilot locked=%1 locked_for_leader=%2 reserved=%3 reserved_by_leader=%4 doors=%5/%6", pilot.IsGetInLocked(), lockedForLeader, pilot.IsReserved(), reservedByLeader, open, doors.Count());
      // Where the AI enters the wheel's door, against the ground and the leader.
      BaseCompartmentManagerComponent manager = pilot.GetManager();
      foreach (int doorIndex : doors)
      {
        CompartmentDoorInfo door;
        if (manager) door = manager.GetDoorInfo(doorIndex);
        PointInfo entry;
        if (door) entry = door.GetAIEntryPointInfo();
        if (!entry)
        {
          text += string.Format(", door %1 no AI entry point", doorIndex);
          continue;
        }
        vector mat[4];
        entry.GetWorldTransform(mat);
        vector at = mat[3];
        float ground = GetGame().GetWorld().GetSurfaceY(at[0], at[2]);
        float fromLeader = -1;
        if (leader) fromLeader = vector.Distance(leader.GetOrigin(), at);
        text += string.Format(", door %1 AI entry %2 ground %3 leader %4 m", doorIndex, at, ground, fromLeader);
      }
    }
    else text += ", no pilot seat";
    IEntity usageOwner;
    SCR_AIVehicleUsageComponent usage = SCR_AIVehicleUsageComponent.FindOnNearestParent(delivery.truck, usageOwner);
    if (usage) text += string.Format(", can_be_piloted=%1", usage.CanBePiloted());
    else text += ", no vehicle usage";
    int known = -1;
    if (delivery.group && delivery.group.GetGroupUtilityComponent() && delivery.group.GetGroupUtilityComponent().m_VehicleMgr)
    {
      array<IEntity> vehicles = {};
      delivery.group.GetGroupUtilityComponent().m_VehicleMgr.GetAllVehicleEntities(vehicles);
      known = vehicles.Count();
    }
    text += string.Format(", group vehicles=%1", known);
    float leaderDistance = -1;
    if (leader) leaderDistance = vector.Distance(leader.GetOrigin(), delivery.truck.GetOrigin());
    text += string.Format(", leader aboard=%1 at %2 m", LeaderVehicle(delivery) == delivery.truck, leaderDistance);
    string end = delivery.boardEnd;
    if (end == "") end = "pending";
    AIWaypoint gate = delivery.boardWaypoint;
    if (gate && delivery.group)
    {
      text += string.Format(", gate type=%1 radius=%2 within=%3", typename.EnumToString(EAIWaypointCompletionType, gate.GetCompletionType()), gate.GetCompletionRadius(), gate.IsWithinCompletionRadius(delivery.group));
      array<AIAgent> agents = {};
      delivery.group.GetAgents(agents);
      foreach (int i, AIAgent agent : agents)
      {
        IEntity body = agent.GetControlledEntity();
        if (body) text += string.Format(" m%1 %2/%3 m", i, Math.Round(vector.Distance(body.GetOrigin(), gate.GetOrigin()) * 10) / 10, Math.Round(vector.Distance(body.GetOrigin(), delivery.truck.GetOrigin()) * 10) / 10);
      }
    }
    return text + ", waypoint " + end;
  }

  // A member of the squad sits at the wheel and the boarding waypoint is done,
  // or BOARD_SECONDS passed.
  protected bool Driving(StavkaHqDelivery delivery)
  {
    TraceActions(delivery, "boarding actions");
    if (delivery.current && Pending(delivery, delivery.current))
    {
      delivery.waited += TICK_SECONDS;
      // Only a recovery try after a stock STUCK can end before
      // BOARD_SECONDS, and only on IDLE_SECONDS of positive idle evidence;
      // it then goes on exactly as a timed-out try.
      // The cap comes first: at BOARD_SECONDS the try times out and no early
      // end is recorded on that tick.
      if (delivery.waited < BOARD_SECONDS)
      {
        TakeWheel(delivery);
        bool idle = false;
        if (delivery.recovery) idle = BoardIdle(delivery);
        if (!idle) return false;
      }
    }
    else ResetIdle(delivery);
    BaseCompartmentSlot pilot = delivery.truck.GetPilotCompartmentSlot();
    IEntity driver;
    if (pilot) driver = pilot.GetOccupant();
    if (driver && Member(delivery.group, driver))
    {
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": a squad member is at the wheel (" + Seats(delivery) + " | " + Access(delivery) + ").", LogLevel.NORMAL);
      if (delivery.leaderGate)
        Print(string.Format("[Stavka] Logistics: %1 task %2: Leader gate outcome after %3 s: driver %4, leader in this truck %5; not aboard: %6.", delivery.faction, delivery.taskId, delivery.waited, MemberId(delivery.group, driver), LeaderVehicle(delivery) == delivery.truck, NotAboard(delivery)), LogLevel.NORMAL);
      delivery.settleAt = -1;
      return true;
    }
    if (delivery.leaderGate && pilot && pilot.IsReserved() && ++delivery.climbing <= CLIMB_SECONDS) return false;
    // A member still runs the stock unsafe-area reaction: give it a bounded
    // time to end before the next try (no try counted, every other check of
    // the tick still runs).
    string reacting = Unsafe(delivery);
    float now = StavkaHqSquads.Now();
    if (reacting != "" && (delivery.settleAt < 0 || now - delivery.settleAt < SETTLE_SECONDS))
    {
      if (delivery.settleAt < 0)
      {
        delivery.settleAt = now;
        Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + string.Format(": boarding try %1 ended without a squad driver; waiting up to %2 s for the stock unsafe-area reaction of: ", delivery.retries + 1, SETTLE_SECONDS) + reacting + ".", LogLevel.WARNING);
      }
      return false;
    }
    if (delivery.settleAt >= 0)
    {
      string settled = "ended";
      if (reacting != "") settled = "still active: " + reacting;
      Print(string.Format("[Stavka] Logistics: %1 task %2: unsafe-area reaction after %3 s: %4.", delivery.faction, delivery.taskId, Math.Round(now - delivery.settleAt), settled), LogLevel.NORMAL);
      delivery.settleAt = -1;
    }
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": boarding ended without a squad driver (try " + (delivery.retries + 1).ToString() + ", " + delivery.waited.ToString() + " s): " + Seats(delivery) + " | " + Access(delivery) + ".", LogLevel.WARNING);
    delivery.why = "boarding_no_driver";
    // Boarding finished or timed out without our driver: another bounded try.
    if (++delivery.retries >= BOARD_TRIES)
    {
      string why = string.Format("the squad could not take the wheel (%1 boarding tries, at most %2 s each)", BOARD_TRIES, BOARD_SECONDS);
      Halt(delivery, why);
      Unavailable(delivery, "stuck", why);
      return false;
    }
    Board(delivery);
    return false;
  }

  // exact: the point is already a chosen parking point; it is used as it is
  // (no road snap) and completes within `radius`.
  protected void DriveTo(StavkaHqDelivery delivery, string stage, vector goal, float radius, bool exact = false)
  {
    // Every new drive order (after boarding, a load, a replan, a stall's
    // new move or a repark) needs a squad driver and the real leader in this
    // truck; otherwise one bounded boarding, which picks the leg again.
    if (!Crewed(delivery))
    {
      if (++delivery.reboards > 1)
      {
        string none = "no squad driver with the leader in the truck for a new drive";
        Halt(delivery, none);
        Unavailable(delivery, "stuck", none);
        return;
      }
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": no squad driver with the leader in the truck for the drive (" + stage + "; not aboard: " + NotAboard(delivery) + "); boarding first.", LogLevel.WARNING);
      delivery.retries = 0;
      Board(delivery);
      return;
    }
    if (vector.DistanceXZ(goal, delivery.target) > 1)
    {
      delivery.driveLogBest = float.MAX;
      delivery.driveLogAt = -1;
      // The load leg's allowance is per goal; the site's (siteDetour) is
      // kept across retargets.
      delivery.detourSpent = 0;
    }
    ResetParked(delivery);
    delivery.stallAnchor = delivery.truck.GetOrigin();
    delivery.windowAt = StavkaHqSquads.Now();
    delivery.stage = stage;
    delivery.target = goal;
    delivery.targetRadius = radius;
    delivery.bestDistance = float.MAX;
    delivery.sinceProgress = 0;
    delivery.stopped = 0;
    vector point = goal;
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (!exact && aiWorld && aiWorld.GetRoadNetworkManager())
    {
      vector road;
      // A road point is used only when the drive still ends within reach of the goal.
      if (aiWorld.GetRoadNetworkManager().GetReachableWaypointInRoad(delivery.truck.GetOrigin(), goal, radius, road) && vector.DistanceXZ(road, goal) <= radius)
        point = road;
    }
    delivery.issuedPoint = point;
    Issued(delivery);
    delivery.repeated = false;
    AIWaypoint waypoint = SpawnWaypoint(MOVE_WAYPOINT, point);
    if (!waypoint)
    {
      Halt(delivery, "the move waypoint could not be made");
      Unavailable(delivery, "stuck", "the move waypoint could not be made");
      return;
    }
    float completion = Math.Max(5, radius - vector.DistanceXZ(point, goal));
    if (exact) completion = radius;
    delivery.issuedRadius = completion;
    waypoint.SetCompletionRadius(completion);
    // The stock move waypoint completes on Any member (AIWaypoint_Move.et):
    // a member on foot could end the truck's drive. Leader ties it to the
    // leader, who rides in this truck; arrival is still judged on the truck.
    waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
    if (!Give(delivery, waypoint)) return;
    Print(string.Format("[Stavka] Logistics: %1 task %2: driving (%3), %4 m to go.", delivery.faction, delivery.taskId, stage, vector.DistanceXZ(delivery.truck.GetOrigin(), goal)), LogLevel.NORMAL);
  }

  // A new drive order starts now, from where the truck stands.
  protected static void Issued(StavkaHqDelivery delivery)
  {
    delivery.orders++;
    delivery.issuedAt = StavkaHqSquads.Now();
    delivery.issuedFrom = delivery.truck.GetOrigin();
    delivery.departed = false;
    delivery.jam.Restart(delivery.issuedFrom, delivery.issuedAt);
  }

  // The truck has not moved since its drive order and still has time to.
  protected static bool Starting(StavkaHqDelivery delivery, float now)
  {
    if (!delivery.departed) delivery.departed = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.issuedFrom) > START_METRES;
    return !delivery.departed && now - delivery.issuedAt < START_SECONDS;
  }

  // The same drive order again. Its goal, stall window, detour allowance and
  // one new move are untouched, and no jam try is spent.
  protected void Again(StavkaHqDelivery delivery, string why)
  {
    AIWaypoint waypoint = SpawnWaypoint(MOVE_WAYPOINT, delivery.issuedPoint);
    if (!waypoint) return;
    waypoint.SetCompletionRadius(delivery.issuedRadius);
    waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
    if (!Give(delivery, waypoint)) return;
    Issued(delivery);
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": " + why + "; the same drive order again.", LogLevel.WARNING);
  }

  protected void DriveToLoad(StavkaHqDelivery delivery)
  {
    DriveTo(delivery, "to_load", delivery.loadBase.GetOwner().GetOrigin(), Math.Max(10, delivery.loadBase.GetRadius() * 0.5));
  }

  // Why the load base can no longer serve this delivery, or "": gone, not
  // initialized, no longer the faction's, or (when `enough`) holding less
  // than the truck still lacks beyond what stays there for the players.
  protected static string LoadBaseFault(StavkaHqDelivery delivery, bool enough)
  {
    SCR_CampaignMilitaryBaseComponent base = delivery.loadBase;
    if (!base || !base.GetOwner()) return "the load base is gone";
    if (!base.IsInitialized()) return "the load base " + BaseName(base) + " is not initialized";
    if (!base.GetFaction() || base.GetFaction().GetFactionKey() != delivery.faction) return "the load base " + BaseName(base) + " is no longer held by " + delivery.faction;
    SCR_ResourceConsumer consumer;
    if (base.GetResourceComponent()) consumer = base.GetResourceComponent().GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
    if (!consumer || !consumer.IsConsuming()) return "the load base " + BaseName(base) + " has no consuming supply consumer";
    if (!enough) return "";
    float shortfall = delivery.needed - Supplies(delivery.truck);
    float spare = Spare(base);
    if (spare < shortfall) return string.Format("the load base %1 can spare %2 supplies, %3 short of what the truck lacks", BaseName(base), spare, shortfall - spare);
    return "";
  }

  // Before moving to load and on the way: the base still serves, or another
  // one is chosen once (the drive is restarted toward it). False: given up.
  protected bool KeepLoadBase(StavkaHqDelivery delivery)
  {
    string fault = LoadBaseFault(delivery, true);
    if (fault == "") return true;
    SCR_CampaignMilitaryBaseComponent other;
    if (++delivery.replans <= 1) other = FindLoadBase(delivery.faction, delivery.truck.GetOrigin(), delivery.needed - Supplies(delivery.truck), null, 0);
    if (!other)
    {
      Halt(delivery, fault);
      Unavailable(delivery, "no_supplies", fault);
      return false;
    }
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": " + fault + "; loading at " + BaseName(other) + " instead.", LogLevel.WARNING);
    delivery.loadBase = other;
    delivery.retries = 0;
    DriveToLoad(delivery);
    return false;
  }

  // Where the truck parks: PARK_OFFSET from the HQ point, toward the truck, or
  // the nearest place to that which it can get to (StavkaHqSiteWay.Park). Such
  // a place may lie nearer to the edges of the parking band than PARK_TOLERANCE,
  // so the truck goes exactly there.
  protected void DriveToPark(StavkaHqDelivery delivery, bool exact = false)
  {
    vector away = delivery.truck.GetOrigin() - delivery.placePos;
    away[1] = 0;
    if (away.Length() < 1) away = "1 0 0";
    away.Normalize();
    vector point = delivery.placePos + away * PARK_OFFSET;
    point[1] = GetGame().GetWorld().GetSurfaceY(point[0], point[2]);
    StavkaHqSiteWay way = SiteWay(delivery.placePos);
    vector park = point;
    if (way) park = way.Park(point);
    if (park != point)
    {
      exact = true;
      Print(string.Format("[Stavka] Logistics: %1 task %2: no way for the truck to %3, %4 m from the HQ point on its own side; it parks at %5.", delivery.faction, delivery.taskId, point, PARK_OFFSET, park), LogLevel.NORMAL);
    }
    float radius = PARK_TOLERANCE;
    if (exact) radius = ALT_COMPLETION;
    DriveTo(delivery, "to_site", park, radius, exact);
  }

  // Stopped on top of the HQ point: up to two moves clear of it, then given
  // up. Counted apart from the stall's new move, which uses retries.
  protected void Repark(StavkaHqDelivery delivery, float fromPoint)
  {
    if (++delivery.reparks > 2)
    {
      string why = string.Format("the truck stopped %1 m from the HQ point, where it would obstruct it", fromPoint);
      Halt(delivery, why);
      Unavailable(delivery, "stuck", why);
      return;
    }
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + string.Format(": the truck stopped %1 m from the HQ point; move %2 of 2 clear of it.", fromPoint, delivery.reparks), LogLevel.WARNING);
    // Exactly to the point: within PARK_TOLERANCE of it the truck already
    // stands, and the move would end where it began.
    DriveToPark(delivery, true);
  }

  // The parking standstill starts again from nothing.
  protected static void ResetParked(StavkaHqDelivery delivery)
  {
    delivery.parkOrder = -1;
    delivery.parkFirstAt = -1;
    delivery.parkLastAt = -1;
    delivery.parkSamples = 0;
    delivery.parkMaxGap = 0;
  }

  protected static void ResetIdle(StavkaHqDelivery delivery)
  {
    delivery.idleFirstAt = -1;
    delivery.idleLastAt = -1;
    delivery.idleSamples = 0;
    delivery.idleMaxGap = 0;
    delivery.idleLeader = null;
    delivery.idleMembers.Clear();
    delivery.idleVehicles.Clear();
    delivery.idleFirst.Clear();
    delivery.idleFirstDistance.Clear();
    delivery.idleLast.Clear();
    delivery.idleSlots.Clear();
    delivery.idleOccupants.Clear();
  }

  // One sample of the recovery try's idle evidence; true once it spans
  // IDLE_SECONDS. A valid sample (IdleFault and Snapshot) needs the group's
  // current action the stock SCR_AIGetInActivity with our boarding waypoint
  // its current, pending one; no target cluster in the group's perception;
  // every member a readable ALIVE character either on foot or in a slot of
  // this truck, the real leader among them and on foot; every truck slot
  // readable and empty or held by a member; every member on foot running
  // exactly SCR_AIIdleBehavior with a SAFE threat state. Against the first
  // sample, by identity: the same leader, members in the same order, each in
  // the same vehicle, each truck slot with the same occupant, the truck
  // within IDLE_STEP of its place; each on-foot member within IDLE_STEP of
  // its last place, within IDLE_DRIFT of its first, and never IDLE_CLOSER
  // nearer the truck than its distance recorded then. An invalid sample
  // drops the evidence; a valid one after a gap over PARK_SAMPLE_GAP or any
  // change starts it again from that sample.
  protected static bool BoardIdle(StavkaHqDelivery delivery)
  {
    float now = StavkaHqSquads.Now();
    IEntity leader;
    array<IEntity> members = {};
    array<IEntity> vehicles = {};
    array<vector> places = {};
    array<BaseCompartmentSlot> slots = {};
    array<IEntity> occupants = {};
    if (IdleFault(delivery) != "" || !Snapshot(delivery, leader, members, vehicles, places, slots, occupants))
    {
      ResetIdle(delivery);
      return false;
    }
    if (delivery.idleFirstAt >= 0 && (now - delivery.idleLastAt > PARK_SAMPLE_GAP || !SameAsFirst(delivery, leader, members, vehicles, places, slots, occupants)))
      ResetIdle(delivery);
    vector truckAt = delivery.truck.GetOrigin();
    if (delivery.idleFirstAt < 0)
    {
      delivery.idleFirstAt = now;
      delivery.idleLeader = leader;
      delivery.idleTruckAt = truckAt;
      foreach (int i, IEntity member : members)
      {
        delivery.idleMembers.Insert(member);
        delivery.idleVehicles.Insert(vehicles[i]);
        delivery.idleFirst.Insert(places[i]);
        delivery.idleFirstDistance.Insert(vector.Distance(places[i], truckAt));
      }
      foreach (int k, BaseCompartmentSlot slot : slots)
      {
        delivery.idleSlots.Insert(slot);
        delivery.idleOccupants.Insert(occupants[k]);
      }
    }
    else delivery.idleMaxGap = Math.Max(delivery.idleMaxGap, now - delivery.idleLastAt);
    delivery.idleLastAt = now;
    delivery.idleSamples++;
    delivery.idleLast.Clear();
    foreach (vector place : places) delivery.idleLast.Insert(place);
    if (delivery.idleLastAt - delivery.idleFirstAt < IDLE_SECONDS) return false;
    delivery.idleEnds++;
    delivery.idleEndFirstAt = delivery.idleFirstAt;
    delivery.idleEndSpan = delivery.idleLastAt - delivery.idleFirstAt;
    delivery.idleEndSamples = delivery.idleSamples;
    delivery.idleEndGap = delivery.idleMaxGap;
    delivery.idleEndStuckAt = delivery.stuckAt;
    delivery.idleEvidence = string.Format("try %1, idle from %2 s to %3 s (%4 s), %5 samples, widest gap %6 s; on foot: %7", delivery.retries + 1, delivery.idleFirstAt, delivery.idleLastAt, delivery.idleEndSpan, delivery.idleSamples, delivery.idleMaxGap, NotAboard(delivery));
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": boarding after the stock STUCK ends early: the group get-in is pending with the crew on foot idle; " + delivery.idleEvidence + ".", LogLevel.WARNING);
    ResetIdle(delivery);
    return true;
  }

  // Why this tick is not a valid idle sample, apart from Snapshot, or "".
  protected static string IdleFault(StavkaHqDelivery delivery)
  {
    if (!delivery.group || !delivery.truck || !delivery.current || !delivery.boardWaypoint || delivery.current != delivery.boardWaypoint) return "no boarding waypoint";
    if (!Pending(delivery, delivery.current) || delivery.group.GetCurrentWaypoint() != delivery.current) return "waypoint not current";
    SCR_AIGroupUtilityComponent utility = delivery.group.GetGroupUtilityComponent();
    if (!utility || !SCR_AIGetInActivity.Cast(utility.GetCurrentAction())) return "no group get-in";
    if (!utility.m_Perception || !utility.m_Perception.m_aTargetClusters || !utility.m_Perception.m_aTargetClusters.IsEmpty()) return "targets known or unreadable";
    return "";
  }

  // The state of one sample by identity, or false when any part of it is
  // missing, unreadable or not as required (see BoardIdle).
  protected static bool Snapshot(StavkaHqDelivery delivery, out IEntity leader, notnull array<IEntity> members, notnull array<IEntity> vehicles, notnull array<vector> places, notnull array<BaseCompartmentSlot> slots, notnull array<IEntity> occupants)
  {
    leader = delivery.group.GetLeaderEntity();
    if (!leader) return false;
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(delivery.truck.FindComponent(BaseCompartmentManagerComponent));
    if (!compartments) return false;
    compartments.GetCompartments(slots);
    if (slots.IsEmpty()) return false;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    if (agents.IsEmpty()) return false;
    bool leaderSeen;
    foreach (AIAgent agent : agents)
    {
      if (!agent) return false;
      ChimeraCharacter body = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!body || members.Contains(body)) return false;
      CharacterControllerComponent controller = body.GetCharacterController();
      if (!controller || controller.GetLifeState() != ECharacterLifeState.ALIVE) return false;
      CompartmentAccessComponent access = body.GetCompartmentAccessComponent();
      if (!access) return false;
      IEntity vehicle = access.GetVehicleIn(body);
      if (vehicle != null && vehicle != delivery.truck) return false;
      if (!vehicle && body.IsInVehicle()) return false;
      if (vehicle && !body.IsInVehicle()) return false;
      if (body == leader)
      {
        leaderSeen = true;
        if (vehicle) return false;
      }
      if (!vehicle)
      {
        SCR_AIUtilityComponent member = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
        if (!member || !member.m_ThreatSystem) return false;
        AIActionBase action = member.GetCurrentAction();
        if (!action || action.Type() != SCR_AIIdleBehavior) return false;
        if (member.m_ThreatSystem.GetState() != EAIThreatState.SAFE) return false;
      }
      members.Insert(body);
      vehicles.Insert(vehicle);
      places.Insert(body.GetOrigin());
    }
    if (!leaderSeen) return false;
    // Every slot readable, empty or held by a member, no member in two
    // slots; and by identity, a member is in a slot of the truck exactly
    // when its own read says it is in the truck (so the leader cannot be
    // taken as on foot when the reads disagree).
    foreach (BaseCompartmentSlot slot : slots)
    {
      if (!slot) return false;
      IEntity occupant = slot.GetOccupant();
      if (occupant && (!members.Contains(occupant) || occupants.Contains(occupant))) return false;
      occupants.Insert(occupant);
    }
    foreach (int m, IEntity seated : members)
    {
      if (occupants.Contains(seated) != (vehicles[m] == delivery.truck)) return false;
    }
    return true;
  }

  // The sample matches the first one by identity and the crew on foot has
  // not moved (see BoardIdle).
  protected static bool SameAsFirst(StavkaHqDelivery delivery, IEntity leader, array<IEntity> members, array<IEntity> vehicles, array<vector> places, array<BaseCompartmentSlot> slots, array<IEntity> occupants)
  {
    if (leader != delivery.idleLeader) return false;
    if (members.Count() != delivery.idleMembers.Count() || slots.Count() != delivery.idleSlots.Count() || delivery.idleLast.Count() != members.Count()) return false;
    vector truckAt = delivery.truck.GetOrigin();
    if (vector.Distance(truckAt, delivery.idleTruckAt) > IDLE_STEP) return false;
    foreach (int i, IEntity member : members)
    {
      if (member != delivery.idleMembers[i] || vehicles[i] != delivery.idleVehicles[i]) return false;
      if (vehicles[i]) continue;
      if (vector.Distance(places[i], delivery.idleLast[i]) > IDLE_STEP) return false;
      if (vector.Distance(places[i], delivery.idleFirst[i]) > IDLE_DRIFT) return false;
      if (vector.Distance(places[i], truckAt) < delivery.idleFirstDistance[i] - IDLE_CLOSER) return false;
    }
    foreach (int k, BaseCompartmentSlot slot : slots)
    {
      if (slot != delivery.idleSlots[k] || occupants[k] != delivery.idleOccupants[k]) return false;
    }
    return true;
  }

  // A squad driver and the real leader in this truck.
  protected static bool Crewed(StavkaHqDelivery delivery)
  {
    return delivery.truck && SquadDriver(delivery) && LeaderVehicle(delivery) == delivery.truck;
  }

  // Within the radius of the goal, crewed and standing still for
  // STOPPED_SECONDS without a break: any tick outside the radius, moving or
  // without the driver and leader starts the count again.
  protected bool Arrived(StavkaHqDelivery delivery, float radius)
  {
    if (vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.target) > radius || Speed(delivery.truck) > STOPPED_SPEED || !Crewed(delivery))
    {
      delivery.stopped = 0;
      return false;
    }
    delivery.stopped += TICK_SECONDS;
    return delivery.stopped >= STOPPED_SECONDS;
  }

  protected void Unreachable(StavkaHqDelivery delivery, float distance)
  {
    string code = "unreachable";
    if (delivery.stage != "to_site") code = "stuck";
    string way = string.Format("the game found no way for the truck to the goal, %1 m short of it and %2 m below it", Math.Round(distance), Math.Round(delivery.target[1] - delivery.truck.GetOrigin()[1]));
    Halt(delivery, way);
    Unavailable(delivery, code, way);
  }

  // A drive that stops getting closer gets one new move, then is given up.
  protected void Watch(StavkaHqDelivery delivery)
  {
    TraceActions(delivery, "actions (" + delivery.stage + ")");
    float distance = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.target);
    // The game has no way to this order's point, and orders the crew out as
    // it says so: the squad and the truck are freed at once, for another site.
    if (delivery.unreachableOrder >= 0 && delivery.unreachableOrder == delivery.orders)
    {
      Unreachable(delivery, distance);
      return;
    }
    // A drive goes on with a squad driver and the real leader in this truck.
    bool driver = SquadDriver(delivery) && LeaderVehicle(delivery) == delivery.truck;
    float now = StavkaHqSquads.Now();
    if (distance <= delivery.driveLogBest - DRIVE_LOG_METRES || delivery.driveLogAt < 0 || now - delivery.driveLogAt >= DRIVE_LOG_SECONDS)
    {
      string at = "none";
      if (driver) at = "squad";
      Print(string.Format("[Stavka] Logistics: %1 task %2: en route (%3), %4 m to the goal, driver %5, %6 m/s, %7 s since progress.", delivery.faction, delivery.taskId, delivery.stage, Math.Round(distance), at, Math.Round(Speed(delivery.truck) * 10) / 10, Math.Round(now - delivery.progressAt)), LogLevel.NORMAL);
      delivery.driveLogAt = now;
      if (distance < delivery.driveLogBest) delivery.driveLogBest = distance;
    }
    // Standing at a gate is no jam, no stall and no crew that left.
    bool waited = delivery.atGate;
    delivery.atGate = AtGate(delivery);
    if (delivery.atGate)
    {
      if (vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.gatePlace) > StavkaHqTruckJam.FREE_METRES)
      {
        delivery.gatePlace = delivery.truck.GetOrigin();
        delivery.gateWaited = 0;
      }
      if (!waited) Print(string.Format("[Stavka] Logistics: %1 task %2: the truck waits at %3 for a soldier to open a gate, %4 m from the goal.", delivery.faction, delivery.taskId, delivery.truck.GetOrigin(), Math.Round(distance)), LogLevel.NORMAL);
      if (delivery.gateWaited < GATE_SECONDS)
      {
        delivery.gateWaited += TICK_SECONDS;
        delivery.jam.Restart(delivery.truck.GetOrigin(), now);
        delivery.jam.Waited(TICK_SECONDS);
        delivery.noDriver = 0;
        if (delivery.windowAt >= 0) delivery.windowAt += TICK_SECONDS;
        return;
      }
    }
    // No squad member at the wheel: not a navigation problem. One new
    // boarding after NO_DRIVER_SECONDS, then stuck. But a crew the game put out
    // of a jammed truck boards as often as that one has tries left to back off,
    // and not at all once it has none.
    if (!driver)
    {
      delivery.noDriver += TICK_SECONDS;
      delivery.why = "no_driver";
      if (delivery.noDriver < NO_DRIVER_SECONDS) return;
      delivery.noDriver = 0;
      if (delivery.putOut == delivery.orders && delivery.jam.Spent(delivery.truck.GetOrigin(), now))
      {
        Jammed(delivery, distance);
        return;
      }
      if (delivery.putOut != delivery.orders && ++delivery.reboards > 1)
      {
        string gone = string.Format("no squad driver with the leader stayed in the truck, %1 m from the goal", Math.Round(distance));
        Halt(delivery, gone);
        Unavailable(delivery, "stuck", gone);
        return;
      }
      string sequence = "the squad driver or the leader left the truck en route";
      if (delivery.stuckOrder >= 0 && delivery.stuckOrder == delivery.orders)
        sequence = string.Format("after the stock STUCK of this drive order at %1 s, the squad driver or the leader is not in the truck", delivery.stuckAt);
      Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": " + sequence + " (" + Seats(delivery) + "; not aboard: " + NotAboard(delivery) + "); boarding again.", LogLevel.WARNING);
      delivery.retries = 0;
      Board(delivery);
      return;
    }
    delivery.noDriver = 0;
    if (delivery.why == "no_driver" || delivery.why == "boarding_no_driver") delivery.why = "-";
    // Clear of the goal (a stop near it is judged by the parking and the stall
    // rules) the order is not done. The game ends it all the same when a
    // soldier left behind on foot gets stuck on his own way.
    if (distance > NEAR_SITE && !Pending(delivery, delivery.current))
    {
      // It may also have found no way, for him or for the whole squad. The
      // next order goes with him as one of the crew: ended so too, time and
      // again before the truck moves, there is no way for the truck.
      vector spot = delivery.truck.GetOrigin();
      if (delivery.refusedOrder != delivery.orders || vector.DistanceXZ(spot, delivery.refusedAt) > STALL_PROGRESS) delivery.refusals = 0;
      if (delivery.refusedOrder == delivery.orders)
      {
        delivery.refusedAt = spot;
        delivery.refusals++;
      }
      if (delivery.refusals >= REFUSALS)
      {
        Unreachable(delivery, distance);
        return;
      }
      delivery.along = true;
      Again(delivery, "the game ended the drive order " + Math.Round(distance).ToString() + " m from the goal");
      return;
    }
    // Jammed on the way, or near the goal too once the game gave up on the
    // truck (STUCK). The crew is getting out then: the back-off waits for the
    // drive after the new boarding.
    bool stuck = delivery.putOut >= 0 && delivery.putOut != delivery.orders;
    if (stuck || (delivery.putOut < 0 && distance > NEAR_SITE && !Starting(delivery, now)))
    {
      if (!stuck && !delivery.departed && !delivery.repeated)
      {
        delivery.repeated = true;
        Again(delivery, "the truck has not moved in " + START_SECONDS.ToString() + " s");
        return;
      }
      delivery.putOut = -1;
      int jammed = delivery.jam.Observe(delivery.truck.GetOrigin(), now, stuck);
      if (jammed == 1)
      {
        BackOff(delivery, distance);
        return;
      }
      if (jammed == 2)
      {
        Jammed(delivery, distance);
        return;
      }
    }
    if (distance < delivery.bestDistance - STALL_PROGRESS)
    {
      delivery.bestDistance = distance;
      delivery.sinceProgress = 0;
      delivery.stallAnchor = delivery.truck.GetOrigin();
      delivery.windowAt = now;
      return;
    }
    delivery.sinceProgress += TICK_SECONDS;
    // The move finished short of the goal (the game then deletes its waypoint):
    // no reason to wait, once a stop near the goal had its time to count as an
    // arrival.
    if (!Pending(delivery, delivery.current) && (delivery.stopped == 0 || delivery.stopped > STOPPED_SECONDS * 2) && Speed(delivery.truck) <= STOPPED_SPEED)
      delivery.sinceProgress = STALL_SECONDS;
    if (delivery.sinceProgress >= 60) delivery.why = "no_progress";
    if (delivery.sinceProgress < STALL_SECONDS) return;
    // Moving without getting closer (a turn or a detour on the road) is not
    // a stationary stall: granted while the truck covers real ground, up to
    // DETOUR_SECONDS for this goal.
    // Elapsed time is measured by the clock from the window's start, never
    // by sinceProgress (a finished move jumps it to STALL_SECONDS).
    float moved = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.stallAnchor);
    float window = now - delivery.windowAt;
    if (delivery.windowAt < 0) window = 0;
    // Another detour only when this whole window still fits the allowance.
    bool site = delivery.stage == "to_site";
    float spent = delivery.detourSpent;
    if (site) spent = delivery.siteDetour;
    if (moved >= DETOUR_METRES && spent + window <= DETOUR_SECONDS)
    {
      spent += window;
      if (site) delivery.siteDetour = spent;
      else delivery.detourSpent = spent;
      Print(string.Format("[Stavka] Logistics: %1 task %2: detour, the truck moved %3 m in %4 s without getting closer (%5 m from the goal, best %6 m); %7 of %8 s of detour used.", delivery.faction, delivery.taskId, Math.Round(moved), Math.Round(window), Math.Round(distance), Math.Round(delivery.bestDistance), Math.Round(spent), DETOUR_SECONDS), LogLevel.NORMAL);
      delivery.sinceProgress = 0;
      delivery.stallAnchor = delivery.truck.GetOrigin();
      delivery.windowAt = now;
      return;
    }
    Print(string.Format("[Stavka] Logistics: %1 task %2: stall, the truck moved %3 m in %4 s, %5 m from the goal (best %6 m), %7 m/s.", delivery.faction, delivery.taskId, Math.Round(moved), Math.Round(window), Math.Round(distance), Math.Round(delivery.bestDistance), Math.Round(Speed(delivery.truck) * 10) / 10), LogLevel.WARNING);
    int tries;
    if (site) tries = ++delivery.siteRetries;
    else tries = ++delivery.retries;
    if (tries > 1)
    {
      string why = string.Format("navigation: the truck stopped getting closer with a squad driver at the wheel, %1 m from the goal", Math.Round(distance));
      Halt(delivery, why);
      Unavailable(delivery, "stuck", why);
      return;
    }
    float nearSite = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.placePos);
    vector other;
    string how;
    if (site && !delivery.altPark && nearSite <= NEAR_SITE && AltParkPoint(delivery, other, how))
    {
      // The same one new move (siteRetries), to another legal parking point,
      // once per delivery: no new budget, the site's detour allowance kept,
      // the move not renewed by later progress.
      delivery.altPark = true;
      delivery.altPoint = other;
      delivery.altFailed = delivery.issuedPoint;
      delivery.altWhy = how;
      Print(string.Format("[Stavka] Logistics: %1 task %2: adaptation: no progress at %3 m from the goal, %4 m from the HQ point; the one new move takes another parking approach: %5, %6 m from the HQ point, %7 m from the failed issued point.", delivery.faction, delivery.taskId, Math.Round(distance), Math.Round(nearSite), how, Math.Round(vector.DistanceXZ(other, delivery.placePos) * 10) / 10, Math.Round(vector.DistanceXZ(other, delivery.altFailed) * 10) / 10), LogLevel.WARNING);
      DriveTo(delivery, delivery.stage, other, ALT_COMPLETION, true);
      return;
    }
    Print(string.Format("[Stavka] Logistics: %1 task %2: no progress at %3 m with a squad driver at the wheel; one new move.", delivery.faction, delivery.taskId, Math.Round(distance)), LogLevel.WARNING);
    DriveTo(delivery, delivery.stage, delivery.target, delivery.targetRadius);
  }

  protected void Jammed(StavkaHqDelivery delivery, float distance)
  {
    string held = string.Format("navigation: the truck is jammed at %1 and did not get free in %2 tries and %3 s, %4 m from the goal", delivery.truck.GetOrigin(), delivery.jam.tries, Math.Round(StavkaHqSquads.Now() - delivery.jam.firstAt), Math.Round(distance));
    Halt(delivery, held);
    Unavailable(delivery, "stuck", held);
  }

  // The game stops a truck at a closed gate on its way, sends a soldier to open
  // it, waits until he is back in his seat and drives on
  // (HandleFailedNavlinkDoor.bt). A new order in that time calls it all off and
  // leaves him behind.
  protected static bool AtGate(StavkaHqDelivery delivery)
  {
    if (!delivery.group) return false;
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      SCR_AIUtilityComponent member = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (!member) continue;
      if (member.HasActionOfType(SCR_AIPerformActionBehavior)) return true;
      // The gate is open and he gets in again.
      if (delivery.atGate && member.HasActionOfType(SCR_AIGetInVehicle)) return true;
    }
    return false;
  }

  // A jammed truck backs off: a Move to a point close behind it, which the
  // game's driver reverses to, from the second try on a Move to a road close
  // by, then the same drive order again. The order's goal, stall window,
  // detour allowance and one new move are untouched.
  protected void BackOff(StavkaHqDelivery delivery, float distance)
  {
    vector behind = StavkaHqTruckJam.Behind(delivery.truck, Paths(delivery.truck));
    AIWaypoint back = SpawnWaypoint(MOVE_WAYPOINT, behind);
    AIWaypoint onward = SpawnWaypoint(MOVE_WAYPOINT, delivery.issuedPoint);
    if (!back || !onward)
    {
      if (back) SCR_EntityHelper.DeleteEntityAndChildren(back);
      if (onward) SCR_EntityHelper.DeleteEntityAndChildren(onward);
      return;
    }
    AIWaypoint via;
    vector road;
    string through = "";
    if (delivery.jam.Road(delivery.truck, road)) via = SpawnWaypoint(MOVE_WAYPOINT, road);
    if (via)
    {
      through = " by the road at " + road.ToString();
      via.SetCompletionRadius(StavkaHqTruckJam.ROAD_RADIUS);
      via.SetCompletionType(EAIWaypointCompletionType.Leader);
    }
    string jammed = string.Format("[Stavka] Logistics: %1 task %2: the truck is jammed at %3, bearing %4, %5 m from the goal", delivery.faction, delivery.taskId, delivery.truck.GetOrigin(), Math.Round(delivery.truck.GetYawPitchRoll()[0]), Math.Round(distance));
    jammed += string.Format("; backing off %1 m, then on%2 (try %3 of %4).", Math.Round(vector.DistanceXZ(behind, delivery.truck.GetOrigin())), through, delivery.jam.tries, StavkaHqTruckJam.TRIES);
    // Not the bare variable: Print would write its name before the text.
    Print("" + jammed, LogLevel.WARNING);
    back.SetCompletionRadius(StavkaHqTruckJam.BACK_RADIUS);
    back.SetCompletionType(EAIWaypointCompletionType.Leader);
    onward.SetCompletionRadius(delivery.issuedRadius);
    onward.SetCompletionType(EAIWaypointCompletionType.Leader);
    if (!Give(delivery, back))
    {
      SCR_EntityHelper.DeleteEntityAndChildren(onward);
      if (via) SCR_EntityHelper.DeleteEntityAndChildren(via);
      return;
    }
    Issued(delivery);
    delivery.repeated = true;
    if (via)
    {
      delivery.mine.Insert(via);
      delivery.group.AddWaypoint(via);
    }
    delivery.mine.Insert(onward);
    delivery.current = onward;
    delivery.group.AddWaypoint(onward);
  }

  // Another legal parking point for a near-site stall, or false. Candidates
  // lie at PARK_OFFSET from the HQ point at bearings 45..180 degrees either
  // side of the failed approach (nearest first). A stock road point reachable
  // from the truck (RoadNetworkManager.GetReachableWaypointInRoad) near a
  // candidate is preferred; otherwise the candidate itself on dry land no
  // steeper than ALT_SLOPE. The point used must lie PARK_MIN + ALT_COMPLETION
  // .. PARK_RADIUS - ALT_COMPLETION from the HQ point (so its whole
  // completion circle stays in the band) and ALT_DISTINCT clear of the
  // failed order's issued point (after its road snap). Terrain and road
  // queries only: no entity lookups.
  protected static bool AltParkPoint(StavkaHqDelivery delivery, out vector point, out string how)
  {
    point = vector.Zero;
    how = "";
    vector away = delivery.issuedPoint - delivery.placePos;
    away[1] = 0;
    if (away.Length() < 1) away = delivery.truck.GetOrigin() - delivery.placePos;
    away[1] = 0;
    if (away.Length() < 1) away = "1 0 0";
    float heading = Math.Atan2(away[2], away[0]);
    array<float> turns = {45, -45, 90, -90, 135, -135, 180};
    array<vector> candidates = {};
    foreach (float turn : turns)
    {
      float angle = heading + turn * Math.DEG2RAD;
      vector candidate = delivery.placePos + Vector(Math.Cos(angle), 0, Math.Sin(angle)) * PARK_OFFSET;
      candidate[1] = GetGame().GetWorld().GetSurfaceY(candidate[0], candidate[2]);
      candidates.Insert(candidate);
    }
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (aiWorld && aiWorld.GetRoadNetworkManager())
    {
      foreach (int i, vector near : candidates)
      {
        vector road;
        if (!aiWorld.GetRoadNetworkManager().GetReachableWaypointInRoad(delivery.truck.GetOrigin(), near, PARK_OFFSET, road)) continue;
        if (!ParkLegal(delivery, road)) continue;
        point = road;
        how = string.Format("stock road point near the candidate at %1 deg from the failed approach", turns[i]);
        return true;
      }
    }
    foreach (int j, vector land : candidates)
    {
      if (!ParkLegal(delivery, land) || !Land(land)) continue;
      point = land;
      how = string.Format("the candidate at %2 deg from the failed approach, dry land at most %1 rise per metre (no road point fits)", ALT_SLOPE, turns[j]);
      return true;
    }
    return false;
  }

  // Inside the band with the completion circle, and clear of both the failed
  // order's issued point and its nominal goal.
  protected static bool ParkLegal(StavkaHqDelivery delivery, vector point)
  {
    float fromPoint = vector.DistanceXZ(point, delivery.placePos);
    return fromPoint >= PARK_MIN + ALT_COMPLETION && fromPoint <= PARK_RADIUS - ALT_COMPLETION && vector.DistanceXZ(point, delivery.issuedPoint) >= ALT_DISTINCT && vector.DistanceXZ(point, delivery.target) >= ALT_DISTINCT;
  }

  // Dry and no steeper than ALT_SLOPE between samples 3 m apart.
  protected static bool Land(vector point)
  {
    BaseWorld world = GetGame().GetWorld();
    float y = world.GetSurfaceY(point[0], point[2]);
    if (y <= world.GetOceanBaseHeight() + 1) return false;
    array<float> dx = {3, -3, 0, 0};
    array<float> dz = {0, 0, 3, -3};
    for (int i = 0; i < 4; i++)
    {
      float beside = world.GetSurfaceY(point[0] + dx[i], point[2] + dz[i]);
      if (Math.AbsFloat(beside - y) / 3 > ALT_SLOPE) return false;
    }
    return true;
  }

  protected void Load(StavkaHqDelivery delivery)
  {
    // Recheck before the receipt opens or the stock waypoint is issued: the
    // game's load path and both opening amounts must be readable now, so an
    // "unverified" receipt can only come from a load interrupted later (the
    // truck or its box gone mid-load), never from a load that started blind.
    string refused = BoxFault(delivery.truck, true);
    if (refused == "" && BoxLedger(delivery.truck) < 0) refused = "the truck's box supplies cannot be read";
    if (refused == "" && BaseLedger(delivery.loadBase) < 0) refused = "the load base's supplies cannot be read";
    if (refused != "")
    {
      refused = "load refused before it started: " + refused;
      Halt(delivery, refused);
      Unavailable(delivery, "no_supplies", refused);
      return;
    }
    delivery.stage = "loading";
    delivery.loadedFrom = Supplies(delivery.truck);
    delivery.loadBaseName = BaseName(delivery.loadBase);
    delivery.loadTruckId = Replication.FindId(delivery.truck);
    delivery.boxBefore = BoxLedger(delivery.truck);
    delivery.baseBefore = BaseLedger(delivery.loadBase);
    delivery.incomeBefore = delivery.loadBase.StavkaIncome();
    delivery.boxAfter = -1;
    delivery.baseAfter = -1;
    delivery.loadOpen = true;
    delivery.loadVerdict = "";
    delivery.loadedLast = delivery.loadedFrom;
    delivery.waited = 0;
    SCR_LoadSuppliesWaypoint waypoint = SCR_LoadSuppliesWaypoint.Cast(SpawnWaypoint(LOAD_WAYPOINT, delivery.truck.GetOrigin()));
    if (!waypoint)
    {
      Halt(delivery, "the load waypoint could not be made");
      Unavailable(delivery, "no_supplies", "the load waypoint could not be made");
      return;
    }
    waypoint.SetBase(delivery.loadBase);
    waypoint.StavkaTransfer(Math.Max(Spare(delivery.loadBase), delivery.needed - delivery.loadedFrom));
    if (!Give(delivery, waypoint)) return;
    Print(string.Format("[Stavka] Logistics: %1 task %2: loading at %3, which holds %4.", delivery.faction, delivery.taskId, BaseName(delivery.loadBase), BaseSupplies(delivery.loadBase)), LogLevel.NORMAL);
  }

  // The load's receipt, taken once per load however it ends: finished, timed
  // out, or cut short (halt, pause, takeover, lost truck or base, mission
  // end), so a transfer already made is always accounted for. False when the
  // truck gained more than the base lost, or gained while the base's ledger
  // could not be read: the match is then marked as no evidence.
  protected bool CloseLoad(StavkaHqDelivery delivery, string how)
  {
    if (!delivery.loadOpen) return delivery.loadVerdict != "invalid";
    delivery.loadOpen = false;
    delivery.boxAfter = BoxLedger(delivery.truck);
    delivery.baseAfter = BaseLedger(delivery.loadBase);
    // Readability is kept apart from the signed deltas: an amount is -1
    // when unreadable, a delta is only computed from two readable amounts.
    bool boxRead = delivery.boxBefore >= 0 && delivery.boxAfter >= 0;
    bool baseRead = delivery.baseBefore >= 0 && delivery.baseAfter >= 0;
    float gained;
    if (boxRead) gained = delivery.boxAfter - delivery.boxBefore;
    float debited;
    if (baseRead) debited = delivery.baseBefore - delivery.baseAfter;
    // The game's regular supplies may land in the base during the load and
    // hide that much of its loss.
    float income;
    if (delivery.loadBase) income = delivery.loadBase.StavkaIncome() - delivery.incomeBefore;
    if (income > 0) Print(string.Format("[Stavka] Logistics: %1 task %2: the game's regular supplies, up to %3, reached %4 during the load.", delivery.faction, delivery.taskId, income, delivery.loadBaseName), LogLevel.NORMAL);
    // No gain (<= 0) needs no payer: a base that rose during the load with no
    // truck gain is no refill. Any positive gain needs a readable base loss,
    // and may exceed it and that income by less than half a unit (float noise,
    // as the squads' debit check), so not even the last whole unit comes free.
    if (!boxRead) delivery.loadVerdict = "unverified";
    else if (gained <= 0) delivery.loadVerdict = "ok";
    else if (!baseRead || (debited <= 0 && income <= 0))
    {
      delivery.loadVerdict = "invalid";
      MarkInvalid(string.Format("%1 task %2: the truck gained %3 while %4 lost no readable supplies (%5 -> %6)", delivery.faction, delivery.taskId, gained, delivery.loadBaseName, delivery.baseBefore, delivery.baseAfter));
    }
    else if (gained - debited - income >= 0.5)
    {
      delivery.loadVerdict = "invalid";
      MarkInvalid(string.Format("%1 task %2: the truck gained %3 while %4 lost %5 and got at most %6", delivery.faction, delivery.taskId, gained, delivery.loadBaseName, debited, income));
    }
    else delivery.loadVerdict = "ok";
    // One line, parsed by the capacity analyzer (format unchanged): how is
    // one token (ended, cut_short, paused) and receipt is the last word. g
    // is the truck's signed gain and x the base's signed loss; either is -1
    // when one of its amounts was unreadable (the receipt then says
    // unverified or invalid), so only the verdict tells -1 apart.
    float g = -1;
    if (boxRead) g = gained;
    float x = -1;
    if (baseRead) x = debited;
    Print(string.Format("[Stavka] Logistics: %1 task %2: load %3 at %4: truck box %5 -> %6 (+%7)", delivery.faction, delivery.taskId, how, delivery.loadBaseName, delivery.boxBefore, delivery.boxAfter, g) + string.Format(", base %1 -> %2 (-%3); receipt %4.", delivery.baseBefore, delivery.baseAfter, x, delivery.loadVerdict), LogLevel.NORMAL);
    return delivery.loadVerdict != "invalid";
  }

  // The truck's box for a receipt: -1 when the truck or its box is gone or
  // unreadable, never 0.
  protected static float BoxLedger(IEntity truck)
  {
    if (!truck) return -1;
    return StavkaHqConstruction.Supplies(truck);
  }

  // The base's supplies for a receipt: -1 when the base or its default
  // consumer is gone, so a vanished base never reads as a debit.
  protected static float BaseLedger(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base || !base.GetResourceComponent()) return -1;
    SCR_ResourceConsumer consumer = base.GetResourceComponent().GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
    if (!consumer) return -1;
    return consumer.GetAggregatedResourceValue();
  }

  // Parked: offer the truck and its crew to construction. On acceptance
  // construction has already moved the squad's lease to itself
  // (StavkaHqSquads.Transfer inside OfferTruck); a refused offer leaves the
  // lease here, returned once at Done.
  protected void Offer(StavkaHqDelivery delivery)
  {
    RemoveMine(delivery);
    float distance = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.placePos);
    // The receipt, before construction can place or charge anything.
    delivery.offeredTruck = delivery.truck;
    delivery.offeredBox = StavkaHqConstruction.Supplies(delivery.truck);
    SCR_ResourceConsumer pool = StavkaHqConstruction.Pool(StavkaHqConstruction.Provider(delivery.truck));
    if (pool) delivery.offeredPool = pool.GetAggregatedResourceValue();
    Print(string.Format("[Stavka] Logistics: %1 task %2: offering the truck with box %3, pool %4, %5 m from the placement point.", delivery.faction, delivery.taskId, delivery.offeredBox, delivery.offeredPool, Math.Round(distance)), LogLevel.NORMAL);
    if (!StavkaHqConstruction.OfferTruck(delivery.faction, delivery.taskId, delivery.truck, delivery.group, delivery.squadId, LESSEE))
    {
      Halt(delivery, "construction refused the truck");
      Unavailable(delivery, "stuck", string.Format("construction refused the truck parked %1 m from the placement point", distance));
      return;
    }
    // Construction made the transfer inside OfferTruck: from here the lease is
    // construction's, and this file never returns it.
    delivery.stage = "offered";
    delivery.leased = false;
    Print(string.Format("[Stavka] Logistics: %1 task %2: truck parked %3 m from the placement point with %4 supplies; construction took it and its crew (squad %5).", delivery.faction, delivery.taskId, distance, Amounts(delivery.truck), delivery.squadId), LogLevel.NORMAL);
  }

  //------------------------------------------------------------------------------------------------
  // Stopping.

  protected void HaltFaction(string faction, string why)
  {
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (delivery.faction == faction) Halt(delivery, why);
    }
  }

  // Stop ordering: remove this file's waypoints. The truck and its supplies
  // stay. The lease is kept until construction's Done.
  protected void Halt(StavkaHqDelivery delivery, string why)
  {
    AllowMaxLOD(delivery);
    if (delivery.stage == "done" || delivery.stage == "halted") return;
    string was = delivery.stage;
    // A load cut short still gets its receipt; an invalid one marks the
    // match as no evidence. Nothing is reported from here, so a player's
    // takeover stays the player's.
    if (was == "loading") CloseLoad(delivery, "cut_short");
    delivery.stage = "halted";
    delivery.idle = 0;
    if (delivery.truck) m_Left.Set(delivery.truck, delivery.truck.GetOrigin());
    RemoveMine(delivery);
    string where = "";
    if (delivery.truck) where = string.Format(" The truck stays at %1 with %2 supplies.", delivery.truck.GetOrigin(), Supplies(delivery.truck));
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + " stopped at " + was + ": " + why + "." + where, LogLevel.NORMAL);
  }

  protected void ReturnLease(StavkaHqDelivery delivery)
  {
    AllowMaxLOD(delivery);
    UnwatchWaypoints(delivery.group);
    delivery.moveFailed.Unwatch();
    if (!delivery.leased) return;
    delivery.leased = false;
    StavkaHqSquads squads = StavkaHqSquads.ForFaction(delivery.faction);
    if (squads) squads.Return(delivery.squadId, LESSEE);
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": squad " + delivery.squadId + " returned.", LogLevel.NORMAL);
  }

  // The code a stop is reported with: what a player did is nobody's failure.
  static string Code(string why, string otherwise)
  {
    if (why.StartsWith("a player")) return "player";
    return otherwise;
  }

  // Once per task: construction cancels the task and calls Done, or after
  // `player` calls Done and asks again (Want).
  protected void Unavailable(StavkaHqDelivery delivery, string code, string why)
  {
    string key = Key(delivery.faction, delivery.taskId);
    if (m_Refused.Contains(key)) return;
    m_Refused.Set(key, code);
    Print("[Stavka] Logistics: " + delivery.faction + " task " + delivery.taskId + ": no delivery (" + code + "): " + why + ".", LogLevel.NORMAL);
    if (code == "stuck" && delivery.truck) CountStuck(delivery.faction, delivery.truck);
    StavkaHqConstruction.TruckUnavailable(delivery.faction, delivery.taskId, code);
  }

  protected void CountStuck(string faction, IEntity truck)
  {
    int times = 1;
    if (vector.DistanceXZ(truck.GetOrigin(), m_StuckAt.Get(truck)) <= STUCK_METRES) times += m_StuckTimes.Get(truck);
    m_StuckAt.Set(truck, truck.GetOrigin());
    m_StuckTimes.Set(truck, times);
    if (times >= STUCK_TIMES) Print(string.Format("[Stavka] Logistics: %1: the truck at %2 ended stuck there %3 times; it is left alone until it has moved %4 m.", faction, truck.GetOrigin(), times, STUCK_METRES), LogLevel.WARNING);
  }

  //------------------------------------------------------------------------------------------------
  // Checks.

  protected static string Key(string faction, string taskId)
  {
    return faction + "|" + taskId;
  }

  protected static bool Allowed(string faction)
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    return hq && hq.ConstructionAccepted() && hq.InControl();
  }

  // Why the truck can no longer be used, or "".
  protected static string Lost(StavkaHqDelivery delivery)
  {
    Vehicle truck = delivery.truck;
    if (!truck) return "the truck is gone";
    if (Destroyed(truck)) return "the truck was destroyed";
    return Unusable(truck);
  }

  // Why the game no longer lets Stavka use this truck, or "": a player is in
  // it or owns it, or the game's own transport groups selected it.
  protected static string Unusable(Vehicle truck)
  {
    if (PlayerAboard(truck)) return "a player got into the truck";
    if (PlayerOwned(truck)) return "a player owns the truck";
    SCR_SuppliesTransportSystem transport = SCR_SuppliesTransportSystem.GetInstance();
    if (transport && transport.IsVehicleSelected(truck)) return "a transport group of the game selected the truck";
    return "";
  }

  protected static bool Destroyed(Vehicle truck)
  {
    SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(truck.FindComponent(SCR_DamageManagerComponent));
    return damage && damage.GetState() == EDamageState.DESTROYED;
  }

  protected static bool PlayerAboard(Vehicle truck)
  {
    array<IEntity> occupants = {};
    Occupants(truck, occupants);
    foreach (IEntity occupant : occupants)
    {
      if (GetGame().GetPlayerManager().GetPlayerIdFromControlledEntity(occupant) != 0) return true;
    }
    return false;
  }

  protected static void Occupants(Vehicle truck, notnull array<IEntity> into)
  {
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(truck.FindComponent(BaseCompartmentManagerComponent));
    if (!compartments) return;
    array<BaseCompartmentSlot> slots = {};
    compartments.GetCompartments(slots);
    foreach (BaseCompartmentSlot slot : slots)
    {
      IEntity occupant = slot.GetOccupant();
      if (occupant) into.Insert(occupant);
    }
  }

  // Somebody living sits in it. The game leaves the dead in their seats for ten
  // minutes and more.
  protected static bool Manned(Vehicle truck)
  {
    array<IEntity> occupants = {};
    Occupants(truck, occupants);
    foreach (IEntity occupant : occupants) if (Alive(occupant)) return true;
    return false;
  }

  // The dead in its seats are put out at the door, as a soldier does it
  // (SCR_RemoveCasualtyUserAction); its new crew could not sit there.
  protected static void PutOutDead(Vehicle truck)
  {
    array<IEntity> occupants = {};
    Occupants(truck, occupants);
    int dead;
    foreach (IEntity occupant : occupants)
    {
      ChimeraCharacter body = ChimeraCharacter.Cast(occupant);
      if (!body || Alive(body)) continue;
      CompartmentAccessComponent access = body.GetCompartmentAccessComponent();
      if (!access || !access.GetCompartment()) continue;
      access.KickFromVehicle(access.GetCompartment().PickDoorIndexForPoint(body.GetOrigin()));
      dead++;
    }
    if (dead > 0) Print("[Stavka] Logistics: " + dead.ToString() + " dead soldier(s) put out of the truck at " + truck.GetOrigin().ToString() + " for its new crew.", LogLevel.NORMAL);
  }

  protected static bool PlayerOwned(Vehicle truck)
  {
    SCR_VehicleSpawnProtectionComponent protection = SCR_VehicleSpawnProtectionComponent.Cast(truck.FindComponent(SCR_VehicleSpawnProtectionComponent));
    return protection && protection.GetVehicleOwner() > 0;
  }

  // It ended stuck too often where it stands (CountStuck).
  protected bool GivenUp(Vehicle truck)
  {
    return m_StuckTimes.Get(truck) >= STUCK_TIMES && vector.DistanceXZ(truck.GetOrigin(), m_StuckAt.Get(truck)) <= STUCK_METRES;
  }

  protected static bool Alive(IEntity entity)
  {
    SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(entity);
    if (!character) return false;
    CharacterControllerComponent controller = character.GetCharacterController();
    return controller && controller.GetLifeState() != ECharacterLifeState.DEAD;
  }

  protected static bool Member(SCR_AIGroup group, IEntity character)
  {
    if (!group || !character) return false;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity() == character) return true;
    }
    return false;
  }

  protected bool Claimed(Vehicle truck)
  {
    foreach (string key, StavkaHqDelivery delivery : m_Deliveries)
    {
      if (delivery.truck == truck && delivery.stage != "done") return true;
    }
    return false;
  }

  // The living players, as they stand in the world.
  protected void Players(notnull array<ChimeraCharacter> into)
  {
    PlayerManager players = GetGame().GetPlayerManager();
    array<int> ids = {};
    players.GetPlayers(ids);
    foreach (int id : ids)
    {
      ChimeraCharacter body = ChimeraCharacter.Cast(players.GetPlayerControlledEntity(id));
      if (body && Alive(body)) into.Insert(body);
    }
  }

  // A player has this free truck for now: he is getting into it, or took
  // supplies out of it less than TAKING_SECONDS ago (Taking).
  protected bool Taken(Vehicle truck)
  {
    if (m_TakenAt.Contains(truck) && StavkaHqSquads.Now() - m_TakenAt.Get(truck) < TAKING_SECONDS) return true;
    array<ChimeraCharacter> players = {};
    Players(players);
    foreach (ChimeraCharacter body : players)
    {
      CompartmentAccessComponent access = body.GetCompartmentAccessComponent();
      if (access && access.IsGettingIn() && Beside(body, truck)) return true;
    }
    return false;
  }

  protected static bool Beside(notnull IEntity body, notnull IEntity truck)
  {
    return vector.Distance(body.GetOrigin(), truck.GetOrigin()) <= PLAYER_METRES;
  }

  // Once a second for a truck no delivery has: supplies that leave its box
  // with a living player beside it are his doing. Whatever comes into it a
  // player loads: Stavka's squads load only on a delivery.
  protected void Taking(Vehicle truck)
  {
    float have = Supplies(truck);
    float had = have;
    if (m_Had.Contains(truck)) had = m_Had.Get(truck);
    m_Had.Set(truck, have);
    if (have != had) m_AloneSince.Remove(truck);
    if (have > had && !m_Loaded.Contains(truck)) m_Loaded.Set(truck, had);
    if (m_Loaded.Contains(truck) && have <= m_Loaded.Get(truck)) m_Loaded.Remove(truck);
    if (have >= had) return;
    array<ChimeraCharacter> players = {};
    Players(players);
    foreach (ChimeraCharacter body : players)
    {
      if (!Beside(body, truck)) continue;
      m_TakenAt.Set(truck, StavkaHqSquads.Now());
      return;
    }
  }

  // A drive from where it stands has ended stuck (CountStuck).
  protected bool Failed(IEntity vehicle)
  {
    return m_StuckTimes.Get(vehicle) > 0 && vector.DistanceXZ(vehicle.GetOrigin(), m_StuckAt.Get(vehicle)) <= STUCK_METRES;
  }

  // Why a player would see this vehicle turned or put elsewhere, or "".
  // failed: a drive from where it stands has failed, so only the near count.
  protected string Seen(notnull IEntity vehicle, bool failed)
  {
    array<ChimeraCharacter> players = {};
    Players(players);
    string seen = "";
    foreach (ChimeraCharacter body : players)
    {
      float metres = vector.Distance(body.GetOrigin(), vehicle.GetOrigin());
      if (metres <= NEAR_METRES) return "a player is within " + NEAR_METRES.ToString() + " m";
      if (!failed && metres <= LOOK_METRES && Looks(body, vehicle)) seen = "a player nearer than " + LOOK_METRES.ToString() + " m looks at it";
    }
    return seen;
  }

  // He has its middle, its nose or its tail in view (LOOK_COSINE round where
  // his head points) and neither ground nor anything solid in between. What a
  // bullet passes, like leaves, hides nothing here.
  protected static bool Looks(notnull ChimeraCharacter body, notnull IEntity vehicle)
  {
    vector eye = body.EyePosition();
    vector look = body.GetWorldTransformAxis(2);
    AimingComponent head = body.GetHeadAimingComponent();
    if (head && head.GetAimingDirectionWorld() != vector.Zero) look = head.GetAimingDirectionWorld();
    vector mins, maxs;
    vehicle.GetBounds(mins, maxs);
    TraceParam trace = new TraceParam();
    trace.Start = eye;
    trace.Flags = TraceFlags.WORLD | TraceFlags.ENTS;
    trace.LayerMask = EPhysicsLayerPresets.Projectile;
    array<IEntity> own = {};
    own.Insert(body);
    own.Insert(vehicle);
    SCR_EntityHelper.GetHierarchyEntityList(vehicle, own);
    IEntity ridden = CompartmentAccessComponent.GetVehicleIn(body);
    if (ridden)
    {
      own.Insert(ridden);
      SCR_EntityHelper.GetHierarchyEntityList(ridden, own);
    }
    trace.ExcludeArray = own;
    array<float> along = {};
    along.Insert(0);
    along.Insert(maxs[2]);
    along.Insert(mins[2]);
    foreach (float ahead : along)
    {
      vector point = vehicle.CoordToParent(Vector(0, LOOK_ABOVE, ahead));
      if (vector.Dot(vector.Direction(eye, point).Normalized(), look.Normalized()) < LOOK_COSINE) continue;
      trace.End = point;
      if (GetGame().GetWorld().TraceMove(trace, null) >= 1) return true;
    }
    return false;
  }

  // A squad that did not get out after its delivery takes the truck along to
  // its next task: where it leaves it, Stavka left it.
  protected void Follow()
  {
    array<IEntity> trucks = {};
    foreach (IEntity left, vector at : m_Left) trucks.Insert(left);
    foreach (IEntity entity : trucks)
    {
      Vehicle truck = Vehicle.Cast(entity);
      if (!truck || vector.DistanceXZ(truck.GetOrigin(), m_Left.Get(entity)) > LEFT_METRES) continue;
      array<IEntity> occupants = {};
      Occupants(truck, occupants);
      if (!occupants.IsEmpty() && !PlayerAboard(truck)) m_Left.Set(entity, truck.GetOrigin());
    }
  }

  // The game deletes a vehicle 20 to 40 minutes after its crew got out
  // (SCR_GarbageSystem), and a side gets no second engineer truck. So one it can
  // still use is held back from that, as the game does for its own transport
  // groups (SCR_TransportUnitComponent).
  protected void KeepTrucks()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsHQ()) continue;
      array<IEntity> vehicles = {};
      base.StavkaStartingVehicles(vehicles);
      foreach (IEntity entity : vehicles)
      {
        Vehicle truck = Vehicle.Cast(entity);
        if (!truck || !StavkaHqConstruction.Provider(truck)) continue;
        if (Claimed(truck))
        {
          m_Had.Remove(truck);
          m_Loaded.Remove(truck);
          m_AloneSince.Remove(truck);
        }
        else
        {
          Taking(truck);
          Alone(truck, base);
        }
        Keep(truck, !Destroyed(truck) && !PlayerOwned(truck) && !GivenUp(truck) && (Claimed(truck) || !DrivenOff(truck, base) || !m_Loaded.Contains(truck)));
      }
    }
  }

  protected void Keep(Vehicle truck, bool keep)
  {
    if (keep == m_Kept.Contains(truck)) return;
    SCR_SuppliesTransportSystem transport = SCR_SuppliesTransportSystem.GetInstance();
    SCR_GarbageSystem garbage = SCR_GarbageSystem.GetByEntityWorld(truck);
    if (!garbage || (transport && transport.IsVehicleSelected(truck))) return;
    garbage.UpdateBlacklist(truck, keep);
    if (keep)
    {
      m_Kept.Insert(truck);
      return;
    }
    m_Kept.RemoveItem(truck);
    // The game puts a vehicle on its list as somebody leaves it: that is past.
    if (!Manned(truck)) garbage.Insert(truck);
  }

  // It stands neither at its headquarters nor where Stavka left it: somebody
  // drove it there, perhaps with a load of his own.
  protected bool DrivenOff(IEntity truck, SCR_CampaignMilitaryBaseComponent home)
  {
    if (vector.DistanceXZ(truck.GetOrigin(), home.GetOwner().GetOrigin()) <= HOME_METRES) return false;
    return !m_Left.Contains(truck) || vector.DistanceXZ(truck.GetOrigin(), m_Left.Get(truck)) > LEFT_METRES;
  }

  // Once a second for a truck no delivery has: is it left alone where somebody
  // drove it?
  protected void Alone(Vehicle truck, SCR_CampaignMilitaryBaseComponent home)
  {
    bool alone = DrivenOff(truck, home) && !Manned(truck);
    array<ChimeraCharacter> players = {};
    if (alone) Players(players);
    foreach (ChimeraCharacter body : players) if (Beside(body, truck)) alone = false;
    if (!alone) m_AloneSince.Remove(truck);
    else if (!m_AloneSince.Contains(truck)) m_AloneSince.Set(truck, StavkaHqSquads.Now());
  }

  // Somebody drove it off and left it, not loaded by a player, and a crew can
  // walk there: it is the side's again, wherever it stands.
  protected bool LeftBehind(Vehicle truck, string faction)
  {
    if (m_Loaded.Contains(truck) || !m_AloneSince.Contains(truck) || StavkaHqSquads.Now() - m_AloneSince.Get(truck) < ALONE_SECONDS) return false;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    string holder;
    float nearest = ALONE_METRES;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsInitialized() || !base.GetFaction()) continue;
      float metres = vector.DistanceXZ(base.GetOwner().GetOrigin(), truck.GetOrigin());
      if (metres > nearest) continue;
      nearest = metres;
      holder = base.GetFaction().GetFactionKey();
    }
    return holder == faction;
  }

  protected static SCR_CampaignMilitaryBaseComponent Home(string faction)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base && base.IsHQ() && base.GetFaction() && base.GetFaction().GetFactionKey() == faction) return base;
    }
    return null;
  }

  // The depot that would sell the side an engineer truck now: only while it has
  // none left that Stavka could ever use, none it bought is alive, and the
  // lowest rank's wait since the last one is over. A depot where a bought truck
  // was given up as stuck sells the side no other.
  protected StavkaHqDepot ForSale(string faction, vector placePos, SCR_CampaignMilitaryBaseComponent payer, float owed, out string why)
  {
    why = "the side has no headquarters";
    SCR_CampaignMilitaryBaseComponent home = Home(faction);
    if (!home || !home.IsInitialized()) return null;
    Vehicle bought = Vehicle.Cast(home.m_StavkaBought);
    if (bought && !Destroyed(bought))
    {
      why = "the one it bought still exists";
      SCR_CampaignMilitaryBaseComponent from = home.m_StavkaBoughtFrom;
      if (from && GivenUp(bought) && vector.DistanceXZ(bought.GetOrigin(), from.GetOwner().GetOrigin()) <= HOME_METRES && !home.m_aStavkaStuckDepots.Contains(from)) home.m_aStavkaStuckDepots.Insert(from);
      return null;
    }
    why = "the game's own one can still be used";
    array<IEntity> vehicles = {};
    home.StavkaStartingVehicles(vehicles);
    foreach (IEntity entity : vehicles)
    {
      Vehicle truck = Vehicle.Cast(entity);
      if (!truck || !StavkaHqConstruction.Provider(truck) || Destroyed(truck) || GivenUp(truck)) continue;
      if (!PlayerOwned(truck) && (Claimed(truck) || !DrivenOff(truck, home) || LeftBehind(truck, faction))) return null;
    }
    SCR_RankInfoCampaign rank;
    SCR_Faction side = SCR_Faction.Cast(home.GetFaction());
    if (side && side.GetRanks()) rank = SCR_RankInfoCampaign.Cast(side.GetRanks().GetRankByID(SCR_ECharacterRank.PRIVATE, false));
    if (rank && home.m_fStavkaBoughtAt >= 0 && StavkaHqSquads.Now() - home.m_fStavkaBoughtAt < rank.GetRankRequestCooldown() / 1000)
    {
      why = "the wait since the last one is not over";
      return null;
    }
    return StavkaHqDepot.Find(faction, placePos, payer, owed, home.m_aStavkaStuckDepots, why);
  }

  protected Vehicle Buy(string faction, string taskId, vector placePos, out string why)
  {
    StavkaHqDepot depot = ForSale(faction, placePos, null, 0, why);
    if (!depot) return null;
    Vehicle truck = depot.Buy();
    if (!truck) return null;
    SCR_CampaignMilitaryBaseComponent home = Home(faction);
    home.m_StavkaBought = truck;
    home.m_StavkaBoughtFrom = depot.base;
    home.m_fStavkaBoughtAt = StavkaHqSquads.Now();
    m_Left.Set(truck, truck.GetOrigin());
    Print(string.Format("[Stavka] Logistics: %1 task %2: the side has no engineer truck left; %3 is bought at %4 for %5 supplies, %6 are left there.", faction, taskId, truck.GetPrefabData().GetPrefabName(), StavkaHqSquads.BaseLabel(depot.base), depot.price, Math.Round(BaseSupplies(depot.base))), LogLevel.NORMAL);
    return truck;
  }

  // The faction's own free engineer truck: the game's or the one Stavka bought.
  // One somebody drove off and left comes after those that stand where Stavka
  // knows them, but before a new one is bought: it costs nothing.
  protected Vehicle FindTruck(string faction)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    SCR_SuppliesTransportSystem transport = SCR_SuppliesTransportSystem.GetInstance();
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsHQ() || !base.GetFaction() || base.GetFaction().GetFactionKey() != faction) continue;
      Vehicle left = null;
      array<IEntity> vehicles = {};
      base.StavkaStartingVehicles(vehicles);
      foreach (IEntity entity : vehicles)
      {
        Vehicle truck = Vehicle.Cast(entity);
        if (!truck || BoxFault(truck, false) != "" || Claimed(truck) || Destroyed(truck)) continue;
        if (Manned(truck) || PlayerOwned(truck) || GivenUp(truck)) continue;
        if (transport && transport.IsVehicleSelected(truck)) continue;
        if (Taken(truck)) continue;
        if (!DrivenOff(truck, base)) return truck;
        if (!left && LeftBehind(truck, faction)) left = truck;
      }
      if (left) return left;
    }
    return null;
  }

  // Why the truck's box cannot serve the HQ, or "". The box is the provider
  // construction places from (StavkaHqConstruction.Provider) with the
  // SERVICE_HQ trait; its supplies and the pool the game's budget charges
  // must both read (StavkaHqConstruction.Supplies / Pool). With `reload`, the
  // game's load path must fill that same box: SCR_LoadSuppliesWaypoint
  // generates into SCR_ResourceComponent.FindResourceComponent(truck)
  // (VEHICLE_LOAD), which must be the provider's own resource component.
  protected static string BoxFault(IEntity truck, bool reload)
  {
    SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(truck);
    if (!provider) return "the truck carries no building provider";
    array<EEditableEntityLabel> traits = provider.GetAvailableTraits();
    if (!traits || !traits.Contains(EEditableEntityLabel.SERVICE_HQ)) return "the truck's building provider cannot place an HQ";
    float boxed = StavkaHqConstruction.Supplies(truck);
    if (boxed < 0) return "the truck's box supplies cannot be read";
    SCR_ResourceConsumer pool = StavkaHqConstruction.Pool(provider);
    if (!pool) return "the pool the game charges for the truck's box cannot be read";
    if (!reload) return "";
    SCR_ResourceComponent loaded = SCR_ResourceComponent.FindResourceComponent(truck);
    SCR_ResourceComponent box = SCR_ResourceComponent.FindResourceComponent(provider.GetOwner());
    if (!loaded || loaded != box) return "the game's load path does not fill the truck's box";
    if (!loaded.GetGenerator(EResourceGeneratorID.VEHICLE_LOAD, EResourceType.SUPPLIES)) return "the truck's box has no load generator";
    return "";
  }

  // Supplies in the truck's box, as construction reads them (0 if unreadable;
  // BoxFault refuses such a truck).
  protected static float Supplies(IEntity truck)
  {
    if (!truck) return 0;
    return Math.Max(0, StavkaHqConstruction.Supplies(truck));
  }

  // Both amounts, for the log: the box and the pool the game charges.
  protected static string Amounts(IEntity truck)
  {
    SCR_ResourceConsumer pool = StavkaHqConstruction.Pool(StavkaHqConstruction.Provider(truck));
    float pooled = -1;
    if (pool) pooled = pool.GetAggregatedResourceValue();
    return string.Format("box %1, pool %2", StavkaHqConstruction.Supplies(truck), pooled);
  }

  protected static float BaseSupplies(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base || !base.GetResourceComponent()) return 0;
    SCR_ResourceConsumer consumer = base.GetResourceComponent().GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
    // The stock load takes from this consumer without reading its answer:
    // a base whose consumer is missing or not consuming gives nothing.
    if (!consumer || !consumer.IsConsuming()) return 0;
    return consumer.GetAggregatedResourceValue();
  }

  // What a truck may take there: all but the players' reserve.
  protected static float Spare(SCR_CampaignMilitaryBaseComponent base)
  {
    return Math.Max(0, BaseSupplies(base) - StavkaHqSquads.SupplyReserve(base));
  }

  protected static string BaseName(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return "?";
    return base.GetBaseName();
  }

  // The nearest base of the faction that can spare the shortfall.
  // `reserved` of `reservedAt`'s supplies are already promised elsewhere.
  // So is the price of a truck from `depot`.
  protected static SCR_CampaignMilitaryBaseComponent FindLoadBase(string faction, vector from, float shortfall, SCR_CampaignMilitaryBaseComponent reservedAt, float reserved, StavkaHqDepot depot = null)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent best;
    float bestDistance = float.MAX;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.GetOwner() || !base.IsInitialized() || !base.GetFaction() || base.GetFaction().GetFactionKey() != faction) continue;
      float free = Spare(base);
      if (base == reservedAt) free -= reserved;
      if (depot && base == depot.base) free -= depot.price;
      if (free < shortfall) continue;
      float distance = vector.DistanceXZ(from, base.GetOwner().GetOrigin());
      if (distance < bestDistance)
      {
        bestDistance = distance;
        best = base;
      }
    }
    return best;
  }

  protected static float Speed(Vehicle truck)
  {
    Physics physics = truck.GetPhysics();
    if (!physics) return 0;
    return physics.GetVelocity().Length();
  }

  //------------------------------------------------------------------------------------------------
  // Waypoints: only this file's own are ever removed.

  protected static AIWaypoint SpawnWaypoint(ResourceName prefab, vector origin)
  {
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return null;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    origin[1] = GetGame().GetWorld().GetSurfaceY(origin[0], origin[2]);
    parameters.Transform[3] = origin;
    return AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
  }

  // Every new order passes CrewFault first (after this file's own previous
  // waypoints are taken off); a refused one is deleted and the delivery stops.
  protected bool Give(StavkaHqDelivery delivery, AIWaypoint waypoint)
  {
    RemoveMine(delivery);
    string why = CrewFault(delivery);
    if (why != "")
    {
      SCR_EntityHelper.DeleteEntityAndChildren(waypoint);
      Halt(delivery, why);
      Unavailable(delivery, "no_squad", why);
      return false;
    }
    delivery.mine.Insert(waypoint);
    delivery.current = waypoint;
    delivery.group.AddWaypoint(waypoint);
    if (delivery.along && delivery.stage.StartsWith("to_")) Along(delivery, true);
    return true;
  }

  // The game moves a group in parts, each vehicle's crew and those on foot,
  // and ends the whole group's order when the part on foot gets stuck. So on
  // the truck's way a soldier left behind follows as one of its crew; before
  // any other order he is one of those on foot again.
  protected static void Along(StavkaHqDelivery delivery, bool on)
  {
    if (!delivery.group) return;
    SCR_AIGroupUtilityComponent utility = delivery.group.GetGroupUtilityComponent();
    if (!utility || !utility.m_GroupMovementComponent) return;
    int part = AIGroupMovementComponent.DEFAULT_HANDLER_ID;
    if (on)
    {
      SCR_AIGroupVehicle vehicle = utility.m_VehicleMgr.FindVehicle(delivery.truck);
      if (!vehicle || vehicle.GetSubgroupHandleId() < 0) return;
      part = vehicle.GetSubgroupHandleId();
    }
    array<AIAgent> agents = {};
    delivery.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      ChimeraCharacter body = ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!body || body.IsInVehicle()) continue;
      int now = utility.m_GroupMovementComponent.GetAgentMoveHandlerId(agent);
      if (now != part) utility.m_GroupMovementComponent.MoveAgentToHandler(agent, now, part);
    }
  }

  protected static bool Pending(StavkaHqDelivery delivery, AIWaypoint waypoint)
  {
    if (!delivery.group || !waypoint) return false;
    array<AIWaypoint> waypoints = {};
    delivery.group.GetWaypoints(waypoints);
    return waypoints.Contains(waypoint);
  }

  protected void RemoveMine(StavkaHqDelivery delivery)
  {
    if (delivery.along) Along(delivery, false);
    array<AIWaypoint> waypoints = {};
    if (delivery.group) delivery.group.GetWaypoints(waypoints);
    foreach (AIWaypoint waypoint : delivery.mine)
    {
      if (!waypoint) continue;
      if (waypoints.Contains(waypoint)) delivery.group.RemoveWaypoint(waypoint);
      SCR_EntityHelper.DeleteEntityAndChildren(waypoint);
    }
    delivery.mine.Clear();
    delivery.current = null;
  }
}

// How much one step of the game's load may take; the game has no setter.
modded class SCR_SuppliesTransferWaypoint
{
  void StavkaTransfer(float amount)
  {
    m_fTransferAmount = amount;
  }
}

// The game's own starting vehicles of a headquarters, read only, and what its
// regular supply packages have brought to a base: each counts in full, also
// when the base had room for less of it.
modded class SCR_CampaignMilitaryBaseComponent
{
  protected float m_fStavkaIncome;
  // At a headquarters: the engineer truck Stavka bought for the side, where
  // and when, and the bases where one it bought could not leave the depot.
  IEntity m_StavkaBought;
  SCR_CampaignMilitaryBaseComponent m_StavkaBoughtFrom;
  ref array<SCR_CampaignMilitaryBaseComponent> m_aStavkaStuckDepots = {};
  float m_fStavkaBoughtAt = -1;

  float StavkaIncome()
  {
    return m_fStavkaIncome;
  }

  override protected void AddRegularSupplyPackage(notnull SCR_CampaignFaction faction)
  {
    super.AddRegularSupplyPackage(faction);
    m_fStavkaIncome += m_iSupplyRegenAmount;
  }

  // What the game gave the headquarters, and the truck Stavka bought.
  void StavkaStartingVehicles(notnull array<IEntity> into)
  {
    foreach (IEntity vehicle : m_aStartingVehicles)
    {
      if (vehicle) into.Insert(vehicle);
    }
    if (m_StavkaBought) into.Insert(m_StavkaBought);
  }
}

modded class SCR_BaseGameMode
{
  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (Replication.IsServer()) StavkaHqLogistics.Start(this);
  }

  override protected void OnGameModeEnd(SCR_GameModeEndData endData)
  {
    StavkaHqLogistics.Stop("the mission ended");
    super.OnGameModeEnd(endData);
  }
}
