// What a player is told about who commands their side and the enemy's, and at a
// spawn (StavkaHqSeatNotice, StavkaHqSeat.c), and what that general wants (`commander_status.intent`), enabled only by the authority's start parameters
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
// clock is the real one. The Commander says what it wants in every reply from
// the grant on, also while the seat is not Stavka's: the line the server would
// send to each side's players is read then too. The USSR seat is the game's own
// all along, and its players hear once that Stavka commands the enemy. The result is
// $profile:stavka-hq-notice-smoke-result.json.
class StavkaHqNoticeSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const int FAKE_PLAYER_ID = 4247;
  static const string TAKEN = "Stavka's AI commands your side";
  static const string BACK = "Stavka's AI commands your side again";
  static const string GAME_AI = "The game's AI commands your side for now";
  static const string HANDED = "Stavka's AI has handed over command";
  static const string PLAN = "The AI commander's plan";
  static const string ENEMY = "Stavka's AI commands the enemy side";
  static const string ON_THE_MAP = "Its plan is on the map, under the commander's name.";
  static const string WANTS = "Take Laruns, then the relay on the hill.";
  static const string WANTS_NEXT = "Hold what we have; build a base toward Levie (north).";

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
  // A spawn of the pretended player, seen by the rule once.
  bool spawns;
  // The line each side's players may read now, and whether the USSR's had any.
  string wants;
  string otherWants;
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
    Lines();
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
    Check(notices.Count() == StavkaHqSeatNotice.PER_HOUR, "a seat that changes hands every 40 s for an hour: three notices", notices.Count().ToString() + " notices");
    string first = "30 " + TAKEN;
    array<int> never = {};
    Told("no plan yet: where it will be", s, 900, {0, 400}, never, -1, first + " (" + ON_THE_MAP + ")");
    Told("the first notice says the plan there is", s, 900, {0}, {0}, -1, first + " (plan 1)");
    Told("a spawn with a new plan: the plan", s, 900, {0, 600}, {0, 500}, -1, first + " (plan 1); 600 " + PLAN + " (plan 2)");
    Told("a spawn with the plan the player has read: nothing", s, 900, {0, 400, 700}, {0}, -1, first + " (plan 1)");
    Told("a spawn within 180 s of the last notice: nothing, then or later", s, 900, {0, 150}, {0, 100}, -1, first + " (plan 1)");
    Told("a new plan without a spawn: nothing", s, 3000, {0}, {0, 500, 1000, 1500}, -1, first + " (plan 1)");
    Told("a spawn under the game's AI: nothing", g, 900, {0, 400}, {0}, -1, "");
    Told("Stavka commands the enemy: told once, with nothing else", g, 9000, {0, 400}, {0}, 100, "130 " + ENEMY + " ()");
    Told("Stavka commands both sides: one after the other", s, 9000, {0}, {0}, 0, first + " (plan 1); 210 " + ENEMY + " ()");
    // A death every four minutes, a new plan every five, both sides Stavka's.
    array<int> spawnsAt = {};
    array<int> plansAt = {};
    for (int m = 0; m < 60; m++)
    {
      if (m % 4 == 0) spawnsAt.Insert(m * 60);
      if (m % 5 == 0) plansAt.Insert(m * 60);
    }
    array<string> hour = {};
    Hear(s, 3600, spawnsAt, plansAt, 0).Split(";", hour, true);
    int unasked;
    foreach (string one : hour) if (!one.Contains(PLAN)) unasked++;
    Check(unasked == 2 && hour.Count() - unasked <= 14, "an hour of a match with 14 deaths and a new plan every five minutes: two notices of their own", unasked.ToString() + ", and " + (hour.Count() - unasked).ToString() + " at a spawn");
  }

  // One holder for `length` seconds, a spawn at each of `spawnsAt`, a new plan
  // at each of `plansAt`, and Stavka in the enemy's seat from `enemyFrom` (-1:
  // never). What is said, as "<second> <title> (<second line>)".
  static string Hear(StavkaHqHolder who, int length, array<int> spawnsAt, array<int> plansAt, int enemyFrom)
  {
    StavkaHqSeatNotice notice = new StavkaHqSeatNotice();
    string heard;
    for (int now = 0; now < length; now++)
    {
      int plans;
      foreach (int from : plansAt) if (now >= from) plans++;
      string plan;
      if (plans > 0) plan = "plan " + plans.ToString();
      string detail;
      string title = notice.Next(who, now, detail, plan, spawnsAt.Contains(now), enemyFrom >= 0 && now >= enemyFrom);
      if (title.IsEmpty()) continue;
      if (!heard.IsEmpty()) heard += "; ";
      heard += now.ToString() + " " + title + " (" + detail + ")";
    }
    return heard;
  }

  void Told(string label, StavkaHqHolder who, int length, array<int> spawnsAt, array<int> plansAt, int enemyFrom, string expected)
  {
    string got = Hear(who, length, spawnsAt, plansAt, enemyFrom);
    Check(got == expected, label, got);
  }

  // What a tick reply that carries this after `"intent":` leaves for the
  // players, or "refused" for a reply the bridge would not take.
  static string Line(string intentJson)
  {
    string status = "{\"mode\":\"llm\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"";
    if (!intentJson.IsEmpty()) status += ",\"intent\":" + intentJson;
    StavkaTickReply reply = StavkaWire.DecodeTick("{\"protocol_version\":1,\"tick_id\":3,\"tick_rate_hint\":250,\"request_full_snapshot\":false,\"config_updates\":{},\"commander_status\":" + status + "},\"commands\":[]}", 3);
    if (!reply) return "refused";
    return reply.intent;
  }

  void Lines()
  {
    string longest;
    for (int i = 0; i < 160; i++) longest += "a";
    Check(Line("").IsEmpty(), "a Commander that says no intent: none");
    Check(Line(StavkaWire.Quote(WANTS_NEXT)) == WANTS_NEXT, "a plain line is taken as it is", Line(StavkaWire.Quote(WANTS_NEXT)));
    Check(Line(StavkaWire.Quote("It's \"ours\" - 50/50, why not?")) == "It's \"ours\" - 50/50, why not?", "quotes and marks are text");
    Check(Line(StavkaWire.Quote(longest)) == longest, "160 characters are taken");
    foreach (string bad : {longest + "a", "Take <b>Laruns</b>", "Take %1", "#AR-Yes", "Take\nLaruns", " Take Laruns", "Prendre Régina", "a\\b", "a{b}", ""})
    {
      string left = Line(StavkaWire.Quote(bad));
      Check(left.IsEmpty(), "not shown, and the reply is taken: " + StavkaHqDualSmoke.Head(bad, 24), left);
    }
    string number = Line("17");
    Check(number.IsEmpty() || StavkaWire.IsPlayersLine(number), "an intent that is no string: the reply is taken", number);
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
    StavkaHqHolder seen = StavkaHqSeatView.Holder(own);
    if (seen != holder) changes++;
    holder = seen;
    wants = StavkaHqSeatView.IntentFor(own);
    otherWants += StavkaHqSeatView.IntentFor(other);
    bool spawned = spawns && seen == StavkaHqHolder.STAVKA && wants == WANTS_NEXT;
    if (spawned) spawns = false;
    string detail;
    string title = ownNotice.Next(seen, now * speed, detail, wants, spawned, StavkaHq.Handler().StavkaControlsEnemyOf(own));
    if (!title.IsEmpty())
    {
      said.Insert(title);
      Print("[StavkaHqNoticeSmoke] step " + step.ToString() + ", " + Math.Round((now - stepAt) * speed).ToString() + " s of the rule's clock: " + title + ". " + detail, LogLevel.NORMAL);
    }
    otherSaid += otherNotice.Next(StavkaHqSeatView.Holder(other), now * speed, detail, StavkaHqSeatView.IntentFor(other), false, StavkaHq.Handler().StavkaControlsEnemyOf(other)) + detail;
  }

  // Long enough for the 180 s after a notice, or a lapse too short to be told.
  float StepSeconds()
  {
    if (step == 2) return 20 / speed;
    return 250 / speed;
  }

  void Begin()
  {
    if (step == 1)
    {
      wire.mode = "llm";
      wire.intentJson = StavkaWire.Quote(WANTS);
    }
    else if (step == 2) wire.mode = "degraded";
    else if (step == 3)
    {
      wire.mode = "llm";
      wire.intentJson = StavkaWire.Quote(WANTS_NEXT);
      spawns = true;
    }
    else if (step == 4) StavkaHq.Handler().SetFactionCommander(own, FAKE_PLAYER_ID);
    else if (step == 5) StavkaHq.Handler().SetFactionCommander(own, SCR_Faction.AI_COMMANDER_ID);
    else if (step == 6) wire.mode = "degraded";
    else Finish();
  }

  void Judge()
  {
    if (step == 0) Expect("before a grant: nothing", StavkaHqHolder.GAME, "", "");
    else if (step == 1) Expect("a grant: Stavka commands", StavkaHqHolder.STAVKA, TAKEN, WANTS);
    else if (step == 2) Expect("the model is away: the seat is the game's AI's, nothing is said yet", StavkaHqHolder.GAME, "", "");
    else if (step == 3) Expect("and back at once: nothing of that; at a spawn what the general wants now", StavkaHqHolder.STAVKA, PLAN, WANTS_NEXT);
    else if (step == 4) Expect("a player takes the role: Stavka has handed over", StavkaHqHolder.PLAYER, HANDED, "");
    else if (step == 5) Expect("the player gives it back: Stavka again", StavkaHqHolder.STAVKA, BACK, WANTS_NEXT);
    else if (step == 6)
    {
      Expect("the model stays away: the game's AI commands, and three notices were enough for this hour", StavkaHqHolder.GAME, "", "");
      Check(otherSaid == ENEMY, "the USSR side, which Stavka never commanded, heard once that it commands the enemy, and no more", otherSaid);
      Check(otherWants.IsEmpty() && StavkaHqSeatView.IntentFor(null).IsEmpty(), "and had nothing to read of what the US general wants, nor had a player of no side", otherWants);
    }
  }

  void Expect(string label, StavkaHqHolder expected, string notice, string line)
  {
    string heard;
    foreach (string title : said) heard += title + ";";
    if (!notice.IsEmpty()) notice += ";";
    Check(holder == expected && heard == notice, label, "holder " + typename.EnumToString(StavkaHqHolder, holder) + " after " + changes.ToString() + " change(s), said: " + heard);
    Check(wants == line, label + ": what its players may read", wants);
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
