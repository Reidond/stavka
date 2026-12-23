// The side players may join (profile key `player_faction`, StavkaConfig.c): all
// players on one side, against Stavka on the other. Without the key nothing
// here runs.
//
// It is the game's own player limit of a faction, set to 0: the server then
// refuses every request to join it, and the deploy screen does not offer it
// (SCR_Faction.IsAvailableForPlayer). SCR_Faction.SetIsPlayable is not used: Conflict's
// faction manager ignores it (m_bCanChangeFactionsPlayable 0), and where it
// does work, a side that is not playable takes no base, gets no task and
// cannot win.
class StavkaPlayers
{
  // The only side players may join; empty while Stavka closes none.
  protected static string s_sOpen;
  // The closed factions and the limits they had, for the end of the bridge.
  protected static ref map<string, int> s_Closed = new map<string, int>();
  protected static bool s_bSubscribed;

  // Once per world, after every bridge has started (SCR_BaseGameMode below).
  // Only a side whose commander seat a bridge holds is closed.
  static void StartWorld()
  {
    s_sOpen = "";
    s_Closed.Clear();
    array<string> engines = {"US", "USSR"};
    foreach (string engine : engines)
    {
      StavkaHq seat = StavkaHq.ForFaction(engine);
      if (!seat || seat.config.playerFaction.IsEmpty() || seat.config.playerFaction == engine) continue;
      Close(seat.config.playerFaction, engine);
      return;
    }
  }

  // Every other faction a player could join is closed, FIA too: its fighters
  // would be a third side.
  protected static void Close(string open, string stavka)
  {
    SCR_FactionManager factions = SCR_FactionManager.Cast(GetGame().GetFactionManager());
    if (!factions) return;
    if (factions.CanChangeFactionsPlayable())
    {
      Print("[Stavka] Players: player_faction is not used in this scenario, where a side without players takes no base; players may join every side.", LogLevel.ERROR);
      return;
    }
    array<Faction> all = {};
    factions.GetFactionsList(all);
    foreach (Faction one : all)
    {
      SCR_Faction faction = SCR_Faction.Cast(one);
      if (!faction || !faction.IsPlayable() || faction.GetFactionKey() == open) continue;
      s_Closed.Set(faction.GetFactionKey(), faction.GetPlayerLimit());
      factions.StavkaLimitPlayers(faction.GetFactionKey(), 0);
    }
    s_sOpen = open;
    if (!s_bSubscribed)
    {
      s_bSubscribed = true;
      StavkaHq.GetOnReleased().Insert(OnReleased);
    }
    Print("[Stavka] Players: they may join " + open + " only (player_faction); " + stavka + " is Stavka's, and " + Names() + " are closed to players.", LogLevel.NORMAL);
  }

  protected static string Names()
  {
    string names;
    foreach (string key, int limit : s_Closed)
    {
      if (!names.IsEmpty()) names += ", ";
      names += key;
    }
    return names;
  }

  // A bridge that ended for good left the closed side without Stavka: this is
  // the stock game, with every side open. A seat that is only lent (no grant,
  // no answer) is not released.
  protected static void OnReleased(string engineFaction, string why)
  {
    if (s_sOpen.IsEmpty() || engineFaction == s_sOpen) return;
    SCR_FactionManager factions = SCR_FactionManager.Cast(GetGame().GetFactionManager());
    if (factions)
    {
      foreach (string key, int limit : s_Closed) factions.StavkaLimitPlayers(key, limit);
    }
    Print("[Stavka] Players: they may join " + Names() + " again (" + why + ").", LogLevel.NORMAL);
    s_sOpen = "";
    s_Closed.Clear();
  }
}

modded class SCR_FactionManager
{
  // The game sends a limit to a player who joins later (RplSave). Its call for
  // the players who are here already exists, and nothing in the game uses it.
  void StavkaLimitPlayers(FactionKey key, int limit)
  {
    RPC_UpdatePlayerLimit(key, limit);
    Rpc(RPC_UpdatePlayerLimit, key, limit);
  }
}

modded class SCR_BaseGameMode
{
  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (!Replication.IsServer()) return;
    // Next frame, when every bridge has its seat, whatever order the modded
    // classes run in.
    GetGame().GetCallqueue().CallLater(StavkaPlayers.StartWorld, 0, false);
  }
}
