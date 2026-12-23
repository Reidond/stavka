// The first-order trials of the acceptance runner: `-stavkaSmoke 1
// -stavkaSmokeFirstOrder <trials>`. Each trial spawns one squad the way the
// Commander does (at the headquarters, `target_objective` the headquarters),
// gives it an attack order on the nearest base that is not the commander's as
// soon as the spawn completes (or `-stavkaTrialDelay <seconds>` later), and
// watches it for WATCH seconds. A trial counts the times the engine dropped
// the order's waypoint with the squad far from its destination
// (StavkaGroups.drops). `-stavkaSpawnAsAsked 1` puts each squad exactly on
// the point asked for, as the addon did before it looked for open ground: the
// "before" count. `-stavkaTrialKeep 1` leaves every squad in the world, so
// later ones appear beside those already there. `-stavkaTrialEnter 1` first
// orders each squad onto the headquarters' origin, inside the command post,
// and `-stavkaWaypointsAsAsked 1` puts waypoints exactly on the point asked
// for, as before: together the "before" count for a squad leaving a base. No network, no credentials;
// the result goes to $profile:stavka-smoke-result.json like the smoke's.
class StavkaTrials
{
  static const float WATCH = 40;

  ref StavkaConfig config;
  ref StavkaGroups registry;
  int wanted;
  float delay;
  int trial;
  int stage;
  float stageAt;
  float started;
  float refreshAt;
  bool done;
  string hq;
  string target;
  vector orderedFrom;
  int dropsBefore;
  bool sampled;
  bool keep;
  bool enter;
  bool entering;
  string track;
  int heldBefore;
  // Totals over all trials.
  int ordered;
  int dropped;
  int droppedTwice;
  int failedOrders;
  int held;
  int moved;
  int spawnFailures;
  ref map<string, int> errors = new map<string, int>();

  static int Requested()
  {
    string value;
    if (!System.GetCLIParam("stavkaSmokeFirstOrder", value)) return 0;
    return Math.ClampInt(Number(value), 0, 1000);
  }

  // A small non-negative decimal integer, 0 for anything else.
  static int Number(string text)
  {
    if (text.IsEmpty() || text.Length() > 4) return 0;
    int value;
    for (int i = 0; i < text.Length(); i++)
    {
      int digit = text.ToAscii(i) - 48;
      if (digit < 0 || digit > 9) return 0;
      value = value * 10 + digit;
    }
    return value;
  }

  void Begin()
  {
    config = new StavkaConfig();
    config.sessionId = "native-trials";
    config.missionId = "native-arland";
    config.epoch = 1;
    config.manpower = 10000;
    config.ConfigureTemplates();
    registry = new StavkaGroups(config);
    registry.describeDrops = true;
    wanted = Requested();
    string value;
    if (System.GetCLIParam("stavkaTrialDelay", value)) delay = Number(value);
    if (System.GetCLIParam("stavkaTrialKeep", value)) keep = Number(value) > 0;
    if (System.GetCLIParam("stavkaTrialEnter", value)) enter = Number(value) > 0;
    if (System.GetCLIParam("stavkaSpawnAsAsked", value)) registry.spawnAsAsked = Number(value) > 0;
    if (System.GetCLIParam("stavkaWaypointsAsAsked", value)) registry.exactWaypoints = Number(value) > 0;
    started = registry.Now();
    Print("[StavkaTrial] " + wanted.ToString() + " first-order trials, order " + delay.ToString() + " s after the spawn completes, watched " + WATCH.ToString() + " s each.", LogLevel.NORMAL);
  }

  void Note(string text)
  {
    Print("[StavkaTrial] " + trial.ToString() + ": " + text, LogLevel.NORMAL);
  }

  string Id(string kind)
  {
    return "trial-" + trial.ToString() + "-" + kind;
  }

