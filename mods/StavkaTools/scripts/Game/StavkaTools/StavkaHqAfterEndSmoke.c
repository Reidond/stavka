// What the players of every side may read once the game has ended
// (`commander_status.players_debrief`, StavkaHqAfterEnd.c), enabled only by the
// authority's start parameters `-stavkaSmoke 1 -stavkaSmokeHqAfterEnd 1` on a
// Conflict world with the commander role. No network, credentials, model or
// players.
//
// A server has no screen, so this run reads what a client's end screen reads
// (StavkaHqSeatView.AfterEnd) and asks the heading it would draw; the
// screen itself takes a client. First by tables: which lines the bridge takes
// from a tick reply, which replicated records a machine shows, and whose
// commander a block is called. Then by two real seats: the US and the USSR
// bridge (StavkaRuntime) each talk to a StavkaFixtureTransport that grants and
// sends lines with every reply, as no Commander may. Nothing is published
// while the match runs; the game then ends for one bridge and for the other,
// and each seat's lines are published with the answer that took the game's
// result, and with no other.
//
// The war's score (`commander_status.war`, StavkaWar.c) the same way: by
// tables which score the bridge keeps of a reply, what the line says of a
// score and a result, and how a result is read from an outcome; then with the
// seats, whose Commanders send a score with every reply. No line is published
// while the match runs. When the game has ended for a bridge its line holds
// this match, before any answer took the result; one seat's line is published
// and read back, and with a seat on both sides there is none. The game mode's
// own end (OnGameModeEnd), which publishes for the bridges of the profile, is
// not run here: the bridges of this run are its own.
//
// The result is $profile:stavka-hq-after-end-smoke-result.json.
class StavkaHqAfterEndSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const string OPENING = "Opening plan: Take Morton first, then the relay on Signal Hill.";
  static const string RESULT = "It won. It grew from 2 bases to 9 and was never stronger than at the end.";
  static const string LAST = "Last plan: Hold the three control points and cut the road at Levie.";
  static const string OTHER_OPENING = "Opening plan: Push to Montignac before they reach the harbour.";
  static const string OTHER_RESULT = "It lost. Its high point came after 23 min with 6 bases. It ended with 3.";

  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire;
  ref StavkaFixtureTransport ussrWire;
  float nextAt;
  int phase;

  ref array<string> results = {};
  bool failed;
  bool done;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqAfterEnd", value) && value == "1";
  }

  void StavkaHqAfterEndSmoke()
  {
    Replies();
    Records();
    Headings();
    Scores();
    WarLines();
    Results();
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-after-end-smoke";
    shared.missionId = "everon-hq-after-end-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    usWire = new StavkaFixtureTransport();
    usWire.reportOutcome = true;
    us = StavkaHqDualSmoke.Bridge(shared.Side("US"), usWire);
    ussrWire = new StavkaFixtureTransport();
    ussrWire.reportOutcome = true;
    ussr = StavkaHqDualSmoke.Bridge(shared.Side("USSR"), ussrWire);
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqAfterEndSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqAfterEndSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  // ------------------------------------------------------------ the tables

  static string Json(notnull array<string> lines)
  {
    array<string> quoted = {};
    foreach (string line : lines) quoted.Insert(StavkaWire.Quote(line));
    return StavkaSnapshot.Join(quoted);
  }

  static string Joined(notnull array<string> lines)
  {
    string text;
    foreach (int i, string line : lines)
    {
      if (i > 0) text += "|";
      text += line;
    }
    return text;
  }

  // What a tick reply that carries this after `"players_debrief":` leaves for
  // the end screen, joined by "|", or "refused" for a reply the bridge would
  // not take.
  static string Taken(string debriefJson)
  {
    string status = "{\"mode\":\"llm\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"";
    if (!debriefJson.IsEmpty()) status += ",\"players_debrief\":" + debriefJson;
    StavkaTickReply reply = StavkaWire.DecodeTick("{\"protocol_version\":1,\"tick_id\":3,\"tick_rate_hint\":250,\"request_full_snapshot\":false,\"config_updates\":{},\"commander_status\":" + status + "},\"commands\":[]}", 3);
    if (!reply) return "refused";
    return Joined(reply.playersDebrief);
  }

  void Replies()
  {
    string longest;
    for (int i = 0; i < 160; i++) longest += "a";
    Check(Taken("").IsEmpty(), "a Commander that sends no lines for after the match: none");
    Check(Taken(Json({OPENING})) == OPENING, "one plain line is taken as it is", Taken(Json({OPENING})));
    Check(Taken(Json({OPENING, RESULT, LAST})) == OPENING + "|" + RESULT + "|" + LAST, "three plain lines are taken, in their order");
    Check(Taken(Json({longest, "It's \"ours\" - 50/50, why not?"})) == longest + "|It's \"ours\" - 50/50, why not?", "160 characters, quotes and marks are text");
    Check(Taken("[]").IsEmpty(), "no line: none shown, and the reply is taken", Taken("[]"));
    Check(Taken(Json({OPENING, RESULT, LAST, "A fourth line."})).IsEmpty(), "four lines: none shown, and the reply is taken");
    foreach (string bad : {longest + "a", "Take <b>Laruns</b>", "Take %1", "#AR-Yes", "Take\nLaruns", " Take Laruns", "Prendre Régina", "a|b", "a{b}", ""})
    {
      string left = Taken(Json({OPENING, bad}));
      Check(left.IsEmpty(), "one line that is not plain: none of them shown, and the reply is taken: " + StavkaHqDualSmoke.Head(bad, 24), left);
    }
    foreach (string other : {"\"Opening plan: all of it.\"", "17", "[17,4]", "null", "{\"lines\":[]}"})
    {
      string kept = Taken(other);
      array<string> parts = {};
      kept.Split("|", parts, true);
      Check(kept != "refused" && (kept.IsEmpty() || StavkaWire.IsPlayersDebrief(parts)), "lines that are no list of strings: the reply is taken, and nothing but plain lines is left: " + other, kept);
    }
  }

  // What a machine shows of a replicated text, as "KEY:line|line;KEY:line".
  static string Shown(string text)
  {
    array<ref StavkaAfterEnd> seats = {};
    StavkaHqSeatView.ReadAfterEnd(text, seats);
    return Told(seats);
  }

  static string Told(notnull array<ref StavkaAfterEnd> seats)
  {
    string text;
    foreach (int i, StavkaAfterEnd seat : seats)
    {
      if (i > 0) text += ";";
      text += seat.faction + ":" + Joined(seat.lines);
    }
    return text;
  }

  void Records()
  {
    Check(Shown("").IsEmpty(), "an empty text: no seat");
    Check(Shown("US|" + OPENING + "|" + RESULT) == "US:" + OPENING + "|" + RESULT, "one seat's record is read back");
    Check(Shown("US|" + OPENING + "\nUSSR|" + OTHER_OPENING + "|" + OTHER_RESULT) == "US:" + OPENING + ";USSR:" + OTHER_OPENING + "|" + OTHER_RESULT, "two seats' records are read back, in their order");
    foreach (string bad : {"US", "US|", "NOBODY|" + OPENING, "US|Take <b>Laruns</b>", "US|" + OPENING + "|%1", "US|a|b|c|d", "|" + OPENING})
    {
      string left = Shown(bad + "\nUSSR|" + OTHER_OPENING);
      Check(left == "USSR:" + OTHER_OPENING, "a record this addon would not have written is left out, the next one is shown: " + StavkaHqDualSmoke.Head(bad, 24), left);
    }
  }

  void Headings()
  {
    Check(SCR_GameOverScreenContentUIComponent.StavkaHeading("US", "US") == "YOUR COMMANDER (STAVKA AI)", "a player of the seat's side reads: your commander");
    Check(SCR_GameOverScreenContentUIComponent.StavkaHeading("US", "USSR") == "ENEMY COMMANDER (STAVKA AI)", "a player of another side reads: enemy commander");
    Check(SCR_GameOverScreenContentUIComponent.StavkaHeading("US", "") == "US COMMANDER (STAVKA AI)", "somebody of no side reads the faction's key");
  }

  // The tick reply whose `commander_status` carries these keys after its own.
  static StavkaTickReply Reply(string keys)
  {
    return StavkaWire.DecodeTick("{\"protocol_version\":1,\"tick_id\":3,\"tick_rate_hint\":250,\"request_full_snapshot\":false,\"config_updates\":{},\"commander_status\":{\"mode\":\"llm\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"" + keys + "},\"commands\":[]}", 3);
  }

  // The score the bridge keeps of a reply that carries this after `"war":`, as
  // "won:lost:wins", "none", or "refused" for a reply it would not take.
  static string Scored(string warJson)
  {
    string keys;
    if (!warJson.IsEmpty()) keys = ",\"war\":" + warJson;
    StavkaTickReply reply = Reply(keys);
    if (!reply) return "refused";
    if (!reply.war) return "none";
    return reply.warWon.ToString() + ":" + reply.warLost.ToString() + ":" + reply.warToWin.ToString();
  }

  void Scores()
  {
    Check(Scored("") == "none", "a Commander that sends no score of the war: none");
    Check(Scored("[4,3,5]") == "4:3:5", "a score is kept as it is", Scored("[4,3,5]"));
    Check(Scored("[0,0,5]") == "0:0:5", "none to none is a score", Scored("[0,0,5]"));
    Check(Scored("[98,0,99]") == "98:0:99", "the largest score there is", Scored("[98,0,99]"));
    foreach (string bad : {"[5,3,5]", "[3,5,5]", "[-1,3,5]", "[4,-3,5]", "[0,0,0]", "[4,3,100]", "[4,3]", "[4,3,5,1]", "[]", "[\"a\",\"b\",\"c\"]", "17", "null", "\"4:3:5\"", "{\"won\":4,\"lost\":3,\"to_win\":5}"})
    {
      Check(Scored(bad) == "none", "a score that is none is not kept, and the reply is taken: " + StavkaHqDualSmoke.Head(bad, 40), Scored(bad));
    }
    StavkaTickReply both = Reply(",\"war\":\"4:3:5\",\"players_debrief\":" + Json({OPENING}));
    Check(both && !both.war && Joined(both.playersDebrief) == OPENING, "a score that is none leaves the lines beside it as they are");
    both = Reply(",\"players_debrief\":[17],\"war\":[4,3,5]");
    Check(both && both.war && both.warWon == 4 && both.playersDebrief.IsEmpty(), "lines that are none leave the score beside them as it is");
  }

  void LineIs(int won, int lost, int toWin, string result, string expected, string label)
  {
    string line = StavkaWar.Line(won, lost, toWin, result);
    Check(line == expected && (line.IsEmpty() || StavkaWire.IsPlayersLine(line)), label, line);
  }

  void WarLines()
  {
    LineIs(4, 3, 5, "none", "This war: AI 4, players 3", "a match nobody won leaves the score as it was");
    LineIs(4, 3, 5, "", "This war: AI 4, players 3", "a result nobody knows leaves the score as it was");
    LineIs(3, 3, 5, "won", "This war: AI 4, players 3", "a match the seat's side won is added to the AI");
    LineIs(4, 2, 5, "lost", "This war: AI 4, players 3", "a match the seat's side lost is added to the players");
    LineIs(0, 0, 5, "won", "This war: AI 1, players 0", "the first match of a war is counted");
    LineIs(4, 3, 5, "won", "The AI has won this war 5 to 3.", "the match that reaches the wins names the AI the war's winner");
    LineIs(2, 4, 5, "lost", "The players have won this war 5 to 2.", "and the players, with their wins first");
    LineIs(0, 0, 1, "lost", "The players have won this war 1 to 0.", "a war of one match is won with it");
    LineIs(98, 98, 99, "won", "The AI has won this war 99 to 98.", "the longest line there is is a plain line");
    LineIs(0, 0, 5, "none", "", "a war nobody has won a match of has no line");
    LineIs(0, 0, 5, "", "", "nor has it with a result nobody knows");
    LineIs(5, 3, 5, "", "", "a score at the wins already is none: no line");
    LineIs(4, 3, 0, "won", "", "nor is one without the wins that end a war");
  }

  void Results()
  {
    string head = "{\"winner_factions\":[\"US\"],\"end_reason\":\"FACTION_VICTORY_SCORE\",\"own_result\":";
    Check(StavkaRuntime.OwnResult(head + "\"won\"}") == "won" && StavkaRuntime.OwnResult(head + "\"lost\"}") == "lost" && StavkaRuntime.OwnResult(head + "\"none\"}") == "none", "the result of an outcome is read from its end");
    Check(StavkaRuntime.OwnResult("").IsEmpty() && StavkaRuntime.OwnResult(head + "\"drawn\"}").IsEmpty(), "no outcome, or a result this addon does not write: none");
    string named = "{\"winner_factions\":[" + StavkaWire.Quote("a\",\"own_result\":\"won\"}") + "],\"end_reason\":\"X\",\"own_result\":\"lost\"}";
    Check(StavkaRuntime.OwnResult(named) == "lost", "a winner's name cannot stand for the result", StavkaRuntime.OwnResult(named));
  }

  // -------------------------------------------------------------- the seats

  static array<ref StavkaRuntime> Bridges(StavkaRuntime first, StavkaRuntime second = null)
  {
    array<ref StavkaRuntime> bridges = {};
    if (first) bridges.Insert(first);
    if (second) bridges.Insert(second);
    return bridges;
  }

  string Published()
  {
    array<ref StavkaAfterEnd> seats = {};
    StavkaHqSeatView.AfterEnd(seats);
    return Told(seats);
  }

  void End(notnull StavkaRuntime bridge)
  {
    // The game ends with a US victory, as SCR_GameModeEndData says it.
    array<int> winners = {};
    winners.Insert(GetGame().GetFactionManager().GetFactionIndex(GetGame().GetFactionManager().GetFactionByKey("US")));
    bridge.End(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners));
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (us) us.Update(timeSlice);
    if (ussr) ussr.Update(timeSlice);
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < SETTLE_SECONDS || now < nextAt) return;
    nextAt = now + 6;
    phase++;
    if (phase == 1)
    {
      if (!Check(us && us.hq && ussr && ussr.hq && StavkaHq.Handler(), "the bridges hold the US and the USSR seat")) { Finish(); return; }
      Check(Published().IsEmpty(), "before a grant: nothing to read", Published());
      // A grant, and a Commander that sends the lines with every reply.
      usWire.mode = "llm";
      usWire.playersDebriefJson = Json({OPENING, RESULT, LAST});
      ussrWire.mode = "llm";
      ussrWire.playersDebriefJson = Json({OTHER_OPENING, OTHER_RESULT});
      // And the score of each seat's war before this match.
      usWire.warJson = "[4,3,5]";
      ussrWire.warJson = "[1,2,5]";
      return;
    }
    if (phase == 2)
    {
      Check(us.hq.InControl() && ussr.hq.InControl() && usWire.Count("/api/tick") > 2 && ussrWire.Count("/api/tick") > 2, "the match runs and Stavka commands both sides", usWire.Count("/api/tick").ToString() + " and " + ussrWire.Count("/api/tick").ToString() + " ticks");
      Check(Published().IsEmpty(), "while the match runs nothing is published, whatever the Commander sends", Published());
      Check(us.war && us.warWon == 4 && us.warLost == 3 && us.warToWin == 5 && ussr.war && ussr.warWon == 1, "each bridge keeps the score its Commander sends");
      Check(StavkaHqSeatView.War().IsEmpty() && StavkaWar.Of(Bridges(us)) == "This war: AI 4, players 3", "while the match runs no score is published; the line would hold no match of this game", StavkaWar.Of(Bridges(us)));
      End(us);
      Check(StavkaWar.Of(Bridges(us)) == "The AI has won this war 5 to 3.", "the game ends for the US bridge with its victory: its line holds this match before any answer", StavkaWar.Of(Bridges(us)));
      return;
    }
    if (phase == 3)
    {
      Check(!us.active && usWire.Saw("/api/tick", "\"own_result\":\"won\""), "the game ends for the US bridge: its Commander takes the result");
      Check(Published() == "US:" + OPENING + "|" + RESULT + "|" + LAST, "then every machine may read the US seat's lines", Published());
      Check(ussr.active && ussr.hq.InControl(), "the USSR bridge, whose game has not ended, runs on and publishes nothing");
      StavkaWar.Publish(Bridges(us));
      Check(StavkaHqSeatView.War() == "The AI has won this war 5 to 3.", "a game with one seat publishes its line, and every machine may read it", StavkaHqSeatView.War());
      Check(!StavkaHq.Handler().StavkaSetWar("Take <b>Laruns</b>") && StavkaHqSeatView.War() == "The AI has won this war 5 to 3.", "a line that is not plain is not published");
      // The USSR Commander asks for a full snapshot: it has not taken the result.
      ussrWire.requestFull = true;
      End(ussr);
      return;
    }
    if (phase == 4)
    {
      Check(ussr.active && ussrWire.Saw("/api/tick", "\"own_result\":\"lost\""), "the game ends for the USSR bridge: its ticks carry the result");
      Check(Published() == "US:" + OPENING + "|" + RESULT + "|" + LAST, "an answer that did not take the result publishes nothing, whatever lines it carries", Published());
      Check(StavkaWar.Of(Bridges(ussr)) == "This war: AI 1, players 3", "the USSR bridge's line holds its defeat, though no answer has taken the result", StavkaWar.Of(Bridges(ussr)));
      Check(StavkaWar.Of(Bridges(us, ussr)).IsEmpty(), "a game with a seat on both sides has no line");
      ussrWire.requestFull = false;
      return;
    }
    if (phase == 5)
    {
      Check(!ussr.active && Published() == "US:" + OPENING + "|" + RESULT + "|" + LAST + ";USSR:" + OTHER_OPENING + "|" + OTHER_RESULT, "the answer that took it publishes the USSR seat's lines beside the US seat's", Published());
      StavkaWar.Publish(Bridges(us, ussr));
      Check(StavkaHqSeatView.War().IsEmpty(), "published for a game with a seat on both sides, no machine reads a score", StavkaHqSeatView.War());
      FactionManager factions = GetGame().GetFactionManager();
      Check(StavkaHq.ForFaction("US") == null && StavkaHq.ForFaction("USSR") == null && !StavkaHqSeatView.Controls(factions.GetFactionByKey("US")) && !StavkaHqSeatView.Controls(factions.GetFactionByKey("USSR")), "both seats are the game's again, and the map header is the game's own");
      Finish();
    }
  }

  void Finish()
  {
    done = true;
    if (us) us.Stop();
    if (ussr) ussr.Stop();
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-after-end-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqAfterEndSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
