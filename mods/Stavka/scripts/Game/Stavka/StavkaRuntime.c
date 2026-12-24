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

// Where a bridge's requests go: the Commander, through the game's REST client.
class StavkaRestTransport
{
  static const int SENT = 0;
  static const int NO_CONTEXT = 1;
  static const int HEADERS_REJECTED = 2;

  ref StavkaHttpCallback callback;
  RestContext context;

  // Send one request; its answer comes to owner.Response(generation, ...).
  int Post(StavkaRuntime owner, int generation, StavkaConfig config, string path, string body)
  {
    context = GetGame().GetRestApi().GetContext(config.origin);
    if (!context) return NO_CONTEXT;
    if (!context.SetHeaders(config.HeaderDefinition())) return HEADERS_REJECTED;
    context.SetTimeout(20);
    callback = new StavkaHttpCallback(owner, generation);
    context.POST(callback, path, body);
    return SENT;
  }

  // Forget the answer of the request in flight.
  void Abandon()
  {
    if (callback) callback.owner = null;
  }

  // Best effort, no answer awaited.
  void Disconnect(StavkaConfig config, string body)
  {
    if (!context) return;
    // No callbacks into world state that may be gone.
    callback = new StavkaHttpCallback(null, 0);
    context.POST(callback, "/api/disconnect", body);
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
  // Whether this bridge holds the game's ambient patrols to their number.
  bool holdsPatrols;
  // The native HQ seat; null unless the profile or `-stavkaHqMode 1` asks.
  ref StavkaHq hq;
  // HQ mode: when the bridge started.
  float hqStartedAt;
  // The stock mission ended (End). With a Commander that asked for the
  // outcome the bridge sends ticks carrying `mission.outcome` until one is
  // acknowledged, then disconnects with it; `endTick` is that tick.
  bool ended;
  bool reportOutcome;
  int endTick = -1;
  float endDeadline;
  // Before the world goes: the game loads the next one 75 s after the end, and
  // a public server ends the process after 60 (docs/release/server.md).
  static const float END_SECONDS = 50;
  // How long the seat waits for a first grant before the game's AI commander
  // acts in it: time for players to join before the Commander is granted.
  static const float HQ_GRANT_WINDOW_SECONDS = 300;
  // Seconds between ticks from then on, and after a grant ended, while the
  // bridge waits for a grant that may come at any time of the match. Under the
  // 60 s after which the Commander calls a session disconnected.
  static const float HQ_GRANT_WAIT_SECONDS = 30;
  // Failed requests in a row after which the game's AI commander acts in the
  // seat, until the Commander answers again.
  static const int HQ_FAILURES = 3;
  ref StavkaRestTransport transport = new StavkaRestTransport();
  bool active;
  bool connected;
  bool busy;
  bool forceFull = true;
  // The terrain map holds the snapshots back for one try at a time, and after
  // the last the match goes on without it: only the squad rules read it, and
  // they have limits for a match that has none.
  static const int MAP_TRIES = 3;
  static const float MAP_AGAIN_SECONDS = 30;
  bool mapUploaded;
  int mapTries;
  float mapAt;
  string pendingBody;
  string pendingPath;
  // World seconds when the pending request was first sent.
  float pendingSince;
  // An answer that comes later than this after its tick was first sent tells of
  // a battlefield that is gone: its orders are refused (StavkaCommand.late). One
  // lost answer costs 27 s and must not cost the orders; two cost 56 s.
  static const float ORDERS_SECONDS = 40;
  int tick;
  int generation;
  int failures;
  // Answers that said the pending body was lost or cut on its way.
  int bodyFailures;
  // Whether a try of the pending request ended in any other way than such an
  // answer: the Commander may have it, although the bridge was not told.
  bool maybeTaken;
  float nextRequest;
  float watchdog;
  float refreshAt;
  // Two sides do their once-a-second work this far apart, so that no frame
  // pays for both. When a side of this process did it last, and which one; and
  // whether this one has put off its next for that.
  static const float APART_SECONDS = 0.5;
  protected static float s_RefreshedAt;
  protected static string s_RefreshedFor;
  protected bool m_PutOff;

  // This process has said why it starts no bridge. A static outlives its world.
  protected static bool s_bSaidOff;
  // And which keys of the profile the addon does not know.
  protected static bool s_bSaidUnknown;
  // The keys the service last accepted from this process, in this match or an
  // earlier one; empty again once it refused them for KEYS_WAIT_MINUTES. Never
  // printed.
  protected static string s_sAcceptedKeys;
  // How long a bridge goes on asking while keys the service had accepted are
  // refused (401, 403), before it stops for good; whether the last request
  // ended so, and when the first of those in a row did.
  static const int KEYS_WAIT_MINUTES = 10;
  bool keysRefused;
  float keysRefusedAt;

  // The bridges this process runs: one, or in dual HQ mode one per seat (US
  // as BLUFOR, USSR as OPFOR) on the same session, mission, epoch and
  // credentials. Each has its own registry, snapshot, REST context, grant,
  // failures and lifetime: one that stops leaves the other running.
  static void StartAll(notnull array<ref StavkaRuntime> runtimes)
  {
    if (!Replication.IsServer()) return;
    StavkaConfig loaded = new StavkaConfig();
    bool ready = loaded.Load();
    if (!s_bSaidUnknown && !loaded.unknownKeys.IsEmpty())
    {
      s_bSaidUnknown = true;
      Print("[Stavka] " + loaded.Unknown(), LogLevel.WARNING);
    }
    if (!ready)
    {
      // Names the file, the refused field or the start parameter only; a
      // profile value is never printed. A refusal is said for every world,
      // which the host agent reads; that there is nothing to start, once.
      if (!loaded.rejected.IsEmpty()) { Print("[Stavka] " + loaded.Off(), LogLevel.ERROR); return; }
      if (s_bSaidOff) return;
      s_bSaidOff = true;
      Print("[Stavka] " + loaded.Off(), LogLevel.NORMAL);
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
    config = loaded;
    registry = new StavkaGroups(config);
    snapshot = new StavkaSnapshot(registry);
    if (config.hqMode)
    {
      hq = new StavkaHq(config, registry);
      if (!hq.Hold()) { hq = null; Print(Tag() + "HQ mode could not start; bridge disabled, the game is vanilla.", LogLevel.ERROR); return false; }
      registry.hq = hq;
      hqStartedAt = registry.Now();
    }
    else registry.ScanExisting();
    active = true;
    nextRequest = registry.Now() + 2;
    Print(Tag() + "Authority bridge enabled; protocol 1.", LogLevel.NORMAL);
    Print(Tag() + "Mission epoch " + config.epoch.ToString() + ".", LogLevel.NORMAL);
    if (config.opposition) HoldPatrols(true);
    else if (hq) Print(Tag() + "Opposition: off in the profile; the game's ambient patrols are not held back.", LogLevel.NORMAL);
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

  // A side that is due with the other's work, or soon after it, waits until
  // APART_SECONDS after it. That sets the two apart at the start and again
  // whenever they have come close: each period is a second and up to a frame, so
  // the distance wanders. Once per refresh, so that long frames never keep a
  // side waiting; and never with one side, which has no other to wait for.
  protected bool PutOff(float now)
  {
    if (m_PutOff || s_RefreshedFor.IsEmpty() || s_RefreshedFor == config.engineFaction) return false;
    // Either way round: a static outlives its world, and the new one's clock is behind.
    if (Math.AbsFloat(now - s_RefreshedAt) >= APART_SECONDS / 2) return false;
    refreshAt = s_RefreshedAt + APART_SECONDS;
    m_PutOff = true;
    return true;
  }

  void Update(float timeSlice)
  {
    // A bridge that stopped leaves the game's own rules behind. Only soldiers
    // whom no squad has are still removed once no player is near them.
    if (!active)
    {
      Leave("bridge stopped");
      if (!registry || registry.strays.IsEmpty() || registry.Now() < refreshAt) return;
      registry.Strays();
      refreshAt = registry.Now() + 1;
      return;
    }
    if (!Replication.IsServer()) return;
    float now = registry.Now();
    if (now >= refreshAt && !PutOff(now))
    {
      s_RefreshedAt = now;
      s_RefreshedFor = config.engineFaction;
      m_PutOff = false;
      registry.Refresh();
      if (opposition) opposition.Refresh(registry);
      if (hq) hq.Refresh();
      if (hq && !hq.granted && !hq.released && !hq.yielded && now > hqStartedAt + HQ_GRANT_WINDOW_SECONDS)
      {
        Print(Tag() + "HQ: no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s of the bridge starting; the bridge goes on asking every " + HQ_GRANT_WAIT_SECONDS.ToString() + " s.", LogLevel.NORMAL);
        hq.Yield("no grant within " + HQ_GRANT_WINDOW_SECONDS.ToString() + " s");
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
      if (now > watchdog) { maybeTaken = true; Fail(0); }
      return;
    }
    if (now < nextRequest) return;
    if (pendingBody.IsEmpty())
    {
      if (!connected) { pendingPath = "/api/connect"; pendingBody = config.ConnectJson(); }
      else if (!mapUploaded && config.uploadTerrain && now >= mapAt)
      {
        pendingPath = "/api/map";
        pendingBody = StavkaTerrain.Upload(config);
        if (pendingBody.IsEmpty()) { DropMap("it could not be read from the world"); return; }
      }
      else
      {
        pendingPath = "/api/tick";
        snapshot.message = "";
        snapshot.Build(tick, forceFull);
        pendingBody = snapshot.message;
        if (ended && endTick < 0) endTick = tick;
      }
      pendingSince = now;
      bodyFailures = 0;
      maybeTaken = false;
    }
    Send();
  }

  void Send()
  {
    if (pendingBody.IsEmpty())
    {
      // A script error cut it off. The next try builds it again.
      Print(Tag() + "No message to send: " + pendingPath + " tick " + tick.ToString() + " could not be built; the script error is above.", LogLevel.ERROR);
      Fail(0, true);
      return;
    }
    if (pendingBody.Length() > StavkaWire.MAX_BYTES)
    {
      active = false;
      Print(Tag() + "Protocol envelope exceeds native REST limit; bridge stopped.", LogLevel.ERROR);
      return;
    }
    generation++;
    busy = true;
    watchdog = registry.Now() + 25;
    int sent = transport.Post(this, generation, config, pendingPath, pendingBody);
    if (sent == StavkaRestTransport.NO_CONTEXT) { Fail(0); return; }
    if (sent == StavkaRestTransport.HEADERS_REJECTED)
    { busy = false; active = false; Print(Tag() + "REST headers rejected.", LogLevel.ERROR); return; }
  }

  void Response(int requestGeneration, int status, string body)
  {
    if (!active || !busy || requestGeneration != generation) return;
    if (status < 200 || status >= 300)
    {
      string rejected = "Request rejected: path=" + pendingPath + " tick=" + tick.ToString() + " chars=" + pendingBody.Length().ToString() + " status=" + status.ToString();
      // The service's own word for why, and never another text of an answer.
      string code = StavkaWire.ErrorCode(body);
      if (StavkaConfig.StartText(code)) rejected += " code=" + code;
      Print(Tag() + rejected, LogLevel.WARNING);
      bool ticks = pendingPath == "/api/tick";
      int before = bodyFailures;
      // The Commander refuses a tick it has when it comes with other content,
      // and that is final: one it may have is never built again for a cut body.
      if (ticks && maybeTaken) before = 0;
      if (StavkaWire.RetryBody(status, body, pendingBody, before))
      {
        bodyFailures++;
        // The app got none of this body, or a part of it.
        Print(Tag() + "Server received an empty or cut body; retrying retained payload.", LogLevel.WARNING);
        Fail(0);
        return;
      }
      if (ticks && StavkaWire.Unreadable(status, body))
      {
        // A script error can leave an empty text in one tick, which no try can
        // bring to the Commander; or every try of a good one arrived cut. It
        // never saw this tick, so the next try builds the same tick again.
        Print(Tag() + "Tick " + tick.ToString() + " was not a valid message and is built again; a script error may be above.", LogLevel.ERROR);
        pendingBody = "";
        Fail(0, true);
        return;
      }
      maybeTaken = true;
      Fail(status);
      return;
    }
    bool grantEnded;
    if (pendingPath == "/api/connect")
    {
      float interval;
      if (!StavkaWire.DecodeConnect(body, interval))
      {
        Print(Tag() + "Connect reply not understood: chars=" + body.Length().ToString() + ".", LogLevel.WARNING);
        Fail(0);
        return;
      }
      config.interval = StavkaWire.TickIntervalSeconds(interval);
      connected = true;
      s_sAcceptedKeys = config.HeaderDefinition();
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
      if (!reply)
      {
        // Not a network fault, though it is retried like one: the operator
        // needs to know that the Commander answered.
        Print(Tag() + "Tick reply not understood: tick=" + tick.ToString() + " chars=" + body.Length().ToString() + ".", LogLevel.WARNING);
        maybeTaken = true;
        Fail(0);
        return;
      }
      snapshot.Acknowledge(tick);
      // The Commander adopts the outcome only from a tick it applied: a reply
      // asking for a full snapshot did not, and the next tick is full.
      if (ended && endTick >= 0 && tick >= endTick && !reply.full)
      {
        Print(Tag() + "Mission outcome acknowledged.", LogLevel.NORMAL);
        // The one answer whose lines for after the match are read: the game
        // has ended here, and the Commander has taken its result.
        if (hq) hq.TellAfterEnd(reply.playersDebrief);
        busy = false;
        Stop();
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
      if (reply.reportEndedTasks && hq && !hq.reportEnded)
      {
        hq.reportEnded = true;
        Print(Tag() + "HQ: how each native task ends will be reported (ended_tasks).", LogLevel.NORMAL);
      }
      if (reply.reportHqFacts && hq && !hq.reportFacts)
      {
        hq.reportFacts = true;
        StavkaObjectiveState.s_bReportHqFacts = true;
        Print(Tag() + "HQ: the win rule, the seat's squads and supplies, and each base's radio will be reported (hq facts).", LogLevel.NORMAL);
      }
      if (reply.reportPlayerControl && !StavkaGroupState.s_bReportPlayerControl)
      {
        StavkaGroupState.s_bReportPlayerControl = true;
        Print("[Stavka] Squads a player takes stay in the snapshot and say so (controllable).", LogLevel.NORMAL);
      }
      // HQ mode (StavkaHq.c): the Commander acts only under a live grant
      // (mode "llm"). While it has no model (mode "degraded", minutes long) the
      // grant is still live: the game acts in the seat, and the bridge ticks on
      // to hear when the model is back. A seat lent then, or while the
      // Commander was silent, is taken again here, before the orders run.
      // Mode "rule" after a grant ends it before the commands run, so nothing
      // is selected while the seat goes back to the game. One more tick soon
      // carries their receipts; then the bridge waits for a new grant as it
      // did for the first.
      if (hq && !hq.released && reply.mode == "degraded")
      {
        hq.Yield("Commander mode degraded");
        hq.granted = true;
      }
      else if (hq && !hq.released && reply.mode == "llm")
      {
        if (!hq.granted)
        {
          hq.granted = true;
          Print(Tag() + "HQ: Commander mode llm; the model may select.", LogLevel.NORMAL);
          hq.Publish();
        }
        hq.Retake();
      }
      else if (hq && !ended && reply.mode == "rule" && hq.granted)
      {
        hq.granted = false;
        grantEnded = true;
        Print(Tag() + "HQ: the grant ended; the bridge goes on asking for a new one every " + HQ_GRANT_WAIT_SECONDS.ToString() + " s.", LogLevel.NORMAL);
        hq.Yield("grant ended, Commander mode " + reply.mode);
      }
      if (hq) hq.Tell(reply.intent);
      else registry.Say(true, reply.mode == "llm");
      forceFull = reply.full;
      if (tick == 0) Print(Tag() + "First snapshot acknowledged.", LogLevel.NORMAL);
      else if (tick % 60 == 0) Print(Tag() + "Snapshot acknowledged: tick=" + tick.ToString(), LogLevel.NORMAL);
      if (reply.commands.Count() > 0) Print(Tag() + "Commander orders received: " + reply.commands.Count().ToString(), LogLevel.NORMAL);
      tick++;
      float age = registry.Now() - pendingSince;
      bool late = age > ORDERS_SECONDS;
      if (late && reply.commands.Count() > 0) Print(Tag() + "They answer a snapshot " + Math.Round(age).ToString() + " s old and are refused; the Commander decides again on the next one.", LogLevel.WARNING);
      foreach (StavkaCommand command : reply.commands)
      {
        command.late = late;
        registry.Execute(command);
      }
    }
    else if (pendingPath == "/api/map")
    {
      mapUploaded = true;
      Print("[Stavka] Native terrain accepted.", LogLevel.NORMAL);
    }
    pendingBody = "";
    busy = false;
    failures = 0;
    nextRequest = registry.Now() + config.interval;
    // The game has the seat and nothing has been granted: the next tick only
    // asks for a grant.
    if (pendingPath == "/api/tick" && !grantEnded && hq && hq.yielded && !hq.released && !hq.granted) nextRequest = registry.Now() + Math.Max(config.interval, HQ_GRANT_WAIT_SECONDS);
  }

  void DropMap(string why)
  {
    config.uploadTerrain = false;
    Print(Tag() + "The match goes on without the terrain map: " + why + ".", LogLevel.WARNING);
  }

  // `ours`: the addon had no valid message, which the caller has said; the
  // service is not to blame for it.
  void Fail(int status, bool ours = false)
  {
    busy = false;
    generation++;
    transport.Abandon();
    // RestContext.reset is unsupported in 1.8. The native timeout bounds the
    // request; invalidate its callback generation instead of pretending to cancel.
    // Auth, stale epoch and semantic errors require operator correction. Never
    // silently invent a new epoch, reset tick ids or replay under a new identity.
    // An outage begins with the first request that fails after an answer, which
    // set `failures` to 0. Only refused keys with nothing else between them
    // count as refused all that time.
    if (failures == 0 || (status != 401 && status != 403)) keysRefused = false;
    // Keys the service had accepted, in this match or an earlier one of this
    // process, are not final at once when it refuses them: while a key is
    // replaced, part of the service still refuses the new one for about a
    // minute. The request is kept and sent again like in any other outage, for
    // KEYS_WAIT_MINUTES. Keys it never accepted are final, and so are keys it
    // refused for all that time, in the matches after this one too. A bridge that
    // has connected had them accepted, also when the other side's gave them up.
    bool keys = (status == 401 || status == 403) && (connected || keysRefused || config.HeaderDefinition() == s_sAcceptedKeys);
    if (keys && !keysRefused)
    {
      keysRefused = true;
      keysRefusedAt = registry.Now();
      Print(Tag() + StavkaConfig.KeysRefused(status, KEYS_WAIT_MINUTES), LogLevel.WARNING);
    }
    bool waited = keys && registry.Now() - keysRefusedAt >= KEYS_WAIT_MINUTES * 60;
    bool refused = status >= 400 && status < 500 && status != 408 && status != 429;
    if (pendingPath == "/api/map")
    {
      pendingBody = "";
      mapAt = registry.Now() + MAP_AGAIN_SECONDS;
      mapTries++;
      if (refused && !keys) DropMap("the service refused it (HTTP " + status.ToString() + ")");
      else if (mapTries >= MAP_TRIES) DropMap(mapTries.ToString() + " tries to send it failed");
    }
    else if (refused && (!keys || waited))
    {
      active = false;
      if (waited)
      {
        s_sAcceptedKeys = "";
        Print(Tag() + StavkaConfig.Stopped(status, KEYS_WAIT_MINUTES), LogLevel.ERROR);
      }
      else Print(Tag() + StavkaConfig.Stopped(status), LogLevel.ERROR);
      // Nothing else would tell the Commander that the match is over.
      if (ended) Stop();
      return;
    }
    // Once for an outage, not for every retry.
    if (failures == 0 && !refused && !ours) Print(Tag() + config.Waiting(status), LogLevel.WARNING);
    failures++;
    float delay = Math.Min(60, Math.Pow(2, Math.Min(failures, 6)));
    nextRequest = registry.Now() + delay;
    Print(Tag() + "Request failed; retry in " + delay.ToString() + " seconds.", LogLevel.WARNING);
    // The rules run in the service too: without it nobody gives an order.
    if (failures >= HQ_FAILURES) registry.Say(false, false);
    // The end of the mission has its own deadline (endDeadline).
    if (!hq || ended || failures < HQ_FAILURES) return;
    if (hq.released)
    {
      // Only the last receipts were left to deliver.
      active = false;
      Print(Tag() + "HQ: last receipts not delivered after " + failures.ToString() + " attempts; bridge stopped.", LogLevel.WARNING);
      return;
    }
    // Nobody waits for the Commander: the seat goes to the game's AI, while
    // the bridge keeps trying with the same pending body. The Commander keeps
    // a silent session and its grant, and answers a tick it already has with
    // the stored reply, so nothing here starts a new epoch or connects again.
    if (hq.yielded) return;
    string why = "Commander unreachable";
    if (ours) why = "no valid tick";
    Print(Tag() + "HQ: " + why + " after " + failures.ToString() + " attempts; the bridge keeps trying.", LogLevel.ERROR);
    hq.Yield(why);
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
      // The other side goes by its own key where this one has the name it is
      // usually known by: the Commander reads that name as this side winning.
      if (name.IsEmpty() || (key != settings.engineFaction && name == settings.faction)) name = key;
      if (!StavkaWire.IsText(name) || names.Count() >= 8) { summary = "winner " + key + " not reportable"; return ""; }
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
    Leave("mission ended");
    if (hq) hq.granted = false;
    if (!active || !connected || !reportOutcome || outcome.IsEmpty() || ended)
    {
      if (reportOutcome) snapshot.outcomeJson = outcome;
      Stop();
      return;
    }
    snapshot.outcomeJson = outcome;
    ended = true;
    endDeadline = registry.Now() + END_SECONDS;
    // A long outage must not make the next try later than the deadline.
    failures = 0;
    nextRequest = 0;
  }

  // The patrols' observers and flag, the seizing rule and the HQ seat go back
  // to the game, each once.
  void Leave(string why)
  {
    if (opposition) { opposition.Stop(); opposition = null; }
    HoldPatrols(false);
    if (registry) registry.Leave();
    if (hq) hq.Release(why);
  }

  void HoldPatrols(bool on)
  {
    SCR_AmbientPatrolSystem patrols = SCR_AmbientPatrolSystem.GetInstance();
    if (on == holdsPatrols || !patrols) return;
    holdsPatrols = on;
    patrols.StavkaHold(on);
  }

  void Stop()
  {
    active = false;
    Leave("mission ended");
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

  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (!Replication.IsServer()) return;
    // Seats, holds and providers are per world. Other modded game modes that
    // register a provider do it after super.OnGameModeStart, so after this.
    StavkaHq.ResetWorld();
    // A bridge of the last world that never ended must not decide this one's,
    // nor what this one's Commander is told before it has asked.
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = false;
    StavkaObjectiveState.s_bReportCapturable = false;
    StavkaObjectiveState.s_bReportHqFacts = false;
    StavkaGroupState.s_bReportPlayerControl = false;
    StavkaHqSquads.ResetWorld();
    StavkaHqSquads.Subscribe();
    StavkaHqSquads.RegisterActivity();
    StavkaRuntime.StartAll(m_aStavkaRuntimes);
  }

  override protected void EOnFrame(IEntity owner, float timeSlice)
  {
    super.EOnFrame(owner, timeSlice);
    foreach (StavkaRuntime runtime : m_aStavkaRuntimes) runtime.Update(timeSlice);
  }

  override protected void OnGameModeEnd(SCR_GameModeEndData endData)
  {
    // Each bridge ends on its own; one that has an outcome to deliver keeps
    // running until it is acknowledged (StavkaRuntime.End).
    foreach (StavkaRuntime runtime : m_aStavkaRuntimes) runtime.End(endData);
    super.OnGameModeEnd(endData);
  }
}
