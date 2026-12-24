// For the logistics run (StavkaHqLogisticsSmoke.c), the cases `recruited` and
// `emptied`: a player recruits soldiers out of the crew that is on its way to
// the truck. No client is connected: the player is an id no client holds, and
// the group, its slave group and the calls are those a client's Recruit command
// ends in on the server (as in StavkaHqLimitsSmoke.c).
//   recruited  one soldier. The three left must keep their lease, drive the
//              truck and build the base, and no other squad be recruited.
//   emptied    two soldiers: the two left must keep their lease. Then a third:
//              that lease must end (`player`). The run ends there.
class StavkaHqCrewRecruited
{
  // The squads look once a second.
  static const float SEEN_SECONDS = 3;

  SCR_AIGroup playerGroup;
  ref array<SCR_ChimeraCharacter> taken = {};
  StavkaHqSquad crew;
  float takenAt;
  // 0 nobody recruited yet, 1 the first are, 2 the last but one is, 3 over.
  int stage;
  // Squads the seat had recruited when the first soldier was taken.
  int recruitsThen;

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
    SCR_GroupsManagerComponent groups = SCR_GroupsManagerComponent.GetInstance();
    if (!groups) return false;
    if (!playerGroup)
    {
      playerGroup = groups.CreateNewPlayableGroup(crew.group.GetFaction());
      if (!playerGroup || !playerGroup.GetSlave()) return false;
      playerGroup.AddPlayer(StavkaSmoke.STAND_IN_PLAYER);
      if (!playerGroup.GetSlave().IsAIActivated()) playerGroup.GetSlave().ActivateAI();
    }
    SCR_AIGroup slave = playerGroup.GetSlave();
    int wanted = taken.Count() + count;
    foreach (IEntity member : crew.members)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(member);
      if (taken.Count() >= wanted || !soldier || !soldier.IsRecruitable() || StavkaGroups.AgentOf(soldier) == crew.group.GetLeaderAgent()) continue;
      slave.AddAgentFromControlledEntity(soldier);
      groups.AskAddAiMemberToGroup(RplComponent.Cast(slave.FindComponent(RplComponent)).Id(), soldier.GetRplComponent().Id());
      if (StavkaGroups.AgentOf(soldier).GetParentGroup() == slave) taken.Insert(soldier);
    }
    return taken.Count() == wanted;
  }
}
