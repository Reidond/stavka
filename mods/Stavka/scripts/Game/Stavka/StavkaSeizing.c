// Conflict decides who takes a base in SCR_CampaignSeizingComponent
// (scripts/Game/GameMode/Components/SCR_CampaignSeizingComponent.c, on top of
// SCR_SeizingComponent.c). The base prefabs set two attributes on it:
// ConflictBase_Base.et and ConflictMilitaryBase.et set
// m_bIgnoreNonPlayableAttackers (a faction that players cannot join never
// seizes), and ConflictMilitaryBase.et also sets m_bCapturingRequiresPlayer:
// a faction counts as an attacker only while a player-controlled character of
// it stands in the capture area. A squad of AI alone is then never the
// prevailing faction, the timer never starts and the owner never changes.
//
// The commander's squads are AI, so on the authority that runs the bridge the
// player requirement is lifted, and nothing else: radius, timer, radio
// coverage, the contest rule and the ownership change are the engine's own.
// The switch is off unless the bridge (or its smoke runner) turns it on in
// this game process, so a server that only has the addon loaded keeps vanilla
// Conflict.
modded class SCR_CampaignSeizingComponent
{
  static bool s_bStavkaAISeizing;

  //------------------------------------------------------------------------------------------------
  override protected void EvaluatePrevailingFaction()
  {
    if (s_bStavkaAISeizing && m_bCapturingRequiresPlayer) m_bCapturingRequiresPlayer = false;
    super.EvaluatePrevailingFaction();
  }

  //------------------------------------------------------------------------------------------------
  bool StavkaRequiresPlayer()
  {
    return m_bCapturingRequiresPlayer;
  }

  //------------------------------------------------------------------------------------------------
  // The share of the engine's seizing timer that has run, and the faction it
  // runs for; 0 and no faction when no capture is running. Never 1: the
  // capture is over only when the engine has changed the owner.
  float StavkaProgress(out string factionKey)
  {
    factionKey = "";
    if (!m_PrevailingFaction || m_fSeizingStartTimestamp == 0 || m_fSeizingEndTimestamp == 0) return 0;
    float total = m_fSeizingEndTimestamp.DiffMilliseconds(m_fSeizingStartTimestamp);
    if (total <= 0) return 0;
    ChimeraWorld world = GetOwner().GetWorld();
    factionKey = m_PrevailingFaction.GetFactionKey();
    return Math.Clamp(world.GetServerTimestamp().DiffMilliseconds(m_fSeizingStartTimestamp) / total, 0, 0.99);
  }

  //------------------------------------------------------------------------------------------------
  // What the engine holds for this base, for the server log. No player data.
  string StavkaDescribe()
  {
    string prevailing = "none";
    if (m_PrevailingFaction) prevailing = m_PrevailingFaction.GetFactionKey();
    string text = "radius=" + m_iRadius.ToString() + " requires_player=" + m_bCapturingRequiresPlayer.ToString();
    text += " ignore_non_playable_attackers=" + m_bIgnoreNonPlayableAttackers.ToString();
    text += " seizing_time=" + m_fMinimumSeizingTime.ToString() + ".." + m_fMaximumSeizingTime.ToString();
    text += " max_characters=" + m_iMaximumSeizingCharacters.ToString();
    text += " capture_state=" + m_eCaptureState.ToString() + " prevailing=" + prevailing;
    text += " seizing_characters=" + m_iSeizingCharacters.ToString() + " factions_present=" + m_iContestingFactionsCount.ToString();
    text += " registered=" + (m_Base != null).ToString();
    return text;
  }
}

// The engine completes a group's waypoint itself when a move on foot fails
// (scripts/Game/AI/ScriptedNodes/Groups/SCR_AIProcessFailedMovementResult.c)
// and tells the group's utility component why first. The bridge keeps that
// reason for the server log; nothing about the move is changed.
modded class SCR_AIGroupUtilityComponent
{
  int m_iStavkaMoveError = -1;

  //------------------------------------------------------------------------------------------------
  override void OnMoveFailed(int moveResult, IEntity vehicleUsed, bool isWaypointRelated, vector moveLocation)
  {
    m_iStavkaMoveError = moveResult;
    super.OnMoveFailed(moveResult, vehicleUsed, isWaypointRelated, moveLocation);
  }
}
