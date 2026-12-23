// What the players of both sides are told on Arland, where Stavka holds no
// commander seat and orders the squads itself (StavkaHqSeat.c), enabled only by
// the authority's start parameters `-stavkaSmoke 1 -stavkaSmokeNotice 1`. No
// network, credentials, model or players.
//
// As in StavkaHqNoticeSmoke.c the run asks the rule a client asks; the popup
// itself takes a client. First by a table: who gives the orders for so many
// seconds, and what must be said. Then a real direct-squad bridge
// (StavkaRuntime) for the USSR talks to StavkaFixtureTransport: rules only, a
// grant, the model away for a moment, the grant over, a service that does not
// answer, and one that ends the session (409). At each step what a client
// reads is asked for, for a player of either side. The rule's clock runs ten
// times faster there. The result is $profile:stavka-notice-smoke-result.json.
//
// `-stavkaSmokeNoticeSpeed 1` is for a client that watches: the rule's clock is
// the real one, and the run waits for a player and then takes 21 minutes.
class StavkaNoticeSmoke
{
  static const float START_SECONDS = 20;
  static const string RULES = "Stavka commands USSR squads";
  static const string MODEL = "Stavka's AI commands USSR squads";
  static const string AGAIN = "Stavka's AI commands USSR squads again";
  static const string ENDED = "Stavka's AI has stopped commanding";
  static const string OFF = "Stavka has stopped commanding";
  static const string ENEMY = "Stavka commands the enemy's AI squads";

  float speed = 10;
  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  SCR_Faction own;
  SCR_Faction other;
  ref StavkaHqSeatNotice ownNotice;
  ref StavkaHqSeatNotice otherNotice;
  string ownSaid;
  string otherSaid;
  string ownStep;
  int step;
  float stepAt;
  float askAt;

