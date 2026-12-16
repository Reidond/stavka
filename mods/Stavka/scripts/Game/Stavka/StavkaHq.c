// The native HQ seat (`hq_mode`, mods/Stavka/README.md "The native HQ seat").
//
// Conflict has a faction commander role (SCR_FactionCommanderHandlerComponent).
// While no player holds it, SCR_Faction.GetCommanderId() is
// SCR_Faction.AI_COMMANDER_ID (0) and the game's own AI commander acts for the
// faction: SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks gives
// the faction a Seize task on every enemy base its radio reaches, through
// CreateSeizeTask, with author AI_COMMANDER_ID. A player who volunteers or wins
// the vote takes the role, and the AI commander stops.
//
// In HQ mode the Commander takes that AI seat for the profile's faction and
// nothing else: it chooses which of the bases the game would give a Seize task
// gets one, and the task is made by the game's own CreateSeizeTask. No player,
// group, squad, waypoint or role is created or claimed. The one change to the
// game: while the bridge is healthy, CheckSeizeTasks no longer fills the
// faction's bases by itself (StavkaHqSeat below); when the bridge stops, the
// addon calls CheckSeizeTasks again and the AI commander is the game's.
// No task is ever cancelled or deleted.
class StavkaHqOption
{
  string id;
  string targetId;
  string label;
  int callsign;
}

class StavkaHq
{
  static const ResourceName SEIZE_PREFAB = "{1CE0D63C852E747B}Prefabs/Tasks/SeizeCampaignMilitaryBaseTaskEntity.et";
  static const int MAX_OPTIONS = 32;
  static const int MAX_TASKS = 32;

  StavkaConfig config;
  StavkaGroups registry;
  int revision = 1;
  string seat = "vacant";
  string signature;
  ref array<ref StavkaHqOption> options = {};
  ref array<string> taskJson = {};
  // Tasks this seat made, by native task id, with the state last logged.
  ref map<string, string> made = new map<string, string>();
  bool released;
  // Whether a tick reply has said `commander_status.mode` "llm" (a live grant).
  bool granted;
  ref map<string, bool> ambiguous = new map<string, bool>();
  // The replicated flag behind the map header's "AI (Stavka)", and what it says now.
  StavkaHqSeatComponent seatView;
  bool shown;

  // The seats held now, by engine faction: two in dual mode, one otherwise.
  // Weak: a seat leaves the map when it is released.
  protected static ref map<string, StavkaHq> s_Live;
  protected static ref ScriptInvoker s_OnTaskMade;
  protected static ref ScriptInvoker s_OnReleased;
  protected static ref ScriptInvoker s_OnSeatChanged;

  // Invoked (string engineFaction, string seat) on every change of the seat
  // between "vacant" and "player", before any later selection is answered.
  static ScriptInvoker GetOnSeatChanged()
  {
    if (!s_OnSeatChanged) s_OnSeatChanged = new ScriptInvoker();
    return s_OnSeatChanged;
  }

  // Which seat and which bridge: the engine faction, the session and epoch.
  string GetFaction() { return config.engineFaction; }
  string GetSessionId() { return config.sessionId; }
  int GetEpoch() { return config.epoch; }
  // The Commander answered 200 to a connect that declared `hq_squads` (set by
  // StavkaRuntime). An older Commander refuses the key with a 400, so this
  // stays false and the bridge stops.
  bool squadsAccepted;
  // Whether this epoch's connect declared squad execution and was accepted.
  // Squad code acts only when this is true and InControl().
  bool SquadsAccepted() { return config.hqMode && config.hqSquads && squadsAccepted; }

  // The acceptance runs (`-stavkaSmoke 1`) have no Commander: they stand in
  // for its 200. Refused in any other process.
  bool SetSquadsAcceptedForSmoke()
  {
    if (!SCR_BaseGameMode.StavkaSmokeRequested()) return false;
    config.hqMode = true;
    config.hqSquads = true;
    squadsAccepted = true;
    return true;
  }

  // The held, unreleased seat of this engine faction, or null.
  static StavkaHq ForFaction(string engineFaction)
  {
    if (!s_Live) return null;
    return s_Live.Get(engineFaction);
  }

