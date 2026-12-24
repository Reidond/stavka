// What the squad does that built a base, enabled only by the authority's start
// parameters
//   -stavkaSmoke 1 -stavkaSmokeHqBuilder 1 [-stavkaSmokeHqFaction US|USSR]
//   [-stavkaSmokeMinutes N]   (default 40; the wall on world time)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent), best with
// `-stavkaReportStart US_5370_11064,USSR_2740_4040`. No network, credentials,
// model or players; about seven minutes, most of it one real build.
//
// The seat is a real bridge (StavkaRuntime); only its transport is the acceptance
// fixture. It selects one Establish option, and a truck, its crew and the build are
// the production path. The new base brings a control point into reach. Before it
// stands, a Seize task on a base that is no control point is made with the game's
// own call, so the squad has something else to do. Then
//   built    the squad must stay free, for a lease too, and take the point's task
//            the moment there is one.
// After that the squad is given back again and again as construction does it
// (SIMULATED: a build of the run's own, with the real base), without a task for the
// point. The squad must stay free and then take the other task:
//   time     after 30 s;
//   taken    at once when a player takes the role (SIMULATED: an id no player has);
//   ordered  at once when somebody else gave it a waypoint;
//   nearer   it does not stay when another free squad is nearer to the point;
//   weak     with three soldiers it stays, with two it does not;
//   lost     at once when the new base is lost (SIMULATED: the game's owner change).
// The result is $profile:stavka-hq-builder-smoke-result.json.
class StavkaHqBuilderSmoke
{
  static const int FAKE_PLAYER_ID = 4247;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float OPTION_SECONDS = 120;
  static const float TASK_SECONDS = 30;
  static const float BUILT_SECONDS = 30 * 60;
  static const float RECRUIT_SECONDS = 150;
  static const float FAR_ENOUGH = 600;
  // When the point's task is made after the build, and how long the squad waits
  // for one that does not come: 30 s, and a few to see it.
  static const float POINT_AFTER_SECONDS = 8;
  static const float STILL_FREE_SECONDS = 26;
  static const float GONE_SECONDS = 34;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float wall = 40 * 60;
  float startedAt = -1;
  float lastStep;
  // settle | control | option | task | build | built | point | time | second |
  // nearer | weak | weaker
  string phase = "settle";
  float phaseAt;
  int selections;
  bool looked;
  string establishTask;
  string builderId;
  StavkaHqSquad builder;
  StavkaHqSquad second;
  SCR_CampaignMilitaryBaseComponent home;
  SCR_CampaignMilitaryBaseComponent side;
  SCR_CampaignMilitaryBaseComponent base;
  SCR_CampaignMilitaryBaseComponent point;
  string sideTask;
  string pointTask;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqBuilder", value) && value == "1";
  }

  void StavkaHqBuilderSmoke()
  {
    string wanted;
    if (System.GetCLIParam("stavkaSmokeHqFaction", wanted) && wanted == "USSR") engine = "USSR";
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-builder-smoke";
    shared.missionId = "everon-hq-builder-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    config.hqConstruction = true;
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
    if (condition) Print("[StavkaHqBuilderSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqBuilderSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqBuilderSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqBuilderSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ";" + Say(builder) + Say(second), LogLevel.NORMAL);
  }

  // The phase took too long: the run ends there, failed.
  void Late(float now, float seconds, string label)
  {
    if (now - phaseAt <= seconds) return;
    Check(false, label, "not within " + seconds.ToString() + " s in phase " + phase);
    Finish("phase " + phase);
  }

  static float Distance(SCR_CampaignMilitaryBaseComponent a, SCR_CampaignMilitaryBaseComponent b)
  {
    return vector.DistanceXZ(a.GetOwner().GetOrigin(), b.GetOwner().GetOrigin());
  }

  // The nearest base some way off that AI alone can take and that is no control
  // point.
  bool Pick()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent own : bases) if (own.IsHQ() && StavkaHqSquads.OwnerOf(own) == engine) home = own;
    if (!home) return false;
    foreach (SCR_CampaignMilitaryBaseComponent other : bases)
    {
      if (other.IsHQ() || other.IsControlPoint() || StavkaHqSquads.OwnerOf(other) == engine || StavkaHqSquads.CaptureVerdict(other) != "can_capture" || Distance(other, home) < FAR_ENOUGH) continue;
      if (!side || Distance(other, home) < Distance(side, home)) side = other;
    }
    return side != null;
  }

  // A live Seize task of the side on the base, by the game's own call, handed
  // to the squads as a selection's is. The task id, or "".
  string MakeTask(StavkaHq hq, SCR_CampaignMilitaryBaseComponent target)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, target, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, target.GetCallsign());
    if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), own, target)) return "";
    StavkaHq.GetOnTaskMade().Invoke(engine, taskId, target);
    return taskId;
  }

  StavkaHqBuild Build()
  {
    return StavkaHqConstructionChecks.Build(engine, establishTask);
  }

  static string Say(StavkaHqSquad squad)
  {
    if (!squad) return "";
    string line = " " + squad.id + " " + squad.phase + ", " + squad.alive.ToString() + " alive";
    if (!squad.taskId.IsEmpty()) line += ", for " + squad.taskId;
    return line + ";";
  }

  static bool Free(StavkaHqSquad squad)
  {
    return squad.phase == "idle" && squad.taskId.IsEmpty();
  }

  bool Goes(StavkaHqSquad squad)
  {
    return squad.phase == "moving" && squad.taskId == sideTask;
  }

  // Construction gives the squad back, with the base of the real build.
  void GiveBack(StavkaHqSquad squad)
  {
    executor.Idle(squad, "the run lends it to construction");
    squad.phase = "leased";
    squad.lessee = StavkaHqConstruction.LESSEE;
    squad.leaseTask = establishTask;
    StavkaHqBuild made = new StavkaHqBuild();
    made.taskId = establishTask;
    made.squadId = squad.id;
    made.leaseHeld = true;
    made.madeBase = base;
    Print("[StavkaHqBuilderSmoke] SIMULATED: construction gives " + squad.id + " back.", LogLevel.NORMAL);
    StavkaHqConstruction.Peek(engine).ReturnLease(made);
    executor.Tick();
  }

  void SetCommander(StavkaHq hq, int playerId)
  {
    StavkaHq.Handler().SetFactionCommander(hq.OwnFaction(), playerId);
    hq.Refresh();
    executor.Tick();
    Print("[StavkaHqBuilderSmoke] SIMULATED: the " + engine + " commander is set to #" + playerId.ToString() + ".", LogLevel.NORMAL);
  }

  // Kills soldiers until this many are left.
  static void Leave(StavkaHqSquad squad, int left)
  {
    int alive = squad.alive;
    foreach (IEntity member : squad.members)
    {
      if (alive <= left || !StavkaHqSquads.Alive(member)) continue;
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.GetDamageManager(member);
      if (!damage) continue;
      damage.Kill(Instigator.CreateInstigator(null));
      alive--;
    }
  }

  // The squad next to the point, on the side of the new base, out of its area.
  void MoveNear(StavkaHqSquad squad)
  {
    vector there = point.GetOwner().GetOrigin();
    vector way = base.GetOwner().GetOrigin() - there;
    way[1] = 0;
    way.Normalize();
    string note;
    vector spot = StavkaHqSquads.NavPoint(squad.group, there + way * (StavkaHqSquads.SeizeRadius(point) + 100), "50 100 50", note);
    foreach (int index, IEntity entity : squad.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member || !StavkaHqSquads.Alive(entity)) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      transform[3] = spot + Vector(index, 0.2, 0);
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
    if (now - startedAt > wall) { Unproven("the run ends in time", "phase " + phase); Finish("wall"); return; }
    StavkaHq hq = bridge.hq;
    float waited = now - phaseAt;
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl()) { Late(now, CONTROL_SECONDS, "a tick reply in mode llm puts Stavka in control of the seat"); return; }
      executor = StavkaHqSquads.ForFaction(engine);
      if (!Check(Pick(), "there is a base that is no control point")) { Finish("no base"); return; }
      Enter("option", now);
      return;
    }
    if (phase == "option") { SelectSite(hq, now); return; }
    if (phase == "task") { SeeTask(now); return; }
    if (phase == "build") { SeeBuild(hq, now); return; }
    if (builder.alive == 0 || !builder.group) { Check(false, "the squad lives through the run", "phase " + phase); Finish("squad lost"); return; }
    if (phase == "built")
    {
      if (waited < POINT_AFTER_SECONDS) return;
      Check(Free(builder), "built: the squad that built the base stays free for the control point", Say(builder));
      Check(!executor.IdleNear(executor.Position(builder)) && executor.Waiting() == 0, "built: nobody may lease it meanwhile, and it does not count as free", executor.Waiting().ToString() + " free");
      pointTask = MakeTask(hq, point);
      if (!Check(!pointTask.IsEmpty(), "the control point the base brought into reach is open", StavkaHqSquads.BaseLabel(point))) { Finish("no control point"); return; }
      executor.Tick();
      Check(builder.phase == "moving" && builder.taskId == pointTask, "built: it takes the task for that point the moment there is one", Say(builder));
      Enter("point", now);
      return;
    }
    if (phase == "point")
    {
      if (waited < 5) return;
      SCR_TaskSystem.GetInstance().SetTaskState(SCR_TaskSystem.GetTaskFromTaskID(pointTask, false), SCR_ETaskState.CANCELLED);
      executor.Tick();
      GiveBack(builder);
      Enter("time", now);
      return;
    }
    if (phase == "time")
    {
      if (waited < STILL_FREE_SECONDS) return;
      if (waited < GONE_SECONDS)
      {
        if (!looked) Check(Free(builder), "time: no task for the point yet, the squad stays free", "after " + Math.Round(waited).ToString() + " s;" + Say(builder));
        looked = true;
        return;
      }
      Check(Goes(builder), "time: after 30 s it takes the other task", "after " + Math.Round(waited).ToString() + " s;" + Say(builder));
      Ends(hq);
      // One more squad for the last cases, recruited by the seat for the other task.
      home.SetSupplies(home.GetSuppliesMax());
      executor.nextRecruit = 0;
      Enter("second", now);
      return;
    }
    if (phase == "second")
    {
      home.SetSupplies(home.GetSuppliesMax());
      foreach (StavkaHqSquad squad : executor.squads) if (squad != builder && squad.alive == StavkaHqSquads.SQUAD_SOLDIERS) second = squad;
      if (!second)
      {
        if (waited > RECRUIT_SECONDS) { Unproven("nearer, weak and lost", "no second squad was recruited"); Finish("no second squad"); }
        return;
      }
      executor.nextRecruit = float.MAX;
      MoveNear(second);
      Enter("nearer", now);
      return;
    }
    if (phase == "nearer")
    {
      if (waited < 3) return;
      executor.Idle(second, "the run needs it free");
      float other = vector.DistanceXZ(executor.Position(second), point.GetOwner().GetOrigin());
      float own = vector.DistanceXZ(executor.Position(builder), point.GetOwner().GetOrigin());
      GiveBack(builder);
      Check(other < own && Goes(builder), "nearer: it takes the other task at once when another free squad is nearer to the point", Math.Round(own).ToString() + " m, the other squad " + Math.Round(other).ToString() + " m;" + Say(builder));
      Leave(second, StavkaHqSquads.SQUAD_SOLDIERS - 1);
      Enter("weak", now);
      return;
    }
    if (phase == "weak")
    {
      if (waited < 3) return;
      GiveBack(second);
      Check(second.alive == StavkaHqSquads.SQUAD_SOLDIERS - 1 && Free(second), "weak: a squad with three soldiers stays free", Say(second));
      Leave(second, StavkaHqSquads.SQUAD_SOLDIERS - 2);
      Enter("weaker", now);
      return;
    }
    if (waited < 3) return;
    executor.Tick();
    Check(second.alive == StavkaHqSquads.SQUAD_SOLDIERS - 2 && Goes(second), "weak: with two it takes the other task", Say(second));
    GiveBack(builder);
    bool stayed = Free(builder);
    string enemy = "USSR";
    if (engine == "USSR") enemy = "US";
    base.SetFaction(SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(enemy)));
    executor.Tick();
    Check(stayed && Goes(builder), "lost: it takes the other task at once when the new base is lost", "stayed " + stayed.ToString() + ";" + Say(builder));
    Finish("complete");
  }

  void SelectSite(StavkaHq hq, float now)
  {
    StavkaHqOption option = StavkaHqHandbackSmoke.Establish(hq);
    if (!option) { Late(now, StavkaHqConstruction.BACKOFF_SECONDS + OPTION_SECONDS, "an Establish option appears"); return; }
    selections++;
    establishTask = "";
    wire.Queue("hq-builder-smoke-" + selections.ToString(), option.id, hq.revision);
    Print("[StavkaHqBuilderSmoke] the fixture selects " + option.id + " (" + option.label + ").", LogLevel.NORMAL);
    Enter("task", now);
  }

  void SeeTask(float now)
  {
    StavkaHqConstruction construction = StavkaHqConstruction.Peek(engine);
    if (construction)
    {
      foreach (StavkaHqBuild candidate : construction.builds) if (!candidate.done) establishTask = candidate.taskId;
    }
    if (establishTask.IsEmpty()) { Late(now, TASK_SECONDS, "the selection makes the game's Establish task"); return; }
    Enter("build", now);
  }

  void SeeBuild(StavkaHq hq, float now)
  {
    StavkaHqBuild build = Build();
    if (!build) { Check(false, "construction keeps the build " + establishTask); Finish("build gone"); return; }
    if (!build.squadId.IsEmpty()) builderId = build.squadId;
    // The crew is hired: from here on no squad comes that the run did not ask for.
    if (!builderId.IsEmpty()) executor.nextRecruit = float.MAX;
    if (build.actions > 0 && sideTask.IsEmpty())
    {
      sideTask = MakeTask(hq, side);
      if (!Check(!sideTask.IsEmpty(), "a base that is no control point is open", StavkaHqSquads.BaseLabel(side))) { Finish("no other task"); return; }
    }
    if (!build.done) { Late(now, BUILT_SECONDS, "the base is built"); return; }
    if (build.doneWhy == "cancelled" && !build.placeAttempted)
    {
      // Nothing was placed (a truck that got stuck, say): not what this run is about.
      Print("[StavkaHqBuilderSmoke] the delivery failed (" + build.doneDetail + "); another Establish option is waited for.", LogLevel.NORMAL);
      executor.nextRecruit = 0;
      builderId = "";
      Enter("option", now);
      return;
    }
    if (!Check(build.doneWhy == "placed_built" && build.madeBase, "the base is built", build.doneWhy + " (" + build.doneDetail + ")")) { Finish("not built"); return; }
    base = build.madeBase;
    point = bridge.registry.bases.Get(build.targetId);
    builder = executor.Find(builderId);
    if (!Check(builder && builder.alive >= StavkaHqSquads.SQUAD_SOLDIERS - 1, "the squad that built it is there", builderId + Say(builder))) { Finish("no builder"); return; }
    if (!point || !point.IsControlPoint() || StavkaHqSquads.OwnerOf(point) == engine || Distance(base, point) > base.GetRadioRange())
    {
      Unproven("the new base brings a control point into reach", "it does not, for " + build.targetId);
      Finish("no point in reach");
      return;
    }
    Enter("built", now);
  }

  // What ends the wait at once, in one step each.
  void Ends(StavkaHq hq)
  {
    GiveBack(builder);
    bool stayed = Free(builder);
    SetCommander(hq, FAKE_PLAYER_ID);
    bool suspended = executor.suspended;
    SetCommander(hq, SCR_Faction.AI_COMMANDER_ID);
    executor.Tick();
    Check(stayed && suspended && Goes(builder), "taken: once the seat is back it takes the other task at once", "stayed " + stayed.ToString() + ", suspended " + suspended.ToString() + ";" + Say(builder));
    GiveBack(builder);
    stayed = Free(builder);
    AIWaypoint foreign = StavkaHqSquadsSmoke.ForeignWaypoint(builder.group, executor.Position(builder));
    executor.Tick();
    bool outside = builder.phase == "outside";
    if (foreign)
    {
      builder.group.RemoveWaypoint(foreign);
      SCR_EntityHelper.DeleteEntityAndChildren(foreign);
    }
    executor.Tick();
    executor.Tick();
    Check(stayed && outside && Goes(builder), "ordered: it is the other's while their order stands, and takes the other task after that", "stayed " + stayed.ToString() + ", outside " + outside.ToString() + ";" + Say(builder));
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-builder-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqBuilderSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
