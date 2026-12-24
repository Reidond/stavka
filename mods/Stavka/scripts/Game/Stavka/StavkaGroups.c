class StavkaManagedGroup
{
  SCR_AIGroup entity;
  AIWaypoint waypoint;
  ref StavkaGroupState state = new StavkaGroupState();
  string pendingCommand;
  string pendingKind;
  string initialBehavior;
  string spawnObjective;
  // The campaign base an attack or sweep order is aimed at, when its
  // destination lies inside that base's capture area.
  string targetBase;
  // Where a move, attack, sweep or defend order sends the squad, and how close
  // counts.
  vector destination;
  float arrivalRadius;
  // The waypoint prefab of the running order, and whether the order was
  // already given again after the engine dropped its waypoint.
  ResourceName waypointPrefab;
  bool retried;
  // Whether the squad has stood within the order's radius plus ARRIVAL_MARGIN
  // of its destination since the order was given: a hold whose post it
  // reached was carried out, wherever a fight takes the squad afterwards.
  bool arrived;
  // The order a spawn gave its own squad is still running. Its receipt was
  // the spawn's, so only the squad's status is left to follow (Refresh).
  bool firstOrder;
  float deadline;
  float strengthChangedAt;
  int previousStrength = -1;
  bool spawnedByStavka;
  float spawnedAt;
  // Manpower taken for a spawn that has not completed yet; returned if it fails.
  int unsettledCost;
  ref map<AIAgent, int> previousLods = new map<AIAgent, int>();
  // Every character the squad has had as a member, so one a player recruits
  // out of it is still known as its own.
  ref array<IEntity> members = {};
  // Those of them a player leads now (StavkaGroups.Recruits).
  ref array<IEntity> recruited = {};
  // Why a player has the squad now (StavkaGroups.PlayerHold); empty while
  // the Commander controls it.
  string heldBy;
  // Soldiers of another squad who joined this one and are still walking to it
  // (StavkaGroups.Join), each with when and where he is looked at next.
  ref array<ref StavkaJoiner> joiners = {};
}

class StavkaJoiner
{
  IEntity soldier;
  float lookAt;
  vector position;
}

// Only this registry grants authority over a group. A protocol group id is never
// resolved by querying arbitrary entities, and player membership revokes control.
class StavkaGroups
{
  ref StavkaConfig config;
  ref map<string, ref StavkaManagedGroup> groups = new map<string, ref StavkaManagedGroup>();
  ref map<string, ref StavkaCommandReceipt> receipts = new map<string, ref StavkaCommandReceipt>();
  ref map<string, string> dirtyReceipts = new map<string, string>();
  ref map<string, ref StavkaObjectiveState> objectives = new map<string, ref StavkaObjectiveState>();
  ref map<string, ref StavkaKnownEnemy> contacts = new map<string, ref StavkaKnownEnemy>();
  // The campaign's bases behind the `base-` objectives, and the owner each was
  // last seen with, so a change of owner is logged once.
  ref map<string, SCR_CampaignMilitaryBaseComponent> bases = new map<string, SCR_CampaignMilitaryBaseComponent>();
  ref map<string, string> baseOwners = new map<string, string>();
  // What each base last said about being takeable, so a change is logged once.
  ref map<string, int> baseCapturable = new map<string, int>();
  // The radio antenna the bridge placed at each base a playable faction holds
  // (EnsureAntenna), and the radio range each base last had, logged on change.
  ref map<string, IEntity> antennas = new map<string, IEntity>();
  ref map<string, int> antennaTries = new map<string, int>();
  // When a base that had no clear ground for its antenna is looked at again.
  ref map<string, float> antennaRetry = new map<string, float>();
  ref map<string, float> baseRanges = new map<string, float>();
  // The built bases the faction's map does not draw now (OffMap): the
  // operator's record says when one leaves the objectives and when it joins.
  ref array<string> offMap = {};
  // The antenna the campaign's own building mode puts in a base's antenna
  // composition (Prefabs/Compositions/Slotted/SlotFlatSmall/Antenna_S_*_01.et):
  // Antenna_Base.et with SCR_AntennaServicePointComponent (RADIO_ANTENNA) and
  // a RelayTransceiver of 2000 m (Antenna_01_base.et).
  static const ResourceName ANTENNA_USSR = "{5BA978B9D36641DD}Prefabs/Props/Military/Compositions/USSR/Antenna_01_USSR.et";
  static const ResourceName ANTENNA_US = "{CF4F7AEE0BFA7B25}Prefabs/Props/Military/Compositions/US/Antenna_01_US.et";
  static const float ANTENNA_RETRY_SECONDS = 30;
  // No squad is despawned with a living player this near, in metres. Its
  // soldiers may join another squad instead (Host): one whose leader is within
  // JOIN_REACH of each of them, so they walk about two minutes.
  static const float DESPAWN_SIGHT = 300;
  static const float JOIN_REACH = 150;
  // A joiner has JOIN_SECONDS to get there. From then on he is left behind
  // once he has moved less than JOIN_STEP metres in JOIN_AGAIN seconds, neither
  // unconscious nor under fire (Pinned) in that time.
  static const float JOIN_SECONDS = 180;
  static const float JOIN_AGAIN = 60;
  static const float JOIN_STEP = 15;
  // Joiners who never arrived (Arrivals): in no squad, and removed once no
  // player is near to see it.
  ref array<IEntity> strays = {};
  // Set by the bridge: lift Conflict's player requirement for seizing once
  // the campaign exists.
  bool allowAISeizing;
  // The bridge is over and the squads are the game's (Leave).
  bool left;
  // Set by the bridge: manpower comes back with ground held (Income).
  bool income;
  // Set by the bridge in HQ mode (StavkaHq.c): the only command is
  // `select_hq_task`, and no squad is spawned, adopted or ordered.
  StavkaHq hq;
  float incomeAt = -1;
  float incomeCarry;
  // Income never lifts manpower above what the mission started with.
  int manpowerCap;
  ref array<string> events = {};
  int eventSequence;
  int adoptedSequence;
  // The mission's groups without a soldier when the bridge looked (Adopt).
  ref array<SCR_AIGroup> unfilled = {};
  // Receipts kept in one mission epoch. Past that the oldest are forgotten
  // (Forget): the numbers of the Commander's orders in the order they were
  // first answered, and the highest number forgotten.
  static const int MAX_RECEIPTS = 8192;
  ref array<int> answered = {};
  int forgotten;
  static const int SPAWN_COST = 6;
  // The soldiers of one squad, the most any template has (ConfigureTemplates).
  static const int SQUAD_SOLDIERS = 6;
  // Metres beyond an order's radius within which the leader still counts as
  // arrived: the engine completes a waypoint when any member is inside it.
  static const float ARRIVAL_MARGIN = 50;
  // Seconds since a target was last seen within which it counts as in sight.
  static const float IN_SIGHT = 5;
  // Manpower a held campaign base returns per minute, headquarters included.
  static const float INCOME_PER_BASE_PER_MINUTE = 1;

  void StavkaGroups(StavkaConfig settings)
  {
    config = settings;
    manpowerCap = settings.manpower;
  }

  // The abstract reserve refills with ground held: every campaign base of the
  // commander's faction returns INCOME_PER_BASE_PER_MINUTE, up to the manpower
  // the mission started with. A world without bases has no income.
  void Income(float seconds)
  {
    if (seconds <= 0) return;
    if (config.manpower >= manpowerCap) { incomeCarry = 0; return; }
    int held;
    foreach (string id, string owner : baseOwners)
    {
      if (owner == config.engineFaction) held++;
    }
    incomeCarry += held * seconds * INCOME_PER_BASE_PER_MINUTE / 60;
    int whole = Math.Floor(incomeCarry);
    if (whole <= 0) return;
    incomeCarry -= whole;
    config.manpower = Math.Min(config.manpower + whole, manpowerCap);
  }

  float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  void Result(string id, string status, string reason = "")
  {
    StavkaCommandReceipt receipt = new StavkaCommandReceipt();
    receipt.id = id;
    receipt.status = status;
    receipt.reason = reason;
    int number = Number(id);
    if (number > 0 && !receipts.Contains(id)) answered.Insert(number);
    receipts.Set(id, receipt);
    dirtyReceipts.Set(id, receipt.ToJson());
    Forget();
    // The server log is the operator's record of what the commander ordered
    // and how it ended. Ids, statuses and reasons only.
    // In HQ mode both seats may hold the same command id: name the seat.
    string who = "";
    if (hq) who = config.engineFaction + " ";
    if (reason.IsEmpty()) Print("[Stavka] Receipt " + who + id + ": " + status + ".", LogLevel.NORMAL);
    else Print("[Stavka] Receipt " + who + id + ": " + status + " (" + reason + ").", LogLevel.NORMAL);
  }

  // The Commander numbers an epoch's orders upwards from 1 and gives them in
  // that order: `c<epoch>-<number>`. 0 for any other id.
  int Number(string id)
  {
    string prefix = "c" + config.epoch.ToString() + "-";
    int digits = id.Length() - prefix.Length();
    if (!id.StartsWith(prefix) || digits < 1 || digits > 9) return 0;
    for (int i = prefix.Length(); i < id.Length(); i++)
    {
      int code = id.ToAscii(i);
      if (code < 48 || code > 57) return 0;
    }
    return id.Substring(prefix.Length(), digits).ToInt();
  }

