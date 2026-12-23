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
// - two builds toward one control point that fail. The tasks are the game's,
//   made by selections; the failure is the truck source's own report.
// The result is $profile:stavka-hq-choices-smoke-result.json.
class StavkaHqChoicesSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  static const float OPTION_SECONDS = 120;
  static const float TASK_SECONDS = 30;
  static const float WALL_SECONDS = 10 * 60;
  // What a site's label adds when a base there has its control point in the
  // 1000 m a new base's radio reaches, wherever the game puts the base: up to
  // 7 m from the site.
  static const string NOTE_REACH = "; brings it into radio reach";
  // The two other notes a site's label may carry, at their longest.
  static const string NOTE_PLAYERS = "; only players can take it";

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | truck | option | task
  string phase = "settle";
  float phaseAt;
  // The control point the failed builds were to reach, and how many failed.
  string targetId;
  int failures;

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
        Enter("option", now);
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
      if (failures == 0) { targetId = site.targetId; Marks(construction, site); }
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
      if (failures == 2) { Finish("complete"); return; }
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
