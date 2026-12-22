class StavkaHttpCallback : RestCallback
{
  StavkaRuntime owner;
  int generation;

  void StavkaHttpCallback(StavkaRuntime runtime, int requestGeneration)
  {
    owner = runtime;
    generation = requestGeneration;
    SetOnSuccess(Success);
    SetOnError(Failure);
  }

  void Success() { if (owner) owner.Response(generation, GetHttpCode(), GetData()); }
  void Failure()
  {
    if (GetHttpCode() == 415)
    {
      // Report only known, credential-free media-type errors, never arbitrary
      // response bodies or request headers.
      string error = GetData();
      if (error == "Unsupported content-type: application/octet-stream") Print("[Stavka] Native REST uses application/octet-stream.", LogLevel.ERROR);
      if (error == "Unsupported content-type: text/plain") Print("[Stavka] Native REST uses text/plain.", LogLevel.ERROR);
      if (error == "Unsupported content-type: application/x-www-form-urlencoded") Print("[Stavka] Native REST uses application/x-www-form-urlencoded.", LogLevel.ERROR);
    }
    if (owner) owner.Response(generation, GetHttpCode(), GetData());
  }
}

// Where a bridge's requests go. The game's REST client in production
// (StavkaRestTransport); an acceptance run may give a runtime a stand-in
// before Start, and Start refuses one in any other process. Everything above
// the transport, connect, tick, receipts and stop, is the same either way.
class StavkaTransport
{
  static const int SENT = 0;
  static const int NO_CONTEXT = 1;
  static const int HEADERS_REJECTED = 2;

  // Send one request; its answer comes to owner.Response(generation, ...).
  int Post(StavkaRuntime owner, int generation, StavkaConfig config, string path, string body) { return NO_CONTEXT; }
  // Forget the answer of the request in flight.
  void Abandon() {}
  // Best effort, no answer awaited.
  void Disconnect(StavkaConfig config, string body) {}
  bool IsProduction() { return false; }
}

class StavkaRestTransport : StavkaTransport
{
  ref StavkaHttpCallback callback;
  RestContext context;

  override int Post(StavkaRuntime owner, int generation, StavkaConfig config, string path, string body)
  {
    context = GetGame().GetRestApi().GetContext(config.origin);
    if (!context) return NO_CONTEXT;
    if (!context.SetHeaders(config.HeaderDefinition())) return HEADERS_REJECTED;
    context.SetTimeout(20);
    callback = new StavkaHttpCallback(owner, generation);
    context.POST(callback, path, body);
    return SENT;
  }

  override void Abandon()
  {
    if (callback) callback.owner = null;
  }

  override void Disconnect(StavkaConfig config, string body)
  {
    if (!context) return;
    // No callbacks into world state that may be gone.
    callback = new StavkaHttpCallback(null, 0);
    context.POST(callback, "/api/disconnect", body);
  }

  override bool IsProduction() { return true; }
}

class StavkaRuntime
{
  ref StavkaConfig config;
  ref StavkaGroups registry;
  ref StavkaSnapshot snapshot;
  // The observers that wake the engine's ambient patrols near commanded
  // squads; null when the profile turns the opposition off.
  ref StavkaOpposition opposition;
  // The native HQ seat; null unless the profile or `-stavkaHqMode 1` asks.
  ref StavkaHq hq;
  // HQ mode: when the bridge started, and whether it stops after the next
  // acknowledged tick (a grant ended; that tick carries the last receipts).
  float hqStartedAt;
  bool hqStopAfterAck;
  // The stock mission ended (End). With a Commander that asked for the
  // outcome the bridge sends ticks carrying `mission.outcome` until one is
  // acknowledged, then disconnects with it; `endTick` is that tick.
  bool ended;
  bool reportOutcome;
  int endTick = -1;
  float endDeadline;
  static const float END_SECONDS = 30;
  // How long the seat waits for a first grant before the game's AI commander
  // has it back: time for players to join before the Commander is granted.
  static const float HQ_GRANT_WINDOW_SECONDS = 300;
  ref StavkaTransport transport = new StavkaRestTransport();
  bool active;
  bool connected;
  bool busy;
  bool forceFull = true;
  bool mapUploaded;
  string pendingBody;
  string pendingPath;
  int tick;
  int generation;
  int failures;
  int emptyBodyFailures;
  float nextRequest;
  float watchdog;
  float refreshAt;

