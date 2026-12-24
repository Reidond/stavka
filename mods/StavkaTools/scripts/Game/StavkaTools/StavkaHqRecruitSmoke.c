// The run of where the HQ seat's squads are recruited once the side holds a
// control point (StavkaHqSquads.Source), enabled only by the authority's start
// parameters
//   -stavkaSmoke 1 -stavkaSmokeHqRecruit 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about six minutes. A build's crew is asked for
// as construction does it for a paid layout (SIMULATED: there is no build).
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. The side gets the control point nearest
// its HQ by the game's own owner change, and the radios of both reach each other,
// which in a match a base built between them does. The Seize task is the game's
// own, on the base nearest that point; the seat's own code recruits, pays and
// sends. The run sets supplies and the point's capture state. The numbers
// expected are this file's or the game's catalog's.
// The result is $profile:stavka-hq-recruit-smoke-result.json.

class StavkaHqRecruitSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float REACH_SECONDS = 10;
  // A recruitment comes within 15 s of the last.
  static const float RECRUIT_SECONDS = 40;
  // Four soldiers form up in ten seconds and walk 3 m/s.
  static const float MARCH_SECONDS = 90;
  static const float MARCH_METRES = 60;
  // The game completes the move of a squad that stands there, and the seat sees it.
  static const float THERE_SECONDS = 20;
  // From every place the game spawns players at, and from the respawn point of
  // the base: beside them, and still at the base.
  static const float CLEAR_METRES = 20;
  static const float SPAWN_METRES = 130;
  static const float WALL_SECONDS = 12 * 60;
  static const string CREW_TASK = "recruit-smoke-build";
  static const int FAKE_PLAYER_ID = 4247;
  // Pays a fire team, but not also the soldiers a player may want there.
  static const int SHORT = 500;
  // Half a loadout and four soldiers.
  static const int KEPT = 384;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  SCR_CampaignMilitaryBaseComponent home;
  SCR_CampaignMilitaryBaseComponent point;
  SCR_CampaignMilitaryBaseComponent target;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | reach | poor | rich | march | there | crew
  string phase = "settle";
  float phaseAt;
  int paid;
  int refused;
  StavkaHqSquad marcher;
  vector marchFrom;
  // The squad recruited at the HQ, and where it stood up.
  StavkaHqSquad first;
  vector firstFrom;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqRecruit", value) && value == "1";
  }

  void StavkaHqRecruitSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-recruit-smoke";
    shared.missionId = "everon-hq-recruit-smoke";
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
    if (condition) Print("[StavkaHqRecruitSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqRecruitSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqRecruitSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static float Distance(SCR_CampaignMilitaryBaseComponent a, SCR_CampaignMilitaryBaseComponent b)
  {
    return vector.DistanceXZ(a.GetOwner().GetOrigin(), b.GetOwner().GetOrigin());
  }

  // The base nearest `from` that the side does not hold: a control point with a
  // barracks, or one AI squads can take that is nearer to `from` than to the HQ.
  SCR_CampaignMilitaryBaseComponent Nearest(SCR_CampaignMilitaryBaseComponent from, bool controlPoint)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    SCR_CampaignMilitaryBaseComponent best;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base == from || base == target || base.IsHQ() || !base.IsInitialized() || StavkaHqSquads.OwnerOf(base) == engine) continue;
      if (controlPoint && (!base.IsControlPoint() || !base.GetServiceByType(SCR_EServicePointType.BARRACKS))) continue;
      if (!controlPoint && (StavkaHqSquads.CaptureVerdict(base) != "can_capture" || Distance(base, home) <= Distance(base, from))) continue;
      if (!best || Distance(base, from) < Distance(best, from)) best = base;
    }
    return best;
  }

  // The control point nearest the HQ becomes the side's, and the task is to
  // seize the base nearest that point.
  bool Take(StavkaHq hq)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base.IsHQ() && StavkaHqSquads.OwnerOf(base) == engine) home = base;
    }
    if (home) point = Nearest(home, true);
    if (point) target = Nearest(point, false);
    if (!target) return false;
    point.SetFaction(hq.OwnFaction());
    return true;
  }

  static void Widen(SCR_CampaignMilitaryBaseComponent base, float range)
  {
    SCR_CoverageRadioComponent radio = SCR_CoverageRadioComponent.Cast(base.GetOwner().FindComponent(SCR_CoverageRadioComponent));
    if (radio && radio.GetTransceiver(0)) radio.GetTransceiver(0).SetRange(range);
  }

  bool InReach(StavkaHq hq)
  {
    return point.IsHQRadioTrafficPossible(hq.OwnFaction(), SCR_ERadioCoverageStatus.BOTH_WAYS);
  }

  // A live Seize task of the side on the target, by the game's own call, handed
  // to the squads as a selection's is.
  bool MakeTask(StavkaHq hq)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, target, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, target.GetCallsign());
    if (!hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), own, target)) return false;
    StavkaHq.GetOnTaskMade().Invoke(engine, taskId, target);
    return true;
  }

  // Where a squad would be recruited now, with nothing spent.
  SCR_CampaignMilitaryBaseComponent Payer(SCR_CampaignMilitaryBaseComponent near, bool crew, out string why, out string kind)
  {
    SCR_EntityCatalogEntry entry;
    int cost;
    SCR_CampaignMilitaryBaseComponent source;
    bool bootstrap;
    vector at;
    SCR_ResourceConsumer consumer;
    if (executor.Recruitable(near.GetOwner().GetOrigin(), crew, why, kind, entry, cost, source, bootstrap, at, consumer)) return source;
    return null;
  }

  string Name(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return "none";
    return StavkaHqSquads.BaseLabel(base) + " with " + Math.Round(base.GetSupplies()).ToString();
  }

  void Expect(SCR_CampaignMilitaryBaseComponent expected, SCR_CampaignMilitaryBaseComponent near, bool crew, string label)
  {
    string why;
    string kind;
    SCR_CampaignMilitaryBaseComponent payer = Payer(near, crew, why, kind);
    Check(payer == expected, label, "HQ " + Math.Round(home.GetSupplies()).ToString() + ", " + Name(point) + "; paid by " + Name(payer) + "; " + why);
  }

  // The rules of the choice, asked with nothing spent.
  void Choices()
  {
    float full = point.GetSuppliesMax();
    point.SetSupplies(SHORT);
    home.SetSupplies(home.GetSuppliesMax());
    Expect(home, point, false, "a control point that would not keep what its players need leaves the squad to the HQ");
    point.SetSupplies(full);
    point.CaptureStateChanged(SCR_EBaseCaptureState.CONTESTED);
    Expect(home, point, false, "no squad is recruited at a control point somebody fights for");
    point.CaptureStateChanged(SCR_EBaseCaptureState.NONE);
    Expect(point, point, false, "it is again once the fight is over");
    Expect(home, home, false, "of two bases that can pay the nearer one does");
    home.SetSupplies(0);
    Expect(point, home, false, "a far control point pays a squad when the HQ cannot");
    Expect(null, home, true, "but no crew for a truck that is nearer to the HQ");
    Expect(point, point, true, "and a crew for a truck beside it");
    home.SetSupplies(home.GetSuppliesMax());
    int cost;
    SCR_EntityCatalogEntry entry = executor.SquadEntry(cost);
    SCR_ServicePointComponent barracks = point.GetServiceByType(SCR_EServicePointType.BARRACKS);
    IEntity composition = barracks.GetOwner();
    if (composition.GetRootParent()) composition = composition.GetRootParent();
    Check(entry && !StavkaHqSquads.Spawner(composition, entry), "the game's own barracks at the control point sells no squad");
    home.SetSupplies(0);
    point.SetSupplies(0);
    string why;
    string kind;
    SCR_CampaignMilitaryBaseComponent nobody = Payer(point, false, why, kind);
    Check(!nobody && kind == "supplies" && why.Contains(StavkaHqSquads.BaseLabel(home)) && why.Contains(StavkaHqSquads.BaseLabel(point)), "with neither able to pay, the refusal is for supplies and names both", why);
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    paid = executor.recruits;
    executor.nextRecruit = 0;
    executor.nextSeize = 0;
    Print("[StavkaHqRecruitSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ", HQ " + Name(home) + ", control point " + Name(point) + ", task on " + Name(target) + " " + Math.Round(Distance(point, target)).ToString() + " m from it and " + Math.Round(Distance(home, target)).ToString() + " m from the HQ.", LogLevel.NORMAL);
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
      if (!Take(hq)) { Unproven("the side holds a control point with a barracks", "none on this map"); Finish("no control point"); return; }
      // Out of radio contact no player respawns there.
      executor = StavkaHqSquads.ForFaction(engine);
      home.SetSupplies(home.GetSuppliesMax());
      point.SetSupplies(point.GetSuppliesMax());
      if (InReach(hq)) Unproven("no squad is recruited at a control point out of radio contact", "this one is in contact");
      else Expect(home, point, false, "no squad is recruited at a control point out of radio contact");
      Widen(home, Distance(home, point) + 100);
      Widen(point, Distance(home, point) + 100);
      // Conflict looks at its radios only when something calls for it.
      SCR_RadioCoverageSystem.UpdateAll(true);
      phase = "reach";
      phaseAt = now;
      return;
    }
    if (phase == "reach")
    {
      if (!InReach(hq) && waited < REACH_SECONDS) return;
      if (!InReach(hq)) { Unproven("the side's control point is in radio contact with its HQ", Math.Round(Distance(home, point)).ToString() + " m apart"); Finish("no radio"); return; }
      if (!Check(MakeTask(hq), "the side holds a control point with a barracks and has a live Seize task near it")) { Finish("no task"); return; }
      point.SetSupplies(0);
      Enter("poor", now);
      return;
    }
    if (phase == "poor")
    {
      point.SetSupplies(0);
      if (executor.recruits == paid && waited < RECRUIT_SECONDS) return;
      string where = "no squad in " + Math.Round(waited).ToString() + " s; " + executor.lastRefusal;
      if (executor.recruits > paid) where = "at " + executor.ledger[executor.ledger.Count() - 1].payer + " after " + Math.Round(waited).ToString() + " s";
      if (Check(executor.recruits > paid && executor.ledger[executor.ledger.Count() - 1].payer == StavkaHqSquads.BaseLabel(home), "a side that holds a control point still recruits at its HQ", where))
      {
        first = executor.squads[executor.squads.Count() - 1];
        firstFrom = first.group.GetOrigin();
        string cost = StavkaHqReport.For(engine);
        Check(cost.Contains("New squad: " + first.cost.ToString() + " supplies from the main base, "), "to the side's players that base is the main base", cost);
      }
      home.SetSupplies(home.GetSuppliesMax());
      point.SetSupplies(point.GetSuppliesMax());
      Enter("rich", now);
      return;
    }
    if (phase == "rich")
    {
      if (executor.recruits == paid && waited < RECRUIT_SECONDS) return;
      string second = "no squad in " + Math.Round(waited).ToString() + " s; " + executor.lastRefusal;
      StavkaHqRecruit bought;
      if (executor.recruits > paid) { bought = executor.ledger[executor.ledger.Count() - 1]; second = "at " + bought.payer + ": " + bought.before.ToString() + " -> " + bought.after.ToString() + ", price " + bought.price.ToString() + "; HQ " + Math.Round(home.GetSupplies()).ToString(); }
      if (Check(bought && bought.payer == StavkaHqSquads.BaseLabel(point) && bought.before - bought.after == bought.price && home.GetSupplies() == home.GetSuppliesMax(), "the control point nearer to the task pays the catalog price for the next squad, and the HQ nothing", second))
      {
        Check(point.GetSupplies() >= KEPT, "and keeps what its players need", Name(point));
        string told = StavkaHqReport.For(engine);
        string wanted = "New squad: " + bought.price.ToString() + " supplies from " + StavkaGroups.BaseName(point, "") + ", " + Math.Round(point.GetSupplies()).ToString() + " left there.";
        Check(told.EndsWith(wanted), "the side's players read what it cost and what is left", told);
        marcher = executor.squads[executor.squads.Count() - 1];
        marchFrom = marcher.group.GetOrigin();
        Enter("march", now);
        return;
      }
      Choices();
      Finish("complete");
      return;
    }
    if (phase == "march")
    {
      bool there = marcher.alive == 4 && vector.DistanceXZ(executor.Position(marcher), marchFrom) >= MARCH_METRES;
      if (there && first) there = first.alive == 4 && vector.DistanceXZ(executor.Position(first), firstFrom) >= MARCH_METRES;
      if (waited < MARCH_SECONDS && !there) return;
      March(marcher, marchFrom, point, "its four soldiers stand up there, clear of where players spawn, and walk to the task");
      if (first) March(first, firstFrom, home, "so do those of the squad recruited at the HQ");
      Words();
      StavkaHqLimitsSmoke.MoveTo(marcher);
      phase = "there";
      phaseAt = now;
      return;
    }
    if (phase == "there")
    {
      if (marcher.phase != "holding" && waited < THERE_SECONDS) return;
      WordsThere();
      Choices();
      // One more task near the control point, which can pay for a squad. The HQ
      // cannot, and a crew for a truck beside it is not raised so far away.
      target = Nearest(point, false);
      if (!target || !MakeTask(hq)) { Unproven("a crew that is refused holds up no squad", "no second base to seize"); Finish("no second task"); return; }
      point.SetSupplies(point.GetSuppliesMax());
      Enter("crew", now);
      refused = executor.refusedRes;
      waited = 0;
    }
    if (phase == "crew")
    {
      home.SetSupplies(0);
      string why;
      string crew = executor.Lease("the run", home.GetOwner().GetOrigin(), CREW_TASK, why);
      if (crew.IsEmpty() && executor.recruits == paid && waited < RECRUIT_SECONDS) return;
      string third = "no squad in " + Math.Round(waited).ToString() + " s";
      if (executor.recruits > paid) third = "at " + executor.ledger[executor.ledger.Count() - 1].payer + " after " + Math.Round(waited).ToString() + " s";
      Check(crew.IsEmpty() && executor.recruits > paid && executor.ledger[executor.ledger.Count() - 1].payer == StavkaHqSquads.BaseLabel(point), "a crew nobody can pay, asked for every second, holds up no squad for a Seize task", third + "; the crew: " + crew + why);
      Check(executor.refusedRes - refused == 1, "and the crew itself is refused once a minute", (executor.refusedRes - refused).ToString() + " refusals");
      StavkaHq.Handler().SetFactionCommander(hq.OwnFaction(), FAKE_PLAYER_ID);
      Check(StavkaHqSeatView.ReportFor(hq.OwnFaction()).IsEmpty(), "nothing is told while a player commands the side", StavkaHqSeatView.ReportFor(hq.OwnFaction()));
      Finish("complete");
    }
  }

  // What the side's players read of its squads. The second one's state is set
  // for the length of a question.
  void Words()
  {
    string there = StavkaGroups.BaseName(target, "");
    Said("Squads: 2 to " + there + ".", "the side's players read where its squads are going");
    string taskId = marcher.taskId;
    string was = marcher.phase;
    marcher.phase = "holding";
    marcher.taskId = "";
    Said("Squads: 2 to " + there + ".", "one that is to hold a taken base is on its way until it is there");
    marcher.phase = "idle";
    Said("Squads: 1 to " + there + ", 1 waiting.", "one with no task waits");
    marcher.phase = "player";
    Said("Squads: 1 to " + there + ".", "one a player has is not told of");
    marcher.taskId = taskId;
    marcher.phase = was;
    string enemy = "USSR";
    if (engine == "USSR") enemy = "US";
    string read = StavkaHqSeatView.ReportFor(GetGame().GetFactionManager().GetFactionByKey(enemy));
    Check(read.IsEmpty() && StavkaHqSeatView.ReportFor(null).IsEmpty(), "the other side's players read nothing of it, nor does one of no side", read);
  }

  // The second squad stands in the base's area now.
  void WordsThere()
  {
    string there = StavkaGroups.BaseName(target, "");
    Said("Squads: 1 to " + there + ", 1 taking " + there + ".", "one at the base of its task takes it");
    string taskId = marcher.taskId;
    marcher.taskId = "";
    Said("Squads: 1 to " + there + ", 1 holding " + there + ".", "one that is at a taken base holds it");
    marcher.taskId = taskId;
  }

  void Said(string expected, string label)
  {
    string got = StavkaHqReport.Squads(executor);
    Check(got == expected && StavkaHqReport.For(engine).StartsWith(expected), label, StavkaHqReport.For(engine));
  }

  void March(StavkaHqSquad squad, vector from, SCR_CampaignMilitaryBaseComponent base, string label)
  {
    float walked = vector.DistanceXZ(executor.Position(squad), from);
    float beside = vector.DistanceXZ(from, base.GetSpawnPoint().GetOrigin());
    // The respawn point itself is one, for a base with no others.
    float clear = beside;
    int places;
    SCR_SpawnPositionComponentManager manager = SCR_SpawnPositionComponentManager.GetInstance(false);
    array<SCR_SpawnPositionComponent> positions = {};
    if (manager) places = manager.GetSpawnPositionsInRange(from, 300, positions);
    foreach (SCR_SpawnPositionComponent position : positions) clear = Math.Min(clear, vector.DistanceXZ(from, position.GetOwner().GetOrigin()));
    string march = squad.id + " has " + squad.alive.ToString() + " soldiers " + Math.Round(walked).ToString() + " m from its start; it started " + Math.Round(beside).ToString() + " m from the respawn point and " + Math.Round(clear).ToString() + " m from the nearest of " + places.ToString() + " spawn places; " + Math.Round(vector.DistanceXZ(executor.Position(squad), target.GetOwner().GetOrigin())).ToString() + " m to go";
    Check(squad.alive == 4 && walked >= MARCH_METRES && clear >= CLEAR_METRES && beside <= SPAWN_METRES, label, march);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-recruit-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqRecruitSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

// The run's own build has no task of the game.
modded class StavkaHqSquads
{
  override bool LiveEstablish(string taskId, out string why)
  {
    if (taskId == StavkaHqRecruitSmoke.CREW_TASK) return true;
    return super.LiveEstablish(taskId, why);
  }
}
