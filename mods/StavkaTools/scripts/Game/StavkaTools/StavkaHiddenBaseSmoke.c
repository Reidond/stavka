// The run of which bases the Commander is told of, enabled only by the
// authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHiddenBase 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent), where the
// bridge holds the side's seat, and with
//   -stavkaSmokeHiddenBaseSquads 1
// on Worlds/StavkaConflict_Arland.ent, where the bridge orders squads. No
// network, credentials, model or players; about two minutes.
//
// The bridge is a real one (StavkaRuntime); only its transport is the
// acceptance fixture. The run places the game's own headquarters composition
// twice, as a finished build leaves it: the other side's near that side's main
// base, out of the bridge's side's radio, and the side's own near its main
// base. The game makes a base of each and marks it as built
// (SCR_CampaignMilitaryBaseManager.OnBaseInitialized). Then the main base's
// radio is widened until it reaches the other side's base, and put back. At
// each of the three moments the run reads what the game's own map test says
// of that base (SCR_MapCampaignUI.IterateBaseInit), what the bridge's
// objectives hold and what its ticks carried. On the seat's path it also makes
// the game's Seize task on that base while the radio reaches it.
// The two main bases are read the same way: the side's own is told, the other
// side's, which the map never draws, is in no tick of the run.
// The result is $profile:stavka-hidden-base-smoke-result.json.
class StavkaHiddenBaseSmoke
{
  static const float SETTLE_SECONDS = 45;
  static const float CONTROL_SECONDS = 20;
  static const float MADE_SECONDS = 40;
  static const float REACH_SECONDS = 60;
  static const float TASK_SECONDS = 30;
  static const float WALL_SECONDS = 8 * 60;
  // How far from a main base a composition is placed, and how near to that
  // place the game's new base must be to be the one.
  static const float AWAY = 300;
  static const float NEAR = 80;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref StavkaConfig settings;
  bool squads;
  string engine = "US";
  string other = "USSR";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | made | absent | reach | task | lost
  string phase = "settle";
  float phaseAt;
  // The side's main base with its radio's own range, the other side's.
  SCR_CampaignMilitaryBaseComponent home;
  float homeRange;
  SCR_CampaignMilitaryBaseComponent theirs;
  // Their ids on the wire; the first kept tick that carried the other side's.
  string homeId;
  string mainId;
  string mainTold;
  // The bases before the compositions, the places of the two, the bases the
  // game made there and their ids on the wire.
  ref array<SCR_CampaignMilitaryBaseComponent> before = {};
  vector theirSpot;
  vector ownSpot;
  SCR_CampaignMilitaryBaseComponent theirBase;
  SCR_CampaignMilitaryBaseComponent ownBase;
  string theirId;
  string ownId;
  // When the radio first reached the other side's base, and first no longer.
  float reachedAt = -1;
  float lostAt = -1;
  string taskId;
  // A tick named the base as removed; how a tick said the Seize task ended.
  bool removedSeen;
  string endedSeen;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHiddenBase", value) && value == "1";
  }

  void StavkaHiddenBaseSmoke()
  {
    string value;
    squads = System.GetCLIParam("stavkaSmokeHiddenBaseSquads", value) && value == "1";
    wire = new StavkaFixtureTransport();
    wire.reportEndedTasks = true;
    if (squads)
    {
      // The squads' path: the bridge starts once the campaign has its bases.
      settings = new StavkaConfig();
      settings.enabled = true;
      settings.sessionId = "hidden-base-smoke";
      settings.missionId = "hidden-base-smoke";
      settings.epoch = 1;
      settings.uploadTerrain = false;
      settings.opposition = false;
      settings.ConfigureTemplates();
      engine = settings.engineFaction;
      if (engine == "USSR") other = "US";
      return;
    }
    if (System.GetCLIParam("stavkaSmokeHqFaction", value) && value == "USSR") { engine = "USSR"; other = "US"; }
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = false;
    shared.sessionId = "hidden-base-smoke";
    shared.missionId = "hidden-base-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    settings = shared.Side(engine);
    Begin();
  }

  void Begin()
  {
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(settings)) bridge = null;
    string holds = "a real bridge orders the " + engine + " squads";
    if (!squads) holds = "a real bridge holds the " + engine + " seat";
    Check(bridge != null && bridge.registry != null && (squads || bridge.hq != null), holds);
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHiddenBaseSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHiddenBaseSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHiddenBaseSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    Print("[StavkaHiddenBaseSmoke] " + Math.Round(now).ToString() + " s: phase " + next + ".", LogLevel.NORMAL);
  }

  static SCR_CampaignFaction Side(string key)
  {
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(key));
  }

  // The game's own test of whether the side's map draws a base
  // (SCR_MapCampaignUI.IterateBaseInit,
  // SCR_CampaignMilitaryBaseMapDescriptorComponent.MapSetup).
  bool Drawn(SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_CampaignFaction own = Side(engine);
    if (base.GetFaction() == own) return true;
    return !base.IsHQ() && (!base.GetBuiltByPlayers() || base.IsHQRadioTrafficPossible(own));
  }

  string IdOf(SCR_CampaignMilitaryBaseComponent wanted)
  {
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (base == wanted) return id;
    }
    return "";
  }

  bool InTick(string id)
  {
    return wire.Last("/api/tick").Contains("{\"id\":" + StavkaWire.Quote(id));
  }

  // The objective as a request carried it; empty when it carried none.
  static string ToldIn(string body, string id)
  {
    int at = body.IndexOf("{\"id\":" + StavkaWire.Quote(id));
    if (at < 0) return "";
    string rest = body.Substring(at, body.Length() - at);
    int end = rest.IndexOf("}");
    if (end < 0) return rest;
    return rest.Substring(0, end + 1);
  }

  // The objective as the last tick carried it, or that it carried none.
  string Told(string id)
  {
    string told = ToldIn(wire.Last("/api/tick"), id);
    if (told.IsEmpty()) return "not in the tick";
    return told;
  }

  // What the bridge holds of the base and what its last tick said of it.
  string Held(string id)
  {
    StavkaObjectiveState objective = bridge.registry.objectives.Get(id);
    string held = "no objective";
    if (objective) held = "objective " + objective.status;
    return id + ": " + held + "; " + Told(id);
  }

  // Every second: did a kept tick name the base as removed, and how did one
  // say the Seize task ended.
  void Watch()
  {
    if (mainTold.IsEmpty() && !mainId.IsEmpty())
    {
      foreach (string tick : wire.bodies)
      {
        mainTold = ToldIn(tick, mainId);
        if (!mainTold.IsEmpty()) break;
      }
    }
    if (theirId.IsEmpty() || !theirBase) return;
    string quoted = StavkaWire.Quote(theirId);
    foreach (string body : wire.bodies)
    {
      int at = body.IndexOf("\"objectives_removed\":[");
      if (at < 0) continue;
      string rest = body.Substring(at, body.Length() - at);
      int end = rest.IndexOf("]");
      if (end > 0 && rest.Substring(0, end).Contains(quoted)) removedSeen = true;
    }
    if (taskId.IsEmpty() || !endedSeen.IsEmpty()) return;
    foreach (string sent : wire.bodies)
    {
      int ended = sent.IndexOf("\"ended_tasks\":[");
      if (ended < 0) continue;
      string tail = sent.Substring(ended, sent.Length() - ended);
      int task = tail.IndexOf("{\"task_id\":" + StavkaWire.Quote(taskId));
      if (task < 0) continue;
      tail = tail.Substring(task, tail.Length() - task);
      int close = tail.IndexOf("}");
      if (close > 0) endedSeen = tail.Substring(0, close + 1);
    }
  }

  // A place AWAY from a main base, on land, in the first of eight directions
  // that has one.
  static bool Spot(SCR_CampaignMilitaryBaseComponent main, out vector spot)
  {
    vector at = main.GetOwner().GetOrigin();
    for (int step = 0; step < 8; step++)
    {
      float angle = step * 45 * Math.DEG2RAD;
      spot = Vector(at[0] + Math.Sin(angle) * AWAY, 0, at[2] + Math.Cos(angle) * AWAY);
      spot[1] = GetGame().GetWorld().GetSurfaceY(spot[0], spot[2]);
      if (spot[1] > 2) return true;
    }
    return false;
  }

  // The game's headquarters composition of a side, whole, as a finished build
  // leaves it. The game makes the base.
  static bool Place(string side, vector spot)
  {
    ResourceName prefab = StavkaHqConstruction.HQ_US;
    if (side == "USSR") prefab = StavkaHqConstruction.HQ_USSR;
    Resource resource = Resource.Load(prefab);
    if (!resource || !resource.IsValid()) return false;
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    Math3D.MatrixIdentity4(parameters.Transform);
    parameters.Transform[3] = spot;
    SCR_TerrainHelper.SnapAndOrientToTerrain(parameters.Transform, GetGame().GetWorld(), true);
    return GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), parameters) != null;
  }

  // The base the game made at a place since the compositions were placed.
  SCR_CampaignMilitaryBaseComponent MadeAt(vector spot)
  {
    array<SCR_CampaignMilitaryBaseComponent> now = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(now);
    foreach (SCR_CampaignMilitaryBaseComponent base : now)
    {
      if (!base || before.Contains(base) || !base.IsInitialized()) continue;
      if (vector.DistanceXZ(base.GetOwner().GetOrigin(), spot) <= NEAR) return base;
    }
    return null;
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (squads && !bridge && now - startedAt >= 5) { Begin(); if (!bridge) { Finish("no bridge"); return; } }
    if (!squads && (!bridge || !bridge.hq)) { Finish("no seat"); return; }
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", phase); Finish("wall"); return; }
    if (!bridge) return;
    Watch();
    if (phase == "settle")
    {
      if (now - startedAt < SETTLE_SECONDS) return;
      wire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (!squads && !bridge.hq.InControl())
      {
        if (now - phaseAt > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      if (!Stage()) { Finish("no place"); return; }
      Enter("made", now);
      return;
    }
    if (phase == "made")
    {
      if (!theirBase) theirBase = MadeAt(theirSpot);
      if (!ownBase) ownBase = MadeAt(ownSpot);
      if ((!theirBase || !ownBase) && now - phaseAt <= MADE_SECONDS) return;
      if (!Check(theirBase != null && ownBase != null, "the game makes a base of each placed headquarters composition", "the other side's " + (theirBase != null).ToString() + ", the side's own " + (ownBase != null).ToString()))
      {
        Finish("no base");
        return;
      }
      // Whose it is, is the builder's: said here as a capture says it, where
      // the composition alone did not.
      if (StavkaHqSquads.OwnerOf(theirBase) != other) theirBase.SetFaction(Side(other));
      if (StavkaHqSquads.OwnerOf(ownBase) != engine) ownBase.SetFaction(Side(engine));
      Enter("absent", now);
      return;
    }
    if (phase == "absent")
    {
      // Long enough for the bridge to have looked at the bases and ticked.
      if (now - phaseAt < 5) return;
      theirId = IdOf(theirBase);
      ownId = IdOf(ownBase);
      Check(theirBase.GetBuiltByPlayers() && ownBase.GetBuiltByPlayers() && StavkaHqSquads.OwnerOf(theirBase) == other && StavkaHqSquads.OwnerOf(ownBase) == engine && !theirId.IsEmpty() && !ownId.IsEmpty(),
        "the game marks both as built, each its side's", theirId + " " + StavkaHqSquads.OwnerOf(theirBase) + ", " + ownId + " " + StavkaHqSquads.OwnerOf(ownBase));
      StavkaObjectiveState mine = bridge.registry.objectives.Get(ownId);
      Check(Drawn(ownBase) && mine && mine.status == "friendly" && InTick(ownId),
        "a base the side built is an objective at once, as its map draws it", Held(ownId));
      if (Drawn(theirBase))
      {
        Unproven("a base the other side built out of the side's radio is no objective", "the side's radio reaches " + theirId + " from the start");
        Finish("in reach");
        return;
      }
      Check(!bridge.registry.objectives.Contains(theirId) && !InTick(theirId),
        "a base the other side built out of the side's radio is no objective: the side's map does not draw it", Held(theirId));
      homeRange = home.GetRadioRange();
      home.StavkaRangeNow(vector.DistanceXZ(home.GetOwner().GetOrigin(), theirBase.GetOwner().GetOrigin()) + 50);
      Enter("reach", now);
      return;
    }
    if (phase == "reach")
    {
      if (!theirBase.IsHQRadioTrafficPossible(Side(engine)))
      {
        if (now - phaseAt <= REACH_SECONDS) return;
        Unproven("once the side's radio reaches it, it is an objective with its owner", "a main base radio of " + Math.Round(home.GetRadioRange()).ToString() + " m did not bring " + theirId + " into reach in " + REACH_SECONDS.ToString() + " s");
        home.StavkaRangeNow(homeRange);
        Finish("no reach");
        return;
      }
      if (reachedAt < 0) { reachedAt = now; return; }
      if (now - reachedAt < 3) return;
      StavkaObjectiveState shown = bridge.registry.objectives.Get(theirId);
      Check(Drawn(theirBase) && shown && shown.status != "neutral" && shown.status != "friendly" && InTick(theirId),
        "once the side's radio reaches it, it is an objective with its owner", Held(theirId));
      if (!squads)
      {
        StavkaHqOption option;
        foreach (StavkaHqOption listed : bridge.hq.options) if (listed.targetId == theirId) option = listed;
        if (option)
        {
          wire.Queue("hidden-base-smoke", option.id, bridge.hq.revision);
          Enter("task", now);
          return;
        }
        Unproven("the game's Seize task on it ends when the radio no longer reaches it, and nothing names the base after", "the seat offered no Seize option on " + theirId);
      }
      home.StavkaRangeNow(homeRange);
      Enter("lost", now);
      return;
    }
    if (phase == "task")
    {
      foreach (string made, string target : bridge.hq.madeTargets) if (target == theirId) taskId = made;
      if (taskId.IsEmpty())
      {
        if (now - phaseAt <= TASK_SECONDS) return;
        Unproven("the game's Seize task on it ends when the radio no longer reaches it, and nothing names the base after", "the selection made no Seize task on " + theirId + " in " + TASK_SECONDS.ToString() + " s");
      }
      else if (now - phaseAt < 3) return;
      home.StavkaRangeNow(homeRange);
      Enter("lost", now);
      return;
    }
    // lost
    if (theirBase.IsHQRadioTrafficPossible(Side(engine)))
    {
      if (now - phaseAt <= REACH_SECONDS) return;
      Unproven("when the side's map takes it away again, so does the bridge", "with the main base radio back at " + Math.Round(homeRange).ToString() + " m, " + theirId + " stayed in reach for " + REACH_SECONDS.ToString() + " s");
      Finish("still in reach");
      return;
    }
    if (lostAt < 0) { lostAt = now; return; }
    if (now - lostAt < 3) return;
    Watch();
    Check(!Drawn(theirBase) && !bridge.registry.objectives.Contains(theirId) && !InTick(theirId) && removedSeen,
      "when the side's map takes it away again, so does the bridge: a tick names it in objectives_removed and none carries it after", Held(theirId) + "; removed named " + removedSeen.ToString());
    if (!taskId.IsEmpty())
    {
      bool offered;
      foreach (StavkaHqOption listed : bridge.hq.options) if (listed.targetId == theirId) offered = true;
      bool live;
      foreach (string json : bridge.hq.taskJson) if (json.Contains(StavkaWire.Quote(theirId))) live = true;
      Check(!offered && !live && endedSeen.Contains("\"outcome\":\"cancelled\""),
        "the game's Seize task on it ends when the radio no longer reaches it, and no option or live task names the base after", "a tick said " + endedSeen);
    }
    Check(!Drawn(theirs) && !bridge.registry.objectives.Contains(mainId) && mainTold.IsEmpty(),
      "the other side's main base is no objective and in no tick of the run: the side's map never draws it", Held(mainId) + "; a tick said: " + mainTold);
    Finish("complete");
  }

  // The two main bases, the places and the compositions.
  bool Stage()
  {
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (!base || !base.IsHQ()) continue;
      if (StavkaHqSquads.OwnerOf(base) == engine) { home = base; homeId = id; }
      else if (StavkaHqSquads.OwnerOf(base) == other) { theirs = base; mainId = id; }
    }
    if (!Check(home != null && theirs != null && home.GetRadioRange() > 1, "both sides have a main base, and the side's has a radio")) return false;
    Check(Drawn(home) && InTick(homeId), "the side's own main base is told, as its map draws it", Held(homeId));
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(before);
    if (!Check(Spot(theirs, theirSpot) && Spot(home, ownSpot), "there is land " + AWAY.ToString() + " m from each main base")) return false;
    return Check(Place(other, theirSpot) && Place(engine, ownSpot), "the game's headquarters compositions of both sides are placed", "the other side's at grid " + SCR_MapEntity.GetGridLabel(theirSpot) + ", the side's own at grid " + SCR_MapEntity.GetGridLabel(ownSpot));
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    string path = "seat";
    if (squads) path = "squads";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hidden-base-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine) + ",\"path\":" + StavkaWire.Quote(path)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHiddenBaseSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
