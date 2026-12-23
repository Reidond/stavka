// Where a side that lost its engineer truck gets another: at a vehicle depot of
// a base it holds, as a player of the lowest rank would. The game's depot
// (SCR_CatalogEntitySpawnerComponent) serves players only: GetRequestState
// refuses any other requester. So its other gates and its sale (PerformSpawn)
// are followed here: the truck is in the depot's own list for the side, the
// lowest rank may have it, the depot charges supplies and has them, and a
// parking slot of the truck's size is free. The price is taken from that base,
// and what its players need stays there (StavkaHqSquads.SupplyReserve). Its
// players must be able to respawn there: a crew comes no other way, and from the
// headquarters it would walk for half an hour.
class StavkaHqDepot
{
  SCR_CatalogEntitySpawnerComponent spawner;
  SCR_EntityCatalogEntry entry;
  SCR_EntitySpawnerSlotComponent slot;
  SCR_CampaignMilitaryBaseComponent base;
  int price;

  // The nearest depot to `target` that would sell the faction one now, or null.
  // `owed` of the supplies of `payer` are already promised elsewhere. `barred`
  // are the bases whose depot a bought truck could not leave.
  static StavkaHqDepot Find(string faction, vector target, SCR_CampaignMilitaryBaseComponent payer, float owed, notnull array<SCR_CampaignMilitaryBaseComponent> barred, out string why)
  {
    why = "no base it holds sells one";
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign || !campaign.GetBaseManager()) return null;
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    StavkaHqDepot best;
    float nearest = float.MAX;
    foreach (SCR_CampaignMilitaryBaseComponent held : bases)
    {
      if (!held || !held.IsInitialized() || !held.GetFaction() || held.GetFaction().GetFactionKey() != faction) continue;
      StavkaHqDepot depot = At(held, SCR_EServicePointType.HEAVY_VEHICLE_DEPOT);
      if (!depot) depot = At(held, SCR_EServicePointType.LIGHT_VEHICLE_DEPOT);
      if (!depot) continue;
      if (barred.Contains(held)) { why = "the last one got stuck at the depot of " + StavkaHqSquads.BaseLabel(held); continue; }
      if (!held.GetSpawnPoint() || held.GetSpawnPoint().GetFactionKey() != faction) { why = "nobody can respawn at " + StavkaHqSquads.BaseLabel(held) + " now"; continue; }
      float spare = held.GetSupplies() - StavkaHqSquads.SupplyReserve(held);
      if (held == payer) spare -= owed;
      string name = StavkaHqSquads.BaseLabel(held);
      if (spare < depot.price || depot.spawner.StavkaSupplies() < depot.price) { why = name + " cannot spare the " + depot.price.ToString() + " supplies it costs"; continue; }
      if (!depot.slot) { why = "no free parking place at the depot of " + name; continue; }
      float distance = vector.DistanceXZ(held.GetOwner().GetOrigin(), target);
      if (distance >= nearest) continue;
      nearest = distance;
      best = depot;
    }
    if (best) why = "";
    return best;
  }

  protected static StavkaHqDepot At(SCR_CampaignMilitaryBaseComponent held, SCR_EServicePointType type)
  {
    SCR_ServicePointComponent service = held.GetServiceByType(type);
    if (!service) return null;
    IEntity composition = service.GetOwner();
    if (composition && composition.GetRootParent()) composition = composition.GetRootParent();
    StavkaHqDepot depot = new StavkaHqDepot();
    if (!depot.Seller(composition) || depot.spawner.GetFaction() != held.GetFaction() || !depot.spawner.IsSuppliesConsumptionEnabled()) return null;
    SCR_EntityCatalogSpawnerData data = SCR_EntityCatalogSpawnerData.Cast(depot.entry.GetEntityDataOfType(SCR_EntityCatalogSpawnerData));
    if (!data || (!data.HasRequiredRank(SCR_ECharacterRank.PRIVATE) && !SCR_GameModeCampaign.GetInstance().CanRequestVehicleWithoutRank())) return null;
    depot.base = held;
    depot.price = data.GetSupplyCost();
    depot.slot = depot.spawner.GetFreeSlot(data);
    return depot;
  }

  // The depot in that composition whose list for the side has an engineer truck:
  // the one kind of vehicle that founds a base.
  protected bool Seller(IEntity root, int depth = 0)
  {
    if (!root || depth > 4) return false;
    spawner = SCR_CatalogEntitySpawnerComponent.Cast(root.FindComponent(SCR_CatalogEntitySpawnerComponent));
    if (spawner)
    {
      for (int i = 0; i < 256; i++)
      {
        entry = spawner.GetEntryAtIndex(i);
        if (!entry) break;
        if (entry.HasEditableEntityLabel(EEditableEntityLabel.TRAIT_MANAGEMENT_BASE)) return true;
      }
    }
    IEntity child = root.GetChildren();
    while (child)
    {
      if (Seller(child, depth + 1)) return true;
      child = child.GetSibling();
    }
    return false;
  }

  Vehicle Buy()
  {
    return Vehicle.Cast(spawner.StavkaSell(entry, slot));
  }
}

modded class SCR_CatalogEntitySpawnerComponent
{
  // GetSpawnerResourceValue as it is now: the game counts what is in reach of a
  // depot only while a player uses it, and 0 before.
  float StavkaSupplies()
  {
    if (!m_ResourceComponent) return 0;
    SCR_ResourceConsumer consumer = m_ResourceComponent.GetConsumer(EResourceGeneratorID.DEFAULT, EResourceType.SUPPLIES);
    if (!consumer) return 0;
    if (!IsProxy()) GetGame().GetResourceGrid().UpdateInteractor(consumer);
    return consumer.GetAggregatedResourceValue();
  }

  // PerformSpawn without the player it is for: no notice, and the truck is
  // nobody's.
  IEntity StavkaSell(notnull SCR_EntityCatalogEntry entry, notnull SCR_EntitySpawnerSlotComponent slot)
  {
    SCR_EntityCatalogSpawnerData data = SCR_EntityCatalogSpawnerData.Cast(entry.GetEntityDataOfType(SCR_EntityCatalogSpawnerData));
    if (IsProxy() || !data || slot.IsOccupied()) return null;
    IEntity vehicle = SpawnEntity(data.GetRandomDefaultOrVariantPrefab(), slot.GetOwner());
    if (!vehicle) return null;
    AddSpawnerSupplies(-data.GetSupplyCost());
    if (m_OnEntitySpawned) m_OnEntitySpawned.Invoke(vehicle, null, SCR_Faction.Cast(GetFaction()), this);
    CarControllerComponent car = CarControllerComponent.Cast(vehicle.FindComponent(CarControllerComponent));
    if (car) car.SetPersistentHandBrake(true);
    Physics physics = vehicle.GetPhysics();
    if (physics) physics.SetVelocity("0 -0.1 0");
    slot.MoveCharactersFromSlot();
    ClearKnownSlots();
    return vehicle;
  }
}
