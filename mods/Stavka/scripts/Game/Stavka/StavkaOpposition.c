// Who the commander fights in release 0.1. Conflict on Arland has an enemy of
// its own: every campaign base carries two FIA patrol spawn points
// (Prefabs/Systems/MilitaryBase/ConflictMilitaryBase.et, children of
// Prefabs/Systems/AmbientPatrol/AmbientPatrolSpawnpoint_FIA.et with
// SCR_AmbientPatrolSpawnPointComponent, m_eGroupType FIRETEAM), and the world
// places more between the bases. SCR_AmbientPatrolSystem
// (scripts/Game/Systems/SCR_AmbientPatrolSystem.c) creates a patrol's group
// only when ObserversSystem.HasObserverWithinRangeSq() finds an observer near
// the spawn point, and the group then keeps its members in the world only
// while ChimeraAIGroup.HasObserverInRange() holds
// (SCR_AIGroup.LifecycleTick, SCR_EAIGroupLifecyclePolicy.ProximityDriven).
// Observers are cameras and connected players. A dedicated server with no
// player has neither, so no patrol ever appears and the commander's squads
// walk into empty bases.
//
// The engine has a door for exactly this: ObserversSystem.InsertObserverSP,
// a temporary observer at a point, owned by a key. While the bridge runs, the
// authority keeps one such observer on every squad the commander controls and
// removes it when the squad is gone or the bridge stops. Nothing else is
// touched: which patrols exist, their faction, strength, waypoints, the spawn
// and despawn distances, the active-AI budget, and what a patrol does when its
// base falls (SCR_CampaignMilitaryBaseComponent sends live remnants to
// recapture it and retires the rest) are the engine's own.
//
// Off unless the bridge creates this object in this game process, and off
// with the profile's `opposition: false`: a server that only loads the addon
// plays vanilla Conflict.
class StavkaOpposition
{
  // "STA" and a slot number: the keys of the observers this object owns.
  static const int KEY_BASE = 1398030336;
  // A patrol this close to a campaign base belongs to it
  // (SCR_CampaignMilitaryBaseManager.PARENT_BASE_DISTANCE_THRESHOLD).
  static const float BASE_REACH = 300;

  bool announced;
  int issued;
  ref map<string, int> keys = new map<string, int>();
  ref array<int> freeKeys = {};
  // Every patrol the engine has put in the world, with its last strength,
  // so each appearance and each loss is logged once. Counts only.
  ref map<SCR_AmbientPatrolSpawnPointComponent, int> strength = new map<SCR_AmbientPatrolSpawnPointComponent, int>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, int> pending = new map<SCR_AmbientPatrolSpawnPointComponent, int>();
  ref map<SCR_AmbientPatrolSpawnPointComponent, float> pendingAt = new map<SCR_AmbientPatrolSpawnPointComponent, float>();
  ref map<string, bool> underFire = new map<string, bool>();
  int patrolsSeen;
  int enemiesSeen;
  int enemiesLost;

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
    if (!observers) return;
    if (!announced)
    {
      announced = true;
      int spawned;
      int points = PatrolPoints(spawned);
      Print("[Stavka] Opposition: on. Commanded squads count as observers for the engine's ambient patrols; " + points.ToString() + " patrol points, " + spawned.ToString() + " with a group.", LogLevel.NORMAL);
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

  // The bridge stopped or the mission ended: the server is vanilla again, and
  // the engine withdraws the patrols no observer is near.
  void Stop()
  {
    ObserversSystem observers = Observers();
    if (observers)
    {
      foreach (string id, int key : keys) observers.RemoveObserverSP(key);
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
  // strong, and every loss. Factions, places and counts only.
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
      int before;
      bool known = strength.Find(patrol, before);
      string place = Place(registry, patrol.GetOwner().GetOrigin());
      if (!group)
      {
        // The engine deleted the group: a wiped patrol, or one retired when
        // its base changed owner.
        if (known && before > 0)
        {
          strength.Set(patrol, 0);
          Print("[Stavka] Opposition: patrol at " + place + " withdrawn by the engine with " + before.ToString() + " alive.", LogLevel.NORMAL);
        }
        continue;
      }
      int count = group.GetAgentsCount();
      if (group.IsDormant()) count = Math.Max(count, group.GetDormantAliveCount());
      if (!known)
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
        patrolsSeen++;
        enemiesSeen += count;
        string faction = "unknown";
        if (group.GetFaction()) faction = group.GetFaction().GetFactionKey();
        Print("[Stavka] Opposition: " + faction + " patrol of " + count.ToString() + " at " + place + ", "
          + Math.Round(NearestSquad(registry, patrol.GetOwner().GetOrigin())).ToString() + " m from the nearest commanded squad.", LogLevel.NORMAL);
        continue;
      }
      if (count == before) continue;
      strength.Set(patrol, count);
      if (count > before) { enemiesSeen += count - before; continue; }
      enemiesLost += before - count;
      if (count == 0) Print("[Stavka] Opposition: patrol at " + place + " destroyed (" + before.ToString() + " -> 0).", LogLevel.NORMAL);
      else Print("[Stavka] Opposition: patrol at " + place + " " + before.ToString() + " -> " + count.ToString() + ".", LogLevel.NORMAL);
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
