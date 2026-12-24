// The acceptance run of what a bridge does, and what a server's owner reads,
// when the service refuses it or does not answer (StavkaRuntime.Fail;
// StavkaConfig.Stopped, KeysRefused and Waiting). No network, credentials,
// model or players: real bridges talk to StavkaFixtureTransport, which answers
// 401, 403, nothing and 503 in place of the Commander. The lines themselves
// are in the server log, after `[Stavka] `.
//
// `-stavkaSmoke 1 -stavkaSmokeOff 1` on Conflict Arland: direct-squad bridges,
// one after the other. Keys refused at the first connect stop the bridge at
// once; a service that does not answer, or refuses the keys of a session it
// had accepted, does not, and the session goes on when it answers again;
// keys refused for ten minutes stop it. Keys accepted before are waited out at
// the connect of a later bridge too, others are not, nor are those once they
// were refused for ten minutes, one refusal after the other with nothing
// between them. A connect and a tick that arrive cut off are sent again as they
// were, three times at most, but a tick the Commander may have for as long as it
// takes. A map that does not get through does not keep the ticks back. A bridge
// refused after the end of its match still says goodbye, with the result.
// Orders that come long after their tick, and a spawn at a base of the other
// side, are refused. The result is $profile:stavka-off-smoke-result.json.
//
// `-stavkaSmoke 1 -stavkaSmokeHqOff 1` on the HQ world: one bridge in the US
// commander seat under a grant. Refused keys lend the seat to the game as a
// silent service does, and the same session takes it again; a selection that
// comes long after its tick is refused. The result is
// $profile:stavka-hq-off-smoke-result.json.
class StavkaOffSmoke
{
  static const string FACTION = "US";

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref array<string> results = {};
  bool seat;
  bool failed;
  bool done;
  // Do not wait out the time between two tries of a request.
  bool hurry;
  int phase;
  float nextAt = 5;
  float phaseAt;
  int ticksBefore;
  int connectsBefore;
  int manpowerBefore;
  string home;
  string enemyBase;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeOff", value) && value == "1";
  }

  static bool SeatRequested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqOff", value) && value == "1";
  }

  // The seat run takes the seat here, at the game mode's start, as a server's
  // bridge does; the other starts its bridges as it goes.
  void StavkaOffSmoke(bool hqSeat)
  {
    seat = hqSeat;
    if (!seat) return;
    // Time for the connect and for the first replies under the grant.
    nextAt = 10;
    StavkaConfig shared = Settings();
    shared.hqMode = true;
    shared.mapName = "Everon";
    wire = new StavkaFixtureTransport();
    wire.mode = "llm";
    bridge = StavkaHqDualSmoke.Bridge(shared.Side(FACTION), wire);
  }

  static StavkaConfig Settings()
  {
    StavkaConfig config = new StavkaConfig();
    config.enabled = true;
    config.sessionId = "off-smoke";
    config.missionId = "off-smoke";
    config.epoch = 1;
    config.uploadTerrain = false;
    config.opposition = false;
    config.ConfigureTemplates();
    return config;
  }

  // A new direct-squad bridge whose connect gets this answer, with keys of its
  // own when named, as in a match of its own.
  void Begin(int connectStatus, string key = "", bool terrain = false)
  {
    if (bridge) bridge.Stop();
    hurry = false;
    StavkaConfig settings = Settings();
    settings.apiKey = key;
    settings.uploadTerrain = terrain;
    wire = new StavkaFixtureTransport();
    wire.connectStatus = connectStatus;
    bridge = StavkaHqDualSmoke.Bridge(settings, wire);
  }

  // The next `count` requests to this path arrive cut off.
  void Cut(string path, int count)
  {
    wire.cutPath = path;
    wire.cut = count;
  }

  // The start of the pending request moves back, not the clock.
  void Age(float seconds)
  {
    bridge.pendingSince -= seconds;
  }

  // Whether the answers this phase waits to see lost are not lost yet. A
  // stopped bridge sends nothing: the phase then ends, and its check fails.
  bool Losing()
  {
    return wire.lost > 0 && Now() - phaseAt < 10;
  }

  // The receipt of an order as `status:reason`.
  string Answer(string id)
  {
    StavkaCommandReceipt receipt = bridge.registry.receipts.Get(id);
    if (!receipt) return "none";
    return receipt.status + ":" + receipt.reason;
  }

  // Whether a tick carried this answer to the Commander.
  bool Told(string id, string reason)
  {
    return wire.Saw("/api/tick", StavkaCoreSmoke.Receipt(id, "failed", reason));
  }

  vector At(string base)
  {
    return bridge.registry.bases.Get(base).GetOwner().GetOrigin();
  }

  // The commander's headquarters, and a base the other side holds.
  void FindBases()
  {
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (!base || !base.GetFaction()) continue;
      bool own = base.GetFaction().GetFactionKey() == bridge.config.engineFaction;
      if (own && base.IsHQ()) home = id;
      else if (!own && enemyBase.IsEmpty()) enemyBase = id;
    }
  }

  void Move(string id)
  {
    wire.queued.Insert(StavkaCoreSmoke.Order(id, "move_group", "\"group_id\":\"g-off-squad\",\"destination\":" + StavkaWire.Position(At(home) + Vector(90, 0, 60))));
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaOffSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaOffSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  void Go(int next, float seconds)
  {
    phase = next;
    phaseAt = Now();
    nextAt = phaseAt + seconds;
  }

  // The rule the direct-squad bridge lifts while it runs: AI squads alone take
  // a base.
  static bool AiSeizes()
  {
    return SCR_CampaignSeizingComponent.s_bStavkaAISeizing;
  }

  string Asked()
  {
    return wire.Count("/api/connect").ToString() + " connects, " + bridge.failures.ToString() + " failures in a row";
  }

  string Maps()
  {
    return wire.Count("/api/map").ToString() + " maps, " + wire.Count("/api/tick").ToString() + " ticks";
  }

  // What a refusal at the first connect leaves: a bridge that stopped after
  // one request, and the game's own rule at the bases.
  void CheckRefused(int status)
  {
    Check(bridge && !bridge.active && !bridge.connected && wire.Count("/api/connect") == 1, "an HTTP " + status.ToString() + " at the first connect stops the bridge, which does not ask again", Asked());
    Check(!AiSeizes(), "after an HTTP " + status.ToString() + " at the first connect bases need a player, as in the stock game");
  }

  // The line for a profile with this text, or for none when the text is
  // empty: read from the run's own file, never from $profile:stavka.json.
  protected static string s_sUnknown;
  static string ProfileLine(string text)
  {
    string path = "$profile:stavka-off-smoke-profile.json";
    if (!text.IsEmpty())
    {
      FileHandle file = FileIO.OpenFile(path, FileMode.WRITE);
      if (!file) return "";
      file.Write(text);
      file.Close();
    }
    StavkaConfig probe = new StavkaConfig();
    string line = "loads";
    if (!probe.LoadFrom(path)) line = probe.Off();
    s_sUnknown = "";
    if (!probe.unknownKeys.IsEmpty()) s_sUnknown = probe.Unknown();
    if (!text.IsEmpty()) FileIO.DeleteFile(path);
    return line;
  }

  // What StavkaRuntime.StartAll prints for each profile that starts no bridge
  // (StavkaConfig.Off). The host agent takes `Profile refused: ` with
  // `; bridge disabled` for a stop, and must take the two `Off: ` for nothing.
  void CheckProfileLines()
  {
    string keys = "\"api_key\":\"off-smoke-key-value\",\"access_client_id\":\"off-smoke-id-value\",\"access_client_secret\":\"off-smoke-secret-value\"";
    string none = ProfileLine("");
    Check(none.StartsWith("Off: no profile ($profile:stavka.json is not there)") && !none.Contains("; bridge"), "no profile: the line says that the addon is off and names the file", none);
    string disabled = ProfileLine("{\"enabled\":false," + keys + "}");
    Check(disabled.StartsWith("Off: \"enabled\" is false in $profile:stavka.json") && !disabled.Contains("; bridge"), "a profile turned off: the line says so", disabled);
    string broken = ProfileLine("this is not JSON");
    Check(broken.StartsWith("Profile refused: $profile:stavka.json is not valid JSON; bridge disabled"), "a profile that is not JSON: the line names the file", broken);
    string field = ProfileLine("{\"enabled\":true,\"session_id\":\"off-smoke\",\"mission_id\":\"off-smoke\",\"mission_epoch\":1,\"api_key\":\"\",\"access_client_id\":\"off-smoke-id-value\",\"access_client_secret\":\"off-smoke-secret-value\"}");
    Check(field.StartsWith("Profile refused: api_key in $profile:stavka.json is missing or not acceptable; bridge disabled"), "a profile without a key: the line names the key", field);
    string wrong = ProfileLine("{\"enabled\":true,\"session_id\":\"off-smoke\",\"mission_id\":\"off-smoke\",\"mission_epoch\":1," + keys + ",\"doctrine\":\"off-smoke-doctrine-value\"}");
    Check(wrong.StartsWith("Profile refused: doctrine in $profile:stavka.json is missing or not acceptable; bridge disabled"), "a profile with a wrong value: the line names the key", wrong);
    string all = none + disabled + broken + field + wrong + StavkaConfig.Stopped(401) + StavkaConfig.Stopped(403) + StavkaConfig.Stopped(401, 10) + StavkaConfig.KeysRefused(403, 10);
    Check(!all.Contains("-value"), "no line holds a value of the profile");
    string whole = "{\"enabled\":true,\"session_id\":\"off-smoke\",\"mission_id\":\"off-smoke\",\"mission_epoch\":1," + keys;
    Check(ProfileLine(whole + "}") == "loads" && s_sUnknown.IsEmpty(), "a whole profile loads, and no key of it is unknown", s_sUnknown);
    string misspelt = ProfileLine(whole + ",\"hq_mode\":true,\"hq_squad\":\"off-smoke-squad-value\",\"Manpower\":9}");
    Check(misspelt == "loads" && s_sUnknown.Contains(": \"hq_squad\" \"Manpower\". ") && !s_sUnknown.Contains("-value"), "a profile with misspelt keys loads, and a line names them", s_sUnknown);
  }

  // What the game gives a bridge to send with in this process: a server
  // started with -noBackend, as every check is, may have no REST client. Only
  // asked, never used: no request leaves this run.
  void NoteRestClient()
  {
    RestApi api = GetGame().GetRestApi();
    string has = "no REST API";
    if (api)
    {
      has = "a REST API and no context for the origin";
      if (api.GetContext(StavkaConfig.PINNED_ORIGIN)) has = "a REST API and a context for the origin";
    }
    Print("[StavkaOffSmoke] NOTE this process has " + has + ".", LogLevel.NORMAL);
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (Now() >= nextAt)
    {
      nextAt = Now() + 0.5;
      if (seat) StepSeat();
      else Step();
    }
    if (done) return;
    if (hurry) bridge.nextRequest = Math.Min(bridge.nextRequest, Now() + 0.5);
    if (bridge) bridge.Update(timeSlice);
  }

  void Step()
  {
    if (phase == 0)
    {
      NoteRestClient();
      CheckProfileLines();
      Begin(401);
      Go(1, 5);
      return;
    }
    if (phase == 1)
    {
      CheckRefused(401);
      Begin(403);
      Go(2, 5);
      return;
    }
    if (phase == 2)
    {
      CheckRefused(403);
      // No status at all, as from a request that timed out.
      Begin(0);
      // The first connect 2 s after the start, the next 2 s and 4 s later.
      Go(3, 10);
      return;
    }
    if (phase == 3)
    {
      Check(bridge.active && !bridge.connected && wire.Count("/api/connect") >= 3 && bridge.failures >= 3, "a service that does not answer the first connect does not stop the bridge, which asks again", Asked());
      wire.connectStatus = 200;
      Go(4, 10);
      return;
    }
    if (phase == 4)
    {
      Check(bridge.active && bridge.connected && bridge.failures == 0 && wire.Count("/api/tick") > 0 && AiSeizes(), "once the service answers the bridge connects and sends its snapshots", wire.Count("/api/tick").ToString() + " ticks");
      connectsBefore = wire.Count("/api/connect");
      wire.tickStatus = 503;
      Go(5, 8);
      return;
    }
    if (phase == 5)
    {
      Check(bridge.active && bridge.failures >= 2 && AiSeizes(), "an HTTP 503 at a tick does not stop the bridge, and AI squads alone can still take a base", Asked());
      wire.tickStatus = 200;
      ticksBefore = bridge.tick;
      Go(6, 12);
      return;
    }
    if (phase == 6)
    {
      Check(bridge.active && bridge.failures == 0 && bridge.tick > ticksBefore, "it goes on when the service answers again", "tick " + ticksBefore.ToString() + " then " + bridge.tick.ToString());
      wire.tickStatus = 401;
      Go(7, 8);
      return;
    }
    if (phase == 7)
    {
      Check(bridge.active && bridge.connected && bridge.failures >= 2 && AiSeizes(), "an HTTP 401 at a tick of a session the service had accepted does not stop the bridge either, and AI squads alone can still take a base", Asked());
      wire.tickStatus = 200;
      ticksBefore = bridge.tick;
      Go(8, 12);
      return;
    }
    if (phase == 8)
    {
      Check(bridge.active && bridge.failures == 0 && bridge.tick > ticksBefore && wire.Count("/api/connect") == connectsBefore, "when the service accepts the key again the same session goes on, with no new connect",
        "tick " + ticksBefore.ToString() + " then " + bridge.tick.ToString() + ", " + wire.Count("/api/connect").ToString() + " connects");
      wire.tickStatus = 403;
      Go(9, 4);
      return;
    }
    if (phase == 9)
    {
      Check(bridge.active && bridge.keysRefused, "an HTTP 403 at a tick is waited out in the same way", Asked());
      // The rest of the wait, without waiting for it: its start moves, not the clock.
      bridge.keysRefusedAt -= StavkaRuntime.KEYS_WAIT_MINUTES * 60;
      Go(10, 10);
      return;
    }
    if (phase == 10)
    {
      Check(!bridge.active && !AiSeizes(), "keys refused for " + StavkaRuntime.KEYS_WAIT_MINUTES.ToString() + " minutes stop the bridge, and bases need a player again", Asked());
      Begin(401);
      Go(11, 8);
      return;
    }
    if (phase == 11)
    {
      Check(!bridge.active && wire.Count("/api/connect") == 1, "a later match does not wait for those keys again", Asked());
      Begin(200);
      Go(12, 5);
      return;
    }
    if (phase == 12)
    {
      Check(bridge.active && bridge.connected, "it connects when the service accepts them again", Asked());
      Begin(401);
      Go(13, 10);
      return;
    }
    if (phase == 13)
    {
      Check(bridge.active && !bridge.connected && bridge.keysRefused && wire.Count("/api/connect") >= 3, "and from then on keys the service accepted before are waited out at the connect of a later match too", Asked());
      wire.connectStatus = 200;
      Go(14, 12);
      return;
    }
    if (phase == 14)
    {
      Check(bridge.active && bridge.connected && wire.Count("/api/tick") > 0, "when the service accepts them again that match goes on", Asked());
      Begin(401, "off-smoke-other-key");
      Go(15, 8);
      return;
    }
    if (phase == 15)
    {
      Check(!bridge.active && wire.Count("/api/connect") == 1, "other keys, which the service never accepted, are final at once", Asked());
      Begin(200);
      Cut("/api/connect", 2);
      Go(16, 12);
      return;
    }
    if (phase == 16)
    {
      Check(bridge.active && bridge.connected && wire.Count("/api/connect") == 3 && wire.Count("/api/tick") > 0, "a connect that arrives cut off is sent again", Asked());
      Begin(200);
      Cut("/api/connect", 100);
      Go(17, 20);
      return;
    }
    if (phase == 17)
    {
      Check(!bridge.active && wire.Count("/api/connect") == 4, "one that arrives cut off every time stops the bridge after three more tries", Asked());
      Begin(200, "", true);
      Cut("/api/map", 1);
      Go(18, 40);
      return;
    }
    if (phase == 18)
    {
      Check(bridge.active && bridge.mapUploaded && wire.Count("/api/map") == 2 && wire.otherBodies.Count() == 3 && wire.otherBodies[1] == wire.otherBodies[2], "a map that arrives cut off is sent again as it was", wire.Count("/api/map").ToString() + " maps");
      // From here on each part has a bridge of its own.
      Begin(200);
      Go(19, 5);
      return;
    }
    if (phase == 19)
    {
      // A tick a script error left as no JSON.
      wire.strict = true;
      ticksBefore = bridge.tick;
      bridge.pendingPath = "/api/tick";
      bridge.pendingBody = "{\"protocol_version\":1,";
      Go(20, 6);
      return;
    }
    if (phase == 20)
    {
      Check(bridge.active && bridge.failures == 0 && bridge.tick > ticksBefore && wire.unreadable == 1, "a tick that was no JSON when it was sent is built again at once", wire.unreadable.ToString() + " refused");
      Begin(200);
      Go(21, 5);
      return;
    }
    if (phase == 21)
    {
      Cut("/api/tick", 4);
      ticksBefore = bridge.tick;
      hurry = true;
      Go(22, 6);
      return;
    }
    if (phase == 22)
    {
      Check(bridge.active && bridge.failures == 0 && bridge.tick > ticksBefore && wire.cut == 0 && wire.SentAgain() == 4, "a tick that arrives cut off four times in a row is built again", "sent " + wire.SentAgain().ToString() + " times");
      Begin(200);
      Go(23, 5);
      return;
    }
    if (phase == 23)
    {
      wire.lost = 1;
      Go(24, 0.1);
      return;
    }
    if (phase == 24)
    {
      if (Losing()) return;
      ticksBefore = bridge.tick;
      Cut("/api/tick", 4);
      hurry = true;
      Go(25, 6);
      return;
    }
    if (phase == 25)
    {
      Check(bridge.active && wire.cut == 0 && bridge.failures == 0 && bridge.tick > ticksBefore && wire.SentAgain() == 6, "but not one whose first answer was lost: it is sent as it was until it arrives, and the session goes on",
        "sent " + wire.SentAgain().ToString() + " times, tick " + ticksBefore.ToString() + " then " + bridge.tick.ToString());
      Begin(200);
      Go(26, 5);
      return;
    }
    if (phase == 26)
    {
      FindBases();
      if (home.IsEmpty() || enemyBase.IsEmpty()) { Check(false, "the world has a headquarters and a base of the other side"); Finish(); return; }
      // Manpower moves only with squads.
      bridge.registry.income = false;
      wire.queued.Insert(StavkaCoreSmoke.SpawnAt("off-squad", At(home) + Vector(90, 0, 0)));
      Go(27, 1);
      return;
    }
    if (phase == 27)
    {
      if (!Answer("off-squad").StartsWith("completed") && Now() - phaseAt < 45) return;
      Check(Answer("off-squad").StartsWith("completed"), "a squad appears at a base of its side", Answer("off-squad"));
      if (!bridge.registry.groups.Contains("g-off-squad")) { Finish(); return; }
      manpowerBefore = bridge.config.manpower;
      Move("off-late-move");
      wire.queued.Insert(StavkaCoreSmoke.SpawnAt("off-late-spawn", At(home) + Vector(90, 0, 0)));
      wire.lost = 1;
      Go(28, 0.1);
      return;
    }
    if (phase == 28)
    {
      if (Losing()) return;
      Age(60);
      Go(29, 5);
      return;
    }
    if (phase == 29)
    {
      Check(Answer("off-late-move") == "failed:order_too_old" && Answer("off-late-spawn") == "failed:order_too_old" && StavkaCoreSmoke.Waypoints(bridge.registry.groups.Get("g-off-squad")) == 0
        && bridge.registry.groups.Count() == 1 && bridge.config.manpower == manpowerBefore, "orders in an answer that comes a minute after their tick are not carried out and cost nothing",
        Answer("off-late-move") + ", " + Answer("off-late-spawn") + ", " + bridge.registry.groups.Count().ToString() + " squads");
      Check(Told("off-late-move", "order_too_old") && Told("off-late-spawn", "order_too_old"), "and the Commander is told so");
      Move("off-move");
      wire.lost = 1;
      Go(30, 0.1);
      return;
    }
    if (phase == 30)
    {
      if (Losing()) return;
      // The fixture loses an answer at once; the bridge gives up on one after 25 s.
      Age(25);
      Go(31, 5);
      return;
    }
    if (phase == 31)
    {
      Check(wire.lost == 0 && Answer("off-move").StartsWith("accepted") && StavkaCoreSmoke.Waypoints(bridge.registry.groups.Get("g-off-squad")) == 1, "one lost answer does not cost the order, which comes 27 s after its tick", Answer("off-move"));
      wire.queued.Insert(StavkaCoreSmoke.SpawnAt("off-taken", At(enemyBase) + Vector(90, 0, 0)));
      Go(32, 3);
      return;
    }
    if (phase == 32)
    {
      Check(Answer("off-taken") == "failed:spawn_not_at_held_objective" && bridge.registry.groups.Count() == 1 && bridge.config.manpower == manpowerBefore && Told("off-taken", "spawn_not_at_held_objective"),
        "a squad is not raised at a base the other side holds, and it costs nothing", enemyBase + ": " + Answer("off-taken"));
      Begin(200, "", true);
      wire.mapStatus = 413;
      Go(33, 10);
      return;
    }
    if (phase == 33)
    {
      Check(bridge.active && wire.Count("/api/map") == 1 && wire.Count("/api/tick") > 0, "a map the service refuses does not stop the bridge, which sends its snapshots", Maps());
      Begin(200, "", true);
      wire.mapStatus = 503;
      Go(34, 100);
      return;
    }
    if (phase == 34)
    {
      Check(bridge.active && wire.Count("/api/map") == 3 && wire.Count("/api/tick") > 100, "a map the service never answers is tried three times in the match, with snapshots between them", Maps());
      Begin(200);
      Go(35, 5);
      return;
    }
    if (phase == 35)
    {
      wire.tickStatus = 401;
      hurry = true;
      Go(36, 2);
      return;
    }
    if (phase == 36)
    {
      Check(bridge.active && bridge.keysRefused, "the keys are refused again", Asked());
      // The service is away for the rest of the ten minutes.
      bridge.keysRefusedAt -= StavkaRuntime.KEYS_WAIT_MINUTES * 60;
      wire.tickStatus = 503;
      Go(37, 2);
      return;
    }
    if (phase == 37)
    {
      wire.tickStatus = 401;
      Go(38, 2);
      return;
    }
    if (phase == 38)
    {
      Check(bridge.active && bridge.keysRefused, "a key refused before and after an outage of ten minutes was not refused for ten minutes, and the bridge goes on", Asked());
      wire.tickStatus = 200;
      Go(39, 3);
      return;
    }
    if (phase == 39)
    {
      Check(bridge.active && bridge.failures == 0, "when the service accepts it the same session goes on", Asked());
      Begin(200);
      wire.reportOutcome = true;
      Go(40, 5);
      return;
    }
    if (phase == 40)
    {
      Check(bridge.active && bridge.reportOutcome, "a new bridge is asked for the result", Asked());
      wire.tickStatus = 409;
      array<int> winners = {};
      winners.Insert(GetGame().GetFactionManager().GetFactionIndex(GetGame().GetFactionManager().GetFactionByKey("USSR")));
      bridge.End(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners));
      Go(41, 3);
      return;
    }
    Check(!bridge.active && wire.Last("/api/disconnect").Contains("\"reason\":\"mission_ended\",\"outcome\":{\"winner_factions\":[\"OPFOR\"]"), "a bridge refused after the end of its match says goodbye, with the result", wire.Last("/api/disconnect"));
    Finish();
  }

  bool InControl()
  {
    return bridge.hq.InControl() && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(FACTION);
  }

  // The game's AI commander acts in the seat while the bridge goes on.
  bool Lent()
  {
    return bridge.active && bridge.connected && bridge.hq.yielded && !bridge.hq.released && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(FACTION);
  }

  void StepSeat()
  {
    if (!bridge || !bridge.hq)
    {
      Check(false, "the bridge takes the " + FACTION + " commander seat");
      Finish();
      return;
    }
    if (phase == 0)
    {
      Check(bridge.connected && InControl(), "under a grant Stavka holds the " + FACTION + " commander seat");
      wire.tickStatus = 503;
      Go(1, 8);
      return;
    }
    if (phase == 1)
    {
      Check(Lent(), "after three requests answered HTTP 503 the seat is lent to the game", Asked());
      wire.tickStatus = 200;
      Go(2, 0.5);
      return;
    }
    if (phase == 2)
    {
      // The retry comes up to 8 s after the last failure.
      if (!InControl() && Now() - phaseAt < 15) return;
      Check(InControl() && bridge.failures == 0, "when the service answers again Stavka takes the seat again");
      wire.tickStatus = 401;
      Go(3, 8);
      return;
    }
    if (phase == 3)
    {
      Check(Lent(), "after three requests answered HTTP 401 the seat is lent to the game in the same way, and the bridge goes on", Asked());
      wire.tickStatus = 200;
      Go(4, 0.5);
      return;
    }
    if (phase == 4)
    {
      // A lent seat is taken again at most once in StavkaHq.RETAKE_SECONDS.
      if (!InControl() && Now() - phaseAt < StavkaHq.RETAKE_SECONDS + 15) return;
      Check(InControl() && bridge.failures == 0 && wire.Count("/api/connect") == 1, "when the service accepts the key again the same session takes the seat again", Math.Round(Now() - phaseAt).ToString() + " s later, " + wire.Count("/api/connect").ToString() + " connect");
      Go(5, 3);
      return;
    }
    if (phase == 5)
    {
      if (!Choose("off-late")) return;
      wire.lost = 1;
      Go(6, 0.1);
      return;
    }
    if (phase == 6)
    {
      if (Losing()) return;
      Age(60);
      Go(7, 5);
      return;
    }
    if (phase == 7)
    {
      Check(Answer("off-late") == "failed:hq_revision_stale" && Told("off-late", "hq_revision_stale") && bridge.hq.made.IsEmpty() && InControl(), "a selection in an answer that comes a minute after its tick is not carried out, and the general may choose again", Answer("off-late"));
      if (!Choose("off-again")) return;
      Go(8, 3);
      return;
    }
    Check(Answer("off-again").StartsWith("completed") && bridge.hq.made.Count() == 1, "the next selection is", Answer("off-again"));
    Finish();
  }

  // Queues a selection of the first option; false, and the run over, without one.
  bool Choose(string id)
  {
    if (!bridge.hq.options.IsEmpty())
    {
      wire.Queue(id, bridge.hq.options[0].id, bridge.hq.revision);
      return true;
    }
    Check(false, "the seat has an option to select", "from one starting place no base is in reach; -stavkaReportStart names another");
    Finish();
    return false;
  }

  void Finish()
  {
    done = true;
    if (bridge) bridge.Stop();
    string status = "passed";
    if (failed) status = "failed";
    string path = "$profile:stavka-off-smoke-result.json";
    if (seat) path = "$profile:stavka-hq-off-smoke-result.json";
    FileHandle file = FileIO.OpenFile(path, FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaOffSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
