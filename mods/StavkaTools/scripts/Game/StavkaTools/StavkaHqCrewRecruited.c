// For the logistics run (StavkaHqLogisticsSmoke.c), the cases `recruited`,
// `emptied` and `driver`: a player recruits soldiers out of the crew that is on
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
class StavkaHqCrewRecruited
{
  // The squads look once a second.
  static const float SEEN_SECONDS = 3;
  // driver: the delivery has ended as a player's action by then.
  static const float DRIVER_SECONDS = 15;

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
      if (!StavkaHqLogistics.Drive(smoke.engine, smoke.taskId, leg, vehicle, group, current, crewed, offered, held) || !crewed || StavkaHqLogisticsSmoke.Speed(vehicle) < 3) return false;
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
      interruptedThen = build.interrupted;
      takenAt = now;
      stage = 1;
      bool leads = StavkaGroups.AgentOf(atWheel) == crew.group.GetLeaderAgent();
      string scene = crew.id + " on " + leg + " at " + Math.Round(StavkaHqLogisticsSmoke.Speed(vehicle)).ToString() + " m/s, " + crew.alive.ToString() + " were in the squad, he led it: " + leads.ToString();
      if (smoke.CaseCheck(Recruit(atWheel), "a player recruits the soldier at the wheel of the moving truck", scene)) return false;
      smoke.Finish("case driver: no recruitment");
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
