// A player visits the commander role, leaves Seize tasks behind and goes,
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqVisit 1
//   [-stavkaSmokeUntil capture]   (default: until a squad is under way)
//   [-stavkaSmokeMinutes N]       (default 10; the wall on world time)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// Both seats are held (hq_dual) by real bridges behind the acceptance
// transport. The visits happen on the first side the match gives a base that AI
// alone can take, because one of the map's HQ sites reaches none.
//
// SIMULATED: the role is set with SetFactionCommander and an id no client
// holds, and the visitor's tasks are made, assigned and cancelled with the calls
// the game's own server code ends in when a player commander does it
// (SCR_CampaignFactionCommanderPlayerComponent.
// RpcAsk_CreateCampaignMilitaryBaseTask, SCR_FactionCommanderPlayerComponent.
// RpcAsk_CancelTask, game 1.9.0.42). Only the task's author is missing.
//
//   visit 1  a Seize task on every base the seat listed, and one of the other
//            side on the first of them. Back in the seat, Stavka must be offered
//            every one of those bases, take the visitor's task over instead of
//            making a second one, report it and send a squad.
//   visit 2  the role is taken while a squad works that task, which is then
//            assigned to a group of players. Afterwards the squad works it
//            again and the assignment stands.
//   visit 3  the visitor cancels it and leaves another one, assigned from the
//            start. The cancelled one leaves the seat's list; the other one is
//            offered, taken over and worked, still assigned.
//
// The result is $profile:stavka-hq-visit-smoke-result.json.
class StavkaHqVisitSmoke
{
  static const int FAKE_PLAYER_ID = 4246;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float OPTION_SECONDS = 30;
  static const float VISIT_SECONDS = 5;
  static const float BACK_SECONDS = 10;
  static const float SELECT_SECONDS = 10;
  // One recruitment (15 s, 60 s after a refusal) and four soldiers' spawn.
  static const float SQUAD_SECONDS = 90;

  ref map<string, ref StavkaRuntime> bridges = new map<string, ref StavkaRuntime>();
  ref map<string, ref StavkaFixtureTransport> wires = new map<string, ref StavkaFixtureTransport>();
  // The side that is visited, and the other one.
  string engine;
  string rival;
  StavkaRuntime bridge;
  StavkaFixtureTransport wire;

  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  bool untilCapture;
  float wall = 10 * 60;
  float startedAt = -1;
  float lastStep;
  // settle | control | option | visit1 | back1 | selected1 | squad1 | visit2 |
  // squad2 | visit3 | back3 | selected3 | squad3 | capture
  string phase = "settle";
  float phaseAt;

