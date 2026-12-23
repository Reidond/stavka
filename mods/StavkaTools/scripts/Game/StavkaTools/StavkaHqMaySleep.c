// For the runs that switch a squad's AI off to see what Stavka does with it. The
// seat's own switch (StavkaHqSquads.StayAwake) would have the squad awake again
// within a second.
modded class StavkaHqSquads
{
  bool m_bStavkaMaySleep;

  override void StayAwake(bool ours)
  {
    super.StayAwake(ours && !m_bStavkaMaySleep);
  }

  // Lets go of every squad at once, so call it before the AI is switched off.
  void StavkaMaySleep(bool may)
  {
    m_bStavkaMaySleep = may;
    StayAwake(true);
  }
}