  // Invoked (string engineFaction, string taskId, SCR_CampaignMilitaryBaseComponent base)
  // after a selection made the game's own Seize task and it was read back.
  static ScriptInvoker GetOnTaskMade()
  {
    if (!s_OnTaskMade) s_OnTaskMade = new ScriptInvoker();
    return s_OnTaskMade;
  }

  // Invoked (string engineFaction, string why) once, when that faction's seat
  // goes back to the game. A player taking the role is not a release: read
  // `seat` and InControl().
  static ScriptInvoker GetOnReleased()
  {
    if (!s_OnReleased) s_OnReleased = new ScriptInvoker();
    return s_OnReleased;
  }

  void StavkaHq(StavkaConfig settings, StavkaGroups groups)
  {
    config = settings;
    registry = groups;
  }

  SCR_CampaignFaction OwnFaction()
  {
    if (!GetGame().GetFactionManager()) return null;
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(config.engineFaction));
  }

  static SCR_CampaignFactionCommanderHandlerComponent Handler()
  {
    return SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
  }

  // Take the AI seat: the game's own seize-task fill stops for this faction.
  // Called at game start, before the game's first fill (it runs after
  // SCR_GameModeCampaign.DEFAULT_DELAY), so the bases are left for the
  // Commander to choose.
  bool Hold()
  {
    SCR_CampaignFaction faction = OwnFaction();
    if (!faction || !Handler())
    {
      Print("[Stavka] HQ: no Conflict faction commander for " + config.engineFaction + " in this world; HQ mode needs a Conflict world.", LogLevel.ERROR);
      return false;
    }
    if (ForFaction(config.engineFaction))
    {
      Print("[Stavka] HQ: the " + config.engineFaction + " AI commander seat is already held by another bridge.", LogLevel.ERROR);
      return false;
    }
    SCR_CampaignFactionCommanderHandlerComponent.StavkaHold(config.engineFaction);
    if (!s_Live) s_Live = new map<string, StavkaHq>();
    s_Live.Set(config.engineFaction, this);
    seatView = StavkaHqSeatComponent.Spawn();
    if (!seatView) Print("[Stavka] HQ: the map header flag could not be spawned; the map shows the game's own AI header.", LogLevel.WARNING);
    string squads = " No squads are spawned or ordered in this mode.";
    if (config.hqSquads) squads = " AI squads work Stavka's tasks only if the Commander accepts hq_squads for this epoch.";
    Print("[Stavka] HQ: Stavka holds the " + config.engineFaction + " AI commander seat while the bridge runs; the game's own seize tasks for it are paused." + squads, LogLevel.NORMAL);
    return true;
  }

  // Give the seat back to the game: its own fill runs now and from then on.
  void Release(string why)
  {
    if (released) return;
    released = true;
    Publish();
    if (s_Live && s_Live.Get(config.engineFaction) == this) s_Live.Remove(config.engineFaction);
    if (!SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(config.engineFaction)) return;
    SCR_CampaignFactionCommanderHandlerComponent.StavkaUnhold(config.engineFaction);
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    SCR_CampaignFaction faction = OwnFaction();
    if (handler && faction) handler.StavkaCheckSeizeTasks(faction);
    Print("[Stavka] HQ: " + config.engineFaction + " seat returned to the game's AI commander (" + why + "); its own seize tasks resume. Existing tasks are kept.", LogLevel.NORMAL);
    if (s_OnReleased) s_OnReleased.Invoke(config.engineFaction, why);
  }

  // Stavka is in control: seat held, a live grant, not released, no player
  // in the role. Only then does the faction map say "AI (Stavka)".
  bool InControl()
  {
    SCR_CampaignFaction faction = OwnFaction();
    return !released && granted && faction && faction.IsAICommander() && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(config.engineFaction);
  }

  void Publish()
  {
    bool control = InControl();
    if (seatView) seatView.SetControl(OwnFaction(), control);
    if (control == shown) return;
    shown = control;
    if (control) Print("[Stavka] HQ: takeover; the " + config.engineFaction + " map header reads AI (Stavka) at r" + revision.ToString() + ".", LogLevel.NORMAL);
    else Print("[Stavka] HQ: the " + config.engineFaction + " map header is the game's own again.", LogLevel.NORMAL);
  }

  bool HasSeizeTask(SCR_CampaignMilitaryBaseComponent base, SCR_CampaignFaction faction)
  {
    array<SCR_Task> tasks = {};
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return true;
    system.GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, faction.GetFactionKey(), -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    foreach (SCR_Task task : tasks)
    {
      SCR_CampaignMilitaryBaseTaskEntity baseTask = SCR_CampaignMilitaryBaseTaskEntity.Cast(task);
      if (baseTask && baseTask.GetMilitaryBase() == base) return true;
    }
    return false;
  }

  // The game's own conditions for the AI commander's Seize task on a base,
  // from SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks and
  // CreateSeizeTask (game 1.9.0.42). Empty when the task may be made.
  string Refusal(SCR_CampaignMilitaryBaseComponent base, SCR_CampaignFaction faction)
  {
    if (!faction) return "hq_native_refused";
    if (!faction.IsAICommander()) return "hq_seat_held_by_player";
    if (!faction.IsPlayable() || !faction.IsTasksEnabled()) return "hq_option_unavailable";
    if (!base || !base.IsValidForSeizeTask()) return "hq_option_unavailable";
    SCR_CampaignFaction owner = base.GetCampaignFaction();
    if (!owner || owner == faction) return "hq_option_unavailable";
    if (!base.IsHQRadioTrafficPossible(faction)) return "hq_option_unavailable";
    if (HasSeizeTask(base, faction)) return "hq_option_unavailable";
    SCR_GroupTaskManagerComponent manager = SCR_GroupTaskManagerComponent.GetInstance();
    if (!manager || !manager.CanCreateNewTaskWithResourceName(SEIZE_PREFAB, faction)) return "hq_option_unavailable";
    return "";
  }

  void Refresh()
  {
    SCR_CampaignFaction faction = OwnFaction();
    string nextSeat = "vacant";
    if (faction && !faction.IsAICommander()) nextSeat = "player";
    if (nextSeat != seat)
    {
      if (nextSeat == "player") Print("[Stavka] HQ: a player took the " + config.engineFaction + " commander role; Stavka selects nothing while a player holds it.", LogLevel.NORMAL);
      else Print("[Stavka] HQ: the " + config.engineFaction + " commander role is vacant again; the AI seat is Stavka's.", LogLevel.NORMAL);
    }
    options.Clear();
    array<int> callsigns = {};
    map<int, string> ids = new map<int, string>();
    // The game names a base, and its Seize task id, by callsign
    // (SEIZE_TASK_ID, FindBaseByCallsign). A callsign two bases share would
    // make the option ambiguous: neither is offered.
    map<int, int> uses = new map<int, int>();
    foreach (string counted, SCR_CampaignMilitaryBaseComponent any : registry.bases)
    {
      if (any) uses.Set(any.GetCallsign(), uses.Get(any.GetCallsign()) + 1);
    }
    if (faction && nextSeat == "vacant" && !released)
    {
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
      {
        if (!base || !Refusal(base, faction).IsEmpty()) continue;
        if (uses.Get(base.GetCallsign()) != 1)
        {
          if (!ambiguous.Contains(id)) Print("[Stavka] HQ: " + id + " shares callsign " + base.GetCallsign().ToString() + " with another base; not offered.", LogLevel.WARNING);
          ambiguous.Set(id, true);
          continue;
        }
        callsigns.Insert(base.GetCallsign());
        ids.Set(base.GetCallsign(), id);
      }
    }
    callsigns.Sort();
    foreach (int callsign : callsigns)
    {
      if (options.Count() >= MAX_OPTIONS) break;
      string targetId = ids.Get(callsign);
      StavkaHqOption option = new StavkaHqOption();
      option.id = "seize:" + callsign.ToString();
      option.targetId = targetId;
      option.callsign = callsign;
      option.label = "Seize " + StavkaGroups.BaseName(registry.bases.Get(targetId), targetId);
      if (option.label.Length() > 128) option.label = option.label.Substring(0, 128);
      options.Insert(option);
    }
    RefreshTasks();
    string next = nextSeat;
    foreach (StavkaHqOption listed : options) next += "|" + listed.id;
    bool seatChanged = nextSeat != seat;
    seat = nextSeat;
    Publish();
    if (seatChanged && s_OnSeatChanged) s_OnSeatChanged.Invoke(config.engineFaction, seat);
    if (next == signature) return;
    if (!signature.IsEmpty()) revision++;
    signature = next;
    string eligible;
    foreach (StavkaHqOption logged : options)
    {
      if (!eligible.IsEmpty()) eligible += ", ";
      eligible += logged.id + " " + logged.targetId;
    }
    if (eligible.IsEmpty()) eligible = "none";
    Print("[Stavka] HQ r" + revision.ToString() + ": seat " + seat + "; eligible " + eligible + "; tasks " + taskJson.Count().ToString() + ".", LogLevel.NORMAL);
  }

  void RefreshTasks()
  {
    taskJson.Clear();
    array<string> gone = {};
    foreach (string taskId, string last : made)
    {
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      string state = "ended";
      if (task)
      {
        SCR_ETaskState taskState = task.GetTaskState();
        if (taskState == SCR_ETaskState.CREATED) state = "created";
        else if (taskState == SCR_ETaskState.ASSIGNED) state = "assigned";
        else if (taskState == SCR_ETaskState.COMPLETED) state = "completed";
        else if (taskState == SCR_ETaskState.FAILED) state = "failed";
        else if (taskState == SCR_ETaskState.CANCELLED) state = "cancelled";
        else state = "progressed";
      }
      if (state != last)
      {
        Print("[Stavka] HQ task " + taskId + ": " + last + " -> " + state + ".", LogLevel.NORMAL);
        made.Set(taskId, state);
      }
      if (state != "created" && state != "assigned") { gone.Insert(taskId); continue; }
      if (taskJson.Count() >= MAX_TASKS) continue;
      string json = "{\"task_id\":" + StavkaWire.Quote(taskId) + ",\"kind\":\"seize\"";
      SCR_CampaignMilitaryBaseTaskEntity baseTask = SCR_CampaignMilitaryBaseTaskEntity.Cast(task);
      string squads;
      if (baseTask) squads = SquadsJson(baseTask.GetMilitaryBase());
      if (baseTask && baseTask.GetMilitaryBase())
      {
        foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
        {
          if (base == baseTask.GetMilitaryBase()) { json += ",\"target_id\":" + StavkaWire.Quote(id); break; }
        }
      }
      taskJson.Insert(json + ",\"state\":" + StavkaWire.Quote(state) + squads + "}");
    }
    foreach (string ended : gone) made.Remove(ended);
  }

  // The task the game holds under that id is a live Seize task of this
  // faction on this base: the receipt says completed only then.
  bool Made(SCR_Task task, SCR_CampaignFaction faction, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_SeizeCampaignMilitaryBaseTaskEntity seize = SCR_SeizeCampaignMilitaryBaseTaskEntity.Cast(task);
    if (!seize || seize.GetMilitaryBase() != base) return false;
    SCR_ETaskState state = seize.GetTaskState();
    if (state != SCR_ETaskState.CREATED && state != SCR_ETaskState.ASSIGNED) return false;
    array<string> owners = seize.GetOwnerFactionKeys();
    return owners && owners.Contains(faction.GetFactionKey());
  }

  // `,"squads":"can_capture"|"cannot_capture"` on an option or task, only in
  // an epoch whose connect declared hq_squads and was accepted: whether the
  // engine lets AI alone take the base (its seizing component's
  // m_bCapturingRequiresPlayer, as the world sets it). No key on a base with
  // no seizing component, or in any other epoch.
  string SquadsJson(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!SquadsAccepted() || !base) return "";
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(base);
    if (!seizing) return "";
    if (seizing.StavkaRequiresPlayer()) return ",\"squads\":\"cannot_capture\"";
    return ",\"squads\":\"can_capture\"";
  }

  string ToJson()
  {
    array<string> optionJson = {};
    foreach (StavkaHqOption option : options)
    {
      optionJson.Insert("{\"option_id\":" + StavkaWire.Quote(option.id) + ",\"kind\":\"seize\",\"target_id\":" + StavkaWire.Quote(option.targetId)
        + ",\"label\":" + StavkaWire.Quote(option.label) + SquadsJson(registry.bases.Get(option.targetId)) + "}");
    }
    return "{\"revision\":" + revision.ToString() + ",\"seat\":" + StavkaWire.Quote(seat) + ",\"options\":" + StavkaSnapshot.Join(optionJson)
      + ",\"tasks\":" + StavkaSnapshot.Join(taskJson) + "}";
  }

  // `select_hq_task`: the Commander picks one option of a revision it saw.
  // Every condition is the game's, asked again now.
  void Select(StavkaCommand command)
  {
    Refresh();
    Print("[Stavka] HQ select " + command.id + ": " + command.optionId + " at r" + command.hqRevision.ToString() + " (current r" + revision.ToString() + ", seat " + seat + ").", LogLevel.NORMAL);
    if (seat != "vacant") { registry.Result(command.id, "failed", "hq_seat_held_by_player"); return; }
    if (released || !granted) { registry.Result(command.id, "failed", "hq_option_unavailable"); return; }
    if (command.hqRevision != revision) { registry.Result(command.id, "failed", "hq_revision_stale"); return; }
    StavkaHqOption chosen;
    foreach (StavkaHqOption option : options)
    {
      if (option.id == command.optionId) { chosen = option; break; }
    }
    if (!chosen) { registry.Result(command.id, "failed", "hq_option_unavailable"); return; }
    SCR_CampaignFaction faction = OwnFaction();
    SCR_CampaignMilitaryBaseComponent base = registry.bases.Get(chosen.targetId);
    string refusal = Refusal(base, faction);
    if (!refusal.IsEmpty()) { registry.Result(command.id, "failed", refusal); return; }
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    if (!handler) { registry.Result(command.id, "failed", "hq_native_refused"); return; }
    // The vanilla AI commander's own call; the task id is the game's.
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = faction.GetFactionKey();
    handler.CreateSeizeTask(faction, base, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, faction.GetFactionKey(), base.GetCallsign());
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (!Made(task, faction, base))
    {
      Print("[Stavka] HQ select " + command.id + ": the game made no task for " + chosen.targetId + ".", LogLevel.WARNING);
      registry.Result(command.id, "failed", "hq_native_refused");
      return;
    }
    made.Set(taskId, "created");
    Print("[Stavka] HQ select " + command.id + ": native task " + taskId + " (Seize " + chosen.targetId + ") made by the " + faction.GetFactionKey() + " AI commander seat; visible to the faction's players.", LogLevel.NORMAL);
    registry.Result(command.id, "completed", taskId);
    if (s_OnTaskMade) s_OnTaskMade.Invoke(faction.GetFactionKey(), taskId, base);
    Refresh();
  }
}

