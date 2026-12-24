// The commander role taken while an Establish task is open, then given back,
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqHandback 1
//   [-stavkaSmokeHqFaction US|USSR]            (default US)
//   [-stavkaSmokeHqHandbackCase drive|layout|hops]  (default: drive, then layout)
//   [-stavkaSmokeHqHandbackBy outage|visit]    (default: a player takes the role)
//   [-stavkaSmokeHqHandbackHold N]             (a player's hold in seconds, default 25; hops: 20)
//   [-stavkaSmokeHqHandbackLent N]             (outage: seconds lent, default 25)
//   [-stavkaSmokeMinutes N]                    (default 40; the wall on world time)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// The takeovers are SIMULATED: SetFactionCommander with an id no player has,
// as the squads and provider runs do it. The run with a real player is
// StavkaHqPlayerSmoke.c. Everything else is the production path behind the
// acceptance transport: the seat, the truck, the lease, the charge, the work.
//
//   drive   the role is taken while the crewed truck is on its way and nothing
//           is placed. Before it is given back a soldier is put on the task as
//           its assignee (simulated, the game's own list): the task must be
//           left alone. Once the assignee is off it, the same squad must go on
//           with the same task: the player only visited the role. After a hold
//           longer than 300 s (VISIT_SECONDS) the task must be
//           cancelled instead, and an Establish option be offered again.
//   layout  the role is taken with a paid layout partly built. Once it is
//           back, the same layout must be worked on again and be built, with
//           the one charge it had.
//   hops    from 100 s after the task was made, the role is taken for 20 s of
//           every 120, until the base is built. The task Stavka made must be
//           the one that is built, and of each visit the Commander must hear
//           the seat taken and given back and nothing else.
// With `outage` the seat is not taken but lent: the fixture answers `degraded`
// (SIMULATED: a Commander without a model) and then `llm` again; nobody is
// assigned to the task. Lent for less than 300 s, the same squad goes on with the
// same task. With `visit` a player takes the role while
// it is lent, and gives it back before the Commander has its model again: the
// squad's lease must end at once.
// In both, nothing Stavka does may change while the role is held, and the
// truck's box may only ever lose the one catalog price. Only in the drive case
// the crew must leave the truck, as its last and only order: whoever commands
// now may need it. Lent for less than 300 s, the crew stays in it. A delivery that fails
// before anything is placed is followed by another site; a case that never came
// up by the wall ends UNPROVEN.
//
// The result is $profile:stavka-hq-handback-smoke-result.json.
class StavkaHqHandbackSmoke
{
  static const int FAKE_PLAYER_ID = 4245;
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float OPTION_SECONDS = 120;
  static const float TASK_SECONDS = 30;
  static const float DRIVE_SECONDS = 20 * 60;
  static const float PAID_SECONDS = 10 * 60;
  static const float BUILT_SECONDS = 25 * 60;
  static const float HOLD_SECONDS = 25;
  // The crew has left the truck this long after the hold at the latest.
  static const float LEFT_SECONDS = 60;
  // Lent for less than this, a delivery or a build goes on afterwards.
  static const float LENT_SECONDS = 300;
  // A player who held the role no longer than this only visited it
  // (StavkaHqConstruction.VISIT_SECONDS).
  static const float VISIT_SECONDS = 300;
  static const float ASSIGNED_SECONDS = 15;
  // How long Stavka has to work on the task again or offer another one.
  static const float AGAIN_SECONDS = 180;
  // The truck is on its way once it covered this much.
  static const float UNDER_WAY = 20;
  static const float HOP_HOLD = 20;
  static const float HOP_PERIOD = 120;
  // What a visit made the Commander hear is read this long after it.
  static const float HEARD_SECONDS = 10;
  static const int CATALOG = 500;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  bool wantDrive = true;
  bool wantLayout = true;
  bool outage;
  bool visit;
  float hold = HOLD_SECONDS;
  float lentAt;
  string crew;
  string visitFault;
  bool wentOn;
  float takenAt;
  // hops: the next visit, the visits so far, and what they left to say.
  bool hopping;
  float hopAt = -1;
  bool roleHeld;
  int hops;
  float returnedAt = -1;
  int revisionAt;
  float goneAt = -1;
  string heard;
  bool hopsBuilt;
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float wall = 40 * 60;
  float startedAt = -1;
  float lastStep;
  // settle | control | option | task | drive | site | lending | held | assigned | again | built
  string phase = "settle";
  float phaseAt;
  int selections;
  string taskId;
  vector truckFrom;
  bool truckSeen;

