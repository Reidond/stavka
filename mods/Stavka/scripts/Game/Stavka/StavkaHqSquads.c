// AI squads for the native HQ seat (StavkaHq.c), opt-in: only in an epoch
// whose connect carried `hq_squads` and was accepted (StavkaHq.SquadsAccepted).
//
// The Commander picks a Seize task with `select_hq_task`; the game makes the
// task. Stock Conflict has no AI that works a Seize task (the only task solver
// in 1.9.0.42 is SCR_ResupplyTaskSolver), so this file is the disclosed
// adaptation that does: it recruits the faction's own catalog groups at the
// faction's bases, charges the catalog price to that base's real supplies,
// and walks them to the task's base. Everything after that is the game's: the
// seizing area, timer, majority and radio rules, the owner change, the task's
// completion and the victory.
//
// Rules this file keeps (README, "AI squads for the HQ seat"):
// - It gives orders only while Stavka is in control of the seat
//   (StavkaHq.InControl) and no player holds the commander role, and only for
//   a task that is live at that moment. A player commander, a revoke or a
//   release stops every order; the groups stay in the world as ordinary AI of
//   their faction and nothing is refunded. The one order given then is the
//   last: a squad in a vehicle gets out of it (Dismount).
// - Each second it first observes (members, distances, waypoints the engine
//   finished or dropped, owners, task states) and only then, if in control,
//   issues orders from what it saw.
// - It removes only waypoints it issued itself. A squad a player takes (joins,
//   controls or recruits from) gets no further order from Stavka.
// - Recruitment is at the HQ or at a held base with a BARRACKS service, the
//   nearest to the task that can pay (Source). A barracks that sells the group
//   itself comes first; no stock one does.
// - Every price is the faction's GROUP entity catalog value
//   (SCR_EntityCatalogSpawnerData.GetSupplyCost); the debit is the base's
//   SCR_ResourceConsumer, once, after the group exists, as the barracks'
//   SCR_CatalogEntitySpawnerComponent.PerformSpawn charges. No supplies are
//   made and none are refunded.
// - What a player of the side needs at a base stays there (SupplyReserve), and
//   the HQ also keeps what the next build takes from it (BuildNeeds), as far as
//   a full HQ still pays a squad.
// - A seat's squads are at most a quarter of the engine's active-AI limit, and
//   the last tenth of that limit is left to the soldiers players recruit.
// - One task gets four recruitments, then none for a while.
// - A base its faction took keeps one squad until it is lost, or until a task
//   finds no squad anywhere else.
// - A squad without a task goes to wait at the base its side holds nearest to
//   the next control point, if that is near, once for each such base, and stays
//   free on the way (Forward).
// - A base AI alone cannot seize (its seizing component requires a player)
//   gets no squad and no spending: only players can take it.
// - A control point comes before any other base, for an idle squad and for the
//   next recruitment: only control points win the match.
// - Other addon code may lease a squad as a worker for a live Establish task
//   Stavka selected (Lease): idle first, recruited through the same gates and
//   price otherwise. A lease ends by the lessee's Return, once, or by the
//   game (GetOnLeaseEnded): a player, a suspension, a release, the squad lost.

class StavkaHqSquad
{
  string id;
  SCR_AIGroup group;
  string prefab;
  int cost;
  string source;
  float recruitedAt;
  // The task this squad works, "" when it holds a taken base or waits.
  string taskId;
  SCR_CampaignMilitaryBaseComponent target;
  // The only waypoint Stavka gave it, or null.
  AIWaypoint waypoint;
  // moving | holding | idle | leased | outside | player | suspended | lost
  // (outside: its group has a waypoint Stavka did not give; it gets no order,
  // task or lease while that waypoint stands)
  // (lost: no live soldier in its group; it takes no task, and becomes idle
  // again if the game puts a soldier back in the group)
  string phase = "idle";
  // Where its middle was when it last went on, and when; stuck: too long ago.
  vector wentFrom;
  float lastProgressAt;
  // When it last had a reason to stand where it is (Excused).
  float excusedAt;
  bool stuck;
  // Orders given again since it last got closer to its target, and how close
  // it was at the last of its orders that found it closer.
  int tries;
  float closest;
  // It steps aside from this place, until then at the latest; 0: it does not.
  vector asideFrom;
  float asideUntil;
  // Seen this tick, acted on when orders may be given.
  bool arrived;
  bool dropped;
  float dropDistance;
  string dropReason;
  // Since when it holds its target.
  float heldSince;
  // moving | holding: what a suspension interrupted, "" when nothing.
  string interrupted;
  // A task this squad gave up on, and until when.
  string bannedTask;
  float bannedUntil;
  // Live soldiers in the group now: the engine's membership is the truth.
  ref array<IEntity> members = {};
  // Live soldiers that were in it and left because the game moved them. Never
  // ordered, counted or pulled back; watched only so a player who controls one
  // keeps precedence. One a player recruits is let go (LetGo). One the game
  // puts back is a member again.
  ref array<IEntity> detached = {};
  // How many of its soldiers players recruited.
  int recruitedAway;
  // The run from danger each soldier is on, and since when (EndFlights).
  ref map<IEntity, SCR_AIMoveFromDangerBehavior> flights = new map<IEntity, SCR_AIMoveFromDangerBehavior>();
  ref map<IEntity, float> flightSince = new map<IEntity, float>();
  int alive;
  bool everAlive;
  // Idle in a vehicle: since when, and how often it was told to get out.
  float ridingAt = -1;
  int getOuts;
  // Idle and on its way to a place at the front (`target`), and the front it was
  // last sent to: it goes there once.
  bool forward;
  vector waitAt;
  SCR_CampaignMilitaryBaseComponent sentTo;
  // When it was last seen with something to do or in danger where it stands.
  float busyAt;
  // Who holds it on lease (phase leased) and for which Establish task.
  string lessee;
  string leaseTask;
  // Its soldiers that Stavka keeps awake (StayAwake), and the permanent LOD
  // each had before.
  ref map<AIAgent, int> awake = new map<AIAgent, int>();
}

// One recruitment and its charge, as the engine reported the payer's supplies.
class StavkaHqRecruit
{
  string squadId;
  string payer;
  // The payer as players know it, and when it paid.
  string payerName;
  float at;
  int price;
  float before;
  float after;
  bool bootstrap;
  // The Seize or Establish task it was recruited for.
  string forTask;
}

// The `activity` of Stavka's Seize tasks (StavkaHq "seize" provider). Asked
// only in an accepted hq_squads epoch; never moves the revision.
class StavkaHqSquadsActivity : StavkaHqProvider
{
  override string Activity(SCR_CampaignFaction faction, string taskId)
  {
    if (!faction) return "";
    StavkaHqSquads executor = StavkaHqSquads.Last(faction.GetFactionKey());
    if (!executor || executor.stopped) return "";
    return executor.ActivityOf(taskId);
  }
}

class StavkaHqTask
{
  string id;
  SCR_CampaignMilitaryBaseComponent base;
  // can_capture | cannot_capture | "" (the engine's seizing rule)
  string verdict;
  // created | assigned while live; the engine's end state after.
  string state = "created";
  bool live = true;
  string owner;
  // The last recruitment for this task the game refused, and when:
  // "supplies" (the payer could not pay the price) or "capacity" (the
  // engine's active-AI budget). Other refusals leave it empty.
  string waiting;
  float waitingAt;
  // Squads recruited for it, and until when it gets no more.
  int recruits;
  float restUntil;
  // Since when it is live with no squad on it; -1 with one.
  float unmannedSince = -1;
}

class StavkaHqSquads
{
  static const float TICK_SECONDS = 1;
  static const float CAPACITY_SECONDS = 5;
  // One recruitment per faction at most this often, so the AI spawn queue
  // (SCR_SpawnerAIGroupManagerComponent, 1.5 s per member) keeps up; after a
  // refusal, the next try waits longer.
  static const float RECRUIT_SECONDS = 15;
  static const float REFUSED_SECONDS = 60;
  static const int SQUADS_PER_TASK = 2;
  // One task's recruitments: its two squads and one replacement of each. Then
  // none for as long as a side must hold its control points to win
  // (m_fVictoryTimer 900); squads that are free still go there.
  static const int RECRUITS_PER_TASK = 4;
  static const float TASK_REST_SECONDS = 900;
  // The soldiers of one squad (the catalog's fire team).
  static const int SQUAD_SOLDIERS = 4;
  // One seat's soldiers are at most this part of the engine's active-AI limit
  // (32 of 128): the game gives its lowest tier, ambient patrols, half of the
  // limit (SCR_EAISpawnImportance), so two seats leave that half alone.
  static const float SEAT_SHARE = 0.25;
  // Nothing is recruited above this part of the limit: where the engine stops
  // base defenders. The rest is for hired and player-led soldiers.
  static const float AI_SHARE = 0.9;
  // What a player pays at a base on 1.9.0.42, the same for both sides: the
  // dearest ready-made loadout (169), a full group of four soldiers, a
  // transport truck.
  static const int GEAR_PRICE = 170;
  static const int GROUP_PRICE = 300;
  static const int TRUCK_PRICE = 200;
  // What a build takes from its truck.
  static const int BUILD_SUPPLIES = 500;
  // A squad holds a base at least this long after it was taken: the game
  // sends the defenders that are left to take it back.
  static const float HOLD_SECONDS = 300;
  // A task no squad is on for this long, a refused recruitment long, may draw
  // a squad from a base it holds.
  static const float UNMANNED_SECONDS = 60;
  static const float MOVE_PROGRESS_SECONDS = 30;
  // A squad on its way stands still when it gets no further than this for that
  // long. Not measured towards the base: the way there may lead round a bay. The
  // middle of the squad, not one soldier: one may be left behind.
  static const float STILL_METRES = 10;
  static const float STUCK_SECONDS = 120;
  // The threat the game counts for a soldier who is shot at, aimed at or near an
  // explosion, from where it calls them alerted (SCR_AIThreatSystem).
  static const float UNDER_FIRE = 0.33;
  // A dropped waypoint is given again this often while the squad gets no closer,
  // each time to another point of the seizing area.
  static const int DROP_TRIES = 3;
  // Before that it steps aside: a leader the engine calls STUCK stands against
  // something, a tree, and the same order from the same place ends the same way.
  // It is sent this far, and has its order again when its leader is half as far
  // from the place, or after this long.
  static const float STEP_ASIDE_METRES = 20;
  static const float STEP_ASIDE_SECONDS = 15;
  // A squad that lost its way to a task leaves it alone this long, or this long
  // when no other task is open for it.
  static const float BAN_SECONDS = 300;
  static const float ONLY_TASK_BAN_SECONDS = 60;
  // A squad without a task goes to wait at the front only for a way this much
  // shorter, and after this long without a task or an enemy where it stands. The
  // front moves to another base for the same control point only for as much.
  static const float FORWARD_METRES = 300;
  static const float FORWARD_SECONDS = 30;
  // Farther from the control point than this the side may well turn to another one
  // before it is in reach.
  static const float FORWARD_REACH = 2000;
  // It is there when one of it is this near to its place.
  static const float WAIT_METRES = 25;
  // A refused recruitment is reported as the task's wait this long.
  static const float WAITING_SECONDS = 120;
  // A group whose members never appear is a failed spawn after this long.
  static const float MEMBERS_SECONDS = 60;
  // An idle squad in a vehicle is told to get out this often, this many times.
  static const float GET_OUT_SECONDS = 30;
  static const int GET_OUT_TRIES = 3;
  // A leased squad and its truck wait this long for a seat that is only lent.
  // A Commander without a model is back after two minutes or more.
  static const float LENT_SECONDS = 300;
  static const float SPAWN_SEARCH = 40;
  static const float SPAWN_CLEAR = 4;
  // A squad stands up this far from the middle of the players' respawn area, or
  // further out by this much twice, on open ground found this near to that spot,
  // and this clear of every place the game spawns players at.
  static const float ASIDE_METRES = 45;
  static const float ASIDE_STEP = 35;
  static const float ASIDE_SEARCH = 15;
  static const float ASIDE_CLEAR = 25;
  // On the navmesh, from a place on it, the engine always finds a point this
  // near. From some it finds one 25 m off only most times.
  static const float ON_NAVMESH = 5;
  // Room for one soldier.
  static const float SOLDIER_CLEAR = 1.5;
  // The approach is a plain move into the seizing area; the squad then
  // defends the base, where the engine's seizing counts it. A search and
  // destroy waypoint completes on its own timer (m_holdingTime 600).
  static const ResourceName WP_SEIZE = "{FFF9518F73279473}PrefabsEditable/Auto/AI/Waypoints/E_AIWaypoint_Move.et";
  static const ResourceName WP_GET_OUT = "{E5002E8CD9D1F4AF}Prefabs/AI/Waypoints/AIWaypoint_GetOutInstant.et";
  static const ResourceName WP_HOLD = "{93291E72AC23930F}Prefabs/AI/Waypoints/AIWaypoint_Defend.et";

