// What the acceptance runs read of the playable addon's classes, and the
// trials' "before" switches. Nothing here runs unless a run asks for it, and
// nothing here changes what the playable addon does without those switches.

modded class StavkaGroups
{
  // Counters for the first-order trials (StavkaTrials.c): waypoints the engine
  // dropped far from their destination, the engine's reason for the last one,
  // and orders held back until the squad could walk.
  int drops;
  int heldOrders;
  string lastDropError;
  bool describeDrops;
  // Set by -stavkaSpawnAsAsked 1 and -stavkaWaypointsAsAsked 1: squads appear,
  // and waypoints are put, exactly where the order says, as they were before.
  // For the first-order trials' "before" counts only.
  bool spawnAsAsked;
  bool exactWaypoints;
  int spawnsMoved;
  int waypointsMoved;
  // What OpenGround is being asked for: a squad's place, a waypoint's, or
  // neither (a caller of its own).
  protected bool m_bPlacingSquad;
  protected bool m_bPlacingWaypoint;

  override void Spawn(StavkaCommand command)
  {
    m_bPlacingSquad = true;
    super.Spawn(command);
    m_bPlacingSquad = false;
  }

  override void Assign(StavkaManagedGroup managed, StavkaCommand command, bool announce = true)
  {
    m_bPlacingWaypoint = true;
    super.Assign(managed, command, announce);
    m_bPlacingWaypoint = false;
  }

  override bool OpenGround(vector asked, out vector place)
  {
    if ((m_bPlacingSquad && spawnAsAsked) || (m_bPlacingWaypoint && exactWaypoints))
    {
      place = asked;
      return true;
    }
    bool open = super.OpenGround(asked, place);
    if (vector.DistanceXZ(asked, place) > 1)
    {
      if (m_bPlacingSquad) spawnsMoved++;
      if (m_bPlacingWaypoint) waypointsMoved++;
    }
    return open;
  }

  // The addon asks for the engine's reason once for every waypoint dropped far
  // from its destination, for its own log line; nothing else asks.
  override string MoveError(StavkaManagedGroup managed)
  {
    string error = super.MoveError(managed);
    drops++;
    lastDropError = error;
    if (describeDrops) Print("[Stavka] Order " + managed.pendingCommand + ": " + DescribeMovement(managed), LogLevel.NORMAL);
    return error;
  }

  // A character a run without a client pretends a player controls.
  static IEntity s_StavkaPretendBody;

  override void PlayerBodies(notnull array<IEntity> bodies)
  {
    super.PlayerBodies(bodies);
    if (s_StavkaPretendBody) bodies.Insert(s_StavkaPretendBody);
  }

  static string ClassOf(string instance)
  {
    int cut = instance.IndexOf("<");
    if (cut < 0) return instance;
    return instance.Substring(0, cut);
  }

  // What the engine holds about a squad's movement, for the server log: no
  // player data. Each member: metres from the leader, metres from the nearest
  // navmesh point (-1 when none within 2 m), LOD, whether its AI runs.
  string DescribeMovement(StavkaManagedGroup managed)
  {
    if (!managed.entity) return "no group";
    string text = "age=" + Math.Round(Now() - managed.spawnedAt).ToString() + "s waypoints=";
    array<AIWaypoint> waypoints = {};
    managed.entity.GetWaypoints(waypoints);
    text += waypoints.Count().ToString();
    SCR_AIGroupUtilityComponent utility = Utility(managed);
    if (utility && utility.GetCurrentAction()) text += " activity=" + utility.GetCurrentAction().ToString();
    AIBaseMovementComponent groupMovement = managed.entity.GetMovementComponent();
    if (groupMovement)
    {
      array<vector> path = {};
      groupMovement.GetCurrentPath(path);
      text += " group_path_points=" + path.Count().ToString() + " request_done=" + groupMovement.HasCompletedRequest(false).ToString();
    }
    vector leaderPosition = managed.state.position;
    text += " leader=" + leaderPosition.ToString() + " members=[";
    array<AIAgent> agents = {};
    managed.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (!agent || !agent.GetControlledEntity()) { text += " (none)"; continue; }
      vector position = agent.GetControlledEntity().GetOrigin();
      float offMesh = -1;
      AIBaseMovementComponent movement = agent.GetMovementComponent();
      if (movement && movement.GetPathfindingComponent())
      {
        vector snapped;
        if (movement.GetPathfindingComponent().GetClosestPositionOnNavmesh(position, "2 2 2", snapped)) offMesh = vector.Distance(position, snapped);
      }
      text += " (" + vector.DistanceXZ(position, leaderPosition).ToString(-1, 1) + "m mesh=" + offMesh.ToString(-1, 1) + " lod=" + agent.GetLOD().ToString() + " ai=" + agent.IsAIActivated().ToString();
      SCR_ChimeraAIAgent chimera = SCR_ChimeraAIAgent.Cast(agent);
      if (chimera && chimera.m_UtilityComponent && chimera.m_UtilityComponent.GetCurrentBehavior()) text += " " + ClassOf(chimera.m_UtilityComponent.GetCurrentBehavior().ToString());
      if (chimera && chimera.m_InfoComponent) text += " state=" + chimera.m_InfoComponent.GetAIState().ToString() + "/" + chimera.m_InfoComponent.GetUnitStates().ToString();
      if (movement)
      {
        array<vector> own = {};
        movement.GetCurrentPath(own);
        text += " path=" + own.Count().ToString() + " done=" + movement.HasCompletedRequest(false).ToString();
      }
      text += ")";
    }
    return text + " ]";
  }

  // The engine's own figures for a base, for the server log.
  string DescribeBase(string id)
  {
    SCR_CampaignMilitaryBaseComponent base = bases.Get(id);
    if (!base) return id + ": not a campaign base";
    string owner = "none";
    if (base.GetFaction()) owner = base.GetFaction().GetFactionKey();
    string text = id + ": owner=" + owner + " hq=" + base.IsHQ().ToString() + " initialized=" + base.IsInitialized().ToString();
    text += " type=" + base.GetType().ToString() + " in_radio_range=" + InRadioRange(base).ToString() + " can_take_now=" + CanTakeNow(base).ToString();
    // `contested` is the engine's enemy presence within the base's own radius,
    // wider than the seizing area that a capture needs.
    text += " enemies_present=" + base.AreEnemiesPresent().ToString() + " base_radius=" + base.GetRadius().ToString();
    SCR_CampaignSeizingComponent seizing = Seizing(base);
    if (seizing) text += " " + seizing.StavkaDescribe();
    else text += " no seizing component";
    return text;
  }
}

