// The run that measures what Stavka costs the server's frames, by
//   -stavkaSmoke 1 -stavkaSmokeFrames match|stock|sites
//   [-stavkaSmokeMinutes N]        (default 30)
//   [-stavkaSmokeFramesStorm 1]    (match: ten times the usual ticks and orders)
//   [-stavkaSmokeFramesFine 1]     (microseconds per call; frames not usable)
//   [-stavkaSmokeFramesUs x_z -stavkaSmokeFramesUssr x_z]  (the headquarters)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// `match`: both seats, squads and construction on, terrain sent. Each seat is a
// real bridge on StavkaFixtureTransport; the stand-in for the general orders
// every build the seat offers and keeps SEIZE_TASKS Seize tasks open. The
// game's own patrols fill the world to the engine's limit of active AI, awake
// as they are beside a player. `stock`: the same world and as many soldiers,
// without a bridge. `sites`: whether a truck can get to each point of a fixed
// grid, one after another; the log lines are the verdicts to compare.
//
// Every five minutes and at the end it prints one line per part (StavkaFrameCost.c) and
// one for the frames, and each frame over LONG_FRAME_MS with Stavka's share. A
// measurement has no verdict of its own: `status` is always `measured`.
class StavkaFramesRun
{
  static const float SETTLE_SECONDS = 60;
  static const float WINDOW_SECONDS = 300;
  static const float POLICY_SECONDS = 10;
  static const float FILL_SECONDS = 2;
  static const int SEIZE_TASKS = 3;
  // Room for the seats' own squads until then (StavkaHqSquads.AI_SHARE).
  static const float ROOM_SECONDS = 600;
  static const int ROOM_SOLDIERS = 24;
  static const float PATROL_METRES = 150;
  static const float BASE_METRES = 400;
  static const int LONG_FRAME_MS = 33;
  static const int LONG_FRAME_LINES = 300;
  static const int USUAL_TICK_MS = 1000;
  static const int STORM = 10;
  static const float SITE_GRID_METRES = 900;
  static const ref array<string> ENGINES = {"US", "USSR"};

  string mode;
  bool storm;
  float wall = 30 * 60;
  float startedAt = -1;
  float nextPolicy;
  float nextFill;
  float nextWindow;
  int lastFrame = -1;
  int longFrames;
  int sequence;
  int spot;
  bool done;
  ref StavkaFramePart frames = new StavkaFramePart();
  // Stavka's share of each frame.
  ref StavkaFramePart shares = new StavkaFramePart();
  ref map<string, ref StavkaRuntime> bridges = new map<string, ref StavkaRuntime>();
  ref map<string, ref StavkaFixtureTransport> wires = new map<string, ref StavkaFixtureTransport>();
  ref array<SCR_AIGroup> patrols = {};
  ref map<SCR_AIGroup, vector> posts = new map<SCR_AIGroup, vector>();
  ref array<vector> spots = {};
  ref array<vector> sites = {};

  static bool Requested()
  {
    return !Param("stavkaSmokeFrames").IsEmpty();
  }

  static string Param(string name)
  {
    string value;
    System.GetCLIParam(name, value);
    return value;
  }

  void StavkaFramesRun()
  {
    mode = Param("stavkaSmokeFrames");
    storm = Param("stavkaSmokeFramesStorm") == "1";
    string minutes = Param("stavkaSmokeMinutes");
    if (!minutes.IsEmpty()) wall = minutes.ToInt() * 60;
    StavkaFrameClock.Start(Param("stavkaSmokeFramesFine") == "1");
    Print("[Frames] mode " + mode + ", storm " + storm.ToString() + ", fine " + StavkaFrameClock.s_Fine.ToString() + ", " + wall.ToString() + " s.", LogLevel.NORMAL);
    if (mode != "match") return;
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.sessionId = "everon-frames";
    shared.missionId = "everon-frames";
    shared.mapName = "Everon";
    shared.epoch = 1;
    StavkaHqSquads.Subscribe();
    foreach (string engine : ENGINES)
    {
      StavkaFixtureTransport wire = new StavkaFixtureTransport();
      wire.mode = "llm";
      wire.reportEndedTasks = true;
      wire.tickMs = USUAL_TICK_MS;
      if (storm) wire.tickMs = USUAL_TICK_MS / STORM;
      StavkaRuntime runtime = StavkaHqSquadsSmoke.Bridge(shared.Side(engine), wire);
      if (!runtime) { Print("[Frames] no bridge for " + engine + ".", LogLevel.ERROR); continue; }
      bridges.Set(engine, runtime);
      wires.Set(engine, wire);
    }
  }

