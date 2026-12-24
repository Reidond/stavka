// FORCED, for cases income and gift of the logistics run (StavkaHqLogisticsSmoke.c):
// the engineer truck is short of the price from the start, so its first
// delivery loads at its headquarters, and while that load is open supplies
// arrive there: the game's own regular package (income), or GIFT supplies that
// nobody accounts for (gift).
modded class StavkaHqLogistics
{
  static const float SHORT_BOX = 300;
  static const int SHORT_BASE = 200;
  static const int GIFT = 200;
  // "", "income" or "gift".
  static string s_StavkaBrings = "";
  // The factions whose load got them.
  static ref array<string> s_StavkaBrought = {};

  static void StavkaShorten(SCR_CampaignMilitaryBaseComponent home, string name)
  {
    array<IEntity> vehicles = {};
    home.StavkaStartingVehicles(vehicles);
    foreach (IEntity vehicle : vehicles)
    {
      if (StavkaHqConstruction.Supplies(vehicle) <= SHORT_BOX) continue;
      SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(vehicle);
      SCR_ResourceComponent.FindResourceComponent(provider.GetOwner()).GetContainer(EResourceType.SUPPLIES).SetResourceValue(SHORT_BOX);
    }
    home.AddSupplies(-SHORT_BASE);
    Print(string.Format("[StavkaHqLogisticsSmoke] case %1: FORCED: the trucks of %2 hold at most %3, its headquarters %4.", name, home.GetFaction().GetFactionKey(), SHORT_BOX, home.GetSupplies()), LogLevel.WARNING);
  }

  override protected void Load(StavkaHqDelivery delivery)
  {
    super.Load(delivery);
    if (s_StavkaBrings.IsEmpty() || !delivery.loadOpen || s_StavkaBrought.Contains(delivery.faction)) return;
    s_StavkaBrought.Insert(delivery.faction);
    float before = delivery.loadBase.GetSupplies();
    if (s_StavkaBrings == "income") delivery.loadBase.StavkaPackageNow();
    else delivery.loadBase.AddSupplies(GIFT);
    Print(string.Format("[StavkaHqLogisticsSmoke] case %1: FORCED: during the load of %2 its base went %3 -> %4.", s_StavkaBrings, delivery.taskId, before, delivery.loadBase.GetSupplies()), LogLevel.WARNING);
  }
}
