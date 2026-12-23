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
// keys refused for ten minutes stop it. The result is
// $profile:stavka-off-smoke-result.json.
//
// `-stavkaSmoke 1 -stavkaSmokeHqOff 1` on the HQ world: one bridge in the US
// commander seat under a grant. Refused keys lend the seat to the game as a
// silent service does, and the same session takes it again. The result is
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
  int phase;
  float nextAt = 5;
  float phaseAt;
  int ticksBefore;
  int connectsBefore;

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

  // A new direct-squad bridge whose connect gets this answer.
  void Begin(int connectStatus)
  {
    wire = new StavkaFixtureTransport();
    wire.connectStatus = connectStatus;
    bridge = StavkaHqDualSmoke.Bridge(Settings(), wire);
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

  // What a refusal at the first connect leaves: a bridge that stopped after
  // one request, and the game's own rule at the bases.
  void CheckRefused(int status)
  {
    Check(bridge && !bridge.active && !bridge.connected && wire.Count("/api/connect") == 1, "an HTTP " + status.ToString() + " at the first connect stops the bridge, which does not ask again", Asked());
    Check(!AiSeizes(), "after an HTTP " + status.ToString() + " at the first connect bases need a player, as in the stock game");
  }

  // The line for a profile with this text, or for none when the text is
  // empty: read from the run's own file, never from $profile:stavka.json.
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
    Check(ProfileLine("{\"enabled\":true,\"session_id\":\"off-smoke\",\"mission_id\":\"off-smoke\",\"mission_epoch\":1," + keys + "}") == "loads", "a whole profile loads");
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
    Check(!bridge.active && !AiSeizes(), "keys refused for " + StavkaRuntime.KEYS_WAIT_MINUTES.ToString() + " minutes stop the bridge, and bases need a player again", Asked());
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
    // A lent seat is taken again at most once in StavkaHq.RETAKE_SECONDS.
    if (!InControl() && Now() - phaseAt < StavkaHq.RETAKE_SECONDS + 15) return;
    Check(InControl() && bridge.failures == 0 && wire.Count("/api/connect") == 1, "when the service accepts the key again the same session takes the seat again", Math.Round(Now() - phaseAt).ToString() + " s later, " + wire.Count("/api/connect").ToString() + " connect");
    Finish();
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
