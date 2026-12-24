// FORCED, for case reboard of the logistics run (StavkaHqLogisticsSmoke.c):
// the engineer truck is short of the price (StavkaShorten, as for case
// income), so its first delivery loads at its headquarters, and the crew is
// put out of the truck once on the leg to the load and once more on the leg to
// the site.
modded class StavkaHqLogistics
{
  // Read-only evidence: how often this delivery has sent its crew to board
  // again on the leg it is on (-1: no such delivery).
  static int StavkaReboards(string faction, string taskId)
  {
    if (!s_Instance) return -1;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return -1;
    return delivery.reboards;
  }
}

class StavkaHqReboard
{
  // The whole crew gets out the way the game orders it out of a truck whose
  // drive failed (SCR_AIProcessFailedMovementResult), and the driver at once,
  // so that the truck has nobody at the wheel from the next second on.
  static void PutOut(notnull SCR_AIGroup group, notnull IEntity truck)
  {
    SCR_AIGroupUtilityComponent utility = SCR_AIGroupUtilityComponent.Cast(group.FindComponent(SCR_AIGroupUtilityComponent));
    if (utility)
    {
      SCR_AIGetOutActivity getOut = new SCR_AIGetOutActivity(utility, null, truck, priority: SCR_AIActionBase.PRIORITY_BEHAVIOR_GET_OUT_VEHICLE_HIGH_PRIORITY, priorityLevel: SCR_AIActionBase.PRIORITY_LEVEL_PLAYER);
      utility.AddAction(getOut);
    }
    Vehicle vehicle = Vehicle.Cast(truck);
    if (!vehicle || !vehicle.GetPilotCompartmentSlot()) return;
    ChimeraCharacter driver = ChimeraCharacter.Cast(vehicle.GetPilotCompartmentSlot().GetOccupant());
    if (driver && driver.GetCompartmentAccessComponent()) driver.GetCompartmentAccessComponent().GetOutVehicle(EGetOutType.TELEPORT, -1, ECloseDoorAfterActions.INVALID, false);
  }
}
