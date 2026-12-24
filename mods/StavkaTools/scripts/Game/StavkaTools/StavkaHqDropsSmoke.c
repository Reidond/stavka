// The run of what a squad on its way to a base does when its waypoint goes before
// it is there (StavkaHqSquads.c), enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqDrops 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about seventeen minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. The run makes its Seize tasks with the
// game's own call and the seat's own code recruits one squad. A failed move is
// SIMULATED: the squad's waypoint is completed with the call and the reason the
// game uses for one (SCR_AIProcessFailedMovementResult.c), and the squad is moved
// between two of them. Then
//   closer  five moves fail, each time 40 m closer to the base: the squad has not
//           failed and still goes there;
//   same    three moves fail at one place: each time the squad is sent to another
//           point of the seizing area, after a step aside; after the fourth it
//           leaves the task, and because no other is open, not for long;
//   other   the same with a second task open: the squad takes that one;
//   ahead   one soldier stands at the waypoint, the others far behind, and the
//           GAME completes the waypoint: the squad has arrived, and the others
//           follow;
//   gone    the one who had arrived is no longer there (SIMULATED: moved back to the
//           others) and the order is dropped: the squad goes on to the base;
//   stands  the same with the order still there, and nobody walks (SIMULATED: the
//           soldiers' AI is switched off): one new order, then it leaves the task;
//   pinned  an enemy squad stands between the squad and its base, and it gets no
//           further (SIMULATED: nobody can be hurt, and both are put back when
//           they leave their places): it fights, so it keeps its order;
//   removed the base the squad has arrived at is taken down (SIMULATED: the call
//           the game deletes a dismantled base with): the squad takes the other task.
// The result is $profile:stavka-hq-drops-smoke-result.json.
class StavkaHqDropsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float WALL_SECONDS = 28 * 60;
  static const float SQUAD_SECONDS = 90;
  static const float FAR_ENOUGH = 600;
  // Time for the tick that sees a waypoint gone and the one that gives another.
  static const float ANSWER_SECONDS = 4;
  static const int CLOSER_DROPS = 5;
  static const float CLOSER_METRES = 40;
  static const int SAME_DROPS = 3;
  static const float OTHER_POINT_METRES = 5;
  // It keeps the task while it steps aside, no longer than this.
  static const float STEP_ASIDE_SECONDS = 20;
  // A squad with nothing else to do has its task again within this.
  static const float BACK_SECONDS = 75;
  static const float BEHIND_METRES = 200;
  static const float AHEAD_SECONDS = 15;
  static const float FOLLOW_SECONDS = 180;
  // A squad that stands still has a new order after 120 s and leaves its task
  // after 120 s more.
  static const float PINNED_SECONDS = 270;
  static const float ORDERED_SECONDS = 135;
  static const float PLACE_METRES = 6;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  SCR_CampaignMilitaryBaseComponent home;
  string engine = "US";
  ref array<string> results = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | squad | closer | same | back | other | ahead | follow |
  // gone | stands | pinned | removed
  string phase = "settle";
  float phaseAt;
  SCR_CampaignMilitaryBaseComponent first;
  SCR_CampaignMilitaryBaseComponent second;
  string firstTask;
  string secondTask;
  StavkaHqSquad squad;
  int drops;
  float droppedAt;
  bool kept;
  string said;
  AIWaypoint standing;
  // The points the squad was sent to while it stood at one place.
  ref array<vector> points = {};
  // The squad that pins it, where both stand, and how often it was in sight.
  SCR_AIGroup enemy;
  vector place;
  vector enemyPlace;
  int looks;
  int seen;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqDrops", value) && value == "1";
  }

  void StavkaHqDropsSmoke()
  {
    string wanted;
    if (System.GetCLIParam("stavkaSmokeHqFaction", wanted) && wanted == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = false;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-drops-smoke";
    shared.missionId = "everon-hq-drops-smoke";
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
    if (condition) Print("[StavkaHqDropsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqDropsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    drops = 0;
    droppedAt = 0;
    kept = true;
    said = "";
    Print("[StavkaHqDropsSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ";" + Say(), LogLevel.NORMAL);
  }

  string Say()
  {
    if (!squad) return "";
    string line = " " + squad.id + " " + squad.phase + " " + squad.alive.ToString() + " at " + StavkaHqSquads.BaseLabel(squad.target);
    if (!squad.taskId.IsEmpty()) line += " for " + squad.taskId;
    return line + ";";
  }

  static vector At(SCR_CampaignMilitaryBaseComponent base)
  {
    return base.GetOwner().GetOrigin();
  }

  // The base nearest to the HQ, but far enough, that AI alone can take and that
  // is no control point.
  SCR_CampaignMilitaryBaseComponent Nearest(SCR_CampaignMilitaryBaseComponent but)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent best;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base == but || base.IsHQ() || base.IsControlPoint() || StavkaHqSquads.OwnerOf(base) == engine || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      float distance = vector.DistanceXZ(At(base), At(home));
      if (distance < FAR_ENOUGH) continue;
      if (!best || distance < vector.DistanceXZ(At(best), At(home))) best = base;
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
    first = Nearest(null);
    if (!first) return false;
    second = Nearest(first);
    return second != null;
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

  // The soldiers from index `from` on stand here, a metre apart.
  void Put(vector point, int from = 0)
  {
    foreach (int index, IEntity entity : squad.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member || index < from) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      vector ground = point + Vector(index, 0, 0);
      ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
      transform[3] = ground;
      member.Teleport(transform);
    }
  }

  // A place soldiers can walk from, this far from the base on the way to `from`.
  vector Toward(SCR_CampaignMilitaryBaseComponent base, vector from, float metres)
  {
    vector way = from - At(base);
    way[1] = 0;
    way.Normalize();
    vector asked = At(base) + way * metres;
    asked[1] = GetGame().GetWorld().GetSurfaceY(asked[0], asked[2]);
    string note;
    return StavkaHqSquads.NavPoint(squad.group, asked, "30 60 30", note);
  }

  // Dry ground on the way to the first base, and a place ahead of it in plain view
  // for the enemy squad. Near first: at 60 m neither squad saw the other.
  bool Field()
  {
    array<float> distances = {400, 500, 600, 300};
    array<float> aheads = {40, 30, 50, 60};
    foreach (float metres : distances)
    {
      for (int turn = 0; turn < 8; turn++)
      {
        vector way = StavkaHqConstruction.Rotate("0 0 1", turn * 45);
        place = Ground(At(first) + way * metres);
        if (!StavkaHqSquads.CanLeave(place)) continue;
        foreach (float ahead : aheads)
        {
          enemyPlace = Ground(At(first) + way * (metres - ahead));
          if (StavkaHqSquads.CanLeave(enemyPlace) && InView(place, enemyPlace)) return true;
        }
      }
    }
    return false;
  }

  static vector Ground(vector point)
  {
    point[1] = GetGame().GetWorld().GetSurfaceY(point[0], point[2]);
    return point;
  }

  static bool InView(vector from, vector to)
  {
    TraceParam trace = new TraceParam();
    trace.Flags = TraceFlags.WORLD | TraceFlags.ENTS;
    trace.Start = from + "0 1.5 0";
    trace.End = to + "0 1.5 0";
    return GetGame().GetWorld().TraceMove(trace, null) == 1;
  }

  // A squad of the other side there.
  void Pin()
  {
    string prefab = "{30ED11AA4F0D41E5}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et";
    if (engine == "USSR") prefab = "{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et";
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = enemyPlace;
    enemy = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(prefab), GetGame().GetWorld(), parameters));
    if (enemy) enemy.SpawnMembers();
  }

  // Nobody is hurt and nobody leaves their place.
  static void Stay(SCR_AIGroup group, vector where)
  {
    if (!group) return;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (int index, AIAgent agent : agents)
    {
      BaseGameEntity soldier = BaseGameEntity.Cast(agent.GetControlledEntity());
      if (!soldier) continue;
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(soldier.FindComponent(SCR_DamageManagerComponent));
      if (damage) damage.EnableDamageHandling(false);
      if (vector.DistanceXZ(soldier.GetOrigin(), where) <= PLACE_METRES) continue;
      vector transform[4];
      soldier.GetWorldTransform(transform);
      vector ground = where + Vector(index, 0, 0);
      ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
      transform[3] = ground;
      soldier.Teleport(transform);
    }
  }

  bool EnemyInSight()
  {
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(squad.group.FindComponent(SCR_AIGroupUtilityComponent));
    if (!utility || !utility.m_Perception) return false;
    foreach (SCR_AITargetInfo target : utility.m_Perception.m_aTargets)
    {
      if (target && target.m_eCategory == EAITargetInfoCategory.IDENTIFIED) return true;
    }
    return false;
  }

  // How many targets a group knows, how many of them it sees, and for each of its
  // soldiers the LOD, whether the AI is on, and the threat.
  static string Eyes(SCR_AIGroup group)
  {
    int known;
    int sees;
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(group.FindComponent(SCR_AIGroupUtilityComponent));
    if (utility && utility.m_Perception)
    {
      known = utility.m_Perception.m_aTargets.Count();
      foreach (SCR_AITargetInfo target : utility.m_Perception.m_aTargets) if (target && target.m_eCategory == EAITargetInfoCategory.IDENTIFIED) sees++;
    }
    string line = "knows " + known.ToString() + ", sees " + sees.ToString();
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      float threat = -1;
      SCR_AIUtilityComponent soldier = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (soldier && soldier.m_ThreatSystem) threat = Math.Round(soldier.m_ThreatSystem.GetThreatMeasureWithoutInjuryFactor() * 100) * 0.01;
      line += " [" + agent.GetLOD().ToString() + " " + agent.IsAIActivated().ToString() + " " + threat.ToString() + "]";
    }
    return line;
  }

  // What the game does with a squad whose move on foot failed.
  void Drop(float now)
  {
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(squad.group.FindComponent(SCR_AIGroupUtilityComponent));
    utility.OnMoveFailed(EMoveError.STUCK, null, true, squad.waypoint.GetOrigin());
    squad.group.CompleteWaypoint(squad.waypoint);
    drops++;
    droppedAt = now;
  }

  // On its way to the task with a waypoint of its own at the base, not one beside
  // the place where the last ended.
  bool Going(string taskId)
  {
    return squad.phase == "moving" && squad.taskId == taskId && squad.waypoint != null
      && vector.DistanceXZ(squad.waypoint.GetOrigin(), At(squad.target)) <= StavkaHqSquads.SeizeRadius(squad.target);
  }

  // It has the first task, but its next order not yet.
  bool Aside(float now)
  {
    return squad.phase == "moving" && squad.taskId == firstTask && droppedAt > 0 && now - droppedAt < STEP_ASIDE_SECONDS;
  }

  // The same start for every case and every version.
  void Send(string taskId, SCR_CampaignMilitaryBaseComponent base, float metres, float now)
  {
    squad.bannedTask = "";
    Put(Toward(base, executor.Position(squad), metres));
    executor.Seize(squad, taskId, now, false);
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
      if (Pick()) firstTask = MakeTask(hq, first);
      if (!Check(!firstTask.IsEmpty(), "the side has a live Seize task on a base that is no control point")) { Finish("no task"); return; }
      executor = StavkaHqSquads.ForFaction(engine);
      Enter("squad", now);
      return;
    }
    if (phase == "squad")
    {
      foreach (StavkaHqSquad recruited : executor.squads) if (recruited.alive >= StavkaHqSquads.SQUAD_SOLDIERS) squad = recruited;
      if (!squad)
      {
        if (waited > SQUAD_SECONDS) { Check(false, "the seat recruits a squad"); Finish("no squad"); }
        return;
      }
      executor.nextRecruit = float.MAX;
      Send(firstTask, first, 500, now);
      Enter("closer", now);
      return;
    }
    if (squad.alive < StavkaHqSquads.SQUAD_SOLDIERS && phase != "follow") { Check(false, "the squad lives through the run", Say()); Finish("squad lost"); return; }
    if (phase == "closer")
    {
      if (droppedAt == 0 && waited < ANSWER_SECONDS) return;
      if (droppedAt > 0 && now - droppedAt < ANSWER_SECONDS) return;
      if (!Going(firstTask) && Aside(now)) return;
      if (!Going(firstTask) && kept) { kept = false; said = "after drop " + drops.ToString() + ":" + Say(); }
      if (kept && drops < CLOSER_DROPS)
      {
        Put(Toward(first, executor.Position(squad), 500 - CLOSER_METRES * (drops + 1)));
        Drop(now);
        return;
      }
      Check(kept, "closer: a squad whose moves fail but that gets closer each time still goes to its base", drops.ToString() + " failed moves, 40 m apart; " + said);
      Send(firstTask, first, 400, now);
      Enter("same", now);
      return;
    }
    if (phase == "same" || phase == "other")
    {
      if (droppedAt == 0 && waited < ANSWER_SECONDS) return;
      if (droppedAt > 0 && now - droppedAt < ANSWER_SECONDS) return;
      if (drops == 0) points.Clear();
      bool going = Going(firstTask);
      if (!going && Aside(now)) return;
      if (going) points.Insert(squad.waypoint.GetOrigin());
      if (going && drops <= SAME_DROPS)
      {
        Put(Toward(first, executor.Position(squad), 400));
        Drop(now);
        return;
      }
      string places;
      bool apart = true;
      foreach (int i, vector point : points)
      {
        places += " " + Math.Round(vector.DistanceXZ(point, At(first))).ToString() + " m";
        for (int j = 0; j < i; j++) if (vector.DistanceXZ(point, points[j]) < OTHER_POINT_METRES) apart = false;
      }
      if (phase == "same")
      {
        Check(points.Count() == SAME_DROPS + 1 && apart, "same: a squad whose moves fail at one place is sent to three other points first", points.Count().ToString() + " points, from the base:" + places);
        Check(!going && drops == points.Count(), "same: then it leaves the task", drops.ToString() + " failed moves;" + Say());
        Enter("back", now);
        return;
      }
      Check(!going && Going(secondTask), "other: a squad that gave up takes the other open task", drops.ToString() + " failed moves;" + Say());
      Send(secondTask, second, BEHIND_METRES, now);
      Enter("ahead", now);
      return;
    }
    if (phase == "back")
    {
      if (!Going(firstTask) && waited < BACK_SECONDS) return;
      Check(Going(firstTask), "same: with no other task open it goes there again within " + BACK_SECONDS.ToString() + " s", "after " + Math.Round(waited).ToString() + " s;" + Say());
      secondTask = MakeTask(hq, second);
      if (!Check(!secondTask.IsEmpty(), "the side has a second live Seize task")) { Finish("no second task"); return; }
      Send(firstTask, first, 400, now);
      Enter("other", now);
      return;
    }
    if (phase == "ahead")
    {
      if (waited < ANSWER_SECONDS) return;
      if (drops == 0)
      {
        // The last one, so that the squad's place is that of the others.
        if (!Going(secondTask)) { Check(false, "ahead: the squad is on its way to the second base", Say()); Finish("not set up"); return; }
        Put(squad.waypoint.GetOrigin(), StavkaHqSquads.SQUAD_SOLDIERS - 1);
        drops = 1;
        droppedAt = now;
        return;
      }
      if (squad.phase != "holding" && now - droppedAt < AHEAD_SECONDS) return;
      Check(squad.phase == "holding" && squad.target == second && squad.waypoint != null, "ahead: when the game completes the waypoint for one soldier who is there, the squad has arrived",
        Math.Round(now - droppedAt).ToString() + " s later, the others " + Math.Round(vector.DistanceXZ(executor.Position(squad), At(second))).ToString() + " m away;" + Say());
      Enter("follow", now);
      return;
    }
    if (phase == "follow")
    {
      int there;
      foreach (IEntity member : squad.members) if (StavkaHqSquads.Alive(member) && vector.DistanceXZ(member.GetOrigin(), At(second)) <= StavkaHqSquads.SeizeRadius(second)) there++;
      if (there < squad.alive && waited < FOLLOW_SECONDS) return;
      Check(there >= StavkaHqSquads.SQUAD_SOLDIERS, "ahead: the others follow into the seizing area", there.ToString() + " of " + squad.alive.ToString() + " after " + Math.Round(waited).ToString() + " s;" + Say());
      Send(firstTask, first, BEHIND_METRES, now);
      Enter("gone", now);
      return;
    }
    if (phase == "gone" || phase == "stands" || phase == "removed")
    {
      if (waited < ANSWER_SECONDS) return;
      if (drops == 0)
      {
        if (!Going(firstTask)) { Check(false, phase + ": the squad is on its way to the first base", Say()); Finish("not set up"); return; }
        Put(squad.waypoint.GetOrigin(), StavkaHqSquads.SQUAD_SOLDIERS - 1);
        drops = 1;
        droppedAt = now;
        return;
      }
      if (drops == 1)
      {
        if (squad.phase != "holding" && now - droppedAt < AHEAD_SECONDS) return;
        if (!Check(squad.phase == "holding" && squad.target == first && squad.waypoint != null, phase + ": the squad has arrived with one soldier", Say())) { Finish("not set up"); return; }
        standing = squad.waypoint;
        if (phase == "removed")
        {
          Print("[StavkaHqDropsSmoke] SIMULATED: " + StavkaHqSquads.BaseLabel(first) + " is taken down.", LogLevel.NORMAL);
          RplComponent.DeleteRplEntity(first.GetOwner(), false);
          drops = 2;
          droppedAt = now;
          return;
        }
        Put(executor.Position(squad));
        if (phase == "gone") squad.group.CompleteWaypoint(squad.waypoint);
        else { executor.StavkaMaySleep(true); StavkaHqLapseSmoke.Freeze(squad, true); }
        Print("[StavkaHqDropsSmoke] SIMULATED: the one who had arrived is back with the others, " + Math.Round(vector.DistanceXZ(executor.Position(squad), At(first))).ToString() + " m from the base.", LogLevel.NORMAL);
        drops = 2;
        droppedAt = now;
        return;
      }
      float since = now - droppedAt;
      string after = "after " + Math.Round(since).ToString() + " s;" + Say();
      if (phase == "gone")
      {
        if (!Going(firstTask) && since < STEP_ASIDE_SECONDS + ANSWER_SECONDS) return;
        Check(Going(firstTask), "gone: a squad with nobody at the base any more and no order goes on to it", after);
        Send(firstTask, first, 400, now);
        Enter("stands", now);
        return;
      }
      if (phase == "removed")
      {
        if (!Going(secondTask) && since < ANSWER_SECONDS + ANSWER_SECONDS) return;
        Check(!first && Going(secondTask), "removed: a squad whose base is gone takes the other open task", after);
        Finish("complete");
        return;
      }
      if (drops == 2)
      {
        if (since < ORDERED_SECONDS) return;
        Check(squad.phase == "moving" && squad.taskId == firstTask && squad.waypoint != null && squad.waypoint != standing, "stands: one that stands still outside the base it had arrived at has a new order after 120 s", after);
        drops = 3;
        return;
      }
      if (since < PINNED_SECONDS) return;
      Check(squad.taskId != firstTask, "stands: then it leaves the task, so another squad may have it", after);
      StavkaHqLapseSmoke.Freeze(squad, false);
      executor.StavkaMaySleep(false);
      if (!Check(Field(), "there is open ground near the first base")) { Finish("no open ground"); return; }
      squad.bannedTask = "";
      Put(place);
      executor.Seize(squad, firstTask, now, false);
      Pin();
      Enter("pinned", now);
      return;
    }
    if (!enemy) { Check(false, "pinned: the enemy squad is there"); Finish("no enemy"); return; }
    if (looks == 0) StavkaCoreSmoke.KeepAwake(enemy);
    Stay(squad.group, place);
    Stay(enemy, enemyPlace);
    if (looks % 30 == 0) Print("[StavkaHqDropsSmoke] pinned: " + Eyes(squad.group) + "; the enemy: " + Eyes(enemy), LogLevel.NORMAL);
    looks++;
    if (EnemyInSight()) seen++;
    if (waited < PINNED_SECONDS && squad.taskId == firstTask) return;
    Check(seen * 2 > looks, "pinned: the squad has an enemy in sight", "in " + seen.ToString() + " of " + looks.ToString() + " looks, " + Math.Round(vector.DistanceXZ(place, enemyPlace)).ToString() + " m away");
    Check(squad.phase == "moving" && squad.taskId == firstTask, "pinned: a squad that fights where it stands keeps its task", "after " + Math.Round(waited).ToString() + " s;" + Say());
    SCR_EntityHelper.DeleteEntityAndChildren(enemy);
    // The second base may have been taken meanwhile; then any other will do.
    if (!executor.LiveTask(secondTask))
    {
      second = Nearest(first);
      if (second) secondTask = MakeTask(hq, second);
    }
    Send(firstTask, first, BEHIND_METRES, now);
    Enter("removed", now);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-drops-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqDropsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