  // What the engine holds for the squad, for the log of a dropped waypoint.
  void Describe(StavkaManagedGroup managed)
  {
    if (!managed || !managed.entity) return;
    Note(registry.DescribeMovement(managed));
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (!registry) { Begin(); return; }
    float now = registry.Now();
    if (now < refreshAt) return;
    refreshAt = now + 1;
    registry.Refresh();
    if (now - started > 60 + wanted * (WATCH + delay + 45)) { Note("out of time"); Finish(false); return; }
    if (stage == 0)
    {
      if (!SCR_GameModeCampaign.Cast(GetGame().GetGameMode())) { Note("not a Conflict world"); Finish(false); return; }
      hq = "";
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
      {
        if (base.IsHQ() && registry.objectives.Get(id).status == "friendly") hq = id;
      }
      if (hq.IsEmpty()) return;
      float nearest = 100000;
      vector home = registry.objectives.Get(hq).position;
      foreach (string otherId, SCR_CampaignMilitaryBaseComponent other : registry.bases)
      {
        if (other.IsHQ() || registry.objectives.Get(otherId).status == "friendly") continue;
        float distance = vector.DistanceXZ(home, other.GetOwner().GetOrigin());
        if (distance < nearest) { nearest = distance; target = otherId; }
      }
      if (target.IsEmpty()) { Note("no base to attack"); Finish(false); return; }
      Print("[StavkaTrial] headquarters " + hq + " at " + home.ToString() + ", target " + target + " " + Math.Round(nearest).ToString() + " m away.", LogLevel.NORMAL);
      stage = 1;
      return;
    }
    if (stage == 1)
    {
      if (trial >= wanted) { Finish(true); return; }
      trial++;
      StavkaCommand spawn = new StavkaCommand();
      spawn.id = Id("spawn");
      spawn.kind = "spawn_group";
      spawn.templateName = "infantry_squad";
      spawn.objectiveId = hq;
      spawn.position = registry.objectives.Get(hq).position;
      spawn.hasPosition = true;
      spawn.valid = true;
      registry.Execute(spawn);
      stage = 2;
      stageAt = now;
      return;
    }
    StavkaManagedGroup managed = registry.groups.Get("g-" + Id("spawn"));
    if (stage == 2)
    {
      StavkaCommandReceipt receipt = registry.receipts.Get(Id("spawn"));
      if (receipt.status == "failed" || !managed) { spawnFailures++; Note("spawn failed (" + receipt.reason + ")"); stage = 1; return; }
      if (receipt.status != "completed") return;
      stage = 3;
      stageAt = now;
      entering = false;
    }
    if (stage == 3 && enter && managed)
    {
      // First an order onto the very origin of the headquarters, which is
      // inside its command post, as an order aimed at a base is; the trial's
      // order then finds the squad where that one left it.
      if (!entering)
      {
        StavkaCommand inside = new StavkaCommand();
        inside.id = Id("enter");
        inside.kind = "move_group";
        inside.groupId = managed.state.id;
        inside.position = registry.objectives.Get(hq).position;
        inside.hasPosition = true;
        inside.radius = 2;
        inside.valid = true;
        registry.Execute(inside);
        entering = true;
        stageAt = now;
        return;
      }
      if (registry.receipts.Get(Id("enter")).status == "accepted" && now - stageAt < 45) return;
      if (entering && delay == 0 && now - stageAt < 1) return;
    }
    if (stage == 3)
    {
      if (!managed) { spawnFailures++; Note("squad lost before its order"); stage = 1; return; }
      if (now - stageAt < delay) return;
      StavkaCommand attack = new StavkaCommand();
      attack.id = Id("attack");
      attack.kind = "attack_group";
      attack.groupId = managed.state.id;
      attack.position = registry.objectives.Get(target).position;
      attack.hasPosition = true;
      attack.valid = true;
      orderedFrom = managed.state.position;
      dropsBefore = registry.drops;
      heldBefore = registry.heldOrders;
      registry.Execute(attack);
      sampled = false;
      track = "";
      Note("at the order: " + registry.DescribeMovement(managed));
      ordered++;
      stage = 4;
      stageAt = now;
      return;
    }
    if (stage == 4)
    {
      if (!managed) { Note("squad lost while watched"); stage = 1; return; }
      AIAgent head = managed.entity.GetLeaderAgent();
      if (head && head.GetControlledEntity() && track.Length() < 900)
      {
        vector at = head.GetControlledEntity().GetOrigin();
        track += " " + (Math.Round(at[0] * 10) / 10).ToString() + "," + (Math.Round(at[2] * 10) / 10).ToString();
      }
      if (!sampled && now - stageAt >= 6) { sampled = true; Note("6 s after the order: " + registry.DescribeMovement(managed)); }
      if (now - stageAt < WATCH) return;
      int drops = registry.drops - dropsBefore;
      StavkaCommandReceipt order = registry.receipts.Get(Id("attack"));
      float walked = vector.DistanceXZ(orderedFrom, managed.state.position);
      if (drops >= 1) dropped++;
      if (drops >= 2) droppedTwice++;
      if (order.status == "failed") failedOrders++;
      if (registry.heldOrders > heldBefore) held++;
      if (walked > 15) moved++;
      string error = registry.lastDropError;
      if (drops >= 1) errors.Set(error, errors.Get(error) + 1);
      if (drops >= 1) Note("leader track, 1 s apart:" + track);
      Note("drops=" + drops.ToString() + " receipt=" + order.status + " " + order.reason + " walked=" + Math.Round(walked).ToString() + " m held=" + (registry.heldOrders - heldBefore).ToString());
      StavkaCommand despawn = new StavkaCommand();
      despawn.id = Id("despawn");
      despawn.kind = "despawn_group";
      despawn.groupId = managed.state.id;
      despawn.valid = true;
      if (!keep) registry.Execute(despawn);
      stage = 5;
      stageAt = now;
      return;
    }
    // A few seconds for the engine to remove the squad's characters.
    if (stage == 5 && now - stageAt >= 3) stage = 1;
  }

