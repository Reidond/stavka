// The acceptance run of both native HQ seats in one match (StavkaHq.c,
// mods/Stavka/README.md "Both seats"), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeHq 1 -stavkaSmokeHqDual 1` on a
// Conflict world with the commander role. No bridge, network, credentials,
// model or players: it holds both seats as two dual-mode bridges would, stands
// in for each grant, and calls the game's own commander-role entry point for a
// player. The result is $profile:stavka-hq-dual-smoke-result.json.
class StavkaHqDualSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const int FAKE_PLAYER_ID = 4243;

  ref StavkaConfig shared;
  ref map<string, ref StavkaGroups> registries = new map<string, ref StavkaGroups>();
  ref map<string, ref StavkaHq> seats = new map<string, ref StavkaHq>();
  ref array<string> results = {};
  ref array<string> unproven = {};
  ref array<string> released = {};
  bool failed;
  bool done;
  bool held = true;
  int sequence;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqDual", value) && value == "1";
  }

  void StavkaHqDualSmoke()
  {
    shared = new StavkaConfig();
    shared.hqMode = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-dual-smoke";
    shared.missionId = "everon-hq-dual-smoke";
    shared.epoch = 1;
    StavkaHq.GetOnReleased().Insert(OnReleased);
    array<string> engines = {"US", "USSR"};
    foreach (string engine : engines)
    {
      StavkaConfig side = shared.Side(engine);
      StavkaGroups registry = new StavkaGroups(side);
      StavkaHq hq = new StavkaHq(side, registry);
      registry.hq = hq;
      if (!hq.Hold()) held = false;
      registries.Set(engine, registry);
      seats.Set(engine, hq);
    }
  }

  void OnReleased(string engineFaction, string why)
  {
    released.Insert(engineFaction);
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqDualSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqDualSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqDualSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static int SeizeTasks(string factionKey)
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return -1;
    array<SCR_Task> tasks = {};
    system.GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, factionKey, -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    return tasks.Count();
  }

  string Run(string engine, string optionId, int revision)
  {
    sequence++;
    StavkaCommand command = new StavkaCommand();
    command.id = "hq-dual-smoke-" + sequence.ToString();
    command.kind = "select_hq_task";
    command.optionId = optionId;
    command.hqRevision = revision;
    command.valid = true;
    StavkaGroups registry = registries.Get(engine);
    registry.Execute(command);
    StavkaCommandReceipt receipt = registry.receipts.Get(command.id);
    if (!receipt) return "none";
    return receipt.status + ":" + receipt.reason;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    StavkaGroups first = registries.Get("US");
    if (!first || first.Now() < SETTLE_SECONDS) return;
    done = true;
    StavkaHq us = seats.Get("US");
    StavkaHq ussr = seats.Get("USSR");
    SCR_CampaignFaction usFaction = us.OwnFaction();
    SCR_CampaignFaction ussrFaction = ussr.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    Check(held, "both AI commander seats are held");
    Check(StavkaHq.ForFaction("US") == us && StavkaHq.ForFaction("USSR") == ussr, "each faction has its own seat");
    if (!usFaction || !ussrFaction || !handler) { Finish(); return; }

    // The wire of each side: one session, mission and epoch, its own faction.
    StavkaConfig usSide = us.config;
    StavkaConfig ussrSide = ussr.config;
    Check(usSide.faction == "BLUFOR" && ussrSide.faction == "OPFOR" && usSide.sessionId == ussrSide.sessionId && usSide.epoch == ussrSide.epoch && usSide.missionId == ussrSide.missionId,
      "both bridges share session, mission and epoch, BLUFOR and OPFOR");
    Check(usSide.ConnectJson().Contains("\"faction\":\"BLUFOR\"") && usSide.ConnectJson().Contains("\"hq_mode\":true") && !usSide.ConnectJson().Contains("hq_squads"),
      "connect: hq_mode, no hq_squads unless asked", usSide.ConnectJson());

    foreach (string engine, StavkaGroups registry : registries) registry.Refresh();
    us.Refresh();
    ussr.Refresh();
    Check(SeizeTasks("US") == 0 && SeizeTasks("USSR") == 0, "the game's own fill is paused for both", SeizeTasks("US").ToString() + " US, " + SeizeTasks("USSR").ToString() + " USSR");
    Check(!StavkaHqSeatComponent.Controls(usFaction) && !StavkaHqSeatComponent.Controls(ussrFaction), "no grant: both map headers are the game's own");

    // The squads key: only in an accepted hq_squads epoch, only on that side.
    Check(!us.ToJson().Contains("\"squads\"") && !ussr.ToJson().Contains("\"squads\""), "no hq_squads: no squads key");
    if (!us.options.IsEmpty())
    {
      Check(us.SetSquadsAcceptedForSmoke() && us.SquadsAccepted() && !ussr.SquadsAccepted(), "hq_squads accepted for US only");
      string usJson = us.ToJson();
      Check(usJson.Contains("\"squads\":\"can_capture\"") || usJson.Contains("\"squads\":\"cannot_capture\""), "an accepted US epoch: US options say whether AI can take the base", usJson);
      Check(!ussr.ToJson().Contains("\"squads\""), "an accepted US epoch: no squads key on OPFOR");
    }

    // A grant for one side is that side's only.
    us.granted = true;
    us.Publish();
    Check(StavkaHqSeatComponent.Controls(usFaction) && !StavkaHqSeatComponent.Controls(ussrFaction), "a US grant: only the US header reads AI (Stavka)");
    if (!ussr.options.IsEmpty())
    {
      string receipt = Run("USSR", ussr.options[0].id, ussr.revision);
      Check(receipt == "failed:hq_option_unavailable" && SeizeTasks("USSR") == 0, "a US grant does not let OPFOR select", receipt);
    }
    ussr.granted = true;
    ussr.Publish();
    Check(StavkaHqSeatComponent.Controls(usFaction) && StavkaHqSeatComponent.Controls(ussrFaction), "both grants: both headers read AI (Stavka)");

    // Each side selects through its own registry; the other is untouched.
    string usTask;
    if (!us.options.IsEmpty())
    {
      StavkaHqOption option = us.options[0];
      int ussrBefore = SeizeTasks("USSR");
      string receipt = Run("US", option.id, us.revision);
      usTask = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, "US", option.callsign);
      Check(receipt == "completed:" + usTask && SeizeTasks("US") == 1 && SeizeTasks("USSR") == ussrBefore, "US selects the game's own Seize task; OPFOR unchanged", receipt);
      Check(registries.Get("USSR").receipts.Get("hq-dual-smoke-" + sequence.ToString()) == null, "the receipt is on the US bridge only");
    }
    else Unproven("US selection", "the game offered US no base this match");
    if (!ussr.options.IsEmpty())
    {
      StavkaHqOption option = ussr.options[0];
      string receipt = Run("USSR", option.id, ussr.revision);
      string expected = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, "USSR", option.callsign);
      Check(receipt == "completed:" + expected && SeizeTasks("USSR") == 1, "OPFOR selects the game's own Seize task", receipt);
    }
    else Unproven("OPFOR selection", "the game offered USSR no base this match");

    // A player takes the USSR role: only that seat stops.
    handler.SetFactionCommander(ussrFaction, FAKE_PLAYER_ID);
    us.Refresh();
    ussr.Refresh();
    Check(ussr.seat == "player" && us.seat == "vacant", "a USSR player commander: only the USSR seat is the player's");
    Check(StavkaHqSeatComponent.Controls(usFaction) && !StavkaHqSeatComponent.Controls(ussrFaction), "a USSR player commander: only the US header still reads AI (Stavka)");
    string refused = Run("USSR", "seize:1", ussr.revision);
    Check(refused == "failed:hq_seat_held_by_player", "a USSR player commander: OPFOR selection refused", refused);
    handler.SetFactionCommander(ussrFaction, SCR_Faction.AI_COMMANDER_ID);
    ussr.Refresh();
    Check(ussr.seat == "vacant" && StavkaHqSeatComponent.Controls(ussrFaction), "the USSR role vacant again: the seat is Stavka's again");

    // One side's bridge stops: only that seat goes back to the game.
    int ussrBeforeRelease = SeizeTasks("USSR");
    us.Release("smoke: US bridge stopped");
    Check(released.Count() == 1 && released[0] == "US" && StavkaHq.ForFaction("US") == null && StavkaHq.ForFaction("USSR") == ussr, "releasing US releases US only");
    Check(!StavkaHqSeatComponent.Controls(usFaction) && StavkaHqSeatComponent.Controls(ussrFaction), "after the US release only the OPFOR header reads AI (Stavka)");
    Check(SeizeTasks("USSR") == ussrBeforeRelease, "after the US release the USSR fill stays paused", ussrBeforeRelease.ToString() + " -> " + SeizeTasks("USSR").ToString());
    if (!usTask.IsEmpty()) Check(SCR_TaskSystem.GetTaskFromTaskID(usTask, false) != null, "the US release keeps the US task");
    ussr.Release("smoke: mission ended");
    Check(released.Count() == 2 && StavkaHq.ForFaction("USSR") == null && !StavkaHqSeatComponent.Controls(ussrFaction), "releasing USSR releases the last seat");

    CheckOutcome(usFaction, ussrFaction, usSide, ussrSide);
    Finish();
  }

  // The outcome each side would report, from a native end data the game's
  // own constructor builds, as Conflict's victory does.
  void CheckOutcome(Faction usFaction, Faction ussrFaction, StavkaConfig usSide, StavkaConfig ussrSide)
  {
    FactionManager factions = GetGame().GetFactionManager();
    array<int> winners = {};
    winners.Insert(factions.GetFactionIndex(usFaction));
    array<int> none = {};
    array<int> unresolved = {};
    unresolved.Insert(99);
    SCR_GameModeEndData endData = SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners);
    string summary;
    string usOutcome = StavkaRuntime.Outcome(endData, usSide, summary);
    string ussrOutcome = StavkaRuntime.Outcome(endData, ussrSide, summary);
    Check(usOutcome == "{\"winner_factions\":[\"BLUFOR\"],\"end_reason\":\"FACTION_VICTORY_SCORE\",\"own_result\":\"won\"}", "a US victory: BLUFOR reports won", usOutcome);
    Check(ussrOutcome == "{\"winner_factions\":[\"BLUFOR\"],\"end_reason\":\"FACTION_VICTORY_SCORE\",\"own_result\":\"lost\"}", "a US victory: OPFOR reports lost", ussrOutcome);
    SCR_GameModeEndData draw = SCR_GameModeEndData.Create(EGameOverTypes.FACTION_DRAW, null, none);
    string drawOutcome = StavkaRuntime.Outcome(draw, ussrSide, summary);
    Check(drawOutcome == "{\"winner_factions\":[],\"end_reason\":\"FACTION_DRAW\",\"own_result\":\"none\"}", "a draw: no winner, none", drawOutcome);
    SCR_GameModeEndData unknown = SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, unresolved);
    Check(StavkaRuntime.Outcome(unknown, usSide, summary).IsEmpty(), "an unresolved winner: no outcome", summary);
    Check(StavkaRuntime.Outcome(null, usSide, summary).IsEmpty(), "no end data: no outcome");
  }

  void Finish()
  {
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-dual-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    StavkaHq.GetOnReleased().Remove(OnReleased);
    Print("[StavkaHqDualSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
