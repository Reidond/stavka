// The run of what the HQ seat offers and what its idle squads choose, enabled
// only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqChoices 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about two minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads and
// hq_construction; only its transport is the acceptance fixture. The run makes
// four situations a match offers rarely, and reads what the addon's own code
// says of them:
// - two live tasks, one on a control point: which one an idle squad and the
//   next recruitment take. The squads' executor is one of its own, for a
//   faction with no seat, so it orders and spends nothing;
// - a base only players can take, with and without a player of the side in the
//   game. The world's own flag is set on a base in reach and put back; the
//   player is a number (StavkaSnapshot.PlayersOf in StavkaEvidence.c);
// - a player of the side in the game in the first minutes, and after them: is
//   the side's one truck left to the players. The match's clock, which the game
//   stops while no player is there, is a number too (Played);
// - a live Seize task on a base whose own radio reaches a control point the
//   side's radio does not: the live match of 23 December (USSR, 11:41:13,
//   Calvary Hill and Montignac). The task is the game's own; the base comes
//   into reach by a wider radio at the HQ, which is put back, where the match
//   had two forward bases. `-stavkaReportStart` gives that match's start;
// - every site given up after a failed build, one after another: when each is
//   back. Nothing is built for it: the run says of each site that a build there
//   failed, with no truck source to ask about roads, and sets the times;
// - two builds toward one control point that fail. The tasks are the game's,
//   made by selections; the failure is the truck source's own report.
// The result is $profile:stavka-hq-choices-smoke-result.json.

// A truck source that finds no way to any site until it is told to doubt that,
// and says how far from the site a delivery ended.
class StavkaHqChoicesTrucks : StavkaHqTruckSource
{
  ref array<vector> doubted = {};
  float left = -1;

  override int Way(string faction, vector placePos)
  {
    foreach (vector place : doubted) if (vector.DistanceXZ(place, placePos) < 1) return 2;
    return -1;
  }

  override void Doubt(vector placePos)
  {
    doubted.Insert(placePos);
  }

  override float LastLeg(string faction, string taskId)
  {
    return left;
  }
}

class StavkaHqChoicesSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float REACH_SECONDS = 90;
  static const float OPTION_SECONDS = 120;
  static const float TASK_SECONDS = 30;
  static const float WALL_SECONDS = 10 * 60;
  // What a site's label adds when a base there has its control point in the
  // 1000 m a new base's radio reaches, wherever the game puts the base: up to
  // 7 m from the site.
  static const string NOTE_REACH = "; brings it into radio reach";
  // The two other notes a site's label may carry, at their longest.
  static const string NOTE_PLAYERS = "; only players can take it";
  static const string OPENS = "while a Seize task is live on a base whose own radio reaches a control point, no site toward that control point is offered";

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | truck | reach | option | task
  string phase = "settle";
  float phaseAt;
  // The control point the failed builds were to reach, and how many failed.
  string targetId;
  int failures;
  // The side's HQ with its radio's own range, a base the side could seize
  // next, and a control point that base's own radio reaches.
  SCR_CampaignMilitaryBaseComponent home;
  float homeRange;
  SCR_CampaignMilitaryBaseComponent opener;
  SCR_CampaignMilitaryBaseComponent opened;
  string openedId;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqChoices", value) && value == "1";
  }

  void StavkaHqChoicesSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-choices-smoke";
    shared.missionId = "everon-hq-choices-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    config.hqConstruction = true;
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
    if (condition) Print("[StavkaHqChoicesSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqChoicesSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqChoicesSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHqChoicesSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ".", LogLevel.NORMAL);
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
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time"); Finish("wall"); return; }
    StavkaHq hq = bridge.hq;
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (now - phaseAt > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      ControlPointFirst();
      OnlyPlayers(hq);
      Relays();
      Enter("truck", now);
      return;
    }
    StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(engine);
    if (phase == "truck")
    {
      if (!Listed(construction, hq))
      {
        if (now - phaseAt < CONTROL_SECONDS * 2) return;
        Unproven("a side's truck is left to its players in the first minutes", "no site is offered in this match");
        if (Stage(hq)) Enter("reach", now);
        else Enter("option", now);
        return;
      }
      StavkaHqConstruction.s_fStavkaPretendPlayed = 10;
      float wait = 120;
      if (hq.AnyToSeize()) wait = 300;
      Check(construction.PlayersFirst() == wait, "the wait is five minutes, and two for a side with no base in reach", Math.Round(wait).ToString() + " s, " + hq.options.Count().ToString() + " options");
      hq.options.Clear();
      Check(construction.PlayersFirst() == 120, "two minutes, had this side no base in reach");
      StavkaSnapshot.s_iStavkaPretendPlayers = 1;
      hq.Refresh();
      Check(Listed(construction, hq) != null, "a player who has not deployed keeps no build from being offered");
      StavkaHqConstruction.s_bStavkaPretendDeployed = true;
      hq.Refresh();
      Check(!Listed(construction, hq) && construction.lastReady == "left_to_players", "once one has deployed none is offered in the first minutes", construction.lastReady);
      StavkaHqConstruction.s_bStavkaPretendDeployed = false;
      hq.Refresh();
      Check(!Listed(construction, hq), "nor while that player waits to respawn");
      StavkaSnapshot.s_iStavkaPretendPlayers = 0;
      hq.Refresh();
      Check(Listed(construction, hq) != null, "it is again when the side has no player left");
      StavkaHqTruckSource trucks = StavkaHqConstruction.StavkaTruckSource();
      StavkaHqConstruction.RegisterTruckSource(null);
      StavkaSnapshot.s_iStavkaPretendPlayers = 1;
      StavkaHqConstruction.s_bStavkaPretendDeployed = true;
      construction.lastTick = 0;
      construction.Tick();
      StavkaHqConstruction.s_bStavkaPretendDeployed = false;
      StavkaHqConstruction.RegisterTruckSource(trucks);
      hq.Refresh();
      Check(!Listed(construction, hq) && construction.lastReady == "left_to_players", "nor after a player who fell before a truck and a worker were ready", construction.lastReady);
      StavkaSnapshot.s_iStavkaPretendPlayers = 1;
      StavkaHqConstruction.s_bStavkaPretendDeployed = true;
      StavkaHqConstruction.s_fStavkaPretendPlayed = wait - 1;
      hq.Refresh();
      Check(!Listed(construction, hq), "nor in the last second of those minutes");
      StavkaHqConstruction.s_fStavkaPretendPlayed = wait;
      hq.Refresh();
      Check(Listed(construction, hq) != null, "after them it is offered with a player there too");
      StavkaSnapshot.s_iStavkaPretendPlayers = 0;
      StavkaHqConstruction.s_bStavkaPretendDeployed = false;
      StavkaHqConstruction.s_fStavkaPretendPlayed = -1;
      if (Stage(hq)) Enter("reach", now);
      else Enter("option", now);
      return;
    }
    if (phase == "reach")
    {
      // The truck source judges a new site's road one point a second.
      bool reached = opener.IsHQRadioTrafficPossible(hq.OwnFaction());
      if (reached) construction.Refresh(bridge.registry);
      if (reached && Toward(construction, openedId) > 0) Opens(hq, construction);
      else if (now - phaseAt <= REACH_SECONDS) return;
      else if (!reached) Unproven(OPENS, "the game did not bring " + StavkaHqSquads.BaseLabel(opener) + " into radio reach in " + REACH_SECONDS.ToString() + " s");
      else Unproven(OPENS, StavkaHqSquads.BaseLabel(opener) + " and " + StavkaHqSquads.BaseLabel(opened) + ": no site toward it was offered in " + REACH_SECONDS.ToString() + " s even with no Seize task; " + Sites(construction));
      home.StavkaRangeNow(homeRange);
      Enter("option", now);
      return;
    }
    if (phase == "option")
    {
      // The wait after a failed build is the match's, not this run's subject.
      construction.backoffUntil = 0;
      StavkaHqSite site = Listed(construction, hq);
      if (!site)
      {
        if (now - phaseAt <= OPTION_SECONDS) return;
        Unproven("two builds toward one control point fail and every site toward it says so", failures.ToString() + " failed; no further site toward it was offered in " + OPTION_SECONDS.ToString() + " s");
        Finish("no option");
        return;
      }
      if (failures == 0)
      {
        targetId = site.targetId;
        Marks(construction, site);
        Spread(construction);
        GivenUp(construction);
        NoWayAnywhere(construction);
        Verdicts(construction);
      }
      wire.Queue("hq-choices-smoke-" + failures.ToString(), site.id, hq.revision);
      Enter("task", now);
      return;
    }
    foreach (StavkaHqBuild build : construction.builds)
    {
      if (build.done) continue;
      StavkaHqConstruction.TruckUnavailable(engine, build.taskId, "smoke_truck_lost");
      failures++;
      Counted(construction, build);
      if (failures == 2)
      {
        Check(construction.failedSites.IsEmpty(), "two builds that lost their truck give no site up", construction.failedSites.Count().ToString() + " given up");
        Finish("complete");
        return;
      }
      Enter("option", now);
      return;
    }
    if (now - phaseAt > TASK_SECONDS) { Check(false, "the selection makes the game's Establish task"); Finish("no task"); }
  }

  // The first site on offer; after a failed build, one toward the same base.
  StavkaHqSite Listed(StavkaHqConstruction construction, StavkaHq hq)
  {
    foreach (StavkaHqOption option : hq.options)
    {
      StavkaHqSite site = construction.known.Get(option.id);
      if (site && (targetId.IsEmpty() || site.targetId == targetId)) return site;
    }
    return null;
  }

  // A task id the engine's map lists before the control point's, or "".
  static string ListedBefore(string point)
  {
    array<string> names = {"a-other", "c-other", "d-other", "e-other", "f-other", "g-other", "h-other", "z-other"};
    foreach (string name : names)
    {
      map<string, bool> order = new map<string, bool>();
      order.Set(name, true);
      order.Set(point, true);
      if (order.GetKey(0) == name) return name;
    }
    return "";
  }

  // Two live tasks: a base that is no control point, nearer and first in the
  // list, and a control point.
  void ControlPointFirst()
  {
    SCR_CampaignMilitaryBaseComponent point;
    SCR_CampaignMilitaryBaseComponent other;
    // A squad without a group stands at the world's origin.
    float farthest = 0;
    float nearest = float.MAX;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (!base || base.IsHQ()) continue;
      float distance = vector.DistanceXZ(vector.Zero, base.GetOwner().GetOrigin());
      if (base.IsControlPoint() && distance > farthest) { farthest = distance; point = base; }
      if (!base.IsControlPoint() && distance < nearest) { nearest = distance; other = base; }
    }
    if (!point || !other || nearest >= farthest) { Unproven("an idle squad takes a control point before a nearer base", "the world has no such pair"); return; }
    string otherId = ListedBefore("b-point");
    if (otherId.IsEmpty()) { Unproven("the next squad is recruited for the control point, not for the task listed first", "every name is listed after the control point's"); return; }
    StavkaHqSquads executor = new StavkaHqSquads("FIA");
    executor.AddTask(otherId, other);
    executor.AddTask("b-point", point);
    foreach (string taskId, StavkaHqTask task : executor.tasks) task.verdict = "can_capture";
    string pair = StavkaHqSquads.BaseLabel(point) + " at " + Math.Round(farthest).ToString() + " m, " + StavkaHqSquads.BaseLabel(other) + " at " + Math.Round(nearest).ToString() + " m";
    StavkaHqTask wanted = executor.ShortOfSquads(StavkaHqSquads.Now());
    Check(wanted && wanted.id == "b-point", "the next squad is recruited for the control point, not for the task listed first", pair);
    StavkaHqSquad idle = new StavkaHqSquad();
    Check(executor.NeediestTask(idle, 0) == "b-point", "an idle squad takes the control point, not the nearer base", pair);
    Work(executor, "b-point");
    Check(executor.NeediestTask(idle, 0) == "b-point", "an idle squad joins the one squad on the control point before it starts on another base");
    Work(executor, "b-point");
    Check(executor.NeediestTask(idle, 0) == otherId, "with two squads on the control point an idle squad takes the other base");
    wanted = executor.ShortOfSquads(StavkaHqSquads.Now());
    Check(wanted && wanted.id == otherId, "with two squads on the control point the next squad is recruited for the other base");
    executor.Stop("the check is over");
    Check(OnTheWay(point, other, 0.25) == "point", "a squad on its way to another base turns to a control point that is nearer to it", pair);
    Check(OnTheWay(point, other, 0.75) == "other", "a squad on its way to another base goes on when the control point is farther", pair);
  }

  // The task of a squad that was on its way to the other base when a control
  // point opened, after one second of Stavka's orders. It stands on the line
  // between the two, this part of it from the control point. Its group is empty.
  string OnTheWay(SCR_CampaignMilitaryBaseComponent point, SCR_CampaignMilitaryBaseComponent other, float part)
  {
    vector from = point.GetOwner().GetOrigin();
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = from + (other.GetOwner().GetOrigin() - from) * part;
    SCR_AIGroup group = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(StavkaHqSquadsSmoke.FOREIGN_GROUP), GetGame().GetWorld(), parameters));
    if (!group) return "no group";
    StavkaHqSquads executor = new StavkaHqSquads("FIA");
    executor.AddTask("other", other);
    executor.AddTask("point", point);
    foreach (string taskId, StavkaHqTask task : executor.tasks) task.verdict = "can_capture";
    Work(executor, "other");
    StavkaHqSquad squad = executor.squads[0];
    squad.group = group;
    squad.target = other;
    squad.alive = 4;
    executor.Issue(bridge.hq, StavkaHqSquads.Now());
    string sent = squad.taskId;
    executor.Stop("the check is over");
    SCR_EntityHelper.DeleteEntityAndChildren(group);
    return sent;
  }

  static void Work(StavkaHqSquads executor, string taskId)
  {
    StavkaHqSquad squad = new StavkaHqSquad();
    squad.id = "sq-smoke-" + executor.squads.Count().ToString();
    squad.taskId = taskId;
    squad.phase = "moving";
    executor.squads.Insert(squad);
  }

  static StavkaHqOption Option(StavkaHq hq, string id)
  {
    foreach (StavkaHqOption option : hq.options) if (option.id == id) return option;
    return null;
  }

  // A base in reach that only players can take is offered while one of the
  // side's is in the game, and not otherwise.
  void OnlyPlayers(StavkaHq hq)
  {
    hq.Refresh();
    string id;
    SCR_CampaignSeizingComponent seizing;
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind != "seize") continue;
      seizing = StavkaGroups.Seizing(bridge.registry.bases.Get(option.targetId));
      if (seizing && !seizing.StavkaRequiresPlayer()) { id = option.id; break; }
    }
    if (id.IsEmpty()) { Unproven("a base only players can take is offered only with a player in the game", "this start offers the side no base to seize"); return; }
    int offered = hq.revision;
    seizing.StavkaRequirePlayer(true);
    hq.Refresh();
    Check(!Option(hq, id) && hq.revision > offered, "with no player in the game a base only players can take is not offered", id + ", r" + offered.ToString() + " -> r" + hq.revision.ToString());
    StavkaSnapshot.s_iStavkaPretendPlayers = 1;
    int hidden = hq.revision;
    hq.Refresh();
    StavkaHqOption back = Option(hq, id);
    Check(back && hq.OptionJson(back).Contains("\"squads\":\"cannot_capture\"") && hq.revision > hidden, "with a player in the game it is offered, marked cannot_capture", id + ", r" + hq.revision.ToString());
    StavkaSnapshot.s_iStavkaPretendPlayers = 0;
    seizing.StavkaRequirePlayer(false);
    hq.Refresh();
    Check(Option(hq, id) != null, "a base AI squads can take is offered with no player in the game", id);
  }

  // Every Seize label ends with the base's own radio range, or says the base
  // relays none.
  void Relays()
  {
    int relaying, silent;
    string wrong;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (!base) continue;
      string note = "; relays no radio";
      if (base.GetRadioRange() > 1) note = "; relays radio " + Math.Round(base.GetRadioRange()).ToString() + " m around it";
      string label = StavkaHq.SeizeLabel(base, id);
      if (!label.EndsWith(note) || label.Length() > 128) wrong = label;
      if (base.GetRadioRange() > 1) relaying++;
      else silent++;
    }
    Check(wrong.IsEmpty() && relaying > 0 && silent > 0, "every Seize label ends with the base's own radio range, or says that it relays none", relaying.ToString() + " relay, " + silent.ToString() + " do not; " + wrong);
  }

  // The base nearest the HQ whose own radio reaches a control point that lies
  // farther from the HQ and out of the side's reach, and that control point.
  // The HQ's radio is widened to reach the base and the place of a new base
  // one build from the control point, not the control point: the stand-in for
  // the forward bases a match has by then.
  bool Stage(StavkaHq hq)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    foreach (string homeId, SCR_CampaignMilitaryBaseComponent main : bridge.registry.bases)
    {
      if (main && main.IsHQ() && StavkaHqSquads.OwnerOf(main) == engine) home = main;
    }
    if (!home || home.GetRadioRange() <= 1) { Unproven(OPENS, "the side's HQ has no radio to widen"); return false; }
    vector at = home.GetOwner().GetOrigin();
    float nearest = float.MAX;
    float beyond;
    array<string> ids = {};
    foreach (string known, SCR_CampaignMilitaryBaseComponent any : bridge.registry.bases) if (any) ids.Insert(known);
    foreach (string id : ids)
    {
      SCR_CampaignMilitaryBaseComponent base = bridge.registry.bases.Get(id);
      if (base.IsHQ() || !base.IsValidForSeizeTask() || StavkaHqSquads.OwnerOf(base) == engine) continue;
      float away = vector.DistanceXZ(at, base.GetOwner().GetOrigin());
      if (away >= nearest) continue;
      foreach (string pointId : ids)
      {
        SCR_CampaignMilitaryBaseComponent point = bridge.registry.bases.Get(pointId);
        if (point == base || !point.IsControlPoint() || StavkaHqSquads.OwnerOf(point) == engine || point.IsHQRadioTrafficPossible(own)) continue;
        if (vector.DistanceXZ(base.GetOwner().GetOrigin(), point.GetOwner().GetOrigin()) > base.GetRadioRange()) continue;
        if (vector.DistanceXZ(at, point.GetOwner().GetOrigin()) <= away + 20) continue;
        nearest = away;
        beyond = vector.DistanceXZ(at, point.GetOwner().GetOrigin());
        opener = base;
        opened = point;
        openedId = pointId;
      }
    }
    if (!opener) { Unproven(OPENS, "from this start no base's own radio reaches a control point farther out"); return false; }
    homeRange = home.GetRadioRange();
    home.StavkaRangeNow(Math.Max(nearest + 10, beyond - StavkaHqConstruction.NEW_BASE_RANGE + 100));
    return true;
  }

  static int Toward(StavkaHqConstruction construction, string pointId)
  {
    int count;
    foreach (StavkaHqSite site : construction.sites) if (site.targetId == pointId) count++;
    return count;
  }

  static string Sites(StavkaHqConstruction construction)
  {
    string text;
    foreach (StavkaHqSite site : construction.sites) text += " " + site.id + " toward " + site.targetName + " (" + Math.Round(site.targetDistance).ToString() + " m)";
    return construction.sites.Count().ToString() + " listed:" + text;
  }

  // With the opener in reach: the sites toward the control point it opens
  // before the Seize task, with it, after its 20 minutes, and after its end.
  void Opens(StavkaHq hq, StavkaHqConstruction construction)
  {
    SCR_CampaignFaction own = hq.OwnFaction();
    string pair = StavkaHqSquads.BaseLabel(opener) + " (own radio " + Math.Round(opener.GetRadioRange()).ToString() + " m) and " + StavkaHqSquads.BaseLabel(opened) + ", "
      + Math.Round(vector.DistanceXZ(opener.GetOwner().GetOrigin(), opened.GetOwner().GetOrigin())).ToString() + " m from it";
    string before = Sites(construction);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
    StavkaHq.Handler().CreateSeizeTask(own, opener, -1);
    SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
    string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, opener.GetCallsign());
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (!Check(task != null, "the game makes the side's Seize task on the base that opens the control point", taskId + "; " + pair)) return;
    construction.Refresh(bridge.registry);
    Check(Toward(construction, openedId) == 0, OPENS, pair + "; before " + before + "; with " + taskId + " " + Sites(construction));
    string wait = taskId + ">" + opened.GetCallsign().ToString();
    bool waiting = construction.openingSince.Contains(wait);
    construction.openingSince.Set(wait, StavkaHqConstruction.Now() - StavkaHqConstruction.OPENING_SECONDS - 1);
    construction.Refresh(bridge.registry);
    int late = Toward(construction, openedId);
    construction.Refresh(bridge.registry);
    Check(waiting && late > 0 && Toward(construction, openedId) > 0 && construction.openingOver.Contains(wait), "when the base is not taken in 20 minutes the site is offered again, and stays while that task lives", Sites(construction));
    construction.openingSince.Remove(wait);
    construction.openingOver.Remove(wait);
    construction.Refresh(bridge.registry);
    int hidden = Toward(construction, openedId);
    SCR_TaskSystem.GetInstance().SetTaskState(task, SCR_ETaskState.CANCELLED);
    SCR_TaskSystem.GetInstance().DeleteTask(task);
    construction.Refresh(bridge.registry);
    Check(hidden == 0 && Toward(construction, openedId) > 0 && !construction.openingSince.Contains(wait), "when the Seize task ends without the capture the site is offered again at once", Sites(construction));
  }

  // Whether or not the time for a look has come.
  void LookNow(StavkaHqConstruction construction)
  {
    construction.lookAt = 0;
    construction.Look();
  }

  // A look stopped after every single point finds what one in one go does, and
  // the sites of the look before stand until it is done.
  void Spread(StavkaHqConstruction construction)
  {
    StavkaHqTruckSource trucks = StavkaHqConstruction.StavkaTruckSource();
    StavkaHqConstruction.RegisterTruckSource(null);
    LookNow(construction);
    string whole = Sites(construction);
    int points = construction.looked;
    StavkaHqLook slow = construction.Begin(construction.shortSteps);
    int stops;
    while (!construction.Walk(slow, bridge.registry, 0)) stops++;
    construction.End(slow);
    Check(stops > 1 && construction.looked == points && Sites(construction) == whole, "a look at the points can stop after any of them and go on from there", stops.ToString() + " stops at " + points.ToString() + " points; " + Sites(construction));
    StavkaHqConstruction.s_bStavkaSpread = true;
    construction.sites.Clear();
    construction.sites.Insert(construction.known.GetElement(0));
    string before = Sites(construction);
    LookNow(construction);
    bool stands = construction.look && Sites(construction) == before;
    int frames;
    while (construction.look && frames < 10000)
    {
      construction.LookOn();
      frames++;
    }
    StavkaHqConstruction.s_bStavkaSpread = false;
    Check(stands && !construction.look && Sites(construction) == whole, "the sites of the look before stand until the next one is done", frames.ToString() + " frame(s); " + Sites(construction));
    StavkaHqConstruction.RegisterTruckSource(trucks);
  }

  static bool Has(StavkaHqConstruction construction, string id)
  {
    foreach (StavkaHqSite site : construction.sites) if (site.id == id) return true;
    return false;
  }

  // Gives up every site that is listed, until none is. The number given up.
  int GiveUpAll(StavkaHqConstruction construction)
  {
    int count;
    while (!construction.sites.IsEmpty() && count < 300)
    {
      array<string> ids = {};
      foreach (StavkaHqSite site : construction.sites) ids.Insert(site.id);
      foreach (string id : ids) construction.SetBackSite(id, false, "smoke");
      count += ids.Count();
      LookNow(construction);
    }
    return count;
  }

  // Sites whose build failed: out while there is another and for ten minutes at
  // least, twice as long the second time, and back at once for a new base.
  void GivenUp(StavkaHqConstruction construction)
  {
    StavkaHqTruckSource trucks = StavkaHqConstruction.StavkaTruckSource();
    StavkaHqConstruction.RegisterTruckSource(null);
    LookNow(construction);
    int usual = construction.looked;
    StavkaHqSite first = construction.sites[0];
    construction.SetBackSite(first.id, false, "smoke");
    construction.SetBackPoint(first.position);
    LookNow(construction);
    bool beside;
    foreach (StavkaHqSite site : construction.sites) if (vector.DistanceXZ(site.position, first.position) < StavkaHqConstruction.NO_WAY_METRES) beside = true;
    Check(!beside && !Has(construction, first.id), "after a drive with no way, neither that site nor one beside it is offered", first.id + "; " + Sites(construction));
    StavkaHqSetback place = construction.failedSites.Get(first.id);
    float wait = place.until - StavkaHqConstruction.Now();
    construction.noWay[0].until = 0;
    place.until = 0;
    LookNow(construction);
    bool early = Has(construction, first.id);
    int others = GiveUpAll(construction);
    Check(!early, "a site given up is not back while there is another, although its time is over", others.ToString() + " others");
    Check(construction.shortSteps && construction.looked > usual, "shorter steps are looked at when no other point is left", usual.ToString() + " points before, " + construction.looked.ToString() + " with them");
    LookNow(construction);
    Check(construction.sites.Count() == 1 && Has(construction, first.id), "it is back when no other site is left and its time is over", Sites(construction));
    construction.SetBackSite(first.id, false, "smoke");
    construction.SetBackPoint(first.position);
    float second = place.until - StavkaHqConstruction.Now();
    Check(Math.Round(wait) == StavkaHqConstruction.SETBACK_SECONDS && Math.Round(second) == wait * 2, "it is out twice as long after the second failure", Math.Round(wait).ToString() + " s, then " + Math.Round(second).ToString() + " s");
    LookNow(construction);
    LookNow(construction);
    Check(construction.siteless && construction.sites.IsEmpty(), "with every site given up none is offered, and the log says why", construction.TurnedDown());
    construction.SetBackSite(first.id, true, "smoke");
    construction.NewRelay(-1);
    LookNow(construction);
    LookNow(construction);
    Check(!construction.siteless && !construction.sites.IsEmpty(), "with a new base to drive from they are back at once", Sites(construction));
    GiveUpAll(construction);
    construction.NewRelay(-2);
    LookNow(construction);
    int back;
    foreach (string id, StavkaHqSetback given : construction.failedSites) if (!given.off) back++;
    Check(place.off && back == construction.failedSites.Count() - 1, "a site where supplies were lost stays out for the match, whatever comes back", back.ToString() + " back");
    construction.failedSites.Clear();
    construction.noWay.Clear();
    construction.lookAt = 0;
    StavkaHqConstruction.RegisterTruckSource(trucks);
    LookNow(construction);
  }

  // Every site is refused by the truck source, which looks at the roads only.
  void NoWayAnywhere(StavkaHqConstruction construction)
  {
    StavkaHqTruckSource trucks = StavkaHqConstruction.StavkaTruckSource();
    ref map<string, bool> barred = construction.barred;
    ref map<string, bool> noRoad = construction.noRoad;
    construction.barred = new map<string, bool>();
    construction.noRoad = new map<string, bool>();
    StavkaHqChoicesTrucks refusing = new StavkaHqChoicesTrucks();
    StavkaHqConstruction.RegisterTruckSource(refusing);
    int looks;
    while (refusing.doubted.IsEmpty() && looks < 300)
    {
      LookNow(construction);
      looks++;
    }
    bool none = construction.sites.IsEmpty();
    for (int i = 0; i < 4; i++) LookNow(construction);
    Check(none && !construction.sites.IsEmpty(), "when the truck source finds no way to any site, they are offered all the same, so that a drive tells", refusing.doubted.Count().ToString() + " refused; " + Sites(construction));
    construction.barred = barred;
    construction.noRoad = noRoad;
    StavkaHqConstruction.RegisterTruckSource(trucks);
    LookNow(construction);
  }

  // What each end of a delivery or a build says against its site.
  void Verdicts(StavkaHqConstruction construction)
  {
    StavkaHqTruckSource trucks = StavkaHqConstruction.StavkaTruckSource();
    StavkaHqChoicesTrucks ended = new StavkaHqChoicesTrucks();
    StavkaHqConstruction.RegisterTruckSource(ended);
    StavkaHqBuild build = new StavkaHqBuild();
    string said = Said(construction, ended, build, "stuck", -1) + Said(construction, ended, build, "no_squad", -1) + Said(construction, ended, build, "lost", -1) + Said(construction, ended, build, "no_truck", 300);
    Check(said == "0000", "a truck that never left, a crew that could not board, and a truck or a crew lost before the last leg say nothing against the site", said);
    said = Said(construction, ended, build, "stuck", 1092) + Said(construction, ended, build, "unreachable", 33);
    Check(said == "11", "a truck stuck on its last leg, or with no way for the last metres, gives the site up only the second time", said);
    said = Said(construction, ended, build, "lost", 300) + Said(construction, ended, build, "no_squad", 300) + Said(construction, ended, build, "the truck was destroyed", 25) + Said(construction, ended, build, "the truck is gone", 0);
    Check(said == "1111", "so does a truck or a crew lost on the last leg or at the site", said);
    said = Said(construction, ended, build, "unreachable", 84);
    Check(said == "2", "a drive with no way that ends 84 m short gives the site up", said);
    array<string> reasons = {"player_in_truck", "not_enough_supplies", "other_orders", "no_crew_at_truck", "obstructed", "slope"};
    said = "";
    foreach (string reason : reasons)
    {
      build.blocked = reason;
      said += Said(construction, ended, build, "stalled_" + reason, -1);
    }
    Check(said == "000122", "240 s without a placement count against the site only when its own ground is in the way", said);
    build.blocked = "";
    build.payment = "paid";
    said = Said(construction, ended, build, "lost", -1);
    Check(said == "2", "a site where supplies were lost is given up", said);
    StavkaHqConstruction.RegisterTruckSource(trucks);
  }

  static string Said(StavkaHqConstruction construction, StavkaHqChoicesTrucks ended, StavkaHqBuild build, string why, float left)
  {
    ended.left = left;
    return construction.Verdict(build, why).ToString();
  }

  // The notes of a site's label: at first only whether a base there brings its
  // control point into radio reach, the player's mark while the
  // base it leads to needs a player, and both whole after a name too long.
  void Marks(StavkaHqConstruction construction, StavkaHqSite site)
  {
    string label = Label(construction, site);
    SCR_CampaignMilitaryBaseComponent target = bridge.registry.bases.Get(site.targetId);
    if (!Check(target != null, "the site leads to a base the registry knows", site.targetId)) return;
    float gap = vector.DistanceXZ(site.position, target.GetOwner().GetOrigin());
    string note = " m)";
    if (gap <= 993) note += NOTE_REACH;
    Check(label.EndsWith(note), "before a build toward its base failed, a site's label only says whether a base there brings it into radio reach", Math.Round(gap).ToString() + " m: " + label);
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(bridge.registry.bases.Get(site.targetId));
    if (!Check(seizing != null, "the site leads to a base that can be seized", site.targetId)) return;
    bool required = seizing.StavkaRequiresPlayer();
    seizing.StavkaRequirePlayer(true);
    label = Label(construction, site);
    Check(label.EndsWith(NOTE_PLAYERS), "a site that leads to a base only players can take says so", label);
    StavkaHqSite named = new StavkaHqSite();
    named.id = "establish:smoke";
    named.targetId = site.targetId;
    named.targetName = "A base whose name alone is as long as a label may be, so that it has to give way and the note after it does not have to";
    label = Label(construction, named);
    Check(label.Length() <= 128 && label.EndsWith(NOTE_PLAYERS), "a long base name is cut and the note is not", label.Length().ToString() + " bytes: " + label);
    seizing.StavkaRequirePlayer(required);
  }

  static string Label(StavkaHqConstruction construction, StavkaHqSite site)
  {
    string label;
    JsonLoadContext context = new JsonLoadContext();
    if (context.LoadFromString(construction.OptionJson(site))) context.ReadValue("label", label);
    return label;
  }

  void Counted(StavkaHqConstruction construction, StavkaHqBuild build)
  {
    string note = "1 build toward it failed";
    if (failures > 1) note = failures.ToString() + " builds toward it failed";
    int toward;
    string wrong;
    foreach (string id, StavkaHqSite site : construction.known)
    {
      string label = Label(construction, site);
      if (site.targetId == targetId) toward++;
      if (label.Contains(note) != (site.targetId == targetId)) wrong = label;
    }
    Check(build.done && toward > 0 && wrong.IsEmpty(), "after " + failures.ToString() + " failed build(s) toward " + targetId + " every site toward it says so, and no other", build.taskId + " ended " + build.doneWhy + "; " + toward.ToString() + " of " + construction.known.Count().ToString() + " sites; " + wrong);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-choices-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqChoicesSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
