// FORCED, for case stays of the logistics run (StavkaHqLogisticsSmoke.c): of
// s_StavkaCrew, the first soldier told to get out of a vehicle hangs in it.
// Each get-out of his is the game's own action with a tree that never ends
// (the idle one), so he sits there as one in about thirty did by himself.
modded class SCR_AIGetOutVehicle
{
  static SCR_AIGroup s_StavkaCrew;
  static IEntity s_StavkaStays;

  void SCR_AIGetOutVehicle(SCR_AIUtilityComponent utility, SCR_AIActivityBase groupActivity, IEntity vehicleEntity, float delay_s = 0, float priority = PRIORITY_BEHAVIOR_GET_OUT_VEHICLE, float priorityLevel = PRIORITY_LEVEL_NORMAL)
  {
    if (!s_StavkaCrew || !utility || !utility.m_OwnerEntity) return;
    AIAgent agent = utility.GetAIAgent();
    if (!agent || agent.GetParentGroup() != s_StavkaCrew) return;
    if (!s_StavkaStays) s_StavkaStays = utility.m_OwnerEntity;
    if (s_StavkaStays != utility.m_OwnerEntity) return;
    m_sBehaviorTree = "AI/BehaviorTrees/Chimera/Soldier/Idle.bt";
    Print("[StavkaHqLogisticsSmoke] case stays: FORCED: this soldier's get-out never ends by itself.", LogLevel.WARNING);
  }
}