  // The seat's Seize options before the first visit, as "id;id;", and the base
  // the run is about.
  string listed;
  string optionId;
  string targetId;
  SCR_CampaignMilitaryBaseComponent target;
  // The visitor's task on that base, the one before it and the other side's.
  string taskId;
  string oldTaskId;
  string rivalTaskId;
  string commandId;
  int sequence;
  int seizeTasks;
  int revision;
  SCR_AIGroup players;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqVisit", value) && value == "1";
  }

  void StavkaHqVisitSmoke()
  {
    string value;
    if (System.GetCLIParam("stavkaSmokeMinutes", value) && value.ToInt() > 0) wall = value.ToInt() * 60;
    untilCapture = System.GetCLIParam("stavkaSmokeUntil", value) && value == "capture";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-visit-smoke";
    shared.missionId = "everon-hq-visit-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    array<string> engines = {"US", "USSR"};
    foreach (string side : engines)
    {
      StavkaConfig config = shared.Side(side);
      config.hqSquads = true;
      StavkaFixtureTransport transport = new StavkaFixtureTransport();
      StavkaRuntime runtime = new StavkaRuntime();
      runtime.transport = transport;
      if (!Check(runtime.Start(config) && runtime.hq != null, side + ": a real bridge holds the seat")) continue;
      bridges.Set(side, runtime);
      wires.Set(side, transport);
    }
  }

  // ---------------------------------------------------------------- report

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqVisitSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqVisitSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqVisitSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Log(string line)
  {
    Print("[StavkaHqVisitSmoke] " + Math.Round(StavkaHqSquads.Now()).ToString() + " s: " + line, LogLevel.NORMAL);
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Log("phase " + next + ".");
  }

  // Fails the run once the phase has lasted longer than `limit`.
  void Late(float now, float limit, string label, string detail = "")
  {
    if (now - phaseAt <= limit) return;
    Check(false, label, "not within " + limit.ToString() + " s; " + detail);
    Finish(phase + " timed out");
  }

  // ---------------------------------------------------------------- the visitor

  void SetCommander(int playerId)
  {
    StavkaHq.Handler().SetFactionCommander(bridge.hq.OwnFaction(), playerId);
    Log("SIMULATED: the " + engine + " commander is set to #" + playerId.ToString() + ".");
  }

  // The Seize task a player commander of this side makes on a base.
  string PlayerTask(string side, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(side));
    string id = string.Format(SCR_CampaignFactionCommanderPlayerComponent.CAMPAIGN_MILITARY_BASE_TASK_ID, side, base.GetCallsign(), SCR_FactionCommanderPlayerComponent.GenerateTaskID());
    SCR_CampaignMilitaryBaseTaskEntity task = SCR_CampaignMilitaryBaseTaskEntity.Cast(system.CreateTask(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_PREFAB, id, "", "", base.GetOwner().GetOrigin()));
    if (!task) return "";
    task.SetTaskName(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_NAME, {base.GetFormattedBaseNameWithCallsign(faction)});
    task.SetTaskDescription(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_DESC);
    task.SetMilitaryBaseCallSign(base.GetCallsign());
    system.SetTaskOwnership(task, SCR_ETaskOwnership.EXECUTOR);
    system.SetTaskVisibility(task, SCR_ETaskVisibility.GROUP);
    system.AddTaskFaction(task, side);
    SCR_GroupTaskManagerComponent.GetInstance().SetGroupTask(task, FAKE_PLAYER_ID);
    Log("SIMULATED: the visitor makes " + id + " on " + base.GetBaseName() + " for " + side + ".");
    return id;
  }

  // A group of players of this side is given the task, by the commander. The
  // game has made every playable group of the side one of its executors.
  bool Assign(string id)
  {
    SCR_GroupsManagerComponent groups = SCR_GroupsManagerComponent.GetInstance();
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
    if (!groups || !task) return false;
    if (!players) players = groups.CreateNewPlayableGroup(bridge.hq.OwnFaction());
    if (!players) return false;
    system.AssignTask(task, SCR_TaskExecutorGroup.FromGroup(players.GetGroupID()), true, FAKE_PLAYER_ID);
    Log("SIMULATED: " + id + " is assigned to a group of players (" + task.GetTaskAssigneeCount().ToString() + " assignees).");
    return Assigned(id);
  }

  static bool Live(string id)
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
    return task && (task.GetTaskState() == SCR_ETaskState.CREATED || task.GetTaskState() == SCR_ETaskState.ASSIGNED);
  }

  static bool Assigned(string id)
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
    return task && task.GetTaskState() == SCR_ETaskState.ASSIGNED && task.GetTaskAssigneeCount() == 1;
  }

  void Cancel(string id)
  {
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
    if (!task) return;
    SCR_TaskSystem.GetInstance().SetTaskState(task, SCR_ETaskState.CANCELLED);
    SCR_TaskSystem.GetInstance().DeleteTask(task);
    Log("SIMULATED: the visitor cancels " + id + ".");
  }

  // ---------------------------------------------------------------- what holds

  static int SeizeTasks(string side)
  {
    array<SCR_Task> tasks = {};
    return SCR_TaskSystem.GetInstance().GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, side, -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
  }

  static string Listed(StavkaHq hq)
  {
    string ids;
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "seize") ids += option.id + ";";
    }
    return ids;
  }

  // The listed base nearest the side's HQ that AI alone can take, or null.
  static StavkaHqOption Nearest(StavkaRuntime runtime)
  {
    SCR_CampaignMilitaryBaseComponent home = runtime.hq.OwnFaction().GetMainBase();
    StavkaHqOption best;
    float bestDistance = float.MAX;
    foreach (StavkaHqOption option : runtime.hq.options)
    {
      SCR_CampaignMilitaryBaseComponent base = runtime.registry.bases.Get(option.targetId);
      if (!home || !base || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      float distance = vector.DistanceXZ(home.GetOwner().GetOrigin(), base.GetOwner().GetOrigin());
      if (distance < bestDistance) { bestDistance = distance; best = option; }
    }
    return best;
  }

  // The last tick the bridge sent says this of the task.
  bool Told(string id, string state)
  {
    return wire.Last("/api/tick").Contains("{\"task_id\":" + StavkaWire.Quote(id) + ",\"kind\":\"seize\",\"target_id\":" + StavkaWire.Quote(targetId) + ",\"state\":" + StavkaWire.Quote(state));
  }

  // A squad with a live soldier and Stavka's waypoint works the task: "" or
  // what is seen.
  string UnderWay(string id)
  {
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    if (!executor) return "";
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.taskId == id && squad.alive > 0 && (squad.phase == "holding" || executor.HasOwnWaypoint(squad))) return squad.id + " " + squad.phase + ", " + squad.alive.ToString() + " alive";
    }
    return "";
  }

  void Select()
  {
    sequence++;
    commandId = "hq-visit-smoke-" + sequence.ToString();
    seizeTasks = SeizeTasks(engine);
    revision = bridge.hq.revision;
    wire.Queue(commandId, optionId, revision);
    Log("the fixture selects " + optionId + " at r" + revision.ToString() + ".");
  }

  // The selection of a base that has the visitor's task took that task over.
  // False while the answer is still out.
  bool TookOver(string visit, string state, float now)
  {
    StavkaCommandReceipt receipt = bridge.registry.receipts.Get(commandId);
    if (!receipt || !Told(taskId, state))
    {
      string answer = "no receipt";
      if (receipt) answer = receipt.status + " " + receipt.reason;
      Late(now, SELECT_SECONDS, visit + ": the selection is answered, and the tick lists the visitor's task", answer);
      return false;
    }
    Check(receipt.status == "completed" && receipt.reason == taskId, visit + ": the selection takes over the visitor's task", receipt.status + " " + receipt.reason);
    Check(SeizeTasks(engine) == seizeTasks, visit + ": no second Seize task is made and none goes", seizeTasks.ToString() + " -> " + SeizeTasks(engine).ToString());
    Check(!Listed(bridge.hq).Contains(optionId + ";") && bridge.hq.revision > revision, visit + ": the base leaves the options and the revision moves", "r" + revision.ToString() + " -> r" + bridge.hq.revision.ToString());
    return true;
  }

  // ---------------------------------------------------------------- the run

  void Update(float timeSlice)
  {
    foreach (string side, StavkaRuntime runtime : bridges) runtime.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - startedAt > wall) { Finish("wall " + wall.ToString() + " s"); return; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (bridges.Count() < 2) { Finish("a bridge did not start"); return; }
    if (phase == "settle") Settle(now);
    else if (phase == "control") Control(now);
    else if (phase == "option") Option(now);
    else if (phase == "visit1") Visit1(now);
    else if (phase == "back1") Back1(now);
    else if (phase == "selected1") Selected1(now);
    else if (phase == "squad1") Squad1(now);
    else if (phase == "visit2") Visit2(now);
    else if (phase == "squad2") Squad2(now);
    else if (phase == "visit3") Visit3(now);
    else if (phase == "back3") Back3(now);
    else if (phase == "selected3") Selected3(now);
    else if (phase == "squad3") Squad3(now);
    else Capture(now);
  }

  void Settle(float now)
  {
    if (now - startedAt < SETTLE_SECONDS) return;
    foreach (string side, StavkaFixtureTransport transport : wires) transport.mode = "llm";
    Enter("control", now);
  }

  void Control(float now)
  {
    foreach (string side, StavkaRuntime runtime : bridges)
    {
      if (!runtime.hq.InControl()) { Late(now, CONTROL_SECONDS, side + ": a tick reply in mode llm puts Stavka in control of the seat"); return; }
    }
    Check(!SCR_CampaignSeizingComponent.s_bStavkaAISeizing, "the HQ seat lifts no capture rule: a base that needs a player still needs one, for both sides");
    Enter("option", now);
  }

  void Option(float now)
  {
    foreach (string side, StavkaRuntime runtime : bridges)
    {
      StavkaHqOption option = Nearest(runtime);
      if (!option) continue;
      engine = side;
      rival = "US";
      if (side == "US") rival = "USSR";
      bridge = runtime;
      wire = wires.Get(side);
      optionId = option.id;
      targetId = option.targetId;
      target = runtime.registry.bases.Get(targetId);
      listed = Listed(runtime.hq);
      Log(engine + " is visited; it lists " + listed + " and the run is about " + optionId + " (" + targetId + ").");
      rivalTaskId = PlayerTask(rival, target);
      SetCommander(FAKE_PLAYER_ID);
      Enter("visit1", now);
      return;
    }
    if (now - phaseAt <= OPTION_SECONDS) return;
    Unproven("a player commander's visit", "the match gives neither side a base in reach that AI alone can take");
    Finish("no option");
  }

  void Visit1(float now)
  {
    if (now - phaseAt < VISIT_SECONDS) return;
    if (taskId.IsEmpty())
    {
      Check(bridge.hq.seat == "player" && bridge.hq.options.IsEmpty(), "visit 1: with a player in the role the seat lists nothing");
      array<string> ids = {};
      listed.Split(";", ids, true);
      foreach (string id : ids)
      {
        SCR_CampaignMilitaryBaseComponent base = Base(id);
        if (!base) continue;
        string made = PlayerTask(engine, base);
        if (base == target) taskId = made;
      }
      seizeTasks = SeizeTasks(engine);
      Check(!taskId.IsEmpty() && seizeTasks == ids.Count(), "visit 1: the visitor puts a Seize task on every base the seat had listed", seizeTasks.ToString() + " tasks");
      phaseAt = now;
      return;
    }
    SetCommander(SCR_Faction.AI_COMMANDER_ID);
    Enter("back1", now);
  }

  SCR_CampaignMilitaryBaseComponent Base(string id)
  {
    foreach (string baseId, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (base && "seize:" + base.GetCallsign().ToString() == id) return base;
    }
    return null;
  }

  void Back1(float now)
  {
    if (now - phaseAt < BACK_SECONDS) return;
    Check(bridge.hq.InControl() && bridge.hq.seat == "vacant", "visit 1: the role is given back and the seat is Stavka's again");
    if (!Check(Listed(bridge.hq) == listed, "visit 1: every base the visitor left a task on is offered again", "'" + listed + "' -> '" + Listed(bridge.hq) + "'"))
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(engine);
      int squads;
      if (executor) squads = executor.squads.Count();
      Log("the seat has nothing to choose: " + bridge.hq.options.Count().ToString() + " options, " + bridge.hq.made.Count().ToString() + " tasks, " + squads.ToString() + " squads.");
      Finish("the visit left Stavka unable to act");
      return;
    }
    Check(SeizeTasks(engine) == seizeTasks && bridge.hq.made.IsEmpty(), "visit 1: no task is added, cancelled or claimed before a selection", SeizeTasks(engine).ToString() + " of " + seizeTasks.ToString() + " tasks");
    Select();
    Enter("selected1", now);
  }

  void Selected1(float now)
  {
    if (!TookOver("visit 1", "created", now)) return;
    Check(Live(rivalTaskId) && !bridge.hq.made.Contains(rivalTaskId) && bridges.Get(rival).hq.made.IsEmpty(), "visit 1: the " + rival + " task on the same base is left to " + rival, rivalTaskId);
    Enter("squad1", now);
  }

  void Squad1(float now)
  {
    string seen = UnderWay(taskId);
    if (seen.IsEmpty()) { Late(now, SQUAD_SECONDS, "visit 1: a squad works the task that was taken over"); return; }
    Check(true, "visit 1: a squad works the task that was taken over", seen);
    SetCommander(FAKE_PLAYER_ID);
    if (!Assign(taskId)) Unproven("visit 2: a task Stavka works is assigned to a group of players", "the game did not assign it");
    Enter("visit2", now);
  }

  void Visit2(float now)
  {
    if (now - phaseAt < VISIT_SECONDS) return;
    string state = "created";
    if (Assigned(taskId)) state = "assigned";
    Check(bridge.hq.seat == "player" && UnderWay(taskId).IsEmpty(), "visit 2: with a player in the role no squad has an order of Stavka's");
    Check(Told(taskId, state), "visit 2: the task stays on the seat's list, as the game has it", state);
    SetCommander(SCR_Faction.AI_COMMANDER_ID);
    Enter("squad2", now);
  }

  void Squad2(float now)
  {
    string seen = UnderWay(taskId);
    if (seen.IsEmpty()) { Late(now, BACK_SECONDS, "visit 2: the role is back and a squad works the same task again"); return; }
    Check(true, "visit 2: the role is back and a squad works the same task again", seen);
    SetCommander(FAKE_PLAYER_ID);
    oldTaskId = taskId;
    Cancel(oldTaskId);
    taskId = PlayerTask(engine, target);
    if (!Assign(taskId)) Unproven("visit 3: a task assigned to a group of players is taken over", "the game did not assign it");
    Enter("visit3", now);
  }

  void Visit3(float now)
  {
    if (now - phaseAt < VISIT_SECONDS) return;
    Check(!Live(oldTaskId) && bridge.hq.made.IsEmpty() && !wire.Last("/api/tick").Contains(oldTaskId), "visit 3: the cancelled task leaves the seat's list", oldTaskId);
    SetCommander(SCR_Faction.AI_COMMANDER_ID);
    Enter("back3", now);
  }

  void Back3(float now)
  {
    if (now - phaseAt < BACK_SECONDS) return;
    if (!Check(bridge.hq.InControl() && Listed(bridge.hq).Contains(optionId + ";"), "visit 3: the base is offered again with the visitor's new task on it", Listed(bridge.hq))) { Finish("the base is not offered"); return; }
    Select();
    Enter("selected3", now);
  }

  void Selected3(float now)
  {
    string state = "created";
    if (Assigned(taskId)) state = "assigned";
    if (!TookOver("visit 3", state, now)) return;
    Check(state == "assigned" || !unproven.IsEmpty(), "visit 3: the task stays assigned to the group of players", state);
    Enter("squad3", now);
  }

  void Squad3(float now)
  {
    string seen = UnderWay(taskId);
    if (seen.IsEmpty()) { Late(now, SQUAD_SECONDS, "visit 3: a squad works the task that was taken over"); return; }
    Check(true, "visit 3: a squad works the task that was taken over", seen);
    if (!untilCapture) { Finish("a squad is under way"); return; }
    Enter("capture", now);
  }

  void Capture(float now)
  {
    if (StavkaHqSquads.OwnerOf(target) != engine) return;
    Check(!Live(taskId), "the base is taken by the squads, and the game ends the visitor's task", targetId);
    Finish("the base is taken");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    if (untilCapture && phase == "capture" && StavkaHqSquads.OwnerOf(target) != engine) Unproven("the base is taken by the squads", why);
    else if (!failed && phase != "squad3" && phase != "capture" && unproven.IsEmpty()) Unproven("the three visits", why + " in phase " + phase);
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-visit-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"world_seconds\":" + Math.Round(StavkaHqSquads.Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqVisitSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
