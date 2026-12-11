// Who the commander fights in release 0.1. Conflict on Arland has an enemy of
// its own, the FIA's ambient patrols: every campaign base carries two patrol
// spawn points (Prefabs/Systems/MilitaryBase/ConflictMilitaryBase.et, children
// of Prefabs/Systems/AmbientPatrol/AmbientPatrolSpawnpoint_FIA.et with
// SCR_AmbientPatrolSpawnPointComponent, m_eGroupType FIRETEAM), and the world
// places more between the bases, 87 in all. Two things keep them asleep on a
// server that plays the world with no mission header and no player:
//
// 1. The game flag. SCR_AmbientPatrolSystem.OnUpdatePoint
//    (scripts/Game/Systems/SCR_AmbientPatrolSystem.c) disables the system on
//    its first update unless EGameFlags.SpawnAI is set. The flag comes from the
//    mission header (SCR_MissionHeader.m_eDefaultGameFlags, read in
//    ArmaReforgerScripted.OnMissionSet; Missions/23_Campaign_Arland.conf sets
//    6, SpawnVehicles and SpawnAI). A server started with `-server <world>`
//    has no header, so its flags are 0.
// 2. The observer. The system creates a patrol's group only when
//    ObserversSystem.HasObserverWithinRangeSq() finds an observer near the
//    spawn point, and the group keeps its members in the world only while
//    ChimeraAIGroup.HasObserverInRange() holds (SCR_AIGroup.LifecycleTick,
//    SCR_EAIGroupLifecyclePolicy.ProximityDriven). Observers are cameras and
//    connected players; a dedicated server with no player has neither.
//
// The engine has a door for each. While the bridge runs, the authority sets
// the flag the Conflict header would have set and lets the system run again,
// and keeps one temporary observer (ObserversSystem.InsertObserverSP, a point
// owned by a key) on every squad the commander controls, removed when the
// squad is gone. Nothing else is touched: which patrols exist, their faction,
// strength and waypoints, the spawn and despawn distances, the active-AI
// budget (ambient patrols are SCR_EAISpawnImportance.LOW and stop appearing
// at half the server's limit), and what a patrol does when its base falls
// (SCR_CampaignMilitaryBaseComponent sends live remnants to retake it and
// retires the rest) are the engine's own.
//
// Off unless the bridge creates this object in this game process, and off
// with the profile's `opposition: false`. Stop() removes the observers and
// puts the flag back: a server that only loads the addon plays as before.
class StavkaOpposition
{
  // "STA" and a slot number: the keys of the observers this object owns.
  static const int KEY_BASE = 1398030336;
  // A patrol this close to a campaign base belongs to it
  // (SCR_CampaignMilitaryBaseManager.PARENT_BASE_DISTANCE_THRESHOLD).
  static const float BASE_REACH = 300;

  bool announced;
  // Whether this object set EGameFlags.SpawnAI, so Stop() clears only its own.
  bool flagSet;
  int issued;
  ref map<string, int> keys = new map<string, int>();
  ref array<int> freeKeys = {};
  // Every patrol the engine has put in the world, with its last strength,
  // so each appearance and each loss is logged once. Counts only.
  ref map<SCR_AmbientPatrolSpawnPointComponent, int> strength = new map<SCR_AmbientPatrolSpawnPointComponent, int>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, int> peak = new map<SCR_AmbientPatrolSpawnPointComponent, int>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, ref array<IEntity>> members = new map<SCR_AmbientPatrolSpawnPointComponent, ref array<IEntity>>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, int> pending = new map<SCR_AmbientPatrolSpawnPointComponent, int>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, float> pendingAt = new map<SCR_AmbientPatrolSpawnPointComponent, float>();
  ref map<string, bool> underFire = new map<string, bool>();
  int patrolsSeen;
  int enemiesSeen;
  int enemiesLost;

