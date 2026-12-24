// FORCED, for case stays of the logistics run (StavkaHqLogisticsSmoke.c): of
// s_StavkaCrew, the first soldier told to get out of a vehicle hangs in it.
// Each get-out of his is the game's own action with a tree that never ends
// (the idle one), so he sits there as one in about thirty did by himself.
// For case hangs of the handback run (StavkaHqHandbackSmoke.c) only the first
// s_StavkaHangs of his get-outs are such: the next one is the game's own.
modded class SCR_AIGetOutVehicle
{
  static SCR_AIGroup s_StavkaCrew;
  static IEntity s_StavkaStays;
  // How many of his get-outs hang from now on; below zero, every one.
  static int s_StavkaHangs = -1;
  static string s_StavkaLabel = "[StavkaHqLogisticsSmoke] case stays";

  void SCR_AIGetOutVehicle(SCR_AIUtilityComponent utility, SCR_AIActivityBase groupActivity, IEntity vehicleEntity, float delay_s = 0, float priority = PRIORITY_BEHAVIOR_GET_OUT_VEHICLE, float priorityLevel = PRIORITY_LEVEL_NORMAL)
  {
    if (!s_StavkaCrew || !utility || !utility.m_OwnerEntity) return;
    AIAgent agent = utility.GetAIAgent();
    if (!agent || agent.GetParentGroup() != s_StavkaCrew) return;
    if (!s_StavkaStays) s_StavkaStays = utility.m_OwnerEntity;
    if (s_StavkaStays != utility.m_OwnerEntity || s_StavkaHangs == 0) return;
    if (s_StavkaHangs > 0) s_StavkaHangs--;
    m_sBehaviorTree = "AI/BehaviorTrees/Chimera/Soldier/Idle.bt";
    Print(s_StavkaLabel + ": FORCED: this soldier's get-out never ends by itself.", LogLevel.WARNING);
  }
}