  void Update(float timeSlice)
  {
    if (done) return;
    Frame();
    foreach (string engine, StavkaRuntime runtime : bridges) runtime.Update(timeSlice);
    float now = StavkaHqSquads.Now();
    if (startedAt < 0)
    {
      startedAt = now;
      nextWindow = now + WINDOW_SECONDS;
    }
    if (now - startedAt < SETTLE_SECONDS) return;
    if (mode == "sites") { Sites(now); return; }
    if (now >= nextFill) { nextFill = now + FILL_SECONDS; Fill(now); }
    if (now >= nextPolicy)
    {
      nextPolicy = now + POLICY_SECONDS;
      if (storm) nextPolicy = now + POLICY_SECONDS / STORM;
      foreach (string side, StavkaRuntime bridge : bridges) Choose(side, bridge.hq);
    }
    if (now >= nextWindow) { nextWindow = now + WINDOW_SECONDS; Report("window", now); }
    if (now - startedAt > wall) Finish(now);
  }

  // From one call of the game mode's frame to the next: everything the server
  // did in between, Stavka's calls from the game's call queue included.
  void Frame()
  {
    int now = System.GetTickCount();
    int length = now - lastFrame;
    if (lastFrame >= 0 && startedAt >= 0)
    {
      frames.Add(length * 1000);
      shares.Add(StavkaFrameClock.s_FrameUs);
      if (length >= LONG_FRAME_MS && longFrames < LONG_FRAME_LINES)
      {
        longFrames++;
        Print("[Frames] long frame " + length.ToString() + " ms, Stavka " + (StavkaFrameClock.s_FrameUs / 1000).ToString() + " ms:" + StavkaFrameClock.s_FrameParts + ".", LogLevel.NORMAL);
      }
    }
    lastFrame = now;
    StavkaFrameClock.NextFrame();
  }

