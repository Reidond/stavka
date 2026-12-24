// Players and Stavka at the same Establish task, enabled only by the
// authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqTogether 1
//   [-stavkaSmokeHqFaction US|USSR]            (default US)
//   [-stavkaSmokeHqTogetherCase layout|beside|task|removed|lost]
//                                              (default: all but lost, in this order)
//   [-stavkaSmokeMinutes N]                    (default 80; the wall on world time)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// Every player here is SIMULATED, with the calls the game makes for one. The
// rest is the production path behind the acceptance transport. Each case has a
// delivery of its own; a delivery that fails before its case came up is
// followed by another site.
//
//   layout   a player commander cancels the Establish task while its paid
//            layout is partly built (the two calls of
//            SCR_FactionCommanderPlayerComponent.RpcAsk_CancelTask). The same
//            place is chosen again: that layout must be built, with nothing
//            placed or charged a second time. The finished HQ must belong to
//            its own base, not to the truck, and as it is dismantled (the calls
//            of SCR_CampaignBuildingDisassemblyUserAction) the refund must not
//            go to the truck.
//   beside   as the crew sits in the truck, a player's HQ layout stands 60 m from
//            Stavka's HQ point (the game's layout, told to the task as a
//            player's placement). Stavka must place none beside it, and the
//            task must stay until that layout is gone.
//   task     as the crew sits in the truck, a soldier stands in for a player's group
//            on the task (the game's own list of assignees) and the truck is a
//            player's (SCR_VehicleSpawnProtectionComponent.GetVehicleOwner). A
//            side has one such truck: the task must stay. Nobody ever comes, so
//            after 600 s (StavkaHqConstruction.LEFT_SECONDS) Stavka must cancel
//            it through the game.
//   removed  a player takes the paid layout down. The reason the Commander gets
//            must say nothing of lost supplies, and the refund must lie at the
//            place, as for a layout a player placed.
//   lost     as task, but the truck is destroyed before the crew is in it: the
//            task must stay all the same. The side has no other truck after
//            that, so this case runs alone.
//
// The headquarters and the truck are filled up between the cases (FORCED). The
// result is $profile:stavka-hq-together-smoke-result.json.
class StavkaHqTogetherSmoke
{
  static const int FAKE_PLAYER_ID = 4247;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float TASK_SECONDS = 30;
  // The longest back-off of construction's and time to find sites after it.
  static const float OPTION_SECONDS = 600;
  static const float DRIVE_SECONDS = 20 * 60;
  static const float BUILT_SECONDS = 25 * 60;
  static const float STAND_IN_METRES = 60;
  static const float STAYS_SECONDS = 15;
  static const float LEFT_SECONDS = 600;
  static const float LEFT_MARGIN = 30;
  static const int CATALOG = 500;
  static const int SELECTIONS = 12;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  ref array<string> cases = {"layout", "beside", "task", "removed"};
  int caseIndex;
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float wall = 80 * 60;
  float startedAt = -1;
  float lastStep;
  // settle | control | option | task | drive | again | provider | dismantled |
  // beside | stays | freed | kept | bound | removed
  string phase = "settle";
  float phaseAt;
  int selections;
  string taskId;

