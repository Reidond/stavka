// For the logistics run (StavkaHqLogisticsSmoke.c), the cases `recruited`,
// `emptied`, `driver`, `letgo`, `taken` and `builder`: a player recruits soldiers out of the crew that is on
// its way to the truck, or the one at the wheel on the road. No client is connected: the player is an id no client holds, and
// the group, its slave group and the calls are those a client's Recruit command
// ends in on the server (as in StavkaHqLimitsSmoke.c).
//   recruited  one soldier. The three left must keep their lease, drive the
//              truck and build the base, and no other squad be recruited.
//   emptied    two soldiers: the two left must keep their lease. Then a third:
//              that lease must end (`player`). The run ends there.
//   driver     the soldier at the wheel of the moving truck. He is the player's
//              now and stays where he sits, so the crew cannot drive: the
//              delivery must end within 15 s as a player's action (the build
//              asks for another truck and crew; nothing counts against the
//              site), not minutes later as stuck. The run ends there.
//   letgo      as driver, and once the build has asked again the player lets
//              him go (the server's end of the Dismiss command). The game
//              leaves him at the wheel in no group. The build must get the
//              same truck again, he must be out of it, and a crew must drive
//              it. The run ends there.
//   taken      as driver, 220 m or more from the truck's place at its
//              headquarters, and once the build has asked again the player
//              orders him on along the road and, 120 m farther, out. The truck
//              is the player's there: no delivery may take it back. The run
//              ends when the build gives the truck up, or after 150 s.
//   builder    at the layout, a soldier who still has 14 m or more of the walk
//              to his place (`Join`), and the player orders him 60 m the other
//              way. Stavka's walk for him must have ended 2 s later (not
//              running, not the build's any more, he less than 3 m nearer his
//              place), and after 20 s he must have come 10 m nearer the
//              player's point. The run ends there.
modded class StavkaHqLogistics
{
  // Read-only evidence: a delivery has this truck.
  static bool StavkaClaimed(IEntity truck)
  {
    return s_Instance && truck && s_Instance.Claimed(Vehicle.Cast(truck));
  }

  // Read-only evidence: a delivery that started now would take this truck.
  static bool StavkaWouldTake(string faction, IEntity truck)
  {
    return s_Instance && truck && s_Instance.FindTruck(faction) == truck;
  }
}

class StavkaHqCrewRecruited
{
  // The squads look once a second.
  static const float SEEN_SECONDS = 3;
  // driver: the delivery has ended as a player's action by then.
  static const float DRIVER_SECONDS = 15;
  // letgo: a crew drives the truck again by then (the build asks for 60 s).
  static const float AGAIN_SECONDS = 240;
  // taken: how far the player's driver takes the truck, the time he has for
  // it, and how long the truck is watched after he got out.
  static const float TAKEN_METRES = 120;
  static const float TAKEN_SECONDS = 50;
  static const float LEFT_SECONDS = 150;
  // builder: the walk the soldier still has, when Stavka's walk has ended, and
  // when he has followed the player's order that far.
  static const float BUILDER_METRES = 14;
  static const float BUILDER_SECONDS = 2;
  static const float BUILDER_NEARER = 3;
  static const float OBEYS_SECONDS = 20;
  static const float OBEYS_METRES = 10;

  SCR_AIGroup playerGroup;
  ref array<SCR_ChimeraCharacter> taken = {};
  StavkaHqSquad crew;
  float takenAt;
  // 0 nobody recruited yet, 1 the first are, 2 the last but one is, 3 over.
  int stage;
  // Squads the seat had recruited when the first soldier was taken.
  int recruitsThen;
  // driver: how often players had ended the delivery before.
  int interruptedThen;
  // letgo: where he was recruited, when the player spoke, the last log line.
  vector tookAt;
  float wordAt, saidAt;
  // taken: the truck's first place, where the delivery was heading, where the
  // driver left the truck and when, whether a delivery had it when he was told
  // to get out, and whether Stavka took it back.
  vector homeAt, goal, leftAt;
  float outAt;
  bool claimedThen, back;
  // builder: Stavka's walk he had, his place at the layout, and how far he
  // stood from it and from the player's point.
  ref SCR_AIMoveIndividuallyBehavior walkThen;
  vector placeThen;
  float toPlaceThen, toOrderThen;