  // The stand-in for the general.
  void Choose(string engine, StavkaHq hq)
  {
    if (!hq || !hq.InControl()) return;
    sequence++;
    string id = "frames-" + engine + "-" + sequence.ToString();
    StavkaFixtureTransport wire = wires.Get(engine);
    wire.intentJson = StavkaWire.Quote("Order " + (sequence / 10).ToString() + ": take the next control point.");
    if (storm)
    {
      // Orders for a list that has changed since: each is refused with a receipt.
      for (int i = 1; i < STORM; i++) wire.Queue(id + "-" + i.ToString(), "seize:0", hq.revision);
    }
    int live;
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    if (executor)
    {
      foreach (string taskId, StavkaHqTask task : executor.tasks) if (task.live) live++;
    }
    StavkaHqOption best;
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "establish") { best = option; break; }
      if (live >= SEIZE_TASKS) continue;
      SCR_CampaignMilitaryBaseComponent base = hq.registry.bases.Get(option.targetId);
      if (!base || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      if (!best || base.IsControlPoint()) best = option;
    }
    if (best) wire.Queue(id, best.id, hq.revision);
  }

  // Patrols of both sides, away from every base, up to the engine's limit.
  void Fill(float now)
  {
    if (spots.IsEmpty()) Spots();
    for (int i = patrols.Count() - 1; i >= 0; i--)
    {
      if (patrols[i]) Patrol(patrols[i]);
      else patrols.Remove(i);
    }
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (!aiWorld || spots.IsEmpty()) return;
    int most = aiWorld.GetLimitOfActiveAIs();
    if (now - startedAt < ROOM_SECONDS) most -= ROOM_SOLDIERS;
    if (aiWorld.GetCurrentNumOfActiveAIs() + StavkaHqSquads.SQUAD_SOLDIERS > most) return;
    string engine = ENGINES[spot % 2];
    StavkaConfig side = new StavkaConfig();
    side.engineFaction = engine;
    side.ConfigureTemplates();
    vector post = spots[spot % spots.Count()];
    spot++;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = post;
    SCR_AIGroup group = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(side.templates.Get("infantry_squad")), GetGame().GetWorld(), parameters));
    if (!group) return;
    patrols.Insert(group);
    posts.Set(group, post);
  }

  // To and fro beside its post, at the detail the game gives AI near a player.
  void Patrol(SCR_AIGroup group)
  {
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents) if (agent) agent.SetPermanentLOD(0);
    array<AIWaypoint> waypoints = {};
    group.GetWaypoints(waypoints);
    if (!waypoints.IsEmpty() || agents.IsEmpty()) return;
    vector post = posts.Get(group);
    vector next = post;
    if (vector.DistanceXZ(group.GetOrigin(), post) < PATROL_METRES / 2) next = post + Vector(PATROL_METRES, 0, 0);
    next[1] = GetGame().GetWorld().GetSurfaceY(next[0], next[2]);
    StavkaHqSquadsSmoke.ForeignWaypoint(group, next);
  }

  // Open land between two bases, both ends of a patrol, in the bases' order.
  void Spots()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    for (int step = 1; step < 4; step++)
    {
      for (int i = 0; i + step < bases.Count() && spots.Count() < 64; i++)
      {
        vector middle = (bases[i].GetOwner().GetOrigin() + bases[i + step].GetOwner().GetOrigin()) * 0.5;
        middle[1] = GetGame().GetWorld().GetSurfaceY(middle[0], middle[2]);
        bool open = StavkaHqConstruction.LandRefusal(middle).IsEmpty() && StavkaHqConstruction.LandRefusal(middle + Vector(PATROL_METRES, 0, 0)).IsEmpty();
        foreach (SCR_CampaignMilitaryBaseComponent base : bases) if (vector.DistanceXZ(base.GetOwner().GetOrigin(), middle) < BASE_METRES) open = false;
        if (open) spots.Insert(middle);
      }
    }
    Print("[Frames] " + bases.Count().ToString() + " bases, " + spots.Count().ToString() + " patrol posts.", LogLevel.NORMAL);
  }

  void Sites(float now)
  {
    if (now < nextPolicy) return;
    nextPolicy = now + 1;
    if (sites.IsEmpty())
    {
      vector minimum, maximum;
      GetGame().GetWorld().GetBoundBox(minimum, maximum);
      for (float x = SITE_GRID_METRES; x < maximum[0]; x += SITE_GRID_METRES)
      {
        for (float z = SITE_GRID_METRES; z < maximum[2]; z += SITE_GRID_METRES)
        {
          vector at = Vector(x, 0, z);
          at[1] = GetGame().GetWorld().GetSurfaceY(x, z);
          if (StavkaHqConstruction.LandRefusal(at).IsEmpty()) sites.Insert(at);
        }
      }
      Print("[Frames] " + sites.Count().ToString() + " points to judge.", LogLevel.NORMAL);
    }
    int open;
    foreach (vector site : sites) if (StavkaHqConstruction.TruckWay("US", site) == 0) open++;
    if (open == 0 || now - startedAt > wall) Finish(now);
  }

  void Line(string kind, StavkaFramePart part, bool whole)
  {
    int calls = part.windowCalls;
    float us = part.windowUs;
    int most = part.windowMaxUs;
    if (whole) { calls = part.calls; us = part.TotalUs(); most = part.maxUs; }
    if (calls == 0) return;
    string spread;
    if (whole) spread = " p50_us=" + part.Percentile(0.5).ToString() + " p99_us=" + part.Percentile(0.99).ToString();
    int mean = us / calls;
    int total = us / 1000;
    Print("[Frames] " + kind + " " + part.name + " calls=" + calls.ToString() + " mean_us=" + mean.ToString() + " max_us=" + most.ToString() + " total_ms=" + total.ToString() + spread, LogLevel.NORMAL);
    part.NextWindow();
  }

  void Report(string kind, float now)
  {
    bool whole = kind == "all";
    AIWorld aiWorld = GetGame().GetAIWorld();
    Print("[Frames] " + kind + " at " + Math.Round(now - startedAt).ToString() + " s: active AI " + aiWorld.GetCurrentNumOfActiveAIs().ToString() + " of " + aiWorld.GetLimitOfActiveAIs().ToString() + ", patrols " + patrols.Count().ToString() + State(), LogLevel.NORMAL);
    frames.name = "frame";
    shares.name = "stavka_in_frame";
    Line(kind, frames, whole);
    Line(kind, shares, whole);
    foreach (string name, StavkaFramePart part : StavkaFrameClock.s_Parts) Line(kind, part, whole);
  }

  // How far the match has come: both seats' squads, bases, builds, orders.
  string State()
  {
    string state;
    foreach (string engine, StavkaRuntime runtime : bridges)
    {
      state += "; " + engine;
      if (!runtime.active || !runtime.hq) { state += " stopped"; continue; }
      int held;
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : runtime.registry.bases) if (StavkaHqSquads.OwnerOf(base) == engine) held++;
      state += " bases " + held.ToString() + " of " + runtime.registry.bases.Count().ToString();
      StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
      if (executor) state += ", squads " + executor.squads.Count().ToString() + " soldiers " + executor.Soldiers().ToString() + " captures " + executor.captures.ToString();
      state += ", builds " + StavkaHqConstruction.ForFaction(engine).builds.Count().ToString() + ", ticks " + runtime.tick.ToString() + ", last tick " + wires.Get(engine).Last("/api/tick").Length().ToString() + " characters, receipts " + runtime.registry.receipts.Count().ToString();
    }
    return state + ".";
  }

  void Finish(float now)
  {
    if (done) return;
    done = true;
    Report("all", now);
    Print("[Frames] DONE measured (" + mode + ", " + longFrames.ToString() + " frames of " + LONG_FRAME_MS.ToString() + " ms or more).", LogLevel.NORMAL);
    FileHandle file = FileIO.OpenFile("$profile:stavka-frames-result.json", FileMode.WRITE);
    if (!file) return;
    array<string> parts = {};
    foreach (string name, StavkaFramePart part : StavkaFrameClock.s_Parts)
      parts.Insert("{\"part\":" + StavkaWire.Quote(name) + ",\"calls\":" + part.calls.ToString() + ",\"total_ms\":" + part.totalMs.ToString() + ",\"p99_us\":" + part.Percentile(0.99).ToString() + ",\"max_us\":" + part.maxUs.ToString() + "}");
    file.WriteLine("{\"status\":\"measured\",\"mode\":" + StavkaWire.Quote(mode) + ",\"storm\":" + storm.ToString() + ",\"fine\":" + StavkaFrameClock.s_Fine.ToString() + ",\"seconds\":" + Math.Round(now - startedAt).ToString() + ",\"parts\":" + StavkaSnapshot.Join(parts) + "}");
    file.Close();
  }
}

