// A run from an unsafe area that never ends, as the game's own does now and
// then: the game's behaviour with a tree in which the soldier stands still.
// The runs give it to a soldier to see that Stavka ends it.
class StavkaHungRun : SCR_AIMoveFromUnsafeAreaBehavior
{
  void StavkaHungRun(SCR_AIUtilityComponent utility, SCR_AIActivityBase groupActivity, vector dangerPos, IEntity dangerEntity, float distance)
  {
    m_sBehaviorTree = "AI/BehaviorTrees/Chimera/Soldier/Idle.bt";
  }

  static bool Begin(AIAgent agent)
  {
    SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
    if (!utility) return false;
    utility.AddAction(new StavkaHungRun(utility, null, agent.GetControlledEntity().GetOrigin(), null, -5));
    return true;
  }

  static bool In(AIAgent agent)
  {
    SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
    return utility && StavkaHungRun.Cast(utility.GetCurrentAction()) != null;
  }
}