  // While logistics has the lease, once a second. True: the run ended here.
  bool Step(notnull StavkaHqLogisticsSmoke smoke, float now)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(smoke.engine);
    if (!executor || stage == 3) return false;
    if (stage == 0)
    {
      foreach (StavkaHqSquad squad : executor.squads)
      {
        if (squad.id == smoke.squadId && squad.alive >= StavkaHqSquads.SQUAD_SOLDIERS) crew = squad;
      }
      if (!crew) return false;
      int first = 1;
      if (smoke.caseName == "emptied") first = 2;
      smoke.caseTriggered = true;
      smoke.caseAt = now;
      recruitsThen = executor.recruits;
      return Taken(smoke, first, now);
    }
    if (now - takenAt < SEEN_SECONDS) return false;
    string state = crew.id + " " + crew.phase + ", lessee '" + executor.Lessee(crew.id) + "', " + crew.alive.ToString() + " alive, " + crew.recruitedAway.ToString() + " recruited away, lease ended " + smoke.leaseEnds.ToString() + " times";
    if (stage == 1)
    {
      bool kept = executor.Lessee(crew.id) == "logistics" && crew.alive == StavkaHqSquads.SQUAD_SOLDIERS - taken.Count() && crew.recruitedAway == taken.Count() && smoke.leaseEnds == 0;
      if (!smoke.CaseCheck(kept, "the " + (StavkaHqSquads.SQUAD_SOLDIERS - taken.Count()).ToString() + " soldiers a player left the crew keep its lease", state))
      {
        smoke.Finish("case " + smoke.caseName + ": the lease is gone");
        return true;
      }
      if (smoke.caseName == "emptied") return Taken(smoke, 1, now);
      stage = 3;
      return false;
    }
    smoke.caseClosed = true;
    // The build asks for a crew again, and may get this soldier: a new lease.
    smoke.CaseCheck(crew.alive == 1 && smoke.leaseEnds == 1 && smoke.leaseEndWhy == "logistics player", "the lease of a crew with one soldier left ends, as when a player takes the squad", state + " (" + smoke.leaseEndWhy + ")");
    smoke.Finish("case emptied");
    return true;
  }

  // driver, once a second while the truck is on the road. True: the run ended.
  bool DriverStep(notnull StavkaHqLogisticsSmoke smoke, notnull StavkaHqBuild build, float now)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(smoke.engine);
    if (!executor || stage == 3) return false;
    if (stage == 0)
    {
      string leg;
      IEntity vehicle;
      SCR_AIGroup group;
      AIWaypoint current;
      bool crewed, offered;
      array<AIWaypoint> held = {};
      if (!StavkaHqLogistics.Drive(smoke.engine, smoke.taskId, leg, vehicle, group, current, crewed, offered, held) || !vehicle) return false;
      if (homeAt == vector.Zero) homeAt = vehicle.GetOrigin();
      if (!crewed || StavkaHqLogisticsSmoke.Speed(vehicle) < 3) return false;
      // Within 150 m of its headquarters a truck is the side's wherever it stands.
      if (smoke.caseName == "taken" && (!current || vector.DistanceXZ(homeAt, vehicle.GetOrigin()) < 220)) return false;
      if (current) goal = current.GetOrigin();
      foreach (StavkaHqSquad squad : executor.squads)
      {
        if (squad.id == smoke.squadId) crew = squad;
      }
      Vehicle truck = Vehicle.Cast(vehicle);
      SCR_ChimeraCharacter atWheel;
      if (truck && truck.GetPilotCompartmentSlot()) atWheel = SCR_ChimeraCharacter.Cast(truck.GetPilotCompartmentSlot().GetOccupant());
      if (!crew || !atWheel) return false;
      smoke.caseTriggered = true;
      smoke.caseAt = now;
      smoke.caseTruck = vehicle;
      tookAt = vehicle.GetOrigin();
      interruptedThen = build.interrupted;
      takenAt = now;
      stage = 1;
      bool leads = StavkaGroups.AgentOf(atWheel) == crew.group.GetLeaderAgent();
      string scene = crew.id + " on " + leg + " at " + Math.Round(StavkaHqLogisticsSmoke.Speed(vehicle)).ToString() + " m/s, " + crew.alive.ToString() + " were in the squad, he led it: " + leads.ToString();
      if (smoke.CaseCheck(Recruit(atWheel), "a player recruits the soldier at the wheel of the moving truck", scene)) return false;
      smoke.Finish("case " + smoke.caseName + ": no recruitment");
      return true;
    }
    bool asked = build.interrupted > interruptedThen;
    if (!asked && !build.done && now - takenAt < DRIVER_SECONDS) return false;
    smoke.caseClosed = true;
    stage = 3;
    StavkaHqConstruction live = StavkaHqConstruction.Peek(smoke.engine);
    bool faulty = live && (live.faulted.Contains(build.siteId) || live.barred.Contains(build.siteId));
    Vehicle rides = Vehicle.Cast(smoke.caseTruck);
    bool seated = rides && rides.GetPilotCompartmentSlot() && rides.GetPilotCompartmentSlot().GetOccupant() == taken[0];
    int ended = build.interrupted - interruptedThen;
    string state = Math.Round(now - takenAt).ToString() + " s after the recruitment: players ended the delivery " + ended.ToString() + " time(s)";
    state += ", build done " + build.done.ToString() + " " + build.doneWhy + " (" + build.doneDetail + "), site faulty " + faulty.ToString();
    state += ", " + crew.id + " " + crew.phase + " with " + crew.alive.ToString() + " alive, he is at the wheel: " + seated.ToString();
    smoke.CaseCheck(asked && !build.done && !faulty, "the delivery ends at once as a player's action: the build asks for another truck and crew, and nothing counts against the site", state);
    smoke.CaseCheck(StavkaGroups.AgentOf(taken[0]).GetParentGroup() == playerGroup.GetSlave(), "the recruited driver stays the player's");
    smoke.Finish("case driver");
    return true;
  }

  // letgo and taken, once a second from the recruitment on, until the run ends.
  void Watch(notnull StavkaHqLogisticsSmoke smoke, float now)
  {
    StavkaHqBuild build = StavkaHqConstructionChecks.Build(smoke.engine, smoke.taskId);
    Vehicle truck = Vehicle.Cast(smoke.caseTruck);
    if (!build || !truck || taken.IsEmpty() || !taken[0])
    {
      End(smoke, false, "the build, the truck and the recruited driver stay");
      return;
    }
    SCR_ChimeraCharacter him = taken[0];
    AIAgent agent = StavkaGroups.AgentOf(him);
    bool grouped = agent && agent.GetParentGroup();
    bool atWheel = truck.GetPilotCompartmentSlot() && truck.GetPilotCompartmentSlot().GetOccupant() == him;
    string state = Math.Round(now - takenAt).ToString() + " s after the recruitment: he sits in a vehicle " + him.IsInVehicle().ToString() + ", at the wheel " + atWheel.ToString() + ", is in a group " + grouped.ToString();
    state += "; the truck stands " + Math.Round(vector.DistanceXZ(truck.GetOrigin(), tookAt)).ToString() + " m from where he was recruited, a delivery would take it now: " + StavkaHqLogistics.StavkaWouldTake(smoke.engine, truck).ToString();
    state += "; build done " + build.done.ToString() + " " + build.doneWhy + " (" + build.doneDetail + "), players ended its delivery " + (build.interrupted - interruptedThen).ToString() + " time(s)";
    if (stage == 1)
    {
      bool asked = build.interrupted > interruptedThen;
      if (!asked && !build.done && now - takenAt < DRIVER_SECONDS) return;
      if (!asked || build.done)
      {
        End(smoke, false, "the delivery ends as a player's action and the build asks again", state);
        return;
      }
      smoke.CaseCheck(true, "the delivery ends as a player's action and the build asks again", state);
      wordAt = now;
      stage = 2;
      if (smoke.caseName == "taken")
      {
        Order(StavkaHqConstruction.MOVE_WAYPOINT, goal, 15);
        return;
      }
      Dismiss(him);
      agent = StavkaGroups.AgentOf(him);
      if (smoke.CaseCheck(agent && !agent.GetParentGroup() && atWheel, "the player lets him go: the game leaves him at the wheel, in no group")) return;
      smoke.caseClosed = true;
      smoke.Finish("case " + smoke.caseName + ": not let go");
      return;
    }
    if (smoke.caseName == "taken")
    {
      Left(smoke, build, truck, him, now, state);
      return;
    }
    string leg;
    IEntity vehicle;
    SCR_AIGroup group;
    AIWaypoint current;
    bool crewed, offered;
    array<AIWaypoint> held = {};
    bool drives = !build.done && StavkaHqLogistics.Drive(smoke.engine, smoke.taskId, leg, vehicle, group, current, crewed, offered, held) && vehicle == truck && crewed && StavkaHqLogisticsSmoke.Speed(truck) >= 3;
    if (!drives && !build.done && now - wordAt <= AGAIN_SECONDS)
    {
      if (now - saidAt < 10) return;
      saidAt = now;
      Print("[StavkaHqLogisticsSmoke] case " + smoke.caseName + ": " + state + ".", LogLevel.NORMAL);
      return;
    }
    smoke.caseClosed = true;
    smoke.CaseCheck(drives, "the truck whose driver the player let go is taken again and a crew drives it", state);
    smoke.CaseCheck(drives && !him.IsInVehicle(), "the soldier no group has is out of the truck its new crew drives", state);
    smoke.Finish("case " + smoke.caseName);
  }

  // builder, once a second while the crew is at the layout. True: the case
  // has the run.
  bool Builder(notnull StavkaHqLogisticsSmoke smoke, StavkaHqBuild build, float now)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(smoke.engine);
    if (stage == 0)
    {
      if (!executor || !build || !build.crew) return false;
      SCR_ChimeraCharacter pick;
      foreach (IEntity walker, SCR_AIMoveIndividuallyBehavior walk : build.walks)
      {
        SCR_ChimeraCharacter body = SCR_ChimeraCharacter.Cast(walker);
        if (!body || !walk || StavkaGroups.AgentOf(body) == build.lead) continue;
        if (walk.GetActionState() == EAIActionState.COMPLETED || walk.GetActionState() == EAIActionState.FAILED) continue;
        if (vector.DistanceXZ(body.GetOrigin(), build.places.Get(walker)) < BUILDER_METRES) continue;
        pick = body;
        walkThen = walk;
      }
      foreach (StavkaHqSquad squad : executor.squads)
      {
        if (squad.id == smoke.squadId) crew = squad;
      }
      if (!pick || !crew) return false;
      placeThen = build.places.Get(pick);
      toPlaceThen = vector.DistanceXZ(pick.GetOrigin(), placeThen);
      vector away = vector.Direction(placeThen, pick.GetOrigin());
      away[1] = 0;
      goal = pick.GetOrigin() + away.Normalized() * 60;
      goal[1] = GetGame().GetWorld().GetSurfaceY(goal[0], goal[2]);
      toOrderThen = vector.DistanceXZ(pick.GetOrigin(), goal);
      smoke.caseTriggered = true;
      smoke.caseAt = now;
      takenAt = now;
      stage = 1;
      string scene = Math.Round(toPlaceThen).ToString() + " m before his place at the layout, Stavka's walk for him " + typename.EnumToString(EAIActionState, walkThen.GetActionState());
      if (!smoke.CaseCheck(Recruit(pick), "a player recruits a soldier of the crew on his walk to the layout", scene))
      {
        smoke.caseClosed = true;
        smoke.Finish("case builder: no recruitment");
        return true;
      }
      Order(StavkaHqConstruction.MOVE_WAYPOINT, goal, 5);
      return true;
    }
    if (!build || taken.IsEmpty() || !taken[0])
    {
      End(smoke, false, "the build and the recruited soldier stay");
      return true;
    }
    SCR_ChimeraCharacter him = taken[0];
    float toPlace = vector.DistanceXZ(him.GetOrigin(), placeThen);
    float toOrder = vector.DistanceXZ(him.GetOrigin(), goal);
    string state = Math.Round(now - takenAt).ToString() + " s after the recruitment: Stavka's walk for him " + typename.EnumToString(EAIActionState, walkThen.GetActionState()) + ", the build still holds it: " + build.walks.Contains(him).ToString();
    state += "; to his place " + Math.Round(toPlaceThen).ToString() + " -> " + Math.Round(toPlace).ToString() + " m, to the player's point " + Math.Round(toOrderThen).ToString() + " -> " + Math.Round(toOrder).ToString() + " m";
    if (stage == 1)
    {
      if (now - takenAt < BUILDER_SECONDS) return true;
      stage = 2;
      // The game shows a walk that was failed and taken off as EVALUATED.
      bool ended = !build.walks.Contains(him) && walkThen.GetActionState() != EAIActionState.RUNNING && toPlaceThen - toPlace < BUILDER_NEARER;
      smoke.CaseCheck(ended, "Stavka's walk for a soldier a player recruited ends within " + BUILDER_SECONDS.ToString() + " s: he comes no nearer to his place", state);
      return true;
    }
    if (now - takenAt < OBEYS_SECONDS) return true;
    smoke.caseClosed = true;
    smoke.CaseCheck(toOrderThen - toOrder >= OBEYS_METRES, "he follows the player's order", state);
    smoke.Finish("case builder");
    return true;
  }

  // taken, after the player's order to drive on.
  protected void Left(notnull StavkaHqLogisticsSmoke smoke, notnull StavkaHqBuild build, notnull Vehicle truck, notnull SCR_ChimeraCharacter him, float now, string state)
  {
    if (stage == 2)
    {
      if (vector.DistanceXZ(truck.GetOrigin(), tookAt) > TAKEN_METRES)
      {
        claimedThen = StavkaHqLogistics.StavkaClaimed(truck);
        Order(StavkaHqConstruction.GET_OUT_WAYPOINT, truck.GetOrigin(), 10);
        wordAt = now;
        stage = 4;
        Print("[StavkaHqLogisticsSmoke] case taken: the player tells him to get out, a delivery has the truck: " + claimedThen.ToString() + "; " + state + ".", LogLevel.NORMAL);
        return;
      }
      if (!build.done && now - wordAt <= TAKEN_SECONDS) return;
      End(smoke, false, "the player's driver takes the truck away on the player's order", state);
      return;
    }
    if (stage == 4)
    {
      if (him.IsInVehicle() && !build.done && now - wordAt <= TAKEN_SECONDS) return;
      outAt = now;
      leftAt = truck.GetOrigin();
      stage = 5;
      if (!smoke.CaseCheck(!him.IsInVehicle() && !build.done, "the player's driver gets out where the player told him, while the build still asks for a truck", state))
      {
        smoke.caseClosed = true;
        smoke.Finish("case taken: not out in time");
      }
      return;
    }
    int aboard;
    array<BaseCompartmentSlot> slots = {};
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(truck.FindComponent(BaseCompartmentManagerComponent));
    if (compartments) compartments.GetCompartments(slots);
    foreach (BaseCompartmentSlot slot : slots) if (slot.GetOccupant()) aboard++;
    bool would = StavkaHqLogistics.StavkaWouldTake(smoke.engine, truck);
    bool claimed = !claimedThen && StavkaHqLogistics.StavkaClaimed(truck);
    float moved = vector.DistanceXZ(truck.GetOrigin(), leftAt);
    if (would || claimed || aboard > 0 || moved > 5) back = true;
    string seen = "; " + Math.Round(now - outAt).ToString() + " s after he got out: a delivery took it " + claimed.ToString() + ", " + aboard.ToString() + " aboard, moved " + Math.Round(moved).ToString() + " m";
    if (!back && !build.done && now - outAt <= LEFT_SECONDS)
    {
      if (now - saidAt < 10) return;
      saidAt = now;
      Print("[StavkaHqLogisticsSmoke] case taken: " + state + seen + ".", LogLevel.NORMAL);
      return;
    }
    End(smoke, !back, "the truck a player's driver took away and left is the player's: no delivery takes it back", state + seen);
  }

  // The player's order to his soldiers, in place of the one before.
  protected void Order(ResourceName prefab, vector position, float radius)
  {
    SCR_AIGroup slave = playerGroup.GetSlave();
    array<AIWaypoint> orders = {};
    slave.GetWaypoints(orders);
    foreach (AIWaypoint one : orders) slave.RemoveWaypoint(one);
    AIWaypoint order = StavkaHqConstruction.Waypoint(prefab, position, radius);
    if (order) slave.AddWaypoint(order);
  }

  protected void End(notnull StavkaHqLogisticsSmoke smoke, bool passed, string label, string detail = "")
  {
    smoke.caseClosed = true;
    smoke.CaseCheck(passed, label, detail);
    smoke.Finish("case " + smoke.caseName);
  }

  // The player lets the soldier go, as his Dismiss command ends on the server
  // (SCR_PlayerControllerGroupComponent.RemoveAiFromSlaveGroup).
  protected void Dismiss(SCR_ChimeraCharacter soldier)
  {
    SCR_AIGroup slave = playerGroup.GetSlave();
    if (slave.GetAgentsCount() == 1) slave.Deactivate();
    slave.RemoveAgentFromControlledEntity(soldier);
    SCR_GroupsManagerComponent.GetInstance().AskRemoveAiMemberFromGroup(RplComponent.Cast(slave.FindComponent(RplComponent)).Id(), soldier.GetRplComponent().Id());
  }

  // The run of `recruited` built its base.
  void Built(notnull StavkaHqLogisticsSmoke smoke)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(smoke.engine);
    if (!executor || stage != 3) return;
    smoke.caseClosed = true;
    smoke.CaseCheck(executor.recruits == recruitsThen && smoke.leaseEnds == 0, "the crew built the base: no other squad was recruited and its lease never ended", (executor.recruits - recruitsThen).ToString() + " squads recruited since, lease ended " + smoke.leaseEnds.ToString() + " times, " + crew.alive.ToString() + " alive");
    array<AIWaypoint> orders = {};
    playerGroup.GetSlave().GetWaypoints(orders);
    smoke.CaseCheck(StavkaGroups.AgentOf(taken[0]).GetParentGroup() == playerGroup.GetSlave() && orders.IsEmpty(), "the recruited soldier stays the player's and gets no order from Stavka", orders.Count().ToString() + " waypoints");
  }

  protected bool Taken(notnull StavkaHqLogisticsSmoke smoke, int count, float now)
  {
    takenAt = now;
    stage++;
    if (smoke.CaseCheck(Take(count), "a player recruits " + count.ToString() + " of the crew's soldiers", crew.id + ", " + taken.Count().ToString() + " recruited in all, " + crew.alive.ToString() + " were in the squad")) return false;
    smoke.Finish("case " + smoke.caseName + ": no recruitment");
    return true;
  }

  // `count` soldiers who are not the leader go to the player's group.
  protected bool Take(int count)
  {
    int wanted = taken.Count() + count;
    foreach (IEntity member : crew.members)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(member);
      if (taken.Count() >= wanted || !soldier || StavkaGroups.AgentOf(soldier) == crew.group.GetLeaderAgent()) continue;
      Recruit(soldier);
    }
    return taken.Count() == wanted;
  }

  // One soldier goes to the player's group, where he stands or sits.
  protected bool Recruit(SCR_ChimeraCharacter soldier)
  {
    SCR_GroupsManagerComponent groups = SCR_GroupsManagerComponent.GetInstance();
    if (!groups || !soldier.IsRecruitable()) return false;
    if (!playerGroup)
    {
      playerGroup = groups.CreateNewPlayableGroup(crew.group.GetFaction());
      if (!playerGroup || !playerGroup.GetSlave()) return false;
      playerGroup.AddPlayer(StavkaSmoke.STAND_IN_PLAYER);
      if (!playerGroup.GetSlave().IsAIActivated()) playerGroup.GetSlave().ActivateAI();
    }
    SCR_AIGroup slave = playerGroup.GetSlave();
    slave.AddAgentFromControlledEntity(soldier);
    groups.AskAddAiMemberToGroup(RplComponent.Cast(slave.FindComponent(RplComponent)).Id(), soldier.GetRplComponent().Id());
    if (StavkaGroups.AgentOf(soldier).GetParentGroup() != slave) return false;
    taken.Insert(soldier);
    return true;
  }
}
