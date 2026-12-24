// For the logistics run (StavkaHqLogisticsSmoke.c): an engineer truck that
// changed places with another starting vehicle, looked at 10 s later. Both must
// stand where the other one stood, as level as it did there, on the ground,
// undamaged, with nothing within half a metre, and not counted down by the
// game's clean-up.
class StavkaHqBerthSeen
{
  Vehicle vehicle;
  vector at;
  // Metres of its origin above the ground, degrees off level, 0 to 1.
  float height;
  float tilt;
  float health;

  void StavkaHqBerthSeen(notnull Vehicle seen)
  {
    vehicle = seen;
    at = seen.GetOrigin();
    height = Height(seen);
    tilt = Tilt(seen);
    health = Health(seen);
  }

  static float Height(notnull Vehicle seen)
  {
    vector origin = seen.GetOrigin();
    return origin[1] - seen.GetWorld().GetSurfaceY(origin[0], origin[2]);
  }

  static float Tilt(notnull Vehicle seen)
  {
    return Math.Acos(Math.Clamp(seen.GetTransformAxis(1)[1], -1, 1)) * Math.RAD2DEG;
  }

  static float Health(notnull Vehicle seen)
  {
    SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(seen.FindComponent(SCR_DamageManagerComponent));
    if (!damage) return -1;
    return damage.GetHealthScaled();
  }
}

modded class StavkaHqLogistics
{
  // The product's own test for the truck it turns, half a metre to spare.
  static bool StavkaClear(notnull Vehicle vehicle)
  {
    vector at[4];
    vehicle.GetTransform(at);
    return Fits(vehicle, at);
  }
}

class StavkaHqBerthCheck
{
  static const float LOOK_AFTER = 10;

  protected ref array<ref StavkaHqBerthSeen> m_Seen = {};
  protected float m_SwappedAt = -1;
  protected int m_iFirst;
  protected int m_iSecond;
  protected int m_iChanges;

  // How often two starting vehicles were seen in each other's places.
  int Changes()
  {
    return m_iChanges;
  }

  // Once, before Stavka has control and moves anything.
  void Remember(notnull array<IEntity> starters)
  {
    foreach (IEntity starter : starters)
    {
      Vehicle vehicle = Vehicle.Cast(starter);
      if (vehicle) m_Seen.Insert(new StavkaHqBerthSeen(vehicle));
    }
  }

  void Update(notnull StavkaHqLogisticsSmoke smoke, float now)
  {
    if (m_SwappedAt < 0)
    {
      foreach (int i, StavkaHqBerthSeen first : m_Seen)
      {
        for (int j = i + 1; j < m_Seen.Count(); j++)
        {
          if (!Stands(first.vehicle, m_Seen[j].at) || !Stands(m_Seen[j].vehicle, first.at)) continue;
          m_SwappedAt = now;
          m_iChanges++;
          m_iFirst = i;
          m_iSecond = j;
          return;
        }
      }
      return;
    }
    if (now - m_SwappedAt < LOOK_AFTER) return;
    Look(smoke, m_Seen[m_iFirst], m_Seen[m_iSecond]);
    Look(smoke, m_Seen[m_iSecond], m_Seen[m_iFirst]);
    m_Seen.Clear();
    m_SwappedAt = -1;
  }

  protected static bool Stands(Vehicle vehicle, vector at)
  {
    return vehicle && vector.DistanceXZ(vehicle.GetOrigin(), at) <= 1;
  }

  protected void Look(StavkaHqLogisticsSmoke smoke, StavkaHqBerthSeen mine, StavkaHqBerthSeen there)
  {
    Vehicle vehicle = mine.vehicle;
    if (!smoke.Check(vehicle != null, smoke.engine + ": a vehicle that changed places is still there")) return;
    float height = StavkaHqBerthSeen.Height(vehicle);
    float tilt = StavkaHqBerthSeen.Tilt(vehicle);
    float health = StavkaHqBerthSeen.Health(vehicle);
    bool clear = StavkaHqLogistics.StavkaClear(vehicle);
    bool counted = StavkaHqLogisticsSmoke.CountedDown(vehicle);
    string name = FilePath.StripPath(vehicle.GetPrefabData().GetPrefabName());
    string detail = string.Format("%1 m from its middle, %2 degrees off level (the other %3), %4 m above the ground (before %5), health %6 (before %7), clear %8, counted down %9", vector.DistanceXZ(vehicle.GetOrigin(), there.at), tilt, there.tilt, height, mine.height, health, mine.health, clear, counted);
    bool still = Stands(vehicle, there.at) && Math.AbsFloat(tilt - there.tilt) <= 3 && Math.AbsFloat(height - mine.height) <= 0.3;
    smoke.Check(still && health >= mine.health && clear && !counted, smoke.engine + ": " + name + " stands whole and clear in the place it changed to, as level as the other did", detail);
    Print("[StavkaHqLogisticsSmoke] changed places: " + name + " at " + vehicle.GetOrigin().ToString() + ": " + detail + ".", LogLevel.NORMAL);
  }
}