  // The bridges this process runs: one, or in dual HQ mode one per seat (US
  // as BLUFOR, USSR as OPFOR) on the same session, mission, epoch and
  // credentials. Each has its own registry, snapshot, REST context, grant,
  // failures and lifetime: one that stops leaves the other running.
  static void StartAll(notnull array<ref StavkaRuntime> runtimes)
  {
    if (!Replication.IsServer()) return;
    StavkaConfig loaded = new StavkaConfig();
    if (!loaded.Load())
    {
      // Names the refused field only; a profile value is never printed.
      if (!loaded.rejected.IsEmpty()) Print("[Stavka] Profile refused: " + loaded.rejected + " is not acceptable; bridge disabled.", LogLevel.ERROR);
      return;
    }
    if (!loaded.hqDual)
    {
      StavkaRuntime single = new StavkaRuntime();
      if (single.Start(loaded)) runtimes.Insert(single);
      return;
    }
    if (!loaded.hqMode)
    {
      Print("[Stavka] Profile refused: hq_dual needs hq_mode; bridge disabled.", LogLevel.ERROR);
      return;
    }
    Print("[Stavka] HQ dual: both commander seats, US as BLUFOR and OPFOR as USSR, session " + loaded.sessionId + ".", LogLevel.NORMAL);
    array<string> engines = {"US", "USSR"};
    foreach (string engine : engines)
    {
      StavkaRuntime side = new StavkaRuntime();
      if (side.Start(loaded.Side(engine))) runtimes.Insert(side);
      else Print("[Stavka] HQ dual: the " + engine + " bridge did not start; that seat stays the game's.", LogLevel.ERROR);
    }
  }

  // "[Stavka] " and, in dual mode, the seat the line is about.
  string Tag()
  {
    if (config && config.hqDual) return "[Stavka] " + config.engineFaction + ": ";
    return "[Stavka] ";
  }

  bool Start(notnull StavkaConfig loaded)
  {
    if (!Replication.IsServer()) return false;
    if (!transport || (!transport.IsProduction() && !SCR_BaseGameMode.StavkaSmokeRequested()))
    {
      Print("[Stavka] A bridge outside an acceptance run talks only to the Commander; bridge disabled.", LogLevel.ERROR);
      return false;
    }
    config = loaded;
    registry = new StavkaGroups(config);
    snapshot = new StavkaSnapshot(registry);
    if (config.hqMode)
    {
      hq = new StavkaHq(config, registry);
      if (!hq.Hold()) { hq = null; Print("[Stavka] HQ mode could not start; bridge disabled, the game is vanilla.", LogLevel.ERROR); return false; }
      registry.hq = hq;
      hqStartedAt = registry.Now();
    }
    else registry.ScanExisting();
    active = true;
    nextRequest = registry.Now() + 2;
    Print(Tag() + "Authority bridge enabled; protocol 1.", LogLevel.NORMAL);
    Print(Tag() + "Mission epoch " + config.epoch.ToString() + ".", LogLevel.NORMAL);
    if (hq)
    {
      Print(Tag() + "HQ mode: session " + config.sessionId + ", mission " + config.missionId + ", map " + config.mapName + ", faction " + config.engineFaction + ".", LogLevel.NORMAL);
      return true;
    }
    registry.allowAISeizing = true;
    registry.income = true;
    if (config.opposition) opposition = new StavkaOpposition();
    else Print("[Stavka] Opposition: off in the profile; the engine's ambient patrols stay asleep.", LogLevel.NORMAL);
    return true;
  }

  void Update(float timeSlice)
  {
    // A bridge that stopped leaves a vanilla server behind.
    if (!active && opposition) { opposition.Stop(); opposition = null; }
    if (!active && hq) hq.Release("bridge stopped");
    if (!active || !Replication.IsServer()) return;
    float now = registry.Now();
    if (now >= refreshAt)
    {
      registry.Refresh();
      if (opposition) opposition.Refresh(registry);
      if (hq) hq.Refresh();
      if (hq && !hq.granted && !hq.released && !hqStopAfterAck && now > hqStartedAt + HQ_GRANT_WINDOW_SECONDS)
      {
        active = false;
        Print(Tag() + "HQ: no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s of the bridge starting; bridge stopped.", LogLevel.NORMAL);
        hq.Release("no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s");
        return;
      }
      refreshAt = now + 1;
    }
    if (ended && now > endDeadline)
    {
      Print(Tag() + "Mission outcome not acknowledged within " + END_SECONDS.ToString() + " s; disconnecting.", LogLevel.WARNING);
      Stop();
      return;
    }
    if (busy)
    {
      if (now > watchdog) Fail(0);
      return;
    }
    if (now < nextRequest) return;
    if (pendingBody.IsEmpty())
    {
      if (!connected) { pendingPath = "/api/connect"; pendingBody = config.ConnectJson(); }
      else if (!mapUploaded && config.uploadTerrain)
      {
        pendingPath = "/api/map";
        pendingBody = StavkaTerrain.Upload(config);
        if (pendingBody.IsEmpty())
        {
          active = false;
          Print("[Stavka] Terrain extraction failed; bridge stopped. Check world bounds and resolution.", LogLevel.ERROR);
          return;
        }
      }
      else
      {
        pendingPath = "/api/tick";
        pendingBody = snapshot.Build(tick, forceFull);
        if (ended && endTick < 0) endTick = tick;
      }
    }
    Send();
  }

