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
  // How long the seat waits for a first grant before the game's AI commander
  // has it back: time for players to join before the Commander is granted.
  static const float HQ_GRANT_WINDOW_SECONDS = 300;
  ref StavkaHttpCallback callback;
  RestContext context;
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

  bool Start()
  {
    if (!Replication.IsServer()) return false;
    config = new StavkaConfig();
    if (!config.Load())
    {
      // Names the refused field only; a profile value is never printed.
      if (!config.rejected.IsEmpty()) Print("[Stavka] Profile refused: " + config.rejected + " is not acceptable; bridge disabled.", LogLevel.ERROR);
      return false;
    }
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
    Print("[Stavka] Authority bridge enabled; protocol 1.", LogLevel.NORMAL);
    Print("[Stavka] Mission epoch " + config.epoch.ToString() + ".", LogLevel.NORMAL);
    if (hq)
    {
      Print("[Stavka] HQ mode: session " + config.sessionId + ", mission " + config.missionId + ", map " + config.mapName + ", faction " + config.engineFaction + ".", LogLevel.NORMAL);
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
        Print("[Stavka] HQ: no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s of the bridge starting; bridge stopped.", LogLevel.NORMAL);
        hq.Release("no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s");
        return;
      }
      refreshAt = now + 1;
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
      else { pendingPath = "/api/tick"; pendingBody = snapshot.Build(tick, forceFull); }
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
    context = GetGame().GetRestApi().GetContext(config.origin);
    if (!context) { Fail(0); return; }
    if (!context.SetHeaders(config.HeaderDefinition()))
    { active = false; Print("[Stavka] REST headers rejected.", LogLevel.ERROR); return; }
    context.SetTimeout(20);
    generation++;
    callback = new StavkaHttpCallback(this, generation);
    busy = true;
    watchdog = registry.Now() + 25;
    context.POST(callback, pendingPath, pendingBody);
  }

  void Response(int requestGeneration, int status, string body)
  {
    if (!active || !busy || requestGeneration != generation) return;
    if (status < 200 || status >= 300)
    {
      Print("[Stavka] Request rejected: path=" + pendingPath + " tick=" + tick.ToString() + " chars=" + pendingBody.Length().ToString() + " status=" + status.ToString(), LogLevel.WARNING);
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
      Print("[Stavka] Commander connected.", LogLevel.NORMAL);
    }
    else if (pendingPath == "/api/tick")
    {
      StavkaTickReply reply = StavkaWire.DecodeTick(body, tick);
      if (!reply) { Fail(0); return; }
      snapshot.Acknowledge(tick);
      if (hqStopAfterAck)
      {
        active = false;
        Print("[Stavka] HQ: last receipts delivered; bridge stopped.", LogLevel.NORMAL);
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
        Print("[Stavka] HQ: Commander mode llm; the model may select.", LogLevel.NORMAL);
        hq.Publish();
      }
      else if (hq && reply.mode != "llm" && hq.granted)
      {
        hq.granted = false;
        hq.Release("grant ended, Commander mode " + reply.mode);
        hqStopAfterAck = true;
      }
      forceFull = reply.full;
      if (tick == 0) Print("[Stavka] First snapshot acknowledged.", LogLevel.NORMAL);
      else if (tick % 60 == 0) Print("[Stavka] Snapshot acknowledged: tick=" + tick.ToString(), LogLevel.NORMAL);
      if (reply.commands.Count() > 0) Print("[Stavka] Commander orders received: " + reply.commands.Count().ToString(), LogLevel.NORMAL);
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
    if (callback) callback.owner = null;
    // RestContext.reset is unsupported in 1.8. The native timeout bounds the
    // request; invalidate its callback generation instead of pretending to cancel.
    // Auth, stale epoch and semantic errors require operator correction. Never
    // silently invent a new epoch, reset tick ids or replay under a new identity.
    if (status >= 400 && status < 500 && status != 408 && status != 429)
    {
      active = false;
      Print("[Stavka] Bridge stopped after HTTP " + status.ToString() + "; inspect server configuration.", LogLevel.ERROR);
      return;
    }
    failures++;
    // In HQ mode the seat goes back to the game rather than wait: three
    // failures in a row stop the bridge, and Update returns the seat.
    if (hq && failures >= 3)
    {
      active = false;
      Print("[Stavka] HQ: Commander unreachable after " + failures.ToString() + " attempts; bridge stopped.", LogLevel.ERROR);
      hq.Release("Commander unreachable");
      return;
    }
    float delay = Math.Min(60, Math.Pow(2, Math.Min(failures, 6)));
    nextRequest = registry.Now() + delay;
    Print("[Stavka] Request failed; retry in " + delay.ToString() + " seconds.", LogLevel.WARNING);
  }

  void Stop()
  {
    active = false;
    if (opposition) { opposition.Stop(); opposition = null; }
    if (hq) hq.Release("mission ended");
    generation++;
    if (callback) callback.owner = null;
    if (!connected || !context) return;
    // Best effort during world teardown; no callbacks into destroyed world state.
    callback = new StavkaHttpCallback(null, generation);
    context.POST(callback, "/api/disconnect", "{" + config.IdentityJson() + ",\"reason\":\"mission_ended\"}");
    connected = false;
  }
}

modded class SCR_BaseGameMode
{
  protected ref StavkaRuntime m_StavkaRuntime;
  protected ref StavkaSmoke m_StavkaSmoke;
  protected ref StavkaTrials m_StavkaTrials;
  protected ref StavkaHqSmoke m_StavkaHqSmoke;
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
    // `-stavkaSmoke 1 -stavkaSmokeHq 1`: the HQ seat's acceptance run. It holds
    // the seat here, before the game's first seize-task fill.
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested()) { m_StavkaHqSmoke = new StavkaHqSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested()) return;
    m_StavkaRuntime = new StavkaRuntime();
    if (!m_StavkaRuntime.Start()) m_StavkaRuntime = null;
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
    if (m_StavkaTrials) m_StavkaTrials.Update(timeSlice);
    if (m_StavkaRuntime) m_StavkaRuntime.Update(timeSlice);
  }

  override protected void OnGameModeEnd(SCR_GameModeEndData endData)
  {
    if (m_StavkaRuntime) m_StavkaRuntime.Stop();
    m_StavkaRuntime = null;
    super.OnGameModeEnd(endData);
  }
}
