// The stock HQ Commander header's game flags on a server started without it,
// opt-in at launch with `-stavkaHqStockFlags 1`.
//
// A dedicated server can start the stock scenario only by world
// (`-server worlds/MP/CTI_Campaign_HQC_Eden.ent`) once a local addon is
// loaded: `-config` refuses unpublished addons. Without the mission header
// the game sets no game flags (ArmaReforgerScripted.OnMissionSet sets them
// from SCR_MissionHeader.m_eDefaultGameFlags), so the ambient patrols
// (SCR_AmbientPatrolSystem, EGameFlags.SpawnAI) and ambient vehicles
// (SCR_AmbientVehicleSystem, EGameFlags.SpawnVehicles) never run, unlike the
// stock scenario. With the parameter, on that world and only when no mission
// header was loaded, this file reads the stock header
// (Missions/23_Campaign_HQC_Everon.conf) and adds its SpawnAI and
// SpawnVehicles bits to the current flags, keeping every other bit. It
// injects no observers and changes nothing else. It then logs, side by side,
// the stock header's other gameplay values and what the running game mode
// has, so a difference is visible, not assumed away.
class StavkaHqStockHeader
{
  // GetWorldFile names the base game's file by its filesystem:
  // `$ArmaReforger:worlds/MP/CTI_Campaign_HQC_Eden.ent`.
  static const string WORLD = "$ArmaReforger:worlds/MP/CTI_Campaign_HQC_Eden.ent";
  static const ResourceName HEADER = "{0220741028718E7F}Missions/23_Campaign_HQC_Everon.conf";

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaHqStockFlags", value) && value == "1";
  }

  static string Line(string text)
  {
    return "[Stavka] Stock header: " + text;
  }

  static SCR_MissionHeaderCampaign Stock()
  {
    Resource resource = BaseContainerTools.LoadContainer(HEADER);
    if (!resource || !resource.IsValid()) return null;
    return SCR_MissionHeaderCampaign.Cast(BaseContainerTools.CreateInstanceFromContainer(resource.GetResource().ToBaseContainer()));
  }

  static void Apply()
  {
    string world = GetGame().GetWorldFile();
    if (GetGame().GetMissionHeader())
    {
      PrintFormat("%1", Line("a mission header is loaded; its own flags stand (" + GetGame().GetGameFlags().ToString() + "). Nothing changed."), level: LogLevel.NORMAL);
      return;
    }
    if (world != WORLD)
    {
      PrintFormat("%1", Line("the world is " + world + ", not the stock HQ Commander Everon world; nothing changed."), level: LogLevel.WARNING);
      return;
    }
    SCR_MissionHeaderCampaign stock = Stock();
    if (!stock)
    {
      PrintFormat("%1", Line("the stock header " + HEADER + " did not load; nothing changed."), level: LogLevel.ERROR);
      return;
    }
    EGameFlags before = GetGame().GetGameFlags();
    EGameFlags mirrored = stock.m_eDefaultGameFlags & (EGameFlags.SpawnAI | EGameFlags.SpawnVehicles);
    EGameFlags after = before | mirrored;
    GetGame().SetGameFlags(after, false);
    PrintFormat("%1", Line("game flags " + before.ToString() + " -> " + GetGame().GetGameFlags().ToString() + " (the stock header's m_eDefaultGameFlags " + stock.m_eDefaultGameFlags.ToString()
      + "; SpawnAI " + GetGame().AreGameFlagsSet(EGameFlags.SpawnAI).ToString() + ", SpawnVehicles " + GetGame().AreGameFlagsSet(EGameFlags.SpawnVehicles).ToString() + "). No observer is added."), level: LogLevel.NORMAL);
    Compare(stock);
  }

  // The stock header's gameplay values next to the running game mode's.
  // A header value of -1 means the header leaves the game mode's own.
  static void Compare(SCR_MissionHeaderCampaign stock)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    if (!campaign) return;
    int differences;
    differences += Pair("victory timer (s)", stock.m_fVictoryTimeout, campaign.GetVictoryTimer(), stock.m_fVictoryTimeout == -1);
    differences += Pair("control points to win", stock.m_iControlPointsCap, campaign.GetControlPointTreshold(), stock.m_iControlPointsCap == -1);
    differences += Pair("minimum base supplies", stock.m_iMinimumBaseSupplies, campaign.GetMinStartingSupplies(), stock.m_iMinimumBaseSupplies == -1);
    differences += Pair("maximum base supplies", stock.m_iMaximumBaseSupplies, campaign.GetMaxStartingSupplies(), stock.m_iMaximumBaseSupplies == -1);
    differences += PairBool("commander role", stock.m_bCommanderRoleEnabled, campaign.GetCommanderRoleEnabled());
    differences += PairBool("establishing bases", stock.m_bEstablishingBasesEnabled, campaign.GetEstablishingBasesEnabled());
    differences += PairBool("supply regeneration", stock.m_bSuppliesAutoRegenerationEnabled, campaign.GetSuppliesAutoRegenerationEnabled());
    differences += PairBool("random caches", stock.m_bSpawnRandomCaches, campaign.GetSpawnRandomCaches());
    differences += Pair("contesting characters", stock.m_iContestingCharactersNeeded, campaign.GetCharactersNeededContesting(), false);
    differences += PairBool("INDFOR spawns on bases", stock.m_bINDFORCanSpawnOnBases, campaign.GetINDFORCanSpawnOnBases());
    differences += PairBool("INDFOR spawns on distant bases", stock.m_bINDFORCanSpawnOnDistantBases, campaign.GetINDFORCanSpawnOnDistantBases());
    PrintFormat("%1", Line(differences.ToString() + " gameplay values differ from the stock header (above). Not compared here: random spawn points, starting rank, custom base list, time of day and weather, which the game mode does not expose."), level: LogLevel.NORMAL);
  }

  static int PairBool(string label, bool stock, bool running)
  {
    string verdict = "same";
    int differs;
    if (stock != running) { verdict = "DIFFERS"; differs = 1; }
    PrintFormat("%1", Line(label + ": header " + stock.ToString() + ", running " + running.ToString() + ", " + verdict + "."), level: LogLevel.NORMAL);
    return differs;
  }

  static int Pair(string label, float stock, float running, bool headerLeavesIt)
  {
    string verdict = "same";
    int differs;
    if (headerLeavesIt) verdict = "the header leaves the game mode's value";
    else if (Math.AbsFloat(stock - running) > 0.001) { verdict = "DIFFERS"; differs = 1; }
    PrintFormat("%1", Line(label + ": header " + stock.ToString() + ", running " + running.ToString() + ", " + verdict + "."), level: LogLevel.NORMAL);
    return differs;
  }
}

modded class SCR_BaseGameMode
{
  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (Replication.IsServer() && StavkaHqStockHeader.Requested()) StavkaHqStockHeader.Apply();
  }
}