  void Send()
  {
    if (pendingBody.IsEmpty())
    {
      active = false;
      Print("[Stavka] Empty protocol envelope; bridge stopped before POST. Tick " + tick.ToString(), LogLevel.ERROR);
      return;
    }
    if (pendingBody.Length() > StavkaWire.MAX_BYTES)
    {
      active = false;
      Print("[Stavka] Protocol envelope exceeds native REST limit; bridge stopped.", LogLevel.ERROR);
      return;
    }
    generation++;
    busy = true;
    watchdog = registry.Now() + 25;
    int sent = transport.Post(this, generation, config, pendingPath, pendingBody);
    if (sent == StavkaTransport.NO_CONTEXT) { Fail(0); return; }
    if (sent == StavkaTransport.HEADERS_REJECTED)
    { busy = false; active = false; Print("[Stavka] REST headers rejected.", LogLevel.ERROR); return; }
  }

  void Response(int requestGeneration, int status, string body)
  {
    if (!active || !busy || requestGeneration != generation) return;
    if (status < 200 || status >= 300)
    {
      Print(Tag() + "Request rejected: path=" + pendingPath + " tick=" + tick.ToString() + " chars=" + pendingBody.Length().ToString() + " status=" + status.ToString(), LogLevel.WARNING);
      if (StavkaWire.RetryEmptyBody(status, body, emptyBodyFailures))
      {
        emptyBodyFailures++;
        // The server confirms that no payload reached its handler. Retain
        // this tick and its exact pending body; never retry other 400 errors.
        Print("[Stavka] Server received an empty body; retrying retained payload.", LogLevel.WARNING);
        Fail(0);
        return;
      }
      Fail(status);
      return;
    }
    if (pendingPath == "/api/connect")
    {
      float interval;
      if (!StavkaWire.DecodeConnect(body, interval)) { Fail(0); return; }
      config.interval = StavkaWire.TickIntervalSeconds(interval);
      connected = true;
      Print(Tag() + "Commander connected.", LogLevel.NORMAL);
      if (hq && config.hqSquads)
      {
        hq.squadsAccepted = true;
        Print(Tag() + "HQ: the Commander accepted squad execution (hq_squads) for this epoch.", LogLevel.NORMAL);
      }
      if (hq && config.hqSquads && config.hqConstruction)
      {
        hq.constructionAccepted = true;
        Print(Tag() + "HQ: the Commander accepted construction (hq_construction) for this epoch.", LogLevel.NORMAL);
      }
    }
    else if (pendingPath == "/api/tick")
    {
      StavkaTickReply reply = StavkaWire.DecodeTick(body, tick);
      if (!reply) { Fail(0); return; }
      snapshot.Acknowledge(tick);
      // The Commander adopts the outcome only from a tick it applied: a reply
      // asking for a full snapshot did not, and the next tick is full.
      if (ended && endTick >= 0 && tick >= endTick && !reply.full)
      {
        Print(Tag() + "Mission outcome acknowledged.", LogLevel.NORMAL);
        busy = false;
        Stop();
        return;
      }
      if (hqStopAfterAck)
      {
        active = false;
        Print(Tag() + "HQ: last receipts delivered; bridge stopped.", LogLevel.NORMAL);
        return;
      }
      config.interval = StavkaWire.TickIntervalSeconds(reply.interval);
      if (reply.fullInterval > 0) config.fullInterval = Math.ClampInt(reply.fullInterval, 1, 120);
      if (reply.movementThreshold >= 0) config.movementThreshold = Math.Clamp(reply.movementThreshold, 0, 100);
      if (reply.contactExpiry > 0) config.contactExpiry = Math.Clamp(reply.contactExpiry, 1, 1800);
      if (reply.detectionRange > 0) config.detectionRange = Math.Clamp(reply.detectionRange, 1, 10000);
      if (reply.reportCapturable && !StavkaObjectiveState.s_bReportCapturable)
      {
        StavkaObjectiveState.s_bReportCapturable = true;
        Print("[Stavka] Objectives now say whether they can be taken (capturable).", LogLevel.NORMAL);
      }
      if (reply.reportOutcome && !reportOutcome)
      {
        reportOutcome = true;
        Print(Tag() + "The stock mission's outcome will be reported at its end.", LogLevel.NORMAL);
      }
      if (reply.reportPlayerControl && !StavkaGroupState.s_bReportPlayerControl)
      {
        StavkaGroupState.s_bReportPlayerControl = true;
        Print("[Stavka] Squads a player takes stay in the snapshot and say so (controllable).", LogLevel.NORMAL);
      }
      // HQ mode (StavkaHq.c): the Commander acts only under a live grant
      // (mode "llm"). A reply in any other mode after a grant ends it before
      // its commands run, so nothing is selected while the seat goes back to
      // the game; the bridge sends one more tick with their receipts and stops.
      if (hq && reply.mode == "llm" && !hq.granted && !hq.released)
      {
        hq.granted = true;
        Print(Tag() + "HQ: Commander mode llm; the model may select.", LogLevel.NORMAL);
        hq.Publish();
      }
      else if (hq && !ended && reply.mode != "llm" && hq.granted)
      {
        hq.granted = false;
        hq.Release("grant ended, Commander mode " + reply.mode);
        hqStopAfterAck = true;
      }
      forceFull = reply.full;
      if (tick == 0) Print(Tag() + "First snapshot acknowledged.", LogLevel.NORMAL);
      else if (tick % 60 == 0) Print(Tag() + "Snapshot acknowledged: tick=" + tick.ToString(), LogLevel.NORMAL);
      if (reply.commands.Count() > 0) Print(Tag() + "Commander orders received: " + reply.commands.Count().ToString(), LogLevel.NORMAL);
      tick++;
      foreach (StavkaCommand command : reply.commands) registry.Execute(command);
    }
    else if (pendingPath == "/api/map")
    {
      mapUploaded = true;
      Print("[Stavka] Native terrain accepted.", LogLevel.NORMAL);
    }
    pendingBody = "";
    busy = false;
    failures = 0;
    emptyBodyFailures = 0;
    nextRequest = registry.Now() + config.interval;
  }

