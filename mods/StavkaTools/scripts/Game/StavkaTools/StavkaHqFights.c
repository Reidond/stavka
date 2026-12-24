// Makes one squad fight, for the limits run: what the game's perception and threat
// system would say of it.
modded class StavkaHqSquads
{
  static string s_StavkaFights;

  override bool Excused(StavkaHqSquad squad)
  {
    return (!s_StavkaFights.IsEmpty() && squad.id == s_StavkaFights) || super.Excused(squad);
  }
}