modded class SCR_CampaignSeizingComponent
{
  //------------------------------------------------------------------------------------------------
  // What the engine holds for this base, for the server log. No player data.
  string StavkaDescribe()
  {
    string prevailing = "none";
    if (m_PrevailingFaction) prevailing = m_PrevailingFaction.GetFactionKey();
    string text = "radius=" + m_iRadius.ToString() + " requires_player=" + m_bCapturingRequiresPlayer.ToString();
    text += " ignore_non_playable_attackers=" + m_bIgnoreNonPlayableAttackers.ToString();
    text += " seizing_time=" + m_fMinimumSeizingTime.ToString() + ".." + m_fMaximumSeizingTime.ToString();
    text += " max_characters=" + m_iMaximumSeizingCharacters.ToString();
    text += " capture_state=" + m_eCaptureState.ToString() + " prevailing=" + prevailing;
    text += " seizing_characters=" + m_iSeizingCharacters.ToString() + " factions_present=" + m_iContestingFactionsCount.ToString();
    text += " registered=" + (m_Base != null).ToString();
    return text;
  }

  //------------------------------------------------------------------------------------------------
  // The world's own flag, set as a base like Saules has it (StavkaHqChoicesSmoke.c).
  void StavkaRequirePlayer(bool required)
  {
    m_bCapturingRequiresPlayer = required;
  }
}

// Players a run without a client pretends are in the game, for either side.
modded class StavkaSnapshot
{
  static int s_iStavkaPretendPlayers;

  override static int PlayersOf(string engineFaction)
  {
    return super.PlayersOf(engineFaction) + s_iStavkaPretendPlayers;
  }
}

