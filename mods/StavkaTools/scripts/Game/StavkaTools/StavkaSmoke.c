// Explicit acceptance mode, enabled only by the authority's own start parameter
// `-stavkaSmoke 1` (Workbench or dedicated server). No chat/RPC entrypoint,
// provider calls, credentials or network. Artifacts are written to $profile:.
class StavkaSmoke
{
  ref StavkaConfig config;
  ref StavkaGroups registry;
  ref StavkaSnapshot snapshot;
  int phase;
  float started;
  float refreshAt;
  vector initialPosition;
  bool done;
  bool failed;
  SCR_AIGroup opponent;
  float contactPhaseAt;
  int reserve;
  bool basesChecked;
  bool objectiveSpawnChecked;
  SCR_AIGroup missionGroup;
  bool missionGroupChecked;
  bool mainDone;
  // The seizing track: a squad takes an undefended base the engine's way.
  int seizePhase;
  string seizeBase;
  float seizeOrderedAt;
  float seizeArrivedAt;
  float seizeAllowedAt;
  float seizeTakenAt;
  float killedAt;
  int strengthBefore;
  int casualtiesBeforeKill;
  bool seizeProgressSeen;
  vector seizeHome;
  // The radio chain after the first base: two more bases that were out of
  // radio range at the start.
  ref array<string> chainFar = {};
  string chainFrom;
  string chainBase;
  string chainSquad;
  int chainRound;
  int chainBeyond;
  float chainAt;
  float chainOrderedAt;
  // The opposition track (StavkaOpposition.c), after the others.
  ref StavkaOppositionSmoke oppositionTrack = new StavkaOppositionSmoke();

  void Check(bool condition, string label)
  {
    if (condition) Print("[StavkaSmoke] PASS " + label, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaSmoke] FAIL " + label, LogLevel.ERROR); }
  }

  void Save(string name, string body)
  {
    FileHandle file = FileIO.OpenFile("$profile:stavka-smoke-" + name + ".json", FileMode.WRITE);
    Check(file != null, "open " + name);
    if (!file) return;
    file.Write(body);
    file.Close();
  }

  // A credential-free profile in the smoke's own file, never $profile:stavka.json.
  bool ProfileLoads(string extra, out string refused)
  {
    return ProfileText("{\"enabled\":true,\"session_id\":\"native-smoke\",\"mission_id\":\"native-arland\",\"mission_epoch\":1,"
      + "\"api_key\":\"smoke-machine\",\"access_client_id\":\"smoke-client\",\"access_client_secret\":\"smoke-secret\"" + extra + "}", refused);
  }

  bool ProfileText(string text, out string refused)
  {
    string path = "$profile:stavka-smoke-profile.json";
    FileHandle file = FileIO.OpenFile(path, FileMode.WRITE);
    if (!file) return false;
    file.Write(text);
    file.Close();
    StavkaConfig probe = new StavkaConfig();
    bool loaded = probe.LoadFrom(path);
    refused = probe.rejected;
    FileIO.DeleteFile(path);
    return loaded;
  }

  void CheckProfileRules()
  {
    string why;
    Check(ProfileLoads("", why), "profile without an origin loads on the pinned origin");
    Check(ProfileLoads(",\"origin\":\"https://stavka.sands.red\"", why), "profile naming the pinned origin loads");
    Check(!ProfileLoads(",\"origin\":\"https://example.invalid\"", why) && why == "origin", "profile naming another origin is refused");
    Check(!ProfileLoads(",\"origin\":\"http://stavka.sands.red\"", why) && why == "origin", "plain-http origin is refused");
    Check(!ProfileLoads(",\"origin\":\"https://stavka.sands.red.example.invalid\"", why) && why == "origin", "look-alike origin is refused");
    Check(!ProfileLoads(",\"origin\":\"https://stavka.sands.red/\"", why) && why == "origin", "origin with a path is refused");
    Check(ProfileLoads(",\"max_groups\":20", why), "max_groups at the ceiling of 20 loads");
    Check(!ProfileLoads(",\"max_groups\":21", why) && why == "max_groups", "max_groups above the ceiling is refused");
    Check(!ProfileLoads(",\"max_groups\":0", why) && why == "max_groups", "max_groups below one is refused");
    // The operator reads one word in the log, so it must be the wrong field's.
    Check(!ProfileLoads(",\"doctrine\":\"agressive\"", why) && why == "doctrine", "a misspelt doctrine is refused by name");
    Check(!ProfileLoads(",\"engine_faction\":\"FIA\"", why) && why == "engine_faction", "an engine_faction without squads is refused by name");
    Check(!ProfileLoads(",\"map_resolution_meters\":1", why) && why == "map_resolution_meters", "a map_resolution_meters out of range is refused by name");
    Check(!ProfileLoads(",\"manpower\":\"many\"", why) && why == "manpower", "a manpower that is no number is refused by name");
    Check(!ProfileText("{\"enabled\":true,\"session_id\":\"native-smoke\",\"mission_id\":\"native-arland\",\"mission_epoch\":1}", why) && why == "api_key", "a missing api_key is refused by name");
    Check(!ProfileText("{\"enabled\":true,", why) && why.Contains("not JSON"), "a profile that is not JSON is refused as such");
    Check(!ProfileText("{\"enabled\":false}", why) && why.IsEmpty(), "a disabled profile is no mistake");
    Check(StavkaWire.IsText("Київ") && !StavkaWire.IsText("Ки" + "\n" + "їв"), "a Cyrillic name is text, one with a line break is not");
    string row = "aaaaaaaaa ";
    string label;
    for (int i = 0; i < 13; i++) label += row;
    Check(StavkaWire.Cut(label.Substring(0, 128)).Length() == 128 && StavkaWire.IsText(StavkaWire.Cut(label, 120)) && StavkaWire.Cut(label, 120).Length() == 119, "a label cut behind a space keeps no space at its end");
    Check(StavkaWire.Cut("Seize Київ", 9) == "Seize К" && StavkaWire.Cut("Seize Київ", 10) == "Seize Ки", "a label is never cut inside a Cyrillic letter");
    StavkaConfig stamped = new StavkaConfig();
    Check(stamped.ApplyProcessEpoch("1765400000") && stamped.epoch == 1765400000, "process epoch stamp replaces the profile epoch");
    bool refusedAll = !stamped.ApplyProcessEpoch("0") && !stamped.ApplyProcessEpoch("-5") && !stamped.ApplyProcessEpoch("12x") && !stamped.ApplyProcessEpoch("") && !stamped.ApplyProcessEpoch("99999999999");
    Check(refusedAll && stamped.epoch == 1765400000, "malformed process epoch is refused");
  }

  StavkaCommand SpawnOrder(string id, vector position, string templateName = "infantry_squad")
  {
    StavkaCommand order = new StavkaCommand();
    order.id = id;
    order.kind = "spawn_group";
    order.templateName = templateName;
    order.position = position;
    order.hasPosition = true;
    order.valid = true;
    return order;
  }

