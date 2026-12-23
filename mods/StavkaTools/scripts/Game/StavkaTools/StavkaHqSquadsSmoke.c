// The acceptance run of AI squads for the HQ seat (StavkaHqSquads.c), enabled
// only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqSquads 1
//   [-stavkaSmokeHqFaction US|USSR|both]  (default both)
//   [-stavkaSmokeMinutes N]               (default 45; the wall on world time)
//   [-stavkaSmokeUntil capture|victory]   (default capture)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// Each faction's seat is a real bridge (StavkaRuntime) started from an HQ
// config that declares hq_squads; only its transport is the acceptance
// fixture (StavkaFixtureTransport), which answers as the Commander would. The
// connect's 200 is what accepts hq_squads, a tick reply in mode "llm" is the
// grant, and every selection is a queued `select_hq_task` the bridge reads
// from a tick reply. The fixture stands in for the Commander with a
// grant-free local test policy: every 10 s, a faction with fewer than two
// live Stavka tasks selects one offered Seize option, preferring a control
// point, then the option nearest its HQ, and skipping a base AI alone cannot
// take. Everything else is the production path.
//
// `capture` proves each side on its own. Once a side's own snapshot shows a
// crew at work, that side's player commander check runs (simulated), and its
// squads work on. The run goes on until a squad took a base, every side had
// its takeover and every side's capturing stage was observed, or until only
// END_SECONDS of the wall are left. A side the match gives nothing to seize
// (one of the map's eight HQ sites reaches no base) is not waited for. Then
// it checks the squads' membership, the grant's end and a connect the
// Commander refuses. What the game did not offer is unproven, never passed.
// `victory` runs until the game ends the match or the wall, with no takeover.
// The result is $profile:stavka-hq-squads-smoke-result.json.
class StavkaHqSquadsSmoke
{
  static const float SETTLE_SECONDS = 60;
  // A side the fixture granted must be in control of its seat by then.
  static const float CONTROL_SECONDS = 20;
  static const float POLICY_SECONDS = 10;
  static const int LIVE_TASKS = 2;
  static const int FAKE_PLAYER_ID = 4244;
  static const float STEP_SECONDS = 3;
  // How often the stages are compared and a side is looked at for a takeover.
  static const float OBSERVE_SECONDS = 2;
  // The end checks fit in this: nine steps and at most 30 s for the refused
  // bridge. They start this long before the wall at the latest.
  static const float END_SECONDS = 60;
  // A squad this long after its recruitment has its soldiers and is on its
  // way (the engine spawns one every 1.5 s); a takeover waits for that.
  static const float CREW_SECONDS = 20;
  // A side with nothing to seize for this long is not waited for.
  static const float NOTHING_SECONDS = 20;