  ref array<string> results = {};
  bool failed;
  bool done;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeNotice", value) && value == "1";
  }

  void StavkaNoticeSmoke()
  {
    string value;
    if (System.GetCLIParam("stavkaSmokeNoticeSpeed", value) && value.ToFloat() > 0) speed = value.ToFloat();
    Table();
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaNoticeSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaNoticeSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // ------------------------------------------------------------- the table

  // `holders` one after another for `seconds` each, asked once a second; what is
  // said, as "<second> <title>", joined by "; ".
  void Case(string label, array<int> holders, array<int> seconds, bool enemy, string expected)
  {
    StavkaHqSeatNotice notice = new StavkaHqSeatNotice("USSR");
    string heard;
    int now;
    foreach (int i, int who : holders)
    {
      for (int s = 0; s < seconds[i]; s++)
      {
        string detail;
        string title = notice.Next(who, now, detail, "", false, enemy, true);
        if (!title.IsEmpty())
        {
          if (!heard.IsEmpty()) heard += "; ";
          heard += now.ToString() + " " + title;
          Check(!detail.IsEmpty(), "its second line", detail);
        }
        now++;
      }
    }
    Check(heard == expected, label, heard);
  }

  void Table()
  {
    int n = StavkaHqHolder.GAME;
    int r = StavkaHqHolder.SQUADS_RULES;
    int m = StavkaHqHolder.SQUADS_MODEL;
    Case("no bridge: nothing", {n}, {1200}, false, "");
    Case("rules only: said once, and no AI is named", {r}, {4000}, false, "30 " + RULES);
    Case("the model from the start", {m}, {4000}, false, "30 " + MODEL);
    Case("a grant after ten minutes", {r, m}, {600, 600}, false, "30 " + RULES + "; 630 " + MODEL);
    Case("a grant after a minute waits for the 180 s", {r, m}, {60, 600}, false, "30 " + RULES + "; 210 " + MODEL);
    Case("the grant ends and the rules go on", {m, r}, {600, 600}, false, "30 " + MODEL + "; 630 " + ENDED);
    Case("a new grant", {m, r, m}, {600, 600, 600}, false, "30 " + MODEL + "; 630 " + ENDED + "; 1230 " + AGAIN);
    Case("the model is away for 25 s: nothing", {m, r, m}, {600, 25, 600}, false, "30 " + MODEL);
    Case("the bridge stops under the model", {m, n}, {600, 600}, false, "30 " + MODEL + "; 630 " + OFF);
    Case("the bridge stops under the rules", {r, n}, {600, 600}, false, "30 " + RULES + "; 630 " + OFF);
    Case("a service away for 25 s: nothing", {r, n, r}, {600, 25, 600}, false, "30 " + RULES);
    Case("the other side: once a match", {n}, {9000}, true, "30 " + ENEMY);
  }

  // ------------------------------------------------------------- the bridge

  void Begin()
  {
    StavkaConfig config = new StavkaConfig();
    config.enabled = true;
    config.sessionId = "notice-smoke";
    config.missionId = "notice-smoke";
    config.epoch = 1;
    config.uploadTerrain = false;
    config.opposition = false;
    config.ConfigureTemplates();
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    FactionManager factions = GetGame().GetFactionManager();
    own = SCR_Faction.Cast(factions.GetFactionByKey("USSR"));
    other = SCR_Faction.Cast(factions.GetFactionByKey("US"));
    ownNotice = new StavkaHqSeatNotice("USSR");
    otherNotice = new StavkaHqSeatNotice("US");
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  void Update(float timeSlice)
  {
    if (done || Now() < START_SECONDS) return;
    if (!bridge && step == 0)
    {
      if (speed == 1 && !SomebodyPlays()) return;
      Begin();
      Check(bridge && StavkaHq.Handler(), "a direct-squad bridge starts, and Arland's game mode has the part that tells its players");
      if (!bridge || !StavkaHq.Handler()) { Finish(); return; }
      stepAt = Now();
    }
    bridge.Update(timeSlice);
    if (Now() < askAt) return;
    askAt = Now() + 1 / speed;
    Listen();
    if (Now() - stepAt < StepSeconds() / speed) return;
    Judge();
    ownStep = "";
    stepAt = Now();
    step++;
    Next();
  }

  static bool SomebodyPlays()
  {
    array<int> players = {};
    GetGame().GetPlayerManager().GetPlayers(players);
    foreach (int id : players) if (GetGame().GetPlayerManager().GetPlayerControlledEntity(id)) return true;
    return false;
  }

  // As StavkaTellPlayer asks on a client, for one player of each side.
  void Listen()
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    string detail;
    string title = ownNotice.Next(StavkaHqSeatView.Holder(own), Now() * speed, detail, "", false, handler.StavkaControlsEnemyOf(own), true);
    if (!title.IsEmpty()) { ownStep += title + ";"; ownSaid += title + ";"; Print("[StavkaNoticeSmoke] step " + step.ToString() + ", a USSR player reads: " + title + ". " + detail, LogLevel.NORMAL); }
    title = otherNotice.Next(StavkaHqSeatView.Holder(other), Now() * speed, detail, "", false, handler.StavkaControlsEnemyOf(other), true);
    if (!title.IsEmpty()) { otherSaid += title + ";"; Print("[StavkaNoticeSmoke] step " + step.ToString() + ", a US player reads: " + title + ". " + detail, LogLevel.NORMAL); }
  }

  // Past the 180 s after a notice, or a lapse too short to be told.
  float StepSeconds()
  {
    if (step == 2) return 20;
    return 250;
  }

  void Next()
  {
    if (step == 1) wire.mode = "llm";
    else if (step == 2) wire.mode = "degraded";
    else if (step == 3) wire.mode = "llm";
    else if (step == 4) wire.mode = "rule";
    else if (step == 5) wire.tickStatus = 503;
    else Finish();
  }

  void Expect(string label, StavkaHqHolder holder, string said)
  {
    StavkaHqHolder seen = StavkaHqSeatView.Holder(own);
    if (!said.IsEmpty()) said += ";";
    Check(seen == holder && ownStep == said, label, typename.EnumToString(StavkaHqHolder, seen) + ", said: " + ownStep);
    Check(StavkaHqSeatView.Holder(other) == StavkaHqHolder.GAME && !StavkaHqSeatView.Controls(own) && !StavkaHqSeatView.Controls(other), label + ": nobody orders the US squads, and no map header changes");
  }

  void Judge()
  {
    if (step == 0) Expect("rules only", StavkaHqHolder.SQUADS_RULES, RULES);
    else if (step == 1) Expect("a grant: the model commands", StavkaHqHolder.SQUADS_MODEL, MODEL);
    else if (step == 2) Expect("the model is away: the rules command, nothing is said yet", StavkaHqHolder.SQUADS_RULES, "");
    else if (step == 3) Expect("and back at once: nothing of that", StavkaHqHolder.SQUADS_MODEL, "");
    else if (step == 4) Expect("the grant ends: the model has stopped, the rules go on", StavkaHqHolder.SQUADS_RULES, ENDED);
    else if (step == 5)
    {
      // Three notices came within the hour, so a player hears no fourth.
      Expect("the service does not answer: nobody commands", StavkaHqHolder.GAME, "");
      Check(otherSaid == ENEMY + ";", "a US player heard once that Stavka commands the enemy", otherSaid);
      Resume();
    }
  }

  // Back for a moment, then refused for good.
  void Resume()
  {
    wire.tickStatus = 200;
    bridge.nextRequest = 0;
    bridge.Update(0);
    Check(StavkaHqSeatView.Holder(own) == StavkaHqHolder.SQUADS_RULES, "the service answers again: the rules command again");
    wire.tickStatus = 409;
    bridge.nextRequest = 0;
    bridge.Update(0);
    bridge.Update(0);
    Check(!bridge.active && StavkaHqSeatView.Holder(own) == StavkaHqHolder.GAME, "the session is over (409): nobody commands");
  }

  void Finish()
  {
    done = true;
    if (bridge) bridge.Stop();
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-notice-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaNoticeSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