modded class StavkaHqConstruction
{
  // And whether one of those players has deployed.
  static bool s_bStavkaPretendDeployed;
  // The match's clock stands still on a server with no player: what it would
  // read, or -1 for the game's own.
  static float s_fStavkaPretendPlayed = -1;

  static StavkaHqTruckSource StavkaTruckSource()
  {
    return s_Source;
  }

  override float Played()
  {
    if (s_fStavkaPretendPlayed >= 0) return s_fStavkaPretendPlayed;
    return super.Played();
  }

  override bool PlayerDeployed()
  {
    return s_bStavkaPretendDeployed || super.PlayerDeployed();
  }

  // Evidence for the smoke: the faction's state without creating it, and any
  // build (finished ones included) by task id.
  static StavkaHqConstruction Peek(string engineFaction)
  {
    if (!s_Live) return null;
    return s_Live.Get(engineFaction);
  }
}

// How the truck parked for a task, read-only evidence (StavkaHqLogistics.Park).
class StavkaHqParkEvidence
{
  vector placePos;
  bool adapted;
  vector altPoint;
  vector altFailed;
  string altWhy;
  // At the offer (offerAt -1: none yet): game time of the first and last
  // valid standstill sample, their count, widest gap, distance from the point.
  float firstAt = -1;
  float offerAt = -1;
  int samples;
  float maxGap;
  float fromPoint = -1;
  // Offered where it stood after a stall or a jam (OfferInReach): how far its
  // provider was from the point then (-1: the usual offer in the parking
  // band), and what it followed.
  float reach = -1;
  string reachAfter;
}

modded class StavkaHqDelivery
{
  ref StavkaHqParkEvidence offerPark;
  // What the game's regular supplies really brought to the load base: in all
  // when the load opened, and during it once it closed.
  float regularBefore;
  float regular;
}

modded class SCR_CampaignMilitaryBaseComponent
{
  float regularSupplies;

  override protected void AddRegularSupplyPackage(notnull SCR_CampaignFaction faction)
  {
    float before = GetSupplies();
    super.AddRegularSupplyPackage(faction);
    regularSupplies += GetSupplies() - before;
  }

  // For case income of the logistics run (StavkaHqIncome.c).
  void StavkaPackageNow()
  {
    AddRegularSupplyPackage(GetCampaignFaction());
  }

  // The radio range an antenna built at the base would give it, set the way
  // the game's RecalculateRadioRange ends: the transceivers, the range the
  // base itself reports, the coverage. For a run that needs a base's radio to
  // reach farther than it does at the start.
  void StavkaRangeNow(float range)
  {
    if (m_RadioComponent)
    {
      for (int i = 0, count = m_RadioComponent.TransceiversCount(); i < count; i++)
      {
        RelayTransceiver transceiver = RelayTransceiver.Cast(m_RadioComponent.GetTransceiver(i));
        if (transceiver) transceiver.SetRange(range);
      }
    }
    m_fRadioRange = range;
    Replication.BumpMe();
    OnRadioRangeChanged();
    SCR_RadioCoverageSystem.UpdateAll(true);
  }
}

