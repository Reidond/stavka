// The run of what the HQ seat's squads may take from a match and which bases
// they hold (StavkaHqSquads.c), enabled only by the authority's start
// parameters
//   -stavkaSmoke 1 -stavkaSmokeHqLimits 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about twelve minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads and
// hq_construction; only its transport is the acceptance fixture. The run makes
// its Seize tasks with the game's own call on the bases nearest the HQ, so it
// does not depend on what this start's radio reaches, and the seat's own code
// recruits, sends and holds. What takes a match hours is made here: the HQ's
// supplies and the engineer truck's are filled or emptied, the engine's AI limit
// is lowered, squads die (they are deleted), a squad is moved to its target, and
// a base changes hands by the game's own owner change. The numbers expected are this file's or the
// game's catalog's, never read from the code under test.
// The result is $profile:stavka-hq-limits-smoke-result.json.
class StavkaHqLimitsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  // Construction asks for one site a second whether a truck gets there.
  static const float SITES_SECONDS = 40;
  static const float WALL_SECONDS = 20 * 60;
  // Five recruitments fit in this, at one every 15 s.
  static const float WATCH_SECONDS = 75;
  // One task of a seat with no limit gets sixteen squads in this.
  static const float LOSSES_SECONDS = 240;
  // Two recruitments fit in this.
  static const float LOAD_SECONDS = 35;
  // A hung run is ended after 20 s; the soldier then stands for up to 20 s more.
  static const float HUNG_SECONDS = 60;
  static const float ARRIVE_SECONDS = 40;
  static const float FAR_ENOUGH = 600;
  // The price of a fire team, a build's crew. A build costs 500 and the starter
  // truck comes with 800. SHORT pays a crew and a load or a squad, not both.
  static const int CREW = 300;
  // The dearest ready-made loadout of either side.
  static const int LOADOUT = 169;
  static const int TRUCK_FULL = 800;
  static const int SHORT = 900;
  // What the truck has after a build, and an HQ stock that pays a squad and
  // then a crew, but not also the 200 the truck lacks.
  static const int TRUCK_HALF = 300;
  static const int BUILD = 500;
  static const int HALF_SHORT = 780;
  static const int LOW_LIMIT = 40;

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
  // settle | control | sites | supplies | recruited | hung | empty | store |
  // full | half | seat | arrive | taken | rest | hold | lost | losses | rested
  string phase = "settle";
  float phaseAt;
  ref array<SCR_CampaignMilitaryBaseComponent> targets = {};
  float least;
  int most;
  int limit;
  // The squad that holds the base the side took, that base, who had it, and
  // the squads that stood there when it changed hands.
  StavkaHqSquad holder;
  SCR_CampaignMilitaryBaseComponent taken;
  Faction before;
  ref array<StavkaHqSquad> stood = {};
  bool stayed;
  int paid;
  bool sites;
  bool offered;
  // The squad a player recruits a soldier from, its task, that soldier, and the
  // player's group.
  StavkaHqSquad robbed;
  string robbedTask;
  SCR_ChimeraCharacter recruit;
  SCR_AIGroup playerGroup;
  // The soldier who hangs in a run from danger, the squad, and where the
  // soldier and the squad's leader were then.
  AIAgent hung;
  StavkaHqSquad marching;
  vector hungAt;
  vector leaderAt;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqLimits", value) && value == "1";
  }

  void StavkaHqLimitsSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-limits-smoke";
    shared.missionId = "everon-hq-limits-smoke";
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
    if (condition) Print("[StavkaHqLimitsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqLimitsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqLimitsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqLimitsSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ", HQ " + Math.Round(home.GetSupplies()).ToString() + " supplies, " + executor.squads.Count().ToString() + " squads so far.", LogLevel.NORMAL);
  }

  static float Distance(SCR_CampaignMilitaryBaseComponent a, SCR_CampaignMilitaryBaseComponent b)
  {
    return vector.DistanceXZ(a.GetOwner().GetOrigin(), b.GetOwner().GetOrigin());
  }

  // The three bases nearest the HQ, not next to it, that AI alone can take. No
  // control points: a squad leaves one only for another.
  void Pick()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base.IsHQ() && StavkaHqSquads.OwnerOf(base) == engine) home = base;
    }
    while (home && targets.Count() < 3)
    {
      SCR_CampaignMilitaryBaseComponent best;
      foreach (SCR_CampaignMilitaryBaseComponent base : bases)
      {
        if (base.IsHQ() || base.IsControlPoint() || StavkaHqSquads.OwnerOf(base) == engine || StavkaHqSquads.CaptureVerdict(base) != "can_capture" || targets.Contains(base)) continue;
        if (Distance(base, home) < FAR_ENOUGH) continue;
        if (!best || Distance(base, home) < Distance(best, home)) best = base;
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

  // The engineer truck the game gave the HQ, by its box.
  SCR_ResourceContainer Box()
  {
    array<IEntity> vehicles = {};
    home.StavkaStartingVehicles(vehicles);
    foreach (IEntity vehicle : vehicles)
    {
      SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(vehicle);
      if (!provider) continue;
      SCR_ResourceComponent resources = SCR_ResourceComponent.FindResourceComponent(provider.GetOwner());
      if (resources) return resources.GetContainer(EResourceType.SUPPLIES);
    }
    return null;
  }

  void Fill(int supplies)
  {
    SCR_ResourceContainer box = Box();
    if (box) box.SetResourceValue(supplies);
  }

  int Aboard()
  {
    SCR_ResourceContainer box = Box();
    if (!box) return -1;
    return Math.Round(box.GetResourceValue());
  }

  // The engine's limit just above what is active now: the game would still give
  // a player a group at a barracks, and Stavka leaves it to them.
  void Headroom(AIWorld aiWorld)
  {
    string label = "in the last tenth of the engine's AI limit, where the game still gives players soldiers, Stavka recruits none";
    SCR_SpawnerAIGroupManagerComponent barracks = SCR_SpawnerAIGroupManagerComponent.Cast(GetGame().GetGameMode().FindComponent(SCR_SpawnerAIGroupManagerComponent));
    int engineLimit = aiWorld.GetLimitOfActiveAIs();
    int active = aiWorld.GetCurrentNumOfActiveAIs();
    home.SetSupplies(home.GetSuppliesMax());
    aiWorld.SetLimitOfActiveAIs(active + 4);
    bool players = barracks && !barracks.IsAtAILimit();
    string why;
    SCR_CampaignMilitaryBaseComponent payer;
    int price;
    // Not refused for the time between two recruitments.
    executor.nextRecruit = 0;
    bool ours = executor.WorkerAvailable(home.GetOwner().GetOrigin(), why, payer, price);
    aiWorld.SetLimitOfActiveAIs(engineLimit);
    string detail = active.ToString() + " active of " + (active + 4).ToString() + "; players' barracks open " + players.ToString() + "; " + why;
    if (players) Check(!ours && why.Contains("active AI"), label, detail);
    else Unproven(label, detail);
  }

  static void Delete(StavkaHqSquad squad)
  {
    if (!squad.group) return;
    array<AIAgent> agents = {};
    squad.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity()) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
    }
    if (squad.group) SCR_EntityHelper.DeleteEntityAndChildren(squad.group);
  }

  // The squad's soldiers, on the point it was sent to.
  static void MoveTo(StavkaHqSquad squad)
  {
    if (!squad.waypoint) return;
    vector point = squad.waypoint.GetOrigin();
    foreach (int index, IEntity entity : squad.members)
    {
      BaseGameEntity member = BaseGameEntity.Cast(entity);
      if (!member) continue;
      vector transform[4];
      member.GetWorldTransform(transform);
      vector ground = point + Vector(index, 0, 0);
      ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
      transform[3] = ground;
      member.Teleport(transform);
    }
  }

  // A player recruits one soldier of a squad on its way to a task. No client is
  // connected: the player is an id no client holds, and the group, its slave
  // group and the calls are those a client's command ends in on the server.
  bool Recruit()
  {
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase == "moving" && squad.alive == 4 && !squad.taskId.IsEmpty()) robbed = squad;
    }
    SCR_GroupsManagerComponent groups = SCR_GroupsManagerComponent.GetInstance();
    if (!robbed || !groups) return false;
    foreach (IEntity member : robbed.members)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(member);
      if (soldier && soldier.IsRecruitable() && StavkaGroups.AgentOf(soldier) != robbed.group.GetLeaderAgent()) recruit = soldier;
    }
    playerGroup = groups.CreateNewPlayableGroup(robbed.group.GetFaction());
    if (!recruit || !playerGroup || !playerGroup.GetSlave()) return false;
    robbedTask = robbed.taskId;
    SCR_AIGroup slave = playerGroup.GetSlave();
    playerGroup.AddPlayer(StavkaSmoke.STAND_IN_PLAYER);
    if (!slave.IsAIActivated()) slave.ActivateAI();
    slave.AddAgentFromControlledEntity(recruit);
    groups.AskAddAiMemberToGroup(RplComponent.Cast(slave.FindComponent(RplComponent)).Id(), recruit.GetRplComponent().Id());
    return StavkaGroups.AgentOf(recruit).GetParentGroup() == slave;
  }

  // The player lets the soldier go and leaves.
  void Dismiss()
  {
    SCR_AIGroup slave = playerGroup.GetSlave();
    slave.RemoveAgentFromControlledEntity(recruit);
    SCR_GroupsManagerComponent.GetInstance().AskRemoveAiMemberFromGroup(RplComponent.Cast(slave.FindComponent(RplComponent)).Id(), recruit.GetRplComponent().Id());
    playerGroup.RemovePlayer(StavkaSmoke.STAND_IN_PLAYER);
  }

  // One soldier of a squad on its way, not its leader, begins a run from an
  // unsafe area that never ends.
  bool Hang()
  {
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase == "moving" && squad.alive >= 3 && !squad.taskId.IsEmpty()) marching = squad;
    }
    if (!marching) return false;
    array<AIAgent> agents = {};
    marching.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity() && agent != marching.group.GetLeaderAgent()) hung = agent;
    }
    if (!hung || !StavkaHungRun.Begin(hung)) return false;
    hungAt = hung.GetControlledEntity().GetOrigin();
    leaderAt = marching.group.GetLeaderEntity().GetOrigin();
    return true;
  }

  static int Waypoints(SCR_AIGroup group)
  {
    array<AIWaypoint> waypoints = {};
    if (group) group.GetWaypoints(waypoints);
    return waypoints.Count();
  }

  int Holding(SCR_CampaignMilitaryBaseComponent base)
  {
    int count;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase == "holding" && squad.target == base && squad.alive > 0) count++;
    }
    return count;
  }

  string Squads()
  {
    string line;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase != "lost") line += " " + squad.id + " " + squad.phase + " " + squad.alive.ToString() + " at " + StavkaHqSquads.BaseLabel(squad.target) + ";";
    }
    return line;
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
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      wire.mode = "llm";
      phase = "control";
      phaseAt = now;
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (now - phaseAt > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      phase = "sites";
      phaseAt = now;
      return;
    }
    if (phase == "sites")
    {
      sites = !StavkaHqConstruction.ForFaction(engine).sites.IsEmpty();
      if (!sites && now - phaseAt < SITES_SECONDS) return;
      Pick();
      if (!Check(targets.Count() == 3 && MakeTask(hq, targets[0]) && MakeTask(hq, targets[1]), "the side has two live Seize tasks AI squads can work")) { Finish("no tasks"); return; }
      executor = StavkaHqSquads.ForFaction(engine);
      home.SetSupplies(1000);
      least = home.GetSupplies();
      Enter("supplies", now);
      return;
    }
    float waited = now - phaseAt;
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (phase == "supplies")
    {
      least = Math.Min(least, home.GetSupplies());
      if (waited < WATCH_SECONDS) return;
      int left = LOADOUT;
      if (sites) left += CREW;
      Check(executor.recruits > 0 && least >= left, "the squads leave the HQ a player's loadout and the crew of the next build",
        executor.recruits.ToString() + " squads; the HQ went from 1000 to " + Math.Round(least).ToString() + "; a loadout " + LOADOUT.ToString() + ", a crew " + CREW.ToString() + ", a site for a build " + sites.ToString());
      string why;
      SCR_CampaignMilitaryBaseComponent payer;
      int price;
      executor.nextRecruit = 0;
      Check(executor.WorkerAvailable(home.GetOwner().GetOrigin(), why, payer, price), "after that a crew for a build can still be recruited", "HQ " + Math.Round(home.GetSupplies()).ToString() + ", price " + price.ToString() + "; " + why);
      home.SetSupplies(home.GetSuppliesMax());
      Again();
      if (Recruit()) { Enter("recruited", now); return; }
      Unproven("a squad a player recruits a soldier from keeps its task", "no squad on its way, or no player group;" + Squads());
      LeaveBehind(hq, now);
      return;
    }
    if (phase == "recruited")
    {
      if (waited < LOAD_SECONDS) return;
      string robbedNow = robbed.id + " " + robbed.phase + " " + robbed.alive.ToString() + ", " + Waypoints(robbed.group).ToString() + " waypoints; " + (executor.recruits - paid).ToString() + " squads recruited since;" + Squads();
      Check(robbed.alive == 3 && robbed.phase != "player" && robbed.taskId == robbedTask && Waypoints(robbed.group) == 1, "a squad a player recruits a soldier from keeps its task", robbedNow);
      Check(StavkaGroups.AgentOf(recruit).GetParentGroup() == playerGroup.GetSlave() && Waypoints(playerGroup.GetSlave()) == 0, "the recruited soldier stays the player's and gets no order from Stavka");
      Dismiss();
      LeaveBehind(hq, now);
      return;
    }
    if (phase == "hung")
    {
      if (waited < HUNG_SECONDS) return;
      IEntity body;
      if (hung) body = hung.GetControlledEntity();
      if (!body || !marching.group || !marching.group.GetLeaderEntity()) Unproven("a soldier who hangs in a run from danger goes on with the squad", "the soldier or the squad is gone;" + Squads());
      else
      {
        float went = vector.DistanceXZ(hungAt, body.GetOrigin());
        float walked = vector.DistanceXZ(leaderAt, marching.group.GetLeaderEntity().GetOrigin());
        Check(!StavkaHungRun.In(hung) && went > 5, "a soldier who hangs in a run from danger goes on with the squad", "in " + HUNG_SECONDS.ToString() + " s the soldier went " + Math.Round(went).ToString() + " m, the leader " + Math.Round(walked).ToString() + " m; still in that run " + StavkaHungRun.In(hung).ToString() + "; " + marching.id + " " + marching.phase);
      }
      Empty(hq, now);
      return;
    }
    if (phase == "empty")
    {
      if (waited < LOAD_SECONDS) return;
      string emptied = "the truck has " + Aboard().ToString() + "; " + (executor.recruits - paid).ToString() + " squads recruited from " + SHORT.ToString();
      if (sites && Aboard() == 0) Check(executor.recruits == paid, "while the engineer truck is empty the HQ keeps a load for it", emptied);
      else Unproven("while the engineer truck is empty the HQ keeps a load for it", emptied + "; a site for a build " + sites.ToString());
      home.SetSupplies(home.GetSuppliesMax());
      Again();
      Enter("store", now);
      return;
    }
    if (phase == "store")
    {
      if (waited < LOAD_SECONDS) return;
      Check(executor.recruits > paid, "with the truck still empty a full HQ pays a squad", "the truck has " + Aboard().ToString() + "; " + (executor.recruits - paid).ToString() + " squads recruited from " + Math.Round(home.GetSuppliesMax()).ToString());
      Fill(TRUCK_FULL);
      home.SetSupplies(SHORT);
      Again();
      Enter("full", now);
      return;
    }
    if (phase == "full")
    {
      if (waited < LOAD_SECONDS) return;
      Check(executor.recruits > paid, "with the truck full the same supplies pay a squad", "the truck has " + Aboard().ToString() + "; " + (executor.recruits - paid).ToString() + " squads recruited from " + SHORT.ToString());
      Fill(TRUCK_HALF);
      home.SetSupplies(HALF_SHORT);
      least = HALF_SHORT;
      Again();
      Enter("half", now);
      return;
    }
    if (phase == "half")
    {
      StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(engine);
      least = Math.Min(least, home.GetSupplies());
      if (waited > 5 && !construction.listed.IsEmpty()) offered = true;
      if (waited < LOAD_SECONDS) return;
      string half = (executor.recruits - paid).ToString() + " squads recruited from " + HALF_SHORT.ToString() + ", " + Math.Round(least).ToString() + " left; the truck has " + Aboard().ToString() + "; the truck source says " + construction.lastReady;
      if (sites && Aboard() == TRUCK_HALF)
      {
        Check(least >= CREW + BUILD - TRUCK_HALF, "with the truck half empty the squads leave the HQ a crew and what the truck lacks", half);
        Check(offered, "so the next build is still offered", half);
      }
      else Unproven("with the truck half empty the next build is still offered", half + "; a site for a build " + sites.ToString());
      Headroom(aiWorld);
      limit = aiWorld.GetLimitOfActiveAIs();
      aiWorld.SetLimitOfActiveAIs(LOW_LIMIT);
      // The seat starts anew, under the lower limit.
      foreach (StavkaHqSquad earlier : executor.squads) Delete(earlier);
      Again();
      Enter("seat", now);
      return;
    }
    if (phase == "seat")
    {
      home.SetSupplies(home.GetSuppliesMax());
      int soldiers;
      foreach (StavkaHqSquad squad : executor.squads) soldiers += squad.alive;
      most = Math.Max(most, soldiers);
      if (waited < WATCH_SECONDS) return;
      Check(most > 0 && most <= LOW_LIMIT / 4, "with supplies for more, a seat's soldiers are at most a quarter of the engine's limit",
        most.ToString() + " soldiers of " + LOW_LIMIT.ToString() + " on three tasks; active " + aiWorld.GetCurrentNumOfActiveAIs().ToString() + ";" + Squads());
      aiWorld.SetLimitOfActiveAIs(limit);
      home.SetSupplies(0);
      Take(now);
      return;
    }
    if (phase == "arrive")
    {
      home.SetSupplies(0);
      foreach (StavkaHqSquad there : executor.squads) if (there.phase == "holding" && there.target == taken && there.alive > 0) stood.Insert(there);
      if (stood.IsEmpty())
      {
        if (waited < ARRIVE_SECONDS) return;
        Unproven("a squad in the area holds the base its side takes", "the squad did not arrive in " + ARRIVE_SECONDS.ToString() + " s;" + Squads());
        Losses(now);
        return;
      }
      before = taken.GetFaction();
      taken.SetFaction(hq.OwnFaction());
      Enter("taken", now);
      return;
    }
    if (phase == "taken")
    {
      home.SetSupplies(0);
      if (waited < 5) return;
      StavkaHqSquad stayer;
      foreach (StavkaHqSquad left : executor.squads) if (left.phase == "holding" && left.target == taken && left.alive > 0) stayer = left;
      Check(Holding(taken) == 1 && stood.Contains(stayer), "one squad stays at the base its side took, one that stood there", StavkaHqSquads.OwnerOf(taken) + " has it; " + stood.Count().ToString() + " stood there;" + Squads());
      if (stayer) holder = stayer;
      else holder = stood[0];
      // From here the same for every version: one squad, at the base, with no
      // task, 120 s short of the time it holds a base at least.
      foreach (StavkaHqSquad other : executor.squads) if (other != holder) Delete(other);
      if (holder.phase != "holding") Put(now);
      // Long enough at the base now; but the tasks rest, as after four squads each.
      holder.heldSince = now - 400;
      foreach (string restingId, StavkaHqTask resting : executor.tasks) resting.restUntil = now + 900;
      Asked(now);
      Enter("rest", now);
      return;
    }
    if (phase == "rest")
    {
      home.SetSupplies(0);
      if (waited < 90 && holder.phase == "holding") return;
      Check(holder.phase == "holding" && holder.target == taken && holder.taskId.IsEmpty(), "a garrison is not sent to a task that rests because four squads were recruited for it", "after " + Math.Round(waited).ToString() + " s:" + Squads());
      foreach (string openId, StavkaHqTask open : executor.tasks) open.restUntil = 0;
      Put(now);
      holder.heldSince = now - 180;
      stayed = true;
      Enter("hold", now);
      return;
    }
    if (phase == "hold")
    {
      home.SetSupplies(0);
      if (waited < 90) { stayed = stayed && holder.phase == "holding" && holder.target == taken; return; }
      if (stayed && holder.phase == "holding" && waited < 150) return;
      Check(stayed, "a squad does not leave a base its side took in the first minutes, though two tasks have no squad");
      Check(holder.phase == "moving" && !holder.taskId.IsEmpty(), "it leaves a quiet base for a task no other squad can be had for", "after " + Math.Round(waited).ToString() + " s:" + Squads());
      Put(now);
      taken.SetFaction(before);
      Enter("lost", now);
      return;
    }
    if (phase == "lost")
    {
      home.SetSupplies(0);
      if (waited < 5) return;
      Check(holder.alive > 0 && !(holder.phase == "holding" && holder.target == taken), "a squad does not go on holding a base its side lost", StavkaHqSquads.OwnerOf(taken) + " has it;" + Squads());
      Losses(now);
      return;
    }
    if (phase == "losses" || phase == "rested")
    {
      home.SetSupplies(home.GetSuppliesMax());
      foreach (StavkaHqSquad doomed : executor.squads)
      {
        if (doomed.phase != "lost" && (doomed.alive == 4 || now - doomed.recruitedAt > 12)) Delete(doomed);
      }
      if (phase == "rested")
      {
        if (executor.ledger.Count() == paid && waited < 30) return;
        Check(executor.ledger.Count() > paid, "when that time is over the task gets squads again");
        Finish("complete");
        return;
      }
      if (waited < LOSSES_SECONDS) return;
      map<string, int> perTask = new map<string, int>();
      int worst;
      string line;
      for (int i = paid; i < executor.ledger.Count(); i++) perTask.Set(executor.ledger[i].forTask, perTask.Get(executor.ledger[i].forTask) + 1);
      foreach (string taskId, int count : perTask) { worst = Math.Max(worst, count); line += " " + taskId + " " + count.ToString() + ";"; }
      Check(worst == 4, "squads that die at one task are replaced twice, then no more are recruited for it", "in " + LOSSES_SECONDS.ToString() + " s:" + line);
      Check(perTask.Count() >= 2, "the other task gets its squads too", perTask.Count().ToString() + " tasks were recruited for");
      paid = executor.ledger.Count();
      foreach (string restedId, StavkaHqTask rested : executor.tasks) rested.restUntil = 0;
      Enter("rested", now);
    }
  }

  // The seat may recruit at once, whatever it was refused before.
  void Again()
  {
    paid = executor.recruits;
    executor.nextRecruit = 0;
    executor.nextSeize = 0;
  }

  void LeaveBehind(StavkaHq hq, float now)
  {
    if (Hang()) { Enter("hung", now); return; }
    Unproven("a soldier who hangs in a run from danger goes on with the squad", "no squad on its way;" + Squads());
    Empty(hq, now);
  }

  // A third task, a squad's price and a load at the HQ, and no load aboard. The
  // squads so far go: left alone they could take a near base before the run is
  // over, and then a task is gone and a squad is free.
  void Empty(StavkaHq hq, float now)
  {
    foreach (StavkaHqSquad earlier : executor.squads) Delete(earlier);
    MakeTask(hq, targets[2]);
    Fill(0);
    home.SetSupplies(SHORT);
    Again();
    Enter("empty", now);
  }

  // What the seat's own code answers about this squad, asked within one tick and
  // everything put back: whether it leaves its base for a task, or is a crew.
  void Asked(float now)
  {
    StavkaHqTask lesser;
    foreach (string taskId, StavkaHqTask task : executor.tasks) if (task.live && !task.base.IsControlPoint()) lesser = task;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent point;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases) if (base.IsControlPoint() && base != taken) point = base;
    if (lesser && point)
    {
      Check(executor.Spare(lesser, now) == holder, "a squad that has held its base long enough may leave it for a task", Squads());
      StavkaHqSquads.s_StavkaFights = holder.id;
      Check(!executor.Spare(lesser, now), "not while it fights (SIMULATED)");
      StavkaHqSquads.s_StavkaFights = "";
      holder.target = point;
      Check(!executor.Spare(lesser, now), "nor from a control point for a base that is none", StavkaHqSquads.BaseLabel(point) + " for " + StavkaHqSquads.BaseLabel(lesser.base));
      holder.target = taken;
    }
    else Unproven("a garrison stays at a control point and in a fight", "no such task or no control point");
    holder.phase = "idle";
    vector near = home.GetOwner().GetOrigin();
    string far = Math.Round(vector.DistanceXZ(executor.Position(holder), near)).ToString() + " m from the HQ";
    string why;
    SCR_CampaignMilitaryBaseComponent payer;
    int price;
    Again();
    Fill(TRUCK_FULL);
    home.SetSupplies(0);
    Check(executor.WorkerAvailable(near, why, payer, price) && !payer, "a free squad far away is a build's crew when the HQ cannot pay another", far + "; " + why);
    home.SetSupplies(home.GetSuppliesMax());
    Check(executor.WorkerAvailable(near, why, payer, price) && payer == home && price == CREW, "when it can, a new one is recruited there", far + "; price " + price.ToString() + "; " + why);
    Check(executor.IdleNear(near) == holder, "the seat knows it as free");
    StavkaHqSquads.s_StavkaFights = holder.id;
    Check(!executor.IdleNear(near), "not while it fights (SIMULATED), for a crew");
    StavkaHqSquads.s_StavkaFights = "";
    home.SetSupplies(0);
    holder.phase = "holding";
  }

  // Put the squad at the base it held, with no task, as a capture leaves it.
  void Put(float now)
  {
    executor.ClearOwn(holder);
    holder.phase = "holding";
    holder.target = taken;
    holder.taskId = "";
    holder.heldSince = now;
  }

  // Two squads on one task, the later recruited in the base's area and the
  // other on its way. If the seat has its two on two tasks, the second is sent
  // to the first's.
  void Take(float now)
  {
    foreach (string taskId, StavkaHqTask task : executor.tasks)
    {
      if (!taken && executor.SquadsOn(taskId) == 2) taken = task.base;
    }
    StavkaHqSquad lead;
    foreach (StavkaHqSquad second : executor.squads)
    {
      if (taken || second.alive == 0 || !executor.LiveTask(second.taskId)) continue;
      if (!lead) { lead = second; continue; }
      executor.Seize(second, lead.taskId, now, false);
      if (second.target == lead.target) taken = lead.target;
    }
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.target == taken) holder = squad;
    }
    if (!taken || !holder) { Unproven("a squad in the area holds the base its side takes", "no task has two squads;" + Squads()); Losses(now); return; }
    foreach (StavkaHqSquad other : executor.squads) if (other.target != taken) Delete(other);
    if (Holding(taken) == 0) MoveTo(holder);
    Enter("arrive", now);
  }

  // Every squad from here on dies as soon as it is complete.
  void Losses(float now)
  {
    foreach (StavkaHqSquad squad : executor.squads) Delete(squad);
    foreach (string taskId, StavkaHqTask task : executor.tasks) { task.recruits = 0; task.restUntil = 0; }
    paid = executor.ledger.Count();
    executor.nextRecruit = 0;
    executor.nextSeize = 0;
    Enter("losses", now);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-limits-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqLimitsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
