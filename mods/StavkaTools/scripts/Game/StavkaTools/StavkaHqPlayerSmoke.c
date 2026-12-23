// The commander handoff with a real player, enabled only by the authority's
// start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqPlayer 1
//   [-stavkaSmokeHqFaction US|USSR]   (default US: the player's side)
//   [-stavkaSmokeMinutes N]           (default 30; the wall on world time)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network
// to the Commander, no credentials, no model: the side's bridge is a real
// StavkaRuntime that declares hq_squads and hq_construction, and only its
// transport is the acceptance fixture (StavkaFixtureTransport).
//
// It gets AI squads working on native tasks, then waits for a player on a
// real client to take the commander role at a command post sign and to
// withdraw there. It never sets the commander, never votes and never moves a
// player: it only listens to the game's own events and reads what the bridge
// sent. A role change without the game's vote by a connected remote player of
// this side is a failure, not a handoff. Whatever was not observed is
// reported UNPROVEN, so with no player the run ends inconclusive at the wall.
//
// The fixture's policy is the Commander's part: one Seize task AI squads can
// complete (the farthest listed), then one Establish task if listed, and the
// next when no Seize task of its own is live. It selects nothing until a
// living player of the side stands at a command post sign, because squads can
// take a near base within minutes. So the player chooses the moment: at once,
// with Stavka's second recruitment still due, or later, with an Establish crew
// out too. If none has come at half the wall it selects anyway, so a run
// without a player still shows crews at work.
//
// Changed for the operator, in this run only: the time of day is set to 10:00
// (the world starts at a random hour and the sign cannot be found at night),
// and the log gives the player's distance and bearing to the sign.
//
// The result is $profile:stavka-hq-player-smoke-result.json.
class StavkaHqPlayerSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  // At the sign: close enough to use it.
  static const float NEAR_SIGN = 3;
  static const float SIGN_SEARCH = 300;
  static const float SELECT_SECONDS = 10;
  // The seat is refreshed once a second and a tick goes out every 250 ms.
  static const float SEAT_SECONDS = 5;
  // A hold shorter than this proves little: one recruitment interval
  // (StavkaHqSquads.RECRUIT_SECONDS) and many ticks have to pass in it.
  static const float HOLD_SECONDS = 20;
  static const int HOLD_TICKS = 20;
  static const float RESUME_SECONDS = 240;
  static const string HELD_COMMAND = "hq-player-smoke-held";

  // What a complete run settles, in order. One that is never settled ends
  // UNPROVEN.
  static const string P_WORK = "before: Stavka controls the seat and at least one squad is at work";
  static const string P_PLAYER = "a connected remote player of this side took the role by the game's own vote";
  static const string P_FIRST = "the first tick with a player in the seat carries no crew at work";
  static const string P_TASKS = "the first tick with a player in the seat lists the same task ids and no option";
  static const string P_HOLD = "while the player holds the role: no crew at work and no new task on any tick";
  static const string P_ORDERS = "while the player holds the role: no Stavka order, recruitment, build or charge";
  static const string P_REFUSED = "a selection sent while the player holds the role is refused";
  static const string P_SQUADS = "the squads stay in the world";
  static const string P_WITHDRAW = "the same player gave the role back by the game's own withdraw";
  static const string P_BACK = "the seat is Stavka's again under the same connection and grant";
  static const string P_RESUME = "the squads are at work for Stavka again";
  // Only when an Establish task of Stavka's was open at the takeover.
  static const string P_ESTABLISH = "the Establish task open at the takeover no longer keeps Stavka from building a base";

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  ref map<string, bool> settled = new map<string, bool>();
  bool failed;
  bool done;
  float wall = 30 * 60;
  float startedAt = -1;
  float lastStep;
  float lastStatus;
  // settle | control | work | held | back
  string phase = "settle";
  float phaseAt;

  // The command post signs near the side's HQ.
  ref array<IEntity> signs = {};
  bool playerNear;
  // The fixture's policy.
  int sequence;
  float nextSelect;
  bool establishAsked;
  bool selecting;

  // The game's last vote of each kind, as its voting manager reported it.
  int volunteer = -1;
  int withdrew = -1;

  // The hq part of the last tick seen, and how many ticks were seen.
  int ticks;
  string lastHq;
  bool crewReady;
  // The last tick with a crew at work, kept for a run no player joins.
  string hqAtWork;

  // The takeover, read when the game changed the commander.
  int player = -1;
  float takenAt = -1;
  string hqBefore;
  ref StavkaHqPlayerCounters atTakeover;
  ref array<ref StavkaHqSquad> squadsBefore = {};
  ref array<int> aliveBefore = {};
  // The first tick that says a player holds the seat.
  string firstPlayer;
  float firstPlayerAt = -1;
  int staleTicks;
  // The hold.
  int heldTicks;
  int crewTicks;
  int newTaskTicks;
  int waypointSteps;
  string holdFault;
  bool heldAsked;
  bool recruitDue;
  float recruitSupplies;
  bool holdLogged;
  // The withdraw.
  float leftAt = -1;
  bool leftConnected;
  ref StavkaHqPlayerCounters atLeave;
  float vacantAt = -1;
  int retaken;
  // The Establish task Stavka worked on at the takeover, or "".
  string establishOpen;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqPlayer", value) && value == "1";
  }

  void StavkaHqPlayerSmoke()
  {
    string which;
    if (System.GetCLIParam("stavkaSmokeHqFaction", which) && which == "USSR") engine = "USSR";
    string minutes;
    if (System.GetCLIParam("stavkaSmokeMinutes", minutes) && minutes.ToInt() > 0) wall = minutes.ToInt() * 60;
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqConstruction = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-player-smoke";
    shared.missionId = "everon-hq-player-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig side = shared.Side(engine);
    side.hqSquads = true;
    side.hqConstruction = true;
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(side)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
    // Listeners only.
    if (StavkaHq.Handler()) StavkaHq.Handler().GetOnFactionCommanderChanged().Insert(OnCommanderChanged);
    SCR_VotingManagerComponent voting = SCR_VotingManagerComponent.GetInstance();
    if (voting) voting.GetOnVote().Insert(OnVote);
    Check(StavkaHq.Handler() != null && voting != null, "the game's commander role and voting are there to listen to");
    Print("[StavkaHqPlayerSmoke] faction " + engine + ", wall " + wall.ToString() + " s.", LogLevel.NORMAL);
  }

  // ---------------------------------------------------------------- results

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqPlayerSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqPlayerSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    settled.Set(label, true);
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqPlayerSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    settled.Set(label, true);
  }

  void Log(string line)
  {
    Print("[StavkaHqPlayerSmoke] " + Math.Round(Now()).ToString() + " s: " + line, LogLevel.NORMAL);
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

  // ---------------------------------------------------------------- the wire

  // The hq object of a tick body; it is the last thing in it.
  static string HqOf(string body)
  {
    int at = body.IndexOf("\"hq\":{");
    if (at < 0) return "";
    return body.Substring(at, body.Length() - at);
  }

  // Any task whose activity names a group or a stage of work.
  static bool CrewAtWork(string hqJson)
  {
    foreach (string stage : {"moving", "holding", "capturing", "building"})
    {
      if (hqJson.Contains("\"stage\":\"" + stage + "\"")) return true;
    }
    string key = "\"activity\":{\"groups\":";
    int at = hqJson.IndexOf(key);
    while (at >= 0)
    {
      int digit = at + key.Length();
      if (digit < hqJson.Length() && hqJson.Get(digit) != "0") return true;
      at = hqJson.IndexOfFrom(digit, key);
    }
    return false;
  }

  static void TaskIds(string hqJson, notnull array<string> into)
  {
    into.Clear();
    string key = "\"task_id\":\"";
    int at = hqJson.IndexOf(key);
    while (at >= 0)
    {
      int start = at + key.Length();
      int end = hqJson.IndexOfFrom(start, "\"");
      if (end < 0) return;
      into.Insert(hqJson.Substring(start, end - start));
      at = hqJson.IndexOfFrom(end, key);
    }
  }

  // The task ids of `json` that `known` does not list.
  static string NewTasks(string json, string known)
  {
    array<string> ids = {};
    array<string> old = {};
    TaskIds(json, ids);
    TaskIds(known, old);
    string fresh;
    foreach (string id : ids)
    {
      if (!old.Contains(id)) fresh += id + ";";
    }
    return fresh;
  }

  // The tasks array of an hq object, for the log.
  static string TasksText(string hqJson)
  {
    int at = hqJson.IndexOf("\"tasks\":");
    if (at < 0) return "no tasks";
    return StavkaHqDualSmoke.Head(hqJson.Substring(at, hqJson.Length() - at), 700);
  }

  // The fixture answers at once, so the bridge sends at most one tick per
  // Update: every tick is read here, once.
  void Observe(float now)
  {
    int sent = wire.Count("/api/tick");
    if (sent == ticks) return;
    ticks = sent;
    string hqJson = HqOf(wire.Last("/api/tick"));
    lastHq = hqJson;
    bool byPlayer = hqJson.Contains("\"seat\":\"player\"");
    bool crew = CrewAtWork(hqJson);
    if (takenAt < 0)
    {
      // Before a takeover a crew counts once a soldier of it is alive.
      if (crew && Soldiers() == 0) crew = false;
      if (crew && phase == "work") hqAtWork = hqJson;
      if (crew && !crewReady && phase == "work") Log("READY: a crew is at work on the wire, a player may take the role now; " + TasksText(hqJson));
      if (!crew && crewReady) Log("no crew is at work any more; " + TasksText(hqJson));
      crewReady = crew;
      return;
    }
    if (leftAt < 0)
    {
      if (firstPlayerAt < 0 && !byPlayer) { staleTicks++; return; }
      if (firstPlayerAt < 0) { First(hqJson, now); return; }
      heldTicks++;
      if (!byPlayer) Fault("a tick says the seat is vacant");
      if (crew) { crewTicks++; Fault("a crew at work: " + TasksText(hqJson)); }
      string fresh = NewTasks(hqJson, firstPlayer);
      if (!fresh.IsEmpty()) { newTaskTicks++; Fault("new task " + fresh); }
      return;
    }
    if (byPlayer) return;
    if (vacantAt < 0)
    {
      vacantAt = now;
      Log("first tick with the seat vacant again, " + (now - leftAt).ToString() + " s after the game changed the role; " + TasksText(hqJson));
    }
    crewReady = crew;
  }

  // Keeps the first fault of the hold; the check reports it.
  void Fault(string what)
  {
    if (holdFault.IsEmpty()) holdFault = Math.Round(Now()).ToString() + " s: " + what;
  }

  // The first tick that says a player holds the seat, exactly as sent.
  void First(string hqJson, float now)
  {
    firstPlayer = hqJson;
    firstPlayerAt = now;
    heldTicks = 1;
    Log("first tick with a player in the seat, number " + ticks.ToString() + ", " + (now - takenAt).ToString() + " s after the game changed the role, " + staleTicks.ToString() + " tick(s) in between; " + TasksText(hqJson));
    bool crew = CrewAtWork(hqJson);
    if (crew) Check(false, P_FIRST, TasksText(hqJson));
    else if (!CrewAtWork(hqBefore)) Unproven(P_FIRST, "no crew was at work on the last tick before the takeover");
    else Check(true, P_FIRST, "before " + TasksText(hqBefore) + " | first " + TasksText(hqJson));
    array<string> before = {};
    TaskIds(hqBefore, before);
    string added = NewTasks(hqJson, hqBefore);
    string gone = NewTasks(hqBefore, hqJson);
    bool noOption = hqJson.Contains("\"options\":[]");
    if (added.IsEmpty() && noOption && !gone.IsEmpty() && EndedInGame(gone)) Unproven(P_TASKS, "the game ended " + gone + " in the same second");
    else Check(added.IsEmpty() && gone.IsEmpty() && noOption && !before.IsEmpty(), P_TASKS, before.Count().ToString() + " task(s); new " + added + " gone " + gone);
  }

  // Every id in this ";" list is a task the game no longer holds live.
  static bool EndedInGame(string ids)
  {
    array<string> parts = {};
    ids.Split(";", parts, true);
    foreach (string id : parts)
    {
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(id, false);
      if (task && (task.GetTaskState() == SCR_ETaskState.CREATED || task.GetTaskState() == SCR_ETaskState.ASSIGNED)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- the game's events

  void OnVote(EVotingType type, int value, int playerID)
  {
    if (type != EVotingType.COMMANDER && type != EVotingType.COMMANDER_WITHDRAW) return;
    Log("vote " + typename.EnumToString(EVotingType, type) + " by player #" + playerID.ToString() + " for #" + value.ToString() + ".");
    if (type == EVotingType.COMMANDER) volunteer = playerID;
    else withdrew = playerID;
  }

  // The game changed a faction's commander: everything the later checks
  // compare with is read here, before the bridge has seen it.
  void OnCommanderChanged(SCR_Faction faction, int commanderPlayerId)
  {
    if (done || !faction || faction.GetFactionKey() != engine) return;
    float now = Now();
    Log("the game's " + engine + " commander is now #" + commanderPlayerId.ToString() + ".");
    if (commanderPlayerId > 0)
    {
      if (takenAt >= 0) { retaken++; return; }
      Taken(commanderPlayerId, now);
      return;
    }
    if (takenAt < 0 || leftAt >= 0) return;
    Left(now);
  }

  void Taken(int id, float now)
  {
    player = id;
    takenAt = now;
    hqBefore = lastHq;
    atTakeover = Counters();
    squadsBefore.Clear();
    aliveBefore.Clear();
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    string list;
    if (executor)
    {
      foreach (StavkaHqSquad squad : executor.squads)
      {
        if (!squad.group || squad.alive <= 0) continue;
        squadsBefore.Insert(squad);
        aliveBefore.Insert(squad.alive);
        list += squad.id + " " + squad.phase + " " + squad.alive.ToString() + "; ";
      }
    }
    recruitDue = RecruitDue(executor);
    StavkaHqConstruction construction = StavkaHqConstruction.Peek(engine);
    if (construction)
    {
      foreach (StavkaHqBuild open : construction.builds)
      {
        if (!open.done) establishOpen = open.taskId;
      }
    }
    Log("takeover: squads " + list + atTakeover.Text() + "; a recruitment was due: " + recruitDue.ToString() + "; HQ supplies " + Math.Round(recruitSupplies).ToString() + ".");
    // Stavka in control until this change: granted, held, not released.
    bool control = phase == "work" && hqBefore.Contains("\"seat\":\"vacant\"") && bridge && bridge.hq && bridge.hq.granted && !bridge.hq.released;
    if (!control) Unproven(P_WORK, "the role was taken in phase " + phase + ", before Stavka was in control");
    else if (!CrewAtWork(hqBefore) || squadsBefore.IsEmpty()) Unproven(P_WORK, "Stavka was in control, but no crew was at work on the last tick before the takeover");
    else Check(true, P_WORK, list + TasksText(hqBefore));
    string refusal = PlayerRefusal(id);
    if (refusal.IsEmpty() && volunteer != id) refusal = "no vote by #" + id.ToString() + " was seen";
    Check(refusal.IsEmpty(), P_PLAYER, "#" + id.ToString() + " " + refusal);
    Enter("held", now);
  }

  // "" when this id is a player on a remote client, in this side, in a living
  // body; otherwise what is missing.
  string PlayerRefusal(int id)
  {
    PlayerManager players = GetGame().GetPlayerManager();
    if (!players || !players.IsPlayerConnected(id)) return "is not a connected player";
    PlayerController controller = players.GetPlayerController(id);
    if (!controller) return "has no player controller";
    if (!controller.GetRplIdentity().IsValid() || controller.GetRplIdentity() == RplIdentity.Local()) return "is not on a remote client";
    Faction faction = SCR_FactionManager.SGetPlayerFaction(id);
    if (!faction || faction.GetFactionKey() != engine) return "is not in " + engine;
    if (!StavkaHqSquads.Alive(players.GetPlayerControlledEntity(id))) return "controls no living character";
    return "";
  }

  void Left(float now)
  {
    leftAt = now;
    leftConnected = GetGame().GetPlayerManager().IsPlayerConnected(player);
    atLeave = Counters();
    float held = now - takenAt;
    Log("the role is given back after " + Math.Round(held).ToString() + " s; " + atLeave.Text() + ".");
    string span = Math.Round(held).ToString() + " s, " + heldTicks.ToString() + " ticks";
    bool enough = firstPlayerAt >= 0 && now - firstPlayerAt >= HOLD_SECONDS && heldTicks >= HOLD_TICKS;
    // What went wrong is a failure however short the hold was.
    if (!holdFault.IsEmpty()) Check(false, P_HOLD, holdFault + "; " + span);
    else if (!enough) Unproven(P_HOLD, "held only " + span);
    else Check(true, P_HOLD, span);
    string changed = atTakeover.Changed(atLeave);
    if (waypointSteps > 0) changed += " waypoints on Stavka's squads in " + waypointSteps.ToString() + " step(s)";
    string due = "; at the takeover a recruitment was due: " + recruitDue.ToString() + ", HQ supplies " + Math.Round(recruitSupplies).ToString() + " -> " + Math.Round(HomeSupplies()).ToString();
    if (!changed.IsEmpty()) Check(false, P_ORDERS, changed + due);
    else if (!enough) Unproven(P_ORDERS, "held only " + span);
    else Check(true, P_ORDERS, atLeave.Text() + due);
    if (!settled.Contains(P_REFUSED)) Refused(true);
    int kept, soldiers, soldiersBefore;
    foreach (int i, StavkaHqSquad squad : squadsBefore)
    {
      soldiersBefore += aliveBefore[i];
      if (!squad.group || squad.alive <= 0) continue;
      kept++;
      soldiers += squad.alive;
    }
    string count = kept.ToString() + " of " + squadsBefore.Count().ToString() + " squads, " + soldiers.ToString() + " of " + soldiersBefore.ToString() + " soldiers";
    if (kept > 0 && kept == squadsBefore.Count() && enough) Check(true, P_SQUADS, count);
    else Unproven(P_SQUADS, count + "; a squad that died in the hold cannot be told from one that was removed");
    if (withdrew == player && leftConnected) Check(true, P_WITHDRAW, "#" + player.ToString());
    else Unproven(P_WITHDRAW, "no withdraw vote by #" + player.ToString() + " was seen; connected " + leftConnected.ToString());
    Enter("back", now);
  }

  // ---------------------------------------------------------------- what Stavka did

  StavkaHqPlayerCounters Counters()
  {
    return StavkaHqPlayerCounters.Read(engine);
  }

  // The executor would recruit now if Stavka kept control: a live task AI
  // squads can complete is short of squads and the HQ can pay for one.
  bool RecruitDue(StavkaHqSquads executor)
  {
    recruitSupplies = HomeSupplies();
    if (!executor || executor.recruitHalted || executor.lastCost <= 0 || recruitSupplies < executor.lastCost) return false;
    foreach (string id, StavkaHqTask task : executor.tasks)
    {
      if (task.live && task.verdict == "can_capture" && executor.SquadsOn(id) < StavkaHqSquads.SQUADS_PER_TASK) return true;
    }
    return false;
  }

  int Soldiers()
  {
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    if (!executor) return 0;
    int count;
    foreach (StavkaHqSquad squad : executor.squads) count += squad.alive;
    return count;
  }

  // Waypoints on the squads Stavka had at the takeover. After the suspension
  // none is Stavka's, whichever layer gave it, but a squad's last order; the
  // operator gives none.
  int Waypoints()
  {
    int count;
    foreach (StavkaHqSquad squad : squadsBefore)
    {
      if (!squad.group) continue;
      array<AIWaypoint> waypoints = {};
      squad.group.GetWaypoints(waypoints);
      count += waypoints.Count();
      if (StavkaHqSquads.StavkaLastOrder(squad) && waypoints.Contains(squad.waypoint)) count--;
    }
    return count;
  }

  // The selection queued during the hold: its receipt has to say why.
  void Refused(bool last)
  {
    if (!heldAsked) { if (last) Unproven(P_REFUSED, "the hold was too short to send one"); return; }
    if (wire.Saw("/api/tick", StavkaHqDualSmoke.Receipt(HELD_COMMAND, "failed", "hq_seat_held_by_player"))) { Check(true, P_REFUSED, "hq_seat_held_by_player"); return; }
    if (wire.Saw("/api/tick", "{\"command_id\":" + StavkaWire.Quote(HELD_COMMAND) + ",\"status\":\"completed\"")) { Check(false, P_REFUSED, "it was completed"); return; }
    if (last) Unproven(P_REFUSED, "no receipt was sent before the role was given back");
  }

  // ---------------------------------------------------------------- the world

  SCR_CampaignMilitaryBaseComponent Home()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base && base.IsHQ() && StavkaHqSquads.OwnerOf(base) == engine) return base;
    }
    return null;
  }

  float HomeSupplies()
  {
    SCR_CampaignMilitaryBaseComponent home = Home();
    if (!home) return 0;
    return home.GetSupplies();
  }

  bool AddSign(IEntity entity)
  {
    if (entity.FindComponent(SCR_FactionCommanderSignupComponent) && !signs.Contains(entity)) signs.Insert(entity);
    return true;
  }

  void Daylight()
  {
    ChimeraWorld world = ChimeraWorld.CastFrom(GetGame().GetWorld());
    if (!world || !world.GetTimeAndWeatherManager()) return;
    world.GetTimeAndWeatherManager().SetTimeOfTheDay(10, true);
    Log("the time of day is set to 10:00 for the operator.");
  }

  // Where the side's players are from the nearest sign, by number, never by
  // name: metres, and degrees to turn right (+) or left (-) to face it.
  string Players()
  {
    playerNear = false;
    array<int> ids = {};
    PlayerManager players = GetGame().GetPlayerManager();
    players.GetPlayers(ids);
    string text;
    foreach (int id : ids)
    {
      Faction faction = SCR_FactionManager.SGetPlayerFaction(id);
      IEntity body = players.GetPlayerControlledEntity(id);
      if (!faction) { text += "#" + id.ToString() + " no faction; "; continue; }
      if (faction.GetFactionKey() != engine) { text += "#" + id.ToString() + " other side; "; continue; }
      if (!StavkaHqSquads.Alive(body)) { text += "#" + id.ToString() + " not deployed; "; continue; }
      IEntity nearest;
      float best = float.MAX;
      foreach (IEntity sign : signs)
      {
        if (!sign) continue;
        float distance = vector.Distance(sign.GetOrigin(), body.GetOrigin());
        if (distance < best) { best = distance; nearest = sign; }
      }
      if (!nearest) { text += "#" + id.ToString() + " deployed, no sign known; "; continue; }
      if (best <= NEAR_SIGN) playerNear = true;
      vector way = nearest.GetOrigin() - body.GetOrigin();
      float turn = Math.Atan2(way[0], way[2]) * Math.RAD2DEG - body.GetYawPitchRoll()[0];
      while (turn > 180) turn -= 360;
      while (turn < -180) turn += 360;
      text += string.Format("#%1 is %2 m from the sign, %3 m higher, turn %4; ", id, Math.Round(best * 10) / 10, Math.Round(way[1] * 10) / 10, Math.Round(turn));
    }
    if (text.IsEmpty()) return "no player";
    return text;
  }

  // ---------------------------------------------------------------- the policy

  void Policy(StavkaHq hq, float now)
  {
    if (now < nextSelect || !hq.InControl()) return;
    if (!selecting)
    {
      if (!playerNear && now - startedAt < wall / 2) return;
      selecting = true;
      if (playerNear) Log("a player is at the sign; the policy selects tasks from now on.");
      else Log("no player came to the sign by half the wall; the policy selects tasks anyway.");
    }
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    bool seizing;
    if (executor)
    {
      foreach (string id, StavkaHqTask task : executor.tasks)
      {
        if (task.live && task.verdict == "can_capture") seizing = true;
      }
    }
    SCR_CampaignMilitaryBaseComponent home = Home();
    StavkaHqOption chosen;
    float farthest = -1;
    foreach (StavkaHqOption option : hq.options)
    {
      if (option.kind == "establish")
      {
        // After a Seize crew is at work, or when no base can be seized.
        if (!chosen && !establishAsked && (seizing || farthest < 0)) chosen = option;
        continue;
      }
      if (seizing) continue;
      SCR_CampaignMilitaryBaseComponent base = bridge.registry.bases.Get(option.targetId);
      if (!base || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
      float distance = 0;
      if (home) distance = vector.DistanceXZ(home.GetOwner().GetOrigin(), base.GetOwner().GetOrigin());
      if (distance > farthest) { farthest = distance; chosen = option; }
    }
    if (!chosen) return;
    if (chosen.kind == "establish") establishAsked = true;
    sequence++;
    wire.Queue("hq-player-smoke-" + sequence.ToString(), chosen.id, hq.revision);
    nextSelect = now + SELECT_SECONDS;
    Log("the policy selects " + chosen.id + " (" + chosen.targetId + ") at r" + hq.revision.ToString() + ", " + Math.Round(farthest).ToString() + " m from the HQ.");
  }

  // ---------------------------------------------------------------- the run

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = Now();
    if (startedAt < 0)
    {
      startedAt = now;
      phaseAt = now;
      lastStep = now;
      Daylight();
    }
    Observe(now);
    if (now - startedAt > wall) { Finish("wall " + wall.ToString() + " s"); return; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (!bridge || !bridge.hq || !bridge.active) { Check(false, "the bridge keeps running"); Finish("the bridge stopped"); return; }
    StavkaHq hq = bridge.hq;
    string where = Players();
    // Often while a player walks to the sign, seldom otherwise.
    float every = 30;
    if (where != "no player") every = 2;
    if (now - lastStatus >= every)
    {
      lastStatus = now;
      SCR_CampaignMilitaryBaseComponent home = Home();
      if (home && signs.IsEmpty())
      {
        GetGame().GetWorld().QueryEntitiesBySphere(home.GetOwner().GetOrigin(), SIGN_SEARCH, AddSign);
        foreach (IEntity sign : signs) Log("a command post sign is at " + sign.GetOrigin().ToString() + "; the HQ is at " + home.GetOwner().GetOrigin().ToString() + ".");
      }
      Log("phase " + phase + ", seat " + hq.seat + ", crew at work " + CrewAtWork(lastHq).ToString() + "; " + where);
    }

    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      Check(wire.Saw("/api/connect", "\"hq_squads\":true") && hq.SquadsAccepted() && hq.ConstructionAccepted(), "the connect declared squads and construction and was accepted");
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (hq.InControl())
      {
        Check(true, "a tick reply in mode llm puts Stavka in control of the seat");
        Enter("work", now);
      }
      else if (now - phaseAt > CONTROL_SECONDS)
      {
        Check(false, "a tick reply in mode llm puts Stavka in control of the seat", "not within " + CONTROL_SECONDS.ToString() + " s");
        Finish("no control");
      }
      return;
    }
    if (phase == "work") { Policy(hq, now); return; }
    if (phase == "held") { Hold(hq, now); return; }
    Back(hq, now);
  }

  void Hold(StavkaHq hq, float now)
  {
    if (firstPlayerAt < 0)
    {
      if (now - takenAt <= SEAT_SECONDS) return;
      Check(false, P_FIRST, "no tick said a player holds the seat within " + SEAT_SECONDS.ToString() + " s");
      Finish("the seat never changed on the wire");
      return;
    }
    if (Waypoints() > 0) waypointSteps++;
    if (!heldAsked && now - firstPlayerAt >= 3)
    {
      // A Commander that has not yet seen the change could still send this.
      heldAsked = true;
      string option = "seize:0";
      int at = hqBefore.IndexOf("\"option_id\":\"");
      if (at >= 0)
      {
        int start = at + 13;
        option = hqBefore.Substring(start, hqBefore.IndexOfFrom(start, "\"") - start);
      }
      wire.Queue(HELD_COMMAND, option, hq.revision);
      Log("sends a selection of " + option + " while the player holds the role.");
    }
    if (!settled.Contains(P_REFUSED)) Refused(false);
    if (!holdLogged && now - firstPlayerAt >= HOLD_SECONDS + 10 && heldTicks >= HOLD_TICKS)
    {
      holdLogged = true;
      Log("HELD long enough: the player may withdraw now.");
    }
  }

  void Back(StavkaHq hq, float now)
  {
    if (retaken > 0) { Finish("the role was taken again"); return; }
    if (!settled.Contains(P_BACK))
    {
      if (vacantAt < 0 || !hq.InControl())
      {
        if (now - leftAt <= CONTROL_SECONDS) return;
        Check(false, P_BACK, "seat " + hq.seat + " after " + CONTROL_SECONDS.ToString() + " s");
        Finish("the seat did not come back");
        return;
      }
      Check(wire.Count("/api/connect") == 1 && hq.GetEpoch() == 1 && hq.granted && !hq.released && wire.mode == "llm", P_BACK, "connects " + wire.Count("/api/connect").ToString() + ", epoch " + hq.GetEpoch().ToString() + ", vacant on the wire " + (vacantAt - leftAt).ToString() + " s after the change");
    }
    // The same squads, back on a live task or on the policy's next one.
    Policy(hq, now);
    StavkaHqSquads executor = StavkaHqSquads.Running(engine);
    string working;
    if (!settled.Contains(P_RESUME) && executor && executor.orders > atLeave.orders && CrewAtWork(lastHq) && lastHq.Contains("\"seat\":\"vacant\""))
    {
      foreach (StavkaHqSquad squad : squadsBefore)
      {
        if (squad.phase == "moving" && executor.HasOwnWaypoint(squad)) working += squad.id + " " + squad.phase + " " + squad.taskId + "; ";
      }
    }
    if (!working.IsEmpty())
    {
      Check(true, P_RESUME, Math.Round(now - leftAt).ToString() + " s after the change: " + working + (executor.orders - atLeave.orders).ToString() + " new order(s); " + TasksText(lastHq));
    }
    if (!establishOpen.IsEmpty() && !settled.Contains(P_ESTABLISH)) EstablishAgain(hq, now);
    if (settled.Contains(P_RESUME) && (establishOpen.IsEmpty() || settled.Contains(P_ESTABLISH)))
    {
      Finish("a player took the role and gave it back");
      return;
    }
    if (now - leftAt <= RESUME_SECONDS || settled.Contains(P_RESUME)) return;
    Unproven(P_RESUME, "no squad of the takeover was at work within " + RESUME_SECONDS.ToString() + " s; " + TasksText(lastHq));
    Finish("the squads were not seen at work again");
  }

  // The open task is worked on again, or it ended and another is offered.
  void EstablishAgain(StavkaHq hq, float now)
  {
    string after = Math.Round(now - leftAt).ToString() + " s after the change: ";
    StavkaHqBuild open = StavkaHqConstructionChecks.Build(engine, establishOpen);
    bool live = StavkaHqConstruction.Live(SCR_TaskSystem.GetTaskFromTaskID(establishOpen, false));
    if (live && open && !open.done && open.leaseHeld) { Check(true, P_ESTABLISH, after + open.squadId + " works on " + establishOpen + " again"); return; }
    if (!live)
    {
      foreach (StavkaHqOption option : hq.options)
      {
        if (option.kind != "establish") continue;
        Check(true, P_ESTABLISH, after + establishOpen + " ended " + StavkaHqConstructionChecks.TaskOutcome(engine, establishOpen) + ", offered " + option.id);
        return;
      }
    }
    if (now - leftAt <= RESUME_SECONDS) return;
    Check(false, P_ESTABLISH, establishOpen + " live " + live.ToString() + ", no work on it and no Establish option within " + RESUME_SECONDS.ToString() + " s");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    if (StavkaHq.Handler()) StavkaHq.Handler().GetOnFactionCommanderChanged().Remove(OnCommanderChanged);
    if (SCR_VotingManagerComponent.GetInstance()) SCR_VotingManagerComponent.GetInstance().GetOnVote().Remove(OnVote);
    // A hold that never ended still fails on what went wrong in it.
    if (takenAt >= 0 && leftAt < 0 && atTakeover)
    {
      if (!holdFault.IsEmpty()) Check(false, P_HOLD, holdFault);
      string changed = atTakeover.Changed(Counters());
      if (!changed.IsEmpty()) Check(false, P_ORDERS, changed);
    }
    string missing = "not observed: ";
    if (takenAt < 0) missing = "no player took the role: ";
    foreach (string planned : {P_WORK, P_PLAYER, P_FIRST, P_TASKS, P_HOLD, P_ORDERS, P_REFUSED, P_SQUADS, P_WITHDRAW, P_BACK, P_RESUME})
    {
      if (settled.Contains(planned)) continue;
      if (planned == P_WORK && takenAt < 0 && !hqAtWork.IsEmpty()) Check(true, P_WORK, "no takeover followed; " + TasksText(hqAtWork));
      else Unproven(planned, missing + why);
    }
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-player-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"world_seconds\":" + Math.Round(Now()).ToString() + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqPlayerSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

// What Stavka's executors have done so far: any change is an act of Stavka.
class StavkaHqPlayerCounters
{
  // Without a squad's last one, out of its vehicle (StavkaHqLastOrder.c).
  int orders;
  int lastOrders;
  int recruits;
  int paid;
  int spent;
  int squads;
  int builds;
  int placed;
  int charges;
  float charged;
  int actions;

  static StavkaHqPlayerCounters Read(string engine)
  {
    StavkaHqPlayerCounters now = new StavkaHqPlayerCounters();
    StavkaHqSquads executor = StavkaHqSquads.Last(engine);
    if (executor)
    {
      now.lastOrders = executor.m_iStavkaLastOrders;
      now.orders = executor.orders - now.lastOrders;
      now.recruits = executor.recruits;
      now.paid = executor.ledger.Count();
      now.spent = executor.spent;
      now.squads = executor.squads.Count();
    }
    StavkaHqConstruction construction = StavkaHqConstruction.Peek(engine);
    if (!construction) return now;
    now.builds = construction.builds.Count();
    foreach (StavkaHqBuild build : construction.builds)
    {
      now.charges += build.charges;
      now.charged += build.charged;
      now.actions += build.actions;
      if (build.placeAttempted) now.placed++;
    }
    return now;
  }

  string Text()
  {
    return string.Format("orders %1, recruits %2, spent %3, squads %4, builds %5, placed %6, build charges %7 (%8)", orders, recruits, spent, squads, builds, placed, charges, charged) + ", build actions " + actions.ToString();
  }

  string Changed(notnull StavkaHqPlayerCounters later)
  {
    if (later.orders == orders && later.recruits == recruits && later.paid == paid && later.spent == spent && later.squads == squads && later.builds == builds
      && later.placed == placed && later.charges == charges && Math.AbsFloat(later.charged - charged) < 0.001 && later.actions == actions) return "";
    return "was " + Text() + "; now " + later.Text();
  }
}
