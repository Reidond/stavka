// The acceptance run of the bridge's own rules (StavkaRuntime.c, StavkaGroups.c,
// StavkaSnapshot.c, StavkaSeizing.c), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeCore 1` on Conflict Arland. No network,
// credentials, model or players. A real direct-squad bridge talks to
// StavkaFixtureTransport in place of the Commander. The run checks the receipt
// limit; what a base out of radio range says, with and without a squad at it;
// the status of a squad at its first objective; a contact who dies out of
// sight; and what the bridge leaves behind when a 409 stops it in the middle
// of a capture. The result is $profile:stavka-core-smoke-result.json.
class StavkaCoreSmoke
{
  // World time before the bridge starts: the campaign gives its bases owners.
  static const float SETTLE_SECONDS = 15;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  int phase;
  float nextAt = SETTLE_SECONDS;
  float phaseAt;
  string home;
  string farBase;
  string nearBase;
  string nearOwner;
  SCR_AIGroup enemy;
  IEntity victim;
  string victimId;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeCore", value) && value == "1";
  }

  void Begin()
  {
    StavkaConfig config = new StavkaConfig();
    config.enabled = true;
    config.sessionId = "core-smoke";
    config.missionId = "core-smoke";
    config.epoch = 1;
    config.uploadTerrain = false;
    config.opposition = false;
    config.manpower = 120;
    config.ConfigureTemplates();
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaCoreSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaCoreSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaCoreSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static string Receipt(string id, string status, string reason)
  {
    return "{\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":" + StavkaWire.Quote(status) + ",\"reason\":" + StavkaWire.Quote(reason) + "}";
  }

  static string Order(string id, string kind, string parameters)
  {
    return "{\"command_id\":" + StavkaWire.Quote(id) + ",\"type\":" + StavkaWire.Quote(kind) + ",\"params\":{" + parameters + "}}";
  }

  static string SpawnAt(string id, vector position, string objective = "")
  {
    string parameters = "\"template\":\"infantry_squad\",\"position\":" + StavkaWire.Position(position);
    if (!objective.IsEmpty()) parameters += ",\"target_objective\":" + StavkaWire.Quote(objective);
    return Order(id, "spawn_group", parameters);
  }

  void Go(int next, float seconds)
  {
    phase = next;
    phaseAt = Now();
    nextAt = phaseAt + seconds;
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  StavkaManagedGroup Squad(string id)
  {
    return bridge.registry.groups.Get("g-" + id);
  }

  bool Completed(string id)
  {
    StavkaCommandReceipt receipt = bridge.registry.receipts.Get(id);
    return receipt && receipt.status == "completed";
  }

  vector At(string base)
  {
    return bridge.registry.bases.Get(base).GetOwner().GetOrigin();
  }

  string Owner(string base)
  {
    Faction faction = bridge.registry.bases.Get(base).GetFaction();
    if (!faction) return "none";
    return faction.GetFactionKey();
  }

  static int Waypoints(StavkaManagedGroup squad)
  {
    array<AIWaypoint> waypoints = {};
    if (squad && squad.entity) squad.entity.GetWaypoints(waypoints);
    return waypoints.Count();
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (Now() >= nextAt)
    {
      nextAt = Now() + 0.5;
      Step(Now());
    }
    if (done) return;
    if (bridge) bridge.Update(timeSlice);
  }

  void Step(float now)
  {
    if (phase == 0)
    {
      Begin();
      Go(1, 6);
      return;
    }
    if (phase == 1)
    {
      Check(bridge && bridge.connected && wire.Count("/api/tick") > 0, "a direct-squad bridge connects and ticks");
      if (!bridge) { Finish(); return; }
      // An epoch's worth of orders, without carrying them out.
      StavkaCommandReceipt past = new StavkaCommandReceipt();
      past.status = "completed";
      for (int i = 0; i < 8192; i++) bridge.registry.receipts.Set("core-past-" + i.ToString(), past);
      wire.queued.Insert(Order("core-over", "despawn_group", "\"group_id\":\"nobody\""));
      Go(2, 2);
      return;
    }
    if (phase == 2)
    {
      Check(wire.Saw("/api/tick", Receipt("core-over", "failed", "receipt_limit")), "an order past the receipt limit is answered as failed");
      bridge.registry.receipts.Clear();
      CheckBases();
      if (home.IsEmpty() || farBase.IsEmpty() || nearBase.IsEmpty()) { Check(false, "Conflict Arland has a headquarters, a base in radio range and one out of it"); Finish(); return; }
      wire.queued.Insert(SpawnAt("core-scout", At(farBase)));
      wire.queued.Insert(SpawnAt("core-first", At(home) + Vector(90, 0, 0), home));
      Go(3, 1);
      return;
    }
    if (phase == 3)
    {
      if (!Completed("core-scout") || !Completed("core-first") || bridge.registry.objectives.Get(farBase).status == "neutral")
      {
        if (now - phaseAt < 45) return;
      }
      StavkaObjectiveState seen = bridge.registry.objectives.Get(farBase);
      Check(Completed("core-scout") && seen.status != "neutral", "a base out of radio range says its owner while a squad stands at it", farBase + " " + seen.status);
      StavkaManagedGroup starting = Squad("core-first");
      if (!starting) { Check(false, "a squad spawned for an objective exists"); Finish(); return; }
      Check(starting.state.status == "moving" || starting.state.status == "idle", "a squad spawned for an objective starts with a move to it", starting.state.status);
      Go(4, 1);
      return;
    }
    if (phase == 4)
    {
      StavkaManagedGroup arriving = Squad("core-first");
      if (!arriving) { Check(false, "the squad at its first objective stays alive"); Finish(); return; }
      if (arriving.state.status != "idle" && now - phaseAt < 100) return;
      Check(arriving.state.status == "idle" && Waypoints(arriving) == 0, "a squad at its first objective reads idle",
        arriving.state.status + ", " + Math.Round(vector.DistanceXZ(arriving.state.position, At(home))).ToString() + " m from it, " + Math.Round(now - phaseAt).ToString() + " s on");
      SpawnEnemy(arriving.state.position + Vector(40, 0, 0));
      Go(5, 0.2);
      return;
    }
    if (phase == 5)
    {
      nextAt = now + 0.1;
      if (FindVictim())
      {
        // Out of everybody's sight, alive, with the squad still remembering him.
        MoveEnemy();
        Go(6, 9);
        return;
      }
      if (now - phaseAt < 45) return;
      Unproven("an enemy who dies out of sight stays a contact", "the squad saw no enemy within 45 s");
      StartSeizing();
      return;
    }
    if (phase == 6)
    {
      if (!victim || !StavkaGroups.Alive(victim) || !bridge.registry.contacts.Contains(victimId))
      {
        Unproven("an enemy who dies out of sight stays a contact", "he did not outlive the first contact");
        StartSeizing();
        return;
      }
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.GetDamageManager(victim);
      if (damage) damage.Kill(Instigator.CreateInstigator(null));
      Go(7, 2.5);
      return;
    }
    if (phase == 7)
    {
      bool dead = !victim || !StavkaGroups.Alive(victim);
      Check(dead && bridge.registry.contacts.Contains(victimId), "an enemy who dies out of every squad's sight stays a contact until he expires", "dead " + dead.ToString());
      StartSeizing();
      return;
    }
    if (phase == 8)
    {
      if ((!Completed("core-seize-a") || !Completed("core-seize-b")) && now - phaseAt < 45) return;
      Check(Completed("core-seize-a") && Completed("core-seize-b"), "two squads stand in the capture area of a base in radio range", nearBase);
      if (!Squad("core-seize-a") || !Squad("core-seize-b")) { Finish(); return; }
      string there = "\"destination\":" + StavkaWire.Position(At(nearBase));
      wire.queued.Insert(Order("core-attack-a", "attack_group", "\"group_id\":\"g-core-seize-a\"," + there));
      wire.queued.Insert(Order("core-attack-b", "attack_group", "\"group_id\":\"g-core-seize-b\"," + there));
      Go(9, 1);
      return;
    }
    if (phase == 9)
    {
      nextAt = now + 0.1;
      SCR_CampaignMilitaryBaseComponent taking = bridge.registry.bases.Get(nearBase);
      bool ordered = Waypoints(Squad("core-seize-a")) > 0 && Waypoints(Squad("core-seize-b")) > 0;
      if ((!taking.IsBeingCaptured() || !ordered) && Owner(nearBase) == nearOwner && now - phaseAt < 60) return;
      Check(taking.IsBeingCaptured() && ordered && !StavkaGroups.Seizing(taking).StavkaRequiresPlayer() && Squad("core-seize-a").previousLods.Count() > 0,
        "with the bridge running AI squads alone capture a base", nearBase + " of " + Owner(nearBase));
      wire.tickStatus = 409;
      Go(10, 6);
      return;
    }
    if (phase == 10)
    {
      Check(!bridge.active, "an HTTP 409 stops the bridge");
      SCR_CampaignMilitaryBaseComponent stopped = bridge.registry.bases.Get(nearBase);
      Check(!SCR_CampaignSeizingComponent.s_bStavkaAISeizing && StavkaGroups.Seizing(stopped).StavkaRequiresPlayer(), "after the stop the base asks for a player again");
      Check(!stopped.IsBeingCaptured() && Owner(nearBase) == nearOwner, "the capture AI alone had begun ends", "owner " + Owner(nearBase));
      Check(Waypoints(Squad("core-seize-a")) == 0 && Waypoints(Squad("core-seize-b")) == 0 && Squad("core-seize-a").previousLods.IsEmpty(), "the squads keep no order and no pinned level of detail");
      Go(11, 45);
      return;
    }
    if (phase == 11)
    {
      Check(Owner(nearBase) == nearOwner, "45 s later AI squads in the capture area have not taken the base", "owner " + Owner(nearBase));
      Finish();
    }
  }

  // What each base says with no squad in the world: its owner only for a
  // headquarters or a base the faction's radio reaches.
  void CheckBases()
  {
    StavkaGroups registry = bridge.registry;
    vector homeAt;
    foreach (string homeId, SCR_CampaignMilitaryBaseComponent own : registry.bases)
    {
      if (own.IsHQ() && Owner(homeId) == bridge.config.engineFaction) { home = homeId; homeAt = At(homeId); }
    }
    int reached, hidden, told;
    float nearest = 100000;
    float nearestFar = 100000;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      if (base.IsHQ()) continue;
      StavkaObjectiveState objective = registry.objectives.Get(id);
      float distance = vector.DistanceXZ(homeAt, At(id));
      if (registry.InRadioRange(base))
      {
        if (objective.status != "neutral") reached++;
        if (Owner(id) != bridge.config.engineFaction && distance < nearest) { nearest = distance; nearBase = id; nearOwner = Owner(id); }
        continue;
      }
      if (objective.status == "neutral" && objective.progress == 0) hidden++;
      else told++;
      if (distance < nearestFar) { nearestFar = distance; farBase = id; }
    }
    Check(hidden > 0 && told == 0, "a base out of radio range with no squad at it reads neutral", hidden.ToString() + " do, " + told.ToString() + " do not");
    Check(reached > 0, "a base in radio range says its owner", reached.ToString());
    Check(wire.Last("/api/tick").Contains("\"player_count\":{\"friendly\":0,\"enemy\":0}"), "the mission carries the player count the protocol requires");
  }

  void SpawnEnemy(vector position)
  {
    position[1] = GetGame().GetWorld().GetSurfaceY(position[0], position[2]) + 0.3;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    enemy = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load("{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et"), GetGame().GetWorld(), parameters));
    if (enemy) enemy.SpawnMembers();
  }

  // A living enemy the squad has reported.
  bool FindVictim()
  {
    if (!enemy) return false;
    array<AIAgent> agents = {};
    enemy.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || !agent.GetControlledEntity() || !StavkaGroups.Alive(agent.GetControlledEntity())) continue;
      victimId = StavkaOpposition.ContactId(agent.GetControlledEntity());
      if (!bridge.registry.contacts.Contains(victimId)) continue;
      victim = agent.GetControlledEntity();
      return true;
    }
    return false;
  }

  // The whole fire team, 700 m inland.
  void MoveEnemy()
  {
    vector minimum, maximum;
    GetGame().GetWorld().GetBoundBox(minimum, maximum);
    vector away = (minimum + maximum) * 0.5 - At(home);
    away[1] = 0;
    away.Normalize();
    vector place = At(home) + away * 700;
    array<AIAgent> agents = {};
    enemy.GetAgents(agents);
    foreach (int index, AIAgent agent : agents)
    {
      if (!agent) continue;
      BaseGameEntity member = BaseGameEntity.Cast(agent.GetControlledEntity());
      if (!member) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      vector ground = place + Vector(3 * index, 0, 0);
      ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
      transform[3] = ground;
      member.Teleport(transform);
    }
  }

  void StartSeizing()
  {
    if (enemy) DeleteSquad(enemy);
    wire.queued.Insert(SpawnAt("core-seize-a", At(nearBase)));
    wire.queued.Insert(SpawnAt("core-seize-b", At(nearBase)));
    Go(8, 1);
  }

  static void DeleteSquad(SCR_AIGroup squad)
  {
    array<AIAgent> agents = {};
    squad.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity()) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
    }
    if (squad) SCR_EntityHelper.DeleteEntityAndChildren(squad);
  }

  void Finish()
  {
    done = true;
    if (bridge) bridge.Stop();
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-core-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaCoreSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