  void Fail(int status)
  {
    busy = false;
    generation++;
    transport.Abandon();
    // RestContext.reset is unsupported in 1.8. The native timeout bounds the
    // request; invalidate its callback generation instead of pretending to cancel.
    // Auth, stale epoch and semantic errors require operator correction. Never
    // silently invent a new epoch, reset tick ids or replay under a new identity.
    if (status >= 400 && status < 500 && status != 408 && status != 429)
    {
      active = false;
      Print(Tag() + "Bridge stopped after HTTP " + status.ToString() + "; inspect server configuration.", LogLevel.ERROR);
      return;
    }
    failures++;
    // In HQ mode the seat goes back to the game rather than wait: three
    // failures in a row stop the bridge, and Update returns the seat.
    if (hq && failures >= 3)
    {
      active = false;
      Print(Tag() + "HQ: Commander unreachable after " + failures.ToString() + " attempts; bridge stopped.", LogLevel.ERROR);
      hq.Release("Commander unreachable");
      return;
    }
    float delay = Math.Min(60, Math.Pow(2, Math.Min(failures, 6)));
    nextRequest = registry.Now() + delay;
    Print(Tag() + "Request failed; retry in " + delay.ToString() + " seconds.", LogLevel.WARNING);
  }

  // The stock mission's result as the game ended it, for this bridge's side:
  // `{"winner_factions":[...],"end_reason":"...","own_result":"won|lost|none"}`.
  // Only from the game's SCR_GameModeEndData; empty when there is none.
  static string Outcome(SCR_GameModeEndData endData, StavkaConfig settings, out string summary)
  {
    summary = "";
    if (!endData || !settings) return "";
    array<int> ids = {};
    endData.GetFactionWinnerIds(ids);
    FactionManager factions = GetGame().GetFactionManager();
    array<string> winners = {};
    array<string> keys = {};
    array<string> names = {};
    string own = "none";
    foreach (int id : ids)
    {
      Faction winner;
      if (factions) winner = factions.GetFactionByIndex(id);
      // A winner the game names but this process cannot resolve: the
      // outcome is unknown, and is not reported rather than read as a draw.
      if (!winner) { summary = "winner faction id " + id.ToString() + " unresolved"; return ""; }
      string key = winner.GetFactionKey();
      string name = StavkaConfig.DualFaction(key);
      if (key == settings.engineFaction) name = settings.faction;
      if (name.IsEmpty()) name = key;
      if (!StavkaConfig.StartText(name) || names.Count() >= 8) { summary = "winner " + key + " not reportable"; return ""; }
      if (names.Contains(name)) continue;
      names.Insert(name);
      winners.Insert(StavkaWire.Quote(name));
      keys.Insert(key);
      if (key == settings.engineFaction) own = "won";
    }
    if (own == "none" && !winners.IsEmpty()) own = "lost";
    string reason = typename.EnumToString(EGameOverTypes, endData.GetEndReason());
    if (reason.IsEmpty() || !StavkaConfig.StartText(reason)) reason = "UNKNOWN";
    string winnerText = "none";
    if (!keys.IsEmpty())
    {
      winnerText = "";
      foreach (int i, string k : keys)
      {
        if (i > 0) winnerText += ", ";
        winnerText += k;
      }
    }
    summary = "winner " + winnerText + " (" + reason + "); " + settings.engineFaction + " " + own;
    return "{\"winner_factions\":" + StavkaSnapshot.Join(winners) + ",\"end_reason\":" + StavkaWire.Quote(reason) + ",\"own_result\":" + StavkaWire.Quote(own) + "}";
  }