  // "contact-" and the entity's id as plain hexadecimal digits. The engine
  // prints an entity id as "0x6000000000001234 {}"; a wire id has no spaces.
  static string ContactId(IEntity entity)
  {
    string raw = entity.GetID().ToString();
    string digits = raw;
    digits.Replace("0x", "");
    digits.Replace("{", "");
    digits.Replace("}", "");
    digits.Replace(" ", "");
    if (digits.IsEmpty()) return "contact-" + raw;
    return "contact-" + digits;
  }

  static string ContactType(BaseTarget target)
  {
    EAIUnitType unit = target.GetUnitType();
    if (unit == EAIUnitType.UnitType_Infantry) return "infantry";
    if (unit == EAIUnitType.UnitType_VehicleUnarmored || unit == EAIUnitType.UnitType_VehicleMedium || unit == EAIUnitType.UnitType_VehicleHeavy) return "vehicle";
    return "unknown";
  }

  static ObserversSystem Observers()
  {
    ChimeraWorld world = GetGame().GetWorld();
    if (!world) return null;
    return ObserversSystem.Cast(world.FindSystem(ObserversSystem));
  }

  // Patrol spawn points the engine has registered, and how many of them have
  // a group in the world.
  static int PatrolPoints(out int spawned)
  {
    spawned = 0;
    SCR_AmbientPatrolSystem system = SCR_AmbientPatrolSystem.GetInstance();
    if (!system) return 0;
    array<SCR_AmbientPatrolSpawnPointComponent> patrols = {};
    system.GetPatrols(patrols);
    foreach (SCR_AmbientPatrolSpawnPointComponent patrol : patrols)
    {
      if (patrol && patrol.GetSpawnedGroup()) spawned++;
    }
    return patrols.Count();
  }

  int TakeKey()
  {
    if (freeKeys.Count() > 0)
    {
      int reused = freeKeys[freeKeys.Count() - 1];
      freeKeys.Remove(freeKeys.Count() - 1);
      return reused;
    }
    issued++;
    return KEY_BASE + issued;
  }

  // Once a second, with the registry just refreshed.
  void Refresh(StavkaGroups registry)
  {
    if (!Replication.IsServer() || !registry) return;
    if (!SCR_GameModeCampaign.Cast(GetGame().GetGameMode())) return;
    ObserversSystem observers = Observers();
    SCR_AmbientPatrolSystem system = SCR_AmbientPatrolSystem.GetInstance();
    if (!observers || !system) return;
    if (!GetGame().AreGameFlagsSet(EGameFlags.SpawnAI))
    {
      GetGame().SetGameFlags(GetGame().GetGameFlags() | EGameFlags.SpawnAI, false);
      flagSet = true;
      Print("[Stavka] Opposition: game flag SpawnAI set, as the Conflict mission header sets it; this server had none.", LogLevel.NORMAL);
    }
    // The system switched itself off on its first update without the flag.
    if (!system.IsEnabled()) system.Enable(true);
    if (!announced)
    {
      announced = true;
      int spawned;
      int points = PatrolPoints(spawned);
      string budget;
      AIWorld aiWorld = GetGame().GetAIWorld();
      if (aiWorld) budget = "; active AI " + aiWorld.GetCurrentNumOfActiveAIs().ToString() + " of " + aiWorld.GetLimitOfActiveAIs().ToString();
      Print("[Stavka] Opposition: on. Commanded squads count as observers for the engine's ambient patrols; " + points.ToString() + " patrol points, " + spawned.ToString()
        + " with a group; patrols appear within " + Math.Round(system.GetDespawnDistance()).ToString() + " m of a squad" + budget + ".", LogLevel.NORMAL);
    }
    foreach (string id, StavkaManagedGroup managed : registry.groups)
    {
      int key;
      if (!keys.Find(id, key))
      {
        key = TakeKey();
        keys.Set(id, key);
      }
      observers.InsertObserverSP(key, managed.state.position[0], managed.state.position[2], null);
    }
    array<string> gone = {};
    foreach (string known, int knownKey : keys)
    {
      if (!registry.groups.Contains(known)) gone.Insert(known);
    }
    foreach (string goneId : gone)
    {
      observers.RemoveObserverSP(keys.Get(goneId));
      freeKeys.Insert(keys.Get(goneId));
      keys.Remove(goneId);
      underFire.Remove(goneId);
    }
    Watch(registry);
    UnderFire(registry);
  }