  // Past MAX_RECEIPTS the oldest receipt goes that is final and has reached
  // the Commander. Execute knows its order by its number from then on.
  void Forget()
  {
    int i;
    while (receipts.Count() > MAX_RECEIPTS && i < answered.Count())
    {
      string id = "c" + config.epoch.ToString() + "-" + answered[i].ToString();
      if (receipts.Get(id).status == "accepted" || dirtyReceipts.Contains(id)) { i++; continue; }
      receipts.Remove(id);
      forgotten = Math.Max(forgotten, answered[i]);
      answered.RemoveOrdered(i);
    }
  }

  void Event(string kind, string groupId, vector position, string significance = "notable")
  {
    // Snapshot reconciliation still reports final state if the event buffer fills.
    if (events.Count() >= 256) return;
    eventSequence++;
    string eventId = config.sessionId + ":" + config.epoch.ToString() + ":" + eventSequence.ToString();
    string payload = "{\"id\":" + StavkaWire.Quote(eventId) + ",\"type\":" + StavkaWire.Quote(kind);
    payload += ",\"timestamp\":" + System.GetUnixTime().ToString() + ",\"significance\":" + StavkaWire.Quote(significance);
    payload += ",\"group_id\":" + StavkaWire.Quote(groupId) + ",\"position\":" + StavkaWire.Position(position) + "}";
    events.Insert(payload);
  }

  // A group of the commander's faction that exists.
  bool OwnGroup(SCR_AIGroup group)
  {
    return group && group.GetFaction() && group.GetFaction().GetFactionKey() == config.engineFaction;
  }

  bool SafeGroup(SCR_AIGroup group)
  {
    return OwnGroup(group) && group.GetPlayerCount(true) == 0;
  }

  // A squad the Commander may order: its own, and no player has it.
  bool Commandable(StavkaManagedGroup managed)
  {
    return managed && SafeGroup(managed.entity) && managed.heldBy.IsEmpty();
  }

  static bool Alive(IEntity entity)
  {
    ChimeraCharacter character = ChimeraCharacter.Cast(entity);
    if (!character || !character.GetCharacterController()) return false;
    return character.GetCharacterController().GetLifeState() != ECharacterLifeState.DEAD;
  }

  static AIAgent AgentOf(IEntity entity)
  {
    if (!entity) return null;
    AIControlComponent control = AIControlComponent.Cast(entity.FindComponent(AIControlComponent));
    if (!control) return null;
    return control.GetControlAIAgent();
  }

  // The group of players that leads the group a recruited soldier is in: the
  // engine puts a soldier a player recruits (SCR_RecruitAIGroupCommand,
  // SCR_PlayerControllerGroupComponent.AddAIToSlaveGroup) into the slave
  // group of that player's own group. Null when no player leads it.
  static SCR_AIGroup PlayerGroupOf(IEntity member)
  {
    AIAgent agent = AgentOf(member);
    if (!agent) return null;
    SCR_AIGroup parent = SCR_AIGroup.Cast(agent.GetParentGroup());
    if (!parent) return null;
    SCR_AIGroup master = parent.GetMaster();
    if (master && master.GetPlayerCount() > 0) return master;
    return null;
  }

  // Why a player has the squad, in the engine's terms, or "" when none has:
  // - `player_in_group`: a player is in the group itself, or in its master or
  //   slave group (SCR_AIGroup.AddPlayer, GetPlayerCount);
  // - `player_controls_member`: a player controls one of its characters (the
  //   Game Master's take control, SCR_PossessingManagerComponent).
  // A player who recruits a soldier out of it has that soldier, not the squad
  // (Recruits).
  string PlayerHold(StavkaManagedGroup managed)
  {
    if (!managed.entity) return "";
    if (managed.entity.GetPlayerCount(true) > 0) return "player_in_group";
    PlayerManager players = GetGame().GetPlayerManager();
    foreach (IEntity member : managed.members)
    {
      if (!member || !Alive(member) || managed.recruited.Contains(member)) continue;
      if (players && players.GetPlayerIdFromControlledEntity(member) > 0) return "player_controls_member";
    }
    return "";
  }

  // A soldier a player recruits is that player's while the player leads them:
  // not counted, and no casualty. The others keep their order. Once no player
  // leads the soldier, who then has no group or sits in a slave group nobody
  // leads, they go back to their squad, the way the engine moves an agent
  // between groups.
  void Recruits(StavkaManagedGroup managed)
  {
    for (int i = managed.recruited.Count() - 1; i >= 0; i--)
    {
      if (managed.members.Find(managed.recruited[i]) < 0) managed.recruited.Remove(i);
    }
    int gone, back;
    foreach (IEntity member : managed.members)
    {
      AIAgent agent = AgentOf(member);
      if (!agent) continue;
      bool led = agent.GetParentGroup() != managed.entity && PlayerGroupOf(member) != null;
      bool known = managed.recruited.Contains(member);
      if (led == known) continue;
      if (led)
      {
        managed.recruited.Insert(member);
        gone++;
        if (!managed.previousLods.Contains(agent)) continue;
        agent.SetPermanentLOD(managed.previousLods.Get(agent));
        managed.previousLods.Remove(agent);
        continue;
      }
      managed.recruited.RemoveItem(member);
      if (agent.GetParentGroup() != managed.entity) managed.entity.AddAgent(agent);
      back++;
    }
    managed.state.current = Math.Max(0, managed.state.current - gone);
    if (gone > 0) Print("[Stavka] Group " + managed.state.id + ": a player recruited " + gone.ToString() + " of its soldiers; " + managed.entity.GetAgentsCount().ToString() + " stay in the squad and keep its order.", LogLevel.NORMAL);
    if (back > 0) Print("[Stavka] Group " + managed.state.id + ": a player let " + back.ToString() + " of its soldiers go; they rejoined, " + managed.entity.GetAgentsCount().ToString() + " in the squad.", LogLevel.NORMAL);
  }

