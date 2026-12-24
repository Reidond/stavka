// The acceptance run of two matches in one server process, enabled only by the
// authority's start parameters `-stavkaSmoke 1 -stavkaSmokeMatches none|grant`
// on a Conflict world with the commander role. No network, credentials, model
// or players; the bridge starts from a placeholder $profile:stavka.json in
// both matches, exactly as on a server, and talks to StavkaFixtureTransport.
// The first match has a grant and is cut off by a scenario restart, the way an
// administrator restarts one: the game mode never ends, so nothing of the
// first match is told that it is over. The second match is then checked for
// what the first left behind, and plays with `grant` a grant within the
// window, with `none` no grant until long after it. The result is
// $profile:stavka-matches-smoke-result.json.
class StavkaMatchesSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const int FAKE_PLAYER_ID = 4245;
  static const string FACTION = "US";

  // These outlive the first world, as the statics this run is about do.
  protected static int s_iMatch;
  protected static int s_iFirstEpoch;
  protected static bool s_bEnded;
  protected static bool s_bFailed;
  protected static ref array<string> s_aResults = {};
  protected static ref array<string> s_aUnproven = {};

  // The game mode's own bridge.
  StavkaRuntime bridge;
  StavkaFixtureTransport wire;
  bool lateGrant;
  bool done;
  int phase;
  float nextAt;
  float phaseAt;
  int offered;
  int ticksBefore;
  int refusals;
  string task;

  static string Mode()
  {
    string value;
    if (!System.GetCLIParam("stavkaSmokeMatches", value) || (value != "none" && value != "grant")) return "";
    return value;
  }

  static bool Requested()
  {
    return !Mode().IsEmpty();
  }

  void StavkaMatchesSmoke(array<ref StavkaRuntime> runtimes)
  {
    s_iMatch++;
    lateGrant = Mode() == "none";
    Print("[StavkaMatchesSmoke] match " + s_iMatch.ToString() + ".", LogLevel.NORMAL);
    if (!runtimes.IsEmpty()) bridge = runtimes[0];
    if (bridge) wire = StavkaFixtureTransport.Cast(bridge.transport);
    // A key that is being replaced: refused for the second match's first tries.
    if (s_iMatch == 2 && wire) wire.connectStatus = 401;
    phase = s_iMatch * 10;
    nextAt = 5;
    if (s_iMatch == 1) nextAt = SETTLE_SECONDS;
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaMatchesSmoke] PASS " + line, LogLevel.NORMAL);
    else { s_bFailed = true; Print("[StavkaMatchesSmoke] FAIL " + line, LogLevel.ERROR); }
    s_aResults.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaMatchesSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    s_aUnproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // The game mode ended a match this run only ever restarts.
  void Ended()
  {
    s_bEnded = true;
  }

  static bool Holds()
  {
    return SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(FACTION);
  }

  static bool Header()
  {
    return StavkaHqSeatView.Controls(GetGame().GetFactionManager().GetFactionByKey(FACTION));
  }

  static int GameTasks()
  {
    return StavkaHqDualSmoke.SeizeTasks(FACTION);
  }

  void SeatTo(int playerId)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(FACTION));
    if (handler && faction) handler.SetFactionCommander(faction, playerId);
  }

  // Who commands, by the game itself: a bridge that stopped reads nothing.
  static int Commander()
  {
    SCR_Faction faction = SCR_Faction.Cast(GetGame().GetFactionManager().GetFactionByKey(FACTION));
    if (!faction) return 0;
    return faction.GetCommanderId();
  }

  void Go(int next, float seconds)
  {
    phase = next;
    phaseAt = Now();
    nextAt = phaseAt + seconds;
  }

  // The bases on offer; under a grant there are building sites beside them.
  array<StavkaHqOption> Bases()
  {
    array<StavkaHqOption> bases = {};
    foreach (StavkaHqOption option : bridge.hq.options)
    {
      if (option.id.StartsWith("seize:")) bases.Insert(option);
    }
    return bases;
  }

  // The Commander picks the first base on offer.
  void Choose(string id)
  {
    task = "";
    array<StavkaHqOption> offers = Bases();
    if (offers.IsEmpty()) return;
    StavkaHqOption option = offers[0];
    task = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, FACTION, option.callsign);
    wire.Queue(id, option.id, bridge.hq.revision);
  }

  void CheckChoice(string id, string label)
  {
    if (task.IsEmpty()) { Unproven(label, "the game offered " + FACTION + " no base in this match"); return; }
    Check(wire.Saw("/api/tick", StavkaHqDualSmoke.Receipt(id, "completed", task)) && SCR_TaskSystem.GetTaskFromTaskID(task, false) != null, label, task);
  }

  void Update()
  {
    if (done || Now() < nextAt) return;
    nextAt = Now() + 0.5;
    if (!bridge || !wire || !bridge.hq)
    {
      Check(false, "match " + s_iMatch.ToString() + ": the bridge starts from the profile");
      Finish();
      return;
    }
    if (s_iMatch == 1) First();
    else Second();
  }

  void First()
  {
    if (phase == 10)
    {
      s_iFirstEpoch = bridge.config.epoch;
      Check(bridge.active && bridge.connected && Holds(), "first match: the bridge starts from the profile, connects and holds the seat");
      Check(!wire.Last("/api/tick").Contains("\"capturable\""), "first match: no key the Commander has not asked for");
      wire.mode = "llm";
      wire.reportFields = true;
      Go(11, 3);
      return;
    }
    if (phase == 11)
    {
      Check(bridge.hq.InControl() && Header(), "first match: a grant puts Stavka in control");
      Check(wire.Last("/api/tick").Contains("\"capturable\""), "first match: the key is sent once it was asked for");
      Choose("c1-1");
      Go(12, 3);
      return;
    }
    if (phase == 12)
    {
      // Soon: the wire keeps its last 64 ticks only.
      CheckChoice("c1-1", "first match: a selection makes the game's task");
      // Long enough for a first recruitment.
      Go(13, 27);
      return;
    }
    StavkaHqSquads executor = StavkaHqSquads.Running(FACTION);
    int squads;
    if (executor) squads = executor.squads.Count();
    Check(executor != null, "first match: squad execution runs when the scenario restarts", squads.ToString() + " squads");
    done = true;
    Print("[StavkaMatchesSmoke] the scenario restarts now; no game mode end.", LogLevel.NORMAL);
    GameStateTransitions.RequestScenarioRestart();
  }

  void Second()
  {
    StavkaHq hq = bridge.hq;
    if (phase == 20 && wire.connectStatus != 200)
    {
      refusals = wire.Count("/api/connect");
      Check(bridge.active && !bridge.connected && refusals > 0, "second match: the keys of the first are refused at its connect, and the bridge goes on asking", refusals.ToString() + " connects");
      wire.connectStatus = 200;
      nextAt = Now() + 8;
      return;
    }
    if (phase == 20)
    {
      Check(!s_bEnded, "the first match was restarted, not ended");
      Check(bridge.connected && bridge.config.epoch == s_iFirstEpoch + 1 && wire.Last("/api/connect").Contains("\"mission_epoch\":" + (s_iFirstEpoch + 1).ToString()) && wire.Count("/api/connect") == refusals + 1,
        "second match: one accepted connect, in the next epoch", wire.Last("/api/connect"));
      string first = wire.First("/api/tick", "\"tick_id\":0,");
      Check(!first.IsEmpty() && !first.Contains("\"capturable\"") && !first.Contains("\"controllable\""), "second match: the first tick has no key only the first match's Commander asked for");
      Check(first.Contains("\"seat\":\"vacant\"") && first.Contains("\"tasks\":[]") && first.Contains("\"command_results\":[]"), "second match: the first tick has none of the first match's tasks or receipts");
      Check(Holds() && !hq.InControl() && !Header(), "second match: the new bridge has the seat, and without a grant nothing says Stavka");
      Check(StavkaHqSquads.Running(FACTION) == null && StavkaHqSquads.Last(FACTION) == null, "second match: no squad execution of the first match is left");
      Check(!SCR_CampaignSeizingComponent.s_bStavkaAISeizing, "second match: bases need a player");
      nextAt = SETTLE_SECONDS;
      phase = 21;
      return;
    }
    if (phase == 21)
    {
      Check(bridge.active && GameTasks() == 0, "second match: the game's own fill is paused while the grant is awaited", GameTasks().ToString() + " tasks");
      offered = Bases().Count();
      if (!lateGrant)
      {
        wire.mode = "llm";
        Go(25, 0.5);
        return;
      }
      // The rest of the window, without waiting for it.
      bridge.hqStartedAt = Now() - 299;
      Go(22, 5);
      return;
    }
    if (phase == 22)
    {
      Check(bridge.active, "no grant in the window: the bridge goes on");
      Check(!Holds() && !hq.InControl() && !Header(), "no grant in the window: the seat is the game's");
      if (offered > 0) Check(GameTasks() == offered, "no grant in the window: the game's AI commander makes its own tasks", GameTasks().ToString() + " of " + offered.ToString());
      else Unproven("the game's own tasks after the window", "the game offered " + FACTION + " no base in this match");
      SeatTo(FAKE_PLAYER_ID);
      Go(23, 35);
      return;
    }
    if (phase == 23)
    {
      Check(Commander() == FAKE_PLAYER_ID && !hq.InControl(), "no grant in the window: a player can take the commander role", "commander " + Commander().ToString());
      SeatTo(SCR_Faction.AI_COMMANDER_ID);
      ticksBefore = wire.Count("/api/tick");
      Go(24, 65);
      return;
    }
    if (phase == 24)
    {
      int asked = wire.Count("/api/tick") - ticksBefore;
      Check(asked >= 1 && asked <= 4, "no grant in the window: the bridge asks at a slow pace", asked.ToString() + " ticks in 65 s");
      wire.mode = "llm";
      Go(25, 0.5);
      return;
    }
    if (phase == 25)
    {
      if (!hq.InControl() && Now() - phaseAt < 40) return;
      string when = Math.Round(Now()).ToString() + " s into the match, " + Math.Round(Now() - phaseAt).ToString() + " s after the grant";
      Check(hq.InControl() && Holds() && Header(), "second match: its own grant puts Stavka in control", when);
      if (!hq.InControl()) { Finish(); return; }
      Go(26, 2);
      return;
    }
    if (phase == 26)
    {
      if (offered > 0) Check(GameTasks() == 0 && Bases().Count() == offered, "second match: under the grant the bases are options and no task of the game's is left",
        Bases().Count().ToString() + " of " + offered.ToString() + " bases, " + GameTasks().ToString() + " tasks");
      Choose("c2-1");
      Go(27, 3);
      return;
    }
    if (phase == 27)
    {
      CheckChoice("c2-1", "second match: a selection makes the game's task");
      Go(28, 17);
      return;
    }
    StavkaHqSquads executor = StavkaHqSquads.Running(FACTION);
    Check(executor != null && executor.squads.Count() == executor.recruits, "second match: squad execution starts afresh");
    Finish();
  }

  void Finish()
  {
    done = true;
    string status = "passed";
    if (s_bFailed) status = "failed";
    else if (!s_aUnproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-matches-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(s_aResults) + ",\"unproven\":" + StavkaSnapshot.Join(s_aUnproven) + "}");
      file.Close();
    }
    Print("[StavkaMatchesSmoke] DONE " + status + " " + s_aResults.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
