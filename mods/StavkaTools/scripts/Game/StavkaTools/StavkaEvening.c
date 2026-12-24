// The long run: hours of matches one after the other in one server process, as
// on a server nobody plays on, enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeEvening MINUTES   (all matches together)
//   [-stavkaSmokeEveningMatch MINUTES]           (default 120; one match)
// No network, credentials, model or players. Every bridge starts from a
// placeholder $profile:stavka.json in every match, as on a server, and talks to
// StavkaFixtureTransport, which grants after a minute. Orders a scripted
// commander: a side with the HQ seat gets its tasks (Seat), a side with direct
// squads their orders (Direct). A match ends as the game ends it, or at its
// limit with the game's own end for a time limit, and the game loads the world
// again by itself. Nothing is judged but the start of each match; what matters
// is one set of lines a minute, which README.md "A long evening" explains. The
// result is $profile:stavka-evening-smoke-result.json.
class StavkaEvening
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float POLICY_SECONDS = 10;
  static const float CENSUS_SECONDS = 60;
  static const float BASES_SECONDS = 600;
  static const int LIVE_TASKS = 2;
  // What was ordered this lately waits until nothing else is on offer.
  static const float AGAIN_SECONDS = 1200;
  // Direct squads: how many go in together, and how many stay on taken bases.
  static const int ASSAULT = 3;
  static const int GARRISONS = 4;
  // What the Commander asks of a seat nobody watches (tickRateIdleMs).
  static const int TICK_MS = 2000;

  // These outlive the worlds.
  protected static int s_iMatch;
  protected static int s_iFirstEpoch;
  protected static bool s_bDone;
  protected static bool s_bFailed;
  protected static ref array<string> s_aResults = {};
  protected static ref array<string> s_aMatches = {};

  // The game mode's own bridges, and the last order number of each.
  ref array<StavkaRuntime> bridges = {};
  ref array<int> numbers = {};
  // When each side was last ordered to a base or site: "<side> <id>".
  ref map<string, float> asked = new map<string, float>();
  // The bases direct squads were told to hold, by squad.
  ref map<string, string> garrisons = new map<string, string>();
  // Milliseconds of each frame since the last census.
  ref array<int> frames = {};
  int lastFrame;
  int minutes;
  int matchMinutes = 120;
  int minute;
  float nextPolicy;
  float nextCensus;
  float nextBases;
  float grantedAt = -1;
  bool controlChecked;
  bool capped;
  bool ended;
  // Of the minutes in which a seat of Stavka's listed no option: all, and those
  // whose tick did not say why.
  int still;
  int silent;
  // The last `hq` heard of each side.
  ref map<string, string> heard = new map<string, string>();

  static int Minutes()
  {
    string value;
    if (!System.GetCLIParam("stavkaSmokeEvening", value)) return 0;
    return value.ToInt();
  }

  static bool Requested()
  {
    return Minutes() > 0;
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  // Minutes since the server process started.
  static int Elapsed()
  {
    return System.GetTickCount() / 60000;
  }

  // Print(string) names the variable in the log; this does not.
  static void Say(string line)
  {
    PrintFormat("[StavkaEvening] %1", line, level: LogLevel.NORMAL);
  }

  void StavkaEvening(array<ref StavkaRuntime> runtimes)
  {
    s_iMatch++;
    minutes = Minutes();
    string value;
    if (System.GetCLIParam("stavkaSmokeEveningMatch", value) && value.ToInt() > 0) matchMinutes = value.ToInt();
    foreach (StavkaRuntime runtime : runtimes)
    {
      bridges.Insert(runtime);
      numbers.Insert(0);
      StavkaFixtureTransport wire = Wire(runtime);
      if (!wire) continue;
      wire.tickRateHint = TICK_MS;
      wire.reportOutcome = true;
      wire.reportEndedTasks = true;
      wire.reportFields = true;
      wire.reportNoOption = true;
    }
    nextCensus = CENSUS_SECONDS;
    Say(string.Format("match %1 starts at minute %2 of %3, bridges %4, at most %5 minutes.", s_iMatch, Elapsed(), minutes, bridges.Count(), matchMinutes));
  }

  static StavkaFixtureTransport Wire(StavkaRuntime runtime)
  {
    return StavkaFixtureTransport.Cast(runtime.transport);
  }

  static string Side(StavkaRuntime runtime)
  {
    return runtime.config.engineFaction;
  }

  void Check(bool condition, string label, string detail = "")
  {
    label = "match " + s_iMatch.ToString() + ": " + label;
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Say("PASS " + line);
    else { s_bFailed = true; Print("[StavkaEvening] FAIL " + line, LogLevel.ERROR); }
    s_aResults.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Update()
  {
    int tick = System.GetTickCount();
    if (lastFrame > 0) frames.Insert(tick - lastFrame);
    lastFrame = tick;
    if (s_bDone) return;
    float now = Now();
    if (now >= nextCensus) { nextCensus = now + CENSUS_SECONDS; Census(now); }
    if (Elapsed() >= minutes) { Finish(); return; }
    if (ended || now < SETTLE_SECONDS) return;
    foreach (StavkaRuntime told : bridges) if (told.hq) Hear(told.hq, Side(told));
    if (grantedAt < 0) { Grant(now); return; }
    if (!controlChecked && now - grantedAt > CONTROL_SECONDS) { controlChecked = true; Control(); }
    if (now >= nextBases) { nextBases = now + BASES_SECONDS; Bases(); }
    if (now > matchMinutes * 60)
    {
      capped = true;
      SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
      mode.EndGameMode(SCR_GameModeEndData.CreateSimple(EGameOverTypes.ENDREASON_TIMELIMIT));
      return;
    }
    if (now < nextPolicy) return;
    nextPolicy = now + POLICY_SECONDS;
    foreach (int i, StavkaRuntime runtime : bridges)
    {
      if (!runtime.active || !Wire(runtime)) continue;
      if (runtime.hq) Seat(i, runtime);
      else Direct(i, runtime);
    }
  }

  // Every `hq` a side sends, once: with no option it says why.
  void Hear(StavkaHq hq, string side)
  {
    if (hq.message == heard.Get(side)) return;
    heard.Set(side, hq.message);
    if (!hq.InControl() || !hq.ConstructionAccepted() || !hq.message.Contains("\"options\":[]")) return;
    still++;
    if (!hq.message.Contains("\"no_option\":")) silent++;
  }

  // Every match starts as the first did: the same bridges, in the next epoch.
  void Grant(float now)
  {
    grantedAt = now;
    // A side whose bridge did not start is missing here; the others know that
    // the profile asked for both.
    int wanted = 1;
    if (!bridges.IsEmpty() && bridges[0].config.hqDual) wanted = 2;
    string sides;
    foreach (StavkaRuntime started : bridges) sides += " " + Side(started);
    Check(bridges.Count() == wanted, "every side of the profile has its bridge", bridges.Count().ToString() + " of " + wanted.ToString() + ":" + sides);
    if (bridges.IsEmpty()) { Finish(); return; }
    if (s_iMatch == 1) s_iFirstEpoch = bridges[0].config.epoch;
    foreach (StavkaRuntime runtime : bridges)
    {
      StavkaFixtureTransport wire = Wire(runtime);
      Check(wire && runtime.active && runtime.connected && runtime.config.epoch == s_iFirstEpoch + s_iMatch - 1 && wire.Count("/api/connect") == 1,
        Side(runtime) + " is connected, once, in this match's epoch", runtime.config.epoch.ToString());
      if (wire) wire.mode = "llm";
    }
  }

  void Control()
  {
    foreach (StavkaRuntime runtime : bridges)
    {
      if (runtime.hq) Check(runtime.hq.InControl(), Side(runtime) + " is in control of its seat after the grant");
    }
  }

  bool Lately(string side, string id, float seconds)
  {
    string key = side + " " + id;
    return asked.Contains(key) && Now() - asked.Get(key) < seconds;
  }

  void Order(int i, StavkaRuntime runtime, string kind, string parameters)
  {
    numbers[i] = numbers[i] + 1;
    string id = "c" + runtime.config.epoch.ToString() + "-" + numbers[i].ToString();
    Wire(runtime).queued.Insert("{\"command_id\":" + StavkaWire.Quote(id) + ",\"type\":" + StavkaWire.Quote(kind) + ",\"params\":{" + parameters + "}}");
  }

  static vector Home(string side)
  {
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(side));
    if (!faction || !faction.GetMainBase()) return vector.Zero;
    return faction.GetMainBase().GetOwner().GetOrigin();
  }

  //------------------------------------------------------------------------------------------------
  // The scripted commander of an HQ seat: a building site as soon as one is
  // offered, and two live Seize tasks, the nearest control point first, then
  // the nearest base AI can take.
  void Seat(int i, StavkaRuntime runtime)
  {
    StavkaHq hq = runtime.hq;
    if (!hq.InControl()) return;
    string side = Side(runtime);
    StavkaHqOption best;
    StavkaHqOption again;
    foreach (StavkaHqOption site : hq.options)
    {
      if (site.kind != "establish") continue;
      if (!Lately(side, site.id, AGAIN_SECONDS)) { if (!best) best = site; }
      else if (!again) again = site;
    }
    if (!best)
    {
      int live;
      StavkaHqSquads executor = StavkaHqSquads.ForFaction(side);
      if (executor)
      {
        foreach (string taskId, StavkaHqTask task : executor.tasks) { if (task.live) live++; }
      }
      if (live >= LIVE_TASKS) return;
      vector home = Home(side);
      float nearest = float.MAX;
      foreach (StavkaHqOption option : hq.options)
      {
        SCR_CampaignMilitaryBaseComponent base = runtime.registry.bases.Get(option.targetId);
        if (option.kind != "seize" || !base || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
        float score = vector.DistanceXZ(home, base.GetOwner().GetOrigin());
        if (!base.IsControlPoint()) score += 100000;
        if (Lately(side, option.id, AGAIN_SECONDS)) score += 1000000;
        if (score < nearest) { nearest = score; best = option; }
      }
      if (!best) best = again;
    }
    if (!best) return;
    asked.Set(side + " " + best.id, Now());
    Order(i, runtime, "select_hq_task", "\"option_id\":" + StavkaWire.Quote(best.id) + ",\"revision\":" + hq.revision.ToString());
    Say("order " + side + " " + best.id + " (" + best.targetId + ")");
  }

  //------------------------------------------------------------------------------------------------
  // The scripted commander of direct squads: one squad at a time up to the
  // profile's limit, three idle ones together to the nearest base that can be
  // taken, one of them to hold it after, and a squad at half strength goes, so
  // that a fresh one comes.
  void Direct(int i, StavkaRuntime runtime)
  {
    string side = Side(runtime);
    vector home = Home(side);
    StavkaGroups registry = runtime.registry;
    array<StavkaManagedGroup> idle = {};
    int forming;
    int holding;
    foreach (string id, StavkaManagedGroup managed : registry.groups)
    {
      // The bridge keeps a defend order pending for as long as the squad holds.
      bool holds = managed.state.status == "defending";
      if (!holds && !managed.pendingCommand.IsEmpty()) { if (managed.state.status == "initializing") forming++; continue; }
      if (managed.state.current <= 0 || !registry.Commandable(managed)) continue;
      if (managed.state.current * 2 <= managed.state.maximum)
      {
        Order(i, runtime, "despawn_group", "\"group_id\":" + StavkaWire.Quote(id));
        continue;
      }
      if (holds) holding++;
      else if (managed.state.status == "idle") idle.Insert(managed);
    }
    if (forming == 0 && registry.groups.Count() < runtime.config.maxGroups && runtime.config.manpower >= StavkaGroups.SPAWN_COST)
      Order(i, runtime, "spawn_group", "\"template\":\"infantry_squad\",\"position\":" + StavkaWire.Position(home));
    // A squad that stands idle at a base of ours it was sent to stays.
    for (int s = idle.Count() - 1; s >= 0; s--)
    {
      StavkaManagedGroup squad = idle[s];
      string at = registry.BaseAt(squad.state.position);
      if (holding >= GARRISONS || at.IsEmpty() || !registry.BaseTaken(at) || Held(registry, at) || vector.DistanceXZ(home, squad.state.position) < 300) continue;
      garrisons.Set(squad.state.id, at);
      holding++;
      Order(i, runtime, "defend_group", "\"group_id\":" + StavkaWire.Quote(squad.state.id) + ",\"position\":" + StavkaWire.Position(squad.state.position) + ",\"radius\":50");
      idle.Remove(s);
    }
    if (idle.Count() < ASSAULT) return;
    string target;
    float nearest = float.MAX;
    foreach (string baseId, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      StavkaObjectiveState objective = registry.objectives.Get(baseId);
      if (!objective || objective.capturable != 1) continue;
      float score = vector.DistanceXZ(idle[0].state.position, objective.position);
      if (Lately(side, baseId, AGAIN_SECONDS)) score += 1000000;
      if (score < nearest) { nearest = score; target = baseId; }
    }
    if (target.IsEmpty()) return;
    asked.Set(side + " " + target, Now());
    foreach (StavkaManagedGroup attacker : idle)
      Order(i, runtime, "attack_group", "\"group_id\":" + StavkaWire.Quote(attacker.state.id) + ",\"destination\":" + StavkaWire.Position(registry.objectives.Get(target).position));
    Say("order " + side + " attack " + target + " with " + idle.Count().ToString() + " squads");
  }

  // Whether a squad that still exists was told to hold this base.
  bool Held(StavkaGroups registry, string baseId)
  {
    foreach (string id, string at : garrisons)
    {
      if (at == baseId && registry.groups.Contains(id)) return true;
    }
    return false;
  }

  //------------------------------------------------------------------------------------------------
  // The minute's lines.
  void Census(float now)
  {
    minute = Elapsed();
    string line = Head("server") + " t=" + Math.Round(now).ToString();
    frames.Sort();
    int count = frames.Count();
    if (count > 0)
    {
      int slow;
      foreach (int length : frames) { if (length > 50) slow++; }
      line += N("frames", count) + N("p50", frames[count / 2]) + N("p99", frames[count * 99 / 100]) + N("max", frames[count - 1]) + N("over50", slow);
    }
    frames.Clear();
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (aiWorld) line += N("ai", aiWorld.GetCurrentNumOfActiveAIs()) + "/" + aiWorld.GetLimitOfActiveAIs().ToString();
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    array<SCR_Task> tasks = {};
    if (system) system.GetTasks(tasks);
    line += N("tasks", tasks.Count());
    Say(line);
    foreach (int i, StavkaRuntime runtime : bridges)
    {
      BridgeLine(i, runtime);
      if (runtime.hq) SeatLines(runtime);
      else DirectLines(runtime);
    }
  }

  // One value of a line; an expression of the script takes few of them.
  static string N(string name, int value)
  {
    return " " + name + "=" + value.ToString();
  }

  string Head(string what)
  {
    return what + " min=" + minute.ToString() + " match=" + s_iMatch.ToString();
  }

  // The bridge itself, for either kind of side.
  void BridgeLine(int i, StavkaRuntime runtime)
  {
    StavkaGroups registry = runtime.registry;
    int bases;
    int points;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      if (StavkaHqSquads.OwnerOf(base) != Side(runtime)) continue;
      bases++;
      if (base.IsControlPoint()) points++;
    }
    int bytes;
    if (Wire(runtime)) bytes = Wire(runtime).Last("/api/tick").Length();
    string line = Head("bridge") + " side=" + Side(runtime) + " active=" + runtime.active.ToString();
    line += N("tick", runtime.tick) + N("bytes", bytes) + N("failures", runtime.failures) + N("ordered", numbers[i]);
    line += N("receipts", registry.receipts.Count()) + N("groups", registry.groups.Count()) + N("contacts", registry.contacts.Count());
    line += N("events", registry.events.Count()) + N("bases", bases) + N("points", points);
    Say(line);
  }

  static void Add(notnull map<string, int> counts, string what)
  {
    counts.Set(what, counts.Get(what) + 1);
  }

  static string Counts(notnull map<string, int> counts)
  {
    string text;
    foreach (string what, int count : counts)
    {
      if (!text.IsEmpty()) text += ",";
      text += what + ":" + count.ToString();
    }
    if (text.IsEmpty()) return "-";
    return text;
  }

  static string Place(vector at)
  {
    return Math.Round(at[0]).ToString() + "," + Math.Round(at[2]).ToString();
  }

  void SeatLines(StavkaRuntime runtime)
  {
    string side = Side(runtime);
    StavkaHq hq = runtime.hq;
    map<string, int> offers = new map<string, int>();
    foreach (StavkaHqOption option : hq.options) Add(offers, option.kind);
    string line = Head("seat") + " side=" + side + " seat=" + hq.seat + " control=" + hq.InControl().ToString();
    line += N("revision", hq.revision) + " offers=" + Counts(offers) + N("made", hq.made.Count());
    int why = hq.message.IndexOf("\"no_option\":");
    if (why >= 0) line += " " + hq.message.Substring(why, hq.message.IndexOfFrom(why, "}") + 1 - why);
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(side));
    if (faction && faction.GetMainBase()) line += N("hq", Math.Round(faction.GetMainBase().GetSupplies()));
    StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(side);
    if (construction)
    {
      int built;
      map<string, int> stages = new map<string, int>();
      foreach (StavkaHqBuild build : construction.builds)
      {
        if (build.madeBase) built++;
        if (!build.done) Add(stages, build.stage);
      }
      line += N("builds", construction.builds.Count()) + N("built", built) + " open=" + Counts(stages);
      line += " deliveries=" + StavkaHqLogistics.StavkaStages(side) + " truck=" + construction.lastReady;
      if (construction.placementDisabled) line += " placement_disabled=" + construction.disabledWhy;
    }
    Say(line);
    StavkaHqSquads executor = StavkaHqSquads.Last(side);
    if (!executor) return;
    int live;
    int manned;
    string tasks;
    foreach (string taskId, StavkaHqTask task : executor.tasks)
    {
      if (!task.live) continue;
      live++;
      int on = executor.SquadsOn(taskId);
      if (on > 0) manned++;
      tasks += string.Format(" %1:%2:%3:%4", taskId, task.state, on, task.recruits);
    }
    map<string, int> phases = new map<string, int>();
    int alive;
    string squads;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      Add(phases, squad.phase);
      alive += squad.alive;
      if (squad.alive == 0 || !squad.group) continue;
      IEntity leader = squad.group.GetLeaderEntity();
      squads += " " + squad.id + ":" + squad.phase + ":" + squad.alive.ToString();
      if (leader) squads += ":" + Place(leader.GetOrigin());
      if (!squad.taskId.IsEmpty()) squads += ":" + squad.taskId;
    }
    line = Head("squads") + " side=" + side + N("tasks", live) + "/" + executor.tasks.Count().ToString() + N("manned", manned);
    line += N("squads", executor.squads.Count()) + N("alive", alive) + " phases=" + Counts(phases);
    line += N("recruits", executor.recruits) + N("lost", executor.lost) + N("reached", executor.reached) + N("captures", executor.captures);
    line += N("refused", executor.refusedRes) + "/" + executor.refusedCap.ToString() + N("spawn_fail", executor.spawnFail);
    line += N("drops", executor.wpDrop) + N("orders", executor.orders) + N("spent", executor.spent);
    line += N("charge_faults", executor.chargeFaults) + " stopped=" + executor.stopped.ToString();
    Say(line);
    if (!tasks.IsEmpty()) Say(Head("task") + " side=" + side + tasks);
    if (!squads.IsEmpty()) Say(Head("squad") + " side=" + side + squads);
  }

  void DirectLines(StavkaRuntime runtime)
  {
    map<string, int> phases = new map<string, int>();
    int alive;
    string squads;
    foreach (string id, StavkaManagedGroup managed : runtime.registry.groups)
    {
      Add(phases, managed.state.status);
      alive += managed.state.current;
      squads += string.Format(" %1:%2:%3:%4", id, managed.state.status, managed.state.current, Place(managed.state.position));
      if (!managed.targetBase.IsEmpty()) squads += ":" + managed.targetBase;
    }
    string line = Head("squads") + " side=" + Side(runtime) + N("squads", runtime.registry.groups.Count()) + N("alive", alive);
    line += " phases=" + Counts(phases) + N("manpower", runtime.config.manpower) + N("drops", runtime.registry.drops);
    Say(line);
    if (!squads.IsEmpty()) Say(Head("squad") + " side=" + Side(runtime) + squads);
  }

  // Every base: who holds it, and whether AI alone could take it.
  void Bases()
  {
    minute = Elapsed();
    if (bridges.IsEmpty()) return;
    string line;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridges[0].registry.bases)
    {
      string kind = "base";
      if (base.IsHQ()) kind = "hq";
      else if (base.IsControlPoint()) kind = "point";
      line += string.Format(" %1:%2:%3:%4:%5", id, StavkaHqSquads.OwnerOf(base), kind, StavkaHqSquads.CaptureVerdict(base), Math.Round(base.GetSupplies()));
      if (line.Length() < 700) continue;
      Say(Head("bases") + line);
      line = "";
    }
    if (!line.IsEmpty()) Say(Head("bases") + line);
  }

  //------------------------------------------------------------------------------------------------
  // The game ended the match; its world still runs until the game loads the
  // next. The bridges have their end already (SCR_BaseGameMode.OnGameModeEnd).
  void Ended(SCR_GameModeEndData endData)
  {
    if (ended) return;
    ended = true;
    string how = "the game's own end";
    if (capped) how = "the run's limit";
    string winner;
    if (!bridges.IsEmpty()) StavkaRuntime.Outcome(endData, bridges[0].config, winner);
    Census(Now());
    Bases();
    Close(how, winner);
  }

  void Close(string how, string winner)
  {
    int length = Math.Round(Now() / 60);
    if (still > 0) Check(silent == 0, "a seat without an option says why", still.ToString() + " different reports without one, " + silent.ToString() + " of them silent");
    Say(string.Format("match %1 ends after %2 minutes, %3: %4", s_iMatch, length, how, winner));
    s_aMatches.Insert(string.Format("{\"match\":%1,\"minutes\":%2,\"end\":%3,\"outcome\":%4}", s_iMatch, length, StavkaWire.Quote(how), StavkaWire.Quote(winner)));
  }

  void Finish()
  {
    s_bDone = true;
    if (!ended)
    {
      Bases();
      foreach (StavkaRuntime runtime : bridges) Check(runtime.active, Side(runtime) + "'s bridge still runs at the end");
      Close("the run is over", "-");
    }
    string status = "passed";
    if (s_bFailed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-evening-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"matches\":" + StavkaSnapshot.Join(s_aMatches) + ",\"assertions\":" + StavkaSnapshot.Join(s_aResults) + "}");
      file.Close();
    }
    Say("DONE " + status + " " + s_iMatch.ToString() + " matches.");
  }
}

modded class StavkaHqLogistics
{
  // How many of a side's deliveries are in each stage, the finished included.
  static string StavkaStages(string faction)
  {
    map<string, int> stages = new map<string, int>();
    if (s_Instance)
    {
      foreach (string key, StavkaHqDelivery delivery : s_Instance.m_Deliveries) { if (delivery.faction == faction) StavkaEvening.Add(stages, delivery.stage); }
    }
    return StavkaEvening.Counts(stages);
  }
}
