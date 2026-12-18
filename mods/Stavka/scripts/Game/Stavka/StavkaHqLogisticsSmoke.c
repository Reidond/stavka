// The integrated acceptance run of native construction and logistics for the
// HQ seat (StavkaHqConstruction.c, StavkaHqLogistics.c, StavkaHqSquads.c),
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqLogistics 1
//   [-stavkaSmokeHqFaction US|USSR]   (default USSR)
//   [-stavkaSmokeMinutes N]           (default 45; the wall on world time)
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
// show the base losing exactly what the same truck gained, and the round
// repeats the checks above. A load that gives more than its base lost
// invalidates the run. New control points in HQ radio reach are logged as
// expansion, not captures.
// Not run in this pass and reported UNPROVEN, in the plan for the next ones
// (no override; each through the game's own paths): the reload trip, a
// refused transfer, a player in the truck before placement, the US cold start
// and seat takeover (Reported, NoSecondEstablish), a player taking the worker
// squad, a paid build losing its truck, the game ending the task after
// placement (StoppedOnTaskEnd), the full release by the wire reply, and the
// >10 s pause without a seat event (no normal path reaches it).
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
    Print("[StavkaHqLogisticsSmoke] faction " + engine + ", wall " + wall.ToString() + " s.", LogLevel.NORMAL);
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
    if (!bridge || !bridge.hq) { Check(false, engine + ": the bridge keeps its seat"); Finish("no seat"); return; }
    StavkaHq hq = bridge.hq;
    HqSupplies();

    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      Check(wire.Saw("/api/connect", "\"hq_construction\":true") && hq.ConstructionAccepted(), engine + ": the connect declared hq_construction and its 200 accepted it");
      Holds(StavkaHqConstructionChecks.NotAsked(other), other + ": a faction that never negotiated hq_construction is not asked");
      wire.mode = "llm";
      Enter("control", now);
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
      Starters();
      Covered(coveredBefore);
      Check(!starters.IsEmpty(), engine + ": the game gave the HQ its starting vehicles", starters.Count().ToString() + " vehicles");
      Enter("option", now);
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
      if (round == 1)
      {
        int seize = StavkaHqConstructionChecks.SeizeTasks(engine);
        Check(seize == 0, engine + ": cold start, the Establish option appears with no Seize task", seize.ToString() + " Seize tasks");
      }
      Holds(StavkaHqConstructionChecks.OptionsLegal(engine), engine + ": every listed Establish site is one the game accepts now");
      wire.Queue("hq-logistics-smoke-" + engine + "-" + round.ToString(), option.id, hq.revision);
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
      Enter("moving", now);
      return;
    }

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
      if (!build.truck)
      {
        Late(now, MOVING_SECONDS, engine + ": the truck reaches the site and construction takes it");
        return;
      }
      if (!movingChecked) Unproven(engine + ": the moving activity", "the truck was taken before a member was seen alive with stage moving");
      if (!wireChecked && !movingJson.IsEmpty()) Check(false, engine + ": the moving activity reached the wire", movingJson);
      Check(starters.Contains(build.truck), engine + ": the truck construction took is a starting vehicle the game gave this HQ");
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
      if (round == 2) Reload();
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
      if (!buildingChecked && build.crew)
      {
        int working = AliveIn(build.crew);
        if (working > 0)
        {
          buildingChecked = true;
          Holds(StavkaHqConstructionChecks.ActivityIs(engine, taskId, 1, working, "building", 1), engine + ": while building, the activity is the crew, " + working.ToString() + " living members, building, one vehicle");
        }
      }
      if (!StavkaHqConstructionChecks.BaseBuilt(engine, taskId).IsEmpty())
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
      string baseWhy = StavkaHqConstructionChecks.BaseBuilt(engine, taskId);
      string hqWhy = StavkaHqConstructionChecks.HqRecorded(engine, taskId);
      string outcome = StavkaHqConstructionChecks.TaskOutcome(engine, taskId);
      string doneWhy = StavkaHqConstructionChecks.Outcome(engine, taskId);
      // A bounded wait after positive built evidence, then the verdicts.
      bool settled = returned && registered && baseWhy.IsEmpty() && hqWhy.IsEmpty() && outcome != "unobserved" && !doneWhy.IsEmpty();
      if (!settled && now - phaseAt <= SETTLE_BUILT_SECONDS) return;
      Holds(baseWhy, engine + ": the game made a new base of the faction, relay above 1, HQ radio both ways");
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
      float left = wall - (now - startedAt);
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
    if (!StavkaHqLogistics.LoadReceipt(engine, taskId, baseName, baseBefore, baseAfter, boxBefore, boxAfter, verdict, loadTruck))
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
    string detail = baseName + " " + Math.Round(baseBefore).ToString() + " -> " + Math.Round(baseAfter).ToString() + ", box " + Math.Round(boxBefore).ToString() + " -> " + Math.Round(boxAfter).ToString() + ", receipt " + verdict;
    // Every amount read (-1 is unreadable) and the receipt ok, or no proof.
    bool readable = baseBefore >= 0 && baseAfter >= 0 && boxBefore >= 0 && boxAfter >= 0;
    bool receiptOk = Check(verdict == "ok" && readable, engine + ": the load receipt is verified (truck and base read before and after)", detail);
    bool covered = Check(readable && boxBefore < CATALOG && gained > 0 && boxAfter >= CATALOG, engine + ": the short truck was loaded to cover the price", detail);
    bool equal = Check(readable && Math.AbsFloat(gained - debited) <= 1, engine + ": the base lost exactly what the same truck gained", detail);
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
    Charges();
    // The marker appears only on a failure, so the guards never match a pass.
    string invalid = StavkaHqLogistics.Invalid();
    if (!invalid.IsEmpty()) invalid = StavkaHqLogistics.INVALID_MARKER + ": " + invalid;
    Check(invalid.IsEmpty(), "no load gave a truck more than its base lost", invalid);
    foreach (string planned : {
      "a transfer construction refuses (FailedTransfer)",
      "a player in the truck before placement (lost)",
      "the other faction's cold start and a player commander mid-build (Takeover, Reported, NoSecondEstablish)",
      "a player taking the worker squad before placement",
      "a paid build losing its truck (activity without vehicles)",
      "the game ending the task after placement (StoppedOnTaskEnd)",
      "the full release by the wire reply",
      "a pause over 10 s without a seat event" })
      Unproven(planned, "not run in this pass");
    if (round == 2 && !reloadChecked && !taskId.IsEmpty()) Reload(true);
    if (!reloadProven) Unproven("the reload trip (a truck short of the price loads at a friendly base)", "round " + round.ToString() + " ended without a verified reload receipt");
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-logistics-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine) + ",\"task_id\":" + StavkaWire.Quote(taskId)
        + ",\"world_seconds\":" + Math.Round(Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqLogisticsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