  void Finish(bool complete)
  {
    done = true;
    string byError;
    foreach (string name, int count : errors)
    {
      if (!byError.IsEmpty()) byError += ",";
      byError += StavkaWire.Quote(name) + ":" + count.ToString();
    }
    string summary = "\"trials\":" + ordered.ToString() + ",\"dropped\":" + dropped.ToString() + ",\"dropped_twice\":" + droppedTwice.ToString();
    summary += ",\"orders_failed\":" + failedOrders.ToString() + ",\"orders_held\":" + held.ToString() + ",\"squads_walked\":" + moved.ToString();
    summary += ",\"spawn_failures\":" + spawnFailures.ToString() + ",\"delay_seconds\":" + delay.ToString() + ",\"move_errors\":{" + byError + "}";
    summary += ",\"spawn_as_asked\":" + registry.spawnAsAsked.ToString() + ",\"squads_kept\":" + keep.ToString() + ",\"spawns_placed_on_open_ground\":" + registry.spawnsMoved.ToString();
    summary += ",\"entered_first\":" + enter.ToString() + ",\"waypoints_as_asked\":" + registry.exactWaypoints.ToString() + ",\"waypoints_placed_on_open_ground\":" + registry.waypointsMoved.ToString();
    Print("[StavkaTrial] RESULT {" + summary + "}", LogLevel.NORMAL);
    string runId;
    string fingerprint;
    System.GetCLIParam("stavkaRunId", runId);
    System.GetCLIParam("stavkaSourceHash", fingerprint);
    string result = "{\"schema_version\":1,\"run_id\":" + StavkaWire.Quote(runId) + ",\"source_hash\":" + StavkaWire.Quote(fingerprint)
      + ",\"engine_version\":" + StavkaWire.Quote(GetGame().GetBuildVersion()) + ",\"passed\":" + StavkaWire.Boolean(complete && ordered == wanted)
      + ",\"first_order\":{" + summary + "}}";
    FileHandle file = FileIO.OpenFile("$profile:stavka-smoke-result.json", FileMode.WRITE);
    if (file) { file.Write(result); file.Close(); }
    if (complete) Print("[StavkaTrial] COMPLETE", LogLevel.NORMAL);
    else Print("[StavkaTrial] INCOMPLETE", LogLevel.ERROR);
  }
}