  protected static ref map<string, ref StavkaHqSquads> s_Executors;
  protected static bool s_Subscribed;
  protected static ref ScriptInvoker s_OnLeaseEnded;
  // Establish tasks Stavka selected (StavkaHq.GetOnProvidedTaskMade): task id
  // -> engine faction.
  protected static ref map<string, string> s_Establish;

  string faction;
  ref array<ref StavkaHqSquad> squads = {};
  ref map<string, ref StavkaHqTask> tasks = new map<string, ref StavkaHqTask>();
  bool suspended;
  float suspendedAt;
  // Suspended for more than a loan, and the squads were told to leave their
  // vehicles.
  bool dismounted;
  bool stopped;
  int sequence;
  float nextRecruit;
  // After a refused recruitment for a Seize task, the next try for one. A
  // build's crew does not wait for it.
  float nextSeize;
  string lastRefusal;
  // The control point this side wants next, and the base it holds nearest to
  // it, where squads without a task wait (Front).
  SCR_CampaignMilitaryBaseComponent nextPoint;
  SCR_CampaignMilitaryBaseComponent front;
  float lastCapacity;
  float lastTick;
  int lagMs;

  // Cumulative counters (Capacity v1).
  int reached;
  int captures;
  int spawnFail;
  int refusedRes;
  int refusedCap;
  int lost;
  int wpDrop;
  int orders;
  // Recruitment and its charges, as the engine reported the base's supplies
  // before and after (the smoke checks them).
  int recruits;
  int bootstrapRecruits;
  int spent;
  int lastCost;
  float lastBefore;
  float lastAfter;
  bool lastBootstrap;
  // A debit that was refused or did not move the consumer's supplies by
  // exactly the price: the group was removed and recruitment stopped for
  // this executor (no retry that could spend again).
  int chargeFaults;
  bool recruitHalted;
  // Every recruitment this executor paid for, in order.
  ref array<ref StavkaHqRecruit> ledger = {};

  // The executors of a world that was restarted without its game mode's end
  // go: a new one starts with this world's first task.
  static void ResetWorld()
  {
    if (s_Executors)
    {
      foreach (string key, StavkaHqSquads old : s_Executors) GetGame().GetCallqueue().Remove(old.Tick);
    }
    s_Executors = null;
    s_Establish = null;
  }

  // Subscribes once per process. Nothing acts until a task is made for a
  // seat whose connect accepted hq_squads.
  static void Subscribe()
  {
    if (s_Subscribed) return;
    s_Subscribed = true;
    StavkaHq.GetOnTaskMade().Insert(OnTaskMade);
    StavkaHq.GetOnReleased().Insert(OnReleased);
    StavkaHq.GetOnSeatChanged().Insert(OnSeatChanged);
    StavkaHq.GetOnProvidedTaskMade().Insert(OnProvidedTaskMade);
  }

  // The `activity` of Seize tasks, once per world: providers belong to one
  // world (StavkaHq.ResetWorld), so this runs after that reset.
  static void RegisterActivity()
  {
    StavkaHq.RegisterProvider("seize", new StavkaHqSquadsActivity());
  }

  // Invoked (string engineFaction, string squadId, string lessee, string why)
  // when the game ends a lease: why is player | suspended | released | lost.
  // After it, the squad is not the lessee's and Return is refused.
  static ScriptInvoker GetOnLeaseEnded()
  {
    if (!s_OnLeaseEnded) s_OnLeaseEnded = new ScriptInvoker();
    return s_OnLeaseEnded;
  }

  // The faction's running executor. Once the seat's connect accepted
  // hq_squads and Stavka is in control, there is one, even with no task yet;
  // it spends nothing until a live Seize task or a Lease asks it to.
  static StavkaHqSquads ForFaction(string engineFaction)
  {
    StavkaHqSquads executor = Running(engineFaction);
    if (executor) return executor;
    StavkaHq hq = StavkaHq.ForFaction(engineFaction);
    if (!hq || !hq.SquadsAccepted() || !hq.InControl() || hq.seat != "vacant") return null;
    return Start(engineFaction);
  }

  // The faction's running executor, or null; never starts one.
  static StavkaHqSquads Running(string engineFaction)
  {
    StavkaHqSquads executor = Last(engineFaction);
    if (!executor || executor.stopped) return null;
    return executor;
  }

  protected static StavkaHqSquads Start(string engineFaction)
  {
    if (!s_Executors) s_Executors = new map<string, ref StavkaHqSquads>();
    StavkaHqSquads executor = new StavkaHqSquads(engineFaction);
    s_Executors.Set(engineFaction, executor);
    return executor;
  }

  // The faction's latest executor, stopped or not (its counters stay).
  static StavkaHqSquads Last(string engineFaction)
  {
    if (!s_Executors) return null;
    return s_Executors.Get(engineFaction);
  }

  static void OnTaskMade(string engineFaction, string taskId, SCR_CampaignMilitaryBaseComponent base)
  {
    StavkaHq hq = StavkaHq.ForFaction(engineFaction);
    if (!hq || !hq.SquadsAccepted() || !base) return;
    StavkaHqSquads executor = Running(engineFaction);
    if (!executor) executor = Start(engineFaction);
    executor.AddTask(taskId, base);
  }

  static void OnProvidedTaskMade(string engineFaction, string kind, string taskId)
  {
    if (kind != "establish" || taskId.IsEmpty()) return;
    if (!s_Establish) s_Establish = new map<string, string>();
    s_Establish.Set(taskId, engineFaction);
  }

  static void OnReleased(string engineFaction, string why)
  {
    StavkaHqSquads executor = Running(engineFaction);
    if (executor) executor.Stop(why);
  }

  // A player took the commander role: act at once, not at the next tick.
  static void OnSeatChanged(string engineFaction, string seat)
  {
    StavkaHqSquads executor = Running(engineFaction);
    if (!executor) return;
    if (seat == "player") executor.Suspend("a player took the " + engineFaction + " commander role");
  }

  void StavkaHqSquads(string engineFaction)
  {
    faction = engineFaction;
    lastTick = Now();
    GetGame().GetCallqueue().CallLater(Tick, TICK_SECONDS * 1000, true);
    Print("[Stavka] HQ squads " + faction + ": on. Seize tasks Stavka made or took over are worked by AI squads recruited at the faction's bases at catalog prices.", LogLevel.NORMAL);
  }

  static float Now()
  {
    if (!GetGame().GetWorld()) return 0;
    return GetGame().GetWorld().GetWorldTime() / 1000.0;
  }