  // The game mode ended (POSTGAME; the world still runs). The seat goes back
  // to the game first. A Commander that asked for the outcome then gets ticks
  // carrying it until one is acknowledged, and the disconnect carries it too;
  // any other bridge disconnects now, as before.
  void End(SCR_GameModeEndData endData)
  {
    string summary;
    string outcome = Outcome(endData, config, summary);
    if (!summary.IsEmpty()) Print(Tag() + "Mission ended: " + summary + ".", LogLevel.NORMAL);
    else Print(Tag() + "Mission ended without native end data.", LogLevel.NORMAL);
    if (opposition) { opposition.Stop(); opposition = null; }
    if (hq) { hq.Release("mission ended"); hq.granted = false; }
    if (!active || !connected || !reportOutcome || outcome.IsEmpty() || ended)
    {
      if (reportOutcome) snapshot.outcomeJson = outcome;
      Stop();
      return;
    }
    snapshot.outcomeJson = outcome;
    ended = true;
    hqStopAfterAck = false;
    endDeadline = registry.Now() + END_SECONDS;
    nextRequest = 0;
  }

  void Stop()
  {
    active = false;
    if (opposition) { opposition.Stop(); opposition = null; }
    if (hq) hq.Release("mission ended");
    generation++;
    transport.Abandon();
    if (!connected) return;
    string outcome;
    if (snapshot && !snapshot.outcomeJson.IsEmpty()) outcome = ",\"outcome\":" + snapshot.outcomeJson;
    transport.Disconnect(config, "{" + config.IdentityJson() + ",\"reason\":\"mission_ended\"" + outcome + "}");
    connected = false;
    ended = false;
  }
}