  // The bridge stopped or the mission ended: the observers go, the flag goes
  // back, and the engine withdraws the patrols no observer is near.
  void Stop()
  {
    ObserversSystem observers = Observers();
    if (observers)
    {
      foreach (string id, int key : keys) observers.RemoveObserverSP(key);
    }
    if (flagSet)
    {
      // Without the flag the patrol system switches itself off again.
      GetGame().SetGameFlags(GetGame().GetGameFlags() & ~EGameFlags.SpawnAI, false);
      flagSet = false;
    }
    if (announced) Print("[Stavka] Opposition: off; " + keys.Count().ToString() + " observers removed.", LogLevel.NORMAL);
    keys.Clear();
    freeKeys.Clear();
    announced = false;
  }

  // "base-MossHill", or the patrol's place on the map when no base is near.
  string Place(StavkaGroups registry, vector position)
  {
    string nearest;
    float best = BASE_REACH;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      if (!base || !base.GetOwner()) continue;
      float distance = vector.DistanceXZ(position, base.GetOwner().GetOrigin());
      if (distance <= best) { best = distance; nearest = id; }
    }
    if (!nearest.IsEmpty()) return nearest;
    return Math.Round(position[0]).ToString() + "," + Math.Round(position[2]).ToString();
  }

  float NearestSquad(StavkaGroups registry, vector position)
  {
    float best = -1;
    foreach (string id, StavkaManagedGroup managed : registry.groups)
    {
      float distance = vector.DistanceXZ(position, managed.state.position);
      if (best < 0 || distance < best) best = distance;
    }
    return best;
  }

  // The operator's record of the enemy: where the engine put a patrol, how
  // strong, and every loss. Factions, places and counts only. A member who
  // left the group counts as killed only when his body is in the world: the
  // engine also takes members out when no observer is near (SCR_AIGroup
  // .DespawnMembers deletes them), and that is a withdrawal, not a loss.
  void Watch(StavkaGroups registry)
  {
    SCR_AmbientPatrolSystem system = SCR_AmbientPatrolSystem.GetInstance();
    if (!system) return;
    float now = registry.Now();
    array<SCR_AmbientPatrolSpawnPointComponent> patrols = {};
    system.GetPatrols(patrols);
    foreach (SCR_AmbientPatrolSpawnPointComponent patrol : patrols)
    {
      if (!patrol || !patrol.GetOwner()) continue;
      SCR_AIGroup group = patrol.GetSpawnedGroup();
      array<IEntity> present = {};
      if (group)
      {
        array<AIAgent> agents = {};
        group.GetAgents(agents);
        foreach (AIAgent agent : agents)
        {
          if (agent && agent.GetControlledEntity()) present.Insert(agent.GetControlledEntity());
        }
      }
      int killed;
      array<IEntity> earlier = members.Get(patrol);
      if (earlier)
      {
        foreach (IEntity member : earlier)
        {
          if (member && present.Find(member) < 0 && !SCR_AIDamageHandling.IsAlive(member)) killed++;
        }
      }
      members.Set(patrol, present);
      int count = present.Count();
      int before;
      if (!strength.Find(patrol, before))
      {
        // Members arrive one by one; the patrol is announced at the strength
        // it has held for three seconds.
        if (count <= 0) continue;
        int waiting;
        if (!pending.Find(patrol, waiting) || waiting != count)
        {
          pending.Set(patrol, count);
          pendingAt.Set(patrol, now);
          continue;
        }
        if (now - pendingAt.Get(patrol) < 3) continue;
        strength.Set(patrol, count);
        peak.Set(patrol, count);
        patrolsSeen++;
        enemiesSeen += count;
        string faction = "unknown";
        if (group.GetFaction()) faction = group.GetFaction().GetFactionKey();
        Print("[Stavka] Opposition: " + faction + " patrol of " + count.ToString() + " at " + Place(registry, patrol.GetOwner().GetOrigin()) + ", "
          + Math.Round(NearestSquad(registry, patrol.GetOwner().GetOrigin())).ToString() + " m from the nearest commanded squad.", LogLevel.NORMAL);
        continue;
      }
      string place = Place(registry, patrol.GetOwner().GetOrigin());
      if (killed > 0)
      {
        int left = Math.Max(before - killed, 0);
        enemiesLost += killed;
        if (left == 0) Print("[Stavka] Opposition: patrol at " + place + " destroyed (" + before.ToString() + " -> 0).", LogLevel.NORMAL);
        else Print("[Stavka] Opposition: patrol at " + place + " " + before.ToString() + " -> " + left.ToString() + ".", LogLevel.NORMAL);
        before = left;
      }
      if (count > peak.Get(patrol))
      {
        // The rest of a patrol whose first members were announced.
        enemiesSeen += count - peak.Get(patrol);
        Print("[Stavka] Opposition: patrol at " + place + " now " + count.ToString() + " (was " + peak.Get(patrol).ToString() + ").", LogLevel.NORMAL);
        peak.Set(patrol, count);
      }
      // Gone with no body left: the engine took them out of the world, a
      // patrol retired when its base changed owner or one nobody is near.
      if (count == 0 && before > 0) Print("[Stavka] Opposition: patrol at " + place + " withdrawn by the engine with " + before.ToString() + " alive.", LogLevel.NORMAL);
      strength.Set(patrol, count);
    }
  }

  // Logged once for each squad: the first time an enemy it perceives is
  // endangering one of its members (BaseTarget.IsEndangering), which is the
  // engine saying the squad is being shot at.
  void UnderFire(StavkaGroups registry)
  {
    foreach (string id, StavkaManagedGroup managed : registry.groups)
    {
      if (!managed.entity || underFire.Contains(id)) continue;
      int endangering;
      array<AIAgent> agents = {};
      managed.entity.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        if (!agent) continue;
        PerceptionComponent perception = PerceptionComponent.Cast(agent.FindComponent(PerceptionComponent));
        SCR_AIInfoComponent info = SCR_AIInfoComponent.Cast(agent.FindComponent(SCR_AIInfoComponent));
        if (info && info.m_Perception) perception = info.m_Perception;
        if (!perception) continue;
        array<BaseTarget> targets = {};
        perception.GetTargetsList(targets, ETargetCategory.ENEMY);
        foreach (BaseTarget target : targets)
        {
          if (target && target.IsEndangering()) endangering++;
        }
      }
      if (endangering == 0) continue;
      underFire.Set(id, true);
      Print("[Stavka] Opposition: " + id + " is under fire, " + managed.state.current.ToString() + " of " + managed.state.maximum.ToString() + " alive.", LogLevel.NORMAL);
    }
  }
}