  SCR_CampaignFaction OwnFaction()
  {
    if (!GetGame().GetFactionManager()) return null;
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(faction));
  }

  static string BaseLabel(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return "(none)";
    return base.GetBaseName();
  }

  static string OwnerOf(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base || !base.GetFaction()) return "none";
    return base.GetFaction().GetFactionKey();
  }

  static SCR_CampaignSeizingComponent Seizing(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base || !base.GetOwner()) return null;
    return SCR_CampaignSeizingComponent.Cast(base.GetOwner().FindComponent(SCR_CampaignSeizingComponent));
  }

  // "can_capture" | "cannot_capture" | "" (no seizing component), from the
  // field SCR_CampaignSeizingComponent.EvaluatePrevailingFaction reads.
  static string CaptureVerdict(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignSeizingComponent seizing = Seizing(base);
    if (!seizing) return "";
    if (seizing.StavkaRequiresPlayer()) return "cannot_capture";
    return "can_capture";
  }

  static float SeizeRadius(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignSeizingComponent seizing = Seizing(base);
    if (seizing && seizing.GetRadius() > 0) return seizing.GetRadius();
    return 50;
  }

  void Log(string line, LogLevel level = LogLevel.NORMAL)
  {
    Print("[Stavka] HQ squads " + faction + ": " + line, level);
  }

  void AddTask(string taskId, SCR_CampaignMilitaryBaseComponent base)
  {
    if (stopped || tasks.Contains(taskId)) return;
    StavkaHqTask task = new StavkaHqTask();
    task.id = taskId;
    task.base = base;
    task.verdict = CaptureVerdict(base);
    task.owner = OwnerOf(base);
    tasks.Set(taskId, task);
    if (task.verdict == "can_capture") Log("task " + taskId + " on " + BaseLabel(base) + " (can_capture).");
    else Log("task " + taskId + " on " + BaseLabel(base) + " (" + task.verdict + "): the game requires a player in this base's area to seize it; AI squads alone will not take it, so no squad is sent and nothing is spent.");
  }

  // The seat is only lent (StavkaHq.Lent), for less than LENT_SECONDS: leases
  // go on, and whoever holds one gives no order until the seat is back.
  static bool Lent(string engineFaction)
  {
    StavkaHq hq = StavkaHq.ForFaction(engineFaction);
    StavkaHqSquads executor = Running(engineFaction);
    if (!hq || !executor || !hq.Lent()) return false;
    return !executor.suspended || Now() - executor.suspendedAt < LENT_SECONDS;
  }

  // Control is the seat's: held, granted, not released, no player commander.
  bool InControl(StavkaHq hq)
  {
    return hq && hq.SquadsAccepted() && hq.InControl() && hq.seat == "vacant";
  }

  void Tick()
  {
    if (stopped) return;
    float now = Now();
    lagMs = Math.Max(0, Math.Round((now - lastTick - TICK_SECONDS) * 1000));
    lastTick = now;
    StavkaHq hq = StavkaHq.ForFaction(faction);
    if (!hq || !hq.SquadsAccepted()) { Stop("the seat was given back"); return; }
    // Facts first, no orders.
    ObserveTasks();
    ObserveSquads(now);
    StayAwake(hq.seat != "player");
    if (!InControl(hq))
    {
      string why = "Stavka is not in control of the seat";
      if (hq.seat == "player") why = "a player holds the " + faction + " commander role";
      Suspend(why, Lent(faction));
    }
    else
    {
      if (suspended) Resume();
      Issue(hq, now);
      Recruit(hq, now);
    }
    if (now - lastCapacity >= CAPACITY_SECONDS) { lastCapacity = now; Capacity(); }
  }

  // ---------------------------------------------------------------- observe

  void ObserveTasks()
  {
    array<string> forget = {};
    foreach (string taskId, StavkaHqTask task : tasks)
    {
      string owner = OwnerOf(task.base);
      if (owner != task.owner)
      {
        // A capture is the engine's owner change, never a task leaving.
        if (owner == faction) captures++;
        Log(BaseLabel(task.base) + " owner " + task.owner + " -> " + owner + " (task " + taskId + ").");
        task.owner = owner;
      }
      if (!task.live) { forget.Insert(taskId); continue; }
      SCR_Task nativeTask = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      if (nativeTask && (nativeTask.GetTaskState() == SCR_ETaskState.CREATED || nativeTask.GetTaskState() == SCR_ETaskState.ASSIGNED)) continue;
      task.live = false;
      task.state = "gone";
      if (nativeTask) task.state = typename.EnumToString(SCR_ETaskState, nativeTask.GetTaskState());
      Log("task " + taskId + " ended (" + task.state + "); " + BaseLabel(task.base) + " is held by " + owner + ".");
    }
    // An ended task stays one tick, so Issue can act on it; then it goes,
    // unless a squad still names it.
    foreach (string id : forget)
    {
      bool named;
      foreach (StavkaHqSquad squad : squads) { if (squad.taskId == id) named = true; }
      if (!named) tasks.Remove(id);
    }
  }

  static bool Alive(IEntity entity)
  {
    if (!entity) return false;
    SCR_ChimeraCharacter character = SCR_ChimeraCharacter.Cast(entity);
    if (!character) return false;
    CharacterControllerComponent controller = character.GetCharacterController();
    return controller && !controller.IsDead();
  }

  vector Position(StavkaHqSquad squad)
  {
    foreach (IEntity member : squad.members)
    {
      if (Alive(member)) return member.GetOrigin();
    }
    if (squad.group) return squad.group.GetOrigin();
    return vector.Zero;
  }

  // How far the member nearest to this point is from it.
  float Nearest(StavkaHqSquad squad, vector point)
  {
    float best = vector.DistanceXZ(Position(squad), point);
    foreach (IEntity member : squad.members)
    {
      if (Alive(member)) best = Math.Min(best, vector.DistanceXZ(member.GetOrigin(), point));
    }
    return best;
  }

  // It fights: one of it sees an enemy, or saw one in the last 10 s (the game's
  // SCR_AIGroupPerception), or is under fire. Not a wound: that threat stays.
  // Or the engine has switched one of it off because nobody is near (AIAgent:
  // the maximum LOD).
  bool Excused(StavkaHqSquad squad)
  {
    if (!squad.group) return false;
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(squad.group.FindComponent(SCR_AIGroupUtilityComponent));
    if (utility && utility.m_Perception)
    {
      foreach (SCR_AITargetInfo target : utility.m_Perception.m_aTargets)
      {
        if (target && target.m_eCategory == EAITargetInfoCategory.IDENTIFIED) return true;
      }
    }
    array<AIAgent> agents = {};
    squad.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      if (agent.GetLOD() == AIAgent.GetMaxLOD()) return true;
      SCR_AIUtilityComponent soldier = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
      if (soldier && soldier.m_ThreatSystem && soldier.m_ThreatSystem.GetThreatMeasureWithoutInjuryFactor() >= UNDER_FIRE) return true;
    }
    return false;
  }

  // Where the soldier is whom the others follow.
  vector Leader(StavkaHqSquad squad)
  {
    IEntity leader;
    if (squad.group) leader = squad.group.GetLeaderEntity();
    if (Alive(leader)) return leader.GetOrigin();
    return Position(squad);
  }

  // The middle of its live soldiers.
  vector Middle(StavkaHqSquad squad)
  {
    vector sum;
    int count;
    foreach (IEntity member : squad.members)
    {
      if (!Alive(member)) continue;
      sum += member.GetOrigin();
      count++;
    }
    if (count == 0) return Position(squad);
    return sum * (1.0 / count);
  }

  // Why a player has the squad, in the engine's terms, or "".
  string PlayerHold(StavkaHqSquad squad)
  {
    if (!squad.group) return "";
    if (squad.group.GetPlayerCount(true) > 0) return "player_in_group";
    PlayerManager players = GetGame().GetPlayerManager();
    array<IEntity> watched = {};
    watched.InsertAll(squad.members);
    watched.InsertAll(squad.detached);
    foreach (IEntity member : watched)
    {
      if (!Alive(member)) continue;
      if (players && players.GetPlayerIdFromControlledEntity(member) > 0) return "player_controls_member";
    }
    return "";
  }

  // Whether the soldier is in the group of the soldiers a player recruited.
  static bool RecruitedByPlayer(IEntity member)
  {
    AIControlComponent control = AIControlComponent.Cast(member.FindComponent(AIControlComponent));
    if (!control || !control.GetControlAIAgent()) return false;
    SCR_AIGroup parent = SCR_AIGroup.Cast(control.GetControlAIAgent().GetParentGroup());
    if (!parent) return false;
    SCR_AIGroup master = parent.GetMaster();
    return master && master.GetPlayerCount() > 0;
  }

  // A soldier a player recruited is that player's: the squad lets go of the
  // soldier, also when the player lets them go later (the game then leaves them
  // without a group), and the others keep their task. A lessee hears of it as
  // of any player who takes the squad.
  void LetGo(StavkaHqSquad squad)
  {
    int gone;
    for (int i = squad.detached.Count() - 1; i >= 0; i--)
    {
      if (!RecruitedByPlayer(squad.detached[i])) continue;
      squad.detached.Remove(i);
      gone++;
    }
    if (gone == 0) return;
    squad.recruitedAway += gone;
    Log("a player recruited " + gone.ToString() + " of " + squad.id + "'s soldiers; " + squad.alive.ToString() + " stay in the squad.");
    if (squad.phase == "leased") EndLease(squad, "player");
  }

  // A soldier who hangs in a run from danger takes no order: the squad goes on
  // without them, and a truck it boards later may wait for them.
  void EndFlights(StavkaHqSquad squad)
  {
    array<AIAgent> agents = {};
    squad.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      IEntity soldier;
      if (agent) soldier = agent.GetControlledEntity();
      if (!soldier || !StavkaHqConstruction.EndFlight(squad.flights, squad.flightSince, agent, soldier)) continue;
      Log("a soldier of " + squad.id + " hung in one run from danger for " + StavkaHqConstruction.FLIGHT_SECONDS.ToString() + " s, " + Math.Round(vector.DistanceXZ(soldier.GetOrigin(), Position(squad))).ToString() + " m from the squad (the game's own limit is 10 s); that run is ended.", LogLevel.WARNING);
    }
  }

  void Track(StavkaHqSquad squad)
  {
    array<IEntity> current = {};
    if (squad.group)
    {
      array<AIAgent> agents = {};
      squad.group.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        if (agent && Alive(agent.GetControlledEntity()) && current.Count() < 32) current.Insert(agent.GetControlledEntity());
      }
    }
    foreach (IEntity member : squad.members)
    {
      if (Alive(member) && current.Find(member) < 0 && squad.detached.Find(member) < 0 && squad.detached.Count() < 32) squad.detached.Insert(member);
    }
    for (int i = squad.detached.Count() - 1; i >= 0; i--)
    {
      if (!Alive(squad.detached[i]) || current.Find(squad.detached[i]) >= 0) squad.detached.Remove(i);
    }
    squad.members = current;
    squad.alive = current.Count();
    if (squad.alive > 0) squad.everAlive = true;
  }

  // The engine's reason for the last failed move of the group, kept by
  // SCR_AIGroupUtilityComponent.OnMoveFailed (StavkaSeizing.c), or "no move
  // error" when the waypoint simply completed out of the area.
  string MoveError(StavkaHqSquad squad)
  {
    if (!squad.group) return "no group";
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(squad.group.FindComponent(SCR_AIGroupUtilityComponent));
    if (!utility || utility.m_iStavkaMoveError < 0) return "no move error";
    string reason = "move error " + typename.EnumToString(EMoveError, utility.m_iStavkaMoveError);
    utility.m_iStavkaMoveError = -1;
    return reason;
  }

  bool HasOwnWaypoint(StavkaHqSquad squad)
  {
    if (!squad.waypoint || !squad.group) return false;
    array<AIWaypoint> waypoints = {};
    squad.group.GetWaypoints(waypoints);
    return waypoints.Find(squad.waypoint) >= 0;
  }

  // The group holds a waypoint Stavka did not give: a player commander's
  // order, another addon's, the game's. Who gave it cannot be told; any such
  // waypoint stands and Stavka gives no order behind it.
  bool OutsideOrder(StavkaHqSquad squad)
  {
    if (!squad.group) return false;
    array<AIWaypoint> waypoints = {};
    squad.group.GetWaypoints(waypoints);
    foreach (AIWaypoint waypoint : waypoints)
    {
      if (waypoint && waypoint != squad.waypoint) return true;
    }
    return false;
  }

  // Remove the waypoint Stavka gave, and only that one. Removing is never an
  // order, so it is allowed at any time.
  void ClearOwn(StavkaHqSquad squad)
  {
    if (!squad.waypoint) return;
    if (squad.group)
    {
      array<AIWaypoint> waypoints = {};
      squad.group.GetWaypoints(waypoints);
      if (waypoints.Find(squad.waypoint) >= 0) squad.group.RemoveWaypoint(squad.waypoint);
    }
    SCR_EntityHelper.DeleteEntityAndChildren(squad.waypoint);
    squad.waypoint = null;
  }

  void ObserveSquads(float now)
  {
    // Not the squad's phase: while a player commands, a squad whose outside
    // order has gone is idle, not suspended.
    bool inControl = InControl(StavkaHq.ForFaction(faction));
    foreach (StavkaHqSquad squad : squads)
    {
      squad.arrived = false;
      squad.dropped = false;
      // Something else took it on its way to the front: it may go there again.
      if (squad.phase != "idle" && squad.forward) { squad.forward = false; squad.sentTo = null; }
      if (squad.phase == "lost" && !squad.group) continue;
      Track(squad);
      LetGo(squad);
      if (squad.phase == "lost")
      {
        // The game may put soldiers back in the group; then it works again,
        // after the same player checks as every other squad.
        if (squad.alive == 0) continue;
        squad.phase = "idle";
        squad.taskId = "";
        Log(squad.id + " has " + squad.alive.ToString() + " soldiers in its group again.");
      }
      string hold = PlayerHold(squad);
      if (!hold.IsEmpty())
      {
        if (squad.phase != "player")
        {
          if (squad.phase == "leased") EndLease(squad, "player");
          ClearOwn(squad);
          squad.phase = "player";
          squad.taskId = "";
          Log("a player has " + squad.id + " (" + hold + "); Stavka gives it no order while a player has it.");
        }
        continue;
      }
      if (squad.alive == 0)
      {
        // Members come from the engine's spawn queue; a group may have none
        // for a while after it was recruited.
        if (squad.everAlive || !squad.group || now - squad.recruitedAt > MEMBERS_SECONDS)
        {
          if (!squad.everAlive)
          {
            spawnFail++;
            Log(squad.id + ": the engine spawned no soldier within " + MEMBERS_SECONDS.ToString() + " s; its price " + squad.cost.ToString() + " was charged at " + squad.source + " as the barracks charges, on the group.", LogLevel.WARNING);
          }
          else if (squad.detached.IsEmpty())
          {
            lost++;
            string away;
            if (squad.recruitedAway > 0) away = "; players recruited " + squad.recruitedAway.ToString();
            Log(squad.id + " has no live soldier left" + away + ".");
          }
          else
          {
            lost++;
            Log(squad.id + " has no soldier left in its group; " + squad.detached.Count().ToString() + " live soldiers left it and are not Stavka's to order.");
          }
          if (squad.phase == "leased") EndLease(squad, "lost");
          squad.phase = "lost";
          squad.taskId = "";
          ClearOwn(squad);
        }
        continue;
      }
      // The lessee orders it; Stavka only watches for the game's precedence.
      if (squad.phase == "leased") continue;
      if (OutsideOrder(squad))
      {
        if (squad.phase != "outside")
        {
          ClearOwn(squad);
          squad.phase = "outside";
          squad.taskId = "";
          Log(squad.id + " has a waypoint Stavka did not give; Stavka gives it no order, task or lease while that order stands.");
        }
        continue;
      }
      if (squad.phase == "outside")
      {
        squad.phase = "idle";
        Log(squad.id + "'s outside order is gone; it waits for a task.");
        continue;
      }
      if (squad.phase == "player")
      {
        squad.phase = "idle";
        Log("no player has " + squad.id + " any more.");
        continue;
      }
      if (inControl) EndFlights(squad);
      if ((squad.phase != "moving" && !squad.forward) || !squad.target) continue;
      float distance = vector.DistanceXZ(Position(squad), squad.target.GetOwner().GetOrigin());
      vector middle = Middle(squad);
      if (vector.DistanceXZ(middle, squad.wentFrom) > STILL_METRES)
      {
        squad.wentFrom = middle;
        squad.lastProgressAt = now;
      }
      if (Excused(squad)) squad.excusedAt = now;
      squad.stuck = now - Math.Max(squad.lastProgressAt, squad.excusedAt) > STUCK_SECONDS;
      squad.dropDistance = vector.DistanceXZ(middle, squad.target.GetOwner().GetOrigin());
      // Without it, the engine completed or dropped it.
      bool given = HasOwnWaypoint(squad);
      if (!given) squad.waypoint = null;
      // The game completes a move when any one member is there; the others may
      // be far behind, and Hold brings them.
      if (squad.forward && Nearest(squad, squad.waitAt) <= WAIT_METRES && (!given || squad.stuck))
      {
        squad.arrived = true;
        continue;
      }
      float nearest = Nearest(squad, squad.target.GetOwner().GetOrigin());
      if (!squad.forward && nearest <= SeizeRadius(squad.target) && (!given || squad.stuck))
      {
        squad.arrived = true;
        reached++;
        string behind;
        if (distance > SeizeRadius(squad.target)) behind = "; the squad is " + Math.Round(distance).ToString() + " m away and follows";
        Log(squad.id + " is in " + BaseLabel(squad.target) + "'s seizing area (" + Math.Round(nearest).ToString() + " m" + behind + ").");
      }
      else if (!given && squad.asideUntil == 0)
      {
        squad.dropped = true;
        squad.dropReason = MoveError(squad);
        wpDrop++;
      }
    }
  }

  // ---------------------------------------------------------------- issue

  StavkaHqTask LiveTask(string taskId)
  {
    StavkaHqTask task = tasks.Get(taskId);
    if (!task || !task.live) return null;
    return task;
  }

  StavkaHqSquad Holder(SCR_CampaignMilitaryBaseComponent base)
  {
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase == "holding" && squad.target == base) return squad;
    }
    return null;
  }

  int SquadsOn(string taskId)
  {
    int count;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.taskId == taskId && (squad.phase == "moving" || squad.phase == "holding")) count++;
    }
    return count;
  }

  // The live task AI can take, a control point before any other base (only
  // control points win the match), then the one with the fewest squads, then
  // the nearest; never one this squad gave up on lately.
  string NeediestTask(StavkaHqSquad squad, float now)
  {
    string best;
    bool bestPoint;
    int bestCount = SQUADS_PER_TASK;
    float bestDistance = float.MAX;
    vector from = Position(squad);
    foreach (string taskId, StavkaHqTask task : tasks)
    {
      if (!task.live || task.verdict != "can_capture") continue;
      if (taskId == squad.bannedTask && now < squad.bannedUntil) continue;
      int count = SquadsOn(taskId);
      if (count >= SQUADS_PER_TASK) continue;
      float distance = vector.DistanceXZ(from, task.base.GetOwner().GetOrigin());
      bool point = task.base.IsControlPoint();
      bool better = count < bestCount || (count == bestCount && distance < bestDistance);
      if (point != bestPoint) better = point;
      if (!better) continue;
      best = taskId;
      bestPoint = point;
      bestCount = count;
      bestDistance = distance;
    }
    return best;
  }

  // The base is the faction's and no other side is taking it now.
  bool Quiet(SCR_CampaignMilitaryBaseComponent base)
  {
    string timer;
    TimerFaction(base, timer);
    return timer.IsEmpty() || timer == faction;
  }

  // The squad that leaves the base it holds for this task, or null: the one
  // nearest to it, off a quiet base it has held long enough.
  StavkaHqSquad Spare(StavkaHqTask task, float now)
  {
    StavkaHqSquad best;
    float bestDistance = float.MAX;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase != "holding" || !squad.taskId.IsEmpty() || squad.alive == 0) continue;
      if (now - squad.heldSince < HOLD_SECONDS || !Quiet(squad.target)) continue;
      if (task.id == squad.bannedTask && now < squad.bannedUntil) continue;
      float distance = vector.DistanceXZ(Position(squad), task.base.GetOwner().GetOrigin());
      if (distance < bestDistance) { bestDistance = distance; best = squad; }
    }
    return best;
  }

  // A squad that holds a base goes on when the base is lost. It leaves a base
  // the faction holds only for a task that no squad is on, none waits for and
  // recruitment did not serve within UNMANNED_SECONDS; one squad a tick.
  void Release(float now)
  {
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase == "holding" && squad.taskId.IsEmpty() && OwnerOf(squad.target) != faction)
        Idle(squad, BaseLabel(squad.target) + " is not " + faction + "'s any more");
    }
    int waiting = Waiting();
    StavkaHqTask unmanned;
    StavkaHqSquad spare;
    foreach (string taskId, StavkaHqTask task : tasks)
    {
      if (!task.live || task.verdict != "can_capture" || SquadsOn(taskId) > 0) { task.unmannedSince = -1; continue; }
      if (task.unmannedSince < 0) task.unmannedSince = now;
      if (waiting > 0 || now - task.unmannedSince < UNMANNED_SECONDS) continue;
      if (unmanned && (unmanned.base.IsControlPoint() || !task.base.IsControlPoint())) continue;
      StavkaHqSquad found = Spare(task, now);
      if (!found) continue;
      unmanned = task;
      spare = found;
    }
    if (!spare) return;
    Log(spare.id + " leaves " + BaseLabel(spare.target) + ": no squad was found for task " + unmanned.id + " in " + UNMANNED_SECONDS.ToString() + " s.");
    Seize(spare, unmanned.id, now, false);
  }

  // A build or a capture may bring a control point into reach just after a
  // squad set out for another base. If that point is nearer to the squad than
  // the base it walks to, it turns; one squad a tick.
  void Turn(float now)
  {
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase != "moving" || squad.target.IsControlPoint()) continue;
      StavkaHqTask point = tasks.Get(NeediestTask(squad, now));
      if (!point || !point.base.IsControlPoint()) continue;
      float left = vector.DistanceXZ(Position(squad), squad.target.GetOwner().GetOrigin());
      if (vector.DistanceXZ(Position(squad), point.base.GetOwner().GetOrigin()) >= left) continue;
      Log(squad.id + " turns from " + BaseLabel(squad.target) + ", " + Math.Round(left).ToString() + " m away: a control point is nearer.");
      Seize(squad, point.id, now, false);
      return;
    }
  }

  // Orders, from what was observed, only in control and only for a task that
  // is live now.
  void Issue(StavkaHq hq, float now)
  {
    foreach (StavkaHqSquad squad : squads)
    {
      if (!InControl(hq)) return;
      if (squad.phase == "player" || squad.phase == "lost" || squad.phase == "suspended" || squad.phase == "leased") continue;
      // The task ended: one squad holds a base its faction took, one that is
      // there already before one on its way; the rest wait.
      if (!squad.taskId.IsEmpty() && !LiveTask(squad.taskId))
      {
        StavkaHqTask ended = tasks.Get(squad.taskId);
        squad.taskId = "";
        StavkaHqSquad holder;
        if (ended) holder = Holder(ended.base);
        if (!ended || ended.owner != faction || (holder && holder != squad)) Idle(squad, "its task ended");
        else if (holder) { squad.heldSince = now; Log(squad.id + " stays at " + BaseLabel(ended.base) + ", which " + faction + " took."); }
        else Hold(squad, ended.base, now);
        continue;
      }
      // Free, also on its way to the front: a task comes first.
      if (squad.phase == "idle" && squad.alive > 0)
      {
        if (GetOut(squad, now)) continue;
        string next = NeediestTask(squad, now);
        if (!next.IsEmpty()) { Seize(squad, next, now, false); continue; }
        if (!squad.forward) continue;
        if (OwnerOf(squad.target) != faction) { Idle(squad, BaseLabel(squad.target) + " is not " + faction + "'s any more"); continue; }
        if (squad.arrived) { Idle(squad, "at " + BaseLabel(squad.target) + ", for " + BaseLabel(nextPoint)); continue; }
      }
      if (squad.phase == "moving" && squad.arrived)
      {
        string taskId = squad.taskId;
        Hold(squad, squad.target, now);
        squad.taskId = taskId;
        continue;
      }
      if (squad.phase != "moving" && !squad.forward) continue;
      if (squad.asideUntil > 0)
      {
        if (now < squad.asideUntil && vector.DistanceXZ(Leader(squad), squad.asideFrom) < STEP_ASIDE_METRES * 0.5) continue;
        squad.asideUntil = 0;
        MoveError(squad);
        Again(squad, now);
        continue;
      }
      if (squad.dropped || squad.stuck) Lost(squad, now);
    }
    Turn(now);
    Release(now);
    Forward(now);
  }

  // The same order once more.
  void Again(StavkaHqSquad squad, float now)
  {
    if (squad.forward) GoForward(squad, squad.target, now, true);
    else Seize(squad, squad.taskId, now, true);
  }

  // The control point this side wants next: the one its open build is to bring
  // into reach, else the one it was, else the one nearest to a base it holds.
  // Never one that only players can take.
  SCR_CampaignMilitaryBaseComponent NextPoint(notnull array<SCR_CampaignMilitaryBaseComponent> bases)
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    if (hq && hq.registry && hq.ConstructionAccepted())
    {
      StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(faction);
      foreach (StavkaHqBuild build : construction.builds)
      {
        if (build.done) continue;
        SCR_CampaignMilitaryBaseComponent aim = hq.registry.bases.Get(build.targetId);
        if (Wanted(aim)) return aim;
      }
    }
    if (Wanted(nextPoint)) return nextPoint;
    SCR_CampaignMilitaryBaseComponent best;
    float bestDistance = float.MAX;
    foreach (SCR_CampaignMilitaryBaseComponent point : bases)
    {
      if (!Wanted(point)) continue;
      foreach (SCR_CampaignMilitaryBaseComponent own : bases)
      {
        if (!own || OwnerOf(own) != faction) continue;
        float distance = Between(own, point);
        if (distance < bestDistance) { bestDistance = distance; best = point; }
      }
    }
    return best;
  }

  bool Wanted(SCR_CampaignMilitaryBaseComponent point)
  {
    return point && point.IsInitialized() && point.IsControlPoint() && OwnerOf(point) != faction && CaptureVerdict(point) == "can_capture";
  }

  static float Between(SCR_CampaignMilitaryBaseComponent one, SCR_CampaignMilitaryBaseComponent other)
  {
    return vector.DistanceXZ(one.GetOwner().GetOrigin(), other.GetOwner().GetOrigin());
  }

  // Where squads without a task wait. It stays where it is while the side holds
  // it, for as long as no other base is much nearer to the next control point.
  void Front(notnull array<SCR_CampaignMilitaryBaseComponent> bases)
  {
    SCR_CampaignMilitaryBaseComponent was = front;
    nextPoint = NextPoint(bases);
    if (!nextPoint) { front = null; return; }
    if (front && OwnerOf(front) != faction) front = null;
    foreach (SCR_CampaignMilitaryBaseComponent own : bases)
    {
      if (!own || !own.IsInitialized() || own == front || OwnerOf(own) != faction || !Safe(own)) continue;
      float margin = 0;
      if (front && front == was) margin = FORWARD_METRES;
      if (!front || Between(front, nextPoint) - Between(own, nextPoint) > margin) front = own;
    }
    if (front && front != was) Log("the front is " + BaseLabel(front) + ", " + Math.Round(Between(front, nextPoint)).ToString() + " m from " + BaseLabel(nextPoint) + ".");
  }

  // Nobody else takes it and the game sees no enemy in it.
  bool Safe(SCR_CampaignMilitaryBaseComponent base)
  {
    return Quiet(base) && !base.AreEnemiesPresent();
  }

  // A squad without a task goes to wait at the front, once for each front, so
  // that the way is shorter when the next control point comes into reach; one
  // squad a tick. It stays free on the way: a task or a lease takes it at once.
  void Forward(float now)
  {
    bool waits;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase == "idle" && !Riding(squad.group) && !Excused(squad)) waits = true;
      else squad.busyAt = now;
    }
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!waits || !campaign || !campaign.GetBaseManager()) return;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    Front(bases);
    if (!front || !Safe(front)) return;
    vector goal = nextPoint.GetOwner().GetOrigin();
    float left = Between(front, nextPoint);
    if (left > FORWARD_REACH) return;
    StavkaHqSquad crew = NextCrew();
    foreach (StavkaHqSquad free : squads)
    {
      if (free.phase != "idle" || free.alive == 0 || free == crew || free.sentTo == front || free.recruitedAway > 0) continue;
      if (vector.DistanceXZ(Middle(free), goal) - left < FORWARD_METRES || !Leaves(free, bases)) continue;
      if (now - free.busyAt < FORWARD_SECONDS) continue;
      GoForward(free, front, now, false);
      return;
    }
  }

  // Nothing keeps it where it stands: a base of its side that is not safe, or a
  // control point of its side with no other squad in it.
  bool Leaves(StavkaHqSquad squad, notnull array<SCR_CampaignMilitaryBaseComponent> bases)
  {
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || OwnerOf(base) != faction) continue;
      vector centre = base.GetOwner().GetOrigin();
      if (vector.DistanceXZ(Middle(squad), centre) > Math.Max(base.GetRadius(), SeizeRadius(base))) continue;
      if (!Safe(base)) { squad.busyAt = Now(); return false; }
      if (!base.IsControlPoint() || Holder(base)) continue;
      bool other = false;
      foreach (StavkaHqSquad stays : squads)
      {
        if (stays != squad && stays.phase == "idle" && !stays.forward && stays.alive > 0 && vector.DistanceXZ(Middle(stays), centre) <= SeizeRadius(base)) other = true;
      }
      if (!other) return false;
    }
    return true;
  }

  // The squad that stays for the build that may come next: of those not sent to
  // the front, the one nearest to the truck, or null. While a build is open there
  // is no next one, and a truck nearer to the front needs nobody to stay behind.
  StavkaHqSquad NextCrew()
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    SCR_CampaignFaction own = OwnFaction();
    if (!hq || !hq.ConstructionAccepted() || !own || !own.GetMainBase()) return null;
    StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(faction);
    if (construction.stopped || construction.placementDisabled || construction.HasOpenBuild() || construction.sites.IsEmpty()) return null;
    array<IEntity> vehicles = {};
    own.GetMainBase().StavkaStartingVehicles(vehicles);
    foreach (IEntity vehicle : vehicles)
    {
      if (StavkaHqConstruction.Supplies(vehicle) < 0) continue;
      StavkaHqSquad crew;
      float nearest = vector.DistanceXZ(front.GetOwner().GetOrigin(), vehicle.GetOrigin());
      foreach (StavkaHqSquad squad : squads)
      {
        if (squad.phase != "idle" || squad.alive == 0 || squad.sentTo == front || squad.recruitedAway > 0) continue;
        float distance = vector.DistanceXZ(Middle(squad), vehicle.GetOrigin());
        if (distance < nearest) { nearest = distance; crew = squad; }
      }
      return crew;
    }
    return null;
  }

  // The squad stays idle: on its way it is as free as where it stood. It waits
  // beside the place where players respawn, as a squad recruited there.
  void GoForward(StavkaHqSquad squad, SCR_CampaignMilitaryBaseComponent base, float now, bool again)
  {
    string note;
    vector point;
    vector beside;
    if (!again && nextPoint && base.GetSpawnPoint()) beside = Aside(base.GetSpawnPoint(), nextPoint.GetOwner().GetOrigin());
    if (!Go(squad, base, beside, now, again, point, note)) return;
    // The others are near then, not spread along the way.
    squad.waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
    squad.forward = true;
    squad.waitAt = point;
    squad.sentTo = base;
    string order = " goes to wait at ";
    if (again) order = " is sent again to wait at ";
    Log(squad.id + order + BaseLabel(base) + " for " + BaseLabel(nextPoint) + ", " + Math.Round(vector.DistanceXZ(Position(squad), point)).ToString() + " m away (from " + Position(squad).ToString() + " to " + point.ToString() + ", " + note + ").");
  }

  // The way to a task or to the front ended before the base: the engine dropped
  // the waypoint, or the squad stands still with it. A squad that got closer since
  // has not failed.
  void Lost(StavkaHqSquad squad, float now)
  {
    if (squad.closest - squad.dropDistance > STILL_METRES) squad.tries = 0;
    squad.closest = Math.Min(squad.closest, squad.dropDistance);
    // To stand still takes two minutes to see: one new order, not three.
    int tries = DROP_TRIES;
    if (!squad.dropped) tries = 1;
    string what = "the engine dropped " + squad.id + "'s waypoint (" + squad.dropReason + ")";
    if (!squad.dropped) what = squad.id + " stood still for " + STUCK_SECONDS.ToString() + " s";
    what += " " + Math.Round(squad.dropDistance).ToString() + " m from " + BaseLabel(squad.target);
    if (squad.tries < tries)
    {
      squad.tries++;
      string order = "; given again, ";
      if (StepAside(squad, now)) order = "; it steps aside and has it again, ";
      else Again(squad, now);
      Log(what + order + squad.tries.ToString() + " of " + tries.ToString() + ".", LogLevel.WARNING);
      return;
    }
    what += "; tried again " + squad.tries.ToString() + "x, it got no closer";
    if (squad.forward) { Idle(squad, what); return; }
    squad.bannedTask = squad.taskId;
    squad.bannedUntil = now + BAN_SECONDS;
    Idle(squad, what);
    float rest = BAN_SECONDS;
    if (NeediestTask(squad, now).IsEmpty()) rest = ONLY_TASK_BAN_SECONDS;
    squad.bannedUntil = now + rest;
    Log(squad.id + " leaves task " + squad.bannedTask + " for " + rest.ToString() + " s.");
  }

  // Away from where its leader stands: back and to one side of the way to its
  // target, the next time to the other side.
  bool StepAside(StavkaHqSquad squad, float now)
  {
    vector at = Leader(squad);
    vector way = squad.target.GetOwner().GetOrigin() - at;
    way[1] = 0;
    way.Normalize();
    vector side = Vector(way[2], 0, -way[0]);
    if (squad.tries % 2 == 0) side = side * -1.0;
    vector asked = at + (side * 0.8 - way * 0.6) * STEP_ASIDE_METRES;
    asked[1] = GetGame().GetWorld().GetSurfaceY(asked[0], asked[2]);
    string note;
    vector point = NavPoint(squad.group, asked, "10 15 10", note);
    if (!Give(squad, WP_SEIZE, point, 3)) return false;
    // The others may stand there already.
    squad.waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
    squad.asideFrom = at;
    squad.asideUntil = now + STEP_ASIDE_SECONDS;
    return true;
  }

  // A waypoint on open ground near the point, as the Conflict base places
  // its vehicles (SCR_WorldTools.FindEmptyTerrainPosition).
  static vector OpenGround(vector asked, float search, float clear)
  {
    vector place;
    if (SCR_WorldTools.FindEmptyTerrainPosition(place, asked, search, clear, 2)) return place;
    if (SCR_WorldTools.FindEmptyTerrainPosition(place, asked, search, clear * 0.5, 2)) return place;
    return asked;
  }

  // Where a squad stands up that is recruited where players respawn: beside the
  // respawn point, on the side toward `target` if there is room, so that nobody
  // spawns among its soldiers and it does not leave through them. The game
  // spawns a base's players at any of the places within its radius that carry
  // SCR_SpawnPositionComponent, so it is kept clear of each. Without room all
  // around, open ground near a place where a player would spawn now, as the game
  // picks it.
  static vector Aside(SCR_SpawnPoint respawn, vector target)
  {
    vector middle = respawn.GetOrigin();
    vector forward = target - middle;
    forward[1] = 0;
    if (forward.Length() < 1) forward = "0 0 1";
    forward.Normalize();
    array<float> turns = {0, 45, -45, 90, -90, 135, -135, 180};
    vector spare;
    for (int ring = 0; ring < 3; ring++)
    {
      foreach (float turn : turns)
      {
        vector asked = middle + StavkaHqConstruction.Rotate(forward, turn) * (ASIDE_METRES + ring * ASIDE_STEP);
        asked[1] = GetGame().GetWorld().GetSurfaceY(asked[0], asked[2]);
        vector place;
        if (!SCR_WorldTools.FindEmptyTerrainPosition(place, asked, ASIDE_SEARCH, SPAWN_CLEAR, 2) || !ClearOfSpawns(place) || !CanLeave(place)) continue;
        if (RoomForAll(place)) return place;
        if (spare == vector.Zero) spare = place;
      }
    }
    if (spare != vector.Zero) return spare;
    vector angles;
    vector at;
    respawn.GetPositionAndRotation(at, angles);
    return OpenGround(at, SPAWN_SEARCH, SPAWN_CLEAR);
  }

  // The game's search for open ground takes the waterline, a steep slope and
  // ground off the soldiers' navmesh. A navmesh tile that is not streamed in
  // cannot tell: it is asked for, and the place taken. The engine then puts each
  // soldier on the navmesh within 10 m, if there is any.
  static bool CanLeave(vector place)
  {
    if (!StavkaHqConstruction.LandRefusal(place).IsEmpty()) return false;
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (!aiWorld) return true;
    NavmeshWorldComponent navmesh = aiWorld.GetNavmeshWorldComponent("Soldiers");
    if (!navmesh) return true;
    if (!navmesh.IsTileLoaded(place))
    {
      navmesh.LoadTileIn(place);
      return true;
    }
    vector somewhere;
    return navmesh.GetReachablePoint(place, ON_NAVMESH, somewhere);
  }

  // The game stands a group up in a wedge, the last ones 8.5 m behind the first
  // (SCR_AIGroup.SpawnGroupMember; to the south, as the group is not turned), and
  // puts each on the nearest navmesh. Beside something low that can be the top of
  // it, and the soldier never gets down. Room for five: the squads of both sides
  // (SquadEntry) have four.
  static bool RoomForAll(vector place)
  {
    array<vector> wedge = {"3 0 -3", "-3 0 -3", "6 0 -6", "-6 0 -6"};
    foreach (vector offset : wedge)
    {
      vector spot = place + offset;
      spot[1] = GetGame().GetWorld().GetSurfaceY(spot[0], spot[2]);
      vector room;
      if (!SCR_WorldTools.FindEmptyTerrainPosition(room, spot, SOLDIER_CLEAR, SOLDIER_CLEAR, 2)) return false;
    }
    return true;
  }

  static bool ClearOfSpawns(vector place)
  {
    SCR_SpawnPositionComponentManager manager = SCR_SpawnPositionComponentManager.GetInstance(false);
    if (!manager) return true;
    array<SCR_SpawnPositionComponent> near = {};
    return manager.GetSpawnPositionsInRange(place, ASIDE_CLEAR, near) == 0;
  }

  // The point a squad is sent to near a base, on the soldiers' navmesh as
  // the engine places group members (SCR_AIGroup.SpawnGroupMember): open
  // ground first. After a drop the base's own position, searched wider, then
  // the side of the seizing area the squad comes from, then the side next to
  // it. A navmesh tile not yet streamed in is asked for.
  vector Approach(StavkaHqSquad squad, SCR_CampaignMilitaryBaseComponent base, int tried, out string note)
  {
    vector asked = base.GetOwner().GetOrigin();
    vector extents = "30 30 30";
    if (tried > 1)
    {
      vector side = Position(squad) - asked;
      side[1] = 0;
      side.Normalize();
      if (tried > 2) side = Vector(side[2], 0, -side[0]);
      asked = asked + side * (SeizeRadius(base) * 0.5);
      asked[1] = GetGame().GetWorld().GetSurfaceY(asked[0], asked[2]);
      extents = "15 30 15";
    }
    if (tried == 0)
    {
      asked = OpenGround(asked, SeizeRadius(base) * 0.5, SPAWN_CLEAR);
      extents = "10 10 10";
    }
    return NavPoint(squad.group, asked, extents, note);
  }

  // The point on the group's soldier navmesh closest to `asked`, within
  // `halfExtents`, as the engine places group members; a tile not streamed in
  // yet is asked for. `asked` itself when there is none (note says why).
  static vector NavPoint(SCR_AIGroup group, vector asked, vector halfExtents, out string note)
  {
    note = "off navmesh";
    if (!group) return asked;
    AIPathfindingComponent pathfinding = AIPathfindingComponent.Cast(group.FindComponent(AIPathfindingComponent));
    if (!pathfinding) return asked;
    NavmeshWorldComponent navmesh = pathfinding.GetNavmeshComponent();
    if (navmesh && !navmesh.IsTileLoaded(asked))
    {
      navmesh.LoadTileIn(asked);
      note = "navmesh tile requested";
    }
    vector snapped;
    if (!pathfinding.GetClosestPositionOnNavmesh(asked, halfExtents, snapped)) return asked;
    note = "on navmesh";
    return snapped;
  }

  bool Give(StavkaHqSquad squad, ResourceName prefab, vector position, float radius)
  {
    ClearOwn(squad);
    if (!squad.group) return false;
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return false;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (!waypoint) return false;
    waypoint.SetCompletionRadius(radius);
    squad.group.AddWaypoint(waypoint);
    squad.waypoint = waypoint;
    orders++;
    return true;
  }

  // On foot to a base, to the place `asked` there if one is given, `again` after
  // a try that failed: the waypoint, and what ObserveSquads measures its way by.
  bool Go(StavkaHqSquad squad, SCR_CampaignMilitaryBaseComponent base, vector asked, float now, bool again, out vector point, out string note)
  {
    squad.asideUntil = 0;
    if (!again)
    {
      squad.tries = 0;
      squad.closest = vector.DistanceXZ(Middle(squad), base.GetOwner().GetOrigin());
    }
    if (asked == vector.Zero) point = Approach(squad, base, squad.tries, note);
    else point = NavPoint(squad.group, asked, "10 10 10", note);
    if (!Give(squad, WP_SEIZE, point, SeizeRadius(base) * 0.4)) { Log(squad.id + " could not be given its waypoint.", LogLevel.WARNING); return false; }
    squad.target = base;
    squad.wentFrom = Middle(squad);
    squad.lastProgressAt = now;
    squad.stuck = false;
    return true;
  }

  void Seize(StavkaHqSquad squad, string taskId, float now, bool again)
  {
    StavkaHqTask task = LiveTask(taskId);
    if (!task || task.verdict != "can_capture") return;
    SCR_CampaignMilitaryBaseComponent base = task.base;
    string note;
    vector point;
    if (!Go(squad, base, vector.Zero, now, again, point, note)) return;
    squad.taskId = taskId;
    squad.phase = "moving";
    string route = Math.Round(vector.DistanceXZ(Position(squad), point)).ToString() + " m away (from " + Position(squad).ToString() + " to " + point.ToString() + ", " + note + ")";
    if (again) Log(squad.id + " is sent again to " + BaseLabel(base) + ", " + route + ".");
    else Log(squad.id + " moves on " + BaseLabel(base) + " for task " + taskId + ", " + route + ".");
  }

  // A vehicle a member of the group sits in, or null.
  static IEntity Riding(SCR_AIGroup group)
  {
    if (!group) return null;
    array<AIAgent> agents = {};
    group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || !Alive(agent.GetControlledEntity())) continue;
      IEntity vehicle = CompartmentAccessComponent.GetVehicleIn(agent.GetControlledEntity());
      if (vehicle) return vehicle;
    }
    return null;
  }

  // The crew of a delivery that ended on the road still sits in the truck.
  // It gets out before anything else: the truck is then free for the next
  // delivery and not driven off to a base. True while that is under way; a
  // squad that will not get out takes tasks as it is. Never out of a vehicle
  // a player is in.
  bool GetOut(StavkaHqSquad squad, float now)
  {
    IEntity vehicle = Riding(squad.group);
    if (!vehicle || StavkaHqConstruction.HasPlayer(vehicle))
    {
      squad.ridingAt = -1;
      squad.getOuts = 0;
      return false;
    }
    if (squad.ridingAt >= 0 && now - squad.ridingAt < GET_OUT_SECONDS) return true;
    if (squad.getOuts >= GET_OUT_TRIES) return false;
    squad.ridingAt = now;
    squad.getOuts++;
    if (!Give(squad, WP_GET_OUT, vehicle.GetOrigin(), 10)) return false;
    Log(squad.id + " gets out of its vehicle and leaves it (" + squad.getOuts.ToString() + "/" + GET_OUT_TRIES.ToString() + ").");
    return true;
  }

  // The last order of a squad in a vehicle when Stavka stops commanding: the
  // side may have no other truck that can place an HQ. Never out of a vehicle a
  // player is in, and not behind an order of somebody else.
  void Dismount(StavkaHqSquad squad)
  {
    if (squad.phase != "suspended" || !PlayerHold(squad).IsEmpty() || OutsideOrder(squad)) return;
    IEntity vehicle = Riding(squad.group);
    if (!vehicle || StavkaHqConstruction.HasPlayer(vehicle)) return;
    if (Give(squad, WP_GET_OUT, vehicle.GetOrigin(), 10)) Log(squad.id + " gets out of its vehicle and leaves it, as its last order.");
  }

  void Hold(StavkaHqSquad squad, SCR_CampaignMilitaryBaseComponent base, float now)
  {
    string note;
    vector point = Approach(squad, base, 0, note);
    if (!Give(squad, WP_HOLD, point, SeizeRadius(base) * 0.6)) return;
    squad.target = base;
    squad.phase = "holding";
    squad.heldSince = now;
    Log(squad.id + " holds " + BaseLabel(base) + ".");
  }

  void Idle(StavkaHqSquad squad, string why)
  {
    ClearOwn(squad);
    squad.phase = "idle";
    squad.taskId = "";
    squad.forward = false;
    Log(squad.id + " waits (" + why + ").");
  }

  // ---------------------------------------------------------------- recruitment

  // The faction's catalog GROUP entry for this file's squad, with its price.
  SCR_EntityCatalogEntry SquadEntry(out int cost)
  {
    SCR_Faction own = OwnFaction();
    if (!own) return null;
    SCR_EntityCatalog catalog = own.GetFactionEntityCatalogOfType(EEntityCatalogType.GROUP);
    if (!catalog) return null;
    array<SCR_EntityCatalogEntry> entries = {};
    catalog.GetEntityListWithData(SCR_EntityCatalogSpawnerData, entries);
    string wanted = "Group_US_FireTeam.et";
    if (faction == "USSR") wanted = "Group_USSR_FireGroup.et";
    foreach (SCR_EntityCatalogEntry entry : entries)
    {
      string prefab = entry.GetPrefab();
      if (!prefab.EndsWith("/" + wanted)) continue;
      SCR_EntityCatalogSpawnerData data = SCR_EntityCatalogSpawnerData.Cast(entry.GetEntityDataOfType(SCR_EntityCatalogSpawnerData));
      if (!data) return null;
      cost = data.GetSupplyCost();
      return entry;
    }
    return null;
  }

  // The barracks' catalog spawner that offers this entry: the
  // SCR_CatalogEntitySpawnerComponent in the barracks composition whose
  // current faction asset list holds it.
  static SCR_CatalogEntitySpawnerComponent Spawner(IEntity root, SCR_EntityCatalogEntry entry, int depth = 0)
  {
    if (!root || depth > 4) return null;
    SCR_CatalogEntitySpawnerComponent spawner = SCR_CatalogEntitySpawnerComponent.Cast(root.FindComponent(SCR_CatalogEntitySpawnerComponent));
    if (spawner)
    {
      for (int i = 0; i < 256; i++)
      {
        SCR_EntityCatalogEntry offered = spawner.GetEntryAtIndex(i);
        if (!offered) break;
        if (offered == entry) return spawner;
      }
    }
    IEntity child = root.GetChildren();
    while (child)
    {
      SCR_CatalogEntitySpawnerComponent found = Spawner(child, entry, depth + 1);
      if (found) return found;
      child = child.GetSibling();
    }
    return null;
  }

  // What must stay in a base's stock for the faction's players: one loadout,
  // which the base charges to respawn there (half with barracks) and an HQ,
  // where respawning is free, charges at its armory; a group's soldiers where
  // the base has barracks; a truck where it has a vehicle depot.
  static int SupplyReserve(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return 0;
    int reserve;
    if (base.IsHQ()) reserve = GEAR_PRICE;
    else if (base.CostSuppliesToSpawn()) reserve = Math.Round(GEAR_PRICE * base.GetBaseSpawnCostFactor());
    if (base.GetServiceByType(SCR_EServicePointType.BARRACKS)) reserve += GROUP_PRICE;
    if (base.GetServiceByType(SCR_EServicePointType.LIGHT_VEHICLE_DEPOT) || base.GetServiceByType(SCR_EServicePointType.HEAVY_VEHICLE_DEPOT)) reserve += TRUCK_PRICE;
    return reserve;
  }

  // What the faction's next build takes from this HQ: what its truck lacks of
  // the price, and a crew (`price`) unless one is on lease or a free squad can
  // be it. 0 while construction is off, has no site or has no truck.
  int BuildNeeds(SCR_CampaignMilitaryBaseComponent home, int price)
  {
    StavkaHq hq = StavkaHq.ForFaction(faction);
    if (!hq || !hq.ConstructionAccepted()) return 0;
    StavkaHqConstruction construction = StavkaHqConstruction.ForFaction(faction);
    if (construction.stopped || construction.placementDisabled) return 0;
    if (!construction.HasOpenBuild() && (construction.sites.IsEmpty() || construction.lastReady == "no_truck")) return 0;
    array<IEntity> vehicles = {};
    home.StavkaStartingVehicles(vehicles);
    float aboard = -1;
    foreach (IEntity vehicle : vehicles) aboard = Math.Max(aboard, StavkaHqConstruction.Supplies(vehicle));
    if (aboard < 0) return 0;
    int needs = Math.Max(0, BUILD_SUPPLIES - aboard);
    bool crewed = IdleNear(home.GetOwner().GetOrigin()) != null;
    foreach (StavkaHqSquad squad : squads) if (squad.phase == "leased") crewed = true;
    if (!crewed) needs += price;
    return needs;
  }

  // What a recruitment at this price leaves at the base that pays it. A
  // build's own crew does not have to leave what the build needs. A full HQ
  // always pays one squad: with an empty truck the sum is 970, and an HQ that
  // holds 1000 would never have 300 beyond it.
  int Keep(SCR_CampaignMilitaryBaseComponent base, bool crew, int price)
  {
    int keep = SupplyReserve(base);
    if (crew || !base.IsHQ()) return keep;
    return Math.Max(keep, Math.Min(keep + BuildNeeds(base, price), base.GetSuppliesMax() - price));
  }

  // Where this faction recruits now: of the HQ and the held bases with a
  // barracks, the nearest to `target` that pays the price and keeps what it must
  // (Keep). A barracks that sells the squad comes first, with the stock gates
  // that do not need a requesting player (SCR_CatalogEntitySpawnerComponent
  // GetRequestState and PerformSpawn): the entry is in its asset list, supplies
  // consumption is on, and a spawn slot is free, where the squad appears. If one
  // of these fails, that base recruits nothing. The stock barracks sell no squad
  // on 1.9.0.42. Where none is sold it is beside the base's respawn point
  // (Aside), while the game lets the faction's players respawn there
  // (SCR_CampaignMilitaryBaseComponent.HandleSpawnPointFaction: the base is in
  // radio contact with the HQ and nobody is capturing it).
  // `bootstrap` says that it is the HQ.
  SCR_CampaignMilitaryBaseComponent Source(vector target, bool crew, SCR_EntityCatalogEntry entry, int cost, out string reason, out bool bootstrap, out vector at, out bool shortOfSupplies)
  {
    shortOfSupplies = false;
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    SCR_CampaignFaction own = OwnFaction();
    if (!campaign || !campaign.GetBaseManager() || !own) { reason = "no Conflict game mode"; return null; }
    SCR_EntityCatalogSpawnerData spawnerData = SCR_EntityCatalogSpawnerData.Cast(entry.GetEntityDataOfType(SCR_EntityCatalogSpawnerData));
    if (!spawnerData) { reason = "the catalog squad has no spawner data"; return null; }
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases, own);
    SCR_CampaignMilitaryBaseComponent best;
    SCR_EntitySpawnerSlotComponent bestSlot;
    float bestDistance = float.MAX;
    float homeDistance = float.MAX;
    reason = "no held base can raise a squad for " + cost.ToString() + " supplies";
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || base.GetFaction() != own) continue;
      SCR_ServicePointComponent barracks = base.GetServiceByType(SCR_EServicePointType.BARRACKS);
      if (!barracks && !base.IsHQ()) continue;
      float distance = vector.DistanceXZ(base.GetOwner().GetOrigin(), target);
      if (base.IsHQ()) homeDistance = distance;
      int kept = Keep(base, crew, cost);
      if (base.GetSupplies() - kept < cost)
      {
        shortOfSupplies = true;
        reason += "; " + BaseLabel(base) + " has " + Math.Round(base.GetSupplies()).ToString() + " and keeps " + kept.ToString();
        continue;
      }
      SCR_CatalogEntitySpawnerComponent spawner = null;
      SCR_EntitySpawnerSlotComponent slot = null;
      if (barracks)
      {
        IEntity composition = barracks.GetOwner();
        if (composition && composition.GetRootParent()) composition = composition.GetRootParent();
        spawner = Spawner(composition, entry);
      }
      if (spawner)
      {
        // Sold here: only as the barracks sells it, never beside it.
        if (!spawner.IsSuppliesConsumptionEnabled()) { reason += "; the barracks at " + BaseLabel(base) + " does not charge supplies"; continue; }
        slot = spawner.GetFreeSlot(spawnerData);
        if (!slot) { reason += "; no free spawn slot at the barracks of " + BaseLabel(base); continue; }
      }
      else if (!base.GetSpawnPoint() || base.GetSpawnPoint().GetFactionKey() != faction)
      {
        reason += "; nobody can respawn at " + BaseLabel(base) + " now";
        continue;
      }
      if (best && ((bestSlot && !slot) || ((bestSlot != null) == (slot != null) && distance >= bestDistance))) continue;
      best = base;
      bestSlot = slot;
      bestDistance = distance;
    }
    if (!best) return null;
    // A crew walks to its truck: no farther than from the HQ, which has the
    // price again within minutes.
    if (crew && !bestSlot && bestDistance > homeDistance) { reason += "; " + BaseLabel(best) + " is too far for a crew"; return null; }
    reason = "";
    bootstrap = best.IsHQ();
    if (bestSlot) at = OpenGround(bestSlot.GetOwner().GetOrigin(), SPAWN_SEARCH, SPAWN_CLEAR);
    else at = Aside(best.GetSpawnPoint(), target);
    return best;
  }

  // A refusal is counted every time and logged when its reason changes. The
  // caller waits REFUSED_SECONDS with the next try.
  void Refuse(string why, bool capacity)
  {
    if (capacity) refusedCap++;
    else refusedRes++;
    if (why == lastRefusal) return;
    lastRefusal = why;
    Log("no recruitment: " + why + ".");
  }

  int Waiting()
  {
    int count;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase == "idle" && squad.alive > 0) count++;
    }
    return count;
  }

  // The live soldiers of the seat's squads, a player's among them; a squad
  // whose soldiers are still to come counts whole.
  int Soldiers()
  {
    int count;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.everAlive) count += squad.alive;
      else if (squad.phase != "lost") count += SQUAD_SOLDIERS;
    }
    return count;
  }

  // The live task the next squad is recruited for: a control point short of
  // squads if there is one, else any other base short of them.
  StavkaHqTask ShortOfSquads(float now)
  {
    StavkaHqTask wanted;
    int waiting = Waiting();
    foreach (string id, StavkaHqTask task : tasks)
    {
      if (!task.live || task.verdict != "can_capture") continue;
      if (now < task.restUntil || SquadsOn(id) + waiting >= SQUADS_PER_TASK) continue;
      if (task.base.IsControlPoint()) return task;
      if (!wanted) wanted = task;
    }
    return wanted;
  }

  void Recruit(StavkaHq hq, float now)
  {
    if (recruitHalted || now < nextRecruit || now < nextSeize) return;
    StavkaHqTask wanted = ShortOfSquads(now);
    if (!wanted) return;
    nextSeize = now + RECRUIT_SECONDS;
    // The flag, the seat and the task, again, at the moment of recruitment.
    if (!InControl(hq) || !LiveTask(wanted.id)) return;
    SCR_Task nativeTask = SCR_TaskSystem.GetTaskFromTaskID(wanted.id, false);
    if (!nativeTask || (nativeTask.GetTaskState() != SCR_ETaskState.CREATED && nativeTask.GetTaskState() != SCR_ETaskState.ASSIGNED)) return;
    string why;
    string kind;
    SCR_EntityCatalogEntry entry;
    int cost;
    SCR_CampaignMilitaryBaseComponent source;
    bool bootstrap;
    vector at;
    SCR_ResourceConsumer consumer;
    if (!SeatHasRoom(why, kind) || !Recruitable(wanted.base.GetOwner().GetOrigin(), false, why, kind, entry, cost, source, bootstrap, at, consumer))
    {
      wanted.waiting = kind;
      wanted.waitingAt = now;
      Refuse(why, kind == "capacity");
      nextSeize = now + REFUSED_SECONDS;
      return;
    }
    wanted.waiting = "";
    StavkaHqSquad squad = Hire(wanted.id, entry, cost, source, bootstrap, at, consumer, now);
    if (!squad) return;
    wanted.recruits++;
    if (wanted.recruits >= RECRUITS_PER_TASK)
    {
      wanted.recruits = 0;
      wanted.restUntil = now + TASK_REST_SECONDS;
      Log("task " + wanted.id + " had " + RECRUITS_PER_TASK.ToString() + " squads recruited for it; no more for " + TASK_REST_SECONDS.ToString() + " s.");
    }
    Seize(squad, wanted.id, now, false);
  }

  // One more squad keeps the seat within its share of the engine's limit.
  bool SeatHasRoom(out string why, out string kind)
  {
    AIWorld aiWorld = GetGame().GetAIWorld();
    if (!aiWorld) return true;
    int soldiers = Soldiers();
    int most = aiWorld.GetLimitOfActiveAIs() * SEAT_SHARE;
    if (soldiers + SQUAD_SOLDIERS <= most) return true;
    why = "the seat has " + soldiers.ToString() + " of its " + most.ToString() + " soldiers";
    kind = "capacity";
    return false;
  }

  // Every gate of a recruitment near `near`, a build's crew or a squad for a
  // Seize task, with nothing spent: the catalog squad and price, the engine's
  // AI budget, the source (Source) and its consumer, able to pay now. `why` and
  // `kind` say why not.
  // `kind` is "capacity" (the engine's AI budget), "supplies" (the payer
  // cannot pay the price) or "" for any other refusal.
  bool Recruitable(vector near, bool crew, out string why, out string kind, out SCR_EntityCatalogEntry entry, out int cost, out SCR_CampaignMilitaryBaseComponent source, out bool bootstrap, out vector at, out SCR_ResourceConsumer consumer)
  {
    kind = "";
    if (recruitHalted) { why = "recruitment is stopped this epoch after a charge fault"; return false; }
    entry = SquadEntry(cost);
    if (!entry || cost <= 0) { why = "the faction's catalog has no priced squad"; return false; }
    Resource resource = Resource.Load(entry.GetPrefab());
    if (!resource || !resource.IsValid()) { why = "the catalog squad's prefab does not load"; return false; }
    // The barracks' own AI limit (SCR_CatalogEntitySpawnerComponent's
    // AI_LIMIT_REACHED: the game mode's SCR_SpawnerAIGroupManagerComponent,
    // AIWorld.CanActivateGroup), and room for the squad below AI_SHARE of it.
    AIWorld aiWorld = GetGame().GetAIWorld();
    SCR_SpawnerAIGroupManagerComponent groupManager;
    if (GetGame().GetGameMode()) groupManager = SCR_SpawnerAIGroupManagerComponent.Cast(GetGame().GetGameMode().FindComponent(SCR_SpawnerAIGroupManagerComponent));
    if (!aiWorld || !groupManager || groupManager.IsAtAILimit() || aiWorld.GetCurrentNumOfActiveAIs() + SQUAD_SOLDIERS > aiWorld.GetLimitOfActiveAIs() * AI_SHARE)
    {
      string budget = "no AI world";
      if (aiWorld) budget = aiWorld.GetCurrentNumOfActiveAIs().ToString() + " of " + aiWorld.GetLimitOfActiveAIs().ToString() + " active AI";
      why = "the engine's active-AI budget, " + budget;
      kind = "capacity";
      return false;
    }
    string reason;
    bool shortOfSupplies;
    source = Source(near, crew, entry, cost, reason, bootstrap, at, shortOfSupplies);
    if (!source) { why = reason; if (shortOfSupplies) kind = "supplies"; return false; }
    SCR_ResourceComponent resources = source.GetResourceComponent();
    if (resources) consumer = resources.GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
    if (!consumer) { why = "no supply consumer at " + BaseLabel(source); return false; }
    // A consumer that is not consuming answers every request SUFFICIENT and
    // takes nothing (SCR_ResourceConsumer.RequestConsumtion): never recruit
    // there.
    if (!consumer.IsConsuming()) { why = "the supplies at " + BaseLabel(source) + " cannot be consumed now"; return false; }
    SCR_ResourceConsumtionResponse available = consumer.RequestAvailability(cost);
    if (available.GetReason() != EResourceReason.SUFFICIENT) { why = "supplies at " + BaseLabel(source) + " are below the price " + cost.ToString(); kind = "supplies"; return false; }
    why = "";
    return true;
  }

  // Spawn the squad at the source and charge its price once; the squad, or
  // null when it could not be spawned or paid (then nothing is kept).
  StavkaHqSquad Hire(string forTask, SCR_EntityCatalogEntry entry, int cost, SCR_CampaignMilitaryBaseComponent source, bool bootstrap, vector at, SCR_ResourceConsumer consumer, float now)
  {
    nextRecruit = now + RECRUIT_SECONDS;
    Resource resource = Resource.Load(entry.GetPrefab());
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = at;
    SCR_AIGroup group = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (!group || !group.GetFaction() || group.GetFaction().GetFactionKey() != faction)
    {
      if (group) SCR_EntityHelper.DeleteEntityAndChildren(group);
      spawnFail++;
      nextRecruit = now + REFUSED_SECONDS;
      Log("the squad could not be spawned at " + BaseLabel(source) + "; nothing was charged.", LogLevel.WARNING);
      return null;
    }
    // Charged once, now that the group exists, as the barracks charges. The
    // consumer's own aggregate, read on the server right around the
    // synchronous debit, is the amount paid; only exactly the price keeps the
    // group.
    float before = consumer.GetAggregatedResourceValue();
    SCR_ResourceConsumtionResponse charged = consumer.RequestConsumtion(cost);
    float after = consumer.GetAggregatedResourceValue();
    float paid = before - after;
    if (charged.GetReason() != EResourceReason.SUFFICIENT || Math.AbsFloat(paid - cost) >= 0.5)
    {
      SCR_EntityHelper.DeleteEntityAndChildren(group);
      chargeFaults++;
      recruitHalted = true;
      Log("RUN INVALID FOR VICTORY PROOF: recruitment stopped: the charge at " + BaseLabel(source) + " answered " + typename.EnumToString(EResourceReason, charged.GetReason())
        + " and moved its supplies " + before.ToString() + " -> " + after.ToString() + " (paid " + paid.ToString() + ", price " + cost.ToString()
        + "); the unpaid group was removed, is not counted, and no further recruitment is tried this epoch. Nothing is refunded.", LogLevel.WARNING);
      return null;
    }
    recruits++;
    if (bootstrap) bootstrapRecruits++;
    spent += cost;
    lastCost = cost;
    lastBefore = before;
    lastAfter = after;
    lastBootstrap = bootstrap;
    lastRefusal = "";
    StavkaHqSquad squad = new StavkaHqSquad();
    sequence++;
    squad.id = "sq-" + faction + "-" + sequence.ToString();
    squad.group = group;
    squad.prefab = entry.GetPrefab();
    squad.cost = cost;
    squad.source = BaseLabel(source);
    squad.recruitedAt = now;
    squad.lastProgressAt = now;
    squads.Insert(squad);
    StavkaHqRecruit paidFor = new StavkaHqRecruit();
    paidFor.squadId = squad.id;
    paidFor.payer = BaseLabel(source);
    paidFor.payerName = StavkaHqReport.Place(source, faction);
    paidFor.at = now;
    paidFor.price = cost;
    paidFor.before = before;
    paidFor.after = after;
    paidFor.bootstrap = bootstrap;
    paidFor.forTask = forTask;
    ledger.Insert(paidFor);
    string where = BaseLabel(source);
    if (bootstrap) where = "its HQ " + where;
    Log("recruited " + squad.id + " (" + entry.GetPrefab() + ") at " + where + " for task " + forTask
      + "; catalog price " + cost.ToString() + ", supplies " + Math.Round(before).ToString() + " -> " + Math.Round(after).ToString() + ".");
    return squad;
  }

  // ---------------------------------------------------------------- lease

  StavkaHqSquad Find(string squadId)
  {
    foreach (StavkaHqSquad squad : squads) { if (squad.id == squadId) return squad; }
    return null;
  }

  // The Establish task is live, of this faction, and Stavka selected it.
  bool LiveEstablish(string taskId, out string why)
  {
    if (!s_Establish || s_Establish.Get(taskId) != faction) { why = "task " + taskId + " is not an Establish task Stavka selected for " + faction; return false; }
    SCR_EstablishBaseTaskEntity task = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
    if (!task) { why = "the game has no Establish task " + taskId; return false; }
    if (task.GetTaskState() != SCR_ETaskState.CREATED && task.GetTaskState() != SCR_ETaskState.ASSIGNED) { why = "Establish task " + taskId + " is " + typename.EnumToString(SCR_ETaskState, task.GetTaskState()); return false; }
    return true;
  }

  // Why no lease can start now, or "".
  string LeaseGate()
  {
    if (stopped) return "the squads are off";
    if (suspended) return "the squads are suspended";
    if (!InControl(StavkaHq.ForFaction(faction))) return "Stavka is not in control of the " + faction + " seat";
    return "";
  }

  // The idle squad nearest `near` that may be leased, or null. Membership
  // and player precedence are read again now, not from the last tick, so a
  // squad a player took since is never lent. Never the squad `avoid`.
  StavkaHqSquad IdleNear(vector near, string avoid = "")
  {
    StavkaHqSquad best;
    float bestDistance = float.MAX;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.phase != "idle" || !squad.group || !squad.lessee.IsEmpty() || squad.id == avoid) continue;
      Track(squad);
      if (squad.alive <= 0 || !PlayerHold(squad).IsEmpty() || OutsideOrder(squad)) continue;
      float distance = vector.DistanceXZ(Position(squad), near);
      if (distance < bestDistance) { bestDistance = distance; best = squad; }
    }
    return best;
  }

  // Whether a worker can be had near `near` now, with nothing spent: an idle
  // squad (payer null, price 0), or a recruitment through every gate (the
  // base that would pay, and the catalog price).
  bool WorkerAvailable(vector near, out string why, out SCR_CampaignMilitaryBaseComponent payer, out int price)
  {
    payer = null;
    price = 0;
    why = LeaseGate();
    if (!why.IsEmpty()) return false;
    if (IdleNear(near)) return true;
    if (Now() < nextRecruit) { why = "the next recruitment is in " + Math.Ceil(nextRecruit - Now()).ToString() + " s"; return false; }
    string kind;
    SCR_EntityCatalogEntry entry;
    bool bootstrap;
    vector at;
    SCR_ResourceConsumer consumer;
    if (!Recruitable(near, true, why, kind, entry, price, payer, bootstrap, at, consumer)) { price = 0; payer = null; return false; }
    return true;
  }

  // Lease a squad to `lessee` as a worker for a live Establish task Stavka
  // selected: the idle squad nearest `near`, or one recruited for it through
  // the same gates and price. One per Establish task. The squad id, or "" and
  // why. The lessee orders the group (LeasedGroup) until it Returns it once,
  // or the game ends the lease (GetOnLeaseEnded). Never the squad `avoid`.
  string Lease(string lessee, vector near, string establishTaskId, out string why, string avoid = "")
  {
    // The seat is back and only this file's next tick has not seen it: resume
    // now, so a waiting squad can be leased before it is sent elsewhere.
    if (suspended && !stopped && InControl(StavkaHq.ForFaction(faction))) Resume();
    why = LeaseGate();
    if (lessee.IsEmpty()) why = "no lessee named";
    if (why.IsEmpty()) LiveEstablish(establishTaskId, why);
    if (why.IsEmpty())
    {
      foreach (StavkaHqSquad held : squads)
      {
        if (held.phase == "leased" && held.leaseTask == establishTaskId) why = held.id + " is already leased for task " + establishTaskId;
      }
    }
    if (!why.IsEmpty()) { Log("no lease for " + lessee + ": " + why + "."); return ""; }
    float now = Now();
    StavkaHqSquad squad = IdleNear(near, avoid);
    if (!squad)
    {
      if (now < nextRecruit) { why = "the next recruitment is in " + Math.Ceil(nextRecruit - now).ToString() + " s"; return ""; }
      string kind;
      SCR_EntityCatalogEntry entry;
      int cost;
      SCR_CampaignMilitaryBaseComponent source;
      bool bootstrap;
      vector at;
      SCR_ResourceConsumer consumer;
      if (!Recruitable(near, true, why, kind, entry, cost, source, bootstrap, at, consumer)) { Refuse(why, kind == "capacity"); nextRecruit = now + REFUSED_SECONDS; return ""; }
      squad = Hire(establishTaskId, entry, cost, source, bootstrap, at, consumer, now);
      if (!squad) { why = "the squad could not be recruited"; return ""; }
    }
    ClearOwn(squad);
    squad.phase = "leased";
    squad.taskId = "";
    squad.lessee = lessee;
    squad.leaseTask = establishTaskId;
    Log(squad.id + " is leased to " + lessee + " for Establish task " + establishTaskId + ".");
    return squad.id;
  }

  // The leased squad's group, for its lessee to order; null if not leased.
  SCR_AIGroup LeasedGroup(string squadId)
  {
    StavkaHqSquad squad = Find(squadId);
    if (!squad || squad.phase != "leased") return null;
    return squad.group;
  }

  // Who holds the squad on lease, or "".
  string Lessee(string squadId)
  {
    StavkaHqSquad squad = Find(squadId);
    if (!squad || squad.phase != "leased") return "";
    return squad.lessee;
  }

  // Hand a lease from one lessee to another in one step, with no callback in
  // between.
  bool Transfer(string squadId, string from, string to)
  {
    StavkaHqSquad squad = Find(squadId);
    string why;
    if (!squad || squad.phase != "leased") why = "it is not leased";
    else if (squad.lessee != from) why = "it is not leased to " + from;
    else if (to.IsEmpty()) why = "no new lessee named";
    if (!why.IsEmpty()) { Log("Transfer of " + squadId + " from " + from + " to " + to + " refused: " + why + ".", LogLevel.WARNING); return false; }
    squad.lessee = to;
    Log(squad.id + " is transferred from " + from + " to " + to + " (Establish task " + squad.leaseTask + ").");
    return true;
  }

  // The lessee gives the squad back, exactly once; it waits for a task. A
  // second Return, or one by anyone else, changes nothing.
  bool Return(string squadId, string lessee)
  {
    StavkaHqSquad squad = Find(squadId);
    string why;
    if (!squad || squad.phase != "leased") why = "it is not leased";
    else if (squad.lessee != lessee) why = "it is not leased to " + lessee;
    if (!why.IsEmpty()) { Log("Return of " + squadId + " by " + lessee + " refused: " + why + ".", LogLevel.WARNING); return false; }
    squad.lessee = "";
    squad.leaseTask = "";
    squad.phase = "idle";
    // A loan that got too long: the lessee may see it before Suspend does.
    if (suspended) squad.phase = "suspended";
    Log(squad.id + " is returned by " + lessee + "; it waits for a task.");
    return true;
  }

  // The game ends a lease: the lessee is told once and may no longer order
  // or return the squad.
  void EndLease(StavkaHqSquad squad, string why)
  {
    string lessee = squad.lessee;
    squad.lessee = "";
    squad.leaseTask = "";
    if (squad.phase == "leased") squad.phase = "idle";
    Log(squad.id + "'s lease to " + lessee + " ended (" + why + ").");
    if (s_OnLeaseEnded) s_OnLeaseEnded.Invoke(faction, squad.id, lessee, why);
  }

  // ---------------------------------------------------------------- activity

  // The faction the engine's seizing timer at the base runs for now, ""
  // when none runs; false when the base has no seizing data.
  static bool TimerFaction(SCR_CampaignMilitaryBaseComponent base, out string factionKey)
  {
    factionKey = "";
    SCR_CampaignSeizingComponent seizing = Seizing(base);
    if (!seizing) return false;
    seizing.StavkaProgress(factionKey);
    return true;
  }

  // A live soldier of a squad working the task stands in the base's seizing
  // area now.
  bool SquadInArea(string taskId, SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base) return false;
    vector centre = base.GetOwner().GetOrigin();
    float radius = SeizeRadius(base);
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.taskId != taskId || (squad.phase != "moving" && squad.phase != "holding")) continue;
      foreach (IEntity member : squad.members)
      {
        if (Alive(member) && vector.DistanceXZ(member.GetOrigin(), centre) <= radius) return true;
      }
    }
    return false;
  }

  // The stage of a Seize task this executor works, "" when it cannot say:
  // capturing (a squad soldier in the area and the engine's timer running
  // for this faction), holding (in the area and no timer running at all;
  // left out when it runs for another faction or there is no seizing data),
  // moving (squads on the way), awaiting_supplies / awaiting_capacity (the
  // game refused this task's last recruitment for that, within
  // WAITING_SECONDS), idle (no squad and no such refusal). Nothing is claimed
  // while Stavka is not in control.
  string StageOf(StavkaHqTask task)
  {
    if (suspended || stopped) return "";
    if (SquadInArea(task.id, task.base))
    {
      string timer;
      if (!TimerFaction(task.base, timer)) return "";
      if (timer == faction) return "capturing";
      if (timer.IsEmpty()) return "holding";
      return "";
    }
    if (SquadsOn(task.id) > 0) return "moving";
    if (!task.live) return "";
    if (!task.waiting.IsEmpty() && Now() - task.waitingAt <= WAITING_SECONDS) return "awaiting_" + task.waiting;
    return "idle";
  }

  // `{"groups":N,"members_alive":N,"stage":"…"}` of a Seize task this
  // executor works, or ""; the stage is left out when it cannot be said.
  string ActivityOf(string taskId)
  {
    StavkaHqTask task = tasks.Get(taskId);
    if (!task) return "";
    int groups, members;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.taskId != taskId || (squad.phase != "moving" && squad.phase != "holding")) continue;
      groups++;
      members += squad.alive;
    }
    string json = "{\"groups\":" + groups.ToString() + ",\"members_alive\":" + members.ToString();
    string stage = StageOf(task);
    if (!stage.IsEmpty()) json += ",\"stage\":\"" + stage + "\"";
    return json + "}";
  }

  // ---------------------------------------------------------------- control

  // `lent`: leased squads stay with their lessee. The leases end when a player
  // takes the role or the grant ends meanwhile, or after LENT_SECONDS; then
  // every squad in a vehicle leaves it.
  void Suspend(string why, bool lent = false)
  {
    if (stopped) return;
    if (!lent)
    {
      foreach (StavkaHqSquad leased : squads)
      {
        if (leased.phase != "leased") continue;
        EndLease(leased, "suspended");
        leased.phase = "suspended";
      }
    }
    if (!suspended)
    {
      suspended = true;
      suspendedAt = Now();
      dismounted = false;
      int cleared;
      foreach (StavkaHqSquad squad : squads)
      {
        if (squad.phase == "leased") continue;
        if (squad.waypoint) cleared++;
        ClearOwn(squad);
        squad.interrupted = "";
        if (squad.phase == "moving" || squad.phase == "holding") squad.interrupted = squad.phase;
        if (squad.phase != "player" && squad.phase != "lost" && squad.phase != "outside") squad.phase = "suspended";
      }
      Log("suspended (" + why + "); " + cleared.ToString() + " Stavka waypoints removed, " + squads.Count().ToString() + " squads stay in the world.");
    }
    if (lent || dismounted) return;
    dismounted = true;
    foreach (StavkaHqSquad rider : squads) Dismount(rider);
  }

  void Resume()
  {
    suspended = false;
    Log("Stavka is in control again; squads go on with what they did, waiting ones take tasks.");
    float now = Now();
    // Recruitment gets its time again before a base gives up its squad.
    foreach (string taskId, StavkaHqTask task : tasks) task.unmannedSince = -1;
    foreach (StavkaHqSquad squad : squads)
    {
      string interrupted = squad.interrupted;
      squad.interrupted = "";
      if (squad.phase != "suspended") continue;
      squad.phase = "idle";
      if (interrupted.IsEmpty() || squad.alive == 0 || !PlayerHold(squad).IsEmpty() || OutsideOrder(squad)) squad.taskId = "";
      else GoOn(squad, interrupted, now);
    }
  }

  // A squad does what it did before the suspension: its task while that lives,
  // or the base it held while that is still its side's. A task that ended
  // meanwhile is settled by Issue, like any other.
  void GoOn(StavkaHqSquad squad, string interrupted, float now)
  {
    if (LiveTask(squad.taskId)) { Seize(squad, squad.taskId, now, false); return; }
    if (!squad.taskId.IsEmpty() || interrupted != "holding" || OwnerOf(squad.target) != faction || Holder(squad.target)) return;
    float since = squad.heldSince;
    Hold(squad, squad.target, now);
    squad.heldSince = since;
  }

  void Stop(string why)
  {
    if (stopped) return;
    stopped = true;
    GetGame().GetCallqueue().Remove(Tick);
    int cleared;
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.waypoint) cleared++;
      ClearOwn(squad);
      if (squad.phase == "leased") EndLease(squad, "released");
    }
    StayAwake(false);
    Capacity();
    Log("off (" + why + "); " + cleared.ToString() + " Stavka waypoints removed. " + squads.Count().ToString() + " squads stay in the world as the faction's AI; " + spent.ToString() + " supplies were spent and nothing is refunded.");
  }

  // ---------------------------------------------------------------- awake

  // With no player within about 1 km the engine puts a soldier to sleep (the
  // maximum LOD): they do not walk or shoot back, do not count in a seizing
  // area, and the game deletes them there when a side takes the base
  // (SCR_CampaignSeizingComponent). So the seat's soldiers keep the LOD of a
  // player's surroundings, as direct squads do (StavkaGroups.KeepNativeAIActive),
  // whatever they do and whoever has them on lease. Every tick, because they
  // spawn one by one and the game's own transport unit takes the pin off.
  // A delivery's PreventMaxLOD and AllowMaxLOD (StavkaHqLogistics) are another
  // switch and change nothing here.
  // Soldiers who are no longer the seat's get back the LOD they had: `ours` is
  // false when a player has the seat or this executor stops.
  void StayAwake(bool ours)
  {
    foreach (StavkaHqSquad squad : squads)
    {
      map<AIAgent, int> awake = new map<AIAgent, int>();
      array<AIAgent> agents = {};
      if (ours && squad.group && squad.phase != "player") squad.group.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        if (!agent) continue;
        int before;
        if (!squad.awake.Find(agent, before)) before = agent.GetPermanentLOD();
        awake.Set(agent, before);
        agent.SetPermanentLOD(0);
        agent.ActivateAI();
      }
      foreach (AIAgent kept, int previous : squad.awake)
      {
        if (kept && !awake.Contains(kept)) kept.SetPermanentLOD(previous);
      }
      squad.awake = awake;
    }
  }

  // ---------------------------------------------------------------- telemetry

  void Capacity()
  {
    int live, chars, assigned, moving, stuck, liveTasks;
    float now = Now();
    foreach (StavkaHqSquad squad : squads)
    {
      if (squad.alive > 0) live++;
      chars += squad.alive;
      if (!squad.taskId.IsEmpty() && (squad.phase == "moving" || squad.phase == "holding")) assigned++;
      if (squad.phase == "moving" && now - squad.lastProgressAt <= MOVE_PROGRESS_SECONDS) moving++;
      if (squad.phase == "moving" && squad.stuck) stuck++;
    }
    foreach (string taskId, StavkaHqTask task : tasks) { if (task.live) liveTasks++; }
    string line = "[Stavka] Capacity v1 f=" + faction + " live=" + live.ToString() + " chars=" + chars.ToString() + " tasks=" + liveTasks.ToString();
    line += " assigned=" + assigned.ToString() + " moving=" + moving.ToString() + " stuck=" + stuck.ToString() + " reached=" + reached.ToString();
    line += " captures=" + captures.ToString() + " spawn_fail=" + spawnFail.ToString() + " refused_res=" + refusedRes.ToString() + " refused_cap=" + refusedCap.ToString();
    line += " lost=" + lost.ToString() + " wp_drop=" + wpDrop.ToString() + " orders=" + orders.ToString() + " lag_ms=" + lagMs.ToString();
    PrintFormat("%1", line, level: LogLevel.NORMAL);
    // The process-wide line once per interval, from the first faction.
    if (s_Executors && s_Executors.Count() > 0 && s_Executors.GetKey(0) == faction)
    {
      AIWorld aiWorld = GetGame().GetAIWorld();
      if (aiWorld) PrintFormat("[Stavka] Capacity v1 f=* active_ai=%1 ai_limit=%2", aiWorld.GetCurrentNumOfActiveAIs(), aiWorld.GetLimitOfActiveAIs(), level: LogLevel.NORMAL);
    }
  }
}