modded class SCR_BaseGameMode
{
  protected ref array<ref StavkaRuntime> m_aStavkaRuntimes = {};
  protected ref StavkaSmoke m_StavkaSmoke;
  protected ref StavkaTrials m_StavkaTrials;
  protected ref StavkaHqSmoke m_StavkaHqSmoke;
  protected ref StavkaHqDualSmoke m_StavkaHqDualSmoke;
  protected ref StavkaHqProviderSmoke m_StavkaHqProviderSmoke;
  protected ref StavkaHqSquadsSmoke m_StavkaHqSquadsSmoke;
  protected ref StavkaHqLogisticsSmoke m_StavkaHqLogisticsSmoke;
  protected ref StavkaHqPlayerSmoke m_StavkaHqPlayerSmoke;
  protected ref StavkaHqHandbackSmoke m_StavkaHqHandbackSmoke;
  protected bool m_StavkaSmokeChecked;

  // Smoke mode replaces the bridge for the whole process: the runtime is never
  // created, so a check cannot issue a request to the backend.
  static bool StavkaSmokeRequested()
  {
    string mode;
    return System.GetCLIParam("stavkaSmoke", mode) && mode == "1";
  }

  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (!Replication.IsServer()) return;
    // Seats, holds and providers are per world. Other modded game modes that
    // register a provider do it after super.OnGameModeStart, so after this.
    StavkaHq.ResetWorld();
    // Squad execution follows the seats' events; it keeps no state across
    // worlds that the reset above would need to clear.
    StavkaHqSquads.Subscribe();
    StavkaHqSquads.RegisterActivity();
    // `-stavkaSmoke 1 -stavkaSmokeHqSquads 1`: the squad execution run owns
    // the process (StavkaHqSquadsSmoke.c). It starts here, after the reset,
    // so its seats do not depend on the order of modded game modes.
    // `-stavkaSmoke 1 -stavkaSmokeHqLogistics 1`: the integrated construction
    // and logistics run (StavkaHqLogisticsSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqLogisticsSmoke.Requested()) { m_StavkaHqLogisticsSmoke = new StavkaHqLogisticsSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSquadsSmoke.Requested()) { m_StavkaHqSquadsSmoke = new StavkaHqSquadsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqPlayer 1`: the commander handoff with a
    // real player (StavkaHqPlayerSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqPlayerSmoke.Requested()) { m_StavkaHqPlayerSmoke = new StavkaHqPlayerSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqHandback 1`: a simulated takeover with an
    // Establish task open (StavkaHqHandbackSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqHandbackSmoke.Requested()) { m_StavkaHqHandbackSmoke = new StavkaHqHandbackSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHq 1`: the HQ seat's acceptance run. It holds
    // the seat here, before the game's first seize-task fill.
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested() && StavkaHqProviderSmoke.Requested()) { m_StavkaHqProviderSmoke = new StavkaHqProviderSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested() && StavkaHqDualSmoke.Requested()) { m_StavkaHqDualSmoke = new StavkaHqDualSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested()) { m_StavkaHqSmoke = new StavkaHqSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested()) return;
    StavkaRuntime.StartAll(m_aStavkaRuntimes);
  }

  override protected void EOnFrame(IEntity owner, float timeSlice)
  {
    super.EOnFrame(owner, timeSlice);
    if (!m_StavkaSmokeChecked && Replication.IsServer())
    {
      m_StavkaSmokeChecked = true;
      // `-stavkaSmokeFirstOrder <trials>` runs the first-order trials in
      // place of the smoke's assertions.
      if (StavkaSmokeRequested() && StavkaTrials.Requested() > 0) m_StavkaTrials = new StavkaTrials();
      else if (StavkaSmokeRequested()) m_StavkaSmoke = new StavkaSmoke();
    }
    if (m_StavkaSmoke) m_StavkaSmoke.Update(timeSlice);
    if (m_StavkaHqSmoke) m_StavkaHqSmoke.Update(timeSlice);
    if (m_StavkaHqDualSmoke) m_StavkaHqDualSmoke.Update(timeSlice);
    if (m_StavkaHqProviderSmoke) m_StavkaHqProviderSmoke.Update(timeSlice);
    if (m_StavkaHqSquadsSmoke) m_StavkaHqSquadsSmoke.Update(timeSlice);
    if (m_StavkaHqLogisticsSmoke) m_StavkaHqLogisticsSmoke.Update(timeSlice);
    if (m_StavkaHqPlayerSmoke) m_StavkaHqPlayerSmoke.Update(timeSlice);
    if (m_StavkaHqHandbackSmoke) m_StavkaHqHandbackSmoke.Update(timeSlice);
    if (m_StavkaTrials) m_StavkaTrials.Update(timeSlice);
    foreach (StavkaRuntime runtime : m_aStavkaRuntimes) runtime.Update(timeSlice);
  }

  override protected void OnGameModeEnd(SCR_GameModeEndData endData)
  {
    // Each bridge ends on its own; one that has an outcome to deliver keeps
    // running until it is acknowledged (StavkaRuntime.End).
    foreach (StavkaRuntime runtime : m_aStavkaRuntimes) runtime.End(endData);
    if (m_StavkaHqLogisticsSmoke) m_StavkaHqLogisticsSmoke.Finish("the game ended the match");
    if (m_StavkaHqPlayerSmoke) m_StavkaHqPlayerSmoke.Finish("the game ended the match");
    if (m_StavkaHqHandbackSmoke) m_StavkaHqHandbackSmoke.Finish("the game ended the match");
    if (m_StavkaHqSquadsSmoke) { m_StavkaHqSquadsSmoke.OnGameEnd(endData); m_StavkaHqSquadsSmoke.Finish("the game ended the match"); }
    super.OnGameModeEnd(endData);
  }
}
