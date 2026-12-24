// The integrated acceptance run of native construction and logistics for the
// HQ seat (StavkaHqConstruction.c, StavkaHqLogistics.c, StavkaHqSquads.c),
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqLogistics 1
//   [-stavkaSmokeHqFaction US|USSR]   (default USSR)
//   [-stavkaSmokeMinutes N]           (default 45; the wall on world time)
//   [-stavkaSmokeHqLogisticsCase cancel|release|killed|tools|stays|far|income|gift|broken|dead|near|watched|looked|reboard|bought|barred|left]   (one case run, below)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// The faction's seat is a real bridge (StavkaRuntime) from an HQ config that
// declares hq_squads and hq_construction; only its transport is the
// acceptance fixture (StavkaFixtureTransport): its connect 200 accepts both,
// a tick reply in mode "llm" is the grant, and the one selection is a queued
// `select_hq_task` naming the first Establish option. Everything else is the
// production path: the game's starter truck, the squads' lease, the game's
// waypoints, placement and charge, AI labour and the game's own base.
//
// The primary path, in order (one phase at a time, each with its own limit):
//   settle   connect declared hq_construction and the 200 accepted it; the
//            other faction, never negotiated, is not asked (NotAsked)
//   control  the grant puts Stavka in control; the HQ's starter trucks are read
//   option   with no Seize task ever selected, an Establish option appears
//            (cold start) and every listed site is legal; the fixture selects it
//   task     the game's own Establish task exists and is construction's
//   lease    the first lease for it succeeds: one squad, lessee "logistics"
//   moving   activity is sent as 1 group, its living members, stage "moving",
//            1 vehicle, and that exact activity reached the wire; no build
//            value before payment
//   accepted the truck construction took is a starter truck of this HQ, and
//            the lease moved to "construction"
//   paid     the game's budget hook took exactly 500 from that truck's box
//   building activity: 1 group, its living members, "building", 1 vehicle;
//            soldiers contribute and the build value grows
//   built    BaseBuilt and HqRecorded hold, the task outcome the game set is
//            COMPLETED (unobserved: UNPROVEN, never a pass), the base is the
//            faction's and registered, no second Establish lived alongside,
//            the lease is back, and no build marked the run invalid
// Then, with ROUND_SECONDS of the wall left, round 2: the same starter
// truck (300 left after the first HQ) on a live Establish option is loaded
// at a friendly base with the game's load waypoint; its load receipt must
// show the base losing exactly what the same truck gained, less what the
// game's regular supplies brought to that base meanwhile, and the round
// repeats the checks above. A load that gives more than that fails the run.
// New control points in HQ radio reach are logged as
// expansion, not captures.
// Not run in this pass and reported UNPROVEN, in the plan for the next ones
// (no override; each through the game's own paths): the reload trip, a
// refused transfer, a player in the truck before placement, the US cold start
// and seat takeover (Reported, NoSecondEstablish), a player taking the worker
// squad, a paid build losing its truck, the game ending the task after
// placement (StoppedOnTaskEnd), the full release by the wire reply, and the
// >10 s pause without a seat event (no normal path reaches it).
//
// A case run (-stavkaSmokeHqLogisticsCase) runs round 1 only and adds one
// case, its assertions named "case <name>:", apart from the planned list:
//   cancel   on a live, paid, partly built layout (a credited action, a
//            readable 0 < value < the layout's required value) the smoke ends
//            the task through the game's own task system (CANCELLED); the
//            game's CANCELLED must be seen for that id, the same layout stay
//            readable and unchanged over at least two construction ticks and
//            a full action duration, and no action, charge, box change,
//            recruitment, new build or lease path may follow but one Return.
//            A layout completed before the trigger leaves the case unproven.
//   release  during a real crewed drive (stage to_site or to_load, a live
//            waypoint logistics owns on the group, before any offer) the
//            mission ends, as the game's end data says it (the game itself
//            goes on); from the seat's release event the bridge sends exactly
//            one final ack tick, with the outcome, and stops; that tick lists no option (the revision moved if some
//            were listed) and reports the task with its id, kind, target and
//            the game's state and an idle activity, no stale activity on any
//            task; none of logistics' waypoints is on the group at the first
//            frame after the release and at 30 s; at 30 s the task is live
//            and read only, the truck has the same box, no spend, load or
//            placement followed, and the squad has no lessee with at most
//            one lease-ended event (Return/EndLease lines: from the log).
//   killed   FORCED: on a live, paid, partly built layout the smoke kills the
//            crew. Another squad must finish the same layout with its one
//            charge, and the game make its base.
//   tools    FORCED: from the charge on, the smoke takes the entrenching tool
//            off every soldier construction leases for the layout, so no crew
//            can build it. The task must end through the game's CANCELLED with
//            the layout left standing and one charge, and then another
//            Establish be offered, selected and driven to.
//   stays    FORCED: no get-out of the first soldier of the crew told to leave
//            the truck at the site ever ends (StavkaHqStays.c). The crew must
//            still walk and the truck be empty within STAYS_SECONDS; then the
//            run goes on as without a case, so round 2 needs the same truck.
//   far      FORCED: the leased squad stands at the site, about 900 m from its
//            truck (StavkaHqFar.c). It must walk back, board and drive off
//            before the task is given up. The run ends there.
//   income   FORCED: the first delivery has to load at the headquarters, and
//            the game's regular supplies arrive there during that load
//            (StavkaHqIncome.c). The receipt must be ok and the truck drive
//            on to the site. The run ends there.
//   gift     FORCED: the same, but the supplies that arrive are nobody's. That
//            delivery must end and the run be marked as no evidence, and then
//            another Establish be offered. The run ends there.
//   broken   FORCED: the truck's gearbox is destroyed before its crew boards
//            it. At most two deliveries may end stuck with it; then no Establish
//            may be offered until the truck stands repaired somewhere else, and
//            one must be offered after that. The run ends there.
//   dead     FORCED: the whole crew is killed at the wheel. The next delivery
//            must get the same truck, with the dead still in its seats, and a
//            new crew must drive it. The run ends there.
//   near     FORCED: before Stavka has control a soldier who counts as a
//            living player (StavkaHqStandIn.c) stands 5 m from the engineer
//            truck. That must hold nothing back; his getting in, his sitting
//            in it and supplies leaving its box with him beside it must, the
//            last for a minute. He stays beside it, and the delivery must
//            take that truck all the same. The run ends there.
//   watched  FORCED: the same soldier is put round the truck and the product
//            asked each time whether it would turn the truck or change its
//            place: not with him 60 m off and the truck in clear view before
//            him (he faces it from eight sides), nor with him 20 m off; but
//            with something between, with his back to it, from 150 m, and at
//            60 m once a drive from there has failed. Then he stands 60 m off
//            with his back to it, and nothing may be held back for a player
//            until the truck has driven off. The run ends there.
//   looked   FORCED: the same table, but then he goes on looking at the truck
//            from 60 m. It may be neither turned nor put elsewhere, and the
//            first delivery takes it as it stands. If that one ends stuck
//            within 20 m, the truck must change places before the next
//            delivery though he still looks, and that delivery, its turn not
//            held back either, must drive it off. A first delivery that gets
//            away leaves the case unproven.
//            The run ends there.
//   reboard  FORCED: the first delivery has to load at the headquarters, and
//            the crew is put out of the truck, as the game does it after a
//            failed drive (StavkaHqReboard.c), once on the leg to the load and
//            once more on the leg to the site. Each time it must board again
//            and the truck drive on. The run ends there.
//   bought   FORCED: the side's engineer truck is destroyed before the first
//            Establish. Nothing may be offered while the side holds no vehicle
//            depot, nor while the one it is then given cannot spare the price of
//            a truck. After that a truck must be bought there, once, loaded and
//            the base built with it. The run ends there.
//   barred   FORCED: as bought, and then the gearbox of the bought truck is
//            destroyed before its crew boards it, and the truck deleted, as the
//            game's clean-up would, once two deliveries ended stuck with it. The
//            depot must then sell the side no other, though it could. The run
//            ends there.
//   left     FORCED: before Stavka has control the engineer truck is put on a
//            road 400 m off, as if somebody had driven it there, with a soldier
//            who counts as a living player beside it, then with a load of his in
//            its box: it must not be the side's. Then nobody is near and the load
//            is gone: after five minutes it must be, and the delivery must build
//            the base with it from where it stands. The run ends there.
//
// The result is $profile:stavka-hq-logistics-smoke-result.json.
class StavkaHqLogisticsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float OPTION_SECONDS = 120;
  static const float TASK_SECONDS = 30;
  static const float LEASE_SECONDS = 20;
  static const float MOVING_SECONDS = 20 * 60;
  static const float PAID_SECONDS = 10 * 60;
  static const float BUILT_SECONDS = 25 * 60;
  // After the game's built evidence: base registration, radio relay, the
  // task's terminal state and the lease's return may each take a moment.
  static const float SETTLE_BUILT_SECONDS = 30;
  static const float WIRE_SECONDS = 5;
  static const int CATALOG = 500;
  // A second round (the same truck, now short, reloads at a friendly base)
  // starts only with this much of the wall left.
  static const float ROUND_SECONDS = 11 * 60;

  ref StavkaConfig shared;
  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "USSR";
  string other = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float wall = 45 * 60;
  float startedAt = -1;
  float lastStep;

  string phase = "settle";
  float phaseAt;
  string taskId;
  string squadId;
  ref array<IEntity> starters = {};
  ref StavkaHqBerthCheck berths = new StavkaHqBerthCheck();
  ref StavkaHqStandIn standIn;
  // Activity seen while moving, until it is seen on the wire.
  string movingJson;
  float movingAt;
  bool movingChecked;
  bool wireChecked;
  bool buildingChecked;
  float boxAtAccept = -1;
  float valueSeen = -1;
  bool grew;
  int peakContributors;
  // NoSecondEstablish, every second from the task to the end of the build.
  int secondChecks;
  bool secondFailed;
  // NoWorkBeforePaid, every second until the charge: one line at the end.
  int unpaidChecks;
  bool unpaidFailed;
  // 1: the starter truck as the game gave it; 2: the same truck again, short.
  int round = 1;
  // Recovery boarding tries seen ending early (BoardIdleObserve).
  string idleTask;
  int idleTaskEnds;
  int idleSeen;
  IEntity firstTruck;
  // The first truck's replication id, kept when round 1 is offered, so a
  // truck destroyed later cannot erase the same-truck proof.
  RplId firstTruckId = RplId.Invalid();
  // Read-only HQ supply diagnostic: the last aggregate seen per HQ base.
  ref map<string, float> hqSupplies = new map<string, float>();
  bool reloadProven;
  bool reloadChecked;
  // Control points with HQ radio both ways when Stavka took control.
  ref array<string> coveredBefore = {};
  // Control points in reach when this round's site was selected.
  ref array<string> coveredAtSelect = {};

  // A case run: "", "cancel" or "release".
  string caseName = "";
  bool caseTriggered;
  bool caseClosed;
  float caseAt = -1;
  // What held when the case was triggered.
  int caseActions;
  float caseCharged;
  int caseCharges;
  string casePayment;
  float caseBox = -1;
  int caseLedger;
  int caseSpent;
  int caseBuilds;
  int caseTicks;
  IEntity caseTruck;
  RplId caseTruckId = RplId.Invalid();
  vector caseTruckPos;
  SCR_AIGroup caseGroup;
  ref array<AIWaypoint> caseOwned = {};
  // cancel: the layout and its value at the trigger, what it needs, the
  // game's action duration, and every reading after.
  IEntity caseLayout;
  float caseValue = -1;
  float caseRequired = -1;
  float caseDuration = -1;
  int caseSamples;
  int caseChanged;
  int caseUnreadable;
  float caseFirstSample = -1;
  float caseLastSample = -1;
  // release: the release event, when the bridge went inactive, and the
  // squads' lease ends seen for the squad after the trigger.
  float releasedAt = -1;
  string releasedWhy;
  float inactiveAt = -1;
  int ticksAtRelease = -1;
  int leaseEnds;
  string leaseEndWhy;
  // release: the seat's revision, option count and the task's target at the
  // trigger, and the group's waypoints seen at the first frame after the
  // release event.
  int caseRevision = -1;
  int caseOptions = -1;
  string caseTarget;
  float earlyAt = -1;
  // The game's state of the task when the bridge stopped (right after the
  // final ack), compared with what that ack said.
  string ackState = "";
  int earlyKept = -1;
  int earlyOnGroup = -1;
  // killed and tools: every squad construction leased for the layout, the
  // tools taken, when the task ended, and the next one.
  ref array<string> caseCrews = {};
  int caseTools;
  string caseSite;
  float caseEndedAt = -1;
  string caseNext;
  vector caseNextFrom;
  bool caseNextSeen;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqLogistics", value) && value == "1";
  }

  void StavkaHqLogisticsSmoke()
  {
    string which;
    if (System.GetCLIParam("stavkaSmokeHqFaction", which) && which == "US") { engine = "US"; other = "USSR"; }
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    string named;
    if (System.GetCLIParam("stavkaSmokeHqLogisticsCase", named) && (named == "cancel" || named == "release" || named == "killed" || named == "tools" || named == "stays" || named == "far" || named == "income" || named == "gift" || named == "broken" || named == "dead" || named == "near" || named == "watched" || named == "looked" || named == "reboard" || named == "bought" || named == "barred" || named == "left")) caseName = named;
    if (caseName == "income" || caseName == "gift") StavkaHqLogistics.s_StavkaBrings = caseName;
    StavkaHqLogistics.s_StavkaFar = caseName == "far";
    // Observers only: the game's own events, read for the case's evidence.
    StavkaHqSquads.GetOnLeaseEnded().Insert(OnLeaseEnded);
    StavkaHq.GetOnReleased().Insert(OnReleased);
    shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-logistics-smoke";
    shared.missionId = "everon-hq-logistics-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig side = shared.Side(engine);
    side.hqSquads = true;
    side.hqConstruction = true;
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(side)) bridge = null;
    Check(bridge != null && bridge.hq != null, engine + ": a real bridge holds the seat");
    Print("[StavkaHqLogisticsSmoke] faction " + engine + ", wall " + wall.ToString() + " s, case " + caseName + ".", LogLevel.NORMAL);
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqLogisticsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqLogisticsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  // A check function's answer: "" holds, anything else is what failed.
  void Holds(string answer, string label)
  {
    Check(answer.IsEmpty(), label, answer);
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqLogisticsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static float Now()
  {
    return StavkaHqSquads.Now();
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqLogisticsSmoke] phase " + next + " at " + Math.Round(now).ToString() + " s.", LogLevel.NORMAL);
  }

  // Past this phase's limit: one failure, and the run ends.
  bool Late(float now, float limit, string label)
  {
    if (now - phaseAt <= limit) return false;
    Check(false, label, "not within " + limit.ToString() + " s");
    Finish(phase + " timed out");
    return true;
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = Now();
    // The bridge's stop after a release, at frame resolution.
    if (releasedAt >= 0 && inactiveAt < 0 && bridge && !bridge.active)
    {
      inactiveAt = now;
      ackState = TaskState(taskId);
    }
    // The group's waypoints at the first frame after the release event.
    if (releasedAt >= 0 && earlyAt < 0 && caseName == "release")
    {
      earlyAt = now - releasedAt;
      earlyKept = Kept(earlyOnGroup);
    }
    if (startedAt < 0)
    {
      startedAt = now;
      phaseAt = now;
      lastStep = now;
      Check(bridge && StavkaHq.ForFaction(engine) == bridge.hq, engine + ": after the game mode's start the seat is still this bridge's");
    }
    if (now - startedAt > wall) { Finish("wall " + wall.ToString() + " s"); return; }
    // One step a second, after the bridge and construction ran theirs.
    if (now - lastStep < 1) return;
    lastStep = now;
    HqSupplies();
    berths.Update(this, now);
    if (!caseTriggered && StavkaHqLogistics.s_StavkaBrought.Contains(engine))
    {
      caseTriggered = true;
      caseAt = now;
    }
    // A triggered case watches its own evidence until it closes.
    if (caseTriggered && caseName != "stays" && caseName != "far")
    {
      if (caseName == "cancel") CancelStep(now);
      else if (caseName == "killed") KilledStep(now);
      else if (caseName == "tools") ToolsStep(now);
      else if (caseName == "income" || caseName == "gift") LoadStep(now);
      else if (caseName == "broken" || caseName == "barred") BrokenStep(now);
      else if (caseName == "dead") DeadStep(now);
      else if (caseName == "looked") LookedStep(now);
      else if (caseName == "reboard") ReboardStep(now);
      else ReleaseStep(now);
      return;
    }
    if (!bridge || !bridge.hq) { Check(false, engine + ": the bridge keeps its seat"); Finish("no seat"); return; }
    StavkaHq hq = bridge.hq;

    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      Check(wire.Saw("/api/connect", "\"hq_construction\":true") && hq.ConstructionAccepted(), engine + ": the connect declared hq_construction and its 200 accepted it");
      Holds(StavkaHqConstructionChecks.NotAsked(other), other + ": a faction that never negotiated hq_construction is not asked");
      Starters();
      berths.Remember(starters);
      if (caseName == "near" || caseName == "watched" || caseName == "looked" || caseName == "left")
      {
        Vehicle engineer = StavkaHqLogistics.StavkaTruck(engine);
        if (!CaseCheck(engineer != null, "the faction has a free engineer truck before the case begins")) { Finish("case " + caseName + ": no truck"); return; }
        caseTruck = engineer;
        lookedFrom = engineer.GetOrigin();
        standIn = new StavkaHqStandIn(this, engineer);
        Enter("standin", now);
        return;
      }
      Grant(now);
      return;
    }

    if (phase == "standin")
    {
      if (!standIn.Step(now))
      {
        float limit = STANDIN_SECONDS;
        if (caseName == "left") limit += StavkaHqLogistics.ALONE_SECONDS;
        Late(now, limit, "case " + caseName + ": the stand-in's table is through");
        return;
      }
      Grant(now);
      return;
    }

    if (phase == "control")
    {
      if (!hq.InControl())
      {
        Late(now, CONTROL_SECONDS, engine + ": a tick reply in mode llm puts Stavka in control of the seat");
        return;
      }
      Check(true, engine + ": a tick reply in mode llm puts Stavka in control of the seat");
      Covered(coveredBefore);
      Check(!starters.IsEmpty(), engine + ": the game gave the HQ its starting vehicles", starters.Count().ToString() + " vehicles");
      if (Depot()) Enter("no_truck", now);
      else Enter("option", now);
      return;
    }

    if (phase == "no_truck" || phase == "no_depot" || phase == "poor_depot")
    {
      DepotStep(hq, now);
      return;
    }

    if (phase == "option")
    {
      StavkaHqOption option = Establish(hq);
      if (!option)
      {
        Late(now, OPTION_SECONDS, engine + ": an Establish option appears");
        return;
      }
      if (round == 1 && !Depot())
      {
        int seize = StavkaHqConstructionChecks.SeizeTasks(engine);
        Check(seize == 0, engine + ": cold start, the Establish option appears with no Seize task", seize.ToString() + " Seize tasks");
      }
      Holds(StavkaHqConstructionChecks.OptionsLegal(engine), engine + ": every listed Establish site is one the game accepts now");
      Holds(StavkaHqConstructionChecks.OptionsClear(engine), engine + ": no listed Establish site is obstructed or beside a point the truck had no way to");
      wire.Queue("hq-logistics-smoke-" + engine + "-" + round.ToString(), option.id, hq.revision);
      if (depotBase) depotBefore = depotBase.GetSupplies();
      Print("[StavkaHqLogisticsSmoke] " + engine + " selects " + option.id + " (" + option.targetId + ") at r" + hq.revision.ToString() + ".", LogLevel.NORMAL);
      coveredAtSelect.Clear();
      Covered(coveredAtSelect);
      Enter("task", now);
      return;
    }

    StavkaHqBuild build;
    if (phase == "task")
    {
      build = Open();
      if (!build)
      {
        Late(now, TASK_SECONDS, engine + ": the selection makes the game's Establish task");
        return;
      }
      taskId = build.taskId;
      Holds(StavkaHqConstructionChecks.StockTask(engine, taskId), engine + ": " + taskId + " is the game's own live Establish task, construction's");
      Enter("lease", now);
      return;
    }

    build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build) { Check(false, engine + ": construction keeps the build " + taskId); Finish("build gone"); return; }
    // Construction saw the game's base: settle in "built", where every
    // positive requirement (radio both ways, HQ recorded, COMPLETED,
    // placed_built) is still checked after a bounded wait. Radio is
    // recalculated a tick after the base registers.
    if (phase == "building" && build.madeBase)
    {
      FinishBuilding(now);
      return;
    }
    // looked: the delivery that took the truck as it stood has ended.
    if (caseName == "looked" && build.done && !build.truck && (phase == "lease" || phase == "moving"))
    {
      caseTriggered = true;
      caseAt = now;
      return;
    }
    if (build.done && phase != "built")
    {
      Check(false, engine + ": " + taskId + " stays open until it is built", "finished in phase " + phase + ": " + build.doneWhy + " (" + build.doneDetail + "), blocked " + build.blocked);
      Finish("the build ended early");
      return;
    }

    // While the task lives and options keep refreshing, never a second one.
    if (phase != "built") Second();

    if (phase == "lease")
    {
      StavkaHqSquad squad = Leased("logistics");
      if (!squad)
      {
        Late(now, LEASE_SECONDS, engine + ": the first lease for " + taskId + " succeeds");
        return;
      }
      squadId = squad.id;
      StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
      Check(executor && executor.Lessee(squadId) == "logistics" && executor.LeasedGroup(squadId) == squad.group, engine + ": the first lease for " + taskId + " succeeds, to logistics", squadId);
      if (Depot()) DepotSale();
      Enter("moving", now);
      return;
    }

    if (phase == "moving") BoardIdleObserve();
    if (phase == "moving")
    {
      Unpaid();
      StavkaHqSquads leases = StavkaHqSquads.ForFaction(engine);
      if (!build.truck && !movingChecked && leases)
      {
        int alive = AliveIn(leases.LeasedGroup(squadId));
        if (alive > 0 && StavkaHqConstructionChecks.ActivityJson(engine, taskId).Contains("\"stage\":\"moving\""))
        {
          movingChecked = true;
          Holds(StavkaHqConstructionChecks.ActivityIs(engine, taskId, 1, alive, "moving", 1), engine + ": while logistics drives, the activity is its squad, " + alive.ToString() + " living members, moving, one vehicle");
          // The whole task object as construction lists it (task_id and
          // activity together); the bridge puts it in the tick unchanged.
          movingJson = TaskJson(taskId);
          movingAt = now;
          // Moving activity seen but the task not listed: the wire check
          // cannot pass, so it fails here with the task id.
          if (movingJson.IsEmpty())
          {
            wireChecked = true;
            Check(false, engine + ": the moving activity of " + taskId + " reached the wire in a tick", "construction listed no task object for " + taskId);
          }
        }
      }
      WireCheck(now);
      if (caseName == "release" && !build.truck && ReleaseTrigger(build, now)) return;
      if (caseName == "far" && FarStep(build, now)) return;
      if ((caseName == "broken" || caseName == "barred") && BrokenTrigger(now)) return;
      if (caseName == "dead" && DeadTrigger(now)) return;
      if ((caseName == "near" || caseName == "watched") && StandInEnd(now)) return;
      if (caseName == "reboard" && ReboardTrigger(now)) return;
      if (!build.truck)
      {
        Late(now, MOVING_SECONDS, engine + ": the truck reaches the site and construction takes it");
        return;
      }
      if (!movingChecked) Unproven(engine + ": the moving activity", "the truck was taken before a member was seen alive with stage moving");
      if (caseName == "release")
      {
        Unproven("case release: the full release by the wire reply", "the truck was taken before a crewed drive with a live owned waypoint was seen");
        Finish("case release not triggered");
        return;
      }
      if (!wireChecked && !movingJson.IsEmpty()) Check(false, engine + ": the moving activity reached the wire", movingJson);
      if (!Depot()) Check(starters.Contains(build.truck), engine + ": the truck construction took is a starting vehicle the game gave this HQ");
      else Check(!starters.Contains(build.truck) && build.truck == depotTruck, engine + ": the truck construction took is the bought one");
      if (caseName == "looked")
      {
        CaseCheck(StavkaHqLogistics.s_StavkaHeld > 0 && berths.Changes() == 0, "while he looks at it the truck is neither turned nor put elsewhere", StavkaHqLogistics.s_StavkaHeld.ToString() + " times held back: " + StavkaHqLogistics.s_StavkaHeldFor);
        Unproven("case looked: after a failed drive the truck changes places though a player looks at it", "the truck drove out of its place as it stood");
        Finish("case looked: no failed drive");
        return;
      }
      if (round == 1)
      {
        firstTruck = build.truck;
        firstTruckId = Replication.FindId(build.truck);
      }
      else Check(build.truck == firstTruck, engine + ": the second Establish uses the same starter truck");
      StavkaHqSquads executor2 = StavkaHqSquads.ForFaction(engine);
      Check(executor2 && executor2.Lessee(squadId) == "construction" && build.squadId == squadId, engine + ": on acceptance the lease of " + squadId + " moved to construction");
      IEntity offered;
      float receiptPool;
      bool receipt = StavkaHqLogistics.Receipt(engine, taskId, offered, boxAtAccept, receiptPool);
      Check(receipt && offered == build.truck && boxAtAccept >= CATALOG, engine + ": the offer receipt: this truck arrived with the supplies the HQ costs", "box " + boxAtAccept.ToString() + ", pool " + receiptPool.ToString());
      ParkChecks(build);
      if (round == 2) Reload();
      else if (caseName == "stays") SCR_AIGetOutVehicle.s_StavkaCrew = build.crew;
      Enter("paid", now);
      return;
    }

    if (phase == "paid")
    {
      if (build.payment != "paid")
      {
        Unpaid();
        Late(now, PAID_SECONDS, engine + ": the HQ is placed and paid");
        return;
      }
      Holds(StavkaHqConstructionChecks.Paid(engine, taskId, CATALOG), engine + ": the game's budget hook took exactly " + CATALOG.ToString() + " from the truck's pool");
      float box = StavkaHqConstruction.Supplies(build.truck);
      Check(build.truck && Math.AbsFloat(boxAtAccept - box - CATALOG) < 0.5, engine + ": the truck's box went from the offer receipt down by exactly the price", Math.Round(boxAtAccept).ToString() + " -> " + Math.Round(box).ToString());
      Enter("building", now);
      return;
    }

    if (phase == "building")
    {
      peakContributors = Math.Max(peakContributors, build.contributors);
      float value = StavkaHqConstructionChecks.BuildValue(engine, taskId);
      if (valueSeen >= 0 && value > valueSeen) grew = true;
      if (value >= 0) valueSeen = value;
      if (caseName == "cancel" && CancelTrigger(build, value, now)) return;
      if (caseName == "killed" && KilledTrigger(build, value, now)) return;
      if (caseName == "tools" && ToolsTrigger(build, now)) return;
      if (caseName == "stays" && !caseClosed && StaysStep(build, now)) return;
      if (!buildingChecked && build.crew)
      {
        int working = AliveIn(build.crew);
        if (working > 0)
        {
          buildingChecked = true;
          Holds(StavkaHqConstructionChecks.ActivityIs(engine, taskId, 1, working, "building", 1), engine + ": while building, the activity is the crew, " + working.ToString() + " living members, building, one vehicle");
        }
      }
      if (!StavkaHqConstructionChecks.BaseBuilt(engine, taskId, Depot()).IsEmpty())
      {
        Late(now, BUILT_SECONDS, engine + ": the soldiers build the HQ and the game makes its base");
        return;
      }
      FinishBuilding(now);
      return;
    }

    if (phase == "built")
    {
      StavkaHqSquads executor3 = StavkaHqSquads.ForFaction(engine);
      bool returned = executor3 && executor3.Lessee(squadId).IsEmpty();
      SCR_CampaignMilitaryBaseComponent made = build.madeBase;
      bool registered = made && made.GetFaction() && made.GetFaction().GetFactionKey() == engine && made.IsInitialized();
      // The depot may lie farther off than the new base's own radio reaches.
      string baseWhy = StavkaHqConstructionChecks.BaseBuilt(engine, taskId, Depot());
      string radio = "HQ radio both ways";
      if (Depot()) radio = "it hears the HQ";
      string hqWhy = StavkaHqConstructionChecks.HqRecorded(engine, taskId);
      string outcome = StavkaHqConstructionChecks.TaskOutcome(engine, taskId);
      string doneWhy = StavkaHqConstructionChecks.Outcome(engine, taskId);
      // A bounded wait after positive built evidence, then the verdicts.
      bool settled = returned && registered && baseWhy.IsEmpty() && hqWhy.IsEmpty() && outcome != "unobserved" && !doneWhy.IsEmpty();
      if (!settled && now - phaseAt <= SETTLE_BUILT_SECONDS) return;
      Holds(baseWhy, engine + ": the game made a new base of the faction, relay above 1, " + radio);
      Holds(hqWhy, engine + ": the game's Establish task " + taskId + " holds the layout as its HQ");
      Check(registered, engine + ": the new base is registered and the faction's", BaseName(made));
      Print("[StavkaHqLogisticsSmoke] " + taskId + " outcome as the game set it: " + outcome + ".", LogLevel.NORMAL);
      if (outcome == "unobserved") Unproven(engine + ": " + taskId + " completed by the game", "task completion unproven: no state change observed");
      else Check(outcome == "COMPLETED", engine + ": the game itself set " + taskId + " COMPLETED", outcome);
      // Only the game's COMPLETED with a base is success; base_unconfirmed is not.
      Check(doneWhy == "placed_built", engine + ": construction finished " + taskId + " as placed_built", doneWhy);
      Holds(StavkaHqConstructionChecks.ActionsInReach(engine, taskId), engine + ": every credited build action of " + taskId + " was in the layout's action reach");
      Check(returned, engine + ": after the build the lease of " + squadId + " is back with the squads");
      Check(!secondFailed && secondChecks > 0, engine + ": no second Establish task while " + taskId + " lived", secondChecks.ToString() + " checks");
      Holds(StavkaHqConstructionChecks.RunValid(), "no build marked the run invalid (construction)");
      Check(!unpaidFailed && unpaidChecks > 0, engine + ": no build work before the charge for " + taskId, unpaidChecks.ToString() + " checks");
      Expansion();
      if (firstTruck && !Wrecked(firstTruck)) Check(!CountedDown(firstTruck), engine + ": the game does not count the truck of " + taskId + " down for its clean-up");
      float left = wall - (now - startedAt);
      if (caseName == "bought")
      {
        caseTriggered = true;
        caseClosed = true;
        CaseCheck(firstTruck && firstTruck == depotTruck, "the base is built with the bought truck");
      }
      if (caseName == "left")
      {
        caseClosed = true;
        CaseCheck(firstTruck == caseTruck, "the base is built with the truck somebody drove off");
      }
      if (round == 1 && caseName != "" && caseName != "stays")
      {
        Finish("case " + caseName + " ended with round 1 built");
        return;
      }
      if (round == 1 && left >= ROUND_SECONDS)
      {
        NextRound();
        Enter("option", now);
        return;
      }
      if (round == 1) Unproven("the second Establish with a reload of the same truck", Math.Round(left).ToString() + " s of the wall left, a round needs " + ROUND_SECONDS.ToString());
      Finish("built round " + round.ToString());
    }
  }

  // ---------------------------------------------------------------- cases

  // After the release event: the final ack tick, then the bridge stops; a
  // step is 1 s, so the allowance covers the step as well.
  static const float ACK_SECONDS = 5;
  // How long the released world is watched before the case's verdict.
  static const float RELEASE_WATCH_SECONDS = 30;
  // Until the release event, after the mission's end.
  static const float RELEASE_EVENT_SECONDS = 10;
  // stays: from the first get-out that hangs until the crew walks.
  static const float STAYS_SECONDS = 90;
  // far: from the squad's place far away until it drives.
  static const float FAR_SECONDS = 900;

  // near, watched, looked and left: the stand-in's table before control.
  static const float STANDIN_SECONDS = 150;

  void Grant(float now)
  {
    wire.mode = "llm";
    wire.reportOutcome = true;
    Enter("control", now);
  }

  bool CaseCheck(bool condition, string label, string detail = "")
  {
    return Check(condition, "case " + caseName + ": " + label, detail);
  }

  bool CaseUnprovenListed()
  {
    foreach (string entry : unproven)
    {
      if (entry.Contains("\"case " + caseName)) return true;
    }
    return false;
  }

  static float Speed(IEntity truck)
  {
    if (!truck || !truck.GetPhysics()) return 0;
    return truck.GetPhysics().GetVelocity().Length();
  }

  static bool Wrecked(IEntity truck)
  {
    if (!truck) return true;
    SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(truck.FindComponent(SCR_DamageManagerComponent));
    return damage && damage.GetState() == EDamageState.DESTROYED;
  }

  // The squads' lease ends, observed (the game's event): counted for the
  // case's squad once the case is triggered.
  void OnLeaseEnded(string faction, string squad, string lessee, string why)
  {
    if (faction != engine || squad != squadId || !caseTriggered) return;
    leaseEnds++;
    leaseEndWhy = lessee + " " + why;
    Print("[StavkaHqLogisticsSmoke] case " + caseName + ": the squads ended the lease of " + squad + " to " + lessee + " (" + why + ") at " + Math.Round(Now()).ToString() + " s.", LogLevel.NORMAL);
  }

  // The seat's release, observed: inside the bridge's handling of the
  // mission's end.
  void OnReleased(string faction, string why)
  {
    if (faction != engine || releasedAt >= 0) return;
    releasedAt = Now();
    releasedWhy = why;
    ticksAtRelease = wire.Count("/api/tick");
    Print("[StavkaHqLogisticsSmoke] the seat of " + faction + " was released (" + why + ") at " + Math.Round(releasedAt).ToString() + " s, after " + ticksAtRelease.ToString() + " ticks.", LogLevel.NORMAL);
  }

  // What holds at the trigger, compared when the case closes.
  void CaseSnapshot(StavkaHqBuild build)
  {
    caseActions = build.actions;
    caseCharged = build.charged;
    caseCharges = build.charges;
    casePayment = build.payment;
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (executor)
    {
      caseLedger = executor.ledger.Count();
      caseSpent = executor.spent;
    }
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    if (live) caseBuilds = live.builds.Count();
    caseTicks = wire.Count("/api/tick");
  }

  // The squads' ledger did not move since the trigger.
  void CaseNoSpend()
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    bool same = executor && executor.ledger.Count() == caseLedger && executor.spent == caseSpent;
    string detail = "no squads executor";
    if (executor) detail = caseLedger.ToString() + " -> " + executor.ledger.Count().ToString() + " recruitments, " + caseSpent.ToString() + " -> " + executor.spent.ToString() + " spent";
    CaseCheck(same, "no recruitment or squad spend after the trigger", detail);
  }

  // The truck the case started with: the same entity and replication id,
  // not wrecked, its box unchanged. Coasting under physics is fine.
  void CaseTruck(string label)
  {
    if (!caseTruck)
    {
      Unproven("case " + caseName + ": " + label, "the truck entity was gone when the case closed");
      return;
    }
    float box = StavkaHqConstruction.Supplies(caseTruck);
    bool same = Replication.FindId(caseTruck) == caseTruckId && caseTruckId != RplId.Invalid();
    CaseCheck(same && !Wrecked(caseTruck) && caseBox >= 0 && box >= 0 && Math.AbsFloat(box - caseBox) < 0.5, label, "box " + caseBox.ToString() + " -> " + box.ToString() + ", moved " + Math.Round(vector.Distance(caseTruckPos, caseTruck.GetOrigin())).ToString() + " m, " + (Math.Round(Speed(caseTruck) * 10) / 10).ToString() + " m/s now, wrecked " + Wrecked(caseTruck).ToString());
  }

  // cancel: a live, paid, partly built layout with a credited action; the
  // game's task system then sets CANCELLED on the task, as a commander's
  // cancel does.
  bool CancelTrigger(StavkaHqBuild build, float value, float now)
  {
    if (caseTriggered || round != 1 || build.done || build.payment != "paid" || build.actions < 1 || !build.composition) return false;
    SCR_CampaignBuildingLayoutComponent layout = StavkaHqConstruction.Layout(build.composition);
    if (!layout) return false;
    float required = layout.GetToBuildValue();
    if (value <= 0 || required <= 0 || value >= required) return false;
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system || !StavkaHqConstruction.Live(task)) return false;
    SCR_CampaignBuildingBuildUserAction action;
    vector contextAt;
    float contextRadius;
    string contextWhy;
    if (!StavkaHqConstruction.BuildContext(layout, action, contextAt, contextRadius, contextWhy) || !action) return false;
    float duration = Math.AbsFloat(action.GetActionDuration());
    if (duration <= 0) return false;
    caseTriggered = true;
    caseAt = now;
    CaseSnapshot(build);
    caseLayout = build.composition;
    caseRequired = required;
    caseDuration = duration;
    caseTruck = build.truck;
    if (caseTruck)
    {
      caseTruckId = Replication.FindId(caseTruck);
      caseTruckPos = caseTruck.GetOrigin();
      caseBox = StavkaHqConstruction.Supplies(caseTruck);
    }
    Print("[StavkaHqLogisticsSmoke] case cancel: " + taskId + " is live, paid, value " + value.ToString() + " of " + required.ToString() + " after " + build.actions.ToString() + " credited actions (action duration " + duration.ToString() + " s); the game's task system sets CANCELLED.", LogLevel.NORMAL);
    system.SetTaskState(task, SCR_ETaskState.CANCELLED);
    // The baseline is the value right after the game's state change.
    caseValue = StavkaHqConstructionChecks.BuildValue(engine, taskId);
    CaseCheck(caseValue > 0 && caseValue < required, "at the trigger the layout was readable and partly built", caseValue.ToString() + " of " + required.ToString());
    return true;
  }

  void CancelStep(float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    float value = StavkaHqConstructionChecks.BuildValue(engine, taskId);
    if (!build || build.composition != caseLayout || value < 0) caseUnreadable++;
    else
    {
      caseSamples++;
      if (caseFirstSample < 0) caseFirstSample = now;
      caseLastSample = now;
      if (Math.AbsFloat(value - caseValue) > 0.001) caseChanged++;
    }
    // Two construction ticks and a full action duration, with margin.
    float span = Math.Max(2 * StavkaHqConstruction.TICK_SECONDS, caseDuration);
    if (now - caseAt < span + 5) return;
    caseClosed = true;
    if (!build) { CaseCheck(false, "construction keeps the build " + taskId); Finish("case cancel: build gone"); return; }
    string state = "none";
    if (build.endState != -1) state = typename.EnumToString(SCR_ETaskState, build.endState);
    CaseCheck(build.endState == SCR_ETaskState.CANCELLED, "the game's CANCELLED was observed for " + taskId, state + " at +" + (Math.Round((build.endStateAt - caseAt) * 10) / 10).ToString() + " s");
    CaseCheck(build.done && build.doneWhy == "cancelled", "construction stopped on the game's CANCELLED", build.doneWhy + " (" + build.doneDetail + ")");
    Holds(StavkaHqConstructionChecks.StoppedOnTaskEnd(engine, taskId, caseValue), "case cancel: StoppedOnTaskEnd: work stopped, lease and own waypoints gone, layout left");
    CaseCheck(caseUnreadable == 0 && caseSamples >= 2 && caseLastSample - caseFirstSample >= span && caseChanged == 0, "the same layout stayed readable and unchanged over two construction ticks and a full action duration", caseSamples.ToString() + " readings over " + (caseLastSample - caseFirstSample).ToString() + " s (need " + span.ToString() + "), " + caseChanged.ToString() + " changed, " + caseUnreadable.ToString() + " unreadable, value " + caseValue.ToString() + " of " + caseRequired.ToString());
    CaseCheck(build.actions == caseActions, "no build action was credited after the task ended", caseActions.ToString() + " -> " + build.actions.ToString());
    CaseCheck(build.payment == casePayment && build.charges == caseCharges && Math.AbsFloat(build.charged - caseCharged) < 0.5, "no further charge", build.charges.ToString() + " charges, " + build.charged.ToString() + " charged");
    CaseTruck("the truck and its box are unchanged");
    CaseNoSpend();
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    int builds = -1;
    if (live) builds = live.builds.Count();
    CaseCheck(builds == caseBuilds && !Open(), "no new build or re-offer followed", caseBuilds.ToString() + " -> " + builds.ToString() + " builds");
    string stage;
    IEntity truck;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, truck, group, current, crewed, offered, held);
    CaseCheck(stage == "done" && held.IsEmpty(), "logistics is done with the task and owns no waypoint", "stage " + stage + ", " + held.Count().ToString() + " held");
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    string lessee = "no executor";
    if (executor) lessee = executor.Lessee(squadId);
    CaseCheck(executor && lessee.IsEmpty() && leaseEnds == 0, "the lease of " + squadId + " came back by one Return, no EndLease", "lessee '" + lessee + "', " + leaseEnds.ToString() + " lease ends " + leaseEndWhy);
    Holds(StavkaHqConstructionChecks.RunValid(), "case cancel: no build marked the run invalid");
    Finish("case cancel");
  }

  // How long a build may stand done with its task still live before the case
  // calls it blocked: past the back-off and the time an option takes.
  static const float BLOCKED_SECONDS = 7 * 60;

  void CaseBuild(StavkaHqBuild build, float now)
  {
    caseTriggered = true;
    caseAt = now;
    CaseSnapshot(build);
    caseLayout = build.composition;
    caseSite = build.siteId;
    caseTruck = build.truck;
    if (!caseTruck) return;
    caseTruckId = Replication.FindId(caseTruck);
    caseTruckPos = caseTruck.GetOrigin();
    caseBox = StavkaHqConstruction.Supplies(caseTruck);
  }

  void CaseCrews(StavkaHqBuild build)
  {
    if (!build.leaseHeld || caseCrews.Contains(build.squadId)) return;
    caseCrews.Insert(build.squadId);
    Print("[StavkaHqLogisticsSmoke] case " + caseName + ": crew " + caseCrews.Count().ToString() + " for " + taskId + " is " + build.squadId + " at " + Math.Round(Now()).ToString() + " s.", LogLevel.NORMAL);
  }

  bool KilledTrigger(StavkaHqBuild build, float value, float now)
  {
    if (caseTriggered || build.done || build.payment != "paid" || build.actions < 1 || !build.crew) return false;
    SCR_CampaignBuildingLayoutComponent layout = StavkaHqConstruction.Layout(build.composition);
    if (!layout || value <= 0 || value >= layout.GetToBuildValue()) return false;
    CaseBuild(build, now);
    caseValue = value;
    caseCrews.Insert(build.squadId);
    int killed;
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!StavkaHqConstruction.Alive(soldier)) continue;
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(soldier.FindComponent(SCR_DamageManagerComponent));
      if (!damage) continue;
      damage.Kill(Instigator.CreateInstigator(null));
      killed++;
    }
    Print("[StavkaHqLogisticsSmoke] case killed: FORCED: " + killed.ToString() + " soldiers of " + build.squadId + " killed with " + taskId + " at build value " + value.ToString() + " of " + layout.GetToBuildValue().ToString() + ".", LogLevel.NORMAL);
    return true;
  }

  void KilledStep(float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build) { CaseCheck(false, "construction keeps the build " + taskId); caseClosed = true; Finish("case killed: build gone"); return; }
    CaseCrews(build);
    if (!build.done && now - caseAt <= BUILT_SECONDS) return;
    caseClosed = true;
    CaseCheck(build.doneWhy == "placed_built", "another squad finishes the paid layout and the game makes its base", build.doneWhy + " (" + build.doneDetail + ") after " + Math.Round(now - caseAt).ToString() + " s, crews " + caseCrews.Count().ToString() + ", build value " + StavkaHqConstructionChecks.BuildValue(engine, taskId).ToString());
    CaseCheck(caseCrews.Count() > 1 && build.actions > caseActions, "the work after it is another squad's", caseActions.ToString() + " -> " + build.actions.ToString() + " actions");
    CaseCharge(build);
    CaseTruck("the truck and its box are unchanged");
    Holds(StavkaHqConstructionChecks.RunValid(), "case killed: no build marked the run invalid");
    Finish("case killed");
  }

  // The crew is out and on its way, whoever hangs in his get-out. True: the
  // run ended here.
  bool StaysStep(StavkaHqBuild build, float now)
  {
    if (!SCR_AIGetOutVehicle.s_StavkaStays) return false;
    if (!caseTriggered)
    {
      caseTriggered = true;
      caseAt = now;
    }
    bool empty = StavkaHqSquads.Riding(build.crew) == null;
    bool walks = build.moved && empty;
    if (!walks && now - caseAt <= STAYS_SECONDS) return false;
    caseClosed = true;
    SCR_AIGetOutVehicle.s_StavkaCrew = null;
    CaseCheck(walks, "a soldier who hangs in his get-out holds up neither the crew nor the truck", Math.Round(now - caseAt).ToString() + " s, crew sent " + build.moved.ToString() + ", truck empty of the crew " + empty.ToString());
    if (!walks) Finish("case stays");
    return !walks;
  }

  // The catalog price of an engineer truck (its prefab's budget cost).
  static const int TRUCK_PRICE = 260;
  static const float DEPOT_SECONDS = 25;
  static const float DEPOT_RADIO = 2500;

  bool Depot()
  {
    return caseName == "bought" || caseName == "barred";
  }

  SCR_CampaignMilitaryBaseComponent depotBase;
  float depotBefore;
  IEntity depotTruck;

  void DepotStep(StavkaHq hq, float now)
  {
    if (phase == "no_truck")
    {
      int destroyed;
      foreach (IEntity vehicle : starters)
      {
        if (!StavkaHqConstruction.Provider(vehicle)) continue;
        SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(vehicle.FindComponent(SCR_DamageManagerComponent));
        if (damage) damage.SetHealthScaled(0);
        if (Wrecked(vehicle)) destroyed++;
      }
      Print("[StavkaHqLogisticsSmoke] case bought: FORCED: " + destroyed.ToString() + " engineer truck(s) of " + engine + " destroyed.", LogLevel.WARNING);
      array<SCR_CampaignMilitaryBaseComponent> bases = {};
      SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
      float nearest = float.MAX;
      vector home = "0 0 0";
      foreach (SCR_CampaignMilitaryBaseComponent own : bases) if (own.IsHQ() && own.GetFaction() == hq.OwnFaction()) home = own.GetOwner().GetOrigin();
      foreach (SCR_CampaignMilitaryBaseComponent held : bases)
      {
        if (held.IsHQ() || !held.IsInitialized() || !held.GetServiceByType(SCR_EServicePointType.HEAVY_VEHICLE_DEPOT)) continue;
        float distance = vector.DistanceXZ(home, held.GetOwner().GetOrigin());
        if (distance >= nearest) continue;
        nearest = distance;
        depotBase = held;
      }
      if (destroyed != 1 || !depotBase) { Unproven("case bought", "one engineer truck and a depot are needed"); Finish("case bought: not set up"); return; }
      Enter("no_depot", now);
      return;
    }
    if (now - phaseAt < DEPOT_SECONDS) return;
    if (phase == "no_depot")
    {
      Check(!Establish(hq), engine + ": without a truck and a depot no Establish is offered");
      // As the game does when an antenna is built: the headquarters' radio
      // reaches that far, or nobody could respawn there.
      SCR_CoverageRadioComponent radio = SCR_CoverageRadioComponent.Cast(hq.OwnFaction().GetMainBase().GetOwner().FindComponent(SCR_CoverageRadioComponent));
      for (int i = 0; i < radio.TransceiversCount(); i++)
      {
        RelayTransceiver relay = RelayTransceiver.Cast(radio.GetTransceiver(i));
        if (relay) relay.SetRange(DEPOT_RADIO);
      }
      depotBase.SetFaction(hq.OwnFaction());
      SCR_GameModeCampaign.GetInstance().GetBaseManager().RecalculateRadioCoverage(hq.OwnFaction());
      depotBase.SetSupplies(StavkaHqSquads.SupplyReserve(depotBase) + TRUCK_PRICE - 1);
      Print("[StavkaHqLogisticsSmoke] case bought: FORCED: " + engine + " holds " + StavkaHqSquads.BaseLabel(depotBase) + ", which keeps " + StavkaHqSquads.SupplyReserve(depotBase).ToString() + " and has " + Math.Round(depotBase.GetSupplies()).ToString() + " supplies.", LogLevel.WARNING);
      Enter("poor_depot", now);
      return;
    }
    Check(!Establish(hq), engine + ": nor while the depot's base cannot spare a truck's price", Math.Round(depotBase.GetSupplies()).ToString() + " supplies");
    depotBase.SetSupplies(depotBase.GetSuppliesMax());
    Enter("option", now);
  }

  // The sale, which comes before the first lease.
  void DepotSale()
  {
    string stage;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, depotTruck, group, current, crewed, offered, held);
    bool stands = depotTruck && vector.DistanceXZ(depotTruck.GetOrigin(), depotBase.GetOwner().GetOrigin()) < 200;
    float paid = depotBefore - depotBase.GetSupplies();
    // A crew recruited there is paid from the same stock.
    Check(stands && (Math.AbsFloat(paid - TRUCK_PRICE) < 1 || Math.AbsFloat(paid - TRUCK_PRICE - 300) < 1), engine + ": a truck stands at the depot and its base paid the catalog price", "paid " + Math.Round(paid).ToString() + " of " + Math.Round(depotBefore).ToString());
    if (depotTruck) Check(StavkaHqConstruction.Supplies(depotTruck) < 1, engine + ": it comes empty, as a player's does", StavkaHqConstruction.Supplies(depotTruck).ToString());
  }

  // The squad from far away drives its truck. True: the run ended here.
  bool FarStep(StavkaHqBuild build, float now)
  {
    if (!StavkaHqLogistics.s_StavkaPlaced.Contains(engine)) return false;
    if (!caseTriggered)
    {
      caseTriggered = true;
      caseAt = now;
    }
    bool drives = StavkaHqLogistics.s_StavkaDrives.Contains(engine);
    if (!drives && !build.done && now - caseAt <= FAR_SECONDS) return false;
    caseClosed = true;
    CaseCheck(drives, "a squad " + StavkaHqLogistics.s_StavkaPlaced.Get(engine).ToString() + " m from its truck walks to it and drives it", Math.Round(now - caseAt).ToString() + " s, task given up " + build.done.ToString());
    Finish("case far");
    return true;
  }

  static const float LOAD_CASE_SECONDS = 120;

  // income and gift: supplies arrived at the headquarters during its load.
  void LoadStep(float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build || !bridge || !bridge.hq) { CaseCheck(false, "construction keeps the build " + taskId); caseClosed = true; Finish("case " + caseName + ": build gone"); return; }
    bool late = now - caseAt > LOAD_CASE_SECONDS;
    if (caseNext.IsEmpty())
    {
      string baseName, verdict;
      float baseBefore, baseAfter, boxBefore, boxAfter, regular;
      RplId loadTruck;
      if (!StavkaHqLogistics.LoadReceipt(engine, taskId, baseName, baseBefore, baseAfter, boxBefore, boxAfter, verdict, loadTruck, regular))
      {
        if (!late) return;
        caseClosed = true;
        CaseCheck(false, "the load ends with a receipt", "none within " + LOAD_CASE_SECONDS.ToString() + " s");
        Finish("case " + caseName);
        return;
      }
      float gained = boxAfter - boxBefore;
      float debited = baseBefore - baseAfter;
      string detail = string.Format("box %1 -> %2, base %3 -> %4, regular supplies %5, receipt %6", boxBefore, boxAfter, baseBefore, baseAfter, regular, verdict);
      if (caseName == "income")
      {
        CaseCheck(gained > 0 && regular > 0 && Math.AbsFloat(gained - debited - regular) < 0.5, "the regular supplies hid their size of the base's loss", detail);
        CaseCheck(verdict == "ok", "the receipt allows for them", detail);
      }
      else
      {
        CaseCheck(gained - debited >= 0.5 && regular == 0, "the truck gained more than the base lost", detail);
        CaseCheck(verdict == "invalid", "the receipt refuses it", detail);
      }
      caseNext = "after";
      caseAt = now;
      return;
    }
    if (caseName == "income")
    {
      string stage;
      IEntity vehicle;
      SCR_AIGroup group;
      AIWaypoint current;
      bool crewed, offered;
      array<AIWaypoint> held = {};
      StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held);
      if (vehicle && !caseNextSeen) { caseNextSeen = true; caseNextFrom = vehicle.GetOrigin(); }
      bool drives = vehicle && crewed && stage == "to_site" && vector.DistanceXZ(caseNextFrom, vehicle.GetOrigin()) >= 20;
      if (!drives && !build.done && !late) return;
      caseClosed = true;
      CaseCheck(drives, "the truck drives on to the site", stage + ", " + build.doneWhy + " (" + build.doneDetail + ")");
      Finish("case income");
      return;
    }
    if (caseEndedAt < 0)
    {
      if (!build.done && !late) return;
      CaseCheck(build.done, "that delivery ends", build.doneWhy + " (" + build.doneDetail + ")");
      caseEndedAt = now;
      return;
    }
    StavkaHqOption option = Establish(bridge.hq);
    if (!option && now - caseEndedAt <= BLOCKED_SECONDS) return;
    caseClosed = true;
    CaseCheck(option != null, "another Establish is offered after it", Math.Round(now - caseEndedAt).ToString() + " s");
    Finish("case gift");
  }

  // Longer than construction waits after a failed task before it offers again.
  static const float QUIET_SECONDS = 390;
  static const float OFFERED_SECONDS = 90;
  int brokenEnds;
  bool brokenRepaired;

  bool BrokenTrigger(float now)
  {
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    if (!StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held) || !vehicle || crewed) return false;
    caseTriggered = true;
    caseAt = now;
    caseTruck = vehicle;
    Gearbox(0);
    return true;
  }

  static bool CountedDown(IEntity truck)
  {
    SCR_GarbageSystem garbage = SCR_GarbageSystem.GetByEntityWorld(truck);
    return garbage && garbage.IsInserted(truck);
  }

  bool DeadTrigger(float now)
  {
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    if (!StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held) || !vehicle || !crewed || Speed(vehicle) < 3) return false;
    caseTriggered = true;
    caseAt = now;
    caseTruck = vehicle;
    int killed;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!StavkaHqConstruction.Alive(soldier)) continue;
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(soldier.FindComponent(SCR_DamageManagerComponent));
      if (!damage) continue;
      damage.Kill(Instigator.CreateInstigator(null));
      killed++;
    }
    Print("[StavkaHqLogisticsSmoke] case dead: FORCED: the " + killed.ToString() + " soldiers of the crew killed in the truck at " + vehicle.GetOrigin().ToString() + ".", LogLevel.WARNING);
    return true;
  }

  // How many dead sit in the case's truck.
  int DeadAboard()
  {
    int dead;
    array<BaseCompartmentSlot> slots = {};
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(caseTruck.FindComponent(BaseCompartmentManagerComponent));
    if (compartments) compartments.GetCompartments(slots);
    foreach (BaseCompartmentSlot slot : slots) if (slot.GetOccupant() && !StavkaHqConstruction.Alive(SCR_ChimeraCharacter.Cast(slot.GetOccupant()))) dead++;
    return dead;
  }

  void DeadStep(float now)
  {
    if (!caseTruck || !bridge || !bridge.hq) { caseClosed = true; CaseCheck(false, "the truck and the seat stay"); Finish("case dead"); return; }
    if (caseEndedAt < 0)
    {
      if (Open() && now - caseAt <= OFFERED_SECONDS) return;
      caseEndedAt = now;
      CaseCheck(!Open(), "the delivery ends with its crew", Math.Round(now - caseAt).ToString() + " s, " + DeadAboard().ToString() + " dead in the truck");
      return;
    }
    if (!Open())
    {
      StavkaHqOption option = Establish(bridge.hq);
      if (option && caseNext != option.id)
      {
        caseNext = option.id;
        caseValue = DeadAboard();
        Print("[StavkaHqLogisticsSmoke] case dead: " + option.id + " is offered " + Math.Round(now - caseEndedAt).ToString() + " s after it, with " + caseValue.ToString() + " dead in the truck.", LogLevel.NORMAL);
        wire.Queue("hq-logistics-smoke-" + engine + "-dead", option.id, bridge.hq.revision);
      }
      if (now - caseEndedAt <= QUIET_SECONDS) return;
      caseClosed = true;
      CaseCheck(false, "another delivery is made with the truck", DeadAboard().ToString() + " dead in it, offered: " + caseNext);
      Finish("case dead");
      return;
    }
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, Open().taskId, stage, vehicle, group, current, crewed, offered, held);
    bool drives = vehicle == caseTruck && crewed && Speed(caseTruck) >= 3;
    if (!drives && now - caseEndedAt <= MOVING_SECONDS) return;
    caseClosed = true;
    CaseCheck(drives && caseValue > 0, "a new crew drives the truck its last crew died in", Math.Round(now - caseEndedAt).ToString() + " s, " + caseValue.ToString() + " dead in it when it was offered, " + DeadAboard().ToString() + " now");
    Finish("case dead");
  }

  // Destroys the truck's gearbox (0) or repairs it (1): the game then takes the
  // truck for one that cannot move, not for a destroyed one.
  void Gearbox(float health)
  {
    int zones;
    SCR_VehicleDamageManagerComponent damage = SCR_VehicleDamageManagerComponent.Cast(caseTruck.FindComponent(SCR_VehicleDamageManagerComponent));
    array<HitZone> all = {};
    if (damage) damage.GetAllHitZonesInHierarchy(all);
    foreach (HitZone zone : all)
    {
      if (!SCR_GearboxHitZone.Cast(zone)) continue;
      zone.SetHealthScaled(health);
      zones++;
    }
    Print("[StavkaHqLogisticsSmoke] case broken: FORCED: the truck's gearbox health is set to " + health.ToString() + " (" + zones.ToString() + " part(s)), truck destroyed: " + Wrecked(caseTruck).ToString() + ".", LogLevel.WARNING);
  }

  void BrokenStep(float now)
  {
    if (barredAt >= 0) { BarredStep(now); return; }
    if (!caseTruck || !bridge || !bridge.hq) { caseClosed = true; CaseCheck(false, "the truck and the seat stay"); Finish("case broken"); return; }
    if (Open())
    {
      taskId = Open().taskId;
      caseEndedAt = -1;
      if (brokenRepaired || brokenEnds >= 2 || now - caseAt > MOVING_SECONDS)
      {
        caseClosed = true;
        CaseCheck(false, "at most two deliveries are tried with a truck that cannot drive", brokenEnds.ToString() + " ended, " + taskId + " is open");
        Finish("case broken");
      }
      return;
    }
    if (caseEndedAt < 0)
    {
      caseEndedAt = now;
      caseAt = now;
      brokenEnds++;
      StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
      string how = "gone";
      if (build) how = build.doneWhy + " (" + build.doneDetail + ")";
      Print("[StavkaHqLogisticsSmoke] case broken: " + taskId + " ended " + how + ", number " + brokenEnds.ToString() + ", the truck stands at " + caseTruck.GetOrigin().ToString() + ".", LogLevel.NORMAL);
      return;
    }
    StavkaHqOption option = Establish(bridge.hq);
    if (brokenRepaired)
    {
      if (!option && now - caseAt <= OFFERED_SECONDS) return;
      caseClosed = true;
      CaseCheck(option != null, "repaired and somewhere else, the truck is used again", Math.Round(now - caseAt).ToString() + " s");
      Finish("case broken");
      return;
    }
    if (option && brokenEnds < 2 && caseNext != option.id + taskId)
    {
      caseNext = option.id + taskId;
      wire.Queue("hq-logistics-smoke-" + engine + "-broken-" + brokenEnds.ToString(), option.id, bridge.hq.revision);
      return;
    }
    if (option && brokenEnds >= 2)
    {
      caseClosed = true;
      CaseCheck(false, "after two stuck ends no Establish is offered for a truck that cannot drive", option.id + " after " + Math.Round(now - caseEndedAt).ToString() + " s");
      Finish("case broken");
      return;
    }
    if (now - caseEndedAt <= QUIET_SECONDS) return;
    CaseCheck(brokenEnds == 2, "after two stuck ends no Establish is offered for a truck that cannot drive", brokenEnds.ToString() + " ends, none offered for " + Math.Round(now - caseEndedAt).ToString() + " s");
    CaseCheck(CountedDown(caseTruck), "the truck given up is left to the game's clean-up");
    if (caseName == "barred")
    {
      SCR_EntityHelper.DeleteEntityAndChildren(caseTruck);
      Print("[StavkaHqLogisticsSmoke] case barred: FORCED: the bought truck is deleted.", LogLevel.WARNING);
      depotBase.SetSupplies(depotBase.GetSuppliesMax());
      barredAt = now;
      return;
    }
    vector place;
    SCR_WorldTools.FindEmptyTerrainPosition(place, caseTruck.GetOrigin() + Vector(40, 0, 0), 15, 6);
    vector put[4];
    caseTruck.GetWorldTransform(put);
    put[3] = place + vector.Up * 0.5;
    BaseGameEntity.Cast(caseTruck).Teleport(put);
    caseTruck.GetPhysics().SetVelocity("0 -0.1 0");
    Gearbox(1);
    brokenRepaired = true;
    caseAt = now;
  }

  // near: the delivery has the truck he stands beside. watched: the truck has
  // driven off, and nothing was held back for him. The run ends there.
  bool StandInEnd(float now)
  {
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    if (!StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held) || !vehicle) return false;
    if (caseName == "near")
    {
      float beside = standIn.Metres();
      CaseCheck(vehicle == caseTruck && beside >= 0 && beside <= StavkaHqLogistics.PLAYER_METRES, "the delivery takes the truck he still stands beside", Math.Round(beside).ToString() + " m from it, stage " + stage);
    }
    else
    {
      if (!caseTruck || vector.DistanceXZ(caseTruck.GetOrigin(), lookedFrom) <= DROVE_METRES) return false;
      CaseCheck(vehicle == caseTruck && StavkaHqLogistics.s_StavkaHeld == 0, "with a living player 60 m off who looks away, the truck drives off and nothing was held back for a player", StavkaHqLogistics.s_StavkaHeld.ToString() + " times: " + StavkaHqLogistics.s_StavkaHeldFor + "; changes of place " + berths.Changes().ToString());
    }
    caseClosed = true;
    Finish("case " + caseName);
    return true;
  }

  // looked: where the truck stood before control and where it changed to, what
  // the stand-in held back a second ago, and the delivery after the change.
  static const float DROVE_METRES = 50;
  vector lookedFrom;
  vector lookedTo;
  int lookedEnds;
  float lookedChangedAt = -1;
  string lookedSaid;
  string lookedSecond;
  int lookedHeld;

  void LookedStep(float now)
  {
    if (!caseTruck || !bridge || !bridge.hq) { caseClosed = true; CaseCheck(false, "the truck and the seat stay"); Finish("case looked"); return; }
    string label = "after a failed drive the truck changes places though a player looks at it";
    if (lookedEnds == 0)
    {
      lookedEnds = 1;
      caseEndedAt = now;
      StavkaHqBuild ended = StavkaHqConstructionChecks.Build(engine, taskId);
      string how = "gone";
      if (ended) how = ended.doneWhy + " (" + ended.doneDetail + ")";
      float off = vector.DistanceXZ(caseTruck.GetOrigin(), lookedFrom);
      Print("[StavkaHqLogisticsSmoke] case looked: " + taskId + " ended " + how + " with the truck " + off.ToString() + " m from its place.", LogLevel.NORMAL);
      CaseCheck(StavkaHqLogistics.s_StavkaHeld > 0 && berths.Changes() == 0, "while he looks at it the truck is neither turned nor put elsewhere", StavkaHqLogistics.s_StavkaHeld.ToString() + " times held back: " + StavkaHqLogistics.s_StavkaHeldFor);
      if (off > StavkaHqLogistics.STUCK_METRES || !StavkaHqLogistics.StavkaFailed(caseTruck))
      {
        caseClosed = true;
        Unproven("case looked: " + label, "the first delivery ended " + how + ", not stuck within " + StavkaHqLogistics.STUCK_METRES.ToString() + " m of the truck's place");
        Finish("case looked: no failed drive");
      }
      return;
    }
    if (lookedChangedAt < 0 && berths.Changes() > 0)
    {
      lookedChangedAt = now;
      lookedTo = caseTruck.GetOrigin();
      string after = Math.Round(now - caseEndedAt).ToString() + " s after that delivery ended, to " + lookedTo.ToString();
      if (lookedSaid == StavkaHqStandIn.LOOK_SAID) CaseCheck(lookedSecond == "", label + ", before the next delivery", after);
      else Unproven("case looked: " + label, "a second before it he held nothing back: \"" + lookedSaid + "\"");
    }
    if (lookedChangedAt < 0) lookedSaid = StavkaHqLogistics.StavkaSeen(caseTruck, false);
    StavkaHqBuild open = Open();
    if (!open)
    {
      if (lookedSecond != "")
      {
        caseClosed = true;
        StavkaHqBuild second = StavkaHqConstructionChecks.Build(engine, lookedSecond);
        string ended2 = "gone";
        if (second) ended2 = second.doneWhy + " (" + second.doneDetail + ")";
        CaseCheck(false, "the next delivery drives the truck off", lookedSecond + " ended " + ended2);
        Finish("case looked");
        return;
      }
      StavkaHqOption option = Establish(bridge.hq);
      if (option && caseNext != option.id)
      {
        caseNext = option.id;
        wire.Queue("hq-logistics-smoke-" + engine + "-looked", option.id, bridge.hq.revision);
        return;
      }
      if (caseNext == "" && now - caseEndedAt > QUIET_SECONDS + OFFERED_SECONDS)
      {
        caseClosed = true;
        CaseCheck(false, "another Establish is offered after the failed drive", Math.Round(now - caseEndedAt).ToString() + " s");
        Finish("case looked");
      }
      return;
    }
    if (lookedSecond == "")
    {
      lookedSecond = open.taskId;
      taskId = open.taskId;
      caseAt = now;
      lookedHeld = StavkaHqLogistics.s_StavkaHeld;
      if (lookedChangedAt < 0)
      {
        caseClosed = true;
        CaseCheck(false, label + ", before the next delivery", "he holds back: \"" + lookedSaid + "\", after it failed: \"" + StavkaHqLogistics.StavkaSeen(caseTruck, true) + "\"");
        Finish("case looked");
      }
      return;
    }
    float away = vector.DistanceXZ(caseTruck.GetOrigin(), lookedTo);
    if (away > DROVE_METRES)
    {
      caseClosed = true;
      CaseCheck(true, "the next delivery drives the truck off", Math.Round(away).ToString() + " m from the place it changed to, " + Math.Round(now - caseAt).ToString() + " s into " + lookedSecond);
      int held = StavkaHqLogistics.s_StavkaHeld - lookedHeld;
      CaseCheck(held == 0, "nor is its turn at the new place held back for his look", held.ToString() + " times: " + StavkaHqLogistics.s_StavkaHeldFor);
      Finish("case looked");
      return;
    }
    if (now - caseAt > MOVING_SECONDS)
    {
      caseClosed = true;
      CaseCheck(false, "the next delivery drives the truck off", Math.Round(away).ToString() + " m after " + Math.Round(now - caseAt).ToString() + " s");
      Finish("case looked");
    }
  }

  // reboard: how often the crew was put out, and where the truck stood the
  // second time.
  static const float REBOARD_SECONDS = 300;
  int reboardOuts;
  vector reboardFrom;

  bool ReboardTrigger(float now)
  {
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    if (!StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held) || !vehicle || !group || !crewed || stage != "to_load") return false;
    caseTriggered = true;
    caseAt = now;
    reboardOuts = 1;
    StavkaHqReboard.PutOut(group, vehicle);
    Print("[StavkaHqLogisticsSmoke] case reboard: FORCED: the crew is put out of the truck at " + vehicle.GetOrigin().ToString() + " on the leg to the load.", LogLevel.WARNING);
    return true;
  }

  void ReboardStep(float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build || !bridge || !bridge.hq) { CaseCheck(false, "construction keeps the build " + taskId); caseClosed = true; Finish("case reboard: build gone"); return; }
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held);
    bool late = now - caseAt > REBOARD_SECONDS;
    string detail = "stage " + stage + ", " + build.doneWhy + " (" + build.doneDetail + "), boardings again on this leg: " + StavkaHqLogistics.StavkaReboards(engine, taskId).ToString();
    if (reboardOuts == 1)
    {
      bool loaded = vehicle && group && crewed && stage == "to_site";
      if (!loaded && !build.done && !late) return;
      if (!CaseCheck(loaded, "the crew put out on the leg to the load boards again, and the truck loads and starts for the site", detail))
      {
        caseClosed = true;
        Finish("case reboard");
        return;
      }
      reboardOuts = 2;
      reboardFrom = vehicle.GetOrigin();
      caseAt = now;
      StavkaHqReboard.PutOut(group, vehicle);
      Print("[StavkaHqLogisticsSmoke] case reboard: FORCED: the crew is put out of the truck at " + reboardFrom.ToString() + " on the leg to the site.", LogLevel.WARNING);
      return;
    }
    bool drives = vehicle && crewed && stage == "to_site" && vector.DistanceXZ(reboardFrom, vehicle.GetOrigin()) >= 20;
    if (!drives && !build.done && !late) return;
    caseClosed = true;
    CaseCheck(drives, "put out once more on the leg to the site, it boards again and the truck drives on", detail);
    Finish("case reboard");
  }

  float barredAt = -1;
  bool barredFreed;

  // The depot that sold a truck which could not leave sells no other, and
  // nothing but that keeps it from it.
  void BarredStep(float now)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent home;
    foreach (SCR_CampaignMilitaryBaseComponent own : bases) if (own.IsHQ() && own.GetFaction() == depotBase.GetFaction()) home = own;
    bool option = bridge && bridge.hq && Establish(bridge.hq);
    if (!barredFreed)
    {
      if (!option && now - barredAt <= OFFERED_SECONDS) return;
      CaseCheck(!option && home && home.m_aStavkaStuckDepots.Contains(depotBase), "the depot its truck could not leave sells the side no other", Math.Round(now - barredAt).ToString() + " s");
      if (home) home.m_aStavkaStuckDepots.Clear();
      barredFreed = true;
      barredAt = now;
      if (!option) return;
    }
    if (!option && now - barredAt <= OFFERED_SECONDS) return;
    caseClosed = true;
    CaseCheck(option, "only that kept it from it", Math.Round(now - barredAt).ToString() + " s");
    Finish("case barred");
  }

  // One charge of the catalog price, the one it had when the case began.
  void CaseCharge(StavkaHqBuild build)
  {
    CaseCheck(build.payment == "paid" && build.charges == caseCharges && Math.AbsFloat(build.charged - CATALOG) < 0.5, "the layout was paid once", build.charges.ToString() + " charge(s), " + build.charged.ToString());
  }

  bool ToolsTrigger(StavkaHqBuild build, float now)
  {
    if (caseTriggered || build.done || build.payment != "paid" || !build.crew) return false;
    CaseBuild(build, now);
    Print("[StavkaHqLogisticsSmoke] case tools: FORCED: from now on no crew of " + taskId + " keeps an entrenching tool.", LogLevel.NORMAL);
    ToolsTake(build);
    return true;
  }

  void ToolsTake(StavkaHqBuild build)
  {
    if (build.done || !build.leaseHeld || !build.crew) return;
    CaseCrews(build);
    array<AIAgent> agents = {};
    build.crew.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      string where;
      SCR_CampaignBuildingGadgetToolComponent tool = StavkaHqConstruction.Tool(SCR_ChimeraCharacter.Cast(agent.GetControlledEntity()), where);
      if (!tool) continue;
      SCR_EntityHelper.DeleteEntityAndChildren(tool.GetOwner());
      caseTools++;
    }
  }

  void ToolsStep(float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build || !bridge || !bridge.hq) { CaseCheck(false, "construction keeps the build " + taskId); caseClosed = true; Finish("case tools: build gone"); return; }
    ToolsTake(build);
    string label = "a paid layout no crew can build stops blocking: another Establish is offered";
    if (!build.done) return;
    if (caseEndedAt < 0)
    {
      caseEndedAt = now;
      Print("[StavkaHqLogisticsSmoke] case tools: " + taskId + " ended " + build.doneWhy + " (" + build.doneDetail + ") after " + caseCrews.Count().ToString() + " crews and " + caseTools.ToString() + " tools; the game's task is " + TaskState(taskId) + ".", LogLevel.NORMAL);
    }
    if (caseNext.IsEmpty())
    {
      StavkaHqOption option = Establish(bridge.hq);
      if (!option)
      {
        if (now - caseEndedAt <= BLOCKED_SECONDS) return;
        caseClosed = true;
        CaseCheck(false, label, "none within " + BLOCKED_SECONDS.ToString() + " s; the game's task " + taskId + " is " + TaskState(taskId));
        Finish("case tools");
        return;
      }
      CaseCheck(option.id != caseSite, label, option.id + " after " + Math.Round(now - caseEndedAt).ToString() + " s, not " + caseSite);
      CaseCheck(build.endState == SCR_ETaskState.CANCELLED, "the game's CANCELLED was observed for " + taskId, TaskState(taskId));
      CaseCheck(StavkaHqConstruction.Layout(build.composition) != null && StavkaHqConstructionChecks.BuildValue(engine, taskId) == 0, "the paid layout stands as it was left", StavkaHqConstructionChecks.BuildValue(engine, taskId).ToString());
      CaseCheck(build.actions == 0 && !build.leaseHeld && build.waypoints.IsEmpty(), "no action was credited, and the last lease and waypoints are gone", build.actions.ToString() + " actions, " + caseCrews.Count().ToString() + " crews");
      CaseCharge(build);
      CaseTruck("the truck and its box are unchanged");
      wire.Queue("hq-logistics-smoke-" + engine + "-next", option.id, bridge.hq.revision);
      caseNext = "queued";
      caseAt = now;
      return;
    }
    string next = "the next Establish task is made and a crewed truck is on its way to it";
    StavkaHqBuild open = Open();
    if (open)
    {
      caseNext = open.taskId;
      string stage;
      IEntity vehicle;
      SCR_AIGroup group;
      AIWaypoint current;
      bool crewed, offered;
      array<AIWaypoint> held = {};
      StavkaHqLogistics.Drive(engine, caseNext, stage, vehicle, group, current, crewed, offered, held);
      if (vehicle && !caseNextSeen) { caseNextSeen = true; caseNextFrom = vehicle.GetOrigin(); }
      if (vehicle && crewed && vector.DistanceXZ(caseNextFrom, vehicle.GetOrigin()) >= 20)
      {
        caseClosed = true;
        CaseCheck(true, next, caseNext + ", " + stage);
        Holds(StavkaHqConstructionChecks.NoSecondEstablish(engine), "case tools: never two live Establish tasks");
        Holds(StavkaHqConstructionChecks.RunValid(), "case tools: no build marked the run invalid");
        Finish("case tools");
        return;
      }
    }
    if (now - caseAt <= PAID_SECONDS) return;
    caseClosed = true;
    CaseCheck(false, next, "not within " + PAID_SECONDS.ToString() + " s");
    Finish("case tools");
  }

  // Logistics' waypoints from the trigger still on the case's group; the
  // group's waypoint count into `onGroup`.
  int Kept(out int onGroup)
  {
    onGroup = 0;
    if (!caseGroup) return -1;
    array<AIWaypoint> waypoints = {};
    caseGroup.GetWaypoints(waypoints);
    onGroup = waypoints.Count();
    int kept;
    foreach (AIWaypoint waypoint : waypoints)
    {
      if (waypoint && caseOwned.Contains(waypoint)) kept++;
    }
    return kept;
  }

  // The game's state of a task as its enum name, or "removed".
  static string TaskState(string id)
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
    if (!task) return "removed";
    return typename.EnumToString(SCR_ETaskState, task.GetTaskState());
  }

  // The integer after `key` in `json`, or -1.
  static int IntAfter(string json, string key)
  {
    int at = json.IndexOf(key);
    if (at < 0) return -1;
    int from = at + key.Length();
    int to = from;
    string digits = "0123456789";
    while (to < json.Length() && digits.Contains(json.Get(to)))
    {
      to++;
    }
    if (to == from) return -1;
    return json.Substring(from, to - from).ToInt();
  }

  static int Occurrences(string text, string what)
  {
    int count;
    int at = text.IndexOf(what);
    while (at >= 0)
    {
      count++;
      at = text.IndexOfFrom(at + what.Length(), what);
    }
    return count;
  }

  // release: a real crewed drive (to_site or to_load), the squad's driver
  // and leader in the truck, which is moving, a waypoint logistics owns live
  // on the group, no offer yet. The mission then ends.
  bool ReleaseTrigger(StavkaHqBuild build, float now)
  {
    if (caseTriggered || round != 1 || build.done || build.truck) return false;
    string stage;
    IEntity truck;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    if (!StavkaHqLogistics.Drive(engine, taskId, stage, truck, group, current, crewed, offered, held)) return false;
    if ((stage != "to_site" && stage != "to_load") || !crewed || offered || !truck || !group || !current || !held.Contains(current)) return false;
    if (Speed(truck) < 1) return false;
    array<AIWaypoint> onGroup = {};
    group.GetWaypoints(onGroup);
    if (!onGroup.Contains(current)) return false;
    caseTriggered = true;
    caseAt = now;
    CaseSnapshot(build);
    caseTruck = truck;
    caseTruckId = Replication.FindId(truck);
    caseTruckPos = truck.GetOrigin();
    caseBox = StavkaHqConstruction.Supplies(truck);
    caseGroup = group;
    if (bridge && bridge.hq)
    {
      caseRevision = bridge.hq.revision;
      caseOptions = bridge.hq.options.Count();
    }
    // The selected site, as construction holds it (not the parser under test).
    caseTarget = build.targetId;
    caseOwned.Clear();
    foreach (AIWaypoint waypoint : held)
    {
      caseOwned.Insert(waypoint);
    }
    Print("[StavkaHqLogisticsSmoke] case release: " + taskId + " stage " + stage + ", crewed, " + (Math.Round(Speed(truck) * 10) / 10).ToString() + " m/s, box " + caseBox.ToString() + ", " + held.Count().ToString() + " held waypoints (current " + current.GetPrefabData().GetPrefabName() + "), " + onGroup.Count().ToString() + " on the group; the mission ends now.", LogLevel.NORMAL);
    array<int> winners = {};
    winners.Insert(GetGame().GetFactionManager().GetFactionIndex(bridge.hq.OwnFaction()));
    bridge.End(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners));
    return true;
  }

  void ReleaseStep(float now)
  {
    if (releasedAt < 0)
    {
      if (now - caseAt <= RELEASE_EVENT_SECONDS) return;
      caseClosed = true;
      CaseCheck(false, "the mission's end released the seat", "no release within " + RELEASE_EVENT_SECONDS.ToString() + " s of the end");
      Finish("case release: no release");
      return;
    }
    if (now - releasedAt < RELEASE_WATCH_SECONDS) return;
    caseClosed = true;
    CaseCheck(releasedWhy == "mission ended", "the mission's end released the seat", releasedWhy + ", " + (Math.Round((releasedAt - caseAt) * 10) / 10).ToString() + " s after the end");
    // At the release (observed directly, frame resolution).
    CaseCheck(earlyAt >= 0 && earlyAt <= 1 && earlyKept == 0, "at release: none of logistics' waypoints is on the group within 1 s", "seen " + earlyAt.ToString() + " s after the release event, " + earlyKept.ToString() + " of logistics' kept, " + earlyOnGroup.ToString() + " on the group");
    int ticksAfter = wire.Count("/api/tick") - ticksAtRelease;
    string inactive = "still active";
    if (inactiveAt >= 0) inactive = "inactive " + (Math.Round((inactiveAt - releasedAt) * 100) / 100).ToString() + " s after the release";
    CaseCheck(bridge && !bridge.active && inactiveAt >= 0 && inactiveAt - releasedAt <= ACK_SECONDS && ticksAfter == 1 && StavkaHq.ForFaction(engine) == null, "at release: the bridge sent exactly one final ack tick and stopped", inactive + ", " + ticksAfter.ToString() + " ticks after the release");
    // The final ack tick, as the bridge sent it (Last: nothing came after).
    // Its hq object is the last key of the body.
    string last = wire.Last("/api/tick");
    string hqPart = "";
    int hqAt = last.IndexOf("\"hq\":{");
    if (hqAt >= 0) hqPart = last.Substring(hqAt, last.Length() - hqAt);
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    string state = TaskState(taskId);
    // The ack is compared with the state the game held when it was sent.
    string wireState = ackState;
    wireState.ToLower();
    string expected = "{\"task_id\":\"" + taskId + "\",\"kind\":\"establish\"";
    if (!caseTarget.IsEmpty()) expected += ",\"target_id\":\"" + caseTarget + "\"";
    expected += ",\"state\":\"" + wireState + "\",\"activity\":{\"groups\":0,\"members_alive\":0,\"stage\":\"idle\"}}";
    string taskObject = "not in the final tick";
    int at = hqPart.IndexOf("\"task_id\":\"" + taskId + "\"");
    if (at >= 1) taskObject = hqPart.Substring(at - 1, Math.Min(expected.Length() + 40, hqPart.Length() - at + 1));
    Print("[StavkaHqLogisticsSmoke] case release: final ack tick (" + last.Length().ToString() + " bytes), task: " + taskObject, LogLevel.NORMAL);
    CaseCheck(hqPart.Contains(expected), "final ack: " + taskId + " is reported with its id, kind, target, the game's state and an idle read-only activity", taskObject + " (want " + expected + ")");
    int finalRevision = IntAfter(hqPart, "\"revision\":");
    bool revisionOk = finalRevision >= caseRevision && (caseOptions == 0 || finalRevision > caseRevision);
    CaseCheck(hqPart.Contains("\"options\":[]") && revisionOk, "final ack: no selectable option, and the revision moved if options were listed", "r" + caseRevision.ToString() + " with " + caseOptions.ToString() + " options -> r" + finalRevision.ToString());
    int stages = Occurrences(hqPart, "\"stage\":");
    int idle = Occurrences(hqPart, "\"stage\":\"idle\"");
    CaseCheck(!hqPart.IsEmpty() && stages == idle && !hqPart.Contains("\"vehicles\"") && !hqPart.Contains("\"supplies\"") && !hqPart.Contains("\"build\""), "final ack: no stale activity on any task (Seize or establish)", stages.ToString() + " stages, " + idle.ToString() + " idle");
    // 30 s after the release.
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    if (!build) { CaseCheck(false, "construction keeps the build " + taskId); Finish("case release: build gone"); return; }
    CaseCheck(StavkaHqConstruction.Live(task), "at 30 s: the game's task " + taskId + " stays live", state + " (at the ack " + ackState + ")");
    CaseCheck(build.done && build.doneWhy == "released", "at 30 s: construction stopped on it and keeps it read only", build.doneWhy + " (" + build.doneDetail + ")");
    CaseCheck(!build.composition && build.payment != "paid" && build.charges == caseCharges && build.actions == caseActions && !build.truck, "at 30 s: no placement, charge, work or truck acceptance followed", build.payment + ", " + build.charges.ToString() + " charges, " + build.actions.ToString() + " actions");
    CaseNoSpend();
    string baseName, verdict;
    float baseBefore, baseAfter, boxBefore, boxAfter;
    RplId loadTruck;
    float regular;
    CaseCheck(!StavkaHqLogistics.LoadReceipt(engine, taskId, baseName, baseBefore, baseAfter, boxBefore, boxAfter, verdict, loadTruck, regular), "at 30 s: no load followed");
    string stage;
    IEntity truck;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, truck, group, current, crewed, offered, held);
    CaseCheck((stage == "halted" || stage == "done") && held.IsEmpty() && !current && !offered, "at 30 s: logistics stopped, owns no waypoint and offered nothing", "stage " + stage + ", " + held.Count().ToString() + " held, offered " + offered.ToString());
    int onGroup;
    int kept = Kept(onGroup);
    CaseCheck(kept == 0, "at 30 s: none of logistics' waypoints is on the group", onGroup.ToString() + " on the group, " + kept.ToString() + " of logistics'");
    StavkaHqSquads live = StavkaHqSquads.ForFaction(engine);
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    bool running = live && !live.stopped;
    CaseCheck(!running, "at 30 s: the squads executor stopped ordering", "running " + running.ToString());
    CaseTruck("at 30 s: the same truck exists with the same box, not despawned or moved by force");
    string lessee = "no executor";
    if (executor) lessee = executor.Lessee(squadId);
    // What the smoke can see: the squad's lessee and the game's lease-ended
    // event. Return and EndLease lines are counted from the log.
    CaseCheck(executor && lessee.IsEmpty() && leaseEnds <= 1, "at 30 s: " + squadId + " has no lessee and the game's lease-ended event fired at most once for it", "lessee '" + lessee + "', " + leaseEnds.ToString() + " lease-ended events " + leaseEndWhy + "; Return/EndLease counts are in the log");
    Finish("case release");
  }

  // How the truck parked, as observed: the offer came after unbroken
  // standstill samples spanning at least STOPPED_SECONDS of game time (first
  // and offer timestamps, sample count, widest gap) inside the parking band,
  // the truck is in the band now, and a near-site alternative approach, if
  // one was taken, kept its point inside the band clear of the failed
  // order's issued point.
  void ParkChecks(StavkaHqBuild build)
  {
    StavkaHqParkEvidence park = StavkaHqLogistics.Park(engine, taskId);
    if (!park)
    {
      Check(false, engine + ": the parking evidence of " + taskId + " is readable");
      return;
    }
    float nowFrom = -1;
    if (build.truck) nowFrom = vector.DistanceXZ(build.truck.GetOrigin(), park.placePos);
    float span = park.offerAt - park.firstAt;
    string timing = string.Format("first sample at %1 s, offer at %2 s (%3 s), %4 samples, widest gap %5 s, %6 m from the HQ point; now %7 m", park.firstAt, park.offerAt, span, park.samples, park.maxGap, park.fromPoint, nowFrom);
    Print("[StavkaHqLogisticsSmoke] " + taskId + " parking: " + timing + ".", LogLevel.NORMAL);
    bool timed = park.firstAt >= 0 && park.offerAt >= 0 && span >= StavkaHqLogistics.STOPPED_SECONDS && park.samples >= 2 && park.maxGap <= StavkaHqLogistics.PARK_SAMPLE_GAP;
    bool inBand = park.fromPoint >= StavkaHqLogistics.PARK_MIN && park.fromPoint <= StavkaHqLogistics.PARK_RADIUS;
    Check(timed && inBand, engine + ": the offer followed an unbroken crewed standstill of at least 3 s of game time inside the parking band", timing);
    if (!park.adapted)
    {
      Unproven(engine + ": a near-site alternative parking approach (round " + round.ToString() + ")", "not needed in this delivery");
      return;
    }
    float altFrom = vector.DistanceXZ(park.altPoint, park.placePos);
    float apart = vector.DistanceXZ(park.altPoint, park.altFailed);
    string alt = string.Format("%1; %2 m from the HQ point, %3 m from the failed issued point", park.altWhy, altFrom, apart);
    Print("[StavkaHqLogisticsSmoke] " + taskId + " took another parking approach: " + alt + ".", LogLevel.NORMAL);
    Check(altFrom >= StavkaHqLogistics.PARK_MIN + StavkaHqLogistics.ALT_COMPLETION && altFrom <= StavkaHqLogistics.PARK_RADIUS - StavkaHqLogistics.ALT_COMPLETION && apart >= StavkaHqLogistics.ALT_DISTINCT, engine + ": the alternative parking point keeps its completion circle inside the parking band, clear of the failed issued point", alt);
  }

  // Read-only: each recovery boarding try that logistics ended early after
  // a stock STUCK of its truck, checked once when first seen: a STUCK was
  // recorded before the idle evidence began, and the evidence spans at
  // least 30 s of game time in unbroken samples.
  void BoardIdleObserve()
  {
    if (taskId.IsEmpty()) return;
    int ends, samples;
    string evidence;
    float firstAt, span, gap, stuckAt;
    if (!StavkaHqLogistics.BoardIdleEvidence(engine, taskId, ends, evidence, firstAt, span, samples, gap, stuckAt)) return;
    if (taskId != idleTask)
    {
      idleTask = taskId;
      idleTaskEnds = 0;
    }
    if (ends <= idleTaskEnds) return;
    // Early ends are at least 30 s apart and this reads every step: more
    // than one new end means some were never checked on their own.
    int unseen = ends - idleTaskEnds - 1;
    idleTaskEnds = ends;
    idleSeen++;
    string detail = string.Format("%1; the STUCK it followed at %2 s, idle from %3 s for %4 s, %5 samples, widest gap %6 s", evidence, stuckAt, firstAt, span, samples, gap);
    Print("[StavkaHqLogisticsSmoke] " + taskId + " recovery boarding ended early: " + detail + ".", LogLevel.NORMAL);
    Check(unseen == 0, engine + ": every early end of a recovery boarding try was observed and checked on its own", unseen.ToString() + " ends not observed individually");
    Check(stuckAt >= 0 && firstAt >= stuckAt && span >= StavkaHqLogistics.IDLE_SECONDS && samples >= 2 && gap <= StavkaHqLogistics.PARK_SAMPLE_GAP, engine + ": a recovery boarding try ended early only after a recorded STUCK and at least 30 s of unbroken idle evidence", detail);
  }

  void Unpaid()
  {
    unpaidChecks++;
    string why = StavkaHqConstructionChecks.NoWorkBeforePaid(engine, taskId);
    if (why.IsEmpty() || unpaidFailed) return;
    unpaidFailed = true;
    Check(false, engine + ": no build work before the charge for " + taskId, why);
  }

  // Control points the faction's HQ radio reaches both ways now.
  void Covered(notnull array<string> into)
  {
    into.Clear();
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    SCR_CampaignFaction own = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(engine));
    if (!campaign || !campaign.GetBaseManager() || !own) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base && base.IsControlPoint() && base.IsHQRadioTrafficPossible(own, SCR_ERadioCoverageStatus.BOTH_WAYS)) into.Insert(base.GetBaseName());
    }
  }

  // Control points newly in radio reach: since this round's site was
  // selected (this site), and since Stavka took control (all rounds). The
  // network grew (an expansion, not a capture).
  void Expansion()
  {
    array<string> now = {};
    Covered(now);
    string site = "";
    string total = "";
    foreach (string name : now)
    {
      if (!coveredAtSelect.Contains(name)) site += name + " ";
      if (!coveredBefore.Contains(name)) total += name + " ";
    }
    Print("[StavkaHqLogisticsSmoke] expansion after " + taskId + ": control points in HQ radio reach " + coveredAtSelect.Count().ToString() + " -> " + now.Count().ToString() + " for this site, new: " + site + "; since control " + coveredBefore.Count().ToString() + " -> " + now.Count().ToString() + ", new: " + total + "(reach, not captures).", LogLevel.NORMAL);
  }

  // The reload, on its own receipt: the same truck gained what the base lost.
  // Judged at the second offer, or at the end of the run when a later leg
  // failed first (atEnd): a closed receipt is judged on its own, apart from
  // the round's outcome, and a missing one is left unproven there.
  void Reload(bool atEnd = false)
  {
    reloadChecked = true;
    string baseName;
    float baseBefore, baseAfter, boxBefore, boxAfter;
    string verdict;
    RplId loadTruck;
    float regular;
    if (!StavkaHqLogistics.LoadReceipt(engine, taskId, baseName, baseBefore, baseAfter, boxBefore, boxAfter, verdict, loadTruck, regular))
    {
      if (!atEnd) Check(false, engine + ": the second delivery reloaded the short truck at a friendly base", "no load receipt");
      return;
    }
    // Identities captured when the first offer and the load happened; an
    // unknown one leaves the reload unproven rather than failed or passed.
    bool known = loadTruck != RplId.Invalid() && firstTruckId != RplId.Invalid();
    bool same = known && loadTruck == firstTruckId;
    if (known) Check(same, engine + ": the load filled the same starter truck as the first delivery");
    float gained = boxAfter - boxBefore;
    float debited = baseBefore - baseAfter;
    string detail = baseName + " " + Math.Round(baseBefore).ToString() + " -> " + Math.Round(baseAfter).ToString() + ", regular supplies " + Math.Round(regular).ToString() + ", box " + Math.Round(boxBefore).ToString() + " -> " + Math.Round(boxAfter).ToString() + ", receipt " + verdict;
    // Every amount read (-1 is unreadable) and the receipt ok, or no proof.
    bool readable = baseBefore >= 0 && baseAfter >= 0 && boxBefore >= 0 && boxAfter >= 0;
    bool receiptOk = Check(verdict == "ok" && readable, engine + ": the load receipt is verified (truck and base read before and after)", detail);
    bool covered = Check(readable && boxBefore < CATALOG && gained > 0 && boxAfter >= CATALOG, engine + ": the short truck was loaded to cover the price", detail);
    // The receipt's own rule, with what the regular supplies really brought:
    // a positive loss, and gain and loss apart by less than half a unit.
    bool equal = Check(readable && debited + regular > 0 && Math.AbsFloat(gained - debited - regular) < 0.5, engine + ": the base lost exactly what the same truck gained", detail);
    reloadProven = receiptOk && covered && equal && same;
  }

  void NextRound()
  {
    round = 2;
    taskId = "";
    squadId = "";
    movingJson = "";
    movingChecked = false;
    wireChecked = false;
    buildingChecked = false;
    boxAtAccept = -1;
    valueSeen = -1;
    grew = false;
    peakContributors = 0;
    secondChecks = 0;
    secondFailed = false;
    unpaidChecks = 0;
    unpaidFailed = false;
    Print("[StavkaHqLogisticsSmoke] round 2: the same truck, now short of the price, on a live option.", LogLevel.NORMAL);
  }

  void FinishBuilding(float now)
  {
    if (caseName == "cancel" && !caseTriggered) Unproven("case cancel: the game ending the task after placement (StoppedOnTaskEnd)", "the layout was completed before a credited action left it readable and partly built");
    if (!buildingChecked) Unproven(engine + ": the building activity", "no living crew member was seen while building");
    Check(grew, engine + ": the build value grew by the soldiers' work", "last " + valueSeen.ToString());
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(engine, taskId);
    int actions;
    if (build) actions = build.actions;
    Check(peakContributors > 0 && actions > 0, engine + ": soldiers of the crew did the build actions", "peak " + peakContributors.ToString() + " contributors, " + actions.ToString() + " actions");
    Enter("built", now);
  }

  void Second()
  {
    string why = StavkaHqConstructionChecks.NoSecondEstablish(engine);
    secondChecks++;
    if (why.IsEmpty() || secondFailed) return;
    secondFailed = true;
    Check(false, engine + ": no second Establish task while " + taskId + " lives", why);
  }


  // The squads' charges, on their own ledger, whatever happened to the truck.
  void Charges()
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (!executor) { Unproven(engine + ": the squads' charges", "no squads executor"); return; }
    int ledgered, wrong;
    foreach (StavkaHqRecruit paid : executor.ledger)
    {
      Print("[StavkaHqLogisticsSmoke] recruitment " + paid.squadId + " for " + paid.forTask + ": " + paid.price.ToString() + " from " + paid.payer + ", " + Math.Round(paid.before).ToString() + " -> " + Math.Round(paid.after).ToString() + " (bootstrap " + paid.bootstrap.ToString() + ").", LogLevel.NORMAL);
      ledgered += paid.price;
      if (Math.AbsFloat(paid.before - paid.after - paid.price) > 0.5) wrong++;
    }
    Check(executor.chargeFaults == 0 && wrong == 0, engine + ": every squad recruitment moved its base's supplies by exactly its price", executor.chargeFaults.ToString() + " faults, " + wrong.ToString() + " ledger mismatches");
    Check(executor.ledger.Count() == executor.recruits && ledgered == executor.spent, engine + ": the squads' ledger holds every recruitment and its price", executor.ledger.Count().ToString() + " entries, " + ledgered.ToString() + " supplies");
  }

  // Read-only: every change of a faction HQ's supplies, with the game's own
  // income figures, so a rise between two receipts can be told from a load.
  void HqSupplies()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.GetOwner() || !base.IsHQ() || !base.GetFaction()) continue;
      string key = base.GetFaction().GetFactionKey() + " " + base.GetBaseName();
      float value = base.GetSupplies();
      float last;
      if (hqSupplies.Find(key, last) && Math.AbsFloat(last - value) < 1) continue;
      bool first = !hqSupplies.Contains(key);
      hqSupplies.Set(key, value);
      string arrival = "unknown";
      ChimeraWorld world = GetGame().GetWorld();
      if (world) arrival = Math.Round(base.GetSuppliesArrivalTime().DiffSeconds(world.GetServerTimestamp())).ToString() + " s";
      string from = "first read";
      if (!first) from = "was " + Math.Round(last).ToString();
      Print(string.Format("[StavkaHqLogisticsSmoke] hq supplies %1 at %2: %3 (%4), max %5, income %6, next arrival in %7, world %8 s.", key, base.GetOwner().GetOrigin(), Math.Round(value), from, Math.Round(base.GetSuppliesMax()), base.GetSuppliesIncome(), arrival, Math.Round(Now())), LogLevel.NORMAL);
    }
  }

  // The faction's HQ starting vehicles, as the game holds them.
  void Starters()
  {
    starters.Clear();
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.IsHQ() || !base.GetFaction() || base.GetFaction().GetFactionKey() != engine) continue;
      base.StavkaStartingVehicles(starters);
      if (caseName == "income" || caseName == "gift" || caseName == "reboard") StavkaHqLogistics.StavkaShorten(base, caseName);
    }
    foreach (IEntity vehicle : starters)
    {
      if (vehicle) Print("[StavkaHqLogisticsSmoke] starter " + vehicle.GetPrefabData().GetPrefabName() + " box " + StavkaHqConstruction.Supplies(vehicle).ToString() + ".", LogLevel.NORMAL);
    }
  }

  static StavkaHqOption Establish(StavkaHq hq)
  {
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "establish") return option;
    }
    return null;
  }

  StavkaHqBuild Open()
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    if (!live) return null;
    foreach (StavkaHqBuild build : live.builds)
    {
      if (!build.done) return build;
    }
    return null;
  }

  StavkaHqSquad Leased(string lessee)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    if (!executor) return null;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase == "leased" && squad.lessee == lessee && squad.leaseTask == taskId) return squad;
    }
    return null;
  }

  static int AliveIn(SCR_AIGroup group)
  {
    if (!group) return 0;
    int alive;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && StavkaHqConstruction.Alive(SCR_ChimeraCharacter.Cast(agent.GetControlledEntity()))) alive++;
    }
    return alive;
  }

  // This task's object as construction lists it now, or "".
  string TaskJson(string id)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    if (!live) return "";
    array<string> tasks = {};
    live.Tasks(tasks);
    foreach (string json : tasks)
    {
      if (json.Contains("\"task_id\":\"" + id + "\"")) return json;
    }
    return "";
  }

  // The moving task, task_id and activity in one object, went out in a
  // tick exactly as construction listed it (another task with the same
  // counts and stage does not match).
  void WireCheck(float now)
  {
    if (wireChecked || movingJson.IsEmpty()) return;
    if (wire.Saw("/api/tick", movingJson))
    {
      wireChecked = true;
      Check(true, engine + ": the moving activity reached the wire in a tick", movingJson);
      return;
    }
    if (now - movingAt > WIRE_SECONDS)
    {
      wireChecked = true;
      Check(false, engine + ": the moving activity reached the wire in a tick", movingJson);
    }
  }

  static string BaseName(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return "none";
    return base.GetBaseName();
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    StavkaHqSquads.GetOnLeaseEnded().Remove(OnLeaseEnded);
    StavkaHq.GetOnReleased().Remove(OnReleased);
    if (caseTriggered && !caseClosed) Check(false, "case " + caseName + ": the case closed with its verdict", "the run ended first: " + why);
    Charges();
    // The marker appears only on a failure, so the guards never match a pass.
    string invalid = StavkaHqLogistics.Invalid();
    if (caseName == "gift") Check(!invalid.IsEmpty() || !caseTriggered, "the run is marked as no evidence");
    else
    {
      if (!invalid.IsEmpty()) invalid = StavkaHqLogistics.INVALID_MARKER + ": " + invalid;
      Check(invalid.IsEmpty(), "no load gave a truck more than its base lost", invalid);
    }
    // The planned cases this run did not run; a case run's own case is
    // reported by its "case" assertions (or its own UNPROVEN) instead.
    foreach (string planned : {
      "a transfer construction refuses (FailedTransfer)",
      "a player in the truck before placement (lost)",
      "the other faction's cold start and a player commander mid-build (Takeover, Reported, NoSecondEstablish)",
      "a player taking the worker squad before placement",
      "a paid build losing its truck (activity without vehicles)",
      "the game ending the task after placement (StoppedOnTaskEnd)",
      "the full release by the wire reply",
      "a pause over 10 s without a seat event" })
    {
      if (caseName == "cancel" && planned.Contains("StoppedOnTaskEnd")) continue;
      if (caseName == "release" && planned.Contains("full release")) continue;
      Unproven(planned, "not run in this pass");
    }
    // near and watched have the stand-in's table and their own end (StandInEnd).
    bool table = standIn && caseName != "looked";
    if (table && !caseClosed) Unproven("case " + caseName + ": the delivery takes the truck and it drives off", "the run ended first: " + why);
    if (caseName != "" && !caseTriggered && !table && !CaseUnprovenListed()) Unproven("case " + caseName + ": not triggered", "the run ended before the case's trigger held: " + why);
    if (round == 2 && !reloadChecked && !taskId.IsEmpty()) Reload(true);
    BoardIdleObserve();
    if (idleSeen == 0) Unproven("a recovery boarding try after a stock STUCK ending early on idle evidence", "not observed in this run");
    if (!reloadProven) Unproven("the reload trip (a truck short of the price loads at a friendly base)", "round " + round.ToString() + " ended without a verified reload receipt");
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-logistics-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine) + ",\"case\":" + StavkaWire.Quote(caseName) + ",\"task_id\":" + StavkaWire.Quote(taskId)
        + ",\"world_seconds\":" + Math.Round(Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqLogisticsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