// The game's AI commander fills a faction's bases with Seize tasks through
// CreateSeizeTask, from CheckSeizeTasks (every change of base owner, radio
// coverage, the faction's tasks switch or its commander). While Stavka holds
// the faction's AI seat that fill is paused for that faction only, and Stavka's
// own selection goes through the same call.
modded class SCR_CampaignFactionCommanderHandlerComponent
{
  // The factions whose AI seat Stavka holds: one, or US and USSR in dual mode.
  protected static ref array<string> s_aStavkaHqFactions;
  // The faction a Stavka selection is being made for right now, else empty:
  // only that faction's call passes the hold.
  static string s_sStavkaHqCreating;

  static bool StavkaHolds(string factionKey)
  {
    return s_aStavkaHqFactions && !factionKey.IsEmpty() && s_aStavkaHqFactions.Contains(factionKey);
  }

  static void StavkaHold(string factionKey)
  {
    if (!s_aStavkaHqFactions) s_aStavkaHqFactions = {};
    if (!s_aStavkaHqFactions.Contains(factionKey)) s_aStavkaHqFactions.Insert(factionKey);
  }

  static void StavkaUnhold(string factionKey)
  {
    if (s_aStavkaHqFactions) s_aStavkaHqFactions.RemoveItem(factionKey);
  }

  override void CreateSeizeTask(notnull SCR_CampaignFaction faction, SCR_CampaignMilitaryBaseComponent targetBase, int playerid)
  {
    // Only the AI commander's fill comes here (CheckSeizeTasks, which itself
    // skips a faction a player commands); a player commander's tasks go
    // through SCR_CampaignFactionCommanderPlayerComponent and are never held.
    string key = faction.GetFactionKey();
    if (key != s_sStavkaHqCreating && StavkaHolds(key) && faction.IsAICommander()) return;
    super.CreateSeizeTask(faction, targetBase, playerid);
  }

  void StavkaCheckSeizeTasks(notnull SCR_CampaignFaction faction)
  {
    CheckSeizeTasks(faction, -1);
  }
}
