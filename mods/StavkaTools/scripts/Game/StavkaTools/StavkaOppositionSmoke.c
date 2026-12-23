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
      // The engine lists observers less than a metre apart as one, so squads
      // close together show fewer places than squads. What each must have is
      // a slot of its own and the engine watching where it stands.
      int watched;
      map<int, bool> slots = new map<int, bool>();
      foreach (string squadId, StavkaManagedGroup squad : registry.groups)
      {
        int slot;
        if (!opposition.keys.Find(squadId, slot)) continue;
        slots.Set(slot, true);
        if (StavkaOpposition.Observers().HasObserverWithinRangeSq(squad.state.position[0], squad.state.position[2], 25)) watched++;
      }
      int squads = registry.groups.Count();
      smoke.Check(squads > 0 && watched == squads && slots.Count() == squads && opposition.keys.Count() == squads && mine.Count() <= squads,
        "every commanded squad has one observer (" + squads.ToString() + " squads, " + slots.Count().ToString() + " slots, " + watched.ToString() + " watched, " + mine.Count().ToString() + " places)");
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