  // Manpower is returned when a spawn ends in a failed receipt.
  void CheckSpawnRefund()
  {
    reserve = config.manpower;
    registry.Execute(SpawnOrder("smoke-refused", Vector(2099, 0, 2047), "no_such_template"));
    Check(registry.receipts.Get("smoke-refused").status == "failed" && config.manpower == reserve, "refused spawn takes no manpower");
    registry.Execute(SpawnOrder("smoke-timeout", Vector(2099, 0, 2047)));
    StavkaManagedGroup pending = registry.groups.Get("g-smoke-timeout");
    Check(pending && config.manpower == reserve - StavkaGroups.SPAWN_COST, "accepted spawn takes six manpower");
    if (!pending) return;
    pending.deadline = registry.Now() - 1;
    registry.Refresh();
    StavkaCommandReceipt receipt = registry.receipts.Get("smoke-timeout");
    Check(receipt.status == "failed" && receipt.reason == "spawn_timeout", "spawn past its deadline fails as spawn_timeout");
    Check(!registry.groups.Contains("g-smoke-timeout"), "timed-out squad is removed");
    Check(config.manpower == reserve, "timed-out spawn returns its manpower");
    // A spawn whose initial order cannot be given fails after its members
    // arrive; Update() checks the refund once the receipt is final.
    StavkaObjectiveState unreachable = new StavkaObjectiveState();
    unreachable.id = "smoke-unreachable";
    unreachable.name = "smoke-unreachable";
    unreachable.position = Vector(-5000, 0, -5000);
    registry.objectives.Set(unreachable.id, unreachable);
    StavkaCommand doomed = SpawnOrder("smoke-objective-spawn", Vector(2059, 0, 2107));
    doomed.objectiveId = unreachable.id;
    registry.Execute(doomed);
    Check(registry.receipts.Get(doomed.id).status == "accepted" && config.manpower == reserve - StavkaGroups.SPAWN_COST, "spawn at an objective is accepted");
  }

