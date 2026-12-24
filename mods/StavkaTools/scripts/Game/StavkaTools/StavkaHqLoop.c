// FORCED, for case loop of the logistics run (StavkaHqLogisticsSmoke.c): the
// game's STUCK is recorded for the current drive order the way the product's
// own handler records it, and the crew is put out as the game does it then
// (StavkaHqReboard.PutOut). The run does that at two places 80 m apart in
// turn, moving the truck between them, as a back-off by a road does whose way
// on leads back into the place the truck jammed at.
modded class StavkaHqLogistics
{
  static bool StavkaStuck(string faction, string taskId)
  {
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return false;
    delivery.putOut = delivery.orders;
    return true;
  }

  // Read-only evidence: the jam's tries, and how often the game put the crew
  // out by the product's own count.
  static bool StavkaJam(string faction, string taskId, out int tries, out int outs)
  {
    tries = -1;
    outs = -1;
    if (!s_Instance) return false;
    StavkaHqDelivery delivery = s_Instance.m_Deliveries.Get(Key(faction, taskId));
    if (!delivery) return false;
    tries = delivery.jam.tries;
    outs = delivery.jam.outs;
    return true;
  }
}
