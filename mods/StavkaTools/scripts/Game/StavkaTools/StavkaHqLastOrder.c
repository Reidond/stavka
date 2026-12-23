// Counts, for the runs in which Stavka loses the seat, the one order a squad may
// get afterwards: out of the vehicle it sits in.
modded class StavkaHqSquads
{
  int m_iStavkaLastOrders;

  override bool Give(StavkaHqSquad squad, ResourceName prefab, vector position, float radius)
  {
    if (!super.Give(squad, prefab, position, radius)) return false;
    if (suspended && prefab == WP_GET_OUT) m_iStavkaLastOrders++;
    return true;
  }

  // Whether the only waypoint Stavka has on the squad is that order.
  static bool StavkaLastOrder(StavkaHqSquad squad)
  {
    return squad.phase == "suspended" && squad.waypoint && squad.waypoint.GetPrefabData() && squad.waypoint.GetPrefabData().GetPrefabName() == WP_GET_OUT;
  }
}