  IEntity truck;
  float box = -1;
  // layout: the task the layout was placed for, the layout, its build value as
  // that task was cancelled, and whether the next task was judged.
  string firstTask;
  IEntity layout;
  float valueAt;
  bool judged;
  float baseSupplies;
  SCR_CampaignMilitaryBaseComponent builtBase;
  // beside: the player's layout.
  IEntity standIn;
  // task: who is on it, and since when Stavka is through with it.
  ref SCR_TaskExecutor assignee;
  float endedAt;
  // removed: where the layout stood, and the supplies in crates there.
  vector place;
  float crate;
  float cratesBefore;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqTogether", value) && value == "1";
  }

  void StavkaHqTogetherSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    string named;
    if (System.GetCLIParam("stavkaSmokeHqTogetherCase", named) && (cases.Contains(named) || named == "lost")) cases = {named};
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-together-smoke";
    shared.missionId = "everon-hq-together-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    config.hqConstruction = true;
    wire = new StavkaFixtureTransport();
    wire.reportEndedTasks = true;
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
    Log("faction " + engine + ", " + cases.Count().ToString() + " case(s) from " + cases[0] + ", wall " + wall.ToString() + " s; every player is simulated.");
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqTogetherSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqTogetherSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqTogetherSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Log(string line)
  {
    Print("[StavkaHqTogetherSmoke] " + Math.Round(StavkaHqSquads.Now()).ToString() + " s: " + line, LogLevel.NORMAL);
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Log("phase " + next + ".");
  }

  bool Late(float now, float limit, string label, string detail = "")
  {
    if (now - phaseAt <= limit) return false;
    Check(false, label, "not within " + limit.ToString() + " s; " + detail);
    Finish(phase + " timed out");
    return true;
  }

  string Case()
  {
    if (caseIndex < cases.Count()) return cases[caseIndex];
    return "";
  }

  void NextCase(float now)
  {
    caseIndex++;
    if (caseIndex >= cases.Count())
    {
      string valid = StavkaHqConstructionChecks.RunValid();
      Check(valid.IsEmpty(), "no build marked the run invalid", valid);
      Finish("every case came up");
      return;
    }
    Clear();
    Enter("option", now);
  }

  // A case that failed leaves an unbuilt layout, and there may be no site but
  // that one: the next case starts without it.
  void Clear()
  {
    SCR_CampaignBuildingManagerComponent manager = StavkaHqConstruction.Manager();
    if (!manager) return;
    array<IEntity> left = {};
    foreach (SCR_CampaignBuildingCompositionComponent hq : manager.GetHQBuildingCompositions())
    {
      if (hq && !hq.IsCompositionSpawned()) left.Insert(hq.GetOwner());
    }
    foreach (IEntity unbuilt : left)
    {
      Log("FORCED: the unbuilt HQ layout at " + unbuilt.GetOrigin().ToString() + ", left by the last case, is taken away.");
      SCR_EntityHelper.DeleteEntityAndChildren(unbuilt);
    }
  }

  // ---------------------------------------------------------------- the world

  StavkaHqBuild Build()
  {
    return StavkaHqConstructionChecks.Build(engine, taskId);
  }

  bool TaskLive()
  {
    return StavkaHqConstruction.Live(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
  }

  static SCR_CampaignBuildingCompositionComponent Composition(IEntity entity)
  {
    if (!entity) return null;
    return SCR_CampaignBuildingCompositionComponent.Cast(entity.FindComponent(SCR_CampaignBuildingCompositionComponent));
  }

  static bool Offered(StavkaHq hq, string siteId)
  {
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "establish" && option.id == siteId) return true;
    }
    return false;
  }

  // The site to choose next: the one nearest to the layout to be taken up
  // again and within the game's establish radius of it, else the first with no
  // unbuilt HQ layout within the game's base distance.
  StavkaHqSite Site(StavkaHq hq)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    SCR_CampaignBuildingManagerComponent manager = StavkaHqConstruction.Manager();
    if (!live || !manager) return null;
    array<SCR_CampaignBuildingCompositionComponent> hqs = manager.GetHQBuildingCompositions();
    StavkaHqSite chosen;
    float best = 100;
    foreach (StavkaHqSite site : live.listed)
    {
      if (!Offered(hq, site.id)) continue;
      if (!firstTask.IsEmpty())
      {
        if (!layout || vector.DistanceXZ(site.position, layout.GetOrigin()) >= best) continue;
        best = vector.DistanceXZ(site.position, layout.GetOrigin());
        chosen = site;
        continue;
      }
      bool beside;
      foreach (SCR_CampaignBuildingCompositionComponent standing : hqs)
      {
        if (standing && !standing.IsCompositionSpawned() && vector.DistanceXZ(standing.GetOwner().GetOrigin(), site.position) <= 450) beside = true;
      }
      if (!beside) return site;
    }
    return chosen;
  }

  // As a commander's menu does it on the server.
  void CommanderCancels()
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!task || !system) return;
    system.SetTaskState(task, SCR_ETaskState.CANCELLED);
    system.DeleteTask(task);
    Log("SIMULATED: a player commander cancels " + taskId + ".");
  }

  // An HQ layout a player laid within the task's radius: spawned as the game's
  // layout with services offline and no provider to charge, and told to the
  // task as the game tells it of a player's placement.
  void StandIn(StavkaHqBuild build, IEntity vehicle)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    SCR_CampaignBuildingManagerComponent manager = StavkaHqConstruction.Manager();
    SCR_EstablishBaseTaskEntity establish = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
    SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(vehicle);
    if (!live || !manager || !establish || !provider) return;
    Resource resource = Resource.Load(live.HqPrefab());
    if (!resource || !resource.IsValid()) return;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    Math3D.MatrixIdentity4(parameters.Transform);
    parameters.Transform[3] = build.placePos + Vector(STAND_IN_METRES, 0, 0);
    SCR_TerrainHelper.SnapAndOrientToTerrain(parameters.Transform, GetGame().GetWorld(), true);
    SCR_EditorLinkComponent.IgnoreSpawning(true);
    SCR_ServicePointComponent.SpawnAsOffline(true);
    standIn = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters);
    SCR_ServicePointComponent.SpawnAsOffline(false);
    SCR_EditorLinkComponent.IgnoreSpawning(false);
    if (!standIn) return;
    SCR_EditableEntityComponent editable = SCR_EditableEntityComponent.Cast(standIn.FindComponent(SCR_EditableEntityComponent));
    if (editable) establish.StavkaPlacedHq(manager.GetCompositionId(live.HqPrefab()), editable, provider);
    Log("SIMULATED: a player's HQ layout stands " + Math.Round(vector.DistanceXZ(standIn.GetOrigin(), build.placePos)).ToString() + " m from Stavka's HQ point for " + taskId + "; the task holds a layout Stavka did not place: " + establish.StavkaOthersHq().ToString() + ".");
  }

  void StandInGoes()
  {
    if (standIn) SCR_EntityHelper.DeleteEntityAndChildren(standIn);
    standIn = null;
    Log("SIMULATED: the player's HQ layout is gone.");
  }

  IEntity Soldier()
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (!executor) return null;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      foreach (IEntity member : squad.members)
      {
        if (StavkaHqSquads.Alive(member)) return member;
      }
    }
    return null;
  }

  int Assignees()
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (!task) return 0;
    return task.GetTaskAssigneeCount();
  }

  void PlayerLeaves()
  {
    SCR_VehicleSpawnProtectionComponent.s_StavkaTaken = null;
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (task && assignee) task.RemoveTaskAssignee(assignee, false);
    assignee = null;
    Log("SIMULATED: nobody is on " + taskId + " any more and the truck is nobody's.");
  }

  // The supplies in the crates the game puts down for a refund that has no
  // provider (SCR_CampaignBuildingManagerComponent.SpawnCustomResourceHolder).
  float Crates(vector at)
  {
    crate = 0;
    GetGame().GetWorld().QueryEntitiesBySphere(at, 10, AddCrate);
    return crate;
  }

  protected bool AddCrate(IEntity entity)
  {
    if (!entity || !entity.GetPrefabData() || !entity.GetPrefabData().GetPrefabName().Contains("SupplyCrate")) return true;
    SCR_ResourceComponent resources = SCR_ResourceComponent.FindResourceComponent(entity);
    if (!resources) return true;
    SCR_ResourceContainer container = resources.GetContainer(EResourceType.SUPPLIES);
    if (container) crate += container.GetResourceValue();
    return true;
  }

  string Box()
  {
    return "the truck's box " + Math.Round(box).ToString() + " -> " + Math.Round(StavkaHqConstruction.Supplies(truck)).ToString();
  }

  bool BoxSame()
  {
    return Math.AbsFloat(StavkaHqConstruction.Supplies(truck) - box) < 0.5;
  }

  // ---------------------------------------------------------------- the run

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - startedAt > wall) { Finish("wall " + wall.ToString() + " s"); return; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (!bridge || !bridge.hq || !bridge.active) { Check(false, "the bridge keeps running"); Finish("the bridge stopped"); return; }
    StavkaHq hq = bridge.hq;
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      Check(hq.SquadsAccepted() && hq.ConstructionAccepted(), "the connect declared squads and construction and was accepted");
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (hq.InControl()) Enter("option", now);
      else Late(now, CONTROL_SECONDS, "a tick reply in mode llm puts Stavka in control of the seat");
      return;
    }
    if (phase == "option") { Choose(hq, now); return; }
    if (phase == "task") { Made(now); return; }
    StavkaHqBuild build = Build();
    if (!build) { Check(false, "construction keeps the build " + taskId); Finish("build gone"); return; }
    string second = StavkaHqConstructionChecks.NoSecondEstablish(engine);
    if (!second.IsEmpty()) { Check(false, "never two live Establish tasks", second); Finish("two tasks"); return; }
    if (phase == "drive") Drive(build, now);
    else if (phase == "again") Again(build, now);
    else if (phase == "provider") Provider(build, now);
    else if (phase == "dismantled") Dismantled(now);
    else if (phase == "beside") Beside(build, now);
    else if (phase == "stays") Stays(now);
    else if (phase == "freed") Freed(now);
    else if (phase == "kept") Kept(build, now);
    else if (phase == "bound") Bound(build, now);
    else if (phase == "removed") Removed(build, now);
  }

  void Choose(StavkaHq hq, float now)
  {
    StavkaHqBuild last = Build();
    if (last && !last.done) return;
    Fill(hq);
    StavkaHqSite site = Site(hq);
    if (!site || selections >= SELECTIONS)
    {
      if (now - phaseAt <= OPTION_SECONDS && selections < SELECTIONS) return;
      if (!firstTask.IsEmpty()) Unproven("layout: the place of a paid layout is offered again", "not within " + OPTION_SECONDS.ToString() + " s");
      Finish("no Establish option for case " + Case());
      return;
    }
    selections++;
    wire.Queue("hq-together-smoke-" + selections.ToString(), site.id, hq.revision);
    taskId = "";
    string note = "";
    if (!firstTask.IsEmpty()) note = ", " + Math.Round(vector.DistanceXZ(site.position, layout.GetOrigin())).ToString() + " m from the paid layout of " + firstTask;
    Log("case " + Case() + ": the fixture selects " + site.id + " at r" + hq.revision.ToString() + note + ".");
    Enter("task", now);
  }

  // FORCED: the headquarters is full, and so is the truck once it has done its
  // part: no case waits for supplies or for a drive to fetch them. Not while a
  // layout waits to be taken up again: what that costs is the question.
  void Fill(StavkaHq hq)
  {
    SCR_CampaignMilitaryBaseComponent home = hq.OwnFaction().GetMainBase();
    float had;
    if (home) had = home.GetSupplies();
    if (home && had < 1000) home.AddSupplies(1000);
    if (home && home.GetSupplies() > had) Log("FORCED: the headquarters had " + Math.Round(had).ToString() + " supplies and has " + Math.Round(home.GetSupplies()).ToString() + ".");
    if (!truck || !firstTask.IsEmpty() || StavkaHqConstruction.Supplies(truck) >= CATALOG) return;
    SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(truck);
    if (provider) SCR_ResourceComponent.FindResourceComponent(provider.GetOwner()).GetContainer(EResourceType.SUPPLIES).SetResourceValue(800);
    Log("FORCED: the truck holds " + Math.Round(StavkaHqConstruction.Supplies(truck)).ToString() + " supplies.");
  }

  void Made(float now)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    if (live)
    {
      foreach (StavkaHqBuild candidate : live.builds)
      {
        if (!candidate.done) taskId = candidate.taskId;
      }
    }
    if (taskId.IsEmpty()) { Late(now, TASK_SECONDS, "the selection makes the game's Establish task"); return; }
    Log("the task is " + taskId + ".");
    judged = false;
    if (firstTask.IsEmpty()) Enter("drive", now);
    else Enter("again", now);
  }

  // On the way to what the case needs.
  void Drive(StavkaHqBuild build, float now)
  {
    if (build.done)
    {
      if (build.placeAttempted || TaskLive()) { Check(false, Case() + ": " + taskId + " stays open until its case came up", build.doneWhy + " (" + build.doneDetail + ")"); Finish("the build ended early"); return; }
      Log("the delivery for " + taskId + " failed (" + build.doneDetail + "); another site is asked for.");
      Enter("option", now);
      return;
    }
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed;
    bool offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held);
    bool underWay = !build.truck && crewed && vehicle;
    if (Case() == "beside" && underWay)
    {
      truck = vehicle;
      box = StavkaHqConstruction.Supplies(truck);
      StandIn(build, truck);
      if (!standIn) { Check(false, "beside: a player's layout stands there"); Finish("no stand-in"); return; }
      Enter("beside", now);
      return;
    }
    if ((Case() == "task" && underWay) || (Case() == "lost" && vehicle && group && !crewed && !build.truck))
    {
      truck = vehicle;
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      IEntity soldier = Soldier();
      if (!task || !soldier) return;
      assignee = SCR_TaskExecutor.FromEntity(soldier);
      task.AddTaskAssignee(assignee, false);
      string fate = "is player #" + FAKE_PLAYER_ID.ToString() + "'s";
      if (Case() == "task") SCR_VehicleSpawnProtectionComponent.s_StavkaTaken = truck;
      else
      {
        SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(truck.FindComponent(SCR_DamageManagerComponent));
        if (damage) damage.Kill(Instigator.CreateInstigator(null));
        fate = "is destroyed";
      }
      Log("SIMULATED: a soldier stands in for a player's group on " + taskId + " (" + Assignees().ToString() + " assignee), and its truck " + fate + ".");
      endedAt = -1;
      Enter("kept", now);
      return;
    }
    if (build.payment == "paid" && build.composition)
    {
      SCR_CampaignBuildingLayoutComponent placed = StavkaHqConstruction.Layout(build.composition);
      if (Case() == "removed") { Remove(build, now); return; }
      if (Case() == "layout" && placed && build.actions > 0 && placed.GetCurrentBuildValue() > 0)
      {
        truck = build.truck;
        box = StavkaHqConstruction.Supplies(truck);
        layout = build.composition;
        valueAt = placed.GetCurrentBuildValue();
        firstTask = taskId;
        Log("layout: " + taskId + " has its paid layout at build value " + valueAt.ToString() + "/" + placed.GetToBuildValue().ToString() + "; " + build.charges.ToString() + " charge(s), " + build.charged.ToString() + ".");
        CommanderCancels();
        Enter("option", now);
        return;
      }
      if (Case() == "beside" || Case() == "task") { Log(Case() + ": the truck arrived before its case could come up; the task is cancelled."); CommanderCancels(); Enter("option", now); return; }
    }
    Late(now, DRIVE_SECONDS, Case() + ": the delivery gets as far as its case", "stage " + stage + ", payment " + build.payment);
  }

  // ---------------------------------------------------------------- layout

  void Again(StavkaHqBuild build, float now)
  {
    string label = "layout: the paid layout is built on for the next task; none is placed beside it and nothing is charged again";
    if (!judged && build.payment == "paid")
    {
      judged = true;
      bool same = build.composition == layout;
      string found = "it is the same layout, " + build.charges.ToString() + " charge(s) in all, build value " + valueAt.ToString() + " -> " + StavkaHqConstructionChecks.BuildValue(engine, taskId).ToString();
      if (!same) found = "another layout stands " + Math.Round(vector.DistanceXZ(build.composition.GetOrigin(), layout.GetOrigin())).ToString() + " m from the first one, and the game charged " + Math.Round(build.charged).ToString() + " more";
      Check(same && build.charges == 1 && BoxSame() && StavkaHqConstructionChecks.BuildValue(engine, taskId) >= valueAt, label, found + "; " + Box());
    }
    if (build.done && build.doneWhy != "placed_built")
    {
      if (build.placeAttempted || judged) { Check(false, "layout: the HQ is built and the game makes its base", build.doneWhy + " (" + build.doneDetail + ")"); Finish("the build ended early"); return; }
      Log("the delivery for " + taskId + " failed (" + build.doneDetail + "); the same place is asked for again.");
      Enter("option", now);
      return;
    }
    string why = StavkaHqConstructionChecks.Built(engine, taskId);
    if (!why.IsEmpty() || build.doneWhy != "placed_built")
    {
      Late(now, BUILT_SECONDS, "layout: the HQ is built and the game makes its base", why + " " + build.doneWhy);
      return;
    }
    Check(true, "layout: the HQ is built and the game makes its base", taskId + " " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + " " + Math.Round(now - phaseAt).ToString() + " s after it was chosen; " + Box());
    firstTask = "";
    Enter("provider", now);
  }

  // Whom the game would refund: the composition's provider.
  void Provider(StavkaHqBuild build, float now)
  {
    SCR_CampaignBuildingCompositionComponent composition = Composition(build.composition);
    builtBase = build.madeBase;
    if (!composition || !builtBase) { Check(false, "layout: the finished HQ stands"); Finish("no HQ"); return; }
    SCR_CampaignBuildingProviderComponent master = builtBase.GetMasterProvider();
    IEntity owner = composition.GetProviderEntity();
    bool own = master && owner == master.GetOwner();
    if (!own && now - phaseAt < 20) return;
    SCR_CampaignBuildingProviderComponent trucks = StavkaHqConstruction.Provider(truck);
    string whose = "nobody's";
    if (own) whose = "its base's";
    else if (owner && trucks && owner == trucks.GetOwner()) whose = "the truck's";
    else if (owner) whose = "another's";
    Check(own, "layout: the finished HQ belongs to its own base, as one a player built", "it is " + whose);
    box = StavkaHqConstruction.Supplies(truck);
    baseSupplies = builtBase.GetSupplies();
    SCR_EditableEntityComponent editable = SCR_EditableEntityComponent.Cast(build.composition.GetRootParent().FindComponent(SCR_EditableEntityComponent));
    if (!editable) { Check(false, "layout: the finished HQ can be dismantled"); Finish("no editable entity"); return; }
    place = build.composition.GetOrigin();
    Log("SIMULATED: a player dismantles the finished HQ, " + Math.Round(vector.Distance(truck.GetOrigin(), build.composition.GetOrigin())).ToString() + " m from the truck.");
    editable.Delete(true, true);
    Enter("dismantled", now);
  }

  void Dismantled(float now)
  {
    if (now - phaseAt < 3) return;
    string there = "the base is gone";
    if (builtBase) there = "the base's supplies " + Math.Round(baseSupplies).ToString() + " -> " + Math.Round(builtBase.GetSupplies()).ToString();
    there += ", " + Math.Round(Crates(place)).ToString() + " in crates at the place";
    Check(BoxSame(), "layout: the refund for the dismantled HQ does not go to the truck", Box() + "; " + there);
    if (builtBase) RplComponent.DeleteRplEntity(builtBase.GetOwner(), false);
    NextCase(now);
  }

  // ---------------------------------------------------------------- beside

  void Beside(StavkaHqBuild build, float now)
  {
    string label = "beside: Stavka places no HQ beside the one a player is building";
    if (build.placeAttempted)
    {
      if (build.payment == "pending" && now - build.placedAt < 10) return;
      float metres = -1;
      if (build.composition && standIn) metres = Math.Round(vector.DistanceXZ(build.composition.GetOrigin(), standIn.GetOrigin()));
      Check(false, label, "it placed one " + metres.ToString() + " m from the player's; the game charged " + Math.Round(build.charged).ToString() + "; " + Box());
      CommanderCancels();
      StandInGoes();
      NextCase(now);
      return;
    }
    if (!build.done) { Late(now, DRIVE_SECONDS, "beside: the truck reaches the place"); return; }
    if (build.doneWhy != "player")
    {
      Log("the delivery for " + taskId + " failed (" + build.doneDetail + "); the case is tried again.");
      StandInGoes();
      Enter("option", now);
      return;
    }
    Check(BoxSame() && build.charges == 0, label, build.doneDetail + "; " + Box());
    Enter("stays", now);
  }

  void Stays(float now)
  {
    if (now - phaseAt < STAYS_SECONDS) return;
    Check(TaskLive(), "beside: the task stays with the player who builds there", Math.Round(now - phaseAt).ToString() + " s after Stavka stopped");
    StandInGoes();
    Enter("freed", now);
  }

  void Freed(float now)
  {
    if (TaskLive()) { Late(now, TASK_SECONDS, "beside: once the player's layout is gone, Stavka ends the task"); return; }
    Check(true, "beside: once the player's layout is gone, Stavka ends the task", StavkaHqConstructionChecks.TaskOutcome(engine, taskId));
    NextCase(now);
  }

  // ---------------------------------------------------------------- task

  void Kept(StavkaHqBuild build, float now)
  {
    if (!build.done)
    {
      if (now - phaseAt < 240) return;
      Log(Case() + ": " + taskId + " was not ended without the truck; another one may be on its way. The task is cancelled.");
      Unproven(Case() + ": the task stays under a group that is on it", "another truck was free");
      CommanderCancels();
      PlayerLeaves();
      NextCase(now);
      return;
    }
    if (endedAt < 0) endedAt = now;
    if (TaskLive() && now - endedAt < STAYS_SECONDS) return;
    string how = "Stavka stopped " + Math.Round(endedAt - phaseAt).ToString() + " s after it lost the truck: " + build.doneWhy + " (" + build.doneDetail + "); the game's task " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + ", " + Assignees().ToString() + " assignee";
    string label = "task: with the truck taken by a player and no other to be had, the task stays under the group that is on it";
    if (Case() == "lost") label = "lost: with Stavka's truck destroyed the task stays under the group that is on it";
    if (Check(TaskLive(), label, how) && Case() == "task") { Enter("bound", now); return; }
    if (TaskLive()) CommanderCancels();
    PlayerLeaves();
    NextCase(now);
  }

  void Bound(StavkaHqBuild build, float now)
  {
    string label = "task: a task nobody comes to ends " + LEFT_SECONDS.ToString() + " s later";
    float since = now - endedAt;
    if (TaskLive() && since <= LEFT_SECONDS + LEFT_MARGIN) return;
    Check(!TaskLive() && since >= LEFT_SECONDS - 5, label, "live " + TaskLive().ToString() + " after " + Math.Round(since).ToString() + " s, " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId));
    if (TaskLive()) CommanderCancels();
    PlayerLeaves();
    NextCase(now);
  }

  // ---------------------------------------------------------------- removed

  void Remove(StavkaHqBuild build, float now)
  {
    truck = build.truck;
    box = StavkaHqConstruction.Supplies(truck);
    place = build.composition.GetOrigin();
    SCR_EditableEntityComponent editable = SCR_EditableEntityComponent.Cast(build.composition.FindComponent(SCR_EditableEntityComponent));
    if (!editable) return;
    // An earlier case may have left one there.
    cratesBefore = Crates(place);
    Log("SIMULATED: a player takes the paid layout of " + taskId + " down.");
    editable.Delete(true, true);
    Enter("removed", now);
  }

  void Removed(StavkaHqBuild build, float now)
  {
    if (!build.done || now - phaseAt < 3) { Late(now, TASK_SECONDS, "removed: the build ends"); return; }
    if (TaskLive()) { Late(now, TASK_SECONDS, "removed: the task ends"); return; }
    if (now - phaseAt < 10 && !wire.Saw("/api/tick", "Stavka cancelled it: " + build.doneDetail)) return;
    float crates = Crates(place);
    string where = Box() + ", in crates at the place " + Math.Round(cratesBefore).ToString() + " -> " + Math.Round(crates).ToString();
    Check(wire.Saw("/api/tick", "Stavka cancelled it: " + build.doneDetail) && !build.doneDetail.Contains("lost"), "removed: the Commander is told why, and nothing of lost supplies", build.doneDetail + "; " + where);
    Check(BoxSame() && Math.AbsFloat(crates - cratesBefore - CATALOG) < 0.5, "removed: the refund lies at the place, as for a layout a player placed", where);
    NextCase(now);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    SCR_VehicleSpawnProtectionComponent.s_StavkaTaken = null;
    for (int i = caseIndex; i < cases.Count(); i++) Unproven("case " + cases[i], why);
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-together-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine) + ",\"players\":\"simulated\""
        + ",\"world_seconds\":" + Math.Round(StavkaHqSquads.Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqTogetherSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

// SIMULATED, for case task of the run above: the game's own owner of one
// vehicle is a player who is not there.
modded class SCR_VehicleSpawnProtectionComponent
{
  static IEntity s_StavkaTaken;

  override int GetVehicleOwner()
  {
    if (s_StavkaTaken && GetOwner() == s_StavkaTaken) return StavkaHqTogetherSmoke.FAKE_PLAYER_ID;
    return super.GetVehicleOwner();
  }
}
