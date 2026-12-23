// The run of where squads without a task wait (StavkaHqSquads.c), enabled only by
// the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqForward 1 -stavkaReportStart US_5370_11064,USSR_2740_4040
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent), always with
// these main bases: the run needs places this far apart. No network, credentials,
// model or players; about twelve minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads and
// hq_construction; only its transport is the acceptance fixture. Its own code
// recruits three squads. The run makes and ends its Seize tasks with the game's
// own calls, gives the side its bases with the game's owner change (SIMULATED
// captures, and whoever defends there is taken off), and moves squads to where
// they would walk. Nobody can be hurt. The cases:
//   home     only the main base is held: nobody goes anywhere;
//   front    a pier near the next control point is the side's: two squads go to wait
//            there, and the one nearest to the truck stays for the next build;
//   task     Seize tasks take all three at once, two of them on their way;
//   there    the two are at the pier: they wait, with no further order;
//   far      that control point is taken, and the next one is almost 3 km from every
//            base of the side: nobody goes anywhere;
//   keep     a second pier, within 2 km of the next one, is the side's too. The next
//            crew, the last squad in the control point and one that players
//            recruited from stay;
//   go       the last of these goes once no player has its soldiers;
//   near     a harbour 250 m nearer to the next one is the side's as well: the squad
//            keeps its way;
//   enemy    two squads are in the control point and an enemy squad too: both stay;
//   gone     the enemy is gone: one of them goes, the other stays;
//   fail     a squad whose moves fail on the way waits where it stands.
// The result is $profile:stavka-hq-forward-smoke-result.json.
class StavkaHqForwardSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float WALL_SECONDS = 25 * 60;
  static const float SQUADS_SECONDS = 180;
  // Longer than a squad waits before it sets out (30 s), and a few to see it.
  static const float SET_OUT_SECONDS = 45;
  static const float ANSWER_SECONDS = 4;
  // An enemy who is gone is forgotten after a while.
  static const float FORGET_SECONDS = 150;
  static const float FAIL_SECONDS = 120;
  static const int SQUADS = 3;
  // A squad waits beside the place where players respawn, not in it.
  static const float NEAR_METRES = 200;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  string phase = "settle";
  float phaseAt;
  SCR_CampaignMilitaryBaseComponent home;
  SCR_CampaignMilitaryBaseComponent pier;
  SCR_CampaignMilitaryBaseComponent point;
  SCR_CampaignMilitaryBaseComponent second;
  SCR_CampaignMilitaryBaseComponent harbour;
  SCR_CampaignMilitaryBaseComponent next;
  ref array<SCR_CampaignMilitaryBaseComponent> sides = {};
  ref array<string> taskIds = {};
  ref array<StavkaHqSquad> ours = {};
  // The one that stayed for the next build, and the other two.
  StavkaHqSquad crew;
  StavkaHqSquad last;
  StavkaHqSquad robbed;
  // Squads without a task that had a waypoint in this phase.
  ref array<StavkaHqSquad> went = {};
  SCR_AIGroup enemy;
  vector lastPlace;
  vector crewPlace;
  vector enemyPlace;
  int looks;
  vector failPlace;
  int drops;
  float droppedAt;
  float idleAt;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqForward", value) && value == "1";
  }

  void StavkaHqForwardSmoke()
  {
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-forward-smoke";
    shared.missionId = "everon-hq-forward-smoke";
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
    if (condition) Print("[StavkaHqForwardSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqForwardSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqForwardSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string name, float now)
  {
    phase = name;
    phaseAt = now;
    went.Clear();
    Print("[StavkaHqForwardSmoke] " + Math.Round(now).ToString() + " s: phase " + name + ";" + Squads(), LogLevel.NORMAL);
  }

  string Say(StavkaHqSquad squad)
  {
    string line = " " + squad.id + " " + squad.phase + " " + squad.alive.ToString();
    vector at = executor.Position(squad);
    line += " at " + Math.Round(at[0]).ToString() + "," + Math.Round(at[2]).ToString();
    if (!squad.taskId.IsEmpty()) line += " for " + squad.taskId;
    if (squad.waypoint)
    {
      vector to = squad.waypoint.GetOrigin();
      line += " to " + Math.Round(to[0]).ToString() + "," + Math.Round(to[2]).ToString();
    }
    return line + ";";
  }

  string Squads()
  {
    string line;
    if (!executor) return line;
    foreach (StavkaHqSquad squad : executor.squads) if (squad.phase != "lost") line += Say(squad);
    return line;
  }

  static vector At(SCR_CampaignMilitaryBaseComponent base)
  {
    return base.GetOwner().GetOrigin();
  }

  static float Between(SCR_CampaignMilitaryBaseComponent a, SCR_CampaignMilitaryBaseComponent b)
  {
    return vector.DistanceXZ(At(a), At(b));
  }

  static SCR_CampaignMilitaryBaseComponent BaseAt(float x, float z)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent best;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!best || vector.DistanceXZ(At(base), Vector(x, 0, z)) < vector.DistanceXZ(At(best), Vector(x, 0, z))) best = base;
    }
    return best;
  }

  bool Pick()
  {
    home = BaseAt(5370, 11064);
    pier = BaseAt(6277, 9635);
    point = BaseAt(5777, 9771);
    next = BaseAt(4825, 7078);
    second = BaseAt(3375, 7211);
    harbour = BaseAt(3810, 7729);
    sides.Insert(BaseAt(4394, 11068));
    sides.Insert(BaseAt(4950, 11797));
    return home.IsHQ() && StavkaHqSquads.OwnerOf(home) == engine && point.IsControlPoint() && next.IsControlPoint() && !pier.IsControlPoint() && !second.IsControlPoint() && !harbour.IsControlPoint()
      && Between(home, point) - Between(pier, point) > 600 && Between(pier, next) > 2500 && Between(point, next) > 2500
      && Between(second, next) < 1700 && Between(second, next) - Between(harbour, next) > 200 && Between(second, next) - Between(harbour, next) < 290;
  }

  // Seize tasks of the side on the two bases near its main base, by the game's
  // own call, handed to the squads as a selection's are.
  bool MakeTasks(StavkaHq hq)
  {
    taskIds.Clear();
    SCR_CampaignFaction own = hq.OwnFaction();
    foreach (SCR_CampaignMilitaryBaseComponent base : sides)
    {
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
      StavkaHq.Handler().CreateSeizeTask(own, base, -1);
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
      string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, base.GetCallsign());
      if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), own, base)) return false;
      StavkaHq.GetOnTaskMade().Invoke(engine, taskId, base);
      taskIds.Insert(taskId);
    }
    return true;
  }

  // The game's own way: the state, then the task is deleted at once.
  void EndTasks()
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    foreach (string taskId : taskIds)
    {
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      if (!task) continue;
      system.SetTaskState(task, SCR_ETaskState.CANCELLED);
      system.DeleteTask(task);
    }
  }

  // The base is the side's, and whoever of another side is near is gone.
  void Take(StavkaHq hq, SCR_CampaignMilitaryBaseComponent base)
  {
    base.SetFaction(hq.OwnFaction());
    Clear(base);
    Print("[StavkaHqForwardSmoke] SIMULATED: " + StavkaHqSquads.BaseLabel(base) + " is " + engine + "'s.", LogLevel.NORMAL);
  }

  void Clear(SCR_CampaignMilitaryBaseComponent base)
  {
    array<AIAgent> agents = {};
    GetGame().GetAIWorld().GetAIAgents(agents);
    int gone;
    foreach (AIAgent agent : agents)
    {
      if (!agent || SCR_AIGroup.Cast(agent)) continue;
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!soldier || soldier.GetFactionKey() == engine || vector.DistanceXZ(soldier.GetOrigin(), At(base)) > 600) continue;
      SCR_EntityHelper.DeleteEntityAndChildren(soldier);
      gone++;
    }
    if (gone > 0) Print("[StavkaHqForwardSmoke] " + gone.ToString() + " defenders near " + StavkaHqSquads.BaseLabel(base) + " taken off.", LogLevel.NORMAL);
  }

  static void Put(StavkaHqSquad squad, vector where)
  {
    foreach (int index, IEntity entity : squad.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      vector ground = where + Vector(index, 0, 0);
      ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
      transform[3] = ground;
      member.Teleport(transform);
    }
  }

  // Free, and on its way to wait at this base.
  static bool Goes(StavkaHqSquad squad, SCR_CampaignMilitaryBaseComponent base)
  {
    return squad.phase == "idle" && squad.waypoint && vector.DistanceXZ(squad.waypoint.GetOrigin(), At(base)) <= NEAR_METRES;
  }

  int Going(SCR_CampaignMilitaryBaseComponent base)
  {
    int count;
    foreach (StavkaHqSquad squad : ours) if (Goes(squad, base)) count++;
    return count;
  }

  int Idle()
  {
    int count;
    foreach (StavkaHqSquad squad : ours) if (squad.phase == "idle") count++;
    return count;
  }

  string Went()
  {
    string line = "nobody went;";
    if (!went.IsEmpty()) line = "went:";
    foreach (StavkaHqSquad squad : went) line += " " + squad.id;
    return line + Squads();
  }

  // Three squads with all their soldiers, and nobody can hurt them.
  bool Recruited()
  {
    ours.Clear();
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.alive >= StavkaHqSquads.SQUAD_SOLDIERS && ours.Count() < SQUADS) ours.Insert(squad);
    }
    if (ours.Count() < SQUADS) return false;
    foreach (StavkaHqSquad safe : ours)
    {
      foreach (IEntity member : safe.members)
      {
        SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(member.FindComponent(SCR_DamageManagerComponent));
        if (damage) damage.EnableDamageHandling(false);
      }
    }
    return true;
  }

  // An enemy squad in the control point, in plain view of the two squads.
  bool Pin()
  {
    lastPlace = executor.Position(last);
    foreach (float metres : {20.0, 30.0, 12.0})
    {
      for (int turn = 0; turn < 8; turn++)
      {
        vector place = StavkaHqDropsSmoke.Ground(lastPlace + StavkaHqConstruction.Rotate("0 0 1", turn * 45) * metres);
        if (vector.DistanceXZ(place, At(point)) > StavkaHqSquads.SeizeRadius(point) || !StavkaHqSquads.CanLeave(place) || !StavkaHqDropsSmoke.InView(lastPlace, place)) continue;
        enemyPlace = place;
        EntitySpawnParams parameters = new EntitySpawnParams();
        parameters.TransformMode = ETransformMode.WORLD;
        parameters.Transform[3] = enemyPlace;
        enemy = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load("{30ED11AA4F0D41E5}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et"), GetGame().GetWorld(), parameters));
        if (enemy) enemy.SpawnMembers();
        return enemy != null;
      }
    }
    return false;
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
    foreach (StavkaHqSquad watched : ours)
    {
      if (watched.phase == "idle" && watched.waypoint && went.Find(watched) < 0) went.Insert(watched);
    }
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
      if (!Check(Pick(), "the main bases are where the run needs them")) { Finish("another start"); return; }
      if (!Check(MakeTasks(hq), "the side has two live Seize tasks near its main base")) { Finish("no tasks"); return; }
      executor = StavkaHqSquads.ForFaction(engine);
      Enter("squads", now);
      return;
    }
    if (phase == "squads")
    {
      home.SetSupplies(home.GetSuppliesMax());
      if (!Recruited())
      {
        if (waited > SQUADS_SECONDS) { Check(false, "the seat recruits three squads", Squads()); Finish("no squads"); }
        return;
      }
      executor.nextRecruit = float.MAX;
      EndTasks();
      Enter("home", now);
      return;
    }
    if (phase == "home")
    {
      if (waited < SET_OUT_SECONDS) return;
      if (!Check(Idle() == SQUADS, "home: the tasks are over and three squads wait", Squads())) { Finish("not free"); return; }
      Check(went.IsEmpty(), "home: with only the main base nobody goes anywhere", Went());
      Take(hq, pier);
      Enter("front", now);
      return;
    }
    if (phase == "front")
    {
      if (Going(pier) < SQUADS - 1 && waited < SET_OUT_SECONDS) return;
      if (waited < SET_OUT_SECONDS / 2) return;
      Check(Going(pier) == SQUADS - 1 && Idle() == SQUADS, "front: two free squads go to wait at the base nearest to the next control point", Went());
      string report = StavkaHqReport.For(engine);
      Check(report.Contains(" 2 to " + StavkaGroups.BaseName(pier, "a base")) && report.Contains("1 waiting"), "front: the side's players are told so", report);
      if (StavkaHqConstruction.ForFaction(engine).sites.IsEmpty()) Unproven("front: one stays for the next build", "no site for one");
      else Check(went.Count() < SQUADS, "front: one stays for the next build", Went());
      foreach (StavkaHqSquad stays : ours)
      {
        if (Goes(stays, pier)) continue;
        crew = stays;
      }
      if (!crew || Going(pier) < SQUADS - 1) { Finish("nobody waits forward"); return; }
      foreach (StavkaHqSquad other : ours)
      {
        if (other == crew) continue;
        if (!last) last = other;
        else robbed = other;
      }
      if (!Check(MakeTasks(hq), "the side has its two Seize tasks again")) { Finish("no tasks"); return; }
      Enter("task", now);
      return;
    }
    if (phase == "task")
    {
      if (waited < ANSWER_SECONDS) return;
      int working;
      foreach (StavkaHqSquad squad : ours) if (squad.phase == "moving" && taskIds.Contains(squad.taskId)) working++;
      Check(working == SQUADS, "task: Seize tasks take the squads at once, also those on their way", Squads());
      int told;
      foreach (string taskId : taskIds)
      {
        string activity = executor.ActivityOf(taskId);
        if (activity.Contains("\"groups\":2,")) told += 2;
        else if (activity.Contains("\"groups\":1,")) told++;
      }
      Check(told == working, "task: the general is told of the squads that have a task", executor.ActivityOf(taskIds[0]) + " " + executor.ActivityOf(taskIds[1]));
      EndTasks();
      Enter("again", now);
      return;
    }
    if (phase == "again")
    {
      if ((!Goes(last, pier) || !Goes(robbed, pier)) && waited < SET_OUT_SECONDS) return;
      if (!Check(Goes(last, pier) && Goes(robbed, pier) && !crew.waypoint, "task: without them the same two set out again", Squads())) { Finish("not set up"); return; }
      foreach (string over : taskIds)
      {
        string idle = executor.ActivityOf(over);
        if (!idle.IsEmpty() && !idle.Contains("\"groups\":0,")) Check(false, "task: a squad that goes to wait is no task's", idle);
      }
      Put(last, last.waypoint.GetOrigin());
      Put(robbed, robbed.waypoint.GetOrigin());
      Enter("arrive", now);
      return;
    }
    if (phase == "arrive")
    {
      if ((last.waypoint || robbed.waypoint) && waited < SET_OUT_SECONDS) return;
      Check(!last.waypoint && !robbed.waypoint && Idle() == SQUADS, "there: at the base the two wait", Squads());
      Enter("there", now);
      return;
    }
    if (phase == "there")
    {
      if (waited < SET_OUT_SECONDS) return;
      Check(went.IsEmpty(), "there: they have no further order", Went());
      Take(hq, point);
      Enter("far", now);
      return;
    }
    if (phase == "far")
    {
      if (waited < SET_OUT_SECONDS) return;
      Check(went.IsEmpty(), "far: nobody goes anywhere while the next control point is far from every base", Math.Round(Between(pier, next)).ToString() + " m and " + Math.Round(Between(point, next)).ToString() + " m; " + Went());
      vector inside = StavkaHqSquads.OpenGround(At(point), 25, 4);
      Put(last, inside);
      robbed.recruitedAway = 1;
      Take(hq, second);
      Enter("keep", now);
      return;
    }
    if (phase == "keep")
    {
      if (waited < SET_OUT_SECONDS) return;
      Check(!went.Contains(last), "keep: the last squad in a control point stays there", Went());
      Check(!went.Contains(robbed), "keep: a squad players recruited from stays", Went());
      if (StavkaHqConstruction.ForFaction(engine).sites.IsEmpty()) Unproven("keep: the next build's crew stays", "no site for one");
      else Check(!went.Contains(crew), "keep: the next build's crew stays", Went());
      robbed.recruitedAway = 0;
      Enter("go", now);
      return;
    }
    if (phase == "go")
    {
      if (!Goes(robbed, second) && waited < SET_OUT_SECONDS) return;
      if (!Check(Goes(robbed, second), "go: a squad that nothing keeps goes to the new front", Squads())) { Finish("not set up"); return; }
      Take(hq, harbour);
      Enter("near", now);
      return;
    }
    if (phase == "near")
    {
      if (waited < SET_OUT_SECONDS) return;
      Check(Goes(robbed, second), "near: a base that is only a little nearer to the next control point changes nothing", Math.Round(Between(second, next)).ToString() + " m and " + Math.Round(Between(harbour, next)).ToString() + " m;" + Squads());
      if (!Check(Pin(), "there is room for an enemy squad in the control point")) { Finish("no room"); return; }
      Enter("enemy", now);
      return;
    }
    if (phase == "enemy")
    {
      // Its soldiers appear one by one.
      if (looks == 0)
      {
        if (!enemy) { Check(false, "enemy: the enemy squad is there"); Finish("no enemy"); return; }
        if (enemy.GetAgentsCount() < 4 && waited < 20) return;
        crewPlace = lastPlace + "3 0 3";
        Put(crew, crewPlace);
        went.Clear();
        phaseAt = now;
      }
      if (looks % 5 == 0) StavkaCoreSmoke.KeepAwake(enemy);
      StavkaHqDropsSmoke.Stay(last.group, lastPlace);
      StavkaHqDropsSmoke.Stay(crew.group, crewPlace);
      StavkaHqDropsSmoke.Stay(enemy, enemyPlace);
      looks++;
      if (looks < SET_OUT_SECONDS) return;
      Check(point.AreEnemiesPresent(), "enemy: the game sees the enemy in the control point");
      Check(!went.Contains(last) && !went.Contains(crew), "enemy: nobody leaves a base with an enemy in it", Went());
      array<AIAgent> theirs = {};
      enemy.GetAgents(theirs);
      foreach (AIAgent agent : theirs) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
      Enter("gone", now);
      return;
    }
    if (phase == "gone")
    {
      if (went.IsEmpty() && waited < FORGET_SECONDS) return;
      // Both, if the second one follows.
      if (idleAt == 0) idleAt = now;
      if (now - idleAt < SET_OUT_SECONDS) return;
      int left;
      if (went.Contains(last)) left++;
      if (went.Contains(crew)) left++;
      Check(left == 1, "gone: without the enemy one of the two goes and one stays in the control point", Math.Round(idleAt - phaseAt).ToString() + " s later; " + Went());
      failPlace = executor.Position(robbed);
      drops = 0;
      idleAt = 0;
      Enter("fail", now);
      return;
    }
    if (phase == "fail")
    {
      // Beside the place where it failed it only steps aside.
      if (Goes(robbed, second) && now - droppedAt >= ANSWER_SECONDS)
      {
        Put(robbed, failPlace);
        SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(robbed.group.FindComponent(SCR_AIGroupUtilityComponent));
        utility.OnMoveFailed(EMoveError.STUCK, null, true, robbed.waypoint.GetOrigin());
        robbed.group.CompleteWaypoint(robbed.waypoint);
        drops++;
        droppedAt = now;
        return;
      }
      if (robbed.waypoint) idleAt = 0;
      else if (idleAt == 0) idleAt = now;
      if (waited < FAIL_SECONDS + SET_OUT_SECONDS && (idleAt == 0 || now - idleAt < SET_OUT_SECONDS)) return;
      Check(drops > 1 && drops <= StavkaHqSquads.DROP_TRIES + 1 && robbed.phase == "idle" && !robbed.waypoint && now - idleAt >= SET_OUT_SECONDS,
        "fail: a squad whose moves fail waits where it stands", drops.ToString() + " failed moves, then no order for " + Math.Round(now - idleAt).ToString() + " s;" + Squads());
      Finish("complete");
    }
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (!unproven.IsEmpty()) status = "inconclusive";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-forward-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqForwardSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
