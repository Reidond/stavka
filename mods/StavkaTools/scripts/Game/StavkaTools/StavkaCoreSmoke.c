// The acceptance run of the bridge's own rules (StavkaRuntime.c, StavkaGroups.c,
// StavkaSnapshot.c, StavkaSeizing.c), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeCore 1` on Conflict Arland. No network,
// credentials, model or players. A real direct-squad bridge talks to
// StavkaFixtureTransport in place of the Commander. The run checks which of a
// mission's groups are adopted; more orders in one epoch than the bridge keeps
// receipts for, and old ones asked again; the manpower of a spawn that fails
// because its squad was destroyed, ordered or despawned while it formed up;
// that the squads leave room under the engine's AI limit for players' soldiers;
// that a worn squad goes at that limit only when a new one fits in its place;
// what a base out of radio range says, with and without a squad at it;
// the status of a squad at its first objective; a contact who dies out of
// sight; a squad sent where one of its soldiers already stands; what the bridge
// leaves behind when a 409 stops it in the middle of a capture; and where a
// base's antenna goes, and how often. The result is
// $profile:stavka-core-smoke-result.json.
class StavkaCoreSmoke
{
  // World time before the bridge starts: the campaign gives its bases owners.
  static const float SETTLE_SECONDS = 15;
  // The orders of the epoch, numbered as the Commander numbers them
  // (`c<epoch>-<number>`): one more than the bridge keeps receipts for.
  static const int LAST_ORDER = 8193;
  // The engine's active-AI limit while the squads run into it, and how many are
  // asked for: more soldiers than the limit holds.
  static const int LOW_LIMIT = 40;
  static const int LIMIT_SQUADS = 8;
  static const int SOLDIERS = 6;
  // The soldiers left in a worn squad.
  static const int WORN = 2;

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
  int order;
  int manpowerBefore;
  int squadsBefore;
  int engineLimit;
  // The engine's limit at which a new squad just fits in the worn one's place.
  int enough;
  ref array<SCR_AIGroup> others = {};
  // Registries of their own, for what the bridge does only at its start and
  // for antennas.
  ref StavkaGroups adopter;
  ref StavkaGroups handed;
  ref StavkaGroups builder;
  SCR_AIGroup emptyGroup;
  SCR_AIGroup fillingGroup;
  string emptyBase;
  string crowdedBase;
  bool placedAgain;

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
    if (!bridge.Start(config)) { bridge = null; return; }
    // Its squads appear at bases of the other side, to be there at once.
    bridge.registry.raiseAnywhere = true;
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
      CheckBases();
      if (home.IsEmpty() || farBase.IsEmpty() || nearBase.IsEmpty()) { Check(false, "Conflict Arland has a headquarters, a base in radio range and one out of it"); Finish(); return; }
      // Manpower moves only with squads until these checks are over.
      bridge.registry.income = false;
      wire.queued.Insert(SpawnAt("c1-1", At(home) + Vector(90, 0, 0)));
      Go(20, 1);
      return;
    }
    if (phase >= 20 && phase < 30) { Orders(now); return; }
    if (phase >= 40) { Limit(now); return; }
    if (phase >= 30) { Antennas(now); return; }
    if (phase == 2)
    {
      bridge.registry.income = true;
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
      SendAfterOne();
      return;
    }
    if (phase == 6)
    {
      if (!victim || !StavkaGroups.Alive(victim) || !bridge.registry.contacts.Contains(victimId))
      {
        Unproven("an enemy who dies out of sight stays a contact", "he did not outlive the first contact");
        SendAfterOne();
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
      SendAfterOne();
      return;
    }
    if (phase == 12)
    {
      StavkaCommandReceipt going = bridge.registry.receipts.Get("core-behind");
      if ((!going || going.status == "accepted") && now - phaseAt < 150) return;
      StavkaManagedGroup whole = Squad("core-first");
      if (!whole || !going) { Check(false, "the squad with a soldier at its destination stays alive and has its order"); Finish(); return; }
      Check(going.status == "completed", "one soldier at the destination does not end the squad's move before its leader is there",
        going.status + " " + going.reason + ", the leader " + Math.Round(vector.DistanceXZ(whole.state.position, Inland(200))).ToString() + " m from it, " + Math.Round(now - phaseAt).ToString() + " s on");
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
      Go(30, 0.5);
    }
  }

  static string Objective(string id, string name, string action, vector position)
  {
    return Order(id, "set_objective", "\"objective_id\":" + StavkaWire.Quote(name) + ",\"action\":" + StavkaWire.Quote(action) + ",\"position\":" + StavkaWire.Position(position));
  }

  static string Mentions(string id)
  {
    return "\"command_id\":" + StavkaWire.Quote(id) + ",";
  }

  // Whether every tick still kept that answers this order answers it so.
  bool OnlyAnswer(string id, string receipt)
  {
    foreach (string body : wire.bodies)
    {
      if (body.Contains(Mentions(id)) && !body.Contains(receipt)) return false;
    }
    return true;
  }

  SCR_AIGroup MissionGroup(vector position, bool empty)
  {
    GroundAt(position);
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    SCR_AIGroup.IgnoreSpawning(empty);
    SCR_AIGroup group = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(bridge.config.templates.Get("infantry_squad")), GetGame().GetWorld(), parameters));
    SCR_AIGroup.IgnoreSpawning(false);
    return group;
  }

  static void GroundAt(inout vector position)
  {
    position[1] = GetGame().GetWorld().GetSurfaceY(position[0], position[2]) + 0.3;
  }

  static StavkaConfig Settings()
  {
    StavkaConfig settings = new StavkaConfig();
    settings.sessionId = "core-smoke";
    settings.maxGroups = 500;
    settings.ConfigureTemplates();
    return settings;
  }

  bool Adopted(SCR_AIGroup group)
  {
    if (!group) return false;
    foreach (string id, StavkaManagedGroup managed : adopter.groups)
    {
      if (managed.entity == group) return true;
    }
    return false;
  }

  // The rules of orders, receipts and manpower, before any fight.
  void Orders(float now)
  {
    if (phase == 20)
    {
      if (!Completed("c1-1") && now - phaseAt < 45) return;
      if (!Completed("c1-1") || !Squad("c1-1")) { Check(false, "the first order's squad forms up"); Finish(); return; }
      // Three of the mission's groups at the bridge's start: one with its
      // soldiers, one the world is still filling, one that never gets any.
      StavkaConfig settings = Settings();
      settings.adoptExistingGroups = true;
      adopter = new StavkaGroups(settings);
      emptyGroup = MissionGroup(At(home) + Vector(120, 0, 30), true);
      fillingGroup = MissionGroup(At(home) + Vector(120, 0, -30), false);
      Print("[StavkaCoreSmoke] soldiers now: empty " + emptyGroup.GetAgentsCount().ToString() + ", filling " + fillingGroup.GetAgentsCount().ToString() + ".", LogLevel.NORMAL);
      adopter.ScanExisting();
      // The same two, whatever the scan finds.
      handed = new StavkaGroups(settings);
      handed.Adopt(emptyGroup);
      handed.Adopt(fillingGroup);
      array<AIAgent> agents = {};
      GetGame().GetAIWorld().GetAIAgents(agents);
      int found;
      foreach (AIAgent agent : agents)
      {
        if (SCR_AIGroup.Cast(agent)) found++;
      }
      Print("[StavkaCoreSmoke] the AI world lists " + agents.Count().ToString() + " agents, " + found.ToString() + " of them groups.", LogLevel.NORMAL);
      Go(21, 0.5);
      return;
    }
    if (phase == 21)
    {
      adopter.Refresh();
      handed.Refresh();
      if (now - phaseAt < 12) return;
      int lost;
      foreach (string said : adopter.events)
      {
        if (said.Contains("group_destroyed")) lost++;
      }
      foreach (string told : handed.events)
      {
        if (told.Contains("group_destroyed")) lost++;
      }
      Check(Adopted(Squad("c1-1").entity), "a mission's squad is adopted at the bridge's start", adopter.groups.Count().ToString() + " adopted");
      Check(fillingGroup && fillingGroup.GetAgentsCount() > 0 && Adopted(fillingGroup), "a mission's squad the world was still filling is adopted too");
      Check(emptyGroup && emptyGroup.GetAgentsCount() == 0 && !Adopted(emptyGroup), "a mission's group without a soldier is not adopted");
      Check(lost == 0, "no group is reported destroyed that lost nobody", lost.ToString());
      adopter = null;
      handed = null;
      if (emptyGroup) DeleteSquad(emptyGroup);
      if (fillingGroup) DeleteSquad(fillingGroup);
      // c1-2 stays open for the rest: a hold has no end of its own.
      wire.queued.Insert(Order("c1-2", "defend_group", "\"group_id\":\"g-c1-1\",\"position\":" + StavkaWire.Position(Squad("c1-1").state.position)));
      wire.queued.Insert(Objective("c1-3", "core-point", "create", At(home)));
      wire.queued.Insert(Order("c1-4", "set_objective", "\"objective_id\":\"core-point\",\"action\":\"remove\""));
      order = 5;
      Go(22, 1.5);
      return;
    }
    if (phase == 22)
    {
      if (order == 5)
        Check(wire.Saw("/api/tick", "{" + Mentions("c1-2") + "\"status\":\"accepted\"}") && Completed("c1-3") && Completed("c1-4") && !bridge.registry.objectives.Contains("core-point"), "a hold is accepted, an objective made and removed");
      nextAt = now + 0.05;
      if (!wire.queued.IsEmpty()) return;
      while (order < LAST_ORDER && wire.queued.Count() < StavkaWire.MAX_COMMANDS)
      {
        wire.queued.Insert(Order("c1-" + order.ToString(), "despawn_group", "\"group_id\":\"nobody\""));
        order++;
      }
      if (order < LAST_ORDER) return;
      Go(23, 3);
      return;
    }
    if (phase == 23)
    {
      Print("[StavkaCoreSmoke] " + (LAST_ORDER - 1).ToString() + " orders given, " + bridge.registry.receipts.Count().ToString() + " receipts kept, " + bridge.registry.dirtyReceipts.Count().ToString() + " on their way.", LogLevel.NORMAL);
      squadsBefore = bridge.registry.groups.Count();
      wire.queued.Insert(Objective("c1-" + LAST_ORDER.ToString(), "core-late", "create", At(home)));
      // The Commander asks again: a spawn, a hold, an objective, the last one.
      wire.queued.Insert(SpawnAt("c1-1", At(home) + Vector(90, 0, 0)));
      wire.queued.Insert(Order("c1-2", "defend_group", "\"group_id\":\"g-c1-1\",\"position\":" + StavkaWire.Position(Squad("c1-1").state.position)));
      wire.queued.Insert(Objective("c1-3", "core-point", "create", At(home)));
      wire.queued.Insert(Order("c1-" + (LAST_ORDER - 1).ToString(), "despawn_group", "\"group_id\":\"nobody\""));
      Go(24, 2);
      return;
    }
    if (phase == 24)
    {
      string last = "c1-" + LAST_ORDER.ToString();
      Check(wire.Saw("/api/tick", "{" + Mentions(last) + "\"status\":\"completed\"}") && bridge.registry.objectives.Contains("core-late"), "order " + LAST_ORDER.ToString() + " of an epoch is carried out");
      Check(bridge.registry.groups.Count() == squadsBefore && !bridge.registry.objectives.Contains("core-point"), "an old order asked again is not carried out again", bridge.registry.groups.Count().ToString() + " squads");
      Check(OnlyAnswer("c1-1", Receipt("c1-1", "completed", "g-c1-1")) && OnlyAnswer("c1-3", "{" + Mentions("c1-3") + "\"status\":\"completed\"}"), "an old order asked again gets its first answer or none");
      Check(wire.Saw("/api/tick", "{" + Mentions("c1-2") + "\"status\":\"accepted\"}"), "an order still open is remembered however old it is");
      Check(wire.Saw("/api/tick", Receipt("c1-" + (LAST_ORDER - 1).ToString(), "failed", "group_not_controllable")), "a recent order asked again gets its first answer");
      Check(bridge.registry.receipts.Count() <= 8192, "the bridge keeps no more than 8192 receipts", bridge.registry.receipts.Count().ToString());
      if (bridge.registry.receipts.Count() >= 8192 && !bridge.registry.objectives.Contains("core-late")) bridge.registry.receipts.Clear();
      Form("core-gone");
      Go(25, 0.1);
      return;
    }
    // A squad lost while it forms up.
    if (phase == 25)
    {
      if (!Forming("core-gone", now)) return;
      DeleteSquad(Squad("core-gone").entity);
      Go(26, 2.5);
      return;
    }
    if (phase == 26)
    {
      Check(wire.Saw("/api/tick", Receipt("core-gone", "failed", "group_destroyed")), "a squad lost while it forms up fails its spawn");
      CheckManpower("its manpower comes back");
      Form("core-early");
      Go(27, 0.1);
      return;
    }
    // A squad ordered while it forms up.
    if (phase == 27)
    {
      if (!Forming("core-early", now)) return;
      wire.queued.Insert(Order("core-early-move", "move_group", "\"group_id\":\"g-core-early\",\"destination\":" + StavkaWire.Position(At(home))));
      Go(28, 2);
      return;
    }
    if (phase == 28)
    {
      StavkaCommandReceipt formed = bridge.registry.receipts.Get("core-early");
      if (formed && formed.status == "accepted" && now - phaseAt < 40) return;
      Check(wire.Saw("/api/tick", Receipt("core-early-move", "failed", "group_initializing")), "an order to a squad that is still forming up is refused");
      Check(Completed("core-early") && Squad("core-early"), "that squad's spawn completes all the same");
      wire.queued.Insert(Order("core-early-end", "despawn_group", "\"group_id\":\"g-core-early\""));
      wire.queued.Insert(Order("core-first-end", "despawn_group", "\"group_id\":\"g-c1-1\""));
      wire.queued.Insert(Objective("core-late-end", "core-late", "remove", At(home)));
      Go(29, 1.5);
      return;
    }
    // A squad despawned while it forms up.
    if (!bridge.registry.groups.Contains("g-core-dropped") && !bridge.registry.receipts.Contains("core-dropped"))
    {
      if (wire.queued.IsEmpty()) Form("core-dropped");
      nextAt = now + 0.1;
      return;
    }
    if (!bridge.registry.receipts.Contains("core-dropped-end"))
    {
      if (wire.queued.IsEmpty()) wire.queued.Insert(Order("core-dropped-end", "despawn_group", "\"group_id\":\"g-core-dropped\""));
      phaseAt = now;
      return;
    }
    if (now - phaseAt < 2) return;
    Check(wire.Saw("/api/tick", Receipt("core-dropped", "failed", "despawned")) && Completed("core-dropped-end"), "a squad despawned while it forms up fails its spawn");
    CheckManpower("its manpower comes back too");
    Go(40, 0.5);
  }

  // Whether the game would still give a player a soldier at a barracks.
  static bool PlayersCanHire()
  {
    SCR_SpawnerAIGroupManagerComponent barracks = SCR_SpawnerAIGroupManagerComponent.Cast(GetGame().GetGameMode().FindComponent(SCR_SpawnerAIGroupManagerComponent));
    return barracks && !barracks.IsAtAILimit();
  }

  bool ToldCap(int cap)
  {
    return wire.Last("/api/tick").Contains("\"max_active_units\":" + cap.ToString() + "}");
  }

  // The engine's active-AI limit: first the Commander asks for more squads than
  // it holds, then for one while others have it nearly full, then for one in the
  // place of a worn squad (`Replace`).
  void Limit(float now)
  {
    AIWorld aiWorld = GetGame().GetAIWorld();
    int spawned, refused, soldiers, open;
    if (phase == 40)
    {
      engineLimit = aiWorld.GetLimitOfActiveAIs();
      aiWorld.SetLimitOfActiveAIs(LOW_LIMIT);
      manpowerBefore = bridge.config.manpower;
      for (int i = 0; i < LIMIT_SQUADS; i++)
      {
        int row = i / 3;
        int column = i - row * 3;
        wire.queued.Insert(SpawnAt("core-limit-" + i.ToString(), At(home) + Vector(90 + 30 * row, 0, 30 * column - 30)));
      }
      Go(41, 3);
      return;
    }
    if (phase == 41)
    {
      for (int j = 0; j < LIMIT_SQUADS; j++)
      {
        StavkaCommandReceipt receipt = bridge.registry.receipts.Get("core-limit-" + j.ToString());
        if (!receipt || receipt.status == "accepted") open++;
        else if (receipt.status == "failed" && receipt.reason == "ai_limit") refused++;
        StavkaManagedGroup asked = Squad("core-limit-" + j.ToString());
        if (!asked) continue;
        spawned++;
        soldiers += asked.entity.GetAgentsCount();
      }
      if (open > 0 && now - phaseAt < 45) return;
      string counts = spawned.ToString() + " squads of " + LIMIT_SQUADS.ToString() + " with " + soldiers.ToString() + " soldiers, " + refused.ToString() + " refused with ai_limit; active " + aiWorld.GetCurrentNumOfActiveAIs().ToString() + " of " + LOW_LIMIT.ToString();
      Check(PlayersCanHire() && spawned > 0, "asked for more squads than the engine's AI limit holds, the commander leaves room for the soldiers players hire", counts);
      Check(soldiers <= LOW_LIMIT / 2 && spawned + refused == LIMIT_SQUADS, "its squads are at most half of that limit", counts);
      Check(ToldCap(bridge.registry.groups.Count()), "the Commander is told that no other squad fits", bridge.registry.groups.Count().ToString() + " squads");
      Check(bridge.config.manpower == manpowerBefore - spawned * StavkaGroups.SPAWN_COST, "a squad refused for the limit costs no manpower", bridge.config.manpower.ToString() + " of " + manpowerBefore.ToString());
      foreach (string id, StavkaManagedGroup managed : bridge.registry.groups) wire.queued.Insert(Order("end-" + id, "despawn_group", "\"group_id\":" + StavkaWire.Quote(id)));
      aiWorld.SetLimitOfActiveAIs(engineLimit);
      others.Insert(MissionGroup(At(home) + Vector(120, 0, 30), false));
      others.Insert(MissionGroup(At(home) + Vector(120, 0, -30), false));
      Go(42, 12);
      return;
    }
    if (phase == 42)
    {
      foreach (SCR_AIGroup other : others) KeepAwake(other);
      Go(43, 1);
      return;
    }
    if (phase == 43)
    {
      int active = aiWorld.GetCurrentNumOfActiveAIs();
      aiWorld.SetLimitOfActiveAIs(active + SOLDIERS);
      if (active < SOLDIERS || !bridge.registry.groups.IsEmpty()) Unproven("in the last tenth of the engine's limit no squad appears", active.ToString() + " active, " + bridge.registry.groups.Count().ToString() + " squads");
      wire.queued.Insert(SpawnAt("core-limit-last", At(home) + Vector(90, 0, 0)));
      Go(44, 1.5);
      return;
    }
    if (phase == 44)
    {
      Check(PlayersCanHire() && wire.Saw("/api/tick", Receipt("core-limit-last", "failed", "ai_limit")) && ToldCap(0), "in the last tenth of the engine's limit, where the game still gives players soldiers, no squad appears",
        aiWorld.GetCurrentNumOfActiveAIs().ToString() + " active of " + aiWorld.GetLimitOfActiveAIs().ToString() + ", none of them the commander's");
      aiWorld.SetLimitOfActiveAIs(engineLimit);
      // The old addon has a squad here.
      if (Squad("core-limit-last")) wire.queued.Insert(Order("core-limit-end", "despawn_group", "\"group_id\":\"g-core-limit-last\""));
      wire.queued.Insert(SpawnAt("core-worn", At(home) + Vector(90, 0, -30)));
      wire.queued.Insert(SpawnAt("core-sound", At(home) + Vector(90, 0, 30)));
      Go(46, 1);
      return;
    }
    if (phase >= 46) { Replace(now, aiWorld); return; }
    // Half of the engine's limit holds ten squads of six, fewer than the
    // profile's twelve.
    int fits = Math.Min(bridge.config.maxGroups, engineLimit / 2 / SOLDIERS);
    Check(ToldCap(fits), "with room again the Commander is told how many squads fit", fits.ToString() + " of " + bridge.config.maxGroups.ToString());
    Go(2, 0.5);
  }

  // A worn squad is to make room for a new one, in one reply, while soldiers who
  // are not the commander's hold the engine's active AI at its limit: first with
  // room for one soldier too few after it, then with just enough.
  void Replace(float now, AIWorld aiWorld)
  {
    StavkaManagedGroup worn = Squad("core-worn");
    if (phase == 46)
    {
      if ((!Completed("core-worn") || !Completed("core-sound")) && now - phaseAt < 45) return;
      if (!worn || !Squad("core-sound")) { Check(false, "two squads form up beside the others"); Finish(); return; }
      array<AIAgent> agents = {};
      worn.entity.GetAgents(agents);
      for (int i = WORN; i < agents.Count(); i++)
      {
        SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.GetDamageManager(agents[i].GetControlledEntity());
        if (damage) damage.Kill(Instigator.CreateInstigator(null));
      }
      Go(47, 3);
      return;
    }
    if (phase == 47)
    {
      if (!worn || worn.entity.GetAgentsCount() != WORN) { Check(false, "the worn squad has two soldiers left"); Finish(); return; }
      manpowerBefore = bridge.config.manpower;
      float needed = aiWorld.GetCurrentNumOfActiveAIs() - WORN + SOLDIERS;
      enough = Math.Ceil(needed / StavkaHqSquads.AI_SHARE);
      aiWorld.SetLimitOfActiveAIs(enough - 1);
      AskInItsPlace("core-refused");
      Go(48, 1.5);
      return;
    }
    if (phase == 48)
    {
      string there = aiWorld.GetCurrentNumOfActiveAIs().ToString() + " active of " + aiWorld.GetLimitOfActiveAIs().ToString();
      Check(ToldCap(2), "at the engine's limit the Commander is told that no other squad fits", there);
      Check(wire.Saw("/api/tick", Receipt("core-refused-end", "failed", "ai_limit")) && wire.Saw("/api/tick", Receipt("core-refused", "failed", "ai_limit")), "a worn squad does not go when a new one would not fit in its place", there);
      Check(worn && worn.entity && worn.entity.GetAgentsCount() == WORN && bridge.config.manpower == manpowerBefore, "it stays as it was, and no manpower is spent");
      if (!worn) { Finish(); return; }
      aiWorld.SetLimitOfActiveAIs(enough);
      AskInItsPlace("core-fresh");
      Go(49, 1.5);
      return;
    }
    if (phase == 49)
    {
      string room = aiWorld.GetCurrentNumOfActiveAIs().ToString() + " active of " + aiWorld.GetLimitOfActiveAIs().ToString();
      Check(Completed("core-fresh-end") && !worn && Squad("core-fresh"), "with room for one soldier more it goes, and the new squad comes in the same reply", room);
      aiWorld.SetLimitOfActiveAIs(engineLimit);
      Go(50, 1);
      return;
    }
    StavkaCommandReceipt fresh = bridge.registry.receipts.Get("core-fresh");
    if (fresh && fresh.status == "accepted" && now - phaseAt < 45) return;
    foreach (string id, StavkaManagedGroup managed : bridge.registry.groups) wire.queued.Insert(Order("last-" + id, "despawn_group", "\"group_id\":" + StavkaWire.Quote(id)));
    foreach (SCR_AIGroup gone : others) if (gone) DeleteSquad(gone);
    others.Clear();
    Go(45, 1.5);
  }

  // What the Commander sends to replace the worn squad: both orders at once.
  void AskInItsPlace(string id)
  {
    wire.queued.Insert(Order(id + "-end", "despawn_group", "\"group_id\":\"g-core-worn\""));
    wire.queued.Insert(SpawnAt(id, At(home) + Vector(120, 0, 0)));
  }

  // Without a player near, the engine puts a group's soldiers to sleep.
  static void KeepAwake(SCR_AIGroup group)
  {
    if (!group) return;
    group.ActivateAI();
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      agent.SetPermanentLOD(0);
      agent.ActivateAI();
    }
  }

  void Form(string id)
  {
    manpowerBefore = bridge.config.manpower;
    wire.queued.Insert(SpawnAt(id, At(home) + Vector(90, 0, 0)));
  }

  // Whether the squad has been paid for and is still forming up.
  bool Forming(string id, float now)
  {
    nextAt = now + 0.1;
    StavkaManagedGroup forming = Squad(id);
    if (forming && forming.state.status == "initializing" && bridge.config.manpower == manpowerBefore - StavkaGroups.SPAWN_COST) return true;
    if (now - phaseAt < 10) return false;
    Check(false, "the squad of " + id + " starts to form up");
    Finish();
    return false;
  }

  void CheckManpower(string label)
  {
    Check(bridge.config.manpower == manpowerBefore, label, bridge.config.manpower.ToString() + " of " + manpowerBefore.ToString());
  }

  // Where a base's antenna goes and how often, on a registry of its own after
  // the bridge is over, with the switch the bridge had set.
  void Antennas(float now)
  {
    SCR_CampaignFaction owner = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey("USSR"));
    vector place;
    if (phase == 30)
    {
      builder = new StavkaGroups(Settings());
      int clear, bases;
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
      {
        if (base.IsHQ() || !StavkaGroups.Seizing(base)) continue;
        bases++;
        if (SCR_WorldTools.FindEmptyTerrainPosition(place, At(id), 40, 3, 12)) clear++;
        array<SCR_ServicePointComponent> services = {};
        base.GetServicesByType(services, SCR_EServicePointType.RADIO_ANTENNA);
        if (!services.IsEmpty()) continue;
        if (emptyBase.IsEmpty()) emptyBase = id;
        else if (crowdedBase.IsEmpty()) crowdedBase = id;
      }
      Print("[StavkaCoreSmoke] " + clear.ToString() + " of " + bases.ToString() + " bases have clear ground for an antenna within 40 m.", LogLevel.NORMAL);
      if (crowdedBase.IsEmpty()) { Unproven("where an antenna goes", "no two bases are without one"); Finish(); return; }
      SCR_CampaignSeizingComponent.s_bStavkaAISeizing = true;
      bridge.registry.bases.Get(emptyBase).SetFaction(owner);
      bridge.registry.bases.Get(crowdedBase).SetFaction(owner);
      Go(31, 2);
      return;
    }
    SCR_CampaignMilitaryBaseComponent open = bridge.registry.bases.Get(emptyBase);
    SCR_CampaignMilitaryBaseComponent crowded = bridge.registry.bases.Get(crowdedBase);
    if (phase == 31)
    {
      Check(builder.EnsureAntenna(emptyBase, open) && builder.antennas.Get(emptyBase) != null, "a base a playable faction holds gets an antenna", emptyBase);
      // The engine's search finds nothing for the next ten seconds.
      SCR_WorldTools.s_bStavkaCrowded = true;
      SCR_WorldTools.s_iStavkaSearches = 0;
      Go(32, 0.5);
      return;
    }
    if (builder.EnsureAntenna(emptyBase, open)) placedAgain = true;
    builder.EnsureAntenna(crowdedBase, crowded);
    if (now - phaseAt < 10) return;
    if (SCR_WorldTools.s_bStavkaCrowded)
    {
      IEntity blind = builder.antennas.Get(crowdedBase);
      string found = "none placed";
      if (blind) found = "placed " + Math.Round(vector.DistanceXZ(blind.GetOrigin(), At(crowdedBase))).ToString() + " m from the base";
      Check(!blind, "a base without clear ground gets no antenna", found);
      Check(SCR_WorldTools.s_iStavkaSearches <= 2, "clear ground is not looked for every second", SCR_WorldTools.s_iStavkaSearches.ToString() + " searches in 10 s");
      SCR_WorldTools.s_bStavkaCrowded = false;
      // Not in the frame that placed it: the game still registers it then.
      if (builder.antennas.Get(emptyBase)) SCR_EntityHelper.DeleteEntityAndChildren(builder.antennas.Get(emptyBase));
      return;
    }
    if (now - phaseAt < 45) return;
    Check(!placedAgain, "an antenna that is gone is not placed again");
    Check(builder.antennas.Get(crowdedBase) != null, "the antenna is placed once there is clear ground", crowdedBase);
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = false;
    Finish();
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

  // A place that many metres from the headquarters, towards the island's middle.
  vector Inland(float metres)
  {
    vector minimum, maximum;
    GetGame().GetWorld().GetBoundBox(minimum, maximum);
    vector away = (minimum + maximum) * 0.5 - At(home);
    away[1] = 0;
    away.Normalize();
    return At(home) + away * metres;
  }

  // The whole fire team, 700 m inland.
  void MoveEnemy()
  {
    vector place = Inland(700);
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

  // Sends the squad to a place where one of its soldiers already stands.
  void SendAfterOne()
  {
    if (enemy) DeleteSquad(enemy);
    StavkaManagedGroup squad = Squad("core-first");
    vector place = Inland(200);
    Check(squad && LeaveBehind(squad, place), "one soldier of a squad stands where the squad goes next");
    wire.queued.Insert(Order("core-behind", "move_group", "\"group_id\":\"g-core-first\",\"destination\":" + StavkaWire.Position(place)));
    Go(12, 1);
  }

  // Puts one soldier who does not lead the squad at a place.
  bool LeaveBehind(StavkaManagedGroup squad, vector place)
  {
    array<AIAgent> agents = {};
    squad.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || agent == squad.entity.GetLeaderAgent()) continue;
      BaseGameEntity member = BaseGameEntity.Cast(agent.GetControlledEntity());
      if (!member) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      place[1] = GetGame().GetWorld().GetSurfaceY(place[0], place[2]) + 0.2;
      transform[3] = place;
      member.Teleport(transform);
      return true;
    }
    return false;
  }

  void StartSeizing()
  {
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

// Stands in for a base full of objects: the engine's search for an antenna's
// place (the only one 12 m high) finds nothing while the run says so.
modded class SCR_WorldTools
{
  static bool s_bStavkaCrowded;
  static int s_iStavkaSearches;

  override static bool FindEmptyTerrainPosition(out vector outPosition, vector areaCenter, float areaRadius, float cylinderRadius = 0.5, float cylinderHeight = 2, TraceFlags flags = TraceFlags.ENTS | TraceFlags.OCEAN, BaseWorld world = null, SCR_DebugShapeManager debugDrawMgr = null)
  {
    if (s_bStavkaCrowded && cylinderHeight == 12)
    {
      s_iStavkaSearches++;
      outPosition = areaCenter;
      return false;
    }
    return super.FindEmptyTerrainPosition(outPosition, areaCenter, areaRadius, cylinderRadius, cylinderHeight, flags, world, debugDrawMgr);
  }
}