modded class StavkaHqLogistics
{
  override protected void Load(StavkaHqDelivery delivery)
  {
    if (delivery.loadBase) delivery.regularBefore = delivery.loadBase.regularSupplies;
    super.Load(delivery);
  }

  override protected bool CloseLoad(StavkaHqDelivery delivery, string how)
  {
    if (delivery.loadOpen && delivery.loadBase) delivery.regular = delivery.loadBase.regularSupplies - delivery.regularBefore;
    return super.CloseLoad(delivery, how);
  }

  // Read-only evidence: the load for this task, base and box before and after,
  // and what the game's regular supplies brought to the base during it.
  static bool LoadReceipt(string faction, string taskId, out string baseName, out float baseBefore, out float baseAfter, out float boxBefore, out float boxAfter, out string verdict, out RplId loadTruck, out float regular)
  {
    regular = 0;
    loadTruck = RplId.Invalid();
    baseName = "";
    verdict = "";
    baseBefore = -1;
    baseAfter = -1;
    boxBefore = -1;
    boxAfter = -1;
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery || delivery.loadOpen || delivery.loadVerdict.IsEmpty()) return false;
    verdict = delivery.loadVerdict;
    baseName = delivery.loadBaseName;
    baseBefore = delivery.baseBefore;
    baseAfter = delivery.baseAfter;
    boxBefore = delivery.boxBefore;
    boxAfter = delivery.boxAfter;
    loadTruck = delivery.loadTruckId;
    regular = delivery.regular;
    return true;
  }

  // Read-only evidence: the box of the truck offered for this task, read
  // right before the offer. False if no offer was made.
  static bool Receipt(string faction, string taskId, out IEntity truck, out float box, out float pool)
  {
    truck = null;
    box = -1;
    pool = -1;
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery || !delivery.offeredTruck) return false;
    truck = delivery.offeredTruck;
    box = delivery.offeredBox;
    pool = delivery.offeredPool;
    return true;
  }

  // Read-only evidence: the delivery for this task as it is now, its stage,
  // truck, group, the waypoint it is following, whether the squad drives the
  // truck, whether an offer was made, and the waypoints it owns (copied into
  // `held`). False when there is no such delivery.
  static bool Drive(string faction, string taskId, out string stage, out IEntity truck, out SCR_AIGroup group, out AIWaypoint current, out bool crewed, out bool offered, notnull array<AIWaypoint> held)
  {
    stage = "";
    truck = null;
    group = null;
    current = null;
    crewed = false;
    offered = false;
    held.Clear();
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return false;
    stage = delivery.stage;
    truck = delivery.truck;
    group = delivery.group;
    current = delivery.current;
    crewed = delivery.truck && delivery.group && Crewed(delivery);
    offered = delivery.offeredTruck != null;
    foreach (AIWaypoint waypoint : delivery.mine)
    {
      if (waypoint) held.Insert(waypoint);
    }
    return true;
  }

  // Read-only evidence: recovery boarding tries after a stock STUCK that
  // ended early on idle evidence, the last one's evidence line, first idle
  // sample time, span, sample count and widest gap, and the time of the
  // STUCK that try followed, kept with it (-1: none). False: no delivery.
  static bool BoardIdleEvidence(string faction, string taskId, out int ends, out string evidence, out float firstAt, out float span, out int samples, out float gap, out float stuckAt)
  {
    ends = 0;
    evidence = "";
    firstAt = -1;
    span = 0;
    samples = 0;
    gap = 0;
    stuckAt = -1;
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return false;
    ends = delivery.idleEnds;
    evidence = delivery.idleEvidence;
    firstAt = delivery.idleEndFirstAt;
    span = delivery.idleEndSpan;
    samples = delivery.idleEndSamples;
    gap = delivery.idleEndGap;
    stuckAt = delivery.idleEndStuckAt;
    return true;
  }

  // Read-only evidence: how the truck parked for this task (a copy), or null.
  static StavkaHqParkEvidence Park(string faction, string taskId)
  {
    if (!s_Instance) return null;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return null;
    StavkaHqParkEvidence park = new StavkaHqParkEvidence();
    park.placePos = delivery.placePos;
    park.adapted = delivery.altPark;
    park.altPoint = delivery.altPoint;
    park.altFailed = delivery.altFailed;
    park.altWhy = delivery.altWhy;
    if (delivery.offerPark)
    {
      park.firstAt = delivery.offerPark.firstAt;
      park.offerAt = delivery.offerPark.offerAt;
      park.samples = delivery.offerPark.samples;
      park.maxGap = delivery.offerPark.maxGap;
      park.fromPoint = delivery.offerPark.fromPoint;
      park.reach = delivery.offerPark.reach;
      park.reachAfter = delivery.offerPark.reachAfter;
    }
    return park;
  }

  override protected bool OfferInReach(StavkaHqDelivery delivery, string after)
  {
    float reach = -1;
    if (delivery.truck)
    {
      SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(delivery.truck);
      if (provider) reach = vector.DistanceXZ(provider.GetOwner().GetOrigin(), delivery.placePos);
    }
    if (!super.OfferInReach(delivery, after)) return false;
    if (delivery.offerPark)
    {
      delivery.offerPark.reach = reach;
      delivery.offerPark.reachAfter = after;
    }
    return true;
  }

  override protected void Offer(StavkaHqDelivery delivery)
  {
    delivery.offerPark = new StavkaHqParkEvidence();
    delivery.offerPark.firstAt = delivery.parkFirstAt;
    delivery.offerPark.offerAt = delivery.parkLastAt;
    delivery.offerPark.samples = delivery.parkSamples;
    delivery.offerPark.maxGap = delivery.parkMaxGap;
    delivery.offerPark.fromPoint = vector.DistanceXZ(delivery.truck.GetOrigin(), delivery.placePos);
    super.Offer(delivery);
  }
}