  ref map<string, ref StavkaRuntime> bridges = new map<string, ref StavkaRuntime>();
  ref map<string, ref StavkaFixtureTransport> wires = new map<string, ref StavkaFixtureTransport>();
  ref StavkaConfig shared;
  ref StavkaRuntime refused;
  ref StavkaFixtureTransport refusedWire;
  float refusedSupplies;
  float refusedAt;
  string refusedEngine;
  // The end checks, one step per STEP_SECONDS: 0 not started.
  int endStep;
  float nextStep;
  string endWhy;
  // The sides whose takeover check ran, and the squads each had then.
  ref map<string, int> kept = new map<string, int>();
  ref map<string, bool> takenOver = new map<string, bool>();
  // Since when a side has had no live Seize task and no base to select.
  ref map<string, float> nothingSince = new map<string, float>();
  // Squads with a group just before the grant ends; the membership steps and
  // the engine change counts after the takeover checks.
  ref map<string, int> atRelease = new map<string, int>();
  ref map<string, ref StavkaHqSquads> lentExecutors = new map<string, ref StavkaHqSquads>();
  // The membership checks: one squad, a foreign AI group of its faction, the
  // soldier moved first and the squad's strength before.
  StavkaHqSquad moved;
  StavkaHqSquads movedOwner;
  SCR_AIGroup foreign;
  IEntity first;
  int strength;
  static const ResourceName FOREIGN_GROUP = "{000CD338713F2B5A}Prefabs/AI/Groups/Group_Base.et";
  ref array<string> engines = {};
  ref array<string> results = {};
  ref array<string> unproven = {};
  ref map<string, bool> charged = new map<string, bool>();
  bool failed;
  bool granted;
  bool done;
  bool ended;
  string until = "capture";
  float wall = 45 * 60;
  float nextPolicy;
  float nextObserve;
  float nextCensus;
  float startedAt = -1;
  int sequence;
  ref map<string, bool> controlled = new map<string, bool>();
  // Sticky, per side: Stavka's squads had a Seize task, and a tick carried
  // a Seize task's activity (the fixture keeps only the last 64 ticks).
  ref map<string, bool> hadTask = new map<string, bool>();
  ref map<string, bool> sawActivity = new map<string, bool>();
  // Stage checks against the engine's seizing timer, per side: observations
  // with a running timer for the side and the stage capturing, and the first
  // mismatches.
  ref map<string, int> capturingSeen = new map<string, int>();
  ref array<string> stageFaults = {};
  bool startupChecked;
  bool controlChecked;
  float grantedAt;
  string winner = "";

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqSquads", value) && value == "1";
  }

  void StavkaHqSquadsSmoke()
  {
    string which;
    if (!System.GetCLIParam("stavkaSmokeHqFaction", which) || which.IsEmpty()) which = "both";
    if (which == "US" || which == "both") engines.Insert("US");
    if (which == "USSR" || which == "both") engines.Insert("USSR");
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    string mode;
    if (System.GetCLIParam("stavkaSmokeUntil", mode) && (mode == "capture" || mode == "victory")) until = mode;
    shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = engines.Count() > 1;
    shared.sessionId = "everon-hq-squads-smoke";
    shared.missionId = "everon-hq-squads-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaHqSquads.Subscribe();
    foreach (string engine : engines)
    {
      StavkaConfig side = shared.Side(engine);
      side.hqSquads = true;
      StavkaFixtureTransport wire = new StavkaFixtureTransport();
      StavkaRuntime runtime = Bridge(side, wire);
      Check(runtime != null && runtime.hq != null, engine + ": a real bridge holds the seat");
      if (!runtime) continue;
      bridges.Set(engine, runtime);
      wires.Set(engine, wire);
    }
    Print("[StavkaHqSquadsSmoke] factions " + engines.Count().ToString() + ", until " + until + ", wall " + wall.ToString() + " s.", LogLevel.NORMAL);
  }

  static StavkaRuntime Bridge(StavkaConfig side, StavkaFixtureTransport wire)
  {
    StavkaRuntime runtime = new StavkaRuntime();
    runtime.transport = wire;
    if (!runtime.Start(side)) return null;
    return runtime;
  }

  StavkaHq Seat(string engine)
  {
    StavkaRuntime runtime = bridges.Get(engine);
    if (!runtime) return null;
    return runtime.hq;
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqSquadsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqSquadsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqSquadsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static float Now()
  {
    return StavkaHqSquads.Now();
  }

  // What this launch mode really runs with, from the game mode itself.
  void Settings()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign) { Check(false, "a Conflict game mode is running"); return; }
    string header = "none";
    if (GetGame().GetMissionHeader()) header = GetGame().GetMissionHeader().Type().ToString();
    string line = "[StavkaHqSquadsSmoke] Effective settings: mission header " + header + ", game flags " + GetGame().GetGameFlags().ToString();
    line += " (SpawnVehicles " + GetGame().AreGameFlagsSet(EGameFlags.SpawnVehicles).ToString() + ", SpawnAI " + GetGame().AreGameFlagsSet(EGameFlags.SpawnAI).ToString() + ")";
    line += ", control points to win " + campaign.GetControlPointTreshold().ToString() + ", victory timer " + campaign.GetVictoryTimer().ToString() + " s";
    line += ", commander role " + campaign.GetCommanderRoleEnabled().ToString() + ", establishing bases " + campaign.GetEstablishingBasesEnabled().ToString();
    line += ", supply regeneration " + campaign.GetSuppliesAutoRegenerationEnabled().ToString() + ".";
    PrintFormat("%1", line, level: LogLevel.NORMAL);
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    int points, aiPoints;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base.IsControlPoint()) continue;
      points++;
      string verdict = StavkaHqSquads.CaptureVerdict(base);
      if (verdict == "can_capture") aiPoints++;
      Print("[StavkaHqSquadsSmoke] Control point " + base.GetBaseName() + ": owner " + StavkaHqSquads.OwnerOf(base) + ", " + verdict + ", supplies " + Math.Round(base.GetSupplies()).ToString() + ".", LogLevel.NORMAL);
    }
    Check(points > 0, "the world has control points", points.ToString() + " control points, " + aiPoints.ToString() + " AI squads alone can seize");
  }

  void Update(float timeSlice)
  {
    foreach (string engine, StavkaRuntime runtime : bridges) runtime.Update(timeSlice);
    if (refused) refused.Update(timeSlice);
    if (done) return;
    float now = Now();
    if (startedAt < 0)
    {
      startedAt = now;
      // The first frame runs after every modded OnGameModeStart: the seats
      // made in this smoke's start must still be the bridges' (a world reset
      // after them would leave them vacant and silently unheld).
      startupChecked = true;
      foreach (string held, StavkaRuntime holder : bridges)
        Check(holder.hq != null && StavkaHq.ForFaction(held) == holder.hq && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(held),
          held + ": after the game mode's start the seat is still this bridge's and Stavka holds the faction's commander role");
    }
    if (now - startedAt < SETTLE_SECONDS) return;
    if (endStep > 0) { EndSteps(now); return; }
    if (!granted)
    {
      granted = true;
      Settings();
      foreach (string side, StavkaRuntime bridge : bridges)
      {
        StavkaFixtureTransport wire = wires.Get(side);
        Check(wire.Saw("/api/connect", "\"hq_squads\":true") && bridge.hq && bridge.hq.SquadsAccepted(), side + ": the connect declared hq_squads and its 200 accepted it");
        wire.mode = "llm";
      }
      nextPolicy = now + STEP_SECONDS;
      grantedAt = now;
      return;
    }
    foreach (string seatSide, StavkaRuntime seatHolder : bridges)
    {
      if (controlled.Contains(seatSide) || !seatHolder.hq || !seatHolder.hq.InControl()) continue;
      controlled.Set(seatSide, true);
      Check(true, seatSide + ": a tick reply in mode llm grants and puts Stavka in control of the seat");
      Idle(seatSide);
    }
    if (!controlChecked && now - grantedAt > CONTROL_SECONDS) ControlChecks();
    if (now >= nextPolicy)
    {
      nextPolicy = now + POLICY_SECONDS;
      foreach (string engineKey, StavkaRuntime seatBridge : bridges) Policy(engineKey, seatBridge.hq);
      Activity();
    }
    if (now >= nextObserve)
    {
      nextObserve = now + OBSERVE_SECONDS;
      Observe();
      foreach (string idleSide : engines) Nothing(idleSide, now);
      if (until == "capture") Takeovers();
    }
    if (now >= nextCensus) { nextCensus = now + 60; Census(); }
    if (until == "capture" && Shown(now)) endWhy = "a capture, and every side shown or with nothing left to seize";
    else if (until == "capture" && controlChecked && now - startedAt > wall - END_SECONDS) endWhy = "the end checks' time before the wall";
    if (!endWhy.IsEmpty() && !ended) { endStep = 1; nextStep = now; return; }
    if (ended) { Finish("the game ended the match"); return; }
    if (now - startedAt > wall) Finish("wall " + wall.ToString() + " s");
  }

  // The grant-free local test policy, as the Commander's queued command.
  void Policy(string engine, StavkaHq hq)
  {
    if (!hq) return;
    if (!controlled.Contains(engine) || !hq.InControl()) return;
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    int live = 0;
    if (executor)
    {
      foreach (string taskId, StavkaHqTask task : executor.tasks) { if (task.live) live++; }
    }
    if (live >= LIVE_TASKS || hq.options.IsEmpty()) return;
    SCR_CampaignMilitaryBaseComponent home = Home(engine);
    StavkaHqOption best;
    float bestScore = float.MAX;
    foreach (StavkaHqOption option : hq.options)
    {
      SCR_CampaignMilitaryBaseComponent base = bridges.Get(engine).registry.bases.Get(option.targetId);
      if (!base || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      float score = 0;
      if (home) score = vector.DistanceXZ(home.GetOwner().GetOrigin(), base.GetOwner().GetOrigin());
      if (!base.IsControlPoint()) score += 100000;
      if (score < bestScore) { bestScore = score; best = option; }
    }
    if (!best) return;
    sequence++;
    string id = "hq-squads-smoke-" + engine + "-" + sequence.ToString();
    wires.Get(engine).Queue(id, best.id, hq.revision);
    Print("[StavkaHqSquadsSmoke] " + engine + " policy queues " + id + ": " + best.id + " (" + best.targetId + ") at r" + hq.revision.ToString() + ".", LogLevel.NORMAL);
  }

  SCR_CampaignMilitaryBaseComponent Home(string engine)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base.IsHQ() && StavkaHqSquads.OwnerOf(base) == engine) return base;
    }
    return null;
  }

  // Checks made as the run goes: every charge is the catalog price.
  // A Move waypoint on a group, as other code would give it.
  static AIWaypoint ForeignWaypoint(SCR_AIGroup group, vector at)
  {
    if (!group) return null;
    Resource resource = Resource.Load(StavkaHqSquads.WP_SEIZE);
    if (!resource || !resource.IsValid()) return null;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = at;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (waypoint) group.AddWaypoint(waypoint);
    return waypoint;
  }

  // Each task's stage against the engine's own seizing timer: capturing only
  // with the timer running for this faction and a squad soldier in the area;
  // never capturing while the timer runs for another faction or not at all;
  // holding never while it runs for this faction with a soldier there.
  void Stages()
  {
    foreach (string engine : engines)
    {
      StavkaHqSquads executor = StavkaHqSquads.Running(engine);
      if (!executor) continue;
      foreach (string taskId, StavkaHqTask task : executor.tasks)
      {
        string timerFaction;
        bool known = StavkaHqSquads.TimerFaction(task.base, timerFaction);
        bool inArea = executor.SquadInArea(taskId, task.base);
        string stage = executor.StageOf(task);
        // capturing: timer for this side; holding: no timer at all; in the
        // area with the other side's timer or no seizing data: no stage.
        bool fault = (stage == "capturing" && (!known || timerFaction != engine || !inArea)) || (stage == "holding" && (!known || !timerFaction.IsEmpty() || !inArea));
        if (inArea && !executor.suspended && (!known || (!timerFaction.IsEmpty() && timerFaction != engine)) && !stage.IsEmpty()) fault = true;
        if (inArea && known && timerFaction == engine && !executor.suspended && stage != "capturing") fault = true;
        if (stage == "capturing" && known && timerFaction == engine && inArea) capturingSeen.Set(engine, capturingSeen.Get(engine) + 1);
        if (fault && stageFaults.Count() < 3) stageFaults.Insert(engine + " " + taskId + " stage " + stage + ", timer for '" + timerFaction + "', in area " + inArea.ToString());
      }
    }
  }

  void Observe()
  {
    Stages();
    foreach (string engine : engines)
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(engine);
      if (!executor || executor.recruits == 0 || charged.Contains(engine)) continue;
      charged.Set(engine, true);
      float paid = executor.lastBefore - executor.lastAfter;
      Check(executor.lastCost > 0 && Math.AbsFloat(paid - executor.lastCost) < 0.5, engine + ": the first recruitment charged its base the catalog price once",
        "price " + executor.lastCost.ToString() + ", supplies " + Math.Round(executor.lastBefore).ToString() + " -> " + Math.Round(executor.lastAfter).ToString());
      Check(executor.lastBootstrap, engine + ": with no held barracks the first squad is recruited at the faction's own HQ");
    }
  }

  // AI that is not Stavka's: base defenders, patrols, the game's own.
  void Census()
  {
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (!aiWorld) return;
    int stavka;
    string sides = "";
    foreach (string engine : engines)
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(engine);
      int chars;
      if (executor)
      {
        foreach (StavkaHqSquad squad : executor.squads) chars += squad.alive;
      }
      stavka += chars;
      sides += " " + engine + " " + chars.ToString();
    }
    PrintFormat("[StavkaHqSquadsSmoke] Census: active AI %1 of %2; Stavka soldiers%3; other AI %4.", aiWorld.GetCurrentNumOfActiveAIs(), aiWorld.GetLimitOfActiveAIs(), sides, aiWorld.GetCurrentNumOfActiveAIs() - stavka, level: LogLevel.NORMAL);
  }

  bool Captured()
  {
    foreach (string engine : engines)
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(engine);
      if (executor && executor.captures > 0) return true;
    }
    return false;
  }

  // A squad took a base, and every side had its takeover while a crew was at
  // work and its capturing stage observed, or has nothing to seize.
  bool Shown(float now)
  {
    if (!Captured()) return false;
    foreach (string engine : engines)
    {
      if (takenOver.Contains(engine) && capturingSeen.Contains(engine)) continue;
      if (!nothingSince.Contains(engine) || now - nothingSince.Get(engine) < NOTHING_SECONDS) return false;
    }
    return true;
  }

  // Notes since when a side has had no live Seize task and no offered base AI
  // alone can take: the match gives it nothing to show then.
  void Nothing(string engine, float now)
  {
    bool something;
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (executor)
    {
      foreach (string taskId, StavkaHqTask task : executor.tasks) { if (task.live) something = true; }
    }
    StavkaRuntime runtime = bridges.Get(engine);
    if (runtime && runtime.hq)
    {
      foreach (StavkaHqOption option : runtime.hq.options)
      {
        SCR_CampaignMilitaryBaseComponent base = runtime.registry.bases.Get(option.targetId);
        if (base && StavkaHqSquads.CaptureVerdict(base) == "can_capture") something = true;
      }
    }
    if (something) { nothingSince.Remove(engine); return; }
    if (nothingSince.Contains(engine)) return;
    nothingSince.Set(engine, now);
    Print("[StavkaHqSquadsSmoke] " + engine + " has no live Seize task and no base in reach that AI alone can take.", LogLevel.NORMAL);
  }

  // Each side's takeover, once its own snapshot shows a crew at work and a
  // squad of it is out and walking. The sides do not wait for each other.
  void Takeovers()
  {
    foreach (string engine, StavkaRuntime runtime : bridges)
    {
      if (takenOver.Contains(engine) || !controlled.Contains(engine) || !runtime.hq) continue;
      StavkaHqSquads executor = StavkaHqSquads.Running(engine);
      if (executor && LiveCrew(executor) && AtWork(runtime.hq)) Takeover(engine, runtime);
    }
  }

  static bool LiveCrew(StavkaHqSquads executor)
  {
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.alive > 0 && Now() - squad.recruitedAt >= CREW_SECONDS && !squad.taskId.IsEmpty() && (squad.phase == "moving" || squad.phase == "holding")) return true;
    }
    return false;
  }

  // Whether the snapshot the next tick would carry shows a crew at work.
  static bool AtWork(StavkaHq hq)
  {
    hq.Refresh();
    return CrewsAtWork(hq.ToJson());
  }

  int StavkaWaypoints(StavkaHqSquads executor)
  {
    int count;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (executor.HasOwnWaypoint(squad)) count++;
    }
    return count;
  }

  int Squads(StavkaHqSquads executor)
  {
    int count;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.group) count++;
    }
    return count;
  }

  // Whether an hq JSON shows Stavka's squads at work on any task: a group
  // count above 0 or a working stage.
  static bool CrewsAtWork(string json)
  {
    if (json.Contains("\"stage\":\"moving\"") || json.Contains("\"stage\":\"holding\"") || json.Contains("\"stage\":\"capturing\"")) return true;
    string key = "\"activity\":{\"groups\":";
    int at = json.IndexOf(key);
    while (at >= 0)
    {
      int digit = at + key.Length();
      if (digit < json.Length() && json.Get(digit) != "0") return true;
      at = json.IndexOfFrom(digit, key);
    }
    return false;
  }

  // The task ids of an hq JSON, in order.
  static string TaskIds(string json)
  {
    string ids;
    string key = "\"task_id\":";
    int at = json.IndexOf(key);
    while (at >= 0)
    {
      int start = at + key.Length();
      int end = json.IndexOfFrom(start + 1, "\"");
      if (end < 0) break;
      ids += json.Substring(start, end - start + 1) + ";";
      at = json.IndexOfFrom(end, key);
    }
    return ids;
  }

  // A player in the commander role of one side (simulated: SetFactionCommander
  // with a player id no client holds) suspends every Stavka order at once,
  // keeps the squads and gives no order; the AI seat back resumes them. Runs
  // once per side, in one frame.
  void Takeover(string engine, StavkaRuntime runtime)
  {
    takenOver.Set(engine, true);
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    StavkaHq hq = runtime.hq;
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    if (!executor || !handler || !hq) { Unproven(engine + ": human commander takeover", "no squads ran for this faction"); return; }
    SCR_CampaignFaction faction = hq.OwnFaction();
    int before = Squads(executor);
    kept.Set(engine, before);
    int orders = executor.orders;
    // The serialization the next tick would carry, before and right after
    // the seat changes (the first Refresh that sees the player).
    hq.Refresh();
    string atWork = hq.ToJson();
    PrintFormat("%1", "[StavkaHqSquadsSmoke] " + engine + " just before the simulated takeover, " + Math.Round(Now() - startedAt).ToString() + " s in: " + StavkaHqDualSmoke.Head(atWork, 400), level: LogLevel.NORMAL);
    handler.SetFactionCommander(faction, FAKE_PLAYER_ID);
    hq.Refresh();
    string firstPlayer = hq.ToJson();
    if (!CrewsAtWork(atWork)) Unproven(engine + ": the first snapshot with a player in the seat carries no crew at work", "no Seize task had a squad at work just before the takeover");
    else Check(firstPlayer.Contains("\"seat\":\"player\"") && !CrewsAtWork(firstPlayer) && TaskIds(firstPlayer) == TaskIds(atWork),
      engine + ": the first snapshot with a player in the seat carries no crew at work, and the same tasks", StavkaHqDualSmoke.Head(firstPlayer, 400));
    executor.Tick();
    Check(executor.suspended && StavkaWaypoints(executor) == 0, engine + ": a player commander (simulated) suspends the squads and removes every Stavka waypoint", StavkaWaypoints(executor).ToString() + " left");
    Check(Squads(executor) == before, engine + ": the squads stay in the world", before.ToString() + " squads");
    executor.Tick();
    Check(executor.orders == orders, engine + ": no order is given while a player commands");
    // An outside order (a waypoint Stavka did not give) added while the
    // squads are suspended stands alone after the AI seat is back.
    StavkaHqSquad outside;
    foreach (StavkaHqSquad candidate : executor.squads)
    {
      if (candidate.group && candidate.alive > 0 && candidate.phase == "suspended") { outside = candidate; break; }
    }
    AIWaypoint foreignOrder;
    if (outside) foreignOrder = ForeignWaypoint(outside.group, executor.Position(outside));
    handler.SetFactionCommander(faction, SCR_Faction.AI_COMMANDER_ID);
    hq.Refresh();
    executor.Tick();
    Check(!executor.suspended, engine + ": the AI seat back with the grant live resumes the squads");
    if (!foreignOrder) { Unproven(engine + ": an outside order stands alone after the resume", "no suspended squad or no waypoint could be made"); return; }
    executor.Tick();
    array<AIWaypoint> standing = {};
    outside.group.GetWaypoints(standing);
    Check(outside.phase == "outside" && standing.Count() == 1 && standing[0] == foreignOrder && !outside.waypoint && outside.taskId.IsEmpty() && executor.IdleNear(executor.Position(outside)) != outside,
      engine + ": an outside waypoint added during the suspension stands alone after the resume; the squad gets no Stavka order, task or lease",
      outside.id + " phase " + outside.phase + ", " + standing.Count().ToString() + " waypoints");
    outside.group.RemoveWaypoint(foreignOrder);
    SCR_EntityHelper.DeleteEntityAndChildren(foreignOrder);
    executor.Tick();
    Check(outside.phase != "outside" && outside.phase != "lost", engine + ": once the outside order is gone the squad works for Stavka again", outside.id + " phase " + outside.phase);
  }

  // Once every side is shown, or before the wall, one step every
  // STEP_SECONDS:
  // 1. the takeover of a side that never had a crew at work: what it can
  //    still show is checked, the rest is unproven;
  // 10 to 14. the membership checks (Membership);
  // 2. the Commander ends the grant (a tick reply in mode "rule");
  // 3. the seat is the game's: the squads are suspended, the groups stay;
  //    then a new grant (mode "llm"), which the waiting bridge hears of
  //    within 30 s;
  // 4. the same squads work for Stavka again; then the bridges stop;
  // 5. the seat is released: the executor stopped, the groups stay; then a
  //    new bridge whose connect the Commander refuses (400);
  // 6. that bridge stopped, gave the seat back, never accepted hq_squads,
  //    started no executor and spent nothing.
  void EndSteps(float now)
  {
    if (now < nextStep) return;
    nextStep = now + STEP_SECONDS;
    if (endStep == 1)
    {
      foreach (string engine, StavkaRuntime runtime : bridges)
      {
        if (!takenOver.Contains(engine)) Takeover(engine, runtime);
      }
      endStep = 10;
      return;
    }
    if (endStep >= 10 && endStep <= 14) { Membership(); return; }
    if (endStep == 2)
    {
      foreach (string keptEngine, int keptCount : kept)
      {
        StavkaHqSquads live = Executor(keptEngine);
        Check(live != null, keptEngine + ": the squads' executor exists when the grant ends");
        if (live) atRelease.Set(keptEngine, Squads(live));
      }
      foreach (string wireSide, StavkaFixtureTransport endWire : wires) endWire.mode = "rule";
      endStep = 3;
      return;
    }
    if (endStep == 3)
    {
      foreach (string lentEngine, int lentCount : atRelease)
      {
        StavkaHqSquads lent = Executor(lentEngine);
        StavkaRuntime waiting = bridges.Get(lentEngine);
        Check(lent && waiting.active && !waiting.hq.InControl() && lent.suspended && !lent.stopped && StavkaWaypoints(lent) == 0 && Squads(lent) == lentCount,
          lentEngine + ": the grant's end suspends the squads, removes Stavka's waypoints and keeps the groups; the bridge goes on", lentCount.ToString() + " groups");
        lentExecutors.Set(lentEngine, lent);
      }
      foreach (string grantSide, StavkaFixtureTransport grantWire : wires) grantWire.mode = "llm";
      endStep = 4;
      nextStep = now + 33;
      return;
    }
    if (endStep == 4)
    {
      foreach (string againEngine, StavkaHqSquads before : lentExecutors)
      {
        StavkaHqSquads resumed = Executor(againEngine);
        Check(resumed && resumed == before && bridges.Get(againEngine).hq.InControl() && !resumed.suspended && !resumed.stopped,
          againEngine + ": a new grant in the same match: the same squads work for Stavka again");
        if (resumed) atRelease.Set(againEngine, Squads(resumed));
      }
      foreach (string stopSide, StavkaRuntime stopping : bridges) stopping.Stop();
      endStep = 5;
      return;
    }
    if (endStep == 5)
    {
      foreach (string engineKey, StavkaRuntime bridge : bridges)
      {
        if (!atRelease.Contains(engineKey)) continue;
        StavkaHqSquads stopped = Executor(engineKey);
        if (!stopped) { Check(false, engineKey + ": the bridge's stop releases the seat, stops the squads, removes Stavka's waypoints and keeps the groups", "no executor"); continue; }
        Check(StavkaHq.ForFaction(engineKey) == null && stopped && stopped.stopped && StavkaWaypoints(stopped) == 0 && Squads(stopped) == atRelease.Get(engineKey),
          engineKey + ": the bridge's stop releases the seat, stops the squads, removes Stavka's waypoints and keeps the groups",
          Squads(stopped).ToString() + " of " + atRelease.Get(engineKey).ToString() + " groups");
      }
      refusedEngine = engines[0];
      SCR_CampaignMilitaryBaseComponent home = Home(refusedEngine);
      if (home) refusedSupplies = home.GetSupplies();
      StavkaConfig refusedSide = shared.Side(refusedEngine);
      refusedSide.hqSquads = true;
      refusedSide.epoch = 2;
      refusedWire = new StavkaFixtureTransport();
      refusedWire.connectStatus = 400;
      refused = Bridge(refusedSide, refusedWire);
      refusedAt = now;
      Check(refused != null, refusedEngine + ": a new bridge holds the released seat");
      endStep = 6;
      return;
    }
    if (endStep == 6)
    {
      // The 400 answers synchronously and stops the bridge; the seat is given
      // back on the bridge's next Update. Wait, at most 30 s, for both.
      bool settled = refused && !refused.active && StavkaHq.ForFaction(refusedEngine) == null;
      if (!settled && now - refusedAt < 30) return;
      Print("[StavkaHqSquadsSmoke] the refused bridge settled " + Math.Round(now - refusedAt).ToString() + " s after its start (settled " + settled.ToString() + ").", LogLevel.NORMAL);
      SCR_CampaignMilitaryBaseComponent again = Home(refusedEngine);
      float supplies = -1;
      if (again) supplies = again.GetSupplies();
      // No executor ran, so nothing could be recruited; supplies may only
      // have risen by themselves, never fallen.
      StavkaHqSquads latest = StavkaHqSquads.Last(refusedEngine);
      bool noNewExecutor = !StavkaHqSquads.ForFaction(refusedEngine) && (!latest || latest.stopped);
      Check(refused && refusedWire.Saw("/api/connect", "\"hq_squads\":true") && refusedWire.Count("/api/tick") == 0 && !refused.active && refused.hq && !refused.hq.SquadsAccepted()
        && StavkaHq.ForFaction(refusedEngine) == null && noNewExecutor && supplies >= refusedSupplies - 0.5,
        refusedEngine + ": a connect the Commander refuses (400) stops the bridge, gives the seat back, runs no squads and spends nothing",
        "supplies " + Math.Round(refusedSupplies).ToString() + " -> " + Math.Round(supplies).ToString());
      Finish(endWhy);
    }
  }

  static AIAgent AgentOf(IEntity entity)
  {
    if (!entity) return null;
    AIControlComponent control = AIControlComponent.Cast(entity.FindComponent(AIControlComponent));
    if (!control) return null;
    return control.GetControlAIAgent();
  }

  static int Count(SCR_AIGroup group)
  {
    if (!group) return -1;
    return group.GetAgentsCount();
  }

  // An AI group of the squad's faction that is not Stavka's, made as the
  // game makes one; the engine deletes it again once it is empty.
  SCR_AIGroup Foreign()
  {
    if (!moved || !moved.group) return null;
    Resource resource = Resource.Load(FOREIGN_GROUP);
    if (!resource || !resource.IsValid()) return null;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = movedOwner.Position(moved);
    SCR_AIGroup made = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (made) made.SetFaction(moved.group.GetFaction());
    return made;
  }

  static int Waypoints(SCR_AIGroup group)
  {
    if (!group) return -1;
    array<AIWaypoint> waypoints = {};
    group.GetWaypoints(waypoints);
    return waypoints.Count();
  }

  // Squad strength is the engine's group membership. Real membership changes,
  // made here with AIGroup.AddAgent as the game's own recruiting does, to an
  // AI group of the same faction that is not Stavka's:
  // 10. one soldier leaves: the squad counts one fewer, the soldier is not
  //     pulled back and the other group gets no Stavka order;
  // 11. the game puts that soldier back: counted again, no longer detached;
  // 12. all leave: the squad is lost, takes no task and holds no waypoint,
  //     and the other group keeps them all;
  // 13. if the engine deleted the emptied group (SCR_AIGroup deletes empty
  //     groups) the squad stays lost; if the group is still there, one put
  //     back makes the squad work again.
  // The player cases are the takeover checks above, a player who recruits a
  // soldier (StavkaHqLimitsSmoke.c) and a real client test.
  void Membership()
  {
    if (endStep == 10)
    {
      foreach (string engine, StavkaRuntime runtime : bridges)
      {
        StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
        if (!executor) continue;
        foreach (StavkaHqSquad candidate : executor.squads)
        {
          if (candidate.alive >= 2 && candidate.group && candidate.phase != "player" && candidate.phase != "lost") { moved = candidate; movedOwner = executor; break; }
        }
        if (moved) break;
      }
      if (!moved) { Unproven("squad strength follows group membership", "no squad with two live soldiers"); endStep = 2; return; }
      foreign = Foreign();
      if (!foreign) { Unproven("squad strength follows group membership", "no AI group could be made"); endStep = 2; return; }
      strength = moved.alive;
      first = moved.members[0];
      foreign.AddAgent(AgentOf(first));
      endStep = 11;
      return;
    }
    if (endStep == 11)
    {
      AIAgent firstAgent = AgentOf(first);
      Check(moved.alive == strength - 1 && moved.detached.Find(first) >= 0 && firstAgent && firstAgent.GetParentGroup() == foreign && Waypoints(foreign) == 0,
        movedOwner.faction + ": a soldier who leaves the squad's group is not counted, not pulled back and gets no Stavka order",
        moved.id + " " + strength.ToString() + " -> " + moved.alive.ToString() + ", other group " + foreign.GetAgentsCount().ToString() + " soldiers, " + Waypoints(foreign).ToString() + " waypoints");
      if (firstAgent && moved.group) moved.group.AddAgent(firstAgent);
      endStep = 12;
      return;
    }
    if (endStep == 12)
    {
      // The engine deletes the other group once it is empty.
      Check(moved.alive == strength && moved.detached.IsEmpty() && moved.phase != "lost" && (!foreign || foreign.GetAgentsCount() == 0),
        movedOwner.faction + ": a soldier the game puts back in the group is counted again",
        moved.id + " " + moved.alive.ToString() + " of " + strength.ToString() + ", " + moved.detached.Count().ToString() + " detached");
      foreign = Foreign();
      if (!foreign) { Unproven(movedOwner.faction + ": a squad whose soldiers all left its group", "no AI group could be made"); endStep = 2; return; }
      array<IEntity> rest = {};
      rest.InsertAll(moved.members);
      foreach (IEntity member : rest) foreign.AddAgent(AgentOf(member));
      endStep = 13;
      return;
    }
    if (endStep == 13)
    {
      Check(moved.phase == "lost" && moved.alive == 0 && moved.taskId.IsEmpty() && !movedOwner.HasOwnWaypoint(moved) && foreign && foreign.GetAgentsCount() == strength && Waypoints(foreign) == 0,
        movedOwner.faction + ": a squad whose soldiers all left its group is lost, takes no task and holds no waypoint; the other group keeps them",
        moved.id + " phase " + moved.phase + ", other group " + Count(foreign).ToString() + " of " + strength.ToString());
      if (moved.group) moved.group.AddAgent(AgentOf(first));
      endStep = 14;
      return;
    }
    if (!moved.group)
      Check(moved.phase == "lost" && moved.alive == 0 && moved.taskId.IsEmpty() && Count(foreign) == strength,
        movedOwner.faction + ": a squad whose emptied group the engine deleted stays lost and takes no task",
        moved.id + " phase " + moved.phase);
    else
      Check(moved.phase != "lost" && moved.alive == 1 && Count(foreign) == strength - 1 && Waypoints(foreign) == 0,
        movedOwner.faction + ": a soldier the game puts back in an emptied group makes the squad work again; the others stay where they are",
        moved.id + " phase " + moved.phase + ", " + moved.alive.ToString() + " soldiers, other group " + Count(foreign).ToString());
    endStep = 2;
  }

  StavkaHqSquads Executor(string engine)
  {
    return StavkaHqSquads.Last(engine);
  }

  void OnGameEnd(SCR_GameModeEndData endData)
  {
    ended = true;
    if (endData)
    {
      array<int> factionIds = {};
      endData.GetFactionWinnerIds(factionIds);
      foreach (int id : factionIds)
      {
        Faction faction = GetGame().GetFactionManager().GetFactionByIndex(id);
        if (faction) winner = faction.GetFactionKey();
      }
    }
  }

  // In control and before any selection: the executor exists, with no task
  // it spends nothing, a task event without a base changes nothing, and a
  // lease for a task that is not a live Establish Stavka selected is refused
  // with nothing spent; so is a Return of a squad nobody leased.
  void Idle(string side)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(side);
    Check(executor != null && executor.tasks.IsEmpty() && executor.recruits == 0 && executor.spent == 0, side + ": in control with no task the squads run and spend nothing");
    if (!executor) return;
    StavkaHqSquads.OnTaskMade(side, "smoke-no-base", null);
    Check(executor.tasks.IsEmpty() && executor.recruits == 0, side + ": a task event without a base changes nothing");
    string why;
    vector near;
    SCR_CampaignMilitaryBaseComponent home = Home(side);
    if (home) near = home.GetOwner().GetOrigin();
    string squadId = executor.Lease("smoke", near, "smoke-no-establish", why);
    Check(squadId.IsEmpty() && executor.spent == 0 && executor.squads.IsEmpty(), side + ": a lease without a live Establish task Stavka selected is refused and spends nothing", why);
    Check(!executor.Return("sq-none", "smoke"), side + ": a Return of a squad nobody leased is refused");
  }

  void Activity()
  {
    foreach (string side, StavkaFixtureTransport wire : wires)
    {
      StavkaHqSquads executor = StavkaHqSquads.Running(side);
      if (executor && !executor.tasks.IsEmpty()) hadTask.Set(side, true);
      if (wire.Saw("/api/tick", "\"activity\":{\"groups\":")) sawActivity.Set(side, true);
    }
  }

  // Every side the fixture granted is in control within CONTROL_SECONDS,
  // options or none; a side never in control is a failure, not a quiet start.
  void ControlChecks()
  {
    controlChecked = true;
    foreach (string side, StavkaRuntime bridge : bridges)
    {
      string seat = "no seat";
      if (bridge.hq) seat = bridge.hq.seat;
      Check(controlled.Contains(side), side + ": Stavka is in control of the seat within " + CONTROL_SECONDS.ToString() + " s of the grant", seat);
    }
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    if (!startupChecked) Check(false, "the smoke ran past the game mode's start");
    if (granted && !controlChecked) ControlChecks();
    if (!granted) Check(false, "the fixture granted the seats", why);
    string totals = "";
    foreach (string engine : engines)
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(engine);
      if (!executor) { totals += engine + ": no squads; "; continue; }
      executor.Capacity();
      totals += engine + ": " + executor.recruits.ToString() + " recruited (" + executor.bootstrapRecruits.ToString() + " at HQ), " + executor.spent.ToString() + " supplies spent, " + executor.captures.ToString() + " captures, " + executor.lost.ToString() + " lost; ";
      Check(executor.chargeFaults == 0, engine + ": every charge moved its base's supplies by exactly the price", executor.chargeFaults.ToString() + " faults in " + executor.recruits.ToString() + " charges");
      int ledgered;
      foreach (StavkaHqRecruit paid : executor.ledger) ledgered += paid.price;
      Check(executor.ledger.Count() == executor.recruits && ledgered == executor.spent, engine + ": the spend ledger holds every recruitment and its price", executor.ledger.Count().ToString() + " entries, " + ledgered.ToString() + " supplies");
    }
    Activity();
    Check(stageFaults.IsEmpty(), "every observed Seize stage matches the engine's seizing timer and the squads in the area", stageFaults.Count().ToString() + " mismatches: " + StavkaSnapshot.Join(stageFaults));
    foreach (string stageSide : engines)
    {
      if (!capturingSeen.Contains(stageSide)) Unproven(stageSide + ": a capturing stage with the engine's timer running for the faction", "not observed in this run");
      else Check(true, stageSide + ": a capturing stage was observed only with the engine's timer running for the faction", capturingSeen.Get(stageSide).ToString() + " observations");
    }
    foreach (string activeSide, StavkaFixtureTransport activeWire : wires)
    {
      if (!hadTask.Contains(activeSide)) Unproven(activeSide + ": a Seize task's squads activity reached the Commander", "Stavka's squads had no Seize task");
      else Check(sawActivity.Contains(activeSide), activeSide + ": a Seize task's squads activity reached the Commander in a tick");
    }
    if (until == "capture" && !Captured()) Unproven("a base taken by AI squads", "no capture before " + why);
    if (until == "victory")
    {
      if (winner.IsEmpty()) Unproven("victory", "no winner before " + why);
      else Check(true, "the game declared a winner", winner);
    }
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-squads-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"winner\":" + StavkaWire.Quote(winner) + ",\"world_seconds\":" + Math.Round(Now()).ToString()
        + ",\"totals\":" + StavkaWire.Quote(totals) + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqSquadsSmoke] DONE " + status + " (" + why + "); " + totals, LogLevel.NORMAL);
  }
}
