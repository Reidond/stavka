// What a player is told about who commands their side (StavkaHqSeatNotice,
// StavkaHqSeat.c), enabled only by the authority's start parameters
// `-stavkaSmoke 1 -stavkaSmokeHqNotice 1` on a Conflict world with the
// commander role. No network, credentials, model or players.
//
// A server has no screen, so this run asks the rule a client asks and keeps the
// answers; the popup itself takes a client. First by a table: a holder for so
// many seconds, and what must be said. Then by the real seat: the US bridge
// (StavkaRuntime) talks to StavkaFixtureTransport, which grants, is away and
// comes back, a player commander is stood in for through the game's
// commander-role entry point, and the holder is read as a client reads it. The
// rule's clock runs ten times faster there, so its 30 s and 180 s do not take
// minutes; `-stavkaSmokeHqNoticeSpeed 1` is for a client that watches, whose
// clock is the real one. The USSR seat is the game's own all along. The result
// is $profile:stavka-hq-notice-smoke-result.json.
class StavkaHqNoticeSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const int FAKE_PLAYER_ID = 4247;
  static const string TAKEN = "Stavka's AI commands your side";
  static const string BACK = "Stavka's AI commands your side again";
  static const string GAME_AI = "The game's AI commands your side for now";
  static const string HANDED = "Stavka's AI has handed over command";

  float speed = 10;
  ref StavkaRuntime us;
  ref StavkaFixtureTransport wire;
  SCR_CampaignFaction own;
  SCR_CampaignFaction other;
  ref StavkaHqSeatNotice ownNotice = new StavkaHqSeatNotice();
  ref StavkaHqSeatNotice otherNotice = new StavkaHqSeatNotice();
  // What was said in the step at hand, with the rule's seconds since it began.
  ref array<string> said = {};
  string otherSaid;
  StavkaHqHolder holder;
  int changes;
  float stepAt;
  int step;

  ref array<string> results = {};
  bool failed;
  bool done;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqNotice", value) && value == "1";
  }

  void StavkaHqNoticeSmoke()
  {
    string value;
    if (System.GetCLIParam("stavkaSmokeHqNoticeSpeed", value) && value.ToFloat() > 0) speed = value.ToFloat();
    Table();
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.sessionId = "everon-hq-notice-smoke";
    shared.missionId = "everon-hq-notice-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    wire = new StavkaFixtureTransport();
    us = StavkaHqDualSmoke.Bridge(shared.Side("US"), wire);
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqNoticeSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqNoticeSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  // ------------------------------------------------------------- the table

  // `holders` one after another for `seconds` each, asked once a second. What
  // is said, as "<second> <title>", joined by "; ".
  static string Play(array<int> holders, array<int> seconds)
  {
    StavkaHqSeatNotice notice = new StavkaHqSeatNotice();
    string heard;
    int now;
    foreach (int i, int who : holders)
    {
      for (int s = 0; s < seconds[i]; s++)
      {
        string detail;
        string title = notice.Next(who, now, detail);
        if (!title.IsEmpty())
        {
          if (!heard.IsEmpty()) heard += "; ";
          heard += now.ToString() + " " + title;
        }
        now++;
      }
    }
    return heard;
  }

  void Case(string label, array<int> holders, array<int> seconds, string expected)
  {
    string got = Play(holders, seconds);
    Check(got == expected, label, got);
  }

  void Table()
  {
    int g = StavkaHqHolder.GAME;
    int s = StavkaHqHolder.STAVKA;
    int p = StavkaHqHolder.PLAYER;
    Case("a side Stavka never commands hears nothing", {g, p, g, p}, {600, 600, 600, 600}, "");
    Case("Stavka takes the seat: told once, after it kept it 30 s", {g, s}, {20, 1200}, "50 " + TAKEN);
    Case("somebody who joins later is told too", {s}, {600}, "30 " + TAKEN);
    Case("somebody who joins under a player commander is told when Stavka is back", {p, s}, {300, 300}, "330 " + TAKEN);
    Case("a lapse of 25 s, twice, says nothing more", {s, g, s, g, s}, {300, 25, 60, 25, 600}, "30 " + TAKEN);
    Case("a seat that never stays 30 s says nothing", {s, g, s, g, s, g, s, g}, {29, 29, 29, 29, 29, 29, 29, 29}, "");
    Case("a long lapse: the game's AI, then Stavka again", {s, g, s}, {600, 400, 600}, "30 " + TAKEN + "; 630 " + GAME_AI + "; 1030 " + BACK);
    Case("a lapse a minute after the last notice waits for its 180 s", {s, g}, {90, 600}, "30 " + TAKEN + "; 210 " + GAME_AI);
    Case("a lapse that is over before that is not told", {s, g, s}, {90, 60, 600}, "30 " + TAKEN);
    Case("a player takes the seat: told after 5 s, whatever was said before", {s, p}, {40, 600}, "30 " + TAKEN + "; 45 " + HANDED);
    Case("a player who gives the seat back at once is not told of", {s, p, s}, {300, 4, 600}, "30 " + TAKEN);
    Case("a player takes the seat and gives it back", {s, p, g, s}, {300, 600, 2, 600}, "30 " + TAKEN + "; 305 " + HANDED + "; 932 " + BACK);
    Case("a player takes the seat from the game's AI: the game says so itself", {s, g, p, g, s}, {300, 300, 300, 300, 300}, "30 " + TAKEN + "; 330 " + GAME_AI + "; 1230 " + BACK);
    // A connection that comes and goes every 40 s for an hour.
    array<int> holders = {};
    array<int> seconds = {};
    for (int i = 0; i < 90; i++)
    {
      holders.Insert(s);
      if (i % 2 == 1) holders[i] = g;
      seconds.Insert(40);
    }
    array<string> notices = {};
    Play(holders, seconds).Split(";", notices, true);
    Check(notices.Count() > 1 && notices.Count() <= 20, "a seat that changes hands every 40 s for an hour: at most one notice in 180 s", notices.Count().ToString() + " notices");
  }

  // -------------------------------------------------------------- the seat

  void Update(float timeSlice)
  {
    if (done) return;
    if (us) us.Update(timeSlice);
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < SETTLE_SECONDS) return;
    if (!own)
    {
      if (!Check(us && us.hq && StavkaHq.Handler(), "the bridge holds the US seat")) { Finish(); return; }
      own = us.hq.OwnFaction();
      other = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey("USSR"));
      stepAt = now;
    }
    Listen(now);
    if (now - stepAt < StepSeconds()) return;
    Judge();
    said.Clear();
    changes = 0;
    stepAt = now;
    step++;
    Begin();
  }

  void Listen(float now)
  {
    StavkaHqHolder seen = StavkaHqSeatComponent.Holder(own);
    if (seen != holder) changes++;
    holder = seen;
    string detail;
    string title = ownNotice.Next(seen, now * speed, detail);
    if (!title.IsEmpty())
    {
      said.Insert(title);
      Print("[StavkaHqNoticeSmoke] step " + step.ToString() + ", " + Math.Round((now - stepAt) * speed).ToString() + " s of the rule's clock: " + title + ". " + detail, LogLevel.NORMAL);
    }
    otherSaid += otherNotice.Next(StavkaHqSeatComponent.Holder(other), now * speed, detail);
  }

  // Long enough for the 180 s after a notice, or a lapse too short to be told.
  float StepSeconds()
  {
    if (step == 2) return 20 / speed;
    return 250 / speed;
  }

  void Begin()
  {
    if (step == 1) wire.mode = "llm";
    else if (step == 2) wire.mode = "degraded";
    else if (step == 3) wire.mode = "llm";
    else if (step == 4) StavkaHq.Handler().SetFactionCommander(own, FAKE_PLAYER_ID);
    else if (step == 5) StavkaHq.Handler().SetFactionCommander(own, SCR_Faction.AI_COMMANDER_ID);
    else if (step == 6) wire.mode = "degraded";
    else Finish();
  }

  void Judge()
  {
    if (step == 0) Expect("before a grant: nothing", StavkaHqHolder.GAME, "");
    else if (step == 1) Expect("a grant: Stavka commands", StavkaHqHolder.STAVKA, TAKEN);
    else if (step == 2) Expect("the model is away: the seat is the game's AI's, nothing is said yet", StavkaHqHolder.GAME, "");
    else if (step == 3) Expect("and back at once: nothing", StavkaHqHolder.STAVKA, "");
    else if (step == 4) Expect("a player takes the role: Stavka has handed over", StavkaHqHolder.PLAYER, HANDED);
    else if (step == 5) Expect("the player gives it back: Stavka again", StavkaHqHolder.STAVKA, BACK);
    else if (step == 6)
    {
      Expect("the model stays away: the game's AI commands", StavkaHqHolder.GAME, GAME_AI);
      Check(otherSaid.IsEmpty(), "the USSR side, which Stavka never commanded, heard nothing", otherSaid);
    }
  }

  void Expect(string label, StavkaHqHolder expected, string notice)
  {
    string heard;
    foreach (string title : said) heard += title + ";";
    if (!notice.IsEmpty()) notice += ";";
    Check(holder == expected && heard == notice, label, "holder " + typename.EnumToString(StavkaHqHolder, holder) + " after " + changes.ToString() + " change(s), said: " + heard);
  }

  void Finish()
  {
    done = true;
    if (us) us.Stop();
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-notice-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqNoticeSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