modded class StavkaHqConstruction
{
  // The truck source's answer for a point, as the site search asks for it.
  static int TruckWay(string engineFaction, vector position)
  {
    if (!s_Source) return 1;
    return s_Source.Way(engineFaction, position);
  }
}

// The game draws both headquarters by chance; a run that is compared with
// another one names them.
modded class SCR_CampaignMilitaryBaseManager
{
  protected static SCR_CampaignMilitaryBaseComponent StavkaNearest(notnull array<SCR_CampaignMilitaryBaseComponent> from, string pin)
  {
    array<string> parts = {};
    pin.Split("_", parts, true);
    if (parts.Count() != 2) return null;
    vector at = Vector(parts[0].ToFloat(), 0, parts[1].ToFloat());
    SCR_CampaignMilitaryBaseComponent best;
    foreach (SCR_CampaignMilitaryBaseComponent candidate : from)
    {
      if (!best || vector.DistanceXZ(candidate.GetOwner().GetOrigin(), at) < vector.DistanceXZ(best.GetOwner().GetOrigin(), at)) best = candidate;
    }
    return best;
  }

  override void SelectHQs(notnull array<SCR_CampaignMilitaryBaseComponent> candidates, notnull array<SCR_CampaignMilitaryBaseComponent> controlPoints, out notnull array<SCR_CampaignMilitaryBaseComponent> selectedHQs)
  {
    SCR_CampaignMilitaryBaseComponent us;
    SCR_CampaignMilitaryBaseComponent ussr;
    if (StavkaFramesRun.Requested())
    {
      us = StavkaNearest(candidates, StavkaFramesRun.Param("stavkaSmokeFramesUs"));
      ussr = StavkaNearest(candidates, StavkaFramesRun.Param("stavkaSmokeFramesUssr"));
    }
    if (!us || !ussr || us == ussr) { super.SelectHQs(candidates, controlPoints, selectedHQs); return; }
    selectedHQs.Clear();
    selectedHQs.Insert(us);
    selectedHQs.Insert(ussr);
    Print("[Frames] headquarters as asked: US " + us.GetOwner().GetOrigin().ToString() + ", USSR " + ussr.GetOwner().GetOrigin().ToString() + ".", LogLevel.NORMAL);
  }
}
