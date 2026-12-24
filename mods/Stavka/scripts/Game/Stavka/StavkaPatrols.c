// How many soldiers the game's ambient patrols may have in the world at once
// while Stavka plays a match. Part of the opposition: on with it, off with the
// profile's `opposition: false`.
//
// The game has no number of its own for them. SCR_AIGroup.LifecycleTick asks
// for the soldiers of every patrol near a player once a second, and the engine
// lets them in until 128 AI soldiers are active, whatever tier they are. On
// Everon players at two places wake enough FIA for all 128; then no seat
// recruits, no player hires, and a frame no longer keeps up
// (docs/release/server.md, "The 128 AI soldiers").
//
// So a patrol with nobody in the world gets its soldiers only while the patrols
// stay within the number. One that is held asks again a second later, by the
// game's own tick, for as long as a player is near, and comes when others are
// dead or gone. A patrol that has soldiers in the world is never touched. No
// patrol goes before another: every one that asks has a player in its spawn
// distance, and the game does not say how near.
modded class SCR_AmbientPatrolSystem
{
  // Two seats' squads are 64 (StavkaHqSquads.SEAT_SHARE). With 48 for the
  // patrols, 16 of the 128 stay for the soldiers players hire and for the
  // defenders of the bases they build.
  static const int STAVKA_SOLDIERS = 48;
  // A patrol that may come has this long to get its soldiers from the game's
  // spawn queue; until then it counts in full.
  static const float STAVKA_COMING_SECONDS = 30;

  // The bridges that hold the patrols: one for each seat.
  protected int m_iStavkaHolds;
  // How many soldiers may still come before the next count.
  protected int m_iStavkaRoom;
  protected float m_fStavkaCountAt;

  bool StavkaHolds()
  {
    return m_iStavkaHolds > 0;
  }

  void StavkaHold(bool on)
  {
    if (on) m_iStavkaHolds++;
    else m_iStavkaHolds--;
    if (on && m_iStavkaHolds == 1) Print("[Stavka] Opposition: the game's ambient patrols are held to " + STAVKA_SOLDIERS.ToString() + " soldiers at a time.", LogLevel.NORMAL);
    if (!on && m_iStavkaHolds == 0) Print("[Stavka] Opposition: the game's ambient patrols are not held back any more.", LogLevel.NORMAL);
  }

  // The patrols' soldiers in the world or about to be, and how many patrols
  // near a player are held.
  int StavkaSoldiers(out int held)
  {
    held = 0;
    int soldiers;
    float now = StavkaHqSquads.Now();
    foreach (SCR_AmbientPatrolSpawnPointComponent point : m_aPatrols)
    {
      if (!point) continue;
      SCR_AIGroup patrol = point.GetSpawnedGroup();
      if (!patrol) continue;
      if (now < patrol.m_fStavkaComesUntil) soldiers += Math.Max(patrol.GetAgentsCount(), patrol.StavkaSize());
      else soldiers += patrol.GetAgentsCount();
      if (now < patrol.m_fStavkaHeldUntil) held++;
    }
    return soldiers;
  }

  // Whether this patrol, with nobody in the world, may get its soldiers now.
  bool StavkaLetIn(notnull SCR_AIGroup patrol)
  {
    float now = StavkaHqSquads.Now();
    if (now >= m_fStavkaCountAt)
    {
      int held;
      m_iStavkaRoom = STAVKA_SOLDIERS - StavkaSoldiers(held);
      m_fStavkaCountAt = now + 1;
    }
    int size = patrol.StavkaSize();
    if (size > m_iStavkaRoom)
    {
      // It asks every second while a player is near.
      patrol.m_fStavkaHeldUntil = now + 2;
      return false;
    }
    m_iStavkaRoom -= size;
    patrol.m_fStavkaHeldUntil = 0;
    patrol.m_fStavkaComesUntil = now + STAVKA_COMING_SECONDS;
    return true;
  }
}

modded class SCR_AmbientPatrolSpawnPointComponent
{
  // The one place where the game ties a group to a patrol's spawn point, new or
  // from a save, before it asks for the group's soldiers.
  override void SetspawnedGroup(SCR_AIGroup group)
  {
    super.SetspawnedGroup(group);
    if (group) group.m_StavkaPatrols = SCR_AmbientPatrolSystem.GetInstance();
  }

  // Asked only when a base changes hands: the game retires the base's patrols
  // that are not in the world, so that none appears there later. It takes a
  // group that never had soldiers for one that is.
  override bool IsGroupActiveAndNotDormant()
  {
    return super.IsGroupActiveAndNotDormant() && !m_Group.StavkaHeld();
  }
}

// Every group in the game is an SCR_AIGroup; all but the ambient patrols stop at
// the first test of StavkaHeld.
modded class SCR_AIGroup
{
  // Set on ambient patrols only.
  SCR_AmbientPatrolSystem m_StavkaPatrols;
  float m_fStavkaComesUntil;
  float m_fStavkaHeldUntil;

  // The soldiers this patrol comes with: its slots without those who died.
  int StavkaSize()
  {
    if (!m_aUnitPrefabSlots) return 0;
    return m_aUnitPrefabSlots.Count() - GetDormantDeadCount();
  }

  bool StavkaHeld()
  {
    return m_StavkaPatrols && m_StavkaPatrols.StavkaHolds() && GetAgentsCount() == 0 && StavkaHqSquads.Now() >= m_fStavkaComesUntil;
  }

  override void RequestSpawn(int slotsWanted = -1, float observerRange = 0)
  {
    if (StavkaHeld() && !m_StavkaPatrols.StavkaLetIn(this)) return;
    super.RequestSpawn(slotsWanted, observerRange);
  }

  // The engine also fills groups nobody asked for: it looks for one that is not
  // complete and adds a soldier, twice a second. A held patrol has nothing to
  // fill, so it does not take the turn of another group either.
  override bool IsExpandComplete()
  {
    return StavkaHeld() || super.IsExpandComplete();
  }

  // For a request that was still in the queue when the patrol's time ran out.
  override bool ExpandOneMember()
  {
    return !StavkaHeld() && super.ExpandOneMember();
  }
}