  // Members now in the group are remembered; the dead and the deleted are
  // forgotten. Returns the living members, without those a player recruited.
  int TrackMembers(StavkaManagedGroup managed)
  {
    array<AIAgent> agents = {};
    managed.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || !agent.GetControlledEntity()) continue;
      if (managed.members.Find(agent.GetControlledEntity()) < 0 && managed.members.Count() < 64) managed.members.Insert(agent.GetControlledEntity());
    }
    for (int i = managed.members.Count() - 1; i >= 0; i--)
    {
      if (!managed.members[i] || !Alive(managed.members[i])) managed.members.Remove(i);
    }
    Recruits(managed);
    return managed.members.Count() - managed.recruited.Count();
  }

  // A player took the squad: the Commander's order ends, its waypoint goes,
  // and the squad takes no order until the player lets go.
  void Take(StavkaManagedGroup managed, string hold)
  {
    Cancel(managed, "control_lost");
    ReleaseNativeAI(managed);
    managed.heldBy = hold;
    managed.state.status = "idle";
    managed.state.controllable = false;
    Event("group_control_lost", managed.state.id, managed.state.position);
    Print("[Stavka] Group " + managed.state.id + ": a player has it (" + hold + "); its order is cancelled and it takes none until the player lets go.", LogLevel.NORMAL);
  }

  // No player has the squad any more. A soldier who is out of its group, and
  // whom no player recruited, goes back.
  void GiveBack(StavkaManagedGroup managed)
  {
    int rejoined;
    foreach (IEntity member : managed.members)
    {
      if (!member || !Alive(member) || managed.recruited.Contains(member)) continue;
      AIAgent agent = AgentOf(member);
      if (!agent || agent.GetParentGroup() == managed.entity) continue;
      managed.entity.AddAgent(agent);
      rejoined++;
    }
    string was = managed.heldBy;
    managed.heldBy = "";
    managed.state.controllable = true;
    managed.state.status = "idle";
    // An event type a Commander knows only if it asked for `controllable`.
    if (StavkaGroupState.s_bReportPlayerControl) Event("group_control_returned", managed.state.id, managed.state.position);
    Print("[Stavka] Group " + managed.state.id + ": no player has it any more (was " + was + "); " + rejoined.ToString() + " soldiers rejoined, the Commander controls it again.", LogLevel.NORMAL);
  }

  // Living soldiers of a group, awake or put to sleep by the engine.
  static int Strength(SCR_AIGroup group)
  {
    int count = group.GetAgentsCount();
    if (group.IsDormant()) count = Math.Max(count, group.GetDormantAliveCount());
    return count;
  }

  // The world fills a group over many frames, and some never get a soldier:
  // one without any waits, and is adopted when its first is there (Refresh).
  void Adopt(SCR_AIGroup group)
  {
    if (!SafeGroup(group)) return;
    if (Strength(group) == 0)
    {
      if (unfilled.Find(group) < 0) unfilled.Insert(group);
      return;
    }
    if (groups.Count() >= config.maxGroups) return;
    foreach (string id, StavkaManagedGroup managed : groups)
    {
      if (managed.entity == group) return;
    }
    adoptedSequence++;
    StavkaManagedGroup adopted = new StavkaManagedGroup();
    adopted.entity = group;
    adopted.state.id = "adopted-" + adoptedSequence.ToString();
    adopted.state.templateName = "mission_group";
    adopted.state.faction = config.faction;
    groups.Insert(adopted.state.id, adopted);
  }

  // From the AI world: a query of the world's entities returns no AI group.
  void ScanExisting()
  {
    if (!config.adoptExistingGroups || !GetGame().GetAIWorld()) return;
    array<AIAgent> agents = {};
    GetGame().GetAIWorld().GetAIAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_AIGroup group = SCR_AIGroup.Cast(agent);
      if (group) Adopt(group);
    }
  }

  bool GroundPosition(vector requested, out vector grounded)
  {
    BaseWorld world = GetGame().GetWorld();
    vector minimum, maximum;
    world.GetBoundBox(minimum, maximum);
    if (requested[0] < minimum[0] || requested[0] > maximum[0] || requested[2] < minimum[2] || requested[2] > maximum[2]) return false;
    float height = world.GetSurfaceY(requested[0], requested[2]);
    if (!StavkaWire.IsFinite(height) || height == -256) return false;
    grounded = requested;
    grounded[1] = height + 0.3;
    return true;
  }

  void Execute(StavkaCommand command)
  {
    if (!Replication.IsServer()) return;
    if (receipts.Contains(command.id))
    {
      dirtyReceipts.Set(command.id, receipts.Get(command.id).ToJson());
      return;
    }
    // An order whose receipt was forgotten had its answer long ago. It is not
    // carried out twice, and not answered twice differently.
    int number = Number(command.id);
    if (number > 0 && number <= forgotten)
    {
      Print("[Stavka] Order " + command.id + ": older than the receipts kept; ignored.", LogLevel.WARNING);
      return;
    }
    string order = "[Stavka] Order " + command.id + ": " + command.kind;
    if (!command.groupId.IsEmpty()) order += " group=" + command.groupId;
    if (!command.objectiveId.IsEmpty()) order += " objective=" + command.objectiveId;
    if (command.hasPosition) order += " at=" + Math.Round(command.position[0]).ToString() + "," + Math.Round(command.position[2]).ToString();
    Print(order + ".", LogLevel.NORMAL);
    CarryOut(command);
    if (receipts.Contains(command.id)) return;
    // A script error left the order before its answer. Without one the
    // Commander sends the order again, and it would be carried out again.
    Print("[Stavka] Order " + config.engineFaction + " " + command.id + " ended in a script error (above); answered as failed.", LogLevel.ERROR);
    // The general in the seat is told what to do after hq_native_refused.
    string reason = "script_error";
    if (hq) reason = "hq_native_refused";
    Result(command.id, "failed", reason);
  }

  // Every way through it ends in a Result.
  protected void CarryOut(StavkaCommand command)
  {
    if (command.late)
    {
      // The general in the seat is told what to do after hq_revision_stale:
      // its list is an old one, and it may choose the same again.
      string old = "order_too_old";
      if (hq) old = "hq_revision_stale";
      Result(command.id, "failed", old);
      return;
    }
    if (hq)
    {
      if (command.kind != "select_hq_task" || !command.valid) { Result(command.id, "failed", "hq_mode_legacy_disabled"); return; }
      hq.Select(command);
      return;
    }
    if (command.kind == "select_hq_task") { Result(command.id, "failed", "invalid_or_unsupported_command"); return; }
    if (!command.valid) { Result(command.id, "failed", "invalid_or_unsupported_command"); return; }
    if (!command.behavior.IsEmpty() && command.behavior != "native" && command.behavior != "defend")
    {
      Result(command.id, "failed", "unsupported_behavior");
      return;
    }
    if (command.kind == "spawn_group") { Spawn(command); return; }
    if (command.kind == "set_objective") { Objective(command); return; }
    StavkaManagedGroup managed = groups.Get(command.groupId);
    if (!Commandable(managed)) { Result(command.id, "failed", "group_not_controllable"); return; }
    if (command.kind == "despawn_group")
    {
      if (!managed.spawnedByStavka) { Result(command.id, "failed", "mission_group_cannot_be_deleted"); return; }
      if (PlayerSees(managed.members))
      {
        StavkaManagedGroup host = Host(managed);
        if (!host) { Result(command.id, "failed", "cannot_despawn_now"); return; }
        Join(managed, host);
        groups.Remove(command.groupId);
        Result(command.id, "completed");
        Event("group_despawned", command.groupId, managed.state.position);
        return;
      }
      // It is to make room for a new squad. At the engine's AI limit the few
      // soldiers it has left may be too few for one to fit: then it stays.
      if (AIRoom(managed) < SQUAD_SOLDIERS) { Result(command.id, "failed", "ai_limit"); return; }
      Cancel(managed, "despawned");
      DeleteGroup(managed);
      groups.Remove(command.groupId);
      Result(command.id, "completed");
      Event("group_despawned", command.groupId, managed.state.position);
      return;
    }
    Assign(managed, command);
  }

  // The numbers the Conflict base itself uses to place its starting vehicles
  // (SCR_CampaignMilitaryBaseComponent.HQ_VEHICLE_SPAWN_RADIUS and
  // HQ_VEHICLE_QUERY_SPACE): how far from the asked point a squad may be put,
  // and the radius of the cylinder that must be free of entities there.
  static const float SPAWN_SEARCH_RADIUS = 40;
  static const float SPAWN_CLEAR_RADIUS = 6;

  // Open ground for a squad, as near the asked point as there is any. The
  // origin of a Conflict base is inside its command post tent, between the
  // tables: a squad spawned there, or sent there by an order, has to leave
  // through the one doorway, its leader and its soldiers meet in it, and the
  // engine's move task gives up as STUCK. The engine's own search
  // (SCR_WorldTools.FindEmptyTerrainPosition, a hexagonal grid outward from
  // the centre) finds the nearest place where a cylinder touches no entity: no
  // tent, wall, sandbag, vehicle or soldier. False when there is none within
  // reach; `place` is then the asked point.
  bool OpenGround(vector asked, out vector place)
  {
    if (SCR_WorldTools.FindEmptyTerrainPosition(place, asked, SPAWN_SEARCH_RADIUS, SPAWN_CLEAR_RADIUS, 2)) return true;
    if (SCR_WorldTools.FindEmptyTerrainPosition(place, asked, SPAWN_SEARCH_RADIUS, SPAWN_CLEAR_RADIUS * 0.5, 2)) return true;
    place = asked;
    return false;
  }

  // How many soldiers were removed with their squads, and when: the engine counts
  // them as active until the next frame, and the order after a despawn may be the
  // spawn that takes their place.
  protected int deleted;
  protected float deletedAt = -1;

  // How many more soldiers the engine's active-AI limit has room for, by the
  // rule of the HQ seat's squads (StavkaHqSquads.c): nothing above AI_SHARE of
  // it, where the rest is for soldiers players hire and lead, and the
  // commander's own squads at most what both seats may have, half of it. A
  // squad still forming up counts whole; `leaving` counts as gone.
  int AIRoom(StavkaManagedGroup leaving = null)
  {
    AIWorld aiWorld = GetGame().GetAIWorld();
    // What a barracks asks (SCR_SpawnerAIGroupManagerComponent.IsAtAILimit).
    if (!aiWorld || !aiWorld.CanActivateGroup(null)) return 0;
    int commanded, forming;
    int active = aiWorld.GetCurrentNumOfActiveAIs();
    if (deletedAt == Now()) active -= deleted;
    foreach (string id, StavkaManagedGroup managed : groups)
    {
      if (!managed.entity) continue;
      int soldiers = managed.entity.GetAgentsCount();
      if (managed == leaving) { active -= soldiers; continue; }
      commanded += soldiers;
      if (managed.pendingKind == "spawn_group" && !managed.pendingCommand.IsEmpty()) forming += Math.Max(0, SQUAD_SOLDIERS - soldiers);
    }
    float limit = aiWorld.GetLimitOfActiveAIs();
    float room = Math.Min(limit * StavkaHqSquads.AI_SHARE - active, limit * 2 * StavkaHqSquads.SEAT_SHARE - commanded);
    return Math.Max(0, Math.Floor(room - forming));
  }

  // The cap the Commander is told: the profile's, or less while the engine's
  // limit has no room for that many, so it does not ask for a squad that would
  // be refused. The HQ seat's squads are not in this registry.
  int SquadCap()
  {
    if (hq) return config.maxGroups;
    int fit = AIRoom() / SQUAD_SOLDIERS;
    return Math.Min(config.maxGroups, groups.Count() + fit);
  }

  // Metres from a base within which the Commander has squads raised
  // (SPAWN_AT_HELD_METERS in its planner).
  static const float SPAWN_BASE_RADIUS = 300;

  // Whether a squad may be raised there: not near a base, unless one of those
  // near is the side's own now. The Commander asked for one by a snapshot, and
  // the base may have fallen since. Away from every base there is nothing to
  // hold.
  bool HeldAt(vector position)
  {
    bool near;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.GetOwner() || vector.DistanceXZ(base.GetOwner().GetOrigin(), position) > SPAWN_BASE_RADIUS) continue;
      Faction faction = base.GetFaction();
      if (faction && faction.GetFactionKey() == config.engineFaction) return true;
      near = true;
    }
    return !near;
  }

  void Spawn(StavkaCommand command)
  {
    if ((!command.faction.IsEmpty() && command.faction != config.faction) || !config.templates.Contains(command.templateName))
    { Result(command.id, "failed", "template_or_faction_not_allowed"); return; }
    if (!command.objectiveId.IsEmpty() && !objectives.Contains(command.objectiveId))
    { Result(command.id, "failed", "unknown_target_objective"); return; }
    if (!HeldAt(command.position)) { Result(command.id, "failed", "spawn_not_at_held_objective"); return; }
    int cost = SPAWN_COST;
    if (groups.Count() >= config.maxGroups || config.manpower < cost)
    { Result(command.id, "failed", "reinforcement_limit"); return; }
    if (AIRoom() < SQUAD_SOLDIERS) { Result(command.id, "failed", "ai_limit"); return; }
    vector position;
    if (!GroundPosition(command.position, position)) { Result(command.id, "failed", "invalid_position"); return; }
    vector asked = position;
    bool open = OpenGround(asked, position);
    float shift = vector.DistanceXZ(asked, position);
    if (shift > 1)
    {
      Print("[Stavka] Order " + command.id + ": squad placed on open ground " + Math.Round(shift).ToString() + " m from the point asked for (" + Math.Round(position[0]).ToString() + "," + Math.Round(position[2]).ToString() + ").", LogLevel.NORMAL);
    }
    else if (!open) Print("[Stavka] Order " + command.id + ": no open ground within " + SPAWN_SEARCH_RADIUS.ToString() + " m of the point asked for; the squad appears on it.", LogLevel.WARNING);
    Resource resource = Resource.Load(config.templates.Get(command.templateName));
    if (!resource || !resource.IsValid()) { Result(command.id, "failed", "prefab_unavailable"); return; }
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    IEntity entity = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters);
    SCR_AIGroup group = SCR_AIGroup.Cast(entity);
    if (!group)
    {
      if (entity) SCR_EntityHelper.DeleteEntityAndChildren(entity);
      Result(command.id, "failed", "spawn_failed");
      return;
    }
    StavkaManagedGroup managed = new StavkaManagedGroup();
    managed.entity = group;
    group.SpawnMembers();
    managed.spawnedByStavka = true;
    managed.state.id = "g-" + command.id;
    managed.state.faction = config.faction;
    managed.state.templateName = command.templateName;
    managed.state.position = position;
    managed.state.status = "initializing";
    managed.pendingCommand = command.id;
    managed.pendingKind = command.kind;
    managed.initialBehavior = command.behavior;
    managed.spawnObjective = command.objectiveId;
    managed.deadline = Now() + 30;
    managed.spawnedAt = Now();
    groups.Insert(managed.state.id, managed);
    config.manpower -= cost;
    managed.unsettledCost = cost;
    Result(command.id, "accepted", managed.state.id);
  }

  // A spawn that ends in a failed receipt costs nothing: the squad it paid for
  // is deleted, so its manpower goes back to the reserve, once.
  void FailSpawn(StavkaManagedGroup managed, string reason)
  {
    if (!reason.IsEmpty()) Cancel(managed, reason);
    managed.pendingCommand = "";
    DeleteGroup(managed);
    Refund(managed);
  }

  void Refund(StavkaManagedGroup managed)
  {
    config.manpower = Math.Min(config.manpower + managed.unsettledCost, manpowerCap);
    managed.unsettledCost = 0;
  }

  void ClearWaypoint(StavkaManagedGroup managed)
  {
    if (!managed.waypoint) return;
    if (managed.entity) managed.entity.RemoveWaypoint(managed.waypoint);
    SCR_EntityHelper.DeleteEntityAndChildren(managed.waypoint);
    managed.waypoint = null;
  }

  void Cancel(StavkaManagedGroup managed, string reason)
  {
    if (!managed.pendingCommand.IsEmpty())
    {
      Result(managed.pendingCommand, "failed", reason);
      // Still unsettled, the order that failed is the squad's own spawn.
      Refund(managed);
    }
    managed.pendingCommand = "";
    managed.firstOrder = false;
    ClearWaypoint(managed);
  }

  void KeepNativeAIActive(StavkaManagedGroup managed)
  {
    if (left || !managed.spawnedByStavka || !managed.entity) return;
    managed.entity.ActivateAI();
    array<AIAgent> agents = {};
    managed.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      if (!managed.previousLods.Contains(agent)) managed.previousLods.Insert(agent, agent.GetPermanentLOD());
      // The engine's supported external ownership pin keeps the 1.8 dormant
      // lifecycle from removing a squad while Commander owns its movement.
      agent.SetPermanentLOD(0);
      agent.ActivateAI();
    }
  }

  void ReleaseNativeAI(StavkaManagedGroup managed)
  {
    foreach (AIAgent agent, int previous : managed.previousLods)
    {
      if (agent) agent.SetPermanentLOD(previous);
    }
    managed.previousLods.Clear();
  }

  // The direct-squad bridge is over: what it changed in the game's rules goes
  // back, and its squads are the game's. Bases need a player to be seized
  // again (StavkaSeizing.c), no squad keeps a waypoint of the Commander's, and
  // the engine may put them to sleep. What was done stays: squads in the
  // world, bases taken, and antennas, without which bases already held would
  // fall out of their faction's radio network.
  void Leave()
  {
    if (left || hq) return;
    left = true;
    Say(false, false);
    allowAISeizing = false;
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = false;
    foreach (string id, StavkaManagedGroup managed : groups)
    {
      Cancel(managed, "control_lost");
      ReleaseNativeAI(managed);
      managed.state.status = "idle";
    }
    Print("[Stavka] The bridge is over: seizing a base needs a player again; " + groups.Count().ToString() + " squads stay in the world without orders, " + antennas.Count().ToString() + " antennas stay.", LogLevel.NORMAL);
  }

  // Lets every player's machine know whether this side's squads get orders, and
  // whether a language model decides them (StavkaHqSeat.c). The HQ seat says it
  // itself (StavkaHq.Publish).
  void Say(bool ordered, bool model)
  {
    if (hq || (ordered && left)) return;
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    FactionManager factions = GetGame().GetFactionManager();
    if (handler && factions) handler.StavkaSetSquads(factions.GetFactionByKey(config.engineFaction), ordered, model);
  }

  // The waypoint of an order, placed and given to the squad; null when the
  // engine refuses the prefab or the spawn.
  AIWaypoint PlaceWaypoint(StavkaManagedGroup managed, ResourceName prefab, vector position, float radius)
  {
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return null;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (!waypoint) return null;
    waypoint.SetCompletionRadius(radius);
    EndWithLeader(waypoint);
    managed.entity.AddWaypoint(waypoint);
    return waypoint;
  }

  // The game's own move, sweep and patrol waypoints end when any soldier of the
  // squad is there: one left behind at the destination would end the order for
  // all of them. Its attack and defend waypoints ask for more and stay as they are.
  static void EndWithLeader(AIWaypoint waypoint)
  {
    if (waypoint.GetCompletionType() == EAIWaypointCompletionType.Any) waypoint.SetCompletionType(EAIWaypointCompletionType.Leader);
  }

  SCR_AIGroupUtilityComponent Utility(StavkaManagedGroup managed)
  {
    if (!managed.entity) return null;
    return SCR_AIGroupUtilityComponent.Cast(managed.entity.FindComponent(SCR_AIGroupUtilityComponent));
  }

  // The engine's last reason for a failed move of this squad since its order
  // (EMoveError by name), or "none".
  string MoveError(StavkaManagedGroup managed)
  {
    SCR_AIGroupUtilityComponent utility = Utility(managed);
    if (!utility || utility.m_iStavkaMoveError < 0) return "none";
    return SCR_Enum.GetEnumName(EMoveError, utility.m_iStavkaMoveError);
  }

  static string Place(vector position)
  {
    return Math.Round(position[0]).ToString() + "," + Math.Round(position[2]).ToString();
  }

  // `announce` is false for the order a spawn gives its own squad: that order
  // shares the spawn's command id, whose receipt is already `accepted`.
  void Assign(StavkaManagedGroup managed, StavkaCommand command, bool announce = true)
  {
    // Still forming up: an order now would fail the squad's own spawn.
    if (managed.pendingKind == "spawn_group" && !managed.pendingCommand.IsEmpty()) { Result(command.id, "failed", "group_initializing"); return; }
    vector position;
    if (!GroundPosition(command.position, position)) { Result(command.id, "failed", "invalid_position"); return; }
    // The waypoint goes on open ground too: an order aimed at a base names its
    // origin, inside the command post, and a squad that walks in there jams in
    // the doorway on its next order. The base the order is about stays the one
    // at the point asked for.
    vector asked = position;
    if (OpenGround(asked, position) && vector.DistanceXZ(asked, position) > 1)
    {
      Print("[Stavka] Order " + command.id + ": waypoint placed on open ground " + Math.Round(vector.DistanceXZ(asked, position)).ToString() + " m from the point asked for (" + Math.Round(position[0]).ToString() + "," + Math.Round(position[2]).ToString() + ").", LogLevel.NORMAL);
    }
    ResourceName prefab;
    string status;
    if (command.kind == "move_group") { prefab = "{06E1B6EBD480C6E0}Prefabs/AI/Waypoints/AIWaypoint_ForcedMove.et"; status = "moving"; }
    else if (command.kind == "attack_group") { prefab = "{1B0E3436C30FA211}Prefabs/AI/Waypoints/AIWaypoint_Attack.et"; status = "engaged"; }
    else if (command.kind == "sweep_group") { prefab = "{B3E7B8DC2BAB8ACC}Prefabs/AI/Waypoints/AIWaypoint_SearchAndDestroy.et"; status = "engaged"; }
    else if (command.kind == "defend_group") { prefab = "{93291E72AC23930F}Prefabs/AI/Waypoints/AIWaypoint_Defend.et"; status = "defending"; }
    else if (command.kind == "patrol_group") { prefab = "{22A875E30470BD4F}Prefabs/AI/Waypoints/AIWaypoint_Patrol.et"; status = "patrolling"; }
    else { Result(command.id, "failed", "unsupported_command"); return; }
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) { Result(command.id, "failed", "waypoint_unavailable"); return; }
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    if (!waypoint) { Result(command.id, "failed", "waypoint_spawn_failed"); return; }
    Cancel(managed, "superseded");
    array<AIWaypoint> previous = {};
    managed.entity.GetWaypoints(previous);
    foreach (AIWaypoint previousWaypoint : previous) managed.entity.RemoveWaypoint(previousWaypoint);
    waypoint.SetCompletionRadius(command.radius);
    EndWithLeader(waypoint);
    managed.entity.AddWaypoint(waypoint);
    KeepNativeAIActive(managed);
    managed.waypoint = waypoint;
    managed.state.status = status;
    managed.pendingCommand = command.id;
    managed.pendingKind = command.kind;
    managed.targetBase = "";
    managed.destination = position;
    managed.arrivalRadius = command.radius;
    managed.waypointPrefab = prefab;
    managed.retried = false;
    managed.arrived = false;
    SCR_AIGroupUtilityComponent utility = Utility(managed);
    if (utility) utility.m_iStavkaMoveError = -1;
    if (command.kind == "attack_group" || command.kind == "sweep_group") managed.targetBase = BaseAt(asked);
    managed.deadline = Now() + 900;
    if (announce) Result(command.id, "accepted");
  }

  void Objective(StavkaCommand command)
  {
    StavkaObjectiveState objective = objectives.Get(command.objectiveId);
    if (objective && objective.nativeBase) { Result(command.id, "failed", "native_capture_is_engine_owned"); return; }
    if (command.action == "create")
    {
      if (objective || objectives.Count() >= 128) { Result(command.id, "failed", "objective_exists_or_limit"); return; }
      objective = new StavkaObjectiveState();
      objective.id = command.objectiveId;
      objective.name = command.objectiveId;
    }
    if (!objective) { Result(command.id, "failed", "unknown_objective"); return; }
    if (command.action == "remove") { objectives.Remove(command.objectiveId); Result(command.id, "completed"); return; }
    if (command.action == "assign")
    {
      StavkaManagedGroup managed = groups.Get(command.assignee);
      if (!Commandable(managed)) { Result(command.id, "failed", "group_not_controllable"); return; }
      command.position = objective.position;
      command.kind = "move_group";
      Assign(managed, command);
      return;
    }
    vector position;
    if (command.hasPosition)
    {
      if (!GroundPosition(command.position, position)) { Result(command.id, "failed", "invalid_position"); return; }
      objective.position = position;
    }
    if (!command.status.IsEmpty()) objective.status = command.status;
    objectives.Set(objective.id, objective);
    Result(command.id, "completed");
  }

  void DeleteGroup(StavkaManagedGroup managed)
  {
    if (!SafeGroup(managed.entity)) return;
    ClearWaypoint(managed);
    array<AIAgent> agents = {};
    managed.entity.GetAgents(agents);
    if (deletedAt != Now()) deleted = 0;
    deleted += agents.Count();
    deletedAt = Now();
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity()) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
    }
    SCR_EntityHelper.DeleteEntityAndChildren(managed.entity);
  }

  // An empty squad whose last living soldiers are with players ends here: its
  // order fails and the loss is reported. Returns whether it did.
  bool EndTaken(StavkaManagedGroup managed)
  {
    bool taken;
    foreach (IEntity member : managed.members)
    {
      if (member && Alive(member) && (!managed.heldBy.IsEmpty() || PlayerGroupOf(member))) taken = true;
    }
    if (!taken) return false;
    Cancel(managed, "control_lost");
    if (managed.heldBy.IsEmpty()) Event("group_control_lost", managed.state.id, managed.state.position);
    Print("[Stavka] Group " + managed.state.id + ": a player recruited its last soldier; the squad no longer exists.", LogLevel.NORMAL);
    return true;
  }

  void Refresh()
  {
    RefreshBases();
    float now = Now();
    if (income)
    {
      if (incomeAt >= 0) Income(now - incomeAt);
      incomeAt = now;
    }
    for (int i = unfilled.Count() - 1; i >= 0; i--)
    {
      SCR_AIGroup late = unfilled[i];
      if (late && Strength(late) == 0) continue;
      unfilled.Remove(i);
      if (late) Adopt(late);
    }
    array<string> removed = {};
    foreach (string id, StavkaManagedGroup managed : groups)
    {
      if (!managed.entity)
      {
        // The engine deletes a group with its last member. Players who
        // recruited every soldier of a squad emptied it that way: the squad
        // is gone for the Commander, and nobody died.
        if (EndTaken(managed)) { removed.Insert(id); continue; }
        // Otherwise that squad was destroyed, not taken over.
        Cancel(managed, "group_destroyed");
        removed.Insert(id);
        if (managed.state.current > 0) Event("casualty", id, managed.state.position, "urgent");
        managed.state.current = 0;
        Event("group_destroyed", id, managed.state.position, "urgent");
        continue;
      }
      if (!OwnGroup(managed.entity))
      {
        // The group is gone or changed faction: it is nobody's to order.
        Cancel(managed, "control_lost");
        ReleaseNativeAI(managed);
        removed.Insert(id);
        Event("group_control_lost", id, managed.state.position);
        continue;
      }
      int living = TrackMembers(managed);
      bool spawning = managed.pendingKind == "spawn_group" && !managed.pendingCommand.IsEmpty();
      string hold = PlayerHold(managed);
      if (!hold.IsEmpty() && managed.heldBy.IsEmpty() && !spawning) Take(managed, hold);
      else if (hold.IsEmpty() && !managed.heldBy.IsEmpty()) GiveBack(managed);
      if (!managed.heldBy.IsEmpty())
      {
        // The player's squad for now: where it is and how many live, no more.
        managed.heldBy = hold;
        foreach (IEntity member : managed.members)
        {
          if (member && !managed.recruited.Contains(member)) { managed.state.position = member.GetOrigin(); break; }
        }
        AIAgent heldLeader = managed.entity.GetLeaderAgent();
        if (heldLeader && heldLeader.GetControlledEntity()) managed.state.position = heldLeader.GetControlledEntity().GetOrigin();
        if (living < managed.state.current) Event("casualty", id, managed.state.position, "urgent");
        managed.state.current = living;
        managed.previousStrength = living;
        continue;
      }
      Arrivals(managed, now);
      int count = managed.entity.GetAgentsCount();
      KeepNativeAIActive(managed);
      if (managed.entity.IsDormant()) count = Math.Max(count, managed.entity.GetDormantAliveCount());
      if (count != managed.previousStrength)
      {
        managed.previousStrength = count;
        managed.strengthChangedAt = now;
      }
      AIAgent leader = managed.entity.GetLeaderAgent();
      if (leader && leader.GetControlledEntity()) managed.state.position = leader.GetControlledEntity().GetOrigin();
      if (count < managed.state.current) Event("casualty", id, managed.state.position, "urgent");
      managed.state.current = count;
      managed.state.maximum = Math.Max(count, managed.state.maximum);
      if (managed.pendingKind == "spawn_group" && !managed.pendingCommand.IsEmpty())
      {
        // In 1.8 IsInitializing is a compatibility stub. Wait for stable native
        // membership as prefab units are spawned over multiple frames.
        if (count > 0 && managed.entity.IsExpandComplete() && now - managed.strengthChangedAt >= 3)
        {
          string spawnCommandId = managed.pendingCommand;
          managed.pendingCommand = "";
          managed.state.status = "idle";
          if (managed.initialBehavior == "defend" || !managed.spawnObjective.IsEmpty())
          {
            StavkaCommand initialOrder = new StavkaCommand();
            initialOrder.id = spawnCommandId;
            initialOrder.kind = "defend_group";
            initialOrder.position = managed.state.position;
            StavkaObjectiveState targetObjective = objectives.Get(managed.spawnObjective);
            if (targetObjective) { initialOrder.kind = "move_group"; initialOrder.position = targetObjective.position; }
            Assign(managed, initialOrder, false);
            // Completion acknowledges the spawn and initial assignment, not arrival.
            // The initial order was refused and its receipt already says why:
            // the spawn failed, so the squad goes and its manpower comes back.
            if (receipts.Get(spawnCommandId).status == "failed")
            {
              FailSpawn(managed, "");
              removed.Insert(id);
              continue;
            }
            managed.pendingCommand = "";
            managed.firstOrder = true;
          }
          managed.unsettledCost = 0;
          Result(spawnCommandId, "completed", id);
          Event("group_spawned", id, managed.state.position);
        }
        else if (now > managed.deadline)
        {
          FailSpawn(managed, "spawn_timeout");
          removed.Insert(id);
        }
      }
      else if (count == 0)
      {
        if (EndTaken(managed)) { removed.Insert(id); continue; }
        Cancel(managed, "group_destroyed");
        if (managed.spawnedByStavka) DeleteGroup(managed);
        removed.Insert(id);
        Event("group_destroyed", id, managed.state.position, "urgent");
      }
      else if (!managed.pendingCommand.IsEmpty())
      {
        float remaining = vector.DistanceXZ(managed.state.position, managed.destination);
        if (remaining <= managed.arrivalRadius + ARRIVAL_MARGIN) managed.arrived = true;
        array<AIWaypoint> active = {};
        managed.entity.GetWaypoints(active);
        if (!managed.waypoint || active.Find(managed.waypoint) < 0)
        {
          // The engine also drops a waypoint it gives up on: a move that
          // fails on foot completes its waypoint
          // (SCR_AIProcessFailedMovementResult), a defend's too when the
          // squad cannot walk to its post. Only a squad that is near where
          // it was sent, or that reached the post it holds, has carried the
          // order out.
          bool travels = managed.pendingKind == "move_group" || managed.pendingKind == "attack_group" || managed.pendingKind == "sweep_group";
          bool holdsAfar = managed.pendingKind == "defend_group" && !managed.arrived;
          bool lost = (travels || holdsAfar) && remaining > managed.arrivalRadius + ARRIVAL_MARGIN;
          bool again;
          if (lost)
          {
            // The operator's record of why: the engine's own move error.
            string dropped = "[Stavka] Order " + managed.pendingCommand + ": waypoint dropped " + Math.Round(remaining).ToString() + " m from its destination, the squad at " + Place(managed.state.position) + ", "
              + Math.Round(now - (managed.deadline - 900)).ToString() + " s after the order, move error " + MoveError(managed);
            // Once per order the same waypoint is given again before the order
            // fails: the first move of a squad often fails and the second holds.
            if (!managed.retried)
            {
              ClearWaypoint(managed);
              managed.waypoint = PlaceWaypoint(managed, managed.waypointPrefab, managed.destination, managed.arrivalRadius);
              managed.retried = true;
              again = managed.waypoint != null;
            }
            if (again) Print(dropped + "; given again once.", LogLevel.NORMAL);
            else Print(dropped + ".", LogLevel.NORMAL);
          }
          if (!again)
          {
            if (lost) Result(managed.pendingCommand, "failed", "destination_not_reached");
            else Result(managed.pendingCommand, "completed");
            managed.pendingCommand = "";
            ClearWaypoint(managed);
            managed.state.status = "idle";
          }
        }
        else if (BaseTaken(managed.targetBase))
        {
          // The base the squad was sent against is the commander's and no
          // enemy stands in it: the order has nothing left to do.
          Result(managed.pendingCommand, "completed");
          managed.pendingCommand = "";
          ClearWaypoint(managed);
          managed.state.status = "idle";
        }
        else if (now > managed.deadline && managed.pendingKind != "defend_group" && managed.pendingKind != "patrol_group")
        {
          Print("[Stavka] Order " + managed.pendingCommand + ": not done in 900 s, the squad at " + Place(managed.state.position) + ", " + Math.Round(remaining).ToString() + " m from its destination, move error " + MoveError(managed) + ".", LogLevel.NORMAL);
          Cancel(managed, "order_timeout");
          managed.state.status = "idle";
        }
      }
      else if (managed.firstOrder)
      {
        // `moving` or `defending` only while the engine has the waypoint. The
        // Commander reads `idle` as a squad with nothing to do.
        array<AIWaypoint> first = {};
        managed.entity.GetWaypoints(first);
        bool late = managed.pendingKind == "move_group" && now > managed.deadline;
        if (!managed.waypoint || first.Find(managed.waypoint) < 0 || late)
        {
          managed.firstOrder = false;
          ClearWaypoint(managed);
          managed.state.status = "idle";
        }
      }
      Observe(managed, now);
    }
    foreach (string removedId : removed) groups.Remove(removedId);
    Strays();
    array<string> expired = {};
    foreach (string contactId, StavkaKnownEnemy contact : contacts)
    {
      if (now - contact.observedAt > config.contactExpiry) expired.Insert(contactId);
    }
    foreach (string expiredId : expired) contacts.Remove(expiredId);
  }

  // A name the protocol's text rule accepts (1-128 characters, trimmed, no
  // control characters), or the objective id when the base offers none.
  // The base's map name in the server's language ("Moss Hill"); both
  // headquarters are "Main Operating Base", so theirs carries the owner. The
  // game calls every base that was built in the match "Base": such a base is
  // named by its map square, as the Establish option that made it was ("Built
  // base at grid 39 61").
  static string BaseName(SCR_CampaignMilitaryBaseComponent base, string fallback)
  {
    if (base.GetBuiltByPlayers() && base.GetOwner()) return "Built base at grid " + SCR_MapEntity.GetGridLabel(base.GetOwner().GetOrigin());
    string name = WidgetManager.Translate(base.GetBaseName());
    name = name.Trim();
    if (base.IsHQ() && base.GetFaction()) name = name + " " + base.GetFaction().GetFactionKey();
    if (!StavkaWire.IsText(name) || name.StartsWith("#")) return fallback;
    return name;
  }

  // Letters, digits, '_' and '-' of a value, for use inside a protocol id.
  static string Slug(string value)
  {
    string slug;
    for (int i = 0; i < value.Length() && slug.Length() < 64; i++)
    {
      int code = value.ToAscii(i);
      if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code == 95 || code == 45) slug += value.Get(i);
    }
    return slug;
  }

  // `base-<entity name>` ("base-MossHill"): the name the world gives the base,
  // the same in every game process. A base without one, or with one already
  // taken, is named by its entity id, which holds for the process.
  static string BaseId(SCR_CampaignMilitaryBaseComponent base, array<string> taken)
  {
    string id = "base-" + Slug(base.GetOwner().GetName());
    if (id == "base-" || taken.Contains(id)) id = "base-" + Slug(base.GetOwner().GetID().ToString());
    return id;
  }

  // Conflict lets a faction seize a base only while one of its players stands
  // in the capture area (StavkaSeizing.c). The commander's squads are AI, so
  // the authority that runs the bridge lifts that one requirement, for this
  // game process. Returns whether the world has a campaign to apply it to.
  static bool EnableAISeizing()
  {
    if (!Replication.IsServer() || !SCR_GameModeCampaign.Cast(GetGame().GetGameMode())) return false;
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = true;
    return true;
  }

  // A faction's radio network reaches a base only when the base is inside the
  // radio range of a base the faction already holds, in a chain from its
  // headquarters (SCR_RadioCoverageSystem, SCR_CoverageRadioComponent.Ping).
  // A base's own radio reaches 1000 m (ConflictMilitaryBase.et); the antenna
  // service players build there makes it 2000 m
  // (SCR_CampaignMilitaryBaseComponent.RecalculateRadioRange). No player
  // builds for a faction of AI squads, so on the authority that runs the
  // bridge every base a playable faction holds gets that antenna, for either
  // faction, once. The engine does the rest: the service registers with the
  // base, the base takes the antenna's range and the coverage is recalculated.
  // Off with the seizing switch, so a server that only loads the addon is
  // vanilla. Returns whether an antenna was placed now.
  bool EnsureAntenna(string id, SCR_CampaignMilitaryBaseComponent base)
  {
    if (!SCR_CampaignSeizingComponent.s_bStavkaAISeizing || !Replication.IsServer()) return false;
    if (!base || !base.GetOwner() || base.IsHQ() || !Seizing(base)) return false;
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.Cast(GetGame().GetGameMode());
    SCR_CampaignFaction owner = base.GetCampaignFaction();
    if (!campaign || !owner || owner == campaign.GetFactionByEnum(SCR_ECampaignFaction.INDFOR)) return false;
    array<SCR_ServicePointComponent> services = {};
    base.GetServicesByType(services, SCR_EServicePointType.RADIO_ANTENNA);
    if (!services.IsEmpty())
    {
      // The base reads the antenna's range when the service comes online; if
      // the antenna registered after that, ask the engine to read it again, a
      // few times at most.
      int tries = antennaTries.Get(id);
      if (antennas.Get(id) && base.GetRadioRange() <= 1000 && tries < 5)
      {
        antennaTries.Set(id, tries + 1);
        base.RecalculateRadioRange();
      }
      return false;
    }
    // One that is gone was destroyed: it is not built up again for ever.
    if (antennas.Contains(id) || Now() < antennaRetry.Get(id)) return false;
    ResourceName prefab;
    if (owner.GetFactionKey() == "USSR") prefab = ANTENNA_USSR;
    else if (owner.GetFactionKey() == "US") prefab = ANTENNA_US;
    else return false;
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return false;
    vector origin = base.GetOwner().GetOrigin();
    vector position;
    if (!SCR_WorldTools.FindEmptyTerrainPosition(position, origin, 40, 3, 12) && !SCR_WorldTools.FindEmptyTerrainPosition(position, origin, 40, 1.5, 12))
    {
      if (!antennaRetry.Contains(id)) Print("[Stavka] Base " + id + ": no clear ground for a radio antenna within 40 m; looked for again every " + ANTENNA_RETRY_SECONDS.ToString() + " s.", LogLevel.WARNING);
      antennaRetry.Set(id, Now() + ANTENNA_RETRY_SECONDS);
      return false;
    }
    position[1] = GetGame().GetWorld().GetSurfaceY(position[0], position[2]);
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    IEntity antenna = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters);
    if (!antenna) return false;
    antennas.Set(id, antenna);
    antennaTries.Set(id, 0);
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (aiWorld) aiWorld.RequestNavmeshRebuildEntity(antenna);
    Print("[Stavka] Base " + id + ": radio antenna placed for " + owner.GetFactionKey() + ", " + Math.Round(vector.DistanceXZ(origin, position)).ToString() + " m from the base.", LogLevel.NORMAL);
    return true;
  }

  static SCR_CampaignSeizingComponent Seizing(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!base || !base.GetOwner()) return null;
    return SCR_CampaignSeizingComponent.Cast(base.GetOwner().FindComponent(SCR_CampaignSeizingComponent));
  }

  // Whether the commander's faction may seize this base by the campaign's own
  // radio rule: the base hears the faction's headquarters.
  bool InRadioRange(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(config.engineFaction));
    return base && faction && base.IsHQRadioTrafficPossible(faction);
  }

  // Whether the commander's faction's map leaves this base out, by the game's
  // own test for a base built in the match
  // (SCR_CampaignMilitaryBaseMapDescriptorComponent.MapSetup,
  // SCR_MapCampaignUI.IterateBaseInit): the base is not the faction's and the
  // faction's radio does not reach it. The game marks every base that comes
  // after the world's own as built
  // (SCR_CampaignMilitaryBaseManager.OnBaseInitialized), whoever built it.
  bool OffMap(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(config.engineFaction));
    if (!base || !faction || !base.GetBuiltByPlayers()) return false;
    return base.GetFaction() != faction && !base.IsHQRadioTrafficPossible(faction);
  }

  // Whether the engine would start the commander's faction's seizing timer on
  // this base with its squads in the area, by the tests of
  // SCR_CampaignSeizingComponent.EvaluatePrevailingFaction: the base has a
  // seizing component (a headquarters has none), the faction may capture
  // bases, and the base is in radio range of the faction's network
  // (SCR_CampaignMilitaryBaseComponent.IsHQRadioTrafficPossible).
  bool CanTakeNow(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction faction = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(config.engineFaction));
    if (!base || !faction || !Seizing(base)) return false;
    return faction.CanCaptureBases() && base.IsHQRadioTrafficPossible(faction);
  }

  // The id of the campaign base whose capture area holds the position, or "".
  string BaseAt(vector position)
  {
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.GetOwner()) continue;
      float radius = 50;
      SCR_CampaignSeizingComponent seizing = Seizing(base);
      if (seizing) radius = seizing.GetRadius();
      if (vector.DistanceXZ(base.GetOwner().GetOrigin(), position) <= radius) return id;
    }
    return "";
  }

  // The characters players control now, of either side.
  void PlayerBodies(notnull array<IEntity> bodies)
  {
    PlayerManager players = GetGame().GetPlayerManager();
    array<int> ids = {};
    players.GetPlayers(ids);
    foreach (int id : ids)
    {
      IEntity body = players.GetPlayerControlledEntity(id);
      if (body) bodies.Insert(body);
    }
  }

  // Whether a living player is near enough to one of the soldiers to see them
  // vanish.
  bool PlayerSees(notnull array<IEntity> soldiers)
  {
    array<IEntity> bodies = {};
    PlayerBodies(bodies);
    foreach (IEntity body : bodies)
    {
      if (!Alive(body)) continue;
      foreach (IEntity soldier : soldiers)
      {
        if (soldier && Alive(soldier) && vector.Distance(body.GetOrigin(), soldier.GetOrigin()) <= DESPAWN_SIGHT) return true;
      }
    }
    return false;
  }

  // Whether the Commander has the squad whole, so that it may join another or
  // take one in: formed up, every living soldier in it, none of them in a
  // vehicle, no player with it or with a soldier of it, and no waypoint but
  // the Commander's own, as a Game Master could add one.
  bool Whole(StavkaManagedGroup managed)
  {
    if (!Commandable(managed) || !managed.spawnedByStavka || !PlayerHold(managed).IsEmpty()) return false;
    if (managed.pendingKind == "spawn_group" && !managed.pendingCommand.IsEmpty()) return false;
    array<AIWaypoint> waypoints = {};
    managed.entity.GetWaypoints(waypoints);
    foreach (AIWaypoint waypoint : waypoints)
    {
      if (waypoint != managed.waypoint) return false;
    }
    foreach (IEntity member : managed.members)
    {
      if (!member || !Alive(member)) continue;
      AIAgent agent = AgentOf(member);
      if (!agent || agent.GetParentGroup() != managed.entity) return false;
      if (Vehicle.Cast(CompartmentAccessComponent.GetVehicleIn(member))) return false;
    }
    return true;
  }

  static int Living(StavkaManagedGroup managed)
  {
    int living;
    foreach (IEntity member : managed.members)
    {
      if (member && Alive(member)) living++;
    }
    return living;
  }

  // The squad a worn one can join, the nearest of them: standing at its post
  // or without an order, with room for all the soldiers up to its own full
  // strength (a US squad has four, a Soviet one six), and within JOIN_REACH
  // of each on ground they can walk. Null when there is none.
  StavkaManagedGroup Host(StavkaManagedGroup worn)
  {
    if (!Whole(worn)) return null;
    int soldiers = Living(worn);
    array<StavkaManagedGroup> refused = {};
    while (true)
    {
      StavkaManagedGroup host;
      float nearest = JOIN_REACH;
      foreach (string id, StavkaManagedGroup managed : groups)
      {
        if (managed == worn || refused.Contains(managed) || !Whole(managed)) continue;
        if (managed.state.status == "moving" || managed.state.status == "engaged" || soldiers + Living(managed) > managed.state.maximum) continue;
        float farthest;
        foreach (IEntity member : worn.members)
        {
          if (member && Alive(member)) farthest = Math.Max(farthest, vector.Distance(member.GetOrigin(), managed.state.position));
        }
        if (farthest > nearest) continue;
        nearest = farthest;
        host = managed;
      }
      if (!host) return null;
      StavkaFootWay way = new StavkaFootWay(host.state.position);
      bool walks = true;
      foreach (IEntity walker : worn.members)
      {
        if (walker && Alive(walker) && !way.Reaches(walker.GetOrigin())) { walks = false; break; }
      }
      if (walks) return host;
      refused.Insert(host);
    }
    return null;
  }

  // The worn squad's soldiers go over to the other one, the way the engine
  // moves an agent between groups. They keep their weapons and walk to the
  // others, or to the post those hold. The empty group is the engine's to
  // delete; for the Commander the squad is gone, and nobody died.
  void Join(StavkaManagedGroup worn, StavkaManagedGroup host)
  {
    Cancel(worn, "despawned");
    ReleaseNativeAI(worn);
    int joined;
    foreach (IEntity member : worn.members)
    {
      if (!member || !Alive(member)) continue;
      host.entity.AddAgent(AgentOf(member));
      host.members.Insert(member);
      StavkaJoiner joiner = new StavkaJoiner();
      joiner.soldier = member;
      joiner.lookAt = Now() + JOIN_SECONDS;
      joiner.position = member.GetOrigin();
      host.joiners.Insert(joiner);
      joined++;
    }
    KeepNativeAIActive(host);
    int current = host.entity.GetAgentsCount();
    host.state.current = current;
    host.previousStrength = current;
    Print("[Stavka] Group " + worn.state.id + ": a player is near enough to see it removed, so its " + joined.ToString() + " soldiers joined group " + host.state.id + ", " + Math.Round(vector.Distance(worn.state.position, host.state.position)).ToString() + " m away, which has " + current.ToString() + " now; the squad no longer exists.", LogLevel.NORMAL);
  }

  // Whether a joiner is with his new squad: near its leader, or at the post
  // it holds, where the engine spreads its soldiers over the order's radius.
  bool Arrived(StavkaManagedGroup managed, IEntity soldier)
  {
    if (vector.DistanceXZ(soldier.GetOrigin(), managed.state.position) <= ARRIVAL_MARGIN) return true;
    bool holds = managed.waypoint && (managed.state.status == "defending" || managed.state.status == "patrolling");
    return holds && vector.DistanceXZ(soldier.GetOrigin(), managed.destination) <= managed.arrivalRadius + JOIN_STEP;
  }

  // Whether a soldier cannot walk for now: unconscious, or under fire.
  static bool Pinned(IEntity soldier)
  {
    ChimeraCharacter character = ChimeraCharacter.Cast(soldier);
    if (character && character.GetCharacterController() && character.GetCharacterController().IsUnconscious()) return true;
    AIAgent agent = AgentOf(soldier);
    if (!agent) return false;
    SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
    return utility && utility.m_ThreatSystem && utility.m_ThreatSystem.GetThreatMeasureWithoutInjuryFactor() >= StavkaHqSquads.UNDER_FIRE;
  }

  // Joiners who are there are soldiers of the squad like any other. One who is
  // not in time, and no longer comes nearer though he could, would keep the
  // squad stretched and count for it where he is no help: he leaves it.
  void Arrivals(StavkaManagedGroup managed, float now)
  {
    for (int i = managed.joiners.Count() - 1; i >= 0; i--)
    {
      StavkaJoiner joiner = managed.joiners[i];
      IEntity soldier = joiner.soldier;
      if (!soldier || !Alive(soldier) || managed.members.Find(soldier) < 0 || managed.recruited.Contains(soldier) || Arrived(managed, soldier))
      {
        managed.joiners.Remove(i);
        continue;
      }
      if (Pinned(soldier))
      {
        joiner.lookAt = Math.Max(joiner.lookAt, now + JOIN_AGAIN);
        joiner.position = soldier.GetOrigin();
        continue;
      }
      if (now < joiner.lookAt) continue;
      if (vector.DistanceXZ(soldier.GetOrigin(), joiner.position) >= JOIN_STEP)
      {
        joiner.lookAt = now + JOIN_AGAIN;
        joiner.position = soldier.GetOrigin();
        continue;
      }
      managed.joiners.Remove(i);
      AIAgent agent = AgentOf(soldier);
      if (agent)
      {
        if (managed.previousLods.Contains(agent)) agent.SetPermanentLOD(managed.previousLods.Get(agent));
        managed.previousLods.Remove(agent);
        managed.entity.RemoveAgent(agent);
      }
      managed.members.RemoveItem(soldier);
      managed.state.current = Math.Max(0, managed.state.current - 1);
      strays.Insert(soldier);
      Print("[Stavka] Group " + managed.state.id + ": a soldier who joined it did not get there and stands " + Math.Round(vector.DistanceXZ(soldier.GetOrigin(), managed.state.position)).ToString() + " m away; he left the squad and is removed once no player is near.", LogLevel.NORMAL);
    }
  }

  // A stray goes when nobody sees it, also after the bridge is over
  // (StavkaRuntime.Update). A player who recruits him first has him, or a Game
  // Master who puts him into a group, until he is without a group again.
  void Strays()
  {
    for (int i = strays.Count() - 1; i >= 0; i--)
    {
      IEntity soldier = strays[i];
      AIAgent agent = AgentOf(soldier);
      if (soldier && Alive(soldier))
      {
        if (agent && agent.GetParentGroup()) continue;
        array<IEntity> alone = {soldier};
        if (PlayerSees(alone)) continue;
        SCR_EntityHelper.DeleteEntityAndChildren(soldier);
      }
      strays.Remove(i);
    }
  }

  // Whether one of the commander's squads stands at the base: within the
  // radius the engine looks for enemies in, or its capture area if wider.
  bool SquadAt(SCR_CampaignMilitaryBaseComponent base)
  {
    float radius = base.GetRadius();
    SCR_CampaignSeizingComponent seizing = Seizing(base);
    if (seizing) radius = Math.Max(radius, seizing.GetRadius());
    foreach (string id, StavkaManagedGroup managed : groups)
    {
      if (managed.state.current > 0 && vector.DistanceXZ(managed.state.position, base.GetOwner().GetOrigin()) <= radius) return true;
    }
    return false;
  }

  bool BaseTaken(string id)
  {
    if (id.IsEmpty()) return false;
    StavkaObjectiveState objective = objectives.Get(id);
    return objective && objective.nativeBase && objective.status == "friendly";
  }

  void RefreshBases()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.Cast(GetGame().GetGameMode());
    if (!campaign || !campaign.GetBaseManager()) return;
    if (allowAISeizing && !SCR_CampaignSeizingComponent.s_bStavkaAISeizing && EnableAISeizing())
      Print("[Stavka] Conflict bases can be seized by AI squads without a player in the capture area.", LogLevel.NORMAL);
    array<SCR_CampaignMilitaryBaseComponent> campaignBases = {};
    campaign.GetBaseManager().GetBases(campaignBases);
    array<string> live = {};
    bases.Clear();
    foreach (SCR_CampaignMilitaryBaseComponent base : campaignBases)
    {
      if (!base || !base.GetOwner()) continue;
      string id = BaseId(base, live);
      live.Insert(id);
      bases.Set(id, base);
      StavkaObjectiveState objective = objectives.Get(id);
      if (!objective)
      {
        objective = new StavkaObjectiveState();
        objective.id = id;
        objective.nativeBase = true;
      }
      objective.name = BaseName(base, id);
      objective.position = base.GetOwner().GetOrigin();
      objective.status = "neutral";
      objective.progress = 0;
      Faction faction = base.GetFaction();
      string owner = "none";
      if (faction)
      {
        owner = faction.GetFactionKey();
        if (owner == config.engineFaction) { objective.status = "friendly"; objective.progress = 1; }
        else objective.status = "enemy";
      }
      // The operator's record of a capture: which base, from whom, to whom.
      if (baseOwners.Contains(id) && baseOwners.Get(id) != owner)
        Print("[Stavka] Base " + id + ": owner " + baseOwners.Get(id) + " -> " + owner + ".", LogLevel.NORMAL);
      baseOwners.Set(id, owner);
      EnsureAntenna(id, base);
      float range = base.GetRadioRange();
      if (baseRanges.Contains(id) && baseRanges.Get(id) != range)
        Print("[Stavka] Base " + id + ": radio range " + Math.Round(baseRanges.Get(id)).ToString() + " m -> " + Math.Round(range).ToString() + " m.", LogLevel.NORMAL);
      baseRanges.Set(id, range);
      objective.controlPoint = base.IsControlPoint();
      objective.radioRange = range;
      // Only a base that is not the commander's says whether it can be taken.
      objective.capturable = -1;
      if (owner != config.engineFaction)
      {
        if (CanTakeNow(base)) objective.capturable = 1;
        else objective.capturable = 0;
      }
      // The operator's record of the radio rule: which bases the commander
      // can take, from when. A headquarters never can and is not listed.
      if (Seizing(base) && (!baseCapturable.Contains(id) || baseCapturable.Get(id) != objective.capturable))
      {
        string takeable = "held by the commander";
        if (objective.capturable == 1) takeable = "can be taken now";
        else if (objective.capturable == 0) takeable = "cannot be taken yet (out of radio range)";
        Print("[Stavka] Base " + id + ": " + takeable + "; its radio range " + Math.Round(base.GetRadioRange()).ToString() + " m; contested within " + base.GetRadius().ToString() + " m.", LogLevel.NORMAL);
      }
      baseCapturable.Set(id, objective.capturable);
      // While the engine's seizing timer runs, progress is its share: towards
      // the commander's faction on a base it attacks, away from it on a base
      // it is losing.
      SCR_CampaignSeizingComponent seizing = Seizing(base);
      if (seizing)
      {
        string seizedBy;
        float share = seizing.StavkaProgress(seizedBy);
        if (seizedBy == config.engineFaction && owner != config.engineFaction) objective.progress = share;
        else if (!seizedBy.IsEmpty() && owner == config.engineFaction) objective.progress = 1 - share;
      }
      // The engine's enemy presence: any enemy of the owner within the base's
      // own radius (`GetRadius`, logged above), wider than the seizing area.
      // It is not a capture, which `progress` reports.
      if (base.AreEnemiesPresent()) objective.status = "contested";
      // The Commander gets what its faction's map shows and no more
      // (SCR_CampaignMapUIBase: a base's owner, and its capture warning, only
      // for a headquarters or a base the faction's radio reaches), and what a
      // squad of its own sees where it stands. Any other base reads as the map
      // draws it, neutral, with no progress. HQ mode has no squads here.
      if (!base.IsHQ() && !InRadioRange(base) && !SquadAt(base))
      {
        objective.status = "neutral";
        objective.progress = 0;
        objective.capturable = 0;
        objective.radioRange = -1;
      }
      // A base the faction's map does not draw is no objective, also where a
      // squad stands in it: the Commander is told of it when the map shows it
      // and no longer when the map takes it away again. The snapshot's delta
      // then names it in `objectives_removed`. It stays among `bases`, which
      // the addon's own work reads.
      bool off = OffMap(base);
      if (off != offMap.Contains(id))
      {
        if (off) Print("[Stavka] Base " + id + ": built in the match and out of " + config.engineFaction + "'s radio; not on its map, so no objective.", LogLevel.NORMAL);
        else Print("[Stavka] Base " + id + ": on " + config.engineFaction + "'s map now; an objective.", LogLevel.NORMAL);
      }
      if (off)
      {
        if (!offMap.Contains(id)) offMap.Insert(id);
        objectives.Remove(id);
        continue;
      }
      offMap.RemoveItem(id);
      objectives.Set(id, objective);
    }
    array<string> removed = {};
    foreach (string objectiveId, StavkaObjectiveState existing : objectives)
    {
      if (existing.nativeBase && live.Find(objectiveId) < 0) removed.Insert(objectiveId);
    }
    foreach (string removedId : removed) { objectives.Remove(removedId); baseOwners.Remove(removedId); baseCapturable.Remove(removedId); }
    // One that is gone from the game is no longer waited for.
    for (int hidden = offMap.Count() - 1; hidden >= 0; hidden--)
    {
      if (live.Find(offMap[hidden]) < 0) offMap.RemoveOrdered(hidden);
    }
  }

  void Observe(StavkaManagedGroup managed, float now)
  {
    if (!managed.entity) return;
    array<AIAgent> agents = {};
    managed.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent) continue;
      PerceptionComponent perception = PerceptionComponent.Cast(agent.FindComponent(PerceptionComponent));
      SCR_AIInfoComponent info = SCR_AIInfoComponent.Cast(agent.FindComponent(SCR_AIInfoComponent));
      if (info && info.m_Perception) perception = info.m_Perception;
      if (!perception) continue;
      array<BaseTarget> targets = {};
      perception.GetTargetsList(targets, ETargetCategory.ENEMY);
      foreach (BaseTarget target : targets)
      {
        if (!target || !target.GetTargetEntity()) continue;
        float age = target.GetTimeSinceSeen();
        if (age < 0 || age > config.contactExpiry) continue;
        vector observed = target.GetLastSeenPosition();
        if (vector.Distance(managed.state.position, observed) > config.detectionRange) continue;
        string id = StavkaOpposition.ContactId(target.GetTargetEntity());
        // A body is not a contact: an enemy killed in a squad's sight leaves
        // the list at once, and the next delta names him as expired. One who
        // died where no squad was looking is a contact until it expires.
        if (!SCR_AIDamageHandling.IsAlive(target.GetTargetEntity()))
        {
          if (age <= IN_SIGHT) contacts.Remove(id);
          continue;
        }
        StavkaKnownEnemy contact = contacts.Get(id);
        if (!contact)
        {
          if (contacts.Count() >= 256) continue;
          contact = new StavkaKnownEnemy();
          contact.id = id;
          Event("enemy_detected", managed.state.id, observed, "urgent");
        }
        if (contact.observedAt > now - age) continue;
        contact.reporter = managed.state.id;
        contact.type = StavkaOpposition.ContactType(target);
        contact.position = observed;
        contact.observedAt = now - age;
        contacts.Set(id, contact);
      }
    }
  }
}