// The acceptance runner's track for the opposition (StavkaSmoke.c), after its
// other tracks: nothing wakes while the switch is off; with it on, the engine
// puts a patrol in the world near a commanded squad; stopping it leaves the
// server as it was. The fight itself is the `combat` check, with the bridge.
class StavkaOppositionSmoke
{
  int phase;
  float startedAt;
  string base;
  ref StavkaOpposition opposition;

  // True once the track has finished, passed or failed.
  bool Update(StavkaSmoke smoke, float now)
  {
    if (phase >= 9) return true;
    StavkaGroups registry = smoke.registry;
    if (phase == 0)
    {
      if (!SCR_GameModeCampaign.Cast(GetGame().GetGameMode()) || !SCR_AmbientPatrolSystem.GetInstance() || !StavkaOpposition.Observers())
      {
        Print("[StavkaSmoke] SKIP the opposition wakes the engine's ambient patrols (no Conflict world or no patrol system)", LogLevel.NORMAL);
        phase = 9;
        return true;
      }
      int spawned;
      int points = StavkaOpposition.PatrolPoints(spawned);
      bool hadFlag = GetGame().AreGameFlagsSet(EGameFlags.SpawnAI);
      array<vector> before = {};
      StavkaOpposition.Observers().GetObservers(before);
      Print("[StavkaSmoke] opposition: " + points.ToString() + " patrol points, " + spawned.ToString() + " with a group, SpawnAI flag " + hadFlag.ToString() + ", observers " + before.Count().ToString(), LogLevel.NORMAL);
      if (hadFlag || before.Count() > 0)
      {
        // A camera or a mission header: not the server this track is about.
        Print("[StavkaSmoke] SKIP the opposition wakes the engine's ambient patrols (this process already has the flag or an observer)", LogLevel.NORMAL);
        phase = 9;
        return true;
      }
      smoke.Check(points > 0 && spawned == 0, "no ambient patrol is in the world while the opposition is off (" + points.ToString() + " patrol points)");
      // An enemy base nobody has attacked: its two patrol points are intact.
      foreach (string id, StavkaObjectiveState objective : registry.objectives)
      {
        if (!objective.nativeBase || objective.status != "enemy") continue;
        SCR_CampaignMilitaryBaseComponent candidate = registry.bases.Get(id);
        if (candidate && !candidate.IsHQ()) { base = id; break; }
      }
      smoke.Check(!base.IsEmpty(), "an enemy base that was never attacked exists for the opposition track");
      if (base.IsEmpty()) { phase = 9; return true; }
      // Manpower is not this track's subject.
      registry.config.manpower = registry.config.manpower + StavkaGroups.SPAWN_COST;
      registry.Execute(smoke.SpawnOrder("smoke-opposition", registry.objectives.Get(base).position + Vector(200, 0, 0)));
      smoke.Check(registry.receipts.Get("smoke-opposition").status == "accepted", "squad for the opposition track is accepted");
      opposition = new StavkaOpposition();
      startedAt = now;
      phase = 1;
      return false;
    }
    if (phase == 1)
    {
      opposition.Refresh(registry);
      if (opposition.patrolsSeen == 0)
      {
        if (now - startedAt < 45) return false;
        smoke.Check(false, "with the opposition on, the engine puts an ambient patrol in the world within 45 s of a squad appearing 200 m from " + base);
        phase = 2;
        return false;
      }
      array<vector> mine = {};
      StavkaOpposition.Observers().GetObserversSP(mine);
      smoke.Check(true, "with the opposition on, the engine puts an ambient patrol in the world near a commanded squad (" + opposition.patrolsSeen.ToString() + " patrols, "
        + opposition.enemiesSeen.ToString() + " members, " + Math.Round(now - startedAt).ToString() + " s)");
      smoke.Check(GetGame().AreGameFlagsSet(EGameFlags.SpawnAI) && opposition.flagSet, "the opposition sets the SpawnAI game flag a server without a mission header lacks");
      smoke.Check(mine.Count() == registry.groups.Count() && mine.Count() == opposition.keys.Count(), "every commanded squad has one observer (" + mine.Count().ToString() + ")");
      phase = 2;
      return false;
    }
    if (phase == 2)
    {
      opposition.Stop();
      startedAt = now;
      phase = 3;
      return false;
    }
    // The engine drops a removed observer at its next update.
    if (now - startedAt < 2) return false;
    array<vector> left = {};
    StavkaOpposition.Observers().GetObservers(left);
    smoke.Check(left.Count() == 0, "stopping the opposition removes its observers (" + left.Count().ToString() + " left)");
    smoke.Check(!GetGame().AreGameFlagsSet(EGameFlags.SpawnAI), "stopping the opposition clears the game flag it set");
    opposition = null;
    phase = 9;
    return true;
  }
}
