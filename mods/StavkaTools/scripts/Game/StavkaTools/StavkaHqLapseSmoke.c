// The run of what squads do when Stavka loses the seat and has it back, and of a
// squad that stands still with its order (StavkaHqSquads.c), enabled only by the
// authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqLapse 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about eleven minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. The run makes its Seize tasks with the
// game's own call and the seat's own code recruits. Made here: one squad is moved
// to a base the game's owner change gives its side (the garrison), another is
// sent to a base that is no control point while one is open. Then
//   lent    the Commander has no model (SIMULATED: the fixture answers
//           `degraded`, then `llm` again): the garrison must hold its base again
//           and the other squad go on with its task;
//   taken   a player takes the role (SIMULATED: an id no player has), orders the
//           second squad about, and the garrison's base is lost: the garrison
//           must not go back to it, and the ordered squad stays the player's;
//   leave   the former garrison walks out of the base: when somebody takes a base,
//           the game deletes the soldiers in it whose AI is switched off
//           (SCR_CampaignSeizingComponent.EvaluatePrevailingFaction);
//   behind  the first soldier of a squad on its way is left behind (SIMULATED:
//           their AI is switched off, and the others are moved on after a while):
//           no new order;
//   still   the soldiers of a squad on its way stand still (SIMULATED: their AI
//           is switched off, the waypoint stays): one new order, then the squad
//           leaves the task, so another one may have it.
// The result is $profile:stavka-hq-lapse-smoke-result.json.
class StavkaHqLapseSmoke
{
  static const int FAKE_PLAYER_ID = 4246;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float WALL_SECONDS = 20 * 60;
  static const float SQUADS_SECONDS = 150;
  static const float ARRIVE_SECONDS = 40;
  static const float LAPSE_SECONDS = 25;
  static const float BACK_SECONDS = 180;
  static const float FAR_ENOUGH = 600;
  // When a squad that stands still has its new order, and when it has given up:
  // 120 s each, and a few to see it.
  static const float AGAIN_SECONDS = 135;
  static const float GIVEN_UP_SECONDS = 265;
  // The others are moved on by this much, before the squad would have stood still
  // for too long.
  static const float ON_AFTER_SECONDS = 100;
  static const float ON_METRES = 40;
  static const float LEAVE_SECONDS = 240;
  static const float LEFT_METRES = 30;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  SCR_CampaignMilitaryBaseComponent home;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | squads | arrive | posted | lent | taken | leave | behind |
  // still | again
  string phase = "settle";
  float phaseAt;
  // The base the garrison takes, a base that is no control point, and an open
  // control point.
  SCR_CampaignMilitaryBaseComponent post;
  SCR_CampaignMilitaryBaseComponent side;
  SCR_CampaignMilitaryBaseComponent point;
  Faction before;
  StavkaHqSquad garrison;
  StavkaHqSquad marching;
  string sideTask;
  float heldSince;
  int orders;
  bool quiet;
  bool ordered;
  AIWaypoint foreign;
  // The squad that stands still, its task and its waypoint then.
  StavkaHqSquad standing;
  string standingTask;
  AIWaypoint standingOrder;
  vector standingAt;
  bool moved;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqLapse", value) && value == "1";
  }

  void StavkaHqLapseSmoke()
  {
    string wanted;
    if (System.GetCLIParam("stavkaSmokeHqFaction", wanted) && wanted == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = false;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-lapse-smoke";
    shared.missionId = "everon-hq-lapse-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqLapseSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqLapseSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqLapseSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqLapseSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ";" + Squads(), LogLevel.NORMAL);
  }

  static float Distance(SCR_CampaignMilitaryBaseComponent a, SCR_CampaignMilitaryBaseComponent b)
  {
    return vector.DistanceXZ(a.GetOwner().GetOrigin(), b.GetOwner().GetOrigin());
  }

  // The base nearest to the HQ, but at least this far from it, that AI alone can
  // take and that is a control point or is none.
  SCR_CampaignMilitaryBaseComponent Nearest(bool controlPoint, float least, SCR_CampaignMilitaryBaseComponent but)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent best;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base == but || base.IsHQ() || base.IsControlPoint() != controlPoint || StavkaHqSquads.OwnerOf(base) == engine || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      if (Distance(base, home) < least) continue;
      if (!best || Distance(base, home) < Distance(best, home)) best = base;
    }
    return best;
  }

  bool Pick()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base.IsHQ() && StavkaHqSquads.OwnerOf(base) == engine) home = base;
    }
    if (!home) return false;
    side = Nearest(false, FAR_ENOUGH, null);
    if (!side) return false;
    post = Nearest(false, FAR_ENOUGH, side);
    // Farther than the other base: a squad on its way turns to a nearer one.
    point = Nearest(true, Distance(side, home) + FAR_ENOUGH, null);
    return post && point;
  }

  // A live Seize task of the side on the base, by the game's own call, handed
  // to the squads as a selection's is. The task id, or "".
  string MakeTask(StavkaHq hq, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, base, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, base.GetCallsign());
    if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), own, base)) return "";
    StavkaHq.GetOnTaskMade().Invoke(engine, taskId, base);
    return taskId;
  }

  void SetCommander(StavkaHq hq, int playerId)
  {
    StavkaHq.Handler().SetFactionCommander(hq.OwnFaction(), playerId);
    Print("[StavkaHqLapseSmoke] SIMULATED: the " + engine + " commander is set to #" + playerId.ToString() + ".", LogLevel.NORMAL);
  }

  static int Waypoints(StavkaHqSquad squad)
  {
    array<AIWaypoint> waypoints = {};
    if (squad.group) squad.group.GetWaypoints(waypoints);
    return waypoints.Count();
  }

  string Say(StavkaHqSquad squad)
  {
    string line = " " + squad.id + " " + squad.phase + " " + squad.alive.ToString() + " at " + StavkaHqSquads.BaseLabel(squad.target);
    if (!squad.taskId.IsEmpty()) line += " for " + squad.taskId;
    return line + ", " + Waypoints(squad).ToString() + " waypoint(s);";
  }

  string Squads()
  {
    string line;
    if (!executor) return line;
    foreach (StavkaHqSquad squad : executor.squads) if (squad.phase != "lost") line += Say(squad);
    return line;
  }

  // Two squads with all their soldiers; no third one from here on.
  bool Recruited()
  {
    garrison = null;
    marching = null;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.alive < StavkaHqSquads.SQUAD_SOLDIERS) continue;
      if (!garrison) garrison = squad;
      else if (!marching) marching = squad;
    }
    return garrison && marching;
  }

  // While Stavka does not have the seat: no order and no waypoint of its own.
  void Quiet()
  {
    if (!executor.suspended || executor.orders != orders || garrison.waypoint || marching.waypoint) quiet = false;
  }

  // Everybody's AI off or on again; the group keeps its waypoint.
  static void Freeze(StavkaHqSquad squad, bool still)
  {
    if (!squad.group) return;
    array<AIAgent> agents = {};
    squad.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (still) agent.DeactivateAI();
      else agent.ActivateAI();
    }
  }

  // All but the first go on towards the squad's target.
  void MoveOn(StavkaHqSquad squad)
  {
    vector from = executor.Position(squad);
    vector way = squad.target.GetOwner().GetOrigin() - from;
    way[1] = 0;
    way.Normalize();
    string note;
    vector there = StavkaHqSquads.NavPoint(squad.group, from + way * ON_METRES, "20 60 20", note);
    bool first = true;
    foreach (int index, IEntity entity : squad.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member || !StavkaHqSquads.Alive(entity)) continue;
      if (first) { first = false; continue; }
      vector transform[4];
      member.GetWorldTransform(transform);
      transform[3] = there + Vector(index, 0.2, 0);
      member.Teleport(transform);
    }
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (!bridge || !bridge.hq) { Finish("no seat"); return; }
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", "phase " + phase); Finish("wall"); return; }
    StavkaHq hq = bridge.hq;
    float waited = now - phaseAt;
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (waited > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      if (Pick()) sideTask = MakeTask(hq, side);
      if (!Check(!sideTask.IsEmpty() && !MakeTask(hq, post).IsEmpty(), "the side has two live Seize tasks on bases that are no control points")) { Finish("no tasks"); return; }
      executor = StavkaHqSquads.ForFaction(engine);
      Enter("squads", now);
      return;
    }
    if (phase == "squads")
    {
      home.SetSupplies(home.GetSuppliesMax());
      if (!Recruited())
      {
        if (waited > SQUADS_SECONDS) { Check(false, "the seat recruits two squads", Squads()); Finish("no squads"); }
        return;
      }
      executor.nextRecruit = float.MAX;
      // One to each base, whatever they chose.
      foreach (string taskId, StavkaHqTask task : executor.tasks)
      {
        if (task.base == post) executor.Seize(garrison, taskId, now, false);
      }
      executor.Seize(marching, sideTask, now, false);
      StavkaHqLimitsSmoke.MoveTo(garrison);
      Enter("arrive", now);
      return;
    }
    if (phase == "arrive")
    {
      if (garrison.phase != "holding")
      {
        if (waited > ARRIVE_SECONDS) { Check(false, "the first squad arrives at its base", Squads()); Finish("no garrison"); }
        return;
      }
      before = post.GetFaction();
      post.SetFaction(hq.OwnFaction());
      Enter("posted", now);
      return;
    }
    if (phase == "posted")
    {
      if (waited < 5) return;
      if (!Check(garrison.phase == "holding" && garrison.target == post && garrison.taskId.IsEmpty() && marching.phase == "moving" && marching.taskId == sideTask,
        "one squad holds a base its side took, another is on its way to its task", Squads())) { Finish("not set up"); return; }
      // Open now: a squad with nothing to do would go there first.
      if (!Check(!MakeTask(hq, point).IsEmpty(), "a control point is open", StavkaHqSquads.BaseLabel(point))) { Finish("no control point"); return; }
      heldSince = garrison.heldSince;
      wire.mode = "degraded";
      Print("[StavkaHqLapseSmoke] SIMULATED: the Commander has no model (mode degraded).", LogLevel.NORMAL);
      orders = -1;
      Enter("lent", now);
      return;
    }
    if (phase == "lent")
    {
      if (wire.mode == "degraded")
      {
        if (!executor.suspended)
        {
          phaseAt = now;
          if (now - startedAt > WALL_SECONDS / 2) { Check(false, "a tick reply in mode degraded lends the seat"); Finish("not lent"); }
          return;
        }
        if (orders < 0) { orders = executor.orders; quiet = true; phaseAt = now; }
        Quiet();
        if (waited < LAPSE_SECONDS) return;
        Check(quiet, "lent: no order and no waypoint of Stavka's while the seat is lent", Squads());
        wire.mode = "llm";
        Print("[StavkaHqLapseSmoke] SIMULATED: the Commander has its model back (mode llm).", LogLevel.NORMAL);
        phaseAt = now;
        return;
      }
      if (executor.suspended)
      {
        if (waited > BACK_SECONDS) { Check(false, "lent: the seat is Stavka's again", "not within " + BACK_SECONDS.ToString() + " s"); Finish("not back"); }
        return;
      }
      Check(garrison.phase == "holding" && garrison.target == post && garrison.waypoint && Waypoints(garrison) == 1 && garrison.heldSince == heldSince,
        "lent: the squad that held a base holds it again, for as long as before", Say(garrison));
      Check(marching.phase == "moving" && marching.taskId == sideTask && marching.waypoint && Waypoints(marching) == 1,
        "lent: the squad on its way goes on with the same task", Say(marching) + " a control point is open too");
      // From here the same for every version.
      if (garrison.phase != "holding") { executor.Hold(garrison, post, now); garrison.taskId = ""; }
      if (marching.taskId != sideTask) executor.Seize(marching, sideTask, now, false);
      SetCommander(hq, FAKE_PLAYER_ID);
      orders = -1;
      Enter("taken", now);
      return;
    }
    if (phase == "taken")
    {
      if (hq.seat != "player" && !ordered)
      {
        if (waited > CONTROL_SECONDS) { Check(false, "the game says a player holds the role"); Finish("not taken"); }
        return;
      }
      if (!ordered)
      {
        ordered = true;
        orders = executor.orders;
        quiet = true;
        Quiet();
        // Too far to be done before the role is given back.
        foreign = StavkaHqSquadsSmoke.ForeignWaypoint(marching.group, post.GetOwner().GetOrigin());
        post.SetFaction(before);
        phaseAt = now;
        return;
      }
      if (hq.seat == "player")
      {
        Quiet();
        // The game may drop the player's order too; then they give it again.
        if (!foreign) foreign = StavkaHqSquadsSmoke.ForeignWaypoint(marching.group, post.GetOwner().GetOrigin());
        if (waited < LAPSE_SECONDS) return;
        Check(quiet, "taken: no order and no waypoint of Stavka's while a player commands", Squads());
        SetCommander(hq, SCR_Faction.AI_COMMANDER_ID);
        return;
      }
      if (executor.suspended) return;
      Check(!(garrison.phase == "holding" && garrison.target == post) && !garrison.taskId.IsEmpty(), "taken: a squad does not go back to a base its side lost meanwhile, it takes a task", Say(garrison));
      array<AIWaypoint> theirs = {};
      marching.group.GetWaypoints(theirs);
      Check(foreign && marching.phase == "outside" && theirs.Count() == 1 && theirs[0] == foreign && !marching.waypoint, "taken: a squad the player ordered meanwhile stays the player's", Say(marching));
      standing = garrison;
      if (standing.phase != "moving") { Unproven("still: a squad that stands still gets one new order", "no squad on its way;" + Squads()); Finish("complete"); return; }
      standingTask = standing.taskId;
      Enter("leave", now);
      return;
    }
    if (standing.alive == 0 || !standing.group) { Check(false, "the squad lives through the run", "phase " + phase + ";" + Say(standing)); Finish("squad lost"); return; }
    if (phase == "leave")
    {
      bool inside;
      foreach (IEntity member : standing.members) if (StavkaHqSquads.Alive(member) && vector.DistanceXZ(member.GetOrigin(), post.GetOwner().GetOrigin()) <= StavkaHqSquads.SeizeRadius(post) + LEFT_METRES) inside = true;
      if (inside && waited < LEAVE_SECONDS) return;
      if (!Check(!inside && standing.phase == "moving" && standing.taskId == standingTask, "leave: the squad leaves the base for its task", "after " + Math.Round(waited).ToString() + " s;" + Say(standing))) { Finish("not on its way"); return; }
      standingOrder = standing.waypoint;
      standingAt = executor.Position(standing);
      executor.StavkaMaySleep(true);
      Freeze(standing, true);
      Print("[StavkaHqLapseSmoke] SIMULATED: the soldiers of " + standing.id + " stand still.", LogLevel.NORMAL);
      moved = false;
      Enter("behind", now);
      return;
    }
    if (phase == "behind")
    {
      if (waited >= ON_AFTER_SECONDS && !moved)
      {
        moved = true;
        MoveOn(standing);
        Print("[StavkaHqLapseSmoke] SIMULATED: all but the first soldier of " + standing.id + " are " + ON_METRES.ToString() + " m further on.", LogLevel.NORMAL);
      }
      if (waited < AGAIN_SECONDS) return;
      Check(standing.phase == "moving" && standing.taskId == standingTask && standing.waypoint && standing.waypoint == standingOrder, "behind: a squad that left one soldier behind keeps its order",
        "after " + Math.Round(waited).ToString() + " s, the first soldier " + Math.Round(vector.DistanceXZ(standingAt, executor.Position(standing))).ToString() + " m on:" + Say(standing));
      // From here the same for every version: a first order, just given.
      executor.Seize(standing, standingTask, now, false);
      standingOrder = standing.waypoint;
      standingAt = executor.Position(standing);
      Enter("still", now);
      return;
    }
    string stood = "after " + Math.Round(waited).ToString() + " s, " + Math.Round(vector.DistanceXZ(standingAt, executor.Position(standing))).ToString() + " m on:" + Say(standing);
    if (phase == "still")
    {
      if (waited < AGAIN_SECONDS) return;
      Check(standing.phase == "moving" && standing.taskId == standingTask && standing.waypoint && standing.waypoint != standingOrder, "still: a squad that stands still gets one new order", stood);
      phase = "again";
      return;
    }
    if (waited < GIVEN_UP_SECONDS) return;
    Check(standing.taskId != standingTask, "still: after that it leaves the task, so another squad may have it", stood);
    Freeze(standing, false);
    executor.StavkaMaySleep(false);
    Finish("complete");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-lapse-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqLapseSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

// The seat's own switch (StayAwake) would have the soldiers who stand still awake
// again within a second.
modded class StavkaHqSquads
{
  bool m_bStavkaMaySleep;

  override void StayAwake(bool ours)
  {
    super.StayAwake(ours && !m_bStavkaMaySleep);
  }

  // Lets go of every squad at once, so call it before the AI is switched off.
  void StavkaMaySleep(bool may)
  {
    m_bStavkaMaySleep = may;
    StayAwake(true);
  }
}
