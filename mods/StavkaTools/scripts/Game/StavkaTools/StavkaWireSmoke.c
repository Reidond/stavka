// The acceptance run of the wire itself (StavkaWire.c, StavkaSnapshot.c,
// StavkaHq.c ToJson, StavkaTerrain.c), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeWire 1` on a Conflict world with the
// commander role. No network, credentials, model or players. It checks what
// the game's own strings, numbers and JSON reader do with the texts and
// numbers the bridge writes and reads; gives StavkaWire the replies the
// Commander can send, at the protocol's limits; and builds the largest bodies
// a match can make: both seats with every base, option and task, and a
// direct-squad bridge with every squad, contact, event and receipt the bridge
// keeps. The bodies are written to $profile:stavka-wire-<name>.json, for the
// Commander to judge. The result is $profile:stavka-wire-smoke-result.json.
class StavkaWireSmoke
{
  // World time before the snapshots: the campaign gives its bases owners and
  // radio reach.
  static const float SETTLE_SECONDS = 60;

  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire;
  ref StavkaFixtureTransport ussrWire;
  ref array<string> results = {};
  bool failed;
  bool done;
  bool begun;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeWire", value) && value == "1";
  }

  void StavkaWireSmoke()
  {
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.sessionId = "wire-smoke";
    shared.missionId = "wire-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    usWire = new StavkaFixtureTransport();
    usWire.reportEndedTasks = true;
    us = StavkaHqDualSmoke.Bridge(shared.Side("US"), usWire);
    ussrWire = new StavkaFixtureTransport();
    ussrWire.reportEndedTasks = true;
    ussr = StavkaHqDualSmoke.Bridge(shared.Side("USSR"), ussrWire);
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaWireSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaWireSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (!begun)
    {
      begun = true;
      Texts();
      Numbers();
      Replies();
      Orders();
      Outcomes();
    }
    if (us) us.Update(timeSlice);
    if (ussr) ussr.Update(timeSlice);
    if (GetGame().GetWorld().GetWorldTime() * 0.001 < SETTLE_SECONDS) return;
    Seats();
    Direct();
    Finish();
  }

  // ------------------------------------------------------------------ texts

  // The text a JSON string literal stands for, as the game's reader gives it:
  // `escaped` is what stands between the quotes.
  static string Read(string escaped)
  {
    JsonLoadContext context = new JsonLoadContext();
    string value;
    if (!context.LoadFromString("{\"v\":\"" + escaped + "\"}") || !context.ReadValue("v", value)) return "";
    return value;
  }

  static string Repeat(string part, int times)
  {
    string text;
    for (int i = 0; i < times; i++) text += part;
    return text;
  }

  // The bytes of a text, for a check's detail.
  static string Bytes(string value)
  {
    string bytes;
    for (int i = 0; i < value.Length(); i++) bytes += " " + (value.ToAscii(i) & 255).ToString();
    return bytes.Trim();
  }

  void Texts()
  {
    Check(Read("\\u0425\\u0430") == "Ха" && Read("\\u0425\\u0430").Length() == 4, "a \\u escape reads as the UTF-8 bytes of its character", Bytes(Read("\\u0425\\u0430")));
    Check(Read("\\ud83d\\ude80").Length() == 4, "a surrogate pair reads as one character of four bytes", Bytes(Read("\\ud83d\\ude80")));
    // Characters whose last byte is a space or a control in a one-byte code
    // page: 0x85 and 0xA0.
    array<string> kept = {"\\u0445", "\\u0420", "\\u00e0", "\\u2026", "\\u2020"};
    foreach (string letter : kept)
    {
      string word = "Base " + Read(letter);
      Check(word.Trim() == word && StavkaWire.IsText(word), "a text may end with " + letter, Bytes(word));
    }
    // Spaces that are not the plain one stay at the ends of a text: the game's
    // Trim does not take them off, so the Commander has to take the text so.
    array<string> spaces = {"\\u00a0", "\\u1680", "\\u2000", "\\u2003", "\\u200a", "\\u2028", "\\u2029", "\\u202f", "\\u205f", "\\u3000", "\\ufeff"};
    string taken;
    foreach (string space : spaces)
    {
      string ends = Read(space) + "Base" + Read(space);
      string cut = StavkaWire.Cut(Repeat("a", 128 - Read(space).Length()) + Read(space) + "tail");
      if (ends.Trim() != ends || !StavkaWire.IsText(ends) || !StavkaWire.IsText(cut) || cut.Length() != 128) taken += " " + space;
    }
    Check(taken.IsEmpty(), "a text may start and end with a space that is not the plain one", taken);
    Check(!StavkaWire.IsText(" Base") && !StavkaWire.IsText("Base ") && !StavkaWire.IsText("Ba" + Read("\\t") + "se") && !StavkaWire.IsText("Base" + Read("\\n")), "a text has no space at its ends and no control character");
    // A cut never splits a character, wherever it falls.
    bool whole = true;
    for (int lead = 0; lead < 5; lead++)
    {
      string mixed = Repeat("a", lead) + Repeat(Read("\\ud83d\\ude80") + "Ж", 40);
      string part = StavkaWire.Cut(mixed);
      if (!StavkaWire.IsText(part) || part.Length() > 128 || part.Length() < 124 || Read(part) != part || !mixed.StartsWith(part) || mixed.ToAscii(part.Length()) < -64) whole = false;
    }
    Check(whole, "a text cut at 128 bytes ends at the end of a character");
    string escapes = "\"\\/ <tag> % # " + Read("\\u0001\\b\\t\\n\\f\\r\\u001f\\u007f") + " Ж";
    Check(Read(StavkaWire.Quote(escapes).Substring(1, StavkaWire.Quote(escapes).Length() - 2)) == escapes, "a text with quotes, backslashes and control characters reads back as it was written", StavkaWire.Quote(escapes));
  }

  // ---------------------------------------------------------------- numbers

  // -?digits.ddd: a JSON number with the three decimals the bridge writes.
  static bool Decimal(string text)
  {
    int at;
    if (text.StartsWith("-")) at = 1;
    int point = text.IndexOf(".");
    if (point <= at || point != text.Length() - 4) return false;
    if (text.Get(at) == "0" && point != at + 1) return false;
    for (int i = at; i < text.Length(); i++)
    {
      if (i != point && !text.IsDigitAt(i)) return false;
    }
    return true;
  }

  void Numbers()
  {
    array<float> values = {0.0, 0.0004, -0.0004, 0.0005, 0.999, 0.9999, 1.0, 12345.678, 99999.96, 999999.94, -999999.94, 1000000.0, -1000000.0, 16777216.0, 2147483648.0, 1.0e20, -9.0e29};
    string shown;
    bool plain = true;
    foreach (float value : values)
    {
      string text = StavkaWire.Number(value);
      shown += text + " ";
      if (!Decimal(text)) plain = false;
    }
    Check(plain, "a number is written with three decimals and no exponent, whatever its size", shown.Trim());
    float infinite = float.INFINITY;
    float largest = float.MAX;
    Check(StavkaWire.Number(infinite) == "0" && StavkaWire.Number(-infinite) == "0" && StavkaWire.Number(infinite - infinite) == "0" && StavkaWire.Number(largest) == "0",
      "a number that is not finite is written as 0", infinite.ToString() + " " + (infinite - infinite).ToString() + " " + largest.ToString());
    // Written with float.ToString(): a site's metres, supplies, build values.
    // From a million on it has an exponent, which is JSON too.
    array<float> whole = {0.0, -0.4, 7.0, 12345.0, -12345.0, 999999.0, 1234567.0};
    string rounded;
    foreach (float metres : whole) rounded += Math.Round(metres).ToString() + " ";
    Check(rounded == "0 -0 7 12345 -12345 999999 1.23457e+06 ", "a rounded number is written whole up to a million", rounded.Trim());
    int most = 2147483647;
    bool yes = true;
    bool no = false;
    Check(most.ToString() == "2147483647" && yes.ToString() == "true" && no.ToString() == "false", "an epoch, a revision and a boolean are JSON as written");
  }

  // ---------------------------------------------------------------- replies

  static string Status(string more = "")
  {
    return "{\"mode\":\"llm\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"" + more + "}";
  }

  static string Reply(string updates, string status, string commands, string interval = "2000")
  {
    return "{\"protocol_version\":1,\"tick_id\":7,\"tick_rate_hint\":" + interval + ",\"request_full_snapshot\":false,\"config_updates\":" + updates
      + ",\"commander_status\":" + status + ",\"commands\":" + commands + "}";
  }

  void Replies()
  {
    float interval;
    Check(StavkaWire.DecodeConnect("{\"protocol_version\":1,\"accepted\":true,\"request_full_snapshot\":true,\"tick_rate_hint\":2000}", interval) && interval == 2000, "a connect reply is read");
    Check(StavkaWire.DecodeConnect("{\"later\":{\"a\":[1,{\"b\":null}]},\"tick_rate_hint\":2500.5,\"accepted\":true,\"note\":null,\"request_full_snapshot\":false,\"protocol_version\":1,\"more\":[[],{}]}", interval) && interval == 2500.5,
      "a connect reply in another order, with keys the bridge does not know, is read", interval.ToString());
    StavkaTickReply bare = StavkaWire.DecodeTick(Reply("{}", Status(), "[]"), 7);
    Check(bare && bare.commands.IsEmpty() && bare.fullInterval < 0 && bare.movementThreshold < 0 && bare.contactExpiry < 0 && bare.detectionRange < 0
      && !bare.reportCapturable && !bare.reportPlayerControl && !bare.reportOutcome && !bare.reportEndedTasks && !bare.reportHqFacts && bare.intent.IsEmpty(),
      "a tick reply without one optional key is read, and none of them is taken as said");
    string longest = Repeat("Ab1 .,;:!?'\\\"()/+-", 20);
    longest = Read(longest).Substring(0, StavkaWire.MAX_PLAYERS_LINE - 1) + "!";
    string everything = "{\"full_snapshot_interval\":12,\"delta_movement_threshold_meters\":0,\"contact_expiry_seconds\":120,\"detection_range_meters\":2000.125,"
      + "\"report_capturable\":true,\"report_player_control\":true,\"report_outcome\":true,\"report_ended_tasks\":true,\"report_hq_facts\":true}";
    StavkaTickReply all = StavkaWire.DecodeTick(Reply(everything, Status(",\"intent\":" + StavkaWire.Quote(longest)), "[]", "0.5"), 7);
    Check(all && all.fullInterval == 12 && all.movementThreshold == 0 && all.contactExpiry == 120 && all.detectionRange == 2000.125 && all.interval == 0.5
      && all.reportCapturable && all.reportPlayerControl && all.reportOutcome && all.reportEndedTasks && all.reportHqFacts, "a tick reply with every optional key is read, whole numbers and fractions alike");
    Check(all && all.intent == longest && all.intent.Length() == StavkaWire.MAX_PLAYERS_LINE, "the longest line for the players is read whole", longest);
    string strange = "{\"tick_rate_hint\":2000,\"later\":[{\"commands\":[1,2]},null],\"commands\":[{\"why\":{\"command_id\":\"x\"},\"params\":{\"group_id\":\"g-1\",\"note\":[[1]],\"destination\":[1,2,3]},\"type\":\"move_group\",\"command_id\":\"c1-1\"}],"
      + "\"commander_status\":{\"plan\":{\"mode\":\"rule\"},\"doctrine\":\"balanced\",\"mode\":\"llm\",\"active_groups\":3,\"decision_pending\":true,\"connected\":true},"
      + "\"config_updates\":{\"report_later\":true,\"nested\":{\"full_snapshot_interval\":0}},\"request_full_snapshot\":true,\"tick_id\":7,\"protocol_version\":1}";
    StavkaTickReply later = StavkaWire.DecodeTick(strange, 7);
    Check(later && later.full && later.mode == "llm" && later.fullInterval < 0 && later.commands.Count() == 1 && later.commands[0].valid && later.commands[0].id == "c1-1"
      && later.commands[0].groupId == "g-1" && later.commands[0].position == Vector(1, 2, 3), "a tick reply in another order, with keys the bridge does not know at every level, is read");
    Check(!StavkaWire.DecodeTick(Reply("{}", Status(), "[]"), 8) && !StavkaWire.DecodeTick("", 7) && !StavkaWire.DecodeTick("<html></html>", 7), "a reply to another tick, no body and a page are not taken");
    Check(StavkaWire.RetryBody(400, "{\"error\":{\"code\":\"EMPTY_REQUEST_BODY\",\"message\":\"the request has no body\"}}", "{}", 0)
      && !StavkaWire.RetryBody(400, "{\"error\":{\"code\":\"INVALID_REQUEST\",\"message\":\"EMPTY_REQUEST_BODY\"}}", "{}", 0), "only the app's word for an empty body is retried");
    Check(StavkaWire.ErrorCode("{\"error\":{\"code\":\"STALE_EPOCH\",\"message\":\"old\"}}") == "STALE_EPOCH" && StavkaWire.ErrorCode("{\"error\":\"no such page\"}").IsEmpty() && StavkaWire.ErrorCode("{\"error\":{\"code\":1010}}").IsEmpty()
      && StavkaWire.ErrorCode("502").IsEmpty() && StavkaWire.ErrorCode("<html></html>").IsEmpty(), "a refusal's code is read, and an answer that is not the service's has none");
    string cut = "{\"error\":{\"code\":\"MALFORMED_BODY\",\"message\":\"The request body is not strict UTF-8 JSON\"}}";
    Check(StavkaWire.RetryBody(400, cut, Reply("{}", Status(), "[]"), 2) && !StavkaWire.RetryBody(400, cut, Reply("{}", Status(), "[]"), 3), "a body that is JSON and arrives cut is sent again, three times at most");
    Check(!StavkaWire.RetryBody(400, cut, "{\"protocol_version\":1,", 0) && !StavkaWire.RetryBody(400, cut, "", 0) && !StavkaWire.RetryBody(400, "{\"error\":{\"code\":\"INVALID_MESSAGE\",\"message\":\"cut\"}}", "{}", 0),
      "a body that was no JSON when it was sent, or is no message, is not sent again as it was");
  }

  // Every order the protocol has, with every optional key and without, with
  // the longest texts, at the protocol's limit of 64 to a reply.
  void Orders()
  {
    string id = Repeat("g", 128);
    string there = "[-1000000,1000000,1e-7]";
    array<string> kinds = {
      "\"type\":\"spawn_group\",\"params\":{\"template\":\"" + id + "\",\"position\":" + there + "}",
      "\"type\":\"spawn_group\",\"params\":{\"template\":\"infantry_squad\",\"position\":[1157.6650390625,1,3282.45703125],\"faction\":\"OPFOR\",\"behavior\":\"defend\",\"target_objective\":\"" + id + "\"}",
      "\"type\":\"despawn_group\",\"params\":{\"group_id\":\"" + id + "\"}",
      "\"type\":\"move_group\",\"params\":{\"group_id\":\"" + id + "\",\"destination\":" + there + "}",
      "\"type\":\"attack_group\",\"params\":{\"group_id\":\"" + id + "\",\"destination\":" + there + ",\"behavior\":\"native\"}",
      "\"type\":\"sweep_group\",\"params\":{\"group_id\":\"" + id + "\",\"destination\":" + there + "}",
      "\"type\":\"defend_group\",\"params\":{\"group_id\":\"" + id + "\",\"position\":" + there + "}",
      "\"type\":\"defend_group\",\"params\":{\"group_id\":\"" + id + "\",\"position\":" + there + ",\"radius\":2000}",
      "\"type\":\"patrol_group\",\"params\":{\"group_id\":\"" + id + "\",\"position\":" + there + ",\"radius\":0.5}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"create\",\"position\":" + there + "}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"create\",\"position\":" + there + ",\"status\":\"contested\"}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"update\",\"status\":\"neutral\"}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"update\",\"position\":" + there + "}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"remove\"}",
      "\"type\":\"set_objective\",\"params\":{\"objective_id\":\"" + id + "\",\"action\":\"assign\",\"assignee_group_id\":\"" + id + "\"}",
      "\"type\":\"select_hq_task\",\"params\":{\"option_id\":\"" + id + "\",\"revision\":2147483647}"
    };
    array<string> orders = {};
    for (int i = 0; i < StavkaWire.MAX_COMMANDS; i++)
    {
      string number = i.ToString();
      orders.Insert("{\"command_id\":\"" + Repeat("c", 128 - number.Length()) + number + "\"," + kinds[i % kinds.Count()] + "}");
    }
    string body = Reply("{}", Status(), StavkaSnapshot.Join(orders));
    int started = System.GetTickCount();
    StavkaTickReply full = StavkaWire.DecodeTick(body, 7);
    int took = System.GetTickCount(started);
    string unread;
    if (full)
    {
      foreach (int at, StavkaCommand command : full.commands)
      {
        if (!command.valid) unread += " " + at.ToString() + ":" + command.kind;
      }
    }
    Check(full && full.commands.Count() == StavkaWire.MAX_COMMANDS && unread.IsEmpty(), "a reply with the most orders, of every kind, with the longest texts, is read whole",
      body.Length().ToString() + " bytes in " + took.ToString() + " ms" + unread);
    if (full) Check(full.commands[1].behavior == "defend" && full.commands[1].objectiveId == id && full.commands[6].radius == 30 && full.commands[7].radius == 2000 && full.commands[15].hqRevision == 2147483647
      && Math.AbsFloat(full.commands[1].position[0] - 1157.665) < 0.001, "the orders carry what the reply says");
    // A text the protocol allows and the game counts in bytes: 128 letters
    // outside ASCII are 256 bytes. That order fails; the reply is good.
    string letters = Repeat("Ж", 128);
    StavkaTickReply wide = StavkaWire.DecodeTick(Reply("{}", Status(), "[{\"command_id\":\"c1-1\",\"type\":\"despawn_group\",\"params\":{\"group_id\":\"" + letters + "\"}},{\"command_id\":\"c1-2\",\"type\":\"despawn_group\",\"params\":{\"group_id\":\"g-1\"}}]"), 7);
    Check(wide && wide.commands.Count() == 2 && !wide.commands[0].valid && wide.commands[1].valid, "an order that names a text too long for the game fails alone");
    StavkaTickReply unknown = StavkaWire.DecodeTick(Reply("{}", Status(), "[{\"command_id\":\"c1-1\",\"type\":\"later_order\",\"params\":{\"a\":{\"b\":[1]}}},{\"command_id\":\"c1-2\",\"type\":\"despawn_group\",\"params\":{\"group_id\":\"g-1\"}}]"), 7);
    Check(unknown && unknown.commands.Count() == 2 && !unknown.commands[0].valid && unknown.commands[1].valid, "an order of a kind the bridge does not know fails alone");
  }

  // ---------------------------------------------------------------- outcome

  // What the Commander refuses a body for: `own_result` is `won` exactly when
  // the body's own `faction` is one of `winner_factions`, `none` when there is
  // no winner, else `lost`.
  void Outcomes()
  {
    FactionManager factions = GetGame().GetFactionManager();
    array<string> engines = {"US", "USSR"};
    array<string> names = {"BLUFOR", "OPFOR", "Red Army"};
    foreach (string engine : engines)
    {
      foreach (string name : names)
      {
        StavkaConfig side = new StavkaConfig();
        side.engineFaction = engine;
        side.faction = name;
        foreach (string winner : engines)
        {
          array<int> winners = {};
          winners.Insert(factions.GetFactionIndex(factions.GetFactionByKey(winner)));
          string summary;
          string outcome = StavkaRuntime.Outcome(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners), side, summary);
          string expected = "lost";
          if (winner == engine) expected = "won";
          bool named = outcome.Contains("\"winner_factions\":[" + StavkaWire.Quote(name) + "]");
          Check(outcome.Contains("\"own_result\":\"" + expected + "\"") && named == (expected == "won"), engine + " reporting as " + name + ", won by " + winner + ": the winner and the side's own result agree", outcome);
        }
      }
    }
  }

  // -------------------------------------------------------------- snapshots

  static void Save(string name, string body)
  {
    FileHandle file = FileIO.OpenFile("$profile:stavka-wire-" + name + ".json", FileMode.WRITE);
    if (!file) return;
    file.Write(body);
    file.Close();
  }

  // The body a snapshot makes, kept for the Commander and checked against what
  // the game's REST client may carry.
  string Built(string name, StavkaSnapshot snapshot, int tick, bool full)
  {
    int started = System.GetTickCount();
    string body = snapshot.Build(tick, full);
    int took = System.GetTickCount(started);
    JsonLoadContext context = new JsonLoadContext();
    int version;
    Check(body.Length() <= StavkaWire.MAX_BYTES && context.LoadFromString(body) && context.ReadValue("protocol_version", version) && version == 1,
      name + ": the body is JSON and fits a request", body.Length().ToString() + " bytes of " + StavkaWire.MAX_BYTES.ToString() + ", built in " + took.ToString() + " ms");
    Save(name, body);
    return body;
  }

  // A name of 128 bytes that needs escapes and is outside ASCII.
  static string Name(int number)
  {
    string name = number.ToString() + " \"\\ ";
    while (name.Length() < 127) name += "Ж";
    if (name.Length() < 128) name += "!";
    return name;
  }

  // What each seat sends as the match gives it, then with every list full.
  void Seats()
  {
    Seat("us", us, usWire);
    Seat("ussr", ussr, ussrWire);
  }

  void Seat(string name, StavkaRuntime side, StavkaFixtureTransport wire)
  {
    if (!side || !side.connected || !side.hq) { Check(false, name + ": the seat's bridge runs"); return; }
    string connect = wire.Last("/api/connect");
    Save(name + "-connect", connect);
    string terrain = wire.Last("/api/map");
    Check(!terrain.IsEmpty() && terrain.Length() <= StavkaWire.MAX_BYTES, name + ": the map's terrain fits a request", terrain.Length().ToString() + " bytes");
    Save(name + "-map", terrain);
    StavkaSnapshot snapshot = new StavkaSnapshot(side.registry);
    side.hq.Refresh();
    Built(name + "-full", snapshot, 0, true);
    snapshot.Acknowledge(0);
    Built(name + "-delta", snapshot, 1, false);
    snapshot.Acknowledge(1);
    int bases = side.registry.bases.Count();
    Check(bases > 20 && side.registry.objectives.Count() == bases, name + ": every base is in the snapshot", bases.ToString() + " bases, " + side.hq.options.Count().ToString() + " options");
    // The most the seat's own code lists: MAX_OPTIONS, MAX_TASKS, MAX_ENDED,
    // the receipts of a tick, and the longest a fragment may be.
    side.hq.reportEnded = true;
    for (int i = side.hq.options.Count(); i < StavkaHq.MAX_OPTIONS; i++)
    {
      StavkaHqOption option = new StavkaHqOption();
      option.id = "seize:9" + i.ToString();
      option.targetId = "base-" + Repeat("b", 60) + i.ToString();
      option.label = StavkaWire.Cut("Seize control point " + Name(i));
      side.hq.options.Insert(option);
    }
    side.hq.revision++;
    side.hq.signature = "full";
    for (int j = side.hq.taskJson.Count(); j < StavkaHq.MAX_TASKS; j++)
    {
      side.hq.taskJson.Insert("{\"task_id\":" + StavkaWire.Quote("SeizeTask_" + Repeat("t", 100) + j.ToString()) + ",\"kind\":\"establish\",\"target_id\":" + StavkaWire.Quote("base-" + Repeat("b", 60) + j.ToString())
        + ",\"state\":\"assigned\",\"activity\":{\"groups\":20,\"members_alive\":128,\"stage\":\"awaiting_capacity\",\"supplies\":{\"delivered\":123456,\"required\":123456},\"vehicles\":12,\"build\":{\"value\":123456,\"required\":123456}}}");
    }
    for (int k = 0; k < StavkaHq.MAX_ENDED + 4; k++) side.hq.Ended("SeizeTask_" + Repeat("e", 100) + k.ToString(), "seize", "base-" + Repeat("b", 60) + k.ToString(), "cancelled", "Stavka cancelled it: " + Name(k));
    Receipts(side.registry);
    string most = Built(name + "-most", snapshot, 2, true);
    Check(side.hq.endedJson.Count() == StavkaHq.MAX_ENDED && most.Contains("\"ended_tasks\":["), name + ": the oldest ended tasks give way to the newest");
    // The end of the match: the tick that carries the outcome, then the
    // disconnect.
    snapshot.Acknowledge(2);
    side.reportOutcome = true;
    FactionManager factions = GetGame().GetFactionManager();
    array<int> winners = {};
    winners.Insert(factions.GetFactionIndex(factions.GetFactionByKey("US")));
    string summary;
    snapshot.outcomeJson = StavkaRuntime.Outcome(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners), side.config, summary);
    side.snapshot = snapshot;
    side.hq.Refresh();
    Built(name + "-outcome", snapshot, 3, false);
    side.Stop();
    Save(name + "-disconnect", wire.Last("/api/disconnect"));
    Check(wire.Last("/api/disconnect").Contains("\"outcome\":{"), name + ": the disconnect carries the outcome", summary);
  }

  // As many receipts as a tick carries, and more: the rest wait for the next.
  void Receipts(StavkaGroups registry)
  {
    for (int i = 1; i <= 300; i++) registry.Result("c" + registry.config.epoch.ToString() + "-" + (100000 + i).ToString(), "failed", StavkaWire.Cut("destination_not_reached " + Name(i)));
  }

  // A direct-squad bridge at every limit of its own code. Its registry is not
  // the running bridge's: nothing here is a squad of the game.
  void Direct()
  {
    StavkaConfig config = new StavkaConfig();
    config.sessionId = Repeat("s", 100);
    config.missionId = Repeat("m", 128);
    config.mapName = Repeat("M", 127) + "\"";
    config.epoch = 1;
    config.maxGroups = StavkaConfig.MAX_GROUPS_CEILING;
    config.manpower = 10000;
    config.ConfigureTemplates();
    Save("direct-connect", config.ConnectJson());
    Save("direct-map", StavkaTerrain.Upload(config));
    StavkaObjectiveState.s_bReportCapturable = true;
    StavkaGroupState.s_bReportPlayerControl = true;
    StavkaGroups registry = new StavkaGroups(config);
    registry.RefreshBases();
    int bases = registry.objectives.Count();
    StavkaSnapshot snapshot = new StavkaSnapshot(registry);
    Fill(registry, 0);
    string full = Built("direct-full", snapshot, 0, true);
    Check(registry.groups.Count() == StavkaConfig.MAX_GROUPS_CEILING && registry.contacts.Count() == 256 && registry.events.Count() == 256 && registry.objectives.Count() == 128,
      "direct: every list is as long as the bridge lets it be", registry.objectives.Count().ToString() + " objectives, " + bases.ToString() + " of them bases");
    snapshot.Acknowledge(0);
    Check(registry.dirtyReceipts.Count() == 300 - 256 && registry.events.IsEmpty(), "direct: a tick carries 256 receipts and the rest wait", registry.dirtyReceipts.Count().ToString() + " wait");
    // The next tick: everything of the last is gone and as much is new.
    registry.groups.Clear();
    registry.contacts.Clear();
    array<string> planned = {};
    foreach (string id, StavkaObjectiveState objective : registry.objectives)
    {
      if (!objective.nativeBase) planned.Insert(id);
    }
    foreach (string old : planned) registry.objectives.Remove(old);
    Fill(registry, 1000);
    Built("direct-delta", snapshot, 1, false);
    snapshot.Acknowledge(1);
    // And one in which every squad only moved.
    foreach (string groupId, StavkaManagedGroup squad : registry.groups) squad.state.position = squad.state.position + Vector(-250.5, 0.25, -12.125);
    Built("direct-moved", snapshot, 2, false);
    StavkaObjectiveState.s_bReportCapturable = false;
    StavkaGroupState.s_bReportPlayerControl = false;
    Save("direct-disconnect", "{" + config.IdentityJson() + ",\"reason\":\"mission_ended\"}");
  }

  void Fill(StavkaGroups registry, int first)
  {
    array<string> statuses = {"initializing", "idle", "moving", "engaged", "defending", "patrolling"};
    for (int i = 0; i < StavkaConfig.MAX_GROUPS_CEILING; i++)
    {
      StavkaManagedGroup squad = new StavkaManagedGroup();
      squad.state.id = "g-" + (first + i).ToString() + Repeat("g", 120);
      squad.state.faction = registry.config.faction;
      squad.state.templateName = Name(i);
      squad.state.position = Vector(12800 - i, -204.8, 999999.94);
      squad.state.current = 6;
      squad.state.maximum = 6;
      squad.state.status = statuses[i % statuses.Count()];
      squad.state.controllable = i % 2 == 0;
      registry.groups.Set(squad.state.id, squad);
    }
    array<string> types = {"infantry", "vehicle", "unknown"};
    for (int j = 0; j < 256; j++)
    {
      StavkaKnownEnemy contact = new StavkaKnownEnemy();
      contact.id = "contact-" + (first + j).ToString() + Repeat("e", 110);
      contact.reporter = "g-" + (first + j % StavkaConfig.MAX_GROUPS_CEILING).ToString() + Repeat("g", 120);
      contact.type = types[j % 3];
      contact.position = Vector(-0.0004, j, 12345.678);
      contact.observedAt = registry.Now() - j;
      registry.contacts.Set(contact.id, contact);
    }
    for (int k = 0; k < 300; k++) registry.Event("group_control_returned", "g-" + (first + k % StavkaConfig.MAX_GROUPS_CEILING).ToString() + Repeat("g", 120), Vector(k, 0, -k));
    vector ground = registry.bases.GetElement(0).GetOwner().GetOrigin();
    array<string> owners = {"friendly", "enemy", "neutral", "contested"};
    for (int o = 0; o < 128; o++)
    {
      StavkaCommand create = new StavkaCommand();
      create.id = "c1-" + (first + o + 1).ToString();
      create.kind = "set_objective";
      create.objectiveId = "plan-" + (first + o).ToString() + Repeat("o", 110);
      create.action = "create";
      create.status = owners[o % 4];
      create.position = ground;
      create.hasPosition = true;
      registry.Objective(create);
    }
    registry.dirtyReceipts.Clear();
    Receipts(registry);
  }

  void Finish()
  {
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-wire-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaWireSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
