// Construction's assertions for the one integrated HQ construction smoke
// (run by the logistics layer's smoke, `-stavkaSmoke 1`, behind
// StavkaFixtureTransport). Each check reads only what the game and
// StavkaHqConstruction hold and returns "" when it holds, otherwise what
// failed. Nothing here changes the game: no supplies, tasks, entities or
// orders are made or moved.
class StavkaHqConstructionChecks
{
  // Without a negotiated hq_construction the bridge never asks the provider:
  // construction holds no state for the faction at all.
  static string NotAsked(string engineFaction)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (live && (!live.builds.IsEmpty() || !live.listed.IsEmpty())) return "construction has " + live.builds.Count().ToString() + " build(s) and " + live.listed.Count().ToString() + " listed site(s) without negotiation";
    return "";
  }

  // The Seize tasks of a faction now (cold start: an Establish option must
  // appear with none).
  static int SeizeTasks(string engineFaction)
  {
    array<SCR_Task> tasks = {};
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return -1;
    system.GetTasks(tasks);
    int count;
    foreach (SCR_Task task : tasks)
    {
      if (!task || !StavkaHqConstruction.Live(task)) continue;
      if (!task.GetPrefabData() || task.GetPrefabData().GetPrefabName() != StavkaHq.SEIZE_PREFAB) continue;
      if (task.GetOwnerFactionKeys() && task.GetOwnerFactionKeys().Contains(engineFaction)) count++;
    }
    return count;
  }

  // Every listed site is one the game would accept now, at most four, each
  // toward a control point the faction does not hold.
  static string OptionsLegal(string engineFaction)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "no construction state";
    if (live.listed.IsEmpty()) return "no option listed";
    if (live.listed.Count() > StavkaHqConstruction.MAX_OPTIONS) return "more than " + StavkaHqConstruction.MAX_OPTIONS.ToString() + " options";
    foreach (StavkaHqSite site : live.listed)
    {
      string refusal = live.SiteRefusal(site.position);
      if (!refusal.IsEmpty()) return site.id + " refused by the game now: " + refusal;
      refusal = live.OrderRefusal(site.order);
      if (!refusal.IsEmpty()) return site.id + " could not be ordered by a commander now: " + refusal;
      if (live.listed.Count() > 1 && site.targetId.IsEmpty()) return site.id + " names no target";
    }
    return "";
  }

  // No listed site is one placement would refuse as obstructed, or lies
  // beside a point the game found no way to for the truck.
  static string OptionsClear(string engineFaction)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "no construction state";
    if (live.listed.IsEmpty()) return "no option listed";
    foreach (StavkaHqSite site : live.listed)
    {
      if (live.Obstructed(site.position)) return site.id + " is obstructed";
      if (live.NoWay(site.position)) return site.id + " lies beside a point with no way for the truck";
    }
    return "";
  }

  // The task is the game's own Establish task for the faction, live.
  static string StockTask(string engineFaction, string taskId)
  {
    SCR_EstablishBaseTaskEntity task = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
    if (!task) return "no SCR_EstablishBaseTaskEntity " + taskId;
    if (!StavkaHqConstruction.Live(task)) return taskId + " is not live";
    if (!task.GetOwnerFactionKeys() || !task.GetOwnerFactionKeys().Contains(engineFaction)) return taskId + " is not " + engineFaction + "'s";
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live || !live.Record(taskId)) return "construction has no build for " + taskId;
    return "";
  }

  // A refused Transfer: one cancel, nothing placed or charged, no lease kept,
  // no waypoint of construction's left. The return counts come from the
  // squads layer's evidence: exactly one by the source, none by construction.
  static string FailedTransfer(string engineFaction, string taskId, int sourceReturns, int constructionReturns)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (!build.done) return taskId + " still open";
    if (build.placeAttempted) return taskId + " attempted a placement";
    if (build.charges != 0 || Math.AbsFloat(build.charged) > 0.001) return taskId + " was charged " + build.charged.ToString();
    if (build.leaseHeld || !build.squadId.IsEmpty()) return taskId + " holds a lease";
    if (!build.waypoints.IsEmpty()) return taskId + " left waypoints";
    if (sourceReturns != 1 || constructionReturns != 0) return "returns: source " + sourceReturns.ToString() + ", construction " + constructionReturns.ToString() + " (want 1, 0)";
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (task && StavkaHqConstruction.Live(task)) return taskId + " still live in the game";
    return "";
  }

  // No build value before the game's charge was verified.
  static string NoWorkBeforePaid(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (build.payment == "paid") return "";
    if (build.actions != 0) return taskId + " has " + build.actions.ToString() + " build action(s) unpaid";
    SCR_CampaignBuildingLayoutComponent layout = StavkaHqConstruction.Layout(build.composition);
    if (layout && layout.GetCurrentBuildValue() > 0) return taskId + " layout has value " + layout.GetCurrentBuildValue().ToString() + " unpaid";
    return "";
  }

  // The game's own budget hook took exactly the catalog price for this
  // composition, from the truck's pool.
  static string Paid(string engineFaction, string taskId, int catalog)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (build.invalid) return taskId + " marked the run invalid";
    if (build.payment != "paid") return taskId + " payment " + build.payment;
    if (build.suppliesRequired != catalog) return "catalog " + build.suppliesRequired.ToString() + ", want " + catalog.ToString();
    if (Math.AbsFloat(build.charged - catalog) > 0.5) return "charged " + build.charged.ToString();
    if (build.rootMismatch || (build.chargedRoot && build.chargedRoot != build.composition)) return "charge on another entity";
    return "";
  }

  // The layout's build value now (for no progress with nobody present).
  static float BuildValue(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return -1;
    SCR_CampaignBuildingLayoutComponent layout = StavkaHqConstruction.Layout(build.composition);
    if (!layout) return -1;
    return layout.GetCurrentBuildValue();
  }

  static int Contributors(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return -1;
    return build.contributors;
  }

  // The game made a base from this HQ: a new base of the faction near the
  // HQ point, with the game's relay range and two-way HQ traffic. Says
  // nothing about the task; see TaskCompleted. With `hears` it is enough that
  // it hears the HQ, as the game asks before it lets a base be ordered.
  static string BaseBuilt(string engineFaction, string taskId, bool hears = false)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (build.payment != "paid" || build.invalid) return taskId + " not validly paid";
    SCR_CampaignMilitaryBaseComponent base = build.madeBase;
    if (!base) return taskId + " has no base the game made";
    if (base.GetRadioRange() <= 1) return "base radio range " + base.GetRadioRange().ToString();
    SCR_CampaignFaction own = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(engineFaction));
    if (hears && own && base.IsHQRadioTrafficPossible(own)) return "";
    if (!own || !base.IsHQRadioTrafficPossible(own, SCR_ERadioCoverageStatus.BOTH_WAYS)) return "base has no two-way HQ radio";
    return "";
  }

  // The game's Establish task took the layout as its HQ (its own handler).
  static string HqRecorded(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (!build.hqRecorded) return taskId + " never held the layout as its HQ";
    return "";
  }

  // The terminal state the game itself set on this exact task, as observed
  // on SCR_Task's state event before the deletion: "COMPLETED", "FAILED",
  // "CANCELLED", or "unobserved" (never proof of completion).
  static string TaskOutcome(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build || build.endState == -1) return "unobserved";
    return typename.EnumToString(SCR_ETaskState, build.endState);
  }

  // Completion proof: COMPLETED observed. FAILED or CANCELLED fail; no
  // observed state is "task completion unproven", whatever the base shows.
  static string TaskCompleted(string engineFaction, string taskId)
  {
    string outcome = TaskOutcome(engineFaction, taskId);
    if (outcome == "COMPLETED") return "";
    if (outcome == "unobserved") return taskId + " task completion unproven";
    return taskId + " ended " + outcome + " by the game";
  }

  // The whole claim: the game made the base and completed the task.
  static string Built(string engineFaction, string taskId)
  {
    string why = BaseBuilt(engineFaction, taskId);
    if (why != "") return why;
    why = HqRecorded(engineFaction, taskId);
    if (why != "") return why;
    return TaskCompleted(engineFaction, taskId);
  }

  // How construction finished with the task ("" while open): Finish's
  // reason, e.g. placed_built, base_unconfirmed, cancelled, unserviceable.
  static string Outcome(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build || !build.done) return "";
    return build.doneWhy;
  }

  // The no-progress bound fired: given up once with no real progress for
  // STALL_SECONDS of control, the lease returned, only construction's own
  // waypoints gone, a placed and paid layout left in place.
  static string StoppedNoProgress(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (!build.done) return taskId + " still open";
    if (build.doneWhy != "unserviceable" || !build.doneDetail.StartsWith("no_progress_")) return taskId + " ended " + build.doneWhy + " (" + build.doneDetail + "), not on the no-progress bound";
    if (build.noProgressFor < StavkaHqConstruction.STALL_SECONDS) return "stopped after " + build.noProgressFor.ToString() + " s without progress";
    if (build.leaseHeld) return taskId + " still holds its lease";
    if (!build.waypoints.IsEmpty()) return taskId + " left waypoints";
    if (build.placeAttempted && build.payment == "paid" && !build.composition) return taskId + " paid layout gone";
    return "";
  }

  // Every credited build action was within the live build context's
  // radius (true 3D distance), by an able, on-foot, non-fleeing member of
  // the leased crew (the loop credits no one else); the per-action log
  // lines carry each distance.
  static string ActionsInReach(string engineFaction, string taskId)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (build.actions <= 0) return taskId + " has no credited action";
    if (build.contextRadius <= 0 || build.contextRadius > StavkaHqConstruction.STOCK_CONTEXT_RADIUS + StavkaHqConstruction.CONTEXT_TOLERANCE) return "context radius " + build.contextRadius.ToString();
    if (build.actionsBeyond > 0) return build.actionsBeyond.ToString() + " action(s) beyond the context radius";
    if (build.maxActionDistance < 0 || build.maxActionDistance > build.contextRadius) return "max action distance " + build.maxActionDistance.ToString() + " of " + build.contextRadius.ToString();
    if (!build.workPosLive) return taskId + " work spot never validated against the live context";
    return "";
  }

  // A player took the role mid-build: Stavka stopped, the lease returned, its
  // own waypoints gone, the layout (if placed) left where it is.
  static string Takeover(string engineFaction, string taskId)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "no construction state";
    if (!live.stopped || live.stopReason != "player") return "not stopped for a player (" + live.stopReason + ")";
    StavkaHqBuild build = live.Record(taskId);
    if (!build) return "no build " + taskId;
    if (!build.done) return taskId + " still open";
    if (build.leaseHeld) return taskId + " still holds its lease";
    if (!build.waypoints.IsEmpty()) return taskId + " left waypoints";
    if (build.placeAttempted && build.payment == "paid" && !build.composition) return taskId + " layout gone";
    return "";
  }

  // A Stavka Establish task the game still holds is reported every tick,
  // with its target when known; once Stavka stopped on it, read-only (no
  // group, no worker, stage idle).
  static string Reported(string engineFaction, string taskId)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "no construction state";
    StavkaHqBuild build = live.Record(taskId);
    if (!build) return "no build " + taskId;
    array<string> tasks = {};
    live.Tasks(tasks);
    foreach (string json : tasks)
    {
      if (!json.Contains("\"task_id\":\"" + taskId + "\"")) continue;
      if (json.Length() > 1024) return taskId + " task over 1024 bytes";
      if (!build.targetId.IsEmpty() && !json.Contains("\"target_id\":\"" + build.targetId + "\"")) return taskId + " reported without its target";
      if (build.done && !json.Contains("\"groups\":0,\"members_alive\":0,\"stage\":\"idle\"")) return taskId + " stopped but not read-only";
      return "";
    }
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    if (task && StavkaHqConstruction.Live(task)) return taskId + " is live in the game but not reported";
    return "";
  }

  // The activity this provider hands the bridge for a task, as sent.
  static string ActivityJson(string engineFaction, string taskId)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "";
    array<string> tasks = {};
    live.Tasks(tasks);
    foreach (string json : tasks)
    {
      if (!json.Contains("\"task_id\":\"" + taskId + "\"")) continue;
      int at = json.IndexOf("\"activity\":");
      if (at < 0) return "";
      return json.Substring(at + 11, json.Length() - at - 12);
    }
    return "";
  }

  // The transmitted activity carries these values (vehicles < 0: absent;
  // stage empty: not checked). Use it while the source drives or loads
  // (groups 1, members > 0, "moving", vehicles 1), while building, and after
  // a paid build lost its truck (crew and stage kept, no vehicles).
  static string ActivityIs(string engineFaction, string taskId, int groups, int membersAlive, string stage, int vehicles)
  {
    string json = ActivityJson(engineFaction, taskId);
    if (json.IsEmpty()) return taskId + " sends no activity";
    if (json.Length() > 256) return taskId + " activity over 256 bytes";
    string head = "{\"groups\":" + groups.ToString() + ",\"members_alive\":" + membersAlive.ToString();
    if (!json.StartsWith(head)) return taskId + " activity " + json + ", want " + head + "...";
    if (!stage.IsEmpty() && !json.Contains("\"stage\":\"" + stage + "\"")) return taskId + " activity " + json + ", want stage " + stage;
    if (vehicles < 0 && json.Contains("\"vehicles\"")) return taskId + " activity " + json + " reports vehicles";
    if (vehicles >= 0 && !json.Contains("\"vehicles\":" + vehicles.ToString())) return taskId + " activity " + json + ", want vehicles " + vehicles.ToString();
    // And the words the side's players read of it on the map.
    string says = StavkaHqReport.Truck(StavkaHqConstruction.Peek(engineFaction));
    if (stage == "moving" && !says.StartsWith("Truck: on its way to build a base toward ")) return taskId + " is told to the players as \"" + says + "\"";
    if (stage == "building" && !says.StartsWith("Truck: building a base toward ")) return taskId + " is told to the players as \"" + says + "\"";
    return "";
  }

  // While a Stavka Establish task lives, no second one is offered or made.
  static string NoSecondEstablish(string engineFaction)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return "";
    int alive;
    foreach (StavkaHqBuild build : live.builds)
    {
      if (StavkaHqConstruction.Live(SCR_TaskSystem.GetTaskFromTaskID(build.taskId, false))) alive++;
    }
    if (alive > 1) return alive.ToString() + " Stavka Establish tasks live";
    if (alive == 1 && !live.listed.IsEmpty()) return "options listed while an Establish task lives";
    return "";
  }

  // The game ended its Establish task after placement (a player commander's
  // cancel, a base built too close): Stavka stopped work once, released the
  // crew and its own waypoints, and left the layout where it was. Pass the
  // build value seen when the task ended: it must not have grown since.
  static string StoppedOnTaskEnd(string engineFaction, string taskId, float valueAtEnd)
  {
    StavkaHqBuild build = Build(engineFaction, taskId);
    if (!build) return "no build " + taskId;
    if (!build.done) return taskId + " still worked on";
    if (build.leaseHeld) return taskId + " still holds its lease";
    if (!build.waypoints.IsEmpty()) return taskId + " left waypoints";
    if (!build.composition) return taskId + " layout removed";
    float now = BuildValue(engineFaction, taskId);
    if (now > valueAtEnd + 0.001) return taskId + " build value grew after the task ended (" + valueAtEnd.ToString() + " -> " + now.ToString() + ")";
    return "";
  }

  // The run can stand as proof: no build anywhere marked it invalid.
  static string RunValid()
  {
    foreach (string key : {"US", "USSR"})
    {
      StavkaHqConstruction live = StavkaHqConstruction.Peek(key);
      if (!live) continue;
      if (live.placementDisabled) return key + " placement disabled: " + live.disabledWhy;
      foreach (StavkaHqBuild build : live.builds)
      {
        if (build.invalid) return key + " " + build.taskId + " invalid";
      }
    }
    return "";
  }

  static StavkaHqBuild Build(string engineFaction, string taskId)
  {
    StavkaHqConstruction live = StavkaHqConstruction.Peek(engineFaction);
    if (!live) return null;
    return live.Record(taskId);
  }
}
