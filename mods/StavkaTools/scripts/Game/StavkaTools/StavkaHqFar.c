// FORCED, for case far of the logistics run (StavkaHqLogisticsSmoke.c): the
// squad leased for the first delivery stands at the building site, about 900 m
// from its truck, before it gets its first order. In a match that is a squad
// recruited at another base than the one the truck stands at.
modded class StavkaHqLogistics
{
  static const float FAR_SPAWN_SECONDS = 20;
  static bool s_StavkaFar;
  // By faction: metres from the truck once placed, and the drive orders after.
  static ref map<string, int> s_StavkaPlaced = new map<string, int>();
  static ref map<string, int> s_StavkaDrives = new map<string, int>();

  override protected void Step(StavkaHqDelivery delivery)
  {
    if (s_StavkaFar && delivery.stage == "crew" && delivery.group && delivery.truck && !s_StavkaPlaced.Contains(delivery.faction))
    {
      // Everybody at once: a recruited squad spawns over some seconds.
      if (AliveMembers(delivery.group) < 4 && StavkaHqSquads.Now() - delivery.leasedAt < FAR_SPAWN_SECONDS) return;
      array<AIAgent> agents = {};
      delivery.group.GetAgents(agents);
      foreach (int index, AIAgent agent : agents)
      {
        BaseGameEntity member = BaseGameEntity.Cast(agent.GetControlledEntity());
        if (!member) continue;
        vector transform[4];
        member.GetWorldTransform(transform);
        vector ground = delivery.placePos + Vector(3 * index, 0, 0);
        ground[1] = GetGame().GetWorld().GetSurfaceY(ground[0], ground[2]) + 0.2;
        transform[3] = ground;
        member.Teleport(transform);
      }
      s_StavkaPlaced.Set(delivery.faction, Math.Round(vector.Distance(delivery.placePos, delivery.truck.GetOrigin())));
      Print("[StavkaHqLogisticsSmoke] case far: FORCED: the squad of " + delivery.faction + " (" + agents.Count().ToString() + " soldiers) stands " + s_StavkaPlaced.Get(delivery.faction).ToString() + " m from its truck.", LogLevel.WARNING);
      return;
    }
    super.Step(delivery);
  }

  override protected void DriveTo(StavkaHqDelivery delivery, string stage, vector goal, float radius, bool exact = false)
  {
    super.DriveTo(delivery, stage, goal, radius, exact);
    if (s_StavkaPlaced.Contains(delivery.faction) && delivery.stage == stage) s_StavkaDrives.Set(delivery.faction, delivery.retries + 1);
  }
}
