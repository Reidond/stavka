// The native HQ seat's acceptance run (StavkaHq.c), enabled only by the
// authority's start parameters `-stavkaSmoke 1 -stavkaSmokeHq 1` on a Conflict
// world with the commander role (worlds/MP/CTI_Campaign_HQC_Eden.ent). No
// bridge, network, credentials or players: it calls what the bridge calls, and
// the game's own commander-role entry point for the player seat. The result is
// $profile:stavka-hq-smoke-result.json.
class StavkaHqSmoke
{
  // Long enough for the campaign to set up its bases and the radio network,
  // and for the game's own seize-task fill to have run for the other faction.
  static const float SETTLE_SECONDS = 60;
  static const int FAKE_PLAYER_ID = 4242;

  ref StavkaConfig config;
  ref StavkaGroups registry;
  ref StavkaHq hq;
  ref array<string> results = {};
  bool failed;
  bool done;
  bool held;
  // What this match could not prove (the start is random): never a pass.
  ref array<string> unproven = {};
  int sequence;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHq", value) && value == "1";
  }

  void StavkaHqSmoke()
  {
    config = new StavkaConfig();
    config.hqMode = true;
    string faction;
    if (System.GetCLIParam("stavkaSmokeHqFaction", faction) && (faction == "US" || faction == "USSR")) config.engineFaction = faction;
    registry = new StavkaGroups(config);
    hq = new StavkaHq(config, registry);
    registry.hq = hq;
    held = hq.Hold();
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  int SeizeTasks(string factionKey)
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return -1;
    array<SCR_Task> tasks = {};
    system.GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, factionKey, -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    return tasks.Count();
  }

  string Other()
  {
    if (config.engineFaction == "USSR") return "US";
    return "USSR";
  }

  // Runs a command through the registry exactly as a tick reply would, and
  // returns its receipt as "status:reason".
  string Run(string kind, string optionId, int revision)
  {
    sequence++;
    StavkaCommand command = new StavkaCommand();
    command.id = "hq-smoke-" + sequence.ToString();
    command.kind = kind;
    command.optionId = optionId;
    command.hqRevision = revision;
    command.valid = true;
    if (kind == "spawn_group")
    {
      command.templateName = "infantry_squad";
      command.position = "100 0 100";
      command.hasPosition = true;
    }
    registry.Execute(command);
    StavkaCommandReceipt receipt = registry.receipts.Get(command.id);
    if (!receipt) return "none";
    return receipt.status + ":" + receipt.reason;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (registry.Now() < SETTLE_SECONDS) return;
    done = true;
    CheckStartParameters();
    Check(held, "the AI commander seat is held");
    SCR_CampaignFaction faction = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.Cast(GetGame().GetGameMode());
    Check(campaign && campaign.GetCommanderRoleEnabled(), "the world has the Conflict commander role");
    if (!faction || !handler) { Finish(); return; }
    registry.Refresh();
    hq.Refresh();

    // The game's own fill ran for the other faction and not for this one.
    int own = SeizeTasks(config.engineFaction);
    int other = SeizeTasks(Other());
    Check(faction.GetCommanderId() == SCR_Faction.AI_COMMANDER_ID && hq.seat == "vacant", "seat vacant: the AI commander holds the role", "commander id " + faction.GetCommanderId().ToString());
    Check(own == 0, "the game's own seize fill is paused for " + config.engineFaction, own.ToString() + " seize tasks");
    if (other > 0) Check(true, "the game's own seize fill still runs for " + Other(), other.ToString() + " seize tasks");
    else Unproven("the game's own seize fill still runs for " + Other(), "the game offered " + Other() + " no base this match");

    // Only what the faction's map shows.
    int hidden;
    int hiddenWrong;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      if (!base || base.IsHQ() || registry.InRadioRange(base)) continue;
      hidden++;
      StavkaObjectiveState objective = registry.objectives.Get(id);
      if (!objective || objective.status != "neutral" || objective.progress != 0) hiddenWrong++;
    }
    Check(hiddenWrong == 0, "bases out of radio range read as the map draws them", hidden.ToString() + " out of range");

    Faction rival = GetGame().GetFactionManager().GetFactionByKey(Other());
    // As far as a server can tell that a client gets the flag: replication has
    // the component it stands on. That a client then shows it, only a client says.
    RplId flag = Replication.FindItemId(handler);
    Check(flag != RplId.Invalid() && Replication.FindItem(flag) == handler, "replication has the map header's flag, so clients can get it");
    Check(!StavkaHqSeatView.Controls(faction) && !StavkaHqSeatView.Controls(rival), "no grant: the map header is the game's own");

    if (hq.options.IsEmpty()) { CheckNoAction(faction, rival); Finish(); return; }
    int offered = hq.options.Count();
    StavkaHqOption first = hq.options[0];
    string expectedId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, faction.GetFactionKey(), first.callsign);

    string receipt = Run("select_hq_task", first.id, hq.revision);
    Check(receipt == "failed:hq_option_unavailable" && own == SeizeTasks(config.engineFaction), "no grant, no selection", receipt);
    hq.granted = true;
    hq.Publish();
    Check(StavkaHqSeatView.Controls(faction) && !StavkaHqSeatView.Controls(rival), "a live grant: the map header reads AI (Stavka) for this faction only");
    receipt = Run("spawn_group", "", 0);
    Check(receipt == "failed:hq_mode_legacy_disabled" && registry.groups.IsEmpty(), "a squad order is refused in HQ mode", receipt);
    receipt = Run("select_hq_task", first.id, hq.revision + 7);
    Check(receipt == "failed:hq_revision_stale", "a stale revision is refused", receipt);
    receipt = Run("select_hq_task", "seize:99999", hq.revision);
    Check(receipt == "failed:hq_option_unavailable", "an option the game does not offer is refused", receipt);

    int before = hq.revision;
    receipt = Run("select_hq_task", first.id, hq.revision);
    Check(receipt == "completed:" + expectedId, "the selection is the game's own Seize task", receipt);
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(expectedId, false);
    Check(hq.Made(task, faction, registry.bases.Get(first.targetId)), "the task is a live Seize task of the faction on " + first.targetId, expectedId);
    Check(SeizeTasks(config.engineFaction) == 1, "exactly one seize task for " + config.engineFaction);
    bool listed;
    foreach (StavkaHqOption still : hq.options) { if (still.id == first.id) listed = true; }
    Check(!listed && hq.revision > before, "the option leaves the list and the revision moves", "r" + before.ToString() + " -> r" + hq.revision.ToString());
    receipt = Run("select_hq_task", first.id, hq.revision);
    Check(receipt == "failed:hq_option_unavailable", "the same base cannot be tasked twice", receipt);

    // A player takes the commander role through the game's own entry point.
    handler.SetFactionCommander(faction, FAKE_PLAYER_ID);
    hq.Refresh();
    Check(hq.seat == "player" && hq.options.IsEmpty(), "a player commander: seat player, nothing offered", hq.ToJson());
    receipt = Run("select_hq_task", "seize:1", hq.revision);
    Check(receipt == "failed:hq_seat_held_by_player", "a player commander: selection refused", receipt);
    Check(SeizeTasks(config.engineFaction) == 1 && SCR_TaskSystem.GetTaskFromTaskID(expectedId, false) != null, "a player commander: no task added or removed");
    Check(!StavkaHqSeatView.Controls(faction), "a player commander: the map header shows the game's own name");

    handler.SetFactionCommander(faction, SCR_Faction.AI_COMMANDER_ID);
    hq.Refresh();
    Check(hq.seat == "vacant" && SeizeTasks(config.engineFaction) == 1, "the role vacant again: the seat is Stavka's and the fill stays paused");
    Check(StavkaHqSeatView.Controls(faction), "the role vacant again: the map header reads AI (Stavka) again");

    // The bridge stops: the game's AI commander is the game's again.
    hq.Release("smoke");
    int after = SeizeTasks(config.engineFaction);
    Check(!StavkaHqSeatView.Controls(faction), "release: the map header is the game's own");
    Check(after >= 1 && SCR_TaskSystem.GetTaskFromTaskID(expectedId, false) != null, "release keeps the selected task", after.ToString() + " seize tasks");
    Check(after == offered, "release resumes the game's own fill on every base it offered", offered.ToString() + " offered, " + after.ToString() + " seize tasks");
    Finish();
  }

  // The game offered this faction no base to seize (the start is random). The
  // seat must then do nothing and keep the seat; the game's own fill, run on
  // release, must agree there was nothing to task. A run that ends here is
  // "inconclusive", never "passed": it proves no selection.
  void CheckNoAction(SCR_CampaignFaction faction, Faction rival)
  {
    Unproven("a selection makes the game's own Seize task", "the game offered " + config.engineFaction + " no base this match; no-action checks only");
    int own = SeizeTasks(config.engineFaction);
    hq.granted = true;
    hq.Publish();
    Check(StavkaHqSeatView.Controls(faction) && !StavkaHqSeatView.Controls(rival), "no action: a live grant still reads AI (Stavka)");
    string receipt = Run("select_hq_task", "seize:1", hq.revision);
    Check(receipt == "failed:hq_option_unavailable" && SeizeTasks(config.engineFaction) == own, "no action: a selection with nothing offered is refused and adds no task", receipt);
    hq.Refresh();
    Check(hq.seat == "vacant" && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(config.engineFaction) && hq.options.IsEmpty(), "no action: the seat stays Stavka's with nothing offered", hq.ToJson());
    hq.Release("smoke");
    int after = SeizeTasks(config.engineFaction);
    Check(after == own, "no action: the game's own fill also finds nothing to task", own.ToString() + " before, " + after.ToString() + " after release");
    Check(!StavkaHqSeatView.Controls(faction), "release: the map header is the game's own");
  }

  // With `-stavkaSmokeHqStart 1` the run directory holds a placeholder
  // profile (no credentials) and the server was given the HQ start
  // parameters: they must override it as the live isolated run needs.
  void CheckStartParameters()
  {
    string asked;
    if (!System.GetCLIParam("stavkaSmokeHqStart", asked) || asked != "1") return;
    StavkaConfig loaded = new StavkaConfig();
    bool ok = loaded.Load();
    string seen = loaded.sessionId + " " + loaded.missionId + " " + loaded.mapName + " " + loaded.engineFaction + " " + loaded.faction + " hq=" + loaded.hqMode.ToString();
    Check(ok && loaded.hqMode && loaded.sessionId == "everon-hq-native-1" && loaded.mapName == "Everon" && loaded.engineFaction == "US" && loaded.faction == "BLUFOR", "start parameters override a read-only profile", seen);
    Check(loaded.ConnectJson().Contains("\"hq_mode\":true"), "connect says hq_mode");
  }

  void Finish()
  {
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"faction\":" + StavkaWire.Quote(config.engineFaction) + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