  // A group the mission owns can be commanded but never deleted. The game
  // fills it over the next frames and the registry takes it with its first
  // soldier, so the checks follow in CheckMissionGroup().
  void SpawnMissionGroup()
  {
    vector position = Vector(2019, 0, 2047);
    position[1] = GetGame().GetWorld().GetSurfaceY(position[0], position[2]) + 0.3;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = position;
    Resource resource = Resource.Load(config.templates.Get("infantry_squad"));
    missionGroup = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters));
    Check(missionGroup != null, "mission group stand-in spawned");
    if (missionGroup) registry.Adopt(missionGroup);
    else missionGroupChecked = true;
  }

  void CheckMissionGroup(float now)
  {
    if (missionGroupChecked) return;
    StavkaManagedGroup adopted = registry.groups.Get("adopted-1");
    if (!adopted && now - started < 30) return;
    missionGroupChecked = true;
    Check(adopted && missionGroup && adopted.entity == missionGroup && !adopted.spawnedByStavka, "existing group of the faction is adopted as a mission group");
    StavkaCommand despawn = new StavkaCommand();
    despawn.id = "smoke-despawn-mission";
    despawn.kind = "despawn_group";
    despawn.groupId = "adopted-1";
    despawn.valid = true;
    registry.Execute(despawn);
    StavkaCommandReceipt receipt = registry.receipts.Get(despawn.id);
    Check(receipt && receipt.status == "failed" && receipt.reason == "mission_group_cannot_be_deleted", "despawn of a mission group is refused");
    Check(registry.groups.Contains("adopted-1") && missionGroup && !missionGroup.IsDeleted(), "refused despawn leaves the mission group in the world");
    registry.groups.Remove("adopted-1");
    if (missionGroup) SCR_EntityHelper.DeleteEntityAndChildren(missionGroup);
  }

  // On a Conflict world the campaign's bases are the objectives. Headquarters
  // are assigned shortly after the mode starts, so this waits for an owner on
  // each side and Finish() fails the run if none ever appeared.
  void CheckBases()
  {
    if (basesChecked) return;
    if (!SCR_GameModeCampaign.Cast(GetGame().GetGameMode()))
    {
      basesChecked = true;
      Print("[StavkaSmoke] SKIP conflict bases are reported as objectives (not a Conflict world)", LogLevel.NORMAL);
      return;
    }
    int friendly, other, total;
    bool named = true;
    string nativeId;
    foreach (string id, StavkaObjectiveState objective : registry.objectives)
    {
      if (!objective.nativeBase) continue;
      total++;
      nativeId = id;
      if (objective.status == "friendly") friendly++;
      else other++;
      if (!StavkaWire.IsText(objective.name)) named = false;
    }
    if (friendly == 0 || other == 0) return;
    basesChecked = true;
    foreach (string baseId, StavkaObjectiveState base : registry.objectives)
    {
      if (base.nativeBase) Print("[StavkaSmoke] base " + baseId + " name=" + base.name + " status=" + base.status + " position=" + base.position.ToString(), LogLevel.NORMAL);
    }
    Check(true, "conflict bases are reported as objectives: " + total.ToString() + " bases, " + friendly.ToString() + " held");
    Check(named, "every base name is protocol text");
    StavkaCommand claim = new StavkaCommand();
    claim.id = "smoke-claim-base";
    claim.kind = "set_objective";
    claim.objectiveId = nativeId;
    claim.action = "update";
    claim.status = "friendly";
    claim.valid = true;
    registry.Execute(claim);
    StavkaCommandReceipt receipt = registry.receipts.Get(claim.id);
    Check(receipt && receipt.status == "failed" && receipt.reason == "native_capture_is_engine_owned", "a base's owner cannot be set by command");
  }

  void Begin()
  {
    config = new StavkaConfig();
    config.sessionId = "native-smoke";
    config.missionId = "native-arland";
    config.epoch = 1;
    config.apiKey = "smoke-machine";
    config.accessClientId = "smoke-client";
    config.accessClientSecret = "smoke-secret";
    // Configure only: no HTTP request is issued by this smoke check.
    // A dedicated server started with -noBackend has no REST API at all; the
    // host check loop uses that to stay offline. Report the skip, never a pass.
    if (System.IsCLIParam("noBackend")) Print("[StavkaSmoke] SKIP native REST accepts all authentication headers (-noBackend)", LogLevel.NORMAL);
    else
    {
      RestContext rest = GetGame().GetRestApi().GetContext(config.origin);
      Check(rest && rest.SetHeaders(config.HeaderDefinition()), "native REST accepts all authentication headers");
    }
    config.ConfigureTemplates();
    registry = new StavkaGroups(config);
    registry.raiseAnywhere = true;
    snapshot = new StavkaSnapshot(registry);
    started = registry.Now();
    SCR_ManualCamera camera = SCR_CameraEditorComponent.GetCameraInstance();
    if (camera)
    {
      vector cameraTransform[4];
      camera.GetWorldTransform(cameraTransform);
      cameraTransform[3] = Vector(2059, 95, 2047);
      camera.SetWorldTransform(cameraTransform);
      camera.SetDirty(true);
    }
    float interval;
    Check(StavkaWire.TickIntervalSeconds(2000) == 2, "idle tick milliseconds become seconds");
    Check(Math.AbsFloat(StavkaWire.TickIntervalSeconds(750) - 0.75) < 0.001, "active tick milliseconds become seconds");
    Check(Math.AbsFloat(StavkaWire.TickIntervalSeconds(300) - 0.3) < 0.001, "burst tick milliseconds become seconds");
    Check(StavkaWire.TickIntervalSeconds(90000) == 60, "tick interval remains bounded");
    Check(StavkaWire.IsEmptyBodyRejection("{\"error\":{\"code\":\"EMPTY_REQUEST_BODY\"}}"), "recognize server-confirmed empty body");
    Check(!StavkaWire.IsEmptyBodyRejection("{\"error\":{\"code\":\"INVALID_REQUEST\"}}"), "never retry semantic rejection");
    Check(!StavkaWire.IsEmptyBodyRejection("EMPTY_REQUEST_BODY"), "never infer retry from unstructured text");
    StavkaRuntime retryRuntime = new StavkaRuntime();
    retryRuntime.config = config;
    retryRuntime.registry = registry;
    retryRuntime.active = true;
    retryRuntime.pendingBody = "retained-payload";
    retryRuntime.pendingPath = "/api/tick";
    retryRuntime.tick = 71;
    for (int attempt = 0; attempt < 3; attempt++)
    {
      retryRuntime.busy = true;
      retryRuntime.Response(retryRuntime.generation, 400, "{\"error\":{\"code\":\"EMPTY_REQUEST_BODY\"}}");
      Check(retryRuntime.active, "empty body recovery attempt " + attempt.ToString());
      Check(retryRuntime.pendingBody == "retained-payload" && retryRuntime.tick == 71, "retry preserves tick and payload");
    }
    Check(!StavkaWire.RetryBody(400, "{\"error\":{\"code\":\"EMPTY_REQUEST_BODY\"}}", "{}", retryRuntime.bodyFailures), "empty body retry budget exhausted");
    Check(!StavkaWire.RetryBody(401, "{\"error\":{\"code\":\"EMPTY_REQUEST_BODY\"}}", "{}", 0), "authentication failure is never retried");
    CheckProfileRules();
    CheckSpawnRefund();
    SpawnMissionGroup();
    Check(StavkaWire.DecodeConnect("{\"protocol_version\":1,\"accepted\":true,\"request_full_snapshot\":true,\"tick_rate_hint\":5}", interval), "connect decode");
    string command = "{\"command_id\":\"smoke-spawn\",\"type\":\"spawn_group\",\"params\":{\"template\":\"infantry_squad\",\"position\":[2059,0,2047]}}";
    string replyBody = "{\"protocol_version\":1,\"tick_id\":0,\"tick_rate_hint\":5,\"request_full_snapshot\":false,\"config_updates\":{},";
    replyBody += "\"commander_status\":{\"mode\":\"rule\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"},\"commands\":[" + command + "]}";
    StavkaTickReply reply = StavkaWire.DecodeTick(replyBody, 0);
    Check(reply && reply.commands.Count() == 1, "tick command array decode");
    Check(StavkaWire.DecodeTick(replyBody, 1) == null, "reject wrong tick");
    if (!reply || reply.commands.Count() != 1) { done = true; return; }
    Check(reply.commands[0].valid, "spawn params decode");
    registry.Execute(reply.commands[0]);
    registry.Execute(reply.commands[0]);
    Check(registry.groups.Contains("g-smoke-spawn") && registry.groups.Count() == 2, "duplicate spawn has one group");
    Save("connect", config.ConnectJson());
    Save("map", StavkaTerrain.Upload(config));
    Save("initial", snapshot.Build(0, true));
    snapshot.Acknowledge(0);
    phase = 1;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (!registry) { Begin(); return; }
    float now = registry.Now();
    if (now < refreshAt) return;
    refreshAt = now + 1;
    registry.Refresh();
    CheckMissionGroup(now);
    CheckBases();
    StavkaCommandReceipt objectiveSpawn = registry.receipts.Get("smoke-objective-spawn");
    if (!objectiveSpawnChecked && objectiveSpawn && objectiveSpawn.status == "failed")
    {
      objectiveSpawnChecked = true;
      Check(objectiveSpawn.reason == "invalid_position", "spawn whose initial order is refused fails with the order's reason");
      Check(!registry.groups.Contains("g-smoke-objective-spawn"), "squad of a failed spawn is removed");
      Check(config.manpower == reserve - StavkaGroups.SPAWN_COST, "failed spawn returns its manpower");
      registry.objectives.Remove("smoke-unreachable");
    }
    StavkaManagedGroup group = registry.groups.Get("g-smoke-spawn");
    if (group && Math.Mod(Math.Floor(now - started), 10) == 0)
    {
      Print("[StavkaSmoke] phase=" + phase.ToString() + " position=" + group.state.position.ToString() + " agents=" + group.state.current.ToString(), LogLevel.NORMAL);
      if (opponent) Print("[StavkaSmoke] opposing agents=" + opponent.GetAgentsCount().ToString(), LogLevel.NORMAL);
      array<AIAgent> observers = {};
      group.entity.GetAgents(observers);
      foreach (AIAgent observer : observers)
      {
        PerceptionComponent sensor = PerceptionComponent.Cast(observer.FindComponent(PerceptionComponent));
        SCR_AIInfoComponent observerInfo = SCR_AIInfoComponent.Cast(observer.FindComponent(SCR_AIInfoComponent));
        if (observerInfo && observerInfo.m_Perception) sensor = observerInfo.m_Perception;
        if (!sensor) { Print("[StavkaSmoke] missing perception component", LogLevel.WARNING); continue; }
        array<BaseTarget> observedTargets = {};
        sensor.GetTargetsList(observedTargets, ETargetCategory.ENEMY);
        Print("[StavkaSmoke] perceived enemies=" + observedTargets.Count().ToString(), LogLevel.NORMAL);
        foreach (BaseTarget perceived : observedTargets)
          Print("[StavkaSmoke] perceived age=" + perceived.GetTimeSinceSeen().ToString() + " pos=" + perceived.GetLastSeenPosition().ToString(), LogLevel.NORMAL);
      }
    }
    if (opponent)
    {
      opponent.ActivateAI();
      array<AIAgent> opposingAgents = {};
      opponent.GetAgents(opposingAgents);
      foreach (AIAgent opposingAgent : opposingAgents)
      {
        opposingAgent.SetPermanentLOD(0);
        opposingAgent.ActivateAI();
      }
    }
    if (phase == 1 && group && group.state.current > 0 && group.state.status != "initializing")
    {
      Check(registry.receipts.Get("smoke-spawn").status == "completed", "spawn completes after agents initialize");
      initialPosition = group.state.position;
      Save("full", snapshot.Build(1, true));
      snapshot.Acknowledge(1);
      StavkaCommand move = new StavkaCommand();
      move.id = "smoke-move";
      move.kind = "move_group";
      move.groupId = group.state.id;
      move.valid = true;
      move.position = initialPosition + Vector(60, 0, 0);
      move.radius = 8;
      registry.Execute(move);
      Check(registry.receipts.Get(move.id).status == "accepted", "native waypoint accepted");
      phase = 2;
    }
    if (phase == 2 && group && vector.Distance(initialPosition, group.state.position) > 15)
    {
      Check(true, "native AI moved over 15 metres");
      Save("delta", snapshot.Build(2, false));
      snapshot.Acknowledge(2);
      Check(registry.contacts.Count() == 0, "no invented enemy contacts");
      vector enemyPosition = group.state.position + Vector(35, 0, 0);
      enemyPosition[1] = GetGame().GetWorld().GetSurfaceY(enemyPosition[0], enemyPosition[2]) + 0.3;
      EntitySpawnParams parameters = new EntitySpawnParams();
      parameters.TransformMode = ETransformMode.WORLD;
      parameters.Transform[3] = enemyPosition;
      Resource enemyResource = Resource.Load("{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et");
      opponent = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(enemyResource, GetGame().GetWorld(), parameters));
      Check(opponent != null, "opposing native group spawned");
      if (opponent) opponent.SpawnMembers();
      StavkaCommand attack = new StavkaCommand();
      attack.id = "smoke-attack";
      attack.kind = "attack_group";
      attack.groupId = group.state.id;
      attack.position = enemyPosition;
      attack.valid = true;
      registry.Execute(attack);
      contactPhaseAt = now;
      phase = 3;
    }
    if (phase == 3 && group && registry.contacts.Count() > 0)
    {
      Check(true, "native perception reports an observed enemy");
      Check(opponent.GetFaction() && !registry.SafeGroup(opponent), "a group of another faction is not controllable");
      Save("contacts", snapshot.Build(3, false));
      snapshot.Acknowledge(3);
      StavkaCommand despawn = new StavkaCommand();
      despawn.id = "smoke-despawn";
      despawn.kind = "despawn_group";
      despawn.groupId = group.state.id;
      despawn.valid = true;
      // The soldier the squad sees stands in for a player.
      StavkaCommand seen = new StavkaCommand();
      seen.id = "smoke-despawn-seen";
      seen.kind = "despawn_group";
      seen.groupId = group.state.id;
      seen.valid = true;
      if (opponent.GetLeaderEntity()) StavkaGroups.s_StavkaPretendBody = opponent.GetLeaderEntity();
      registry.Execute(seen);
      StavkaGroups.s_StavkaPretendBody = null;
      Check(registry.receipts.Get(seen.id).reason == "cannot_despawn_now" && registry.groups.Contains(group.state.id) && group.entity && !group.entity.IsDeleted(), "a squad is not despawned with a player near it");
      if (!registry.groups.Contains(group.state.id)) { phase = 4; mainDone = true; return; }
      registry.Execute(despawn);
      Check(!registry.groups.Contains(group.state.id), "native group despawned");
      Save("removed", snapshot.Build(4, false));
      phase = 4;
      mainDone = true;
    }
    UpdateSeizing(now);
    if (mainDone && missionGroupChecked && seizePhase >= 9 && oppositionTrack.Update(this, now)) { Finish(); return; }
    float limit = 150;
    if (ChainAsked()) limit = 420;
    if (now - started > limit)
    {
      Check(false, "native smoke timeout at phase " + phase.ToString());
      if (group) registry.DeleteGroup(group);
      Finish();
    }
  }

  // Members of a group inside a base's capture area.
  int MembersInside(StavkaManagedGroup group, SCR_CampaignMilitaryBaseComponent base, float radius)
  {
    int inside;
    array<AIAgent> agents = {};
    group.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity() && vector.DistanceXZ(agent.GetControlledEntity().GetOrigin(), base.GetOwner().GetOrigin()) <= radius) inside++;
    }
    return inside;
  }

  StavkaCommand AttackOrder(string id, string groupId, vector position)
  {
    StavkaCommand attack = new StavkaCommand();
    attack.id = id;
    attack.kind = "attack_group";
    attack.groupId = groupId;
    attack.position = position;
    attack.hasPosition = true;
    attack.valid = true;
    return attack;
  }

  // A hold as the rule commander gives it: its post and 50 m around it.
  StavkaCommand HoldOrder(string id, string groupId, vector position)
  {
    StavkaCommand defend = new StavkaCommand();
    defend.id = id;
    defend.kind = "defend_group";
    defend.groupId = groupId;
    defend.position = position;
    defend.hasPosition = true;
    defend.radius = 50;
    defend.valid = true;
    return defend;
  }

  // Two commanded squads are ordered against an undefended base that the
  // campaign's own rules let their faction take (not a headquarters, in radio
  // range). With the engine's attribute as shipped nothing happens while they
  // stand in the capture area; once the bridge's switch is on, the engine's
  // seizing timer runs and the engine changes the owner. Two squads, because
  // the engine's timer is shortest with twelve attackers and a check is short.
  // `capturable` follows the engine's own tests and goes on the wire only
  // once the Commander has asked for it.
  void CheckCapturable()
  {
    int can, cannot, unsaid;
    bool agrees = true;
    bool heldSilent = true;
    bool hqNever = true;
    string sample;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      StavkaObjectiveState objective = registry.objectives.Get(id);
      Print("[StavkaSmoke] capturable " + id + "=" + objective.capturable.ToString() + " " + registry.DescribeBase(id), LogLevel.NORMAL);
      bool ours = base.GetFaction() && base.GetFaction().GetFactionKey() == config.engineFaction;
      if (ours) { unsaid++; if (objective.capturable != -1) heldSilent = false; continue; }
      if (base.IsHQ() && objective.capturable != 0) hqNever = false;
      bool expected = !base.IsHQ() && registry.InRadioRange(base);
      if (expected != (objective.capturable == 1)) agrees = false;
      if (objective.capturable == 1) { can++; sample = id; }
      else cannot++;
    }
    Check(can >= 1 && cannot >= 1, "some bases can be taken now and some cannot: " + can.ToString() + " can, " + cannot.ToString() + " cannot, " + unsaid.ToString() + " held");
    Check(agrees, "capturable is the engine's radio test for every base that is not a headquarters");
    Check(heldSilent && hqNever, "a held base does not say capturable and an enemy headquarters is never capturable");
    if (sample.IsEmpty()) return;
    StavkaObjectiveState.s_bReportCapturable = false;
    Check(!registry.objectives.Get(sample).ToJson().Contains("capturable"), "capturable stays off the wire until the Commander asks for it");
    StavkaTickReply asked = StavkaWire.DecodeTick("{\"protocol_version\":1,\"tick_id\":0,\"tick_rate_hint\":5,\"request_full_snapshot\":false,\"config_updates\":{\"report_capturable\":true},\"commander_status\":{\"mode\":\"rule\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"},\"commands\":[]}", 0);
    Check(asked && asked.reportCapturable, "config_updates.report_capturable decodes");
    StavkaObjectiveState.s_bReportCapturable = true;
    Check(registry.objectives.Get(sample).ToJson().Contains("\"capturable\":true"), "capturable is on the wire once asked for");
    StavkaObjectiveState.s_bReportCapturable = false;
  }

  // Manpower returns with held bases, one per base per minute, up to the
  // mission's starting manpower. The smoke registry has income off, so the
  // manpower assertions around it stay exact; this drives it by hand.
  void CheckIncome()
  {
    int held;
    foreach (string id, string owner : registry.baseOwners)
    {
      if (owner == config.engineFaction) held++;
    }
    int before = config.manpower;
    int cap = registry.manpowerCap;
    config.manpower = cap;
    registry.Income(600);
    Check(config.manpower == cap, "manpower at its starting value gains nothing");
    config.manpower = cap - 30;
    registry.incomeCarry = 0;
    registry.Income(120);
    Check(held >= 1 && config.manpower == cap - 30 + 2 * held, "two minutes return two manpower per held base (" + held.ToString() + " held)");
    registry.Income(6000);
    Check(config.manpower == cap, "income stops at the starting manpower");
    config.manpower = before;
    registry.incomeCarry = 0;
  }

  void UpdateSeizing(float now)
  {
    if (seizePhase >= 9) return;
    if (seizePhase >= 6) { UpdateChain(now); return; }
    if (seizePhase == 0)
    {
      if (!basesChecked || !objectiveSpawnChecked) return;
      if (!SCR_GameModeCampaign.Cast(GetGame().GetGameMode()))
      {
        Print("[StavkaSmoke] SKIP an AI squad seizes a base (not a Conflict world)", LogLevel.NORMAL);
        seizePhase = 9;
        return;
      }
      foreach (string homeId, SCR_CampaignMilitaryBaseComponent homeBase : registry.bases)
      {
        if (homeBase.IsHQ() && registry.objectives.Get(homeId).status == "friendly") seizeHome = homeBase.GetOwner().GetOrigin();
      }
      float nearest = 100000;
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
      {
        Print("[StavkaSmoke] seizing " + registry.DescribeBase(id), LogLevel.NORMAL);
        if (base.IsHQ() || registry.objectives.Get(id).status != "enemy" || !registry.InRadioRange(base)) continue;
        float distance = vector.DistanceXZ(seizeHome, base.GetOwner().GetOrigin());
        if (distance < nearest) { nearest = distance; seizeBase = id; }
      }
      Check(!seizeBase.IsEmpty(), "an enemy base in radio range of the headquarters exists");
      if (seizeBase.IsEmpty()) { seizePhase = 9; return; }
      foreach (string farId, SCR_CampaignMilitaryBaseComponent farBase : registry.bases)
      {
        bool farOurs = farBase.GetFaction() && farBase.GetFaction().GetFactionKey() == config.engineFaction;
        if (!farBase.IsHQ() && !farOurs && !registry.CanTakeNow(farBase)) chainFar.Insert(farId);
      }
      Check(chainFar.Count() >= 2, "at least two bases are out of radio range at the start (" + chainFar.Count().ToString() + ")");
      CheckCapturable();
      CheckIncome();
      CheckSpawnPlaces();
      SCR_CampaignSeizingComponent rule = StavkaGroups.Seizing(registry.bases.Get(seizeBase));
      Check(rule && !SCR_CampaignSeizingComponent.s_bStavkaAISeizing, "the seizing switch is off until the bridge turns it on");
      vector target = registry.objectives.Get(seizeBase).position;
      registry.Execute(SpawnOrder("smoke-seize", target + Vector(rule.GetRadius() + 25, 0, 0)));
      registry.Execute(SpawnOrder("smoke-seize-2", target - Vector(rule.GetRadius() + 25, 0, 0)));
      Check(registry.receipts.Get("smoke-seize").status == "accepted" && registry.receipts.Get("smoke-seize-2").status == "accepted", "squads for the seizing track are accepted");
      seizePhase = 1;
      return;
    }
    SCR_CampaignMilitaryBaseComponent base = registry.bases.Get(seizeBase);
    if (seizePhase == 5 && killedAt > 0)
    {
      if (now - killedAt < 3) return;
      StavkaManagedGroup hit = registry.groups.Get("g-smoke-seize-2");
      Check(hit && hit.state.current == strengthBefore - 1 && CountEvents("casualty", "g-smoke-seize-2") == casualtiesBeforeKill + 1, "a soldier who dies in another squad is still counted as its casualty");
      chainFrom = seizeBase;
      chainAt = seizeTakenAt;
      seizePhase = 6;
      return;
    }
    StavkaManagedGroup group = registry.groups.Get("g-smoke-seize");
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(base);
    StavkaManagedGroup second = registry.groups.Get("g-smoke-seize-2");
    if (!base || !group || !second || !seizing) { Check(false, "seizing track lost its base or squad at phase " + seizePhase.ToString()); seizePhase = 9; return; }
    StavkaObjectiveState objective = registry.objectives.Get(seizeBase);
    if (seizePhase == 1 && registry.receipts.Get("smoke-seize").status == "completed" && registry.receipts.Get("smoke-seize-2").status == "completed")
    {
      // The engine drops a waypoint it gives up on (a move that failed), which
      // looks like one it finished. Stand-in for that: the waypoint is taken
      // from a squad ordered to its headquarters, hundreds of metres away.
      registry.Execute(AttackOrder("smoke-lost-attack", second.state.id, seizeHome));
      second.entity.RemoveWaypoint(second.waypoint);
      registry.Refresh();
      StavkaCommandReceipt lost = registry.receipts.Get("smoke-lost-attack");
      array<AIWaypoint> given = {};
      second.entity.GetWaypoints(given);
      Check(lost.status == "accepted" && second.retried && second.waypoint && given.Find(second.waypoint) >= 0, "an order whose waypoint is dropped far from its destination is given again once");
      second.entity.RemoveWaypoint(second.waypoint);
      registry.Refresh();
      lost = registry.receipts.Get("smoke-lost-attack");
      Check(lost.status == "failed" && lost.reason == "destination_not_reached", "an order whose waypoint ends far from its destination fails as destination_not_reached");
      Check(second.state.status == "idle", "a squad whose order failed is idle");
      // A hold the same way (issue 73): the engine drops the waypoint of a
      // defend whose post the squad cannot walk to.
      registry.Execute(HoldOrder("smoke-lost-defend", second.state.id, seizeHome));
      second.entity.RemoveWaypoint(second.waypoint);
      registry.Refresh();
      StavkaCommandReceipt lostHold = registry.receipts.Get("smoke-lost-defend");
      array<AIWaypoint> posted = {};
      second.entity.GetWaypoints(posted);
      Check(lostHold.status == "accepted" && second.retried && second.waypoint && posted.Find(second.waypoint) >= 0, "a hold whose waypoint is dropped far from its post is given again once");
      second.entity.RemoveWaypoint(second.waypoint);
      registry.Refresh();
      lostHold = registry.receipts.Get("smoke-lost-defend");
      Check(lostHold.status == "failed" && lostHold.reason == "destination_not_reached", "a hold whose waypoint ends far from its post fails as destination_not_reached");
      // A hold whose post the squad reached was carried out when its waypoint goes.
      registry.Execute(HoldOrder("smoke-held-defend", second.state.id, second.state.position));
      second.entity.RemoveWaypoint(second.waypoint);
      registry.Refresh();
      Check(registry.receipts.Get("smoke-held-defend").status == "completed" && !second.retried, "a hold whose waypoint is dropped at its post completes");
      registry.Execute(AttackOrder("smoke-seize-attack", group.state.id, objective.position));
      registry.Execute(AttackOrder("smoke-seize-attack-2", second.state.id, objective.position));
      Check(registry.receipts.Get("smoke-seize-attack").status == "accepted" && group.targetBase == seizeBase, "attack order on a base is accepted and tied to that base");
      seizeOrderedAt = now;
      seizePhase = 2;
      return;
    }
    if (seizePhase == 2 && MembersInside(group, base, seizing.GetRadius()) + MembersInside(second, base, seizing.GetRadius()) >= 9)
    {
      Print("[StavkaSmoke] seizing squads inside the capture area after " + Math.Round(now - seizeOrderedAt).ToString() + " s: " + registry.DescribeBase(seizeBase), LogLevel.NORMAL);
      seizeArrivedAt = now;
      seizePhase = 3;
      return;
    }
    if (seizePhase == 3 && now - seizeArrivedAt >= 8)
    {
      Print("[StavkaSmoke] seizing as shipped, 8 s inside: " + registry.DescribeBase(seizeBase), LogLevel.NORMAL);
      Check(seizing.StavkaRequiresPlayer(), "the base's seizing component requires a player in the capture area, as the prefab ships it");
      Check(registry.antennas.Count() == 0 && !registry.EnsureAntenna(seizeBase, base), "no radio antenna is placed while the bridge's switch is off");
      Check(objective.status != "friendly" && !base.IsBeingCaptured() && objective.progress == 0, "as shipped, AI squads in the capture area do not start a capture");
      Check(StavkaGroups.EnableAISeizing(), "the bridge's seizing switch applies on a Conflict world");
      seizeAllowedAt = now;
      seizePhase = 4;
      return;
    }
    if (seizePhase == 4)
    {
      if (Math.Mod(Math.Floor(now - seizeAllowedAt), 10) == 0) Print("[StavkaSmoke] seizing allowed: " + registry.DescribeBase(seizeBase), LogLevel.NORMAL);
      if (objective.status != "friendly")
      {
        if (objective.progress > 0 && objective.progress < 1 && !seizeProgressSeen)
        {
          seizeProgressSeen = true;
          Check(base.IsBeingCaptured(), "the engine's seizing timer is reported as capture progress between 0 and 1");
        }
        return;
      }
      seizeTakenAt = now;
      Check(seizeProgressSeen && objective.progress == 1, "capture progress rose during the capture and is 1 once the base is held");
      Print("[StavkaSmoke] base " + seizeBase + " taken " + Math.Round(now - seizeAllowedAt).ToString() + " s after AI seizing was allowed, "
        + Math.Round(now - seizeOrderedAt).ToString() + " s after the attack order: " + registry.DescribeBase(seizeBase), LogLevel.NORMAL);
      Check(true, "AI squads ordered to attack an undefended base take it");
      Check(base.GetFaction() && base.GetFaction().GetFactionKey() == config.engineFaction, "the engine reports the commander's faction as the base's owner");
      Check(registry.receipts.Get("smoke-seize-attack").status == "accepted" || registry.receipts.Get("smoke-seize-attack").status == "completed", "the attack order did not fail before the base fell");
      seizePhase = 5;
      // The next Refresh() sees the base friendly and settles the order.
      return;
    }
    if (seizePhase == 5)
    {
      Check(registry.receipts.Get("smoke-seize-attack").status == "completed", "attack order on a base completes once the base is held");
      StavkaCommand again = AttackOrder("smoke-seize-again", group.state.id, objective.position);
      registry.Execute(again);
      registry.Refresh();
      Check(registry.receipts.Get(again.id).status == "completed", "attack order on a base already held completes at once");
      StavkaCommand garrison = SpawnOrder("smoke-garrison", objective.position + Vector(12, 0, 0));
      garrison.objectiveId = seizeBase;
      registry.Execute(garrison);
      Check(registry.receipts.Get(garrison.id).status == "accepted", "spawn at a base just taken is accepted");
      CheckPlayerControl(group);
      strengthBefore = second.state.current;
      casualtiesBeforeKill = CountEvents("casualty", second.state.id);
      SCR_DamageManagerComponent damage;
      if (second.entity.GetLeaderEntity()) damage = SCR_DamageManagerComponent.GetDamageManager(second.entity.GetLeaderEntity());
      if (damage) damage.Kill(Instigator.CreateInstigator(null));
      killedAt = now;
    }
  }

  StavkaCommand DefendOrder(string id, StavkaManagedGroup squad)
  {
    StavkaCommand defend = new StavkaCommand();
    defend.id = id;
    defend.kind = "defend_group";
    defend.groupId = squad.state.id;
    defend.position = squad.state.position;
    defend.hasPosition = true;
    defend.valid = true;
    return defend;
  }

  bool EventSeen(string kind, string groupId)
  {
    foreach (string payload : registry.events)
    {
      if (payload.Contains("\"type\":\"" + kind + "\"") && payload.Contains("\"group_id\":\"" + groupId + "\"")) return true;
    }
    return false;
  }

  int Waypoints(StavkaManagedGroup squad)
  {
    array<AIWaypoint> waypoints = {};
    squad.entity.GetWaypoints(waypoints);
    return waypoints.Count();
  }

  // A player taking a Commander squad, as far as a server with no client can
  // show it. The player is a stand-in: an id no client holds. Everything else
  // is the engine's own: SCR_AIGroup.AddPlayer and RemovePlayer for a player
  // in the group, and for a recruited soldier the group of players the groups
  // manager makes (CreateNewPlayableGroup, with its slave group for AI) and
  // the two calls of SCR_PlayerControllerGroupComponent.AddAIToSlaveGroup and
  // RemoveAiFromSlaveGroup, which a client's recruit command ends in.
  static const int STAND_IN_PLAYER = 4242;

  // Where a squad asked for on each base's origin would appear. The origin of
  // a base with a command post is inside the tent; the place found must be
  // outside every entity and within the engine's search radius. Asked before a
  // squad is sent to any base: the second look is at half the radius, where the
  // engine's four slanted lines run lower, and a soldier lying near the place
  // crosses them although the search passed over him.
  void CheckSpawnPlaces()
  {
    int moved;
    int clear;
    int unplaced;
    float farthest;
    foreach (string baseId, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      vector origin = base.GetOwner().GetOrigin();
      vector place;
      bool open = registry.OpenGround(origin, place);
      float shift = vector.DistanceXZ(origin, place);
      if (!open) { unplaced++; Print("[StavkaSmoke] no open ground at " + baseId, LogLevel.NORMAL); continue; }
      if (shift > 1) moved++;
      if (shift > farthest) farthest = shift;
      if (SCR_WorldTools.TraceCilinderUtil(place + "0 1 0", StavkaGroups.SPAWN_CLEAR_RADIUS * 0.5, 2)) clear++;
      if (base.IsHQ()) Print("[StavkaSmoke] a squad asked for at " + baseId + " " + origin.ToString() + " appears at " + place.ToString() + ", " + Math.Round(shift).ToString() + " m away", LogLevel.NORMAL);
    }
    int count = registry.bases.Count();
    Print("[StavkaSmoke] spawn places: " + count.ToString() + " bases, " + moved.ToString() + " moved off the origin, farthest " + Math.Round(farthest).ToString() + " m, " + unplaced.ToString() + " with no open ground", LogLevel.NORMAL);
    Check(count > 0 && unplaced == 0 && clear == count, "every base has open ground for a new squad near its origin (" + clear.ToString() + " of " + count.ToString() + ")");
    Check(moved > 0 && farthest <= StavkaGroups.SPAWN_SEARCH_RADIUS, "a squad asked for inside a base's command post is placed outside it, at most " + StavkaGroups.SPAWN_SEARCH_RADIUS.ToString() + " m away (" + moved.ToString() + " bases, farthest " + Math.Round(farthest).ToString() + " m)");
  }

  void CheckPlayerControl(StavkaManagedGroup squad)
  {
    string id = squad.state.id;
    registry.Refresh();
    int strength = squad.state.current;
    Check(strength >= 2 && registry.Commandable(squad) && registry.PlayerHold(squad).IsEmpty(), "a squad no player has is the Commander's (" + strength.ToString() + " soldiers)");
    registry.Execute(DefendOrder("smoke-held-order", squad));
    Check(registry.receipts.Get("smoke-held-order").status == "accepted" && Waypoints(squad) == 1, "the squad holds a Commander order before a player joins");

    // 1. A player in the group itself.
    squad.entity.AddPlayer(STAND_IN_PLAYER);
    registry.Refresh();
    StavkaCommandReceipt cancelled = registry.receipts.Get("smoke-held-order");
    Check(squad.heldBy == "player_in_group" && !squad.state.controllable, "a player joining the group takes it from the Commander (" + squad.heldBy + ")");
    Check(cancelled.status == "failed" && cancelled.reason == "control_lost", "the order the squad held fails as control_lost");
    Check(Waypoints(squad) == 0 && squad.state.status == "idle", "the Commander's waypoint is taken from a squad a player has");
    Check(EventSeen("group_control_lost", id), "the takeover is reported as a group_control_lost event");
    Check(registry.groups.Contains(id) && squad.state.current == strength, "a squad a player has stays known, with its strength");
    registry.Execute(DefendOrder("smoke-held-refused", squad));
    StavkaCommandReceipt refused = registry.receipts.Get("smoke-held-refused");
    Check(refused.status == "failed" && refused.reason == "group_not_controllable" && Waypoints(squad) == 0, "an order to a squad a player has is refused as group_not_controllable");
    StavkaCommand despawn = new StavkaCommand();
    despawn.id = "smoke-held-despawn";
    despawn.kind = "despawn_group";
    despawn.groupId = id;
    despawn.valid = true;
    registry.Execute(despawn);
    Check(registry.receipts.Get(despawn.id).reason == "group_not_controllable" && squad.entity && !squad.entity.IsDeleted(), "a squad a player has cannot be despawned");
    StavkaGroupState.s_bReportPlayerControl = false;
    // The squad's row among a snapshot's groups; its id alone is also in events and receipts.
    string row = "{\"id\":" + StavkaWire.Quote(id) + ",\"faction\"";
    Check(!snapshot.Build(90, true).Contains(row), "a Commander that did not ask does not see a squad a player has");
    StavkaTickReply asked = StavkaWire.DecodeTick("{\"protocol_version\":1,\"tick_id\":0,\"tick_rate_hint\":5,\"request_full_snapshot\":false,\"config_updates\":{\"report_player_control\":true},\"commander_status\":{\"mode\":\"rule\",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"},\"commands\":[]}", 0);
    Check(asked && asked.reportPlayerControl, "config_updates.report_player_control decodes");
    StavkaGroupState.s_bReportPlayerControl = true;
    Check(squad.state.ToJson().Contains("\"controllable\":false") && snapshot.Build(91, true).Contains(row), "once asked, the squad stays in the snapshot and says controllable false");
    Save("held", snapshot.Build(92, true));

    // The player leaves.
    squad.entity.RemovePlayer(STAND_IN_PLAYER);
    registry.Refresh();
    Check(squad.heldBy.IsEmpty() && squad.state.controllable && registry.Commandable(squad), "the squad is the Commander's again when the player leaves");
    Check(EventSeen("group_control_returned", id) && !squad.state.ToJson().Contains("controllable"), "the return is reported as a group_control_returned event and controllable leaves the wire");
    registry.Execute(DefendOrder("smoke-returned-order", squad));
    Check(registry.receipts.Get("smoke-returned-order").status == "accepted" && Waypoints(squad) == 1, "a returned squad takes orders again");
    Save("returned", snapshot.Build(93, true));

    // 2. A player recruits one soldier of the squad.
    SCR_GroupsManagerComponent groupsManager = SCR_GroupsManagerComponent.GetInstance();
    SCR_AIGroup playerGroup;
    if (groupsManager) playerGroup = groupsManager.CreateNewPlayableGroup(squad.entity.GetFaction());
    SCR_AIGroup slave;
    if (playerGroup) slave = playerGroup.GetSlave();
    SCR_ChimeraCharacter recruit;
    array<AIAgent> agents = {};
    squad.entity.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      if (agent && agent != squad.entity.GetLeaderAgent()) recruit = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
    }
    if (!slave || !recruit || !recruit.GetRplComponent())
    {
      Print("[StavkaSmoke] SKIP a player recruits a soldier of a Commander squad (no groups manager, slave group or soldier here)", LogLevel.NORMAL);
      StavkaGroupState.s_bReportPlayerControl = false;
      return;
    }
    RplId slaveId = RplComponent.Cast(slave.FindComponent(RplComponent)).Id();
    RplId recruitId = recruit.GetRplComponent().Id();
    playerGroup.AddPlayer(STAND_IN_PLAYER);
    Check(recruit.IsRecruitable() && !recruit.IsRecruited(), "a soldier of a Commander squad is one the engine lets a player recruit");
    if (!slave.IsAIActivated()) slave.ActivateAI();
    slave.AddAgentFromControlledEntity(recruit);
    groupsManager.AskAddAiMemberToGroup(slaveId, recruitId);
    int casualtiesBefore = CountEvents("casualty", id);
    int eventsBefore = registry.events.Count();
    registry.Refresh();
    AIAgent recruitAgent = StavkaGroups.AgentOf(recruit);
    Check(recruit.IsRecruited() && recruitAgent && recruitAgent.GetParentGroup() == slave && squad.entity.GetAgentsCount() == strength - 1, "the engine moved the recruited soldier into the player's group");
    Check(registry.Commandable(squad) && squad.state.controllable && !EventSince("group_control_lost", id, eventsBefore), "a player recruiting one soldier leaves the squad to the Commander (held by '" + squad.heldBy + "')");
    Check(registry.receipts.Get("smoke-returned-order").status == "accepted" && Waypoints(squad) == 1, "the others keep the squad's order (" + registry.receipts.Get("smoke-returned-order").status + ", " + Waypoints(squad).ToString() + " waypoints)");
    Check(squad.state.current == strength - 1 && CountEvents("casualty", id) == casualtiesBefore, "a recruited soldier is not counted and is no casualty (" + squad.state.current.ToString() + " of " + strength.ToString() + ")");
    Check(recruitAgent.GetPermanentLOD() != 0, "Stavka no longer keeps the recruited soldier awake");

    // The player lets the soldier go.
    slave.RemoveAgentFromControlledEntity(recruit);
    groupsManager.AskRemoveAiMemberFromGroup(slaveId, recruitId);
    registry.Refresh();
    Check(!recruit.IsRecruited() && recruitAgent.GetParentGroup() == squad.entity && squad.state.current == strength, "a soldier the player lets go rejoins its squad");
    Check(registry.receipts.Get("smoke-returned-order").status == "accepted" && Waypoints(squad) == 1, "and the squad still has its order");

    // Recruited again, and this time the player leaves the game's group.
    slave.AddAgentFromControlledEntity(recruit);
    groupsManager.AskAddAiMemberToGroup(slaveId, recruitId);
    registry.Refresh();
    // A player who joins the squad meanwhile still takes it, without that soldier.
    squad.entity.AddPlayer(STAND_IN_PLAYER + 1);
    registry.Refresh();
    Check(squad.heldBy == "player_in_group" && squad.state.current == strength - 1, "a player who joins the group still takes the squad (" + squad.heldBy + ")");
    squad.entity.RemovePlayer(STAND_IN_PLAYER + 1);
    registry.Refresh();
    Check(registry.Commandable(squad) && recruitAgent.GetParentGroup() == slave && CountEvents("casualty", id) == casualtiesBefore, "when that player leaves, the recruited soldier stays with the one who recruited them");
    playerGroup.RemovePlayer(STAND_IN_PLAYER);
    registry.Refresh();
    Check(recruitAgent.GetParentGroup() == squad.entity && squad.state.current == strength, "when the player leaves, the recruited soldier goes back to its squad");
    registry.Execute(DefendOrder("smoke-rejoined-order", squad));
    Check(registry.receipts.Get("smoke-rejoined-order").status == "accepted", "the squad takes orders after the recruit came back");

    // Players recruit every soldier of a squad: nobody died.
    playerGroup.AddPlayer(STAND_IN_PLAYER);
    array<AIAgent> all = {};
    squad.entity.GetAgents(all);
    foreach (AIAgent last : all)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(last.GetControlledEntity());
      slave.AddAgentFromControlledEntity(soldier);
      groupsManager.AskAddAiMemberToGroup(slaveId, soldier.GetRplComponent().Id());
    }
    registry.Refresh();
    Check(!registry.groups.Contains(id) && registry.receipts.Get("smoke-rejoined-order").reason == "control_lost" && EventSince("group_control_lost", id, eventsBefore), "a squad whose every soldier is recruited is the players', its order fails as control_lost (" + registry.receipts.Get("smoke-rejoined-order").reason + ")");
    Check(CountEvents("casualty", id) == casualtiesBefore && !EventSeen("group_destroyed", id), "and is not reported destroyed");
    all.Clear();
    slave.GetAgents(all);
    foreach (AIAgent kept : all) SCR_EntityHelper.DeleteEntityAndChildren(kept.GetControlledEntity());
    StavkaGroupState.s_bReportPlayerControl = false;
    if (slave) SCR_EntityHelper.DeleteEntityAndChildren(slave);
    if (playerGroup) SCR_EntityHelper.DeleteEntityAndChildren(playerGroup);
  }

  // The same among the events after the first `before`.
  bool EventSince(string kind, string groupId, int before)
  {
    for (int i = before; i < registry.events.Count(); i++)
    {
      if (registry.events[i].Contains("\"type\":\"" + kind + "\"") && registry.events[i].Contains("\"group_id\":\"" + groupId + "\"")) return true;
    }
    return false;
  }

  int CountEvents(string kind, string groupId)
  {
    int count;
    foreach (string payload : registry.events)
    {
      if (payload.Contains("\"type\":\"" + kind + "\"") && payload.Contains("\"group_id\":\"" + groupId + "\"")) count++;
    }
    return count;
  }

  // The radio chain: a base the faction took gets the engine's antenna
  // service, so bases that were out of radio range at the start become
  // takeable and are taken, one after another. Squads are spawned beside each
  // target: this track is about the radio rule, not the walk.
  float HeldDistance(vector position)
  {
    float nearest = 100000;
    foreach (string id, SCR_CampaignMilitaryBaseComponent held : registry.bases)
    {
      if (registry.objectives.Get(id).status != "friendly") continue;
      nearest = Math.Min(nearest, vector.DistanceXZ(position, held.GetOwner().GetOrigin()));
    }
    return nearest;
  }

  static bool ChainAsked()
  {
    string chain;
    return System.GetCLIParam("stavkaSmokeChain", chain) && chain == "1";
  }

  void UpdateChain(float now)
  {
    if (seizePhase == 6)
    {
      SCR_CampaignMilitaryBaseComponent from = registry.bases.Get(chainFrom);
      string next;
      float nearest = 100000;
      foreach (string id : chainFar)
      {
        SCR_CampaignMilitaryBaseComponent candidate = registry.bases.Get(id);
        StavkaObjectiveState state = registry.objectives.Get(id);
        if (!candidate || !state || state.status == "friendly" || state.capturable != 1 || !registry.CanTakeNow(candidate)) continue;
        float distance = vector.DistanceXZ(from.GetOwner().GetOrigin(), state.position);
        if (distance < nearest) { nearest = distance; next = id; }
      }
      if (next.IsEmpty())
      {
        if (now - chainAt > 60)
        {
          Check(false, "a base out of radio range at the start becomes takeable within 60 s of " + chainFrom + " being taken: " + registry.DescribeBase(chainFrom));
          seizePhase = 9;
        }
        return;
      }
      array<SCR_ServicePointComponent> services = {};
      from.GetServicesByType(services, SCR_EServicePointType.RADIO_ANTENNA);
      Check(registry.antennas.Get(chainFrom) && services.Count() == 1 && from.GetRadioRange() == 2000,
        chainFrom + " has one antenna service and the antenna's radio range of 2000 m (" + Math.Round(from.GetRadioRange()).ToString() + " m)");
      chainRound++;
      chainBase = next;
      float held = HeldDistance(registry.objectives.Get(next).position);
      if (held > 1000) chainBeyond++;
      Print("[StavkaSmoke] chain " + chainRound.ToString() + ": " + next + " can be taken " + Math.Round(now - chainAt).ToString() + " s after " + chainFrom + " was taken; "
        + Math.Round(held).ToString() + " m from the nearest held base", LogLevel.NORMAL);
      Check(true, "a base out of radio range at the start can be taken after " + chainFrom + " fell (" + next + ")");
      // Taking the two bases is the `chain` scenario (`-stavkaSmokeChain 1`);
      // the smoke stops here, with the network shown to have grown.
      if (!ChainAsked())
      {
        Print("[StavkaSmoke] SKIP the radio chain takes two more bases (the chain scenario)", LogLevel.NORMAL);
        seizePhase = 9;
        return;
      }
      SCR_CampaignSeizingComponent rule = StavkaGroups.Seizing(registry.bases.Get(next));
      vector target = registry.objectives.Get(next).position;
      // Manpower is not this track's subject.
      config.manpower = config.manpower + 2 * StavkaGroups.SPAWN_COST;
      chainSquad = "smoke-chain-" + chainRound.ToString();
      registry.Execute(SpawnOrder(chainSquad + "-a", target + Vector(rule.GetRadius() + 25, 0, 0)));
      registry.Execute(SpawnOrder(chainSquad + "-b", target - Vector(rule.GetRadius() + 25, 0, 0)));
      Check(registry.receipts.Get(chainSquad + "-a").status == "accepted" && registry.receipts.Get(chainSquad + "-b").status == "accepted", "squads for chain base " + chainRound.ToString() + " are accepted");
      chainAt = now;
      seizePhase = 7;
      return;
    }
    StavkaManagedGroup first = registry.groups.Get("g-" + chainSquad + "-a");
    StavkaManagedGroup second = registry.groups.Get("g-" + chainSquad + "-b");
    StavkaObjectiveState objective = registry.objectives.Get(chainBase);
    if (!first || !second || !objective) { Check(false, "radio chain lost its base or squad at phase " + seizePhase.ToString()); seizePhase = 9; return; }
    if (seizePhase == 7 && registry.receipts.Get(chainSquad + "-a").status == "completed" && registry.receipts.Get(chainSquad + "-b").status == "completed")
    {
      registry.Execute(AttackOrder(chainSquad + "-attack-a", first.state.id, objective.position));
      registry.Execute(AttackOrder(chainSquad + "-attack-b", second.state.id, objective.position));
      chainOrderedAt = now;
      seizePhase = 8;
      return;
    }
    if (now - chainAt > 150)
    {
      Check(false, "chain base " + chainRound.ToString() + " is taken within 150 s: " + registry.DescribeBase(chainBase));
      seizePhase = 9;
      return;
    }
    if (seizePhase != 8 || objective.status != "friendly") return;
    Print("[StavkaSmoke] chain " + chainRound.ToString() + ": base " + chainBase + " taken " + Math.Round(now - chainOrderedAt).ToString() + " s after the attack order, "
      + Math.Round(now - seizeTakenAt).ToString() + " s after the first base fell: " + registry.DescribeBase(chainBase), LogLevel.NORMAL);
    Check(true, "chain base " + chainRound.ToString() + " (" + chainBase + "), out of radio range at the start, is taken");
    registry.DeleteGroup(first);
    registry.DeleteGroup(second);
    chainFrom = chainBase;
    chainAt = now;
    seizePhase = 6;
    if (chainRound < 2) return;
    Check(chainBeyond >= 1, "a base more than 1000 m from every held base was taken, which the base radio alone does not reach (" + chainBeyond.ToString() + ")");
    seizePhase = 9;
  }

  void Finish()
  {
    if (opponent)
    {
      array<AIAgent> agents = {};
      opponent.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        if (agent && agent.GetControlledEntity()) SCR_EntityHelper.DeleteEntityAndChildren(agent.GetControlledEntity());
      }
      SCR_EntityHelper.DeleteEntityAndChildren(opponent);
    }
    done = true;
    if (!basesChecked) Check(false, "conflict bases are reported with an owner on each side");
    if (!objectiveSpawnChecked) Check(false, "spawn whose initial order is refused fails and returns its manpower");
    if (seizePhase < 9) Check(false, "seizing track ended at phase " + seizePhase.ToString());
    array<string> leftovers = {"g-smoke-seize", "g-smoke-seize-2", "g-smoke-garrison", "g-smoke-chain-1-a", "g-smoke-chain-1-b", "g-smoke-chain-2-a", "g-smoke-chain-2-b", "g-smoke-opposition"};
    foreach (string leftover : leftovers)
    {
      StavkaManagedGroup remaining = registry.groups.Get(leftover);
      if (remaining) registry.DeleteGroup(remaining);
    }
    string deliberateFailure;
    if (System.GetCLIParam("stavkaSmokeFailure", deliberateFailure) && deliberateFailure == "1")
      Check(false, "deliberate CLI failure check");
    string runId;
    string fingerprint;
    System.GetCLIParam("stavkaRunId", runId);
    System.GetCLIParam("stavkaSourceHash", fingerprint);
    string result = "{\"schema_version\":1,\"run_id\":" + StavkaWire.Quote(runId);
    result += ",\"source_hash\":" + StavkaWire.Quote(fingerprint);
    result += ",\"engine_version\":" + StavkaWire.Quote(GetGame().GetBuildVersion());
    result += ",\"passed\":" + StavkaWire.Boolean(!failed) + ",\"phase\":" + phase.ToString() + "}";
    // This completion record is written last, after cleanup and every capture.
    Save("result", result);
    if (!failed) Print("[StavkaSmoke] COMPLETE PASS", LogLevel.NORMAL);
    else Print("[StavkaSmoke] COMPLETE FAIL", LogLevel.ERROR);
  }
}
