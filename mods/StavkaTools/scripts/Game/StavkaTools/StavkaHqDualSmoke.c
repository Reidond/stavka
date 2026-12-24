// The acceptance run of both native HQ seats in one match (StavkaHq.c,
// mods/Stavka/README.md "Both seats"), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeHq 1 -stavkaSmokeHqDual 1` on a
// Conflict world with the commander role. No network, credentials, model or
// players. Two real bridges (StavkaRuntime) start from a dual-mode config and
// talk to StavkaFixtureTransport in place of the Commander: connect, grants,
// selections, receipts, handback, refused and invalid connects, outcome and
// disconnect all go through the bridge's own code. A player is stood in for
// through the game's own commander-role entry point. The result is
// $profile:stavka-hq-dual-smoke-result.json.
class StavkaHqDualSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float STEP_SECONDS = 1.5;
  static const int FAKE_PLAYER_ID = 4243;
  // What each general wants, told by each Commander in every reply.
  static const string US_WANTS = "Take Laruns, then the relay on the hill.";
  static const string USSR_WANTS = "Hold Levie and build toward the coast.";

  ref StavkaConfig shared;
  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire;
  ref StavkaFixtureTransport ussrWire;
  // The later USSR bridges: a refused connect, then an invalid one.
  ref StavkaRuntime refused;
  ref StavkaFixtureTransport refusedWire;
  ref StavkaRuntime invalid;
  ref StavkaFixtureTransport invalidWire;
  ref array<string> results = {};
  ref array<string> unproven = {};
  ref array<string> released = {};
  bool failed;
  bool done;
  int phase;
  float nextAt;
  string usTask;
  string ussrOption;
  int ussrRevision;
  int offeredBefore;
  int tasksBefore;
  int outageTicks;
  int waitTicks;
  float retakenBy;
  bool freed;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqDual", value) && value == "1";
  }

  void StavkaHqDualSmoke()
  {
    // A dual-mode config as a profile would give it; no credentials, no
    // terrain upload. US declares hq_squads, USSR does not.
    shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-dual-smoke";
    shared.missionId = "everon-hq-dual-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaHq.GetOnReleased().Insert(OnReleased);
    StavkaConfig usSide = shared.Side("US");
    usSide.hqSquads = true;
    usWire = new StavkaFixtureTransport();
    us = Bridge(usSide, usWire);
    ussrWire = new StavkaFixtureTransport();
    ussr = Bridge(shared.Side("USSR"), ussrWire);
  }

  static StavkaRuntime Bridge(StavkaConfig side, StavkaFixtureTransport wire)
  {
    StavkaRuntime runtime = new StavkaRuntime();
    runtime.transport = wire;
    if (!runtime.Start(side)) return null;
    return runtime;
  }

  array<StavkaRuntime> Bridges()
  {
    array<StavkaRuntime> all = {};
    if (us) all.Insert(us);
    if (ussr) all.Insert(ussr);
    if (refused) all.Insert(refused);
    if (invalid) all.Insert(invalid);
    return all;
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

  // What the server would send to a player of each side (StavkaHqSeat.c).
  void CheckWants(string label, string usLine, string ussrLine)
  {
    FactionManager sides = GetGame().GetFactionManager();
    string usRead = StavkaHqSeatView.IntentFor(sides.GetFactionByKey("US"));
    string ussrRead = StavkaHqSeatView.IntentFor(sides.GetFactionByKey("USSR"));
    Check(usRead == usLine && ussrRead == ussrLine, label + ": each side's players read what their own general wants, and only while it commands", usRead + " | " + ussrRead);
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

  // Whether every base's Seize label says "control point" exactly when the
  // game counts the base towards the win. At the start none is in radio
  // reach, so no option shows it.
  static bool LabelsMarkControlPoints(StavkaHq hq, out string detail)
  {
    int marked, plain;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : hq.registry.bases)
    {
      string label = StavkaHq.SeizeLabel(base, id);
      if (label.StartsWith("Seize control point ") != base.IsControlPoint()) { detail = id + ": " + label; return false; }
      if (!base.IsControlPoint()) plain++;
      else { marked++; detail += "; " + label; }
    }
    detail = marked.ToString() + " marked, " + plain.ToString() + " not" + detail;
    return marked > 0 && plain > 0;
  }

  static Faction FactionOf(string key)
  {
    return GetGame().GetFactionManager().GetFactionByKey(key);
  }

  static string Head(string text, int limit)
  {
    if (text.Length() <= limit) return text;
    return text.Substring(0, limit);
  }

  static string Receipt(string id, string status, string reason)
  {
    return "{\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":" + StavkaWire.Quote(status) + ",\"reason\":" + StavkaWire.Quote(reason) + "}";
  }

  void Update(float timeSlice)
  {
    if (done) return;
    foreach (StavkaRuntime runtime : Bridges()) runtime.Update(timeSlice);
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < SETTLE_SECONDS || now < nextAt) return;
    nextAt = now + STEP_SECONDS;
    if (!us || !ussr)
    {
      Check(false, "both bridges start from a dual-mode config");
      Finish();
      return;
    }
    Step();
    phase++;
  }

  void Step()
  {
    StavkaHq usHq = us.hq;
    StavkaHq ussrHq = ussr.hq;
    Faction usFaction = FactionOf("US");
    Faction ussrFaction = FactionOf("USSR");
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    if (phase == 0)
    {
      Check(StavkaHq.ForFaction("US") == usHq && StavkaHq.ForFaction("USSR") == ussrHq && usHq != ussrHq, "each faction has its own seat");
      Check(us.connected && ussr.connected && usWire.Count("/api/tick") > 0 && ussrWire.Count("/api/tick") > 0, "both bridges connected and tick");
      string usConnect = usWire.Last("/api/connect");
      string ussrConnect = ussrWire.Last("/api/connect");
      Check(usConnect.Contains("\"faction\":\"BLUFOR\"") && ussrConnect.Contains("\"faction\":\"OPFOR\"") && usConnect.Contains("\"session_id\":\"everon-hq-dual-smoke\"") && ussrConnect.Contains("\"session_id\":\"everon-hq-dual-smoke\"")
        && usConnect.Contains("\"mission_epoch\":1") && ussrConnect.Contains("\"mission_epoch\":1"), "one session and epoch, BLUFOR and OPFOR", usConnect);
      Check(usConnect.Contains("\"hq_mode\":true,\"hq_squads\":true") && ussrConnect.Contains("\"hq_mode\":true") && !ussrConnect.Contains("hq_squads"), "connect declares hq_squads only where configured", ussrConnect);
      Check(usHq.SquadsAccepted() && !ussrHq.SquadsAccepted(), "a 200 to a connect with hq_squads accepts it; an undeclared one stays off");
      string labels;
      bool marked = LabelsMarkControlPoints(usHq, labels);
      Check(marked, "a Seize label marks the game's control points and no other base", labels);
      Check(SeizeTasks("US") == 0 && SeizeTasks("USSR") == 0, "the game's own fill is paused for both", SeizeTasks("US").ToString() + " US, " + SeizeTasks("USSR").ToString() + " USSR");
      Check(!StavkaHqSeatView.Controls(usFaction) && !StavkaHqSeatView.Controls(ussrFaction) && !usHq.InControl() && !ussrHq.InControl(), "no grant: neither seat in control, both headers the game's own");
      if (!usHq.options.IsEmpty())
      {
        string usTick = usWire.Last("/api/tick");
        Check(usTick.Contains("\"squads\":\"can_capture\"") || usTick.Contains("\"squads\":\"cannot_capture\""), "accepted hq_squads: BLUFOR options on the wire carry squads", Head(usTick, 400));
      }
      Check(!ussrWire.Saw("/api/tick", "\"squads\":"), "no hq_squads: no squads key on OPFOR's wire");
      // An OPFOR select without its grant, and the US grant.
      if (!ussrHq.options.IsEmpty())
      {
        ussrOption = ussrHq.options[0].id;
        ussrRevision = ussrHq.revision;
        ussrWire.Queue("dual-ussr-1", ussrOption, ussrRevision);
      }
      usWire.intentJson = StavkaWire.Quote(US_WANTS);
      ussrWire.intentJson = StavkaWire.Quote(USSR_WANTS);
      usWire.mode = "llm";
      usWire.reportOutcome = true;
      return;
    }
    if (phase == 1)
    {
      Check(usHq.InControl() && !ussrHq.InControl(), "a US grant by tick reply: only the US seat is in control");
      Check(StavkaHqSeatView.Controls(usFaction) && !StavkaHqSeatView.Controls(ussrFaction), "a US grant: only the US header reads AI (Stavka)");
      CheckWants("a US grant", US_WANTS, "");
      if (!ussrOption.IsEmpty())
        Check(ussrWire.Saw("/api/tick", Receipt("dual-ussr-1", "failed", "hq_option_unavailable")) && SeizeTasks("USSR") == 0, "a US grant does not let OPFOR select", Head(ussrWire.Last("/api/tick"), 200));
      if (!usHq.options.IsEmpty())
      {
        StavkaHqOption option = usHq.options[0];
        usTask = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, "US", option.callsign);
        usWire.Queue("c1-1", option.id, usHq.revision);
      }
      else Unproven("US selection", "the game offered US no base this match");
      ussrWire.mode = "llm";
      return;
    }
    if (phase == 2)
    {
      Check(usHq.InControl() && ussrHq.InControl() && StavkaHqSeatView.Controls(usFaction) && StavkaHqSeatView.Controls(ussrFaction), "both grants: both seats in control, both headers AI (Stavka)");
      CheckWants("both grants", US_WANTS, USSR_WANTS);
      if (!usTask.IsEmpty())
      {
        Check(usWire.Saw("/api/tick", Receipt("c1-1", "completed", usTask)) && SeizeTasks("US") == 1, "BLUFOR's select makes the game's own Seize task; the receipt is on BLUFOR's wire", usTask);
        Check(!ussrWire.Saw("/api/tick", "\"command_id\":\"c1-1\""), "the same command id is not on OPFOR's wire");
      }
      // OPFOR's Commander stops answering, with an option still open.
      offeredBefore = ussrHq.options.Count();
      outageTicks = ussrWire.Count("/api/tick");
      ussrWire.tickStatus = 503;
      nextAt += 7;
      return;
    }
    if (phase == 3)
    {
      Check(ussr.active && !released.Contains("USSR") && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && !ussrHq.InControl() && !StavkaHqSeatView.Controls(ussrFaction),
        "three failed ticks: OPFOR's seat goes to the game's AI and its bridge keeps trying", (ussrWire.Count("/api/tick") - outageTicks).ToString() + " tries");
      if (offeredBefore > 0) Check(SeizeTasks("USSR") == offeredBefore, "while the Commander is silent the game's own AI makes OPFOR's seize tasks", SeizeTasks("USSR").ToString() + " of " + offeredBefore.ToString());
      else Unproven("the game's own seize tasks in an outage", "the game offered USSR no base this match");
      Check(us.active && usHq.InControl(), "BLUFOR runs on through OPFOR's outage");
      ussrWire.tickStatus = 200;
      nextAt += 9;
      return;
    }
    if (phase == 4)
    {
      retakenBy = GetGame().GetWorld().GetWorldTime() * 0.001;
      Check(ussrWire.SentAgain() >= 3, "the retries carry the same tick, byte for byte", ussrWire.SentAgain().ToString() + " times");
      Check(ussr.active && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && ussrHq.InControl() && StavkaHqSeatView.Controls(ussrFaction) && ussrWire.Count("/api/connect") == 1,
        "the Commander answers again under a live grant: OPFOR's seat is Stavka's again, with no new connect");
      if (offeredBefore > 0) Check(SeizeTasks("USSR") == 0 && ussrHq.options.Count() == offeredBefore, "the game's unclaimed seize tasks are withdrawn, and the bases are options again",
        SeizeTasks("USSR").ToString() + " tasks, " + ussrHq.options.Count().ToString() + " options");
      if (!ussrHq.options.IsEmpty())
      {
        StavkaHqOption ussrFirst = ussrHq.options[0];
        string expected = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, "USSR", ussrFirst.callsign);
        ussrWire.Queue("c1-1", ussrFirst.id, ussrHq.revision);
        ussrOption = expected;
      }
      else { ussrOption = ""; Unproven("OPFOR selection", "the game offered USSR no base this match"); }
      return;
    }
    if (phase == 5)
    {
      if (!ussrOption.IsEmpty())
        Check(ussrWire.Saw("/api/tick", Receipt("c1-1", "completed", ussrOption)) && SeizeTasks("USSR") == 1, "OPFOR's select with the same command id makes its own task", ussrOption);
      // A player takes the USSR role through the game's own entry point.
      if (handler && ussrFaction) handler.SetFactionCommander(SCR_CampaignFaction.Cast(ussrFaction), FAKE_PLAYER_ID);
      return;
    }
    if (phase == 6)
    {
      Check(ussrHq.seat == "player" && usHq.seat == "vacant" && usHq.InControl(), "a USSR player commander: only the USSR seat is the player's");
      Check(StavkaHqSeatView.Controls(usFaction) && !StavkaHqSeatView.Controls(ussrFaction), "a USSR player commander: only the US header still reads AI (Stavka)");
      CheckWants("a USSR player commander", US_WANTS, "");
      Check(ussrWire.Last("/api/tick").Contains("\"seat\":\"player\""), "a USSR player commander: OPFOR's wire says seat player");
      ussrWire.Queue("dual-ussr-2", "seize:1", ussrHq.revision);
      return;
    }
    if (phase == 7)
    {
      Check(ussrWire.Saw("/api/tick", Receipt("dual-ussr-2", "failed", "hq_seat_held_by_player")), "a USSR player commander: OPFOR selection refused");
      if (handler && ussrFaction) handler.SetFactionCommander(SCR_CampaignFaction.Cast(ussrFaction), SCR_Faction.AI_COMMANDER_ID);
      return;
    }
    if (phase == 8)
    {
      Check(ussrHq.seat == "vacant" && ussrHq.InControl() && StavkaHqSeatView.Controls(ussrFaction), "the USSR role vacant again: the seat is Stavka's again");
      // OPFOR's Commander has no model for a while; its grant lives on.
      offeredBefore = ussrHq.options.Count();
      tasksBefore = SeizeTasks("USSR");
      ussrWire.mode = "degraded";
      return;
    }
    if (phase == 9)
    {
      Check(ussr.active && !released.Contains("USSR") && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && !ussrHq.InControl() && !StavkaHqSeatView.Controls(ussrFaction),
        "mode degraded under a grant: OPFOR's seat goes to the game's AI and its bridge ticks on");
      Check(ussrHq.options.IsEmpty() && SeizeTasks("USSR") == tasksBefore + offeredBefore, "a lent seat offers the Commander nothing; the game's own AI makes its seize tasks",
        ussrHq.options.Count().ToString() + " options, " + SeizeTasks("USSR").ToString() + " tasks, before " + offeredBefore.ToString() + " and " + tasksBefore.ToString());
      Check(us.active && usHq.InControl(), "BLUFOR runs on while OPFOR has no model");
      ussrWire.mode = "llm";
      ussrWire.Queue("dual-ussr-3", "seize:1", ussrHq.revision);
      return;
    }
    if (phase == 10)
    {
      Check(ussr.active && !ussrHq.InControl() && ussrWire.Saw("/api/tick", Receipt("dual-ussr-3", "failed", "hq_option_unavailable")),
        "mode llm again within a minute of the last return: the seat stays lent and a selection is refused");
      nextAt = Math.Max(nextAt, retakenBy + 62);
      return;
    }
    if (phase == 11)
    {
      Check(ussr.active && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && ussrHq.InControl() && StavkaHqSeatView.Controls(ussrFaction), "a minute after the last return OPFOR's seat is Stavka's again");
      Check(ussrHq.options.Count() == offeredBefore && SeizeTasks("USSR") == tasksBefore, "after mode degraded the bases are options again, and OPFOR's own task is still there",
        ussrHq.options.Count().ToString() + " options, " + SeizeTasks("USSR").ToString() + " tasks");
      // OPFOR's grant ends: the game has its seat until a new grant comes.
      ussrWire.mode = "rule";
      return;
    }
    if (phase == 12)
    {
      Check(ussr.active && !released.Contains("USSR") && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && !ussrHq.InControl() && !StavkaHqSeatView.Controls(ussrFaction),
        "OPFOR's grant ends: its seat goes to the game's AI at once and its bridge goes on");
      Check(ussrHq.options.IsEmpty() && SeizeTasks("USSR") == tasksBefore + offeredBefore, "after the grant the seat offers the Commander nothing; the game's own AI makes its seize tasks",
        ussrHq.options.Count().ToString() + " options, " + SeizeTasks("USSR").ToString() + " tasks, before " + offeredBefore.ToString() + " and " + tasksBefore.ToString());
      Check(us.active && usHq.InControl() && StavkaHqSeatView.Controls(usFaction), "BLUFOR keeps control after OPFOR's grant ended");
      if (!usTask.IsEmpty()) Check(SCR_TaskSystem.GetTaskFromTaskID(usTask, false) != null, "the end of OPFOR's grant keeps BLUFOR's task");
      waitTicks = ussrWire.Count("/api/tick");
      // Longer than the minute after which the seat may be taken again.
      nextAt += 63;
      return;
    }
    if (phase == 13)
    {
      int waited = ussrWire.Count("/api/tick") - waitTicks;
      Check(ussr.active && !ussrHq.InControl() && waited >= 2 && waited <= 4, "without a grant the bridge asks every 30 s and the seat stays with the game's AI", waited.ToString() + " ticks in a minute");
      ussrWire.mode = "llm";
      nextAt += 31;
      return;
    }
    if (phase == 14 && !freed)
    {
      Check(ussr.active && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && ussrHq.InControl() && StavkaHqSeatView.Controls(ussrFaction) && ussrWire.Count("/api/connect") == 1,
        "a new grant in the same match: OPFOR's seat is Stavka's again within 30 s, with no new connect");
      Check(ussrHq.options.Count() == offeredBefore && SeizeTasks("USSR") == tasksBefore, "under the new grant the bases are options again, and OPFOR's own task is still there",
        ussrHq.options.Count().ToString() + " options, " + SeizeTasks("USSR").ToString() + " tasks");
      SCR_Task own;
      if (!ussrOption.IsEmpty()) own = SCR_TaskSystem.GetTaskFromTaskID(ussrOption, false);
      if (ussrHq.options.IsEmpty() && own)
      {
        // OPFOR's own task is on the only base: without it the base can be
        // chosen again.
        freed = true;
        SCR_TaskSystem.GetInstance().SetTaskState(own, SCR_ETaskState.CANCELLED);
        SCR_TaskSystem.GetInstance().DeleteTask(own);
        phase--;
        return;
      }
    }
    if (phase == 14)
    {
      ussrOption = "";
      if (!ussrHq.options.IsEmpty())
      {
        StavkaHqOption granted = ussrHq.options[0];
        ussrOption = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, "USSR", granted.callsign);
        ussrWire.Queue("dual-ussr-4", granted.id, ussrHq.revision);
      }
      else Unproven("a selection under the new grant", "no base was left for USSR to choose");
      return;
    }
    if (phase == 15)
    {
      if (!ussrOption.IsEmpty()) Check(ussrWire.Saw("/api/tick", Receipt("dual-ussr-4", "completed", ussrOption)), "a selection under the new grant makes OPFOR's task", ussrOption);
      ussrWire.mode = "rule";
      return;
    }
    if (phase == 16)
    {
      Check(ussr.active && !ussrHq.InControl(), "the new grant ends as the first did");
      // The Commander refuses for good while the bridge waits.
      ussrWire.tickStatus = 409;
      nextAt += 31;
      return;
    }
    if (phase == 17)
    {
      Check(!ussr.active && released.Contains("USSR") && !released.Contains("US") && StavkaHq.ForFaction("USSR") == null, "a 409 while OPFOR waits for a grant: only its bridge stops and only its seat is released");
      Check(us.active && usHq.InControl() && StavkaHqSeatView.Controls(usFaction) && !StavkaHqSeatView.Controls(ussrFaction), "BLUFOR keeps control after OPFOR's handback");
      // A new OPFOR bridge whose connect with hq_squads is refused.
      StavkaConfig squads = shared.Side("USSR");
      squads.hqSquads = true;
      refusedWire = new StavkaFixtureTransport();
      refusedWire.connectStatus = 400;
      refusedWire.connectBody = "{\"error\":\"unknown key hq_squads\"}";
      refused = Bridge(squads, refusedWire);
      Check(refused != null && StavkaHq.ForFaction("USSR") != null, "a new OPFOR bridge holds the released seat");
      // Its first request goes 2 s after start.
      nextAt += 3;
      return;
    }
    if (phase == 18)
    {
      Check(refusedWire.Saw("/api/connect", "\"hq_squads\":true") && refused && !refused.active && !refused.hq.SquadsAccepted() && StavkaHq.ForFaction("USSR") == null,
        "a 400 to a connect with hq_squads: the bridge stops, squads stay off, the seat goes back");
      Check(refusedWire.Count("/api/tick") == 0 && us.active && usHq.InControl(), "a refused OPFOR connect sends no tick and leaves BLUFOR running");
      // A new OPFOR bridge whose connect answer is not the protocol's.
      StavkaConfig squadsAgain = shared.Side("USSR");
      squadsAgain.hqSquads = true;
      invalidWire = new StavkaFixtureTransport();
      invalidWire.connectBody = "not json";
      invalid = Bridge(squadsAgain, invalidWire);
      nextAt += 8;
      return;
    }
    if (phase == 19)
    {
      Check(invalid && invalid.active && !invalid.hq.SquadsAccepted() && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && invalidWire.Count("/api/connect") == 3,
        "an invalid connect answer: three tries, squads stay off, the seat goes to the game's AI, the bridge keeps trying", invalidWire.Count("/api/connect").ToString() + " connects");
      Check(us.active && usHq.InControl(), "BLUFOR runs on through OPFOR's failures");
      invalidWire.connectBody = StavkaFixtureTransport.VALID_CONNECT;
      nextAt += 8;
      return;
    }
    if (phase == 20)
    {
      Check(invalid.active && invalid.connected && invalidWire.Count("/api/tick") > 0 && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("USSR") && !invalid.hq.InControl(),
        "a valid connect answer later: the bridge connects and ticks; without a grant the seat stays with the game's AI", invalidWire.Count("/api/connect").ToString() + " connects");
      // The service refuses the keys both sides share, OPFOR first; it has not
      // to wait the 30 s for its next question.
      invalidWire.tickStatus = 401;
      invalid.nextRequest = 0;
      return;
    }
    if (phase == 21)
    {
      Check(invalid.active && invalid.keysRefused, "keys the service had accepted are refused at OPFOR's tick: its bridge waits");
      // The rest of the wait, without waiting for it: its start moves, not the clock.
      invalid.keysRefusedAt -= StavkaRuntime.KEYS_WAIT_MINUTES * 60;
      nextAt += 4;
      return;
    }
    if (phase == 22)
    {
      Check(!invalid.active && us.active && usHq.InControl(), "keys refused for " + StavkaRuntime.KEYS_WAIT_MINUTES.ToString() + " minutes stop OPFOR's bridge alone");
      usWire.tickStatus = 401;
      return;
    }
    if (phase == 23)
    {
      Check(us.active && us.keysRefused, "the same keys refused at BLUFOR's tick after that: its own wait begins, and it does not stop at once");
      usWire.tickStatus = 200;
      nextAt += 4;
      return;
    }
    if (phase == 24)
    {
      Check(us.active && us.failures == 0 && usHq.InControl(), "when the service accepts them again BLUFOR goes on in the same session", usWire.Count("/api/connect").ToString() + " connects");
      // The game ends with a US victory, as SCR_GameModeEndData says it.
      array<int> winners = {};
      winners.Insert(GetGame().GetFactionManager().GetFactionIndex(usFaction));
      us.End(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners));
      return;
    }
    if (phase == 25)
    {
      string outcome = "{\"winner_factions\":[\"BLUFOR\"],\"end_reason\":\"FACTION_VICTORY_SCORE\",\"own_result\":\"won\"}";
      Check(usWire.Saw("/api/tick", "\"outcome\":" + outcome), "mission end: BLUFOR's ticks carry the outcome", outcome);
      Check(usWire.Saw("/api/disconnect", "\"reason\":\"mission_ended\",\"outcome\":" + outcome) && !us.active, "mission end: the outcome is acknowledged, then the disconnect carries it");
      Check(released.Contains("US") && StavkaHq.ForFaction("US") == null && !StavkaHqSeatView.Controls(usFaction), "mission end: the US seat goes back to the game");
      CheckOutcome(usFaction);
      Finish();
    }
  }

  // The outcome other sides and other ends would report, from native end data.
  void CheckOutcome(Faction usFaction)
  {
    FactionManager factions = GetGame().GetFactionManager();
    array<int> winners = {};
    winners.Insert(factions.GetFactionIndex(usFaction));
    array<int> none = {};
    array<int> unresolved = {};
    unresolved.Insert(99);
    StavkaConfig ussrSide = shared.Side("USSR");
    string summary;
    string lost = StavkaRuntime.Outcome(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners), ussrSide, summary);
    Check(lost == "{\"winner_factions\":[\"BLUFOR\"],\"end_reason\":\"FACTION_VICTORY_SCORE\",\"own_result\":\"lost\"}", "a US victory: OPFOR reports lost", lost);
    string draw = StavkaRuntime.Outcome(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_DRAW, null, none), ussrSide, summary);
    Check(draw == "{\"winner_factions\":[],\"end_reason\":\"FACTION_DRAW\",\"own_result\":\"none\"}", "a draw: no winner, none", draw);
    Check(StavkaRuntime.Outcome(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, unresolved), ussrSide, summary).IsEmpty(), "an unresolved winner: no outcome", summary);
    Check(StavkaRuntime.Outcome(null, ussrSide, summary).IsEmpty(), "no end data: no outcome");
  }

  void Finish()
  {
    done = true;
    foreach (StavkaRuntime runtime : Bridges()) runtime.Stop();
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