  // The takeover under way: "drive" or "layout", and what held at it.
  string which;
  // A tick said that Stavka cancelled the task, and why.
  bool endTold;
  ref StavkaHqPlayerCounters before;
  IEntity truck;
  float box = -1;
  float valueAt = -1;
  float required = -1;
  IEntity layout;
  string holdFault;
  SCR_AIGroup riders;
  float onFootAt;
  float backAt;
  ref SCR_TaskExecutor assignee;
  string assignedFault;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqHandback", value) && value == "1";
  }

  void StavkaHqHandbackSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    string named;
    if (System.GetCLIParam("stavkaSmokeHqHandbackCase", named))
    {
      hopping = named == "hops";
      wantDrive = named != "layout" && !hopping;
      wantLayout = named != "drive" && !hopping;
    }
    string by;
    if (System.GetCLIParam("stavkaSmokeHqHandbackBy", by)) visit = by == "visit";
    outage = by == "outage" || visit;
    string lent;
    if (outage && System.GetCLIParam("stavkaSmokeHqHandbackLent", lent) && lent.ToInt() > 0) hold = lent.ToInt();
    if (hopping) hold = HOP_HOLD;
    if (!outage && System.GetCLIParam("stavkaSmokeHqHandbackHold", lent) && lent.ToInt() > 0) hold = lent.ToInt();
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-handback-smoke";
    shared.missionId = "everon-hq-handback-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    config.hqConstruction = true;
    wire = new StavkaFixtureTransport();
    wire.reportEndedTasks = true;
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
    Log("faction " + engine + ", drive " + wantDrive.ToString() + ", layout " + wantLayout.ToString() + ", wall " + wall.ToString() + " s; the takeovers are simulated.");
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqHandbackSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqHandbackSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqHandbackSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Log(string line)
  {
    Print("[StavkaHqHandbackSmoke] " + Math.Round(Now()).ToString() + " s: " + line, LogLevel.NORMAL);
  }

  static float Now()
  {
    return StavkaHqSquads.Now();
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Log("phase " + next + ".");
  }

  bool Late(float now, float limit, string label, string detail = "")
  {
    if (now - phaseAt <= limit) return false;
    Check(false, label, "not within " + limit.ToString() + " s; " + detail);
    Finish(phase + " timed out");
    return true;
  }

  // ---------------------------------------------------------------- the world

  static StavkaHqOption Establish(StavkaHq hq)
  {
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "establish") return option;
    }
    return null;
  }

  StavkaHqBuild Build()
  {
    return StavkaHqConstructionChecks.Build(engine, taskId);
  }

  bool TaskLive()
  {
    return StavkaHqConstruction.Live(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
  }

  // The squad leased for the task, or null.
  StavkaHqSquad Leased()
  {
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    if (!executor) return null;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.phase == "leased" && squad.leaseTask == taskId && squad.alive > 0) return squad;
    }
    return null;
  }

  // The task is worked on by a squad Stavka holds for it: "" or what is seen.
  string AtWork()
  {
    StavkaHqBuild build = Build();
    if (!build || build.done || !TaskLive()) return "";
    StavkaHqSquad squad = Leased();
    if (!squad) return "";
    return squad.id + " leased to " + squad.lessee + " for " + taskId;
  }

  void SetCommander(int playerId)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    SCR_CampaignFaction faction = bridge.hq.OwnFaction();
    if (handler && faction) handler.SetFactionCommander(faction, playerId);
    Log("SIMULATED: the " + engine + " commander is set to #" + playerId.ToString() + ".");
  }

  // ---------------------------------------------------------------- the takeover

  void Take(string name, IEntity vehicle, float now)
  {
    wentOn = false;
    visitFault = "";
    which = name;
    truck = vehicle;
    crew = "";
    riders = null;
    onFootAt = -1;
    if (Leased()) { crew = Leased().id; riders = Leased().group; }
    if (outage)
    {
      lentAt = now;
      wire.mode = "degraded";
      Log("SIMULATED: the Commander has no model (mode degraded).");
      Enter("lending", now);
      return;
    }
    Read();
    takenAt = now;
    SetCommander(FAKE_PLAYER_ID);
    Enter("held", now);
  }

  // The next reply lends the seat; the squads and construction see it at their
  // next one-second step, and from then on nothing may change.
  void Lending(StavkaHq hq, float now)
  {
    if (!hq.yielded)
    {
      lentAt = now;
      Late(now, CONTROL_SECONDS, "a tick reply in mode degraded lends the seat to the game");
      return;
    }
    if (now - lentAt < 2) return;
    Read();
    Enter("held", now);
  }

  // What holds from here on.
  void Read()
  {
    box = StavkaHqConstruction.Supplies(truck);
    before = StavkaHqPlayerCounters.Read(engine);
    valueAt = StavkaHqConstructionChecks.BuildValue(engine, taskId);
    layout = null;
    if (Build()) layout = Build().composition;
    holdFault = "";
    assignedFault = "";
    Log(which + ": the role is taken with " + taskId + " open: box " + Math.Round(box).ToString() + ", build " + Math.Round(valueAt).ToString() + "/" + Math.Round(required).ToString() + "; " + before.Text() + ".");
  }

  // What changed since the takeover that only Stavka could have done, or "".
  string Changed()
  {
    string changed = before.Changed(StavkaHqPlayerCounters.Read(engine));
    if (!changed.IsEmpty()) return changed;
    if (!TaskLive()) return taskId + " is no longer live";
    if (Math.AbsFloat(StavkaHqConstruction.Supplies(truck) - box) > 0.5) return "the truck's box went " + box.ToString() + " -> " + StavkaHqConstruction.Supplies(truck).ToString();
    if (Math.AbsFloat(StavkaHqConstructionChecks.BuildValue(engine, taskId) - valueAt) > 0.001) return "the build value went " + valueAt.ToString() + " -> " + StavkaHqConstructionChecks.BuildValue(engine, taskId).ToString();
    return "";
  }

  void Held(StavkaHq hq, float now)
  {
    string changed = Changed();
    if (holdFault.IsEmpty() && !changed.IsEmpty()) holdFault = changed;
    if (visit && now - phaseAt >= 5 && now - phaseAt < 6) SetCommander(FAKE_PLAYER_ID);
    if (visit && now - phaseAt >= 8 && visitFault.IsEmpty() && Leased()) visitFault = Leased().id + " is still leased to " + Leased().lessee + " after " + Math.Round(now - phaseAt - 5).ToString() + " s";
    if (visit && now - phaseAt >= hold - 5 && now - phaseAt < hold - 4) SetCommander(SCR_Faction.AI_COMMANDER_ID);
    bool ends = !outage || visit || hold > LENT_SECONDS;
    bool riding = riders && StavkaHqSquads.Riding(riders) != null;
    if (riding) onFootAt = -1;
    else if (onFootAt < 0) onFootAt = now;
    if (now - phaseAt < hold) return;
    int told = StavkaHqPlayerCounters.Read(engine).lastOrders - before.lastOrders;
    if (which == "drive" && ends)
    {
      if (riding && now - phaseAt < hold + LEFT_SECONDS) return;
      Check(!riding && told == 1, "drive: the crew leaves the truck to whoever commands now, as its last order", told.ToString() + " get-out order(s), riding " + riding.ToString() + ", on foot " + Math.Round(onFootAt - phaseAt).ToString() + " s after the takeover");
    }
    else Check(told == 0, which + ": the crew is not told to leave the truck", told.ToString() + " get-out order(s)");
    if (visit) Check(visitFault.IsEmpty() && !crew.IsEmpty(), which + ": a player who takes the role while it is lent ends the lease at once", crew + visitFault);
    if (outage)
    {
      Check(hq.yielded && !hq.InControl() && !Establish(hq), which + ": the seat is lent to the game and no Establish option is listed", "seat " + hq.seat);
      Check(holdFault.IsEmpty(), which + ": while the seat is lent Stavka does nothing: no order, recruitment, build, charge or work", holdFault);
      wire.mode = "llm";
      backAt = now;
      Log("SIMULATED: the Commander has its model back (mode llm).");
      Enter("again", now);
      return;
    }
    Check(hq.seat == "player" && !Establish(hq), which + ": the seat is the player's and no Establish option is listed", "seat " + hq.seat);
    Check(holdFault.IsEmpty(), which + ": while the role is held Stavka does nothing: no order, recruitment, build, charge or work", holdFault);
    string stopped = StavkaHqConstructionChecks.Takeover(engine, taskId);
    if (stopped.IsEmpty()) stopped = StavkaHqConstructionChecks.Reported(engine, taskId);
    Check(stopped.IsEmpty(), which + ": the task stays with the game, reported read only", stopped);
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    IEntity soldier = Soldier();
    if (which == "drive" && task && soldier)
    {
      assignee = SCR_TaskExecutor.FromEntity(soldier);
      task.AddTaskAssignee(assignee, false);
      Log("SIMULATED: a soldier is an assignee of " + taskId + " (" + task.GetTaskAssigneeCount().ToString() + " in all).");
    }
    SetCommander(SCR_Faction.AI_COMMANDER_ID);
    backAt = now;
    if (assignee && task.GetTaskAssigneeCount() == 1) { Enter("assigned", now); return; }
    if (which == "drive") Unproven("drive: a task someone was assigned is left alone", "no assignee could be added");
    Enter("again", now);
  }

  IEntity Soldier()
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (!executor) return null;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      foreach (IEntity member : squad.members)
      {
        if (StavkaHqSquads.Alive(member)) return member;
      }
    }
    return null;
  }

  void Assigned(StavkaHq hq, float now)
  {
    StavkaHqBuild build = Build();
    if (assignedFault.IsEmpty())
    {
      if (!TaskLive()) assignedFault = taskId + " is no longer live";
      else if (!build.done) assignedFault = "Stavka works on " + taskId + " again";
      else if (Math.AbsFloat(StavkaHqConstruction.Supplies(truck) - box) > 0.5) assignedFault = "the truck's box changed";
    }
    if (now - phaseAt < ASSIGNED_SECONDS) return;
    Check(hq.InControl() && assignedFault.IsEmpty(), which + ": the role is back, and a task someone was assigned is left alone", assignedFault);
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (task) task.RemoveTaskAssignee(assignee, false);
    assignee = null;
    Log("SIMULATED: the assignee is off " + taskId + ".");
    Enter("again", now);
  }

  void Again(StavkaHq hq, float now)
  {
    string label = which + ": after the role came back Stavka works on the task again or is offered another Establish option";
    StavkaHqOption option = Establish(hq);
    string work = AtWork();
    string reason = "no HQ layout of Stavka's stands";
    // The delivery went on through the loan and ended when that got too long.
    if (outage && !visit && hold >= LENT_SECONDS) reason = "the delivery ended while the commander seat was not Stavka's";
    if (wire.Saw("/api/tick", "\"outcome\":\"cancelled\",\"reason\":\"Stavka cancelled it: " + reason + "\"}")) endTold = true;
    bool settled = hq.InControl() && (now - phaseAt >= 10 || !TaskLive());
    if (outage && !settled) { Late(now, AGAIN_SECONDS, label, "the seat is not Stavka's again"); return; }
    // Four soldiers finish a layout in seconds: it may be built by now.
    StavkaHqBuild finished = Build();
    if (which == "layout" && finished && finished.doneWhy == "placed_built")
    {
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + taskId + " is built");
      Check(finished.composition == layout && finished.charges == 1, "layout: it is the same layout, with its one charge", finished.charges.ToString() + " charge(s), " + finished.charged.ToString());
      Enter("built", now);
      return;
    }
    if (outage && !visit && hold < LENT_SECONDS && !wentOn)
    {
      wentOn = true;
      Check(!crew.IsEmpty() && work.StartsWith(crew + " "), which + ": after " + hold.ToString() + " s lent the same squad goes on with the same task", "was " + crew + " for " + taskId + "; now: " + work);
    }
    // A player's hold with nothing placed, once nobody is assigned to the task.
    if (!outage && which == "drive" && !wentOn && (!work.IsEmpty() || !TaskLive()))
    {
      wentOn = true;
      string held = Math.Round(phaseAt - takenAt).ToString() + " s";
      if (phaseAt - takenAt < VISIT_SECONDS) Check(!crew.IsEmpty() && work.StartsWith(crew + " "), "drive: after a visit of " + held + " the same squad goes on with the same task", "was " + crew + " for " + taskId + "; now: " + work);
      else Check(work.IsEmpty(), "drive: after " + held + ", longer than a visit, the task is cancelled", work);
    }
    if (option && !TaskLive() && hq.InControl())
    {
      // The tick that says so follows the end.
      if (which == "drive" && !endTold && now - phaseAt < TASK_SECONDS) return;
      if (which == "drive") Check(endTold, "drive: the Commander is told that Stavka cancelled the task, and why");
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + taskId + " ended " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + ", offered " + option.id);
      Check(Math.AbsFloat(StavkaHqConstruction.Supplies(truck) - box) < 0.5, which + ": the truck still holds what it had", box.ToString() + " -> " + StavkaHqConstruction.Supplies(truck).ToString());
      if (which == "layout")
      {
        Check(false, "layout: the paid layout is worked on again", "its task ended instead");
        Finish("the paid layout was given up");
        return;
      }
      string old = taskId;
      Select(hq, option);
      Log("the old task was " + old + "; the next one is selected.");
      Enter("task", now);
      return;
    }
    if (!work.IsEmpty() && which == "drive")
    {
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + work);
      Enter("drive", now);
      return;
    }
    if (!work.IsEmpty() && StavkaHqConstructionChecks.BuildValue(engine, taskId) > valueAt)
    {
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + work + ", build " + valueAt.ToString() + " -> " + StavkaHqConstructionChecks.BuildValue(engine, taskId).ToString());
      StavkaHqBuild build = Build();
      Check(build.composition == layout && build.charges == 1, "layout: it is the same layout, with its one charge", build.charges.ToString() + " charge(s), " + build.charged.ToString());
      Enter("built", now);
      return;
    }
    string state = "ended";
    if (TaskLive()) state = "live";
    Late(now, AGAIN_SECONDS, label, taskId + " is " + state + ", at work: " + work + ", options " + hq.options.Count().ToString() + ", none of them Establish");
  }

  // ---------------------------------------------------------------- the run

  void Select(StavkaHq hq, StavkaHqOption option)
  {
    selections++;
    wire.Queue("hq-handback-smoke-" + selections.ToString(), option.id, hq.revision);
    truckSeen = false;
    taskId = "";
    Log("the fixture selects " + option.id + " at r" + hq.revision.ToString() + ".");
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - startedAt > wall) { Finish("wall " + wall.ToString() + " s"); return; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (!bridge || !bridge.hq || !bridge.active) { Check(false, "the bridge keeps running"); Finish("the bridge stopped"); return; }
    StavkaHq hq = bridge.hq;
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      Check(hq.SquadsAccepted() && hq.ConstructionAccepted(), "the connect declared squads and construction and was accepted");
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (hq.InControl()) Enter("option", now);
      else Late(now, CONTROL_SECONDS, "a tick reply in mode llm puts Stavka in control of the seat");
      return;
    }
    if (phase == "option")
    {
      StavkaHqOption option = Establish(hq);
      if (!option && selections == 0) { Late(now, OPTION_SECONDS, "an Establish option appears"); return; }
      if (!option)
      {
        if (now - phaseAt > StavkaHqConstruction.BACKOFF_SECONDS + OPTION_SECONDS) Finish("no Establish option after a failed delivery");
        return;
      }
      Select(hq, option);
      Enter("task", now);
      return;
    }
    if (phase == "lending") { Lending(hq, now); return; }
    if (phase == "held") { Held(hq, now); return; }
    if (phase == "assigned") { Assigned(hq, now); return; }
    if (phase == "again") { Again(hq, now); return; }
    if (phase == "task")
    {
      StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
      if (live)
      {
        foreach (StavkaHqBuild candidate : live.builds)
        {
          if (!candidate.done) taskId = candidate.taskId;
        }
      }
      if (taskId.IsEmpty()) { Late(now, TASK_SECONDS, "the selection makes the game's Establish task"); return; }
      Log("the task is " + taskId + ".");
      Enter("drive", now);
      return;
    }
    StavkaHqBuild build = Build();
    if (!build) { Check(false, "construction keeps the build " + taskId); Finish("build gone"); return; }
    if (hopping) { Hops(hq, build, now); return; }
    if (build.done && !build.placeAttempted && build.doneWhy == "cancelled" && !TaskLive())
    {
      // The delivery failed before anything was placed (a truck that got
      // stuck, say): not what this run is about, so another site is asked for.
      Log("the delivery for " + taskId + " failed (" + build.doneDetail + "); another Establish option is waited for.");
      Enter("option", now);
      return;
    }
    if (build.done && phase != "built")
    {
      Check(false, taskId + " stays open until it is built", "phase " + phase + ": " + build.doneWhy + " (" + build.doneDetail + ")");
      Finish("the build ended early");
      return;
    }
    string second = StavkaHqConstructionChecks.NoSecondEstablish(engine);
    if (!second.IsEmpty()) { Check(false, "never two live Establish tasks", second); Finish("two tasks"); return; }
    if (phase == "drive") { Drive(build, now); return; }
    if (phase == "site") { Site(build, now); return; }
    Built(build, now);
  }

  void Hops(StavkaHq hq, StavkaHqBuild build, float now)
  {
    if (hopAt < 0) hopAt = now + HOP_PERIOD - HOP_HOLD;
    if (roleHeld)
    {
      if (now < hopAt + hold) return;
      string changed = before.Changed(StavkaHqPlayerCounters.Read(engine));
      if (!changed.IsEmpty()) heard += "visit " + hops.ToString() + ": while the role was held, " + changed + "; ";
      SetCommander(SCR_Faction.AI_COMMANDER_ID);
      roleHeld = false;
      returnedAt = now;
      hopAt += HOP_PERIOD;
      return;
    }
    if (returnedAt >= 0 && now - returnedAt >= HEARD_SECONDS)
    {
      returnedAt = -1;
      int moved = hq.revision - revisionAt;
      int recruited = StavkaHqPlayerCounters.Read(engine).recruits - before.recruits;
      Log("visit " + hops.ToString() + ": the revision moved by " + moved.ToString() + ", " + recruited.ToString() + " squad(s) recruited; " + taskId + " " + build.stage + ", at work: " + AtWork() + ".");
      if (moved != 2) heard += "visit " + hops.ToString() + " moved the revision by " + moved.ToString() + "; ";
      if (recruited != 0) heard += "visit " + hops.ToString() + " cost " + recruited.ToString() + " recruitment(s); ";
    }
    if (build.doneWhy == "placed_built")
    {
      hopsBuilt = true;
      if (hops == 0) Unproven("hops: a visit while the base is being built", "it was built before the first one");
      Check(true, "hops: the task Stavka made is built through the visits", taskId + " after " + hops.ToString() + " visit(s), " + Math.Round(now - startedAt).ToString() + " s into the run");
      Check(heard.IsEmpty(), "hops: of each visit the Commander hears the seat taken and given back, and nothing else", hops.ToString() + " visit(s); " + heard);
      Check(!wire.Saw("/api/tick", "\"outcome\":\"cancelled\""), "hops: no task was reported cancelled");
      string why = StavkaHqConstructionChecks.Built(engine, taskId);
      Check(why.IsEmpty(), "hops: the game made the base", why + " " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId));
      string paid = StavkaHqConstructionChecks.Paid(engine, taskId, CATALOG);
      Check(paid.IsEmpty() && build.charges == 1, "hops: it was paid once", paid + build.charges.ToString() + " charge(s), " + build.charged.ToString());
      Finish("the base was built through " + hops.ToString() + " visit(s)");
      return;
    }
    if (!TaskLive())
    {
      // The game ends the task a moment before construction reads the base.
      if (goneAt < 0) goneAt = now;
      if (now - goneAt < HEARD_SECONDS) return;
      Check(false, "hops: the task Stavka made lives until its base is built", taskId + " ended " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + " after " + hops.ToString() + " visit(s): " + build.doneWhy + " (" + build.doneDetail + ")");
      Finish("the task ended");
      return;
    }
    if (now < hopAt) return;
    hops++;
    revisionAt = hq.revision;
    before = StavkaHqPlayerCounters.Read(engine);
    SetCommander(FAKE_PLAYER_ID);
    roleHeld = true;
  }

  void Drive(StavkaHqBuild build, float now)
  {
    string stage;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed;
    bool offered;
    array<AIWaypoint> held = {};
    StavkaHqLogistics.Drive(engine, taskId, stage, vehicle, group, current, crewed, offered, held);
    if (vehicle && !truckSeen) { truckSeen = true; truckFrom = vehicle.GetOrigin(); }
    if (wantDrive && !build.truck && crewed && vehicle && (stage == "to_site" || stage == "to_load") && vector.DistanceXZ(truckFrom, vehicle.GetOrigin()) >= UNDER_WAY)
    {
      wantDrive = false;
      Take("drive", vehicle, now);
      return;
    }
    // A delivery after the takeover: the same truck serves the next task.
    if (!wantLayout && !wantDrive && crewed && stage == "to_site")
    {
      Check(vehicle == truck, "drive: the same truck is on its way for " + taskId);
      Finish("the truck is on its way again");
      return;
    }
    if (build.truck)
    {
      if (wantDrive) Unproven("drive: a takeover with the truck on its way", "the truck arrived before one was possible");
      wantDrive = false;
      if (which == "drive") Check(build.truck == truck, "drive: the same truck serves " + taskId);
      Enter("site", now);
      return;
    }
    Late(now, DRIVE_SECONDS, "the truck reaches the site and construction takes it");
  }

  void Site(StavkaHqBuild build, float now)
  {
    float reached = StavkaHqConstructionChecks.BuildValue(engine, taskId);
    SCR_CampaignBuildingLayoutComponent placed = StavkaHqConstruction.Layout(build.composition);
    if (placed) required = placed.GetToBuildValue();
    if (build.payment == "paid" && build.actions > 0 && placed && reached > 0 && reached < required)
    {
      string paid = StavkaHqConstructionChecks.Paid(engine, taskId, CATALOG);
      Check(paid.IsEmpty(), "layout: the game took exactly the catalog price", paid);
      wantLayout = false;
      Take("layout", build.truck, now);
      return;
    }
    Late(now, PAID_SECONDS, "a paid layout is partly built", "payment " + build.payment + ", build " + reached.ToString());
  }

  void Built(StavkaHqBuild build, float now)
  {
    string why = StavkaHqConstructionChecks.Built(engine, taskId);
    if (!why.IsEmpty() || build.doneWhy != "placed_built")
    {
      Late(now, BUILT_SECONDS, "layout: the HQ is built after the takeover and the game makes its base", why + " " + build.doneWhy);
      return;
    }
    Check(true, "layout: the HQ is built after the takeover and the game makes its base", taskId + " " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId));
    string paid = StavkaHqConstructionChecks.Paid(engine, taskId, CATALOG);
    Check(paid.IsEmpty() && build.charges == 1, "layout: it was paid once", paid + build.charges.ToString() + " charge(s), " + build.charged.ToString());
    float left = StavkaHqConstruction.Supplies(truck);
    Check(Math.AbsFloat(left - box) < 0.5, "layout: the truck's box did not change after the takeover", box.ToString() + " -> " + left.ToString());
    string valid = StavkaHqConstructionChecks.RunValid();
    Check(valid.IsEmpty(), "no build marked the run invalid", valid);
    Finish("the paid layout was finished");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    if (wantDrive) Unproven("drive: the takeover with the truck on its way", why);
    if (wantLayout) Unproven("layout: the takeover with a paid layout under construction", why);
    if (hopping && !failed && !hopsBuilt) Unproven("hops: the base is built through the visits", why + " after " + hops.ToString() + " visit(s)");
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-handback-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"world_seconds\":" + Math.Round(Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqHandbackSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
