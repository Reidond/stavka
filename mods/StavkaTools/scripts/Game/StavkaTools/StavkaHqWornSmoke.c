// The run of what the HQ seat does about squads that cannot do their task any more
// (StavkaHqSquads.c), enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqWorn 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about five minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. The run makes one Seize task with the game's
// own call and keeps the HQ's supplies full; the seat's own code recruits two squads
// for it. Then
//   worn      all but one soldier of each are killed: another squad must be
//             recruited for the task;
//   given up  with two whole squads on the task one gives up on it, as after its
//             last failed try (SIMULATED: the seat's own call for that, at once):
//             another must be recruited while that one may not try again;
//   garrison  the side takes the base (SIMULATED: the game's owner change) while
//             the squads are still far away, so one of them holds it from there,
//             and its walk fails (SIMULATED: the game's own calls for it): it must
//             have its order again within a minute.
// The result is $profile:stavka-hq-worn-smoke-result.json.
class StavkaHqWornSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float WALL_SECONDS = 12 * 60;
  static const float SQUADS_SECONDS = 90;
  // A recruitment comes within 15 s of the last.
  static const float RECRUIT_SECONDS = 40;
  static const float AGAIN_SECONDS = 70;
  // Far enough that nobody gets there during the run.
  static const float FAR_ENOUGH = 1200;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  SCR_CampaignMilitaryBaseComponent home;
  SCR_CampaignMilitaryBaseComponent target;
  string engine = "US";
  ref array<string> results = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | squads | worn | whole | given up | garrison | again
  string phase = "settle";
  float phaseAt;
  string taskId;
  int paid;
  StavkaHqSquad squad;
  float since;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqWorn", value) && value == "1";
  }

  void StavkaHqWornSmoke()
  {
    string wanted;
    if (System.GetCLIParam("stavkaSmokeHqFaction", wanted) && wanted == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = false;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-worn-smoke";
    shared.missionId = "everon-hq-worn-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqWornSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqWornSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    paid = executor.recruits;
    Print("[StavkaHqWornSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ";" + Squads(), LogLevel.NORMAL);
  }

  string Squads()
  {
    string line;
    foreach (StavkaHqSquad each : executor.squads) if (each.phase != "lost") line += StavkaHqBuilderSmoke.Say(each);
    return line;
  }

  // The base nearest to the HQ, but far enough, that AI alone can take.
  bool Pick()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent own : bases) if (own.IsHQ() && StavkaHqSquads.OwnerOf(own) == engine) home = own;
    if (!home) return false;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base.IsHQ() || StavkaHqSquads.OwnerOf(base) == engine || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      float distance = StavkaHqBuilderSmoke.Distance(base, home);
      if (distance < FAR_ENOUGH) continue;
      if (!target || distance < StavkaHqBuilderSmoke.Distance(target, home)) target = base;
    }
    return target != null;
  }

  // A live Seize task of the side on the base, by the game's own call, handed
  // to the squads as a selection's is. The task id, or "".
  string MakeTask(StavkaHq hq, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, base, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string made = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, base.GetCallsign());
    if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(made, false), own, base)) return "";
    StavkaHq.GetOnTaskMade().Invoke(engine, made, base);
    return made;
  }

  // The whole squads on their way to the task, and the last of them.
  int Whole()
  {
    int count;
    foreach (StavkaHqSquad each : executor.squads)
    {
      if (each.phase != "moving" || each.taskId != taskId || each.alive != StavkaHqSquads.SQUAD_SOLDIERS) continue;
      count++;
      squad = each;
    }
    return count;
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (!bridge || !bridge.hq) { Finish("no seat"); return; }
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", "phase " + phase); Finish("wall"); return; }
    StavkaHq hq = bridge.hq;
    float waited = now - phaseAt;
    string after = "after " + Math.Round(waited).ToString() + " s;";
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      wire.mode = "llm";
      phase = "control";
      phaseAt = now;
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (waited > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      executor = StavkaHqSquads.ForFaction(engine);
      if (Pick()) taskId = MakeTask(hq, target);
      if (!Check(!taskId.IsEmpty(), "the side has one live Seize task", StavkaHqSquads.BaseLabel(target))) { Finish("no task"); return; }
      Enter("squads", now);
      return;
    }
    home.SetSupplies(home.GetSuppliesMax());
    if (phase == "squads" || phase == "whole")
    {
      if (Whole() < StavkaHqSquads.SQUADS_PER_TASK)
      {
        if (waited > SQUADS_SECONDS) { Check(false, "the seat recruits two squads for the task", Squads()); Finish("no squads"); }
        return;
      }
      if (phase == "squads")
      {
        foreach (StavkaHqSquad each : executor.squads) StavkaHqBuilderSmoke.Leave(each, 1);
        Enter("worn", now);
        return;
      }
      // Its last try, wherever it is.
      squad.dropped = true;
      squad.tries = StavkaHqSquads.DROP_TRIES;
      squad.closest = 0;
      executor.Lost(squad, now);
      Enter("given up", now);
      return;
    }
    if (phase == "worn")
    {
      if (executor.recruits == paid && waited < RECRUIT_SECONDS) return;
      Check(executor.recruits > paid, "worn: with one soldier left in each of its two squads a task gets another squad", after + Squads());
      // From here the same for every version: two whole squads.
      foreach (StavkaHqSquad last : executor.squads) if (last.alive < StavkaHqSquads.SQUAD_SOLDIERS) StavkaHqBuilderSmoke.Leave(last, 0);
      executor.LiveTask(taskId).recruits = 0;
      executor.LiveTask(taskId).restUntil = 0;
      Enter("whole", now);
      return;
    }
    if (phase == "given up")
    {
      if (executor.recruits == paid && waited < RECRUIT_SECONDS) return;
      Check(executor.recruits > paid && now < squad.bannedUntil && squad.bannedTask == taskId, "given up: the task gets another squad while the one that gave up may not try again", after + Squads());
      target.SetFaction(hq.OwnFaction());
      Enter("garrison", now);
      return;
    }
    if (phase == "garrison")
    {
      if (waited < 3) return;
      squad = executor.Holder(target);
      if (!Check(squad && squad.taskId.IsEmpty() && squad.waypoint != null, "garrison: a squad far away holds the base its side took", Squads())) { Finish("no garrison"); return; }
      since = squad.heldSince;
      SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(squad.group.FindComponent(SCR_AIGroupUtilityComponent));
      utility.OnMoveFailed(EMoveError.STUCK, null, true, squad.waypoint.GetOrigin());
      squad.group.CompleteWaypoint(squad.waypoint);
      Enter("again", now);
      return;
    }
    bool ordered = waited >= 3 && executor.HasOwnWaypoint(squad);
    if (!ordered && waited < AGAIN_SECONDS) return;
    Check(ordered && squad.phase == "holding" && squad.target == target && squad.heldSince == since, "garrison: it has the order again after its walk failed, and has held the base as long as before",
      after + " " + Math.Round(vector.DistanceXZ(executor.Position(squad), target.GetOwner().GetOrigin())).ToString() + " m from it;" + Squads());
    Finish("complete");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-worn-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqWornSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
