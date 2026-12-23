// The run of the HQ seat's squads far from every player (StavkaHqSquads.
// StayAwake), enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqAwake 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about seven minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. One of the engine's own observers stands
// 4 km or more from every squad (StavkaEye.c), as a player there would. The
// Seize tasks are the game's own, on the bases nearest the HQ, and the seat's own
// code recruits and sends. FORCED here: supplies, daylight, where a squad and its
// enemy meet, which base a squad holds, the takeover of the seat (an id no player
// has), and the last step of a capture, which is the game's own call. The enemy
// is a squad of the other side that the run keeps awake.
// The result is $profile:stavka-hq-awake-smoke-result.json.
class StavkaHqAwakeSmoke
{
  static const ResourceName US_TEAM = "{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et";
  static const ResourceName USSR_TEAM = "{30ED11AA4F0D41E5}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et";
  static const ResourceName ATTACK = "{B3E7B8DC2BAB8ACC}Prefabs/AI/Waypoints/AIWaypoint_SearchAndDestroy.et";
  static const int FAKE_PLAYER_ID = 4246;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  // Four recruitments, one every 15 s, and the soldiers of the last.
  static const float RECRUIT_SECONDS = 150;
  static const int SQUADS = 4;
  // A squad walks 3 m/s once it has formed up.
  static const float WALK_SECONDS = 30;
  static const float WALK_METRES = 25;
  // They see each other when they are about 30 m apart.
  static const float FIGHT_SECONDS = 90;
  static const float HOLD_SECONDS = 20;
  static const float CHANGE_SECONDS = 15;
  static const float SWITCH_SECONDS = 10;
  static const float RELEASED_SECONDS = 10;
  static const float WALL_SECONDS = 20 * 60;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref StavkaEye eye = new StavkaEye();
  StavkaHqSquads executor;
  SCR_CampaignMilitaryBaseComponent home;
  ref array<SCR_CampaignMilitaryBaseComponent> targets = {};
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | recruit | walk | enemy | fight | hold | changed |
  // switch | left | taken | back | stopped
  string phase = "settle";
  float phaseAt;
  ref map<StavkaHqSquad, vector> from = new map<StavkaHqSquad, vector>();
  ref array<StavkaHqSquad> used = {};
  // The squad under test, what it does, its soldiers and its enemy.
  StavkaHqSquad squad;
  string work;
  ref array<IEntity> soldiers = {};
  SCR_AIGroup enemy;
  vector enemyAt;
  vector squadAt;
  vector post;
  // Rounds fired, by what left the magazines: the game raises its event for a
  // shot only for players. Of each soldier, the muzzle in use and its rounds.
  int ownShots;
  int enemyShots;
  ref map<IEntity, BaseMuzzleComponent> muzzles = new map<IEntity, BaseMuzzleComponent>();
  ref map<IEntity, int> rounds = new map<IEntity, int>();
  AIAgent leaver;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqAwake", value) && value == "1";
  }

  void StavkaHqAwakeSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-awake-smoke";
    shared.missionId = "everon-hq-awake-smoke";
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
    if (condition) Print("[StavkaHqAwakeSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqAwakeSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqAwakeSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqAwakeSmoke] " + Math.Round(now).ToString() + " s: phase " + next + "; " + eye.Text(), LogLevel.NORMAL);
  }

  // ---------------------------------------------------------------- the world

  // The three bases nearest the HQ, not next to it, that AI alone can take.
  void Pick()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent own : bases)
    {
      if (own.IsHQ() && StavkaHqSquads.OwnerOf(own) == engine) home = own;
    }
    while (home && targets.Count() < 3)
    {
      SCR_CampaignMilitaryBaseComponent best;
      foreach (SCR_CampaignMilitaryBaseComponent base : bases)
      {
        if (base.IsHQ() || StavkaHqSquads.OwnerOf(base) == engine || StavkaHqSquads.CaptureVerdict(base) != "can_capture" || targets.Contains(base)) continue;
        if (StavkaHqLimitsSmoke.Distance(base, home) < StavkaHqLimitsSmoke.FAR_ENOUGH) continue;
        if (!best || StavkaHqLimitsSmoke.Distance(base, home) < StavkaHqLimitsSmoke.Distance(best, home)) best = base;
      }
      if (!best) return;
      targets.Insert(best);
    }
  }

  // A live Seize task of the side on the base, by the game's own call, handed
  // to the squads as a selection's is.
  bool MakeTask(StavkaHq hq, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, base, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, base.GetCallsign());
    if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), own, base)) return false;
    StavkaHq.GetOnTaskMade().Invoke(engine, taskId, base);
    return true;
  }

  static vector Ground(vector at)
  {
    at[1] = GetGame().GetWorld().GetSurfaceY(at[0], at[2]);
    return at;
  }

  // Dry, and nothing but grass and soldiers between two men who stand there.
  static bool Sees(vector a, vector b)
  {
    if (a[1] < 3 || b[1] < 3) return false;
    TraceParam trace = new TraceParam();
    trace.Flags = TraceFlags.WORLD | TraceFlags.ENTS;
    trace.Start = a + "0 1.5 0";
    trace.End = b + "0 1.5 0";
    return GetGame().GetWorld().TraceMove(trace, StavkaHqConstruction.Blocking) >= 1;
  }

  // A place 30 to 45 m from `at` that sees it, as straight toward `goal` as can be.
  static bool Opposite(vector at, vector goal, out vector place)
  {
    float ahead = Math.Atan2(goal[0] - at[0], goal[2] - at[2]);
    for (int metres = 45; metres >= 30; metres -= 5)
    {
      for (int turn = 0; turn < 24; turn++)
      {
        // 0, 15, -15, 30, -30 and so on to 180 degrees.
        int step = (turn + 1) / 2;
        float angle = step * 15 * Math.DEG2RAD;
        if (turn % 2 == 0) angle = -angle;
        angle += ahead;
        vector asked = Ground(at + Vector(Math.Sin(angle) * metres, 0, Math.Cos(angle) * metres));
        if (!Sees(at, asked) || !SCR_WorldTools.FindEmptyTerrainPosition(place, asked, 4, 1.5, 2)) continue;
        place = Ground(place);
        if (Sees(at, place)) return true;
      }
    }
    return false;
  }

  static void Place(StavkaHqSquad who, vector at)
  {
    foreach (int index, IEntity entity : who.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      transform[3] = Ground(at + Vector(index * 1.5, 0, 0)) + "0 0.2 0";
      member.Teleport(transform);
    }
  }

  // ---------------------------------------------------------------- the squads

  // Another squad of four on its way.
  StavkaHqSquad Next()
  {
    foreach (StavkaHqSquad next : executor.squads)
    {
      if (next.phase != "moving" || next.alive != 4 || used.Contains(next)) continue;
      used.Insert(next);
      soldiers.Copy(next.members);
      return next;
    }
    return null;
  }

  static int Living(notnull array<IEntity> bodies)
  {
    int count;
    foreach (IEntity body : bodies) if (StavkaHqSquads.Alive(body)) count++;
    return count;
  }

  static array<AIAgent> Agents(SCR_AIGroup group)
  {
    array<AIAgent> agents = {};
    if (group) group.GetAgents(agents);
    return agents;
  }

  // Of the seat's soldiers in a group now: all, those switched off, and those
  // whose LOD is pinned.
  void Count(out int all, out int off, out int pinned)
  {
    foreach (StavkaHqSquad one : executor.squads)
    {
      foreach (AIAgent agent : Agents(one.group))
      {
        if (!agent || !StavkaHqSquads.Alive(agent.GetControlledEntity())) continue;
        all++;
        if (StavkaEye.Off(agent)) off++;
        if (agent.GetPermanentLOD() != -1) pinned++;
      }
    }
  }

  // The squad stands at the base as one that took it: no task, no waypoint.
  void Garrison(SCR_CampaignMilitaryBaseComponent base, vector at, float now)
  {
    base.SetFaction(bridge.hq.OwnFaction());
    executor.ClearOwn(squad);
    squad.phase = "holding";
    squad.target = base;
    squad.taskId = "";
    squad.heldSince = now;
    Place(squad, at);
  }

  // A place within 40 m of the base's middle, with room for an enemy in sight.
  bool Post(SCR_CampaignMilitaryBaseComponent base, out vector at)
  {
    vector middle = base.GetOwner().GetOrigin();
    for (int metres = 0; metres <= 40; metres += 10)
    {
      for (int turn = 0; turn < 8; turn++)
      {
        if (metres == 0 && turn > 0) break;
        float angle = turn * 45 * Math.DEG2RAD;
        vector asked = Ground(middle + Vector(Math.Sin(angle) * metres, 0, Math.Cos(angle) * metres));
        if (!SCR_WorldTools.FindEmptyTerrainPosition(at, asked, 5, 3, 2)) continue;
        at = Ground(at);
        if (Opposite(at, home.GetOwner().GetOrigin(), enemyAt)) return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- the enemy

  // How many rounds the group fired since the last look, twice a second.
  int Fired(SCR_AIGroup group)
  {
    int fired;
    foreach (AIAgent agent : Agents(group))
    {
      IEntity body;
      if (agent) body = agent.GetControlledEntity();
      if (!body) continue;
      BaseWeaponManagerComponent weapons = BaseWeaponManagerComponent.Cast(body.FindComponent(BaseWeaponManagerComponent));
      if (!weapons || !weapons.GetCurrentWeapon() || !weapons.GetCurrentWeapon().GetCurrentMuzzle()) continue;
      BaseMuzzleComponent muzzle = weapons.GetCurrentWeapon().GetCurrentMuzzle();
      int left = muzzle.GetAmmoCount();
      if (muzzles.Get(body) == muzzle && left < rounds.Get(body)) fired += rounds.Get(body) - left;
      muzzles.Set(body, muzzle);
      rounds.Set(body, left);
    }
    return fired;
  }

  int Enemies()
  {
    int count;
    foreach (AIAgent agent : Agents(enemy)) if (agent && StavkaHqSquads.Alive(agent.GetControlledEntity())) count++;
    return count;
  }

  void KeepEnemyAwake()
  {
    foreach (AIAgent agent : Agents(enemy))
    {
      if (!agent) continue;
      agent.SetPermanentLOD(0);
      agent.ActivateAI();
    }
  }

  // The enemy walks to where the squad stands.
  void Attack()
  {
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = squadAt;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(Resource.Load(ATTACK), GetGame().GetWorld(), parameters));
    if (waypoint) enemy.AddWaypoint(waypoint);
  }

  // The enemy stands up first; the squad comes when it is complete.
  bool Call(string what, vector at, vector goal, float now)
  {
    work = what;
    squadAt = at;
    if (!Opposite(at, goal, enemyAt)) return false;
    ResourceName team = USSR_TEAM;
    if (engine == "USSR") team = US_TEAM;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = enemyAt;
    enemy = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(team), GetGame().GetWorld(), parameters));
    if (!enemy) return false;
    ownShots = 0;
    enemyShots = 0;
    Enter("enemy", now);
    return true;
  }

  // An open place on the squad's way or beside it, with room for an enemy in sight.
  bool Meet(float now)
  {
    vector goal = squad.target.GetOwner().GetOrigin();
    vector start = home.GetOwner().GetOrigin();
    vector way = goal - start;
    way[1] = 0;
    vector side = Vector(way[2], 0, -way[0]);
    side.Normalize();
    for (int turn = 0; turn < 5; turn++)
    {
      // 0, 60, -60, 120 and -120 m to the side.
      float metres = (turn + 1) / 2 * 60;
      if (turn % 2 == 0) metres = -metres;
      for (float part = 0.4; part < 0.85; part += 0.02)
      {
        vector at = Ground(start + way * part + side * metres);
        vector clear;
        if (at[1] < 3 || !SCR_WorldTools.FindEmptyTerrainPosition(clear, at, 20, 3, 2)) continue;
        if (Call("marches", Ground(clear), goal, now)) return true;
      }
    }
    return false;
  }

  void Fought()
  {
    string label = "a squad that " + work + " shoots back at an enemy";
    string detail = squad.id + " " + squad.phase + " fired " + ownShots.ToString() + " and has " + Living(soldiers).ToString() + " of " + soldiers.Count().ToString();
    detail += "; the enemy fired " + enemyShots.ToString() + " and has " + Enemies().ToString() + " of 4, " + Math.Round(vector.DistanceXZ(squadAt, enemyAt)).ToString() + " m off";
    if (ownShots + enemyShots == 0) Unproven(label, detail);
    else Check(ownShots > 0, label, detail);
    if (enemy)
    {
      foreach (AIAgent agent : Agents(enemy)) if (agent && agent.GetControlledEntity()) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
      if (enemy) SCR_EntityHelper.DeleteEntityAndChildren(enemy);
    }
    enemy = null;
  }

  // ---------------------------------------------------------------- the run

  void SetCommander(int playerId)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    handler.SetFactionCommander(bridge.hq.OwnFaction(), playerId);
    Print("[StavkaHqAwakeSmoke] FORCED: the " + engine + " commander is #" + playerId.ToString() + ".", LogLevel.WARNING);
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (bridge) bridge.Update(timeSlice);
    float now = StavkaHqSquads.Now();
    if (startedAt < 0)
    {
      startedAt = now;
      phaseAt = now;
      lastStep = now;
    }
    if (phase != "settle") eye.Update();
    if (now - lastStep < 0.5) return;
    lastStep = now;
    if (!bridge || !bridge.hq) { Finish("no seat"); return; }
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", "phase " + phase); Finish("wall"); return; }
    if (home) home.SetSupplies(home.GetSuppliesMax());
    Step(bridge.hq, now, now - phaseAt);
  }

  void Step(StavkaHq hq, float now, float waited)
  {
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      wire.mode = "llm";
      ChimeraWorld.CastFrom(GetGame().GetWorld()).GetTimeAndWeatherManager().SetTimeOfTheDay(10, true);
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (waited < CONTROL_SECONDS) return;
        Check(false, "a tick reply in mode llm puts Stavka in control of the seat");
        Finish("no control");
        return;
      }
      Pick();
      if (!Check(targets.Count() == 3 && MakeTask(hq, targets[0]) && MakeTask(hq, targets[1]) && MakeTask(hq, targets[2]), "the side has three live Seize tasks AI squads can work"))
      {
        Finish("no tasks");
        return;
      }
      executor = StavkaHqSquads.ForFaction(engine);
      Enter("recruit", now);
      return;
    }
    if (phase == "recruit")
    {
      from.Clear();
      foreach (StavkaHqSquad ready : executor.squads)
      {
        if (ready.phase == "moving" && ready.alive == 4 && now - ready.recruitedAt > 15) from.Set(ready, executor.Position(ready));
      }
      if (from.Count() < SQUADS && waited < RECRUIT_SECONDS) return;
      if (!Check(from.Count() >= SQUADS, "the seat recruits " + SQUADS.ToString() + " squads and sends them", from.Count().ToString() + " of " + executor.recruits.ToString()))
      {
        Finish("no squads");
        return;
      }
      Enter("walk", now);
      return;
    }
    if (phase == "walk")
    {
      if (waited < WALK_SECONDS) return;
      string walked;
      bool all = true;
      foreach (StavkaHqSquad walker, vector start : from)
      {
        float metres = vector.DistanceXZ(start, executor.Position(walker));
        walked += " " + walker.id + " " + Math.Round(metres).ToString() + " m;";
        if (metres < WALK_METRES && walker.phase == "moving") all = false;
      }
      Check(all, "with the nearest player 4 km away the squads walk to their tasks", "in " + WALK_SECONDS.ToString() + " s" + walked);
      squad = Next();
      if (squad && Meet(now)) return;
      Unproven("a squad that marches shoots back at an enemy", "no squad, or no open place on its way");
      Guard(now);
      return;
    }
    if (phase == "enemy")
    {
      KeepEnemyAwake();
      if (Enemies() < 4 && waited < 20) return;
      Place(squad, squadAt);
      Attack();
      Enter("fight", now);
      return;
    }
    if (phase == "fight")
    {
      KeepEnemyAwake();
      ownShots += Fired(squad.group);
      enemyShots += Fired(enemy);
      bool both = ownShots > 0 && enemyShots > 0 && waited > 30;
      if (waited < FIGHT_SECONDS && Living(soldiers) > 0 && Enemies() > 0 && !both) return;
      Fought();
      if (work == "marches") Guard(now);
      else Change(now);
      return;
    }
    if (phase == "hold")
    {
      if (waited < HOLD_SECONDS) return;
      if (work == "guards")
      {
        if (Call("holds a base", post, home.GetOwner().GetOrigin(), now)) return;
        Unproven("a squad that holds a base shoots back at an enemy", "no place in sight of it");
        Change(now);
        return;
      }
      // The last step of a capture by the other side, as the game takes it.
      soldiers.Copy(squad.members);
      StavkaHqSquads.Seizing(squad.target).StavkaCaptured(OtherSide());
      Print("[StavkaHqAwakeSmoke] FORCED: " + StavkaHqSquads.BaseLabel(squad.target) + " is captured by " + StavkaHqSquads.OwnerOf(squad.target) + ".", LogLevel.WARNING);
      Enter("changed", now);
      return;
    }
    if (phase == "changed")
    {
      if (waited < CHANGE_SECONDS) return;
      Check(Living(soldiers) == soldiers.Count() && soldiers.Count() > 0, "the game does not delete a garrison when its base changes hands", Living(soldiers).ToString() + " of " + soldiers.Count().ToString() + " soldiers of " + squad.id + " are left");
      squad = Next();
      if (!squad)
      {
        Unproven("a delivery that lets go of a squad does not put it to sleep", "no squad");
        Take(now);
        return;
      }
      StavkaHqLogistics.StavkaTakeAndLetGo(squad.group);
      Enter("switch", now);
      return;
    }
    if (phase == "switch")
    {
      if (waited < SWITCH_SECONDS) return;
      int asleep;
      foreach (AIAgent agent : Agents(squad.group)) if (agent && StavkaEye.Off(agent)) asleep++;
      Check(asleep == 0 && squad.alive > 0, "a delivery that lets go of a squad does not put it to sleep", asleep.ToString() + " of " + squad.alive.ToString() + " switched off");
      // A soldier who leaves the squad is no longer the seat's.
      foreach (AIAgent other : Agents(squad.group)) if (other && other != squad.group.GetLeaderAgent()) leaver = other;
      if (leaver) squad.group.RemoveAgent(leaver);
      Enter("left", now);
      return;
    }
    if (phase == "left")
    {
      if (waited < 3) return;
      if (leaver) Check(leaver.GetPermanentLOD() == -1, "a soldier who leaves the squad gets their own LOD back", "pinned at " + leaver.GetPermanentLOD().ToString());
      else Unproven("a soldier who leaves the squad gets their own LOD back", "nobody left it");
      Take(now);
      return;
    }
    int soldiersNow, off, pinned;
    Count(soldiersNow, off, pinned);
    string counts = off.ToString() + " of " + soldiersNow.ToString() + " switched off, " + pinned.ToString() + " pinned";
    if (phase == "taken")
    {
      if (waited < RELEASED_SECONDS) return;
      Check(soldiersNow > 0 && pinned == 0, "when a player takes the seat its squads are the engine's again", counts);
      SetCommander(SCR_Faction.AI_COMMANDER_ID);
      Enter("back", now);
      return;
    }
    if (phase == "back")
    {
      if (waited < SWITCH_SECONDS) return;
      Check(soldiersNow > 0 && off == 0 && hq.InControl(), "when the player gives the seat back its squads wake up", counts);
      bridge.Stop();
      Enter("stopped", now);
      return;
    }
    if (phase == "stopped")
    {
      if (waited < RELEASED_SECONDS) return;
      Check(executor.stopped && soldiersNow > 0 && pinned == 0, "when Stavka stops, its squads are the engine's again", counts);
      Check(eye.longest <= StavkaEye.AWAKE_SECONDS && eye.seen.Count() >= SQUADS * 4, "no soldier is switched off while the seat has the squad", eye.Text());
      Check(eye.nearest > 2000, "the observer is far from every squad all the time", Math.Round(eye.nearest).ToString() + " m");
      Finish("complete");
    }
  }

  SCR_CampaignFaction OtherSide()
  {
    string other = "USSR";
    if (engine == "USSR") other = "US";
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(other));
  }

  void Guard(float now)
  {
    work = "guards";
    squad = Next();
    if (!squad)
    {
      Unproven("a squad that holds a base shoots back at an enemy", "no squad");
      Change(now);
      return;
    }
    SCR_CampaignMilitaryBaseComponent base = targets[0];
    if (!Post(base, post))
    {
      base = targets[2];
      if (!Post(base, post)) post = base.GetOwner().GetOrigin();
    }
    Garrison(base, post, now);
    Enter("hold", now);
  }

  void Change(float now)
  {
    work = "loses the base";
    squad = Next();
    if (!squad)
    {
      Unproven("the game does not delete a garrison when its base changes hands", "no squad");
      Take(now);
      return;
    }
    vector at;
    if (!SCR_WorldTools.FindEmptyTerrainPosition(at, targets[1].GetOwner().GetOrigin(), 30, 3, 2)) at = targets[1].GetOwner().GetOrigin();
    Garrison(targets[1], at, now);
    Enter("hold", now);
  }

  void Take(float now)
  {
    SetCommander(FAKE_PLAYER_ID);
    Enter("taken", now);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-awake-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqAwakeSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

modded class SCR_CampaignSeizingComponent
{
  // What the game does when a side's seizing timer has run out.
  void StavkaCaptured(notnull SCR_CampaignFaction side)
  {
    RpcDo_OnCaptureFinish(GetGame().GetFactionManager().GetFactionIndex(side));
  }
}
