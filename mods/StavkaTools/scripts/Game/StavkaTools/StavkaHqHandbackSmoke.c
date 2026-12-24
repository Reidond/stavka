// The commander role taken while an Establish task is open, then given back,
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqHandback 1
//   [-stavkaSmokeHqFaction US|USSR]            (default US)
//   [-stavkaSmokeHqHandbackCase drive|hangs|layout|charge|boarded|unread|abandoned]
//                                              (default: drive and layout, in this order)
//   [-stavkaSmokeHqHandbackBy outage|visit]    (default: a player takes the role)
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
//           left alone. Once the assignee is off it, an Establish option must
//           be offered again or the task be at work again.
//   layout  the role is taken with a paid layout partly built. Once it is
//           back, the same layout must be worked on again and be built, with
//           the one charge it had.
//   charge  the role is taken after the game charged a layout and before
//           Stavka read that charge. The game charges a frame after the
//           placement and Stavka reads it at its next tick, a second later at
//           most; the fixture looks every frame and holds that tick back until
//           construction has heard of the takeover (SIMULATED: the gap held
//           open). The charge must be read all the same: nothing marks the run
//           invalid, placement is not disabled, and once the role is back the
//           same layout is built.
//   boarded  no takeover: in that same gap the truck source says a player got
//           into the truck (SIMULATED: StavkaHqConstruction.TruckUnavailable,
//           the call logistics makes). The charge must be read, and the build
//           must go on and be built.
//   unread  as boarded, but a frame earlier, before the game has charged. The
//           build cannot be judged yet: Stavka stops on it, reads the charge
//           when it comes and builds the same layout.
//   abandoned  as drive, but the assignee never leaves the task, a player's
//           HQ layout stands 60 m from Stavka's HQ point (SIMULATED: spawned
//           as the game's layout and told to the task as the game tells it of
//           a player's placement) and no player is anywhere. After the role
//           came back the role is taken once more, for longer than 600 s: the
//           task must stay. From the second return on it is left alone for
//           600 s (StavkaHqConstruction.LEFT_SECONDS), then Stavka cancels it
//           through the game. The layout must still stand, and no Establish
//           option may lie within the game's base distance of it.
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
  static const float ASSIGNED_SECONDS = 15;
  // How long Stavka has to work on the task again or offer another one.
  static const float AGAIN_SECONDS = 180;
  // The truck is on its way once it covered this much.
  static const float UNDER_WAY = 20;
  static const int CATALOG = 500;
  // abandoned: how long a task nobody comes to is left alone (the addon's
  // LEFT_SECONDS), and how much later its end may be seen.
  static const float ABANDONED_SECONDS = 600;
  static const float ABANDONED_MARGIN = 30;
  // abandoned: how far from Stavka's HQ point the player's layout stands.
  static const float STAND_IN_METRES = 60;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  bool wantDrive = true;
  bool wantLayout = true;
  bool wantCharge;
  bool abandoned;
  // hangs: the drive case, FORCED: the first soldier of the crew told to get
  // out gets a get-out that never ends (StavkaHqStays.c), once. One order
  // leaves him in the truck; the same order given again gets him out.
  bool hangs;
  // boarded | unread: the truck is taken in the gap instead of the role.
  string gapCase;
  // abandoned: the player's layout, and whether the role was taken again.
  SCR_CampaignBuildingCompositionComponent standIn;
  bool visited;
  // charge: Stavka's tick is held back, and since when.
  bool holding;
  float heldAt;
  bool outage;
  bool visit;
  float hold = HOLD_SECONDS;
  float lentAt;
  string crew;
  string visitFault;
  bool wentOn;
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
      if (named == "boarded" || named == "unread") gapCase = named;
      wantCharge = named == "charge" || !gapCase.IsEmpty();
      abandoned = named == "abandoned";
      hangs = named == "hangs";
      wantDrive = named != "layout" && !wantCharge;
      wantLayout = named != "drive" && !wantCharge && !abandoned && !hangs;
    }
    string by;
    if (System.GetCLIParam("stavkaSmokeHqHandbackBy", by)) visit = by == "visit";
    outage = by == "outage" || visit;
    string lent;
    if (outage && System.GetCLIParam("stavkaSmokeHqHandbackLent", lent) && lent.ToInt() > 0) hold = lent.ToInt();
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
    Log("faction " + engine + ", drive " + wantDrive.ToString() + ", layout " + wantLayout.ToString() + ", charge " + wantCharge.ToString() + ", abandoned " + abandoned.ToString() + ", wall " + wall.ToString() + " s; the takeovers are simulated.");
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

  // A paid layout stands at the takeover.
  bool Laid()
  {
    return which == "layout" || which == "charge";
  }

  // charge: the frames in which the game has charged the layout and Stavka has
  // not read it. Looked for every frame; Stavka's tick is held back from the
  // takeover until construction has heard of it, five seconds at most.
  void Gap(float now)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    if (holding)
    {
      if (live && !live.stopped && now - heldAt < 5) return;
      holding = false;
      StavkaHqConstruction.s_bStavkaHoldTick = false;
      Log("charge: construction heard of the takeover " + Math.Round((now - heldAt) * 1000).ToString() + " ms after it; its tick runs again.");
      return;
    }
    if (taskId.IsEmpty() || (phase != "drive" && phase != "site")) return;
    StavkaHqBuild build = Build();
    if (!build || build.done || build.payment != "pending") return;
    if (!gapCase.IsEmpty()) { Boarded(build, now); return; }
    if (build.charges == 0) return;
    wantCharge = false;
    holding = true;
    heldAt = now;
    StavkaHqConstruction.s_bStavkaHoldTick = true;
    SCR_CampaignBuildingLayoutComponent placed = StavkaHqConstruction.Layout(build.composition);
    if (placed) required = placed.GetToBuildValue();
    Log("charge: the game charged " + Math.Round(build.charged).ToString() + " for " + taskId + " " + Math.Round((now - build.placedAt) * 1000).ToString() + " ms after the placement, and Stavka has not read it (payment " + build.payment + "). SIMULATED: its next tick is held back until the takeover has landed.");
    Take("charge", build.truck, now);
  }

  // boarded, unread: the truck source reports a player in the truck, after the
  // game's charge (boarded) or in the frame before it (unread).
  void Boarded(StavkaHqBuild build, float now)
  {
    // boarded waits for the charge; unread is only the frames before it.
    bool charged = build.charges > 0;
    if (gapCase == "boarded" && !charged) return;
    if (gapCase == "unread" && charged) return;
    wantCharge = false;
    which = gapCase;
    truck = build.truck;
    layout = build.composition;
    Log(which + ": " + taskId + " was placed " + Math.Round((now - build.placedAt) * 1000).ToString() + " ms ago, " + build.charges.ToString() + " charge(s) by the game, payment " + build.payment + ". SIMULATED: the truck source says a player got into the truck.");
    StavkaHqConstruction.TruckUnavailable(engine, taskId, "player");
    box = StavkaHqConstruction.Supplies(truck);
    string valid = StavkaHqConstructionChecks.RunValid();
    string state = "payment " + build.payment + ", done " + build.done.ToString() + " " + build.doneWhy + ", given up " + build.closing.ToString();
    bool sound = valid.IsEmpty() && !build.closing;
    if (which == "boarded") sound = sound && build.payment == "paid" && !build.done;
    else sound = sound && build.payment == "pending" && build.takeBack;
    if (which == "boarded") Check(sound, "boarded: the charge is read although a player took the truck first: nothing is marked invalid and the build goes on", valid + " " + state);
    else Check(sound, "unread: a build whose charge has not come is not judged: nothing is marked invalid or given up, and it waits to be taken up again", valid + " " + state);
    if (!sound) { Finish("the truck taken before the charge was read ended the build"); return; }
    Enter("built", now);
  }

  // abandoned: SIMULATED: an HQ layout a player laid within the task's radius.
  // Spawned as construction spawns its own (the game's layout, services
  // offline) with no provider to charge, and told to the task as the game tells
  // it of a player's placement. Stavka did not place it.
  void StandIn(StavkaHqBuild build)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    SCR_CampaignBuildingManagerComponent manager = StavkaHqConstruction.Manager();
    SCR_EstablishBaseTaskEntity establish = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
    SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(truck);
    if (!live || !manager || !establish || !provider) return;
    Resource resource = Resource.Load(live.HqPrefab());
    if (!resource || !resource.IsValid()) return;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    Math3D.MatrixIdentity4(parameters.Transform);
    parameters.Transform[3] = build.placePos + Vector(STAND_IN_METRES, 0, 0);
    SCR_TerrainHelper.SnapAndOrientToTerrain(parameters.Transform, GetGame().GetWorld(), true);
    SCR_EditorLinkComponent.IgnoreSpawning(true);
    SCR_ServicePointComponent.SpawnAsOffline(true);
    IEntity spawned = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters);
    SCR_ServicePointComponent.SpawnAsOffline(false);
    SCR_EditorLinkComponent.IgnoreSpawning(false);
    if (!spawned) return;
    SCR_EditableEntityComponent editable = SCR_EditableEntityComponent.Cast(spawned.FindComponent(SCR_EditableEntityComponent));
    if (editable) establish.StavkaPlacedHq(manager.GetCompositionId(live.HqPrefab()), editable, provider);
    standIn = SCR_CampaignBuildingCompositionComponent.Cast(spawned.FindComponent(SCR_CampaignBuildingCompositionComponent));
    Log("SIMULATED: a player's HQ layout stands " + Math.Round(vector.DistanceXZ(spawned.GetOrigin(), build.placePos)).ToString() + " m from Stavka's HQ point for " + taskId + "; the task holds a layout Stavka did not place: " + establish.StavkaOthersHq().ToString() + ".");
  }

  // abandoned: the player's layout as the game holds it, or what is wrong.
  string StandInFault()
  {
    if (!standIn || !standIn.GetOwner()) return "the player's layout is gone";
    if (standIn.IsCompositionSpawned()) return "the player's layout was built";
    SCR_CampaignBuildingManagerComponent manager = StavkaHqConstruction.Manager();
    array<SCR_CampaignBuildingCompositionComponent> hqs;
    if (manager) hqs = manager.GetHQBuildingCompositions();
    if (!hqs || !hqs.Contains(standIn)) return "the game no longer lists the player's layout";
    return "";
  }

  // abandoned: an Establish option within the game's base distance of the
  // player's layout, or "".
  string NearStandIn()
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engine);
    SCR_CampaignFactionCommanderHandlerComponent handler = SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
    if (!live || !handler || !standIn || !standIn.GetOwner()) return "unreadable";
    foreach (StavkaHqSite site : live.listed)
    {
      float away = vector.DistanceXZ(site.position, standIn.GetOwner().GetOrigin());
      if (away <= handler.GetBaseMinDistance(SCR_ECampaignBaseType.BASE)) return site.id + " lies " + Math.Round(away).ToString() + " m from it, the game's base distance is " + handler.GetBaseMinDistance(SCR_ECampaignBaseType.BASE).ToString() + " m";
    }
    return "";
  }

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
    if (hangs && which == "drive" && riders)
    {
      SCR_AIGetOutVehicle.s_StavkaCrew = riders;
      SCR_AIGetOutVehicle.s_StavkaStays = null;
      SCR_AIGetOutVehicle.s_StavkaHangs = 1;
      SCR_AIGetOutVehicle.s_StavkaLabel = "[StavkaHqHandbackSmoke] drive";
      Log("drive: FORCED: the first get-out of one soldier of " + crew + " will never end.");
    }
    if (outage)
    {
      lentAt = now;
      wire.mode = "degraded";
      Log("SIMULATED: the Commander has no model (mode degraded).");
      Enter("lending", now);
      return;
    }
    Read();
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
      if (hangs)
      {
        bool hung = SCR_AIGetOutVehicle.s_StavkaStays && SCR_AIGetOutVehicle.s_StavkaHangs == 0;
        SCR_AIGetOutVehicle.s_StavkaCrew = null;
        Check(hung, "drive: FORCED: the first get-out of one soldier of the crew never ended");
        Check(!riding && told == 2, "drive: a soldier whose get-out hangs is out after the same order given again", told.ToString() + " get-out order(s), riding " + riding.ToString() + ", on foot " + Math.Round(onFootAt - phaseAt).ToString() + " s after the takeover");
      }
      else Check(!riding && told >= 1 && told <= StavkaHqSquads.GET_OUT_TRIES, "drive: the crew leaves the truck to whoever commands now, on its last order", told.ToString() + " get-out order(s), riding " + riding.ToString() + ", on foot " + Math.Round(onFootAt - phaseAt).ToString() + " s after the takeover");
    }
    else if (which == "charge") Log("charge: " + told.ToString() + " get-out order(s) for the crew, riding " + riding.ToString() + ".");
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
    if (which == "charge")
    {
      StavkaHqBuild taken = Build();
      string valid = StavkaHqConstructionChecks.RunValid();
      bool chargeRead = valid.IsEmpty() && taken.payment == "paid";
      Check(chargeRead, "charge: the charge is read although the role was taken first: nothing is marked invalid and placement is not disabled", valid + " payment " + taken.payment + ", " + taken.charges.ToString() + " charge(s), " + Math.Round(taken.charged).ToString() + " taken");
      if (!chargeRead) { Finish("the takeover before the charge was read ended building"); return; }
    }
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    IEntity soldier = Soldier();
    if (which == "drive" && task && soldier)
    {
      assignee = SCR_TaskExecutor.FromEntity(soldier);
      task.AddTaskAssignee(assignee, false);
      Log("SIMULATED: a soldier is an assignee of " + taskId + " (" + task.GetTaskAssigneeCount().ToString() + " in all).");
    }
    if (abandoned && Build()) StandIn(Build());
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
    if (abandoned)
    {
      Check(standIn != null && StandInFault().IsEmpty(), "abandoned: a player's unbuilt HQ layout stands at the task", StandInFault());
      float again = ABANDONED_SECONDS + 15;
      Log("abandoned: the assignee stays on " + taskId + " and no player is anywhere. The role is taken once more, for " + again.ToString() + " s.");
      SetCommander(FAKE_PLAYER_ID);
      Enter("visit", now);
      return;
    }
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (task) task.RemoveTaskAssignee(assignee, false);
    assignee = null;
    Log("SIMULATED: the assignee is off " + taskId + ".");
    Enter("again", now);
  }

  // abandoned: the role is held again for longer than the wait. The task
  // stays, and the wait starts anew when the role is back.
  void Visit(StavkaHq hq, float now)
  {
    if (now - phaseAt < ABANDONED_SECONDS + 15) return;
    Check(TaskLive() && hq.seat == "player", "abandoned: while a player holds the role again the task stays, however long", Math.Round(now - phaseAt).ToString() + " s, seat " + hq.seat);
    visited = true;
    SetCommander(SCR_Faction.AI_COMMANDER_ID);
    backAt = now;
    assignedFault = "";
    Enter("left", now);
  }

  // abandoned: left alone until ABANDONED_SECONDS after the role came back,
  // then ended by Stavka.
  void Left(StavkaHq hq, float now)
  {
    float since = now - backAt;
    StavkaHqBuild build = Build();
    if (TaskLive())
    {
      if (assignedFault.IsEmpty() && !build.done) assignedFault = "Stavka works on " + taskId + " again";
      if (since <= ABANDONED_SECONDS + ABANDONED_MARGIN) return;
      string offered = "none";
      if (Establish(hq)) offered = Establish(hq).id;
      Check(false, "abandoned: a task whose assignee never comes is given up after " + ABANDONED_SECONDS.ToString() + " s", taskId + " is still live " + Math.Round(since).ToString() + " s after the role came back; Establish option: " + offered);
      Finish("the abandoned task still holds the side's one Establish task");
      return;
    }
    Check(since >= ABANDONED_SECONDS - 5 && assignedFault.IsEmpty(), "abandoned: until then the task is left alone, counted from the last time the role came back", "it ended " + Math.Round(since).ToString() + " s after the role came back; " + assignedFault);
    Check(StandInFault().IsEmpty(), "abandoned: the player's layout is not touched", StandInFault());
    Check(true, "abandoned: a task whose assignee never comes is given up after " + ABANDONED_SECONDS.ToString() + " s", taskId + " ended " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + " (" + build.doneDetail + ")");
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
    if (abandoned) reason += " and no player was at it for " + ABANDONED_SECONDS.ToString() + " s";
    if (wire.Saw("/api/tick", "\"outcome\":\"cancelled\",\"reason\":\"Stavka cancelled it: " + reason + "\"}")) endTold = true;
    bool settled = hq.InControl() && (now - phaseAt >= 10 || !TaskLive());
    if (outage && !settled) { Late(now, AGAIN_SECONDS, label, "the seat is not Stavka's again"); return; }
    // Four soldiers finish a layout in seconds: it may be built by now.
    StavkaHqBuild finished = Build();
    if (Laid() && finished && finished.doneWhy == "placed_built")
    {
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + taskId + " is built");
      Check(finished.composition == layout && finished.charges == 1, which + ": it is the same layout, with its one charge", finished.charges.ToString() + " charge(s), " + finished.charged.ToString());
      Enter("built", now);
      return;
    }
    if (outage && !visit && hold < LENT_SECONDS && !wentOn)
    {
      wentOn = true;
      Check(!crew.IsEmpty() && work.StartsWith(crew + " "), which + ": after " + hold.ToString() + " s lent the same squad goes on with the same task", "was " + crew + " for " + taskId + "; now: " + work);
    }
    if (option && !TaskLive() && hq.InControl())
    {
      // The tick that says so follows the end.
      if (which == "drive" && !endTold && now - phaseAt < TASK_SECONDS) return;
      if (which == "drive") Check(endTold, "drive: the Commander is told that Stavka cancelled the task, and why");
      Check(true, label, Math.Round(now - phaseAt).ToString() + " s: " + taskId + " ended " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId) + ", offered " + option.id);
      Check(Math.AbsFloat(StavkaHqConstruction.Supplies(truck) - box) < 0.5, which + ": the truck still holds what it had", box.ToString() + " -> " + StavkaHqConstruction.Supplies(truck).ToString());
      if (abandoned) Check(NearStandIn().IsEmpty(), "abandoned: no Establish option lies within the game's base distance of the player's unbuilt layout", NearStandIn() + "; offered " + option.id);
      if (Laid())
      {
        Check(false, which + ": the paid layout is worked on again", "its task ended instead");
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
      Check(build.composition == layout && build.charges == 1, which + ": it is the same layout, with its one charge", build.charges.ToString() + " charge(s), " + build.charged.ToString());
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
    if (wantCharge || holding) Gap(now);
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
    if (phase == "visit") { Visit(hq, now); return; }
    if (phase == "left") { Left(hq, now); return; }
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
    if (which == "drive" && !wantLayout && !wantDrive && crewed && stage == "to_site")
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
    if (wantCharge && build.payment == "paid") { Finish("Stavka read the charge before the fixture saw it"); return; }
    if (wantLayout && build.payment == "paid" && build.actions > 0 && placed && reached > 0 && reached < required)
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
    string since = "the takeover";
    if (!gapCase.IsEmpty()) since = "a player took the truck";
    if (build.closing && build.doneWhy != "placed_built")
    {
      Check(false, which + ": the HQ is built after " + since + " and the game makes its base", "Stavka gave the build up: " + build.doneWhy + " (" + build.doneDetail + "), payment " + build.payment);
      Finish("the build was given up");
      return;
    }
    string why = StavkaHqConstructionChecks.Built(engine, taskId);
    if (!why.IsEmpty() || build.doneWhy != "placed_built")
    {
      Late(now, BUILT_SECONDS, which + ": the HQ is built after " + since + " and the game makes its base", why + " " + build.doneWhy);
      return;
    }
    Check(true, which + ": the HQ is built after " + since + " and the game makes its base", taskId + " " + StavkaHqConstructionChecks.TaskOutcome(engine, taskId));
    string paid = StavkaHqConstructionChecks.Paid(engine, taskId, CATALOG);
    Check(paid.IsEmpty() && build.charges == 1, which + ": it was paid once", paid + build.charges.ToString() + " charge(s), " + build.charged.ToString());
    float left = StavkaHqConstruction.Supplies(truck);
    if (gapCase.IsEmpty()) Check(Math.AbsFloat(left - box) < 0.5, which + ": the truck's box did not change after the takeover", box.ToString() + " -> " + left.ToString());
    else Check(build.composition == layout, which + ": it is the layout that stood when the truck was taken");
    string valid = StavkaHqConstructionChecks.RunValid();
    Check(valid.IsEmpty(), "no build marked the run invalid", valid);
    Finish("the paid layout was finished");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    StavkaHqConstruction.s_bStavkaHoldTick = false;
    if (wantCharge) Unproven("charge: the takeover or the lost truck between the placement and Stavka's reading of the charge", why);
    if (abandoned && !visited) Unproven("abandoned: the role taken once more while the task waits", why);
    if (wantDrive) Unproven("drive: the takeover with the truck on its way", why);
    if (wantLayout) Unproven("layout: the takeover with a paid layout under construction", why);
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

// charge: the handback run holds construction's tick back for the moment of a
// takeover (StavkaHqHandbackSmoke.Gap). Nothing else of it changes.
modded class StavkaHqConstruction
{
  static bool s_bStavkaHoldTick;

  override void Tick()
  {
    if (s_bStavkaHoldTick) return;
    super.Tick();
  }
}
