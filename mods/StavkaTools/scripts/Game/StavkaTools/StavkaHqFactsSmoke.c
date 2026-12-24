// What the seat's Commander is told once it asks
// (`config_updates.report_hq_facts`; StavkaHq.c, StavkaHqSquads.c,
// StavkaWire.c), enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqFacts 1 [-stavkaSmokeHqFaction US|USSR]
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about four minutes.
//
// The seat is a real bridge (StavkaRuntime) that declares hq_squads; only its
// transport is the acceptance fixture. Everything is read from the ticks the
// bridge sent and compared with what the game says at that moment. The run
// sets the HQ's supplies, the faction's victory timer (as the game's own
// EvaluateControlPoints sets it), how far the HQ's radio reaches (no control
// point is in it at the start) and the owner of two control points; the Seize
// task is the seat's own, selected over the wire, and is ended the way the
// game ends one. The result is $profile:stavka-hq-facts-smoke-result.json.
class StavkaHqFactsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float CONTROL_SECONDS = 20;
  // A tick goes out four times a second; a fact is on the wire well within this.
  static const float STEP_SECONDS = 3;
  // A fact the game changes on its own (supply income) is read again this often.
  static const int TRIES = 4;
  // A recruitment comes within 15 s of the task, its soldiers within 60 s.
  static const float RECRUIT_SECONDS = 90;
  static const float IDLE_SECONDS = 30;
  static const float REACH_SECONDS = 20;
  static const float WALL_SECONDS = 8 * 60;
  static const float TIMER_SECONDS = 600;

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  StavkaHqSquads executor;
  SCR_CampaignFaction faction;
  SCR_CampaignMilitaryBaseComponent home;
  // The control points nearest to the HQ and farthest from it.
  SCR_CampaignMilitaryBaseComponent point;
  SCR_CampaignMilitaryBaseComponent far;
  string engine = "US";
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | control | unasked | asked | poor | rich | timer | paused | still |
  // cleared | task | recruited | idle | reach | point | far
  string phase = "settle";
  float phaseAt;
  int tries;
  int price;
  float left;
  string taskId;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmoke", value) && value == "1"
      && System.GetCLIParam("stavkaSmokeHqFacts", value) && value == "1";
  }

  void StavkaHqFactsSmoke()
  {
    string side;
    if (System.GetCLIParam("stavkaSmokeHqFaction", side) && side == "USSR") engine = "USSR";
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = false;
    shared.sessionId = "everon-hq-facts-smoke";
    shared.missionId = "everon-hq-facts-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig config = shared.Side(engine);
    config.hqSquads = true;
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
    Check(bridge != null && bridge.hq != null, "a real bridge holds the " + engine + " seat");
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqFactsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqFactsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqFactsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // The object that starts at `open` in a tick body, to its first closing
  // brace (the objects read here hold no object), or empty.
  static string Part(string body, string open)
  {
    int at = body.IndexOf(open);
    if (at < 0) return "";
    string rest = body.Substring(at, body.Length() - at);
    int end = rest.IndexOf("}");
    if (end < 0) return "";
    return rest.Substring(0, end + 1);
  }

  // The number of a member of such an object, or -1.
  static float Member(string part, string key)
  {
    int at = part.IndexOf("\"" + key + "\":");
    if (at < 0) return -1;
    string rest = part.Substring(at + key.Length() + 3, part.Length() - at - key.Length() - 3);
    int end = rest.IndexOf(",");
    if (end < 0) end = rest.IndexOf("}");
    if (end < 0) return -1;
    return rest.Substring(0, end).ToFloat();
  }

  string Last() { return wire.Last("/api/tick"); }
  string Victory() { return Part(Last(), "\"victory\":{"); }
  string Supplies() { return Part(Last(), "\"supplies\":{"); }
  string Squads() { return Part(Last(), "\"squads\":{"); }

  array<SCR_CampaignMilitaryBaseComponent> Bases()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    return bases;
  }

  // The win rule as the game holds it now.
  string Rule()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    int total;
    array<SCR_CampaignMilitaryBaseComponent> bases = Bases();
    foreach (SCR_CampaignMilitaryBaseComponent base : bases) { if (base.IsControlPoint()) total++; }
    return "\"victory\":{\"needed\":" + campaign.GetControlPointTreshold().ToString() + ",\"total\":" + total.ToString()
      + ",\"hold_seconds\":" + StavkaWire.Number(campaign.GetVictoryTimer()) + ",\"held\":" + faction.GetControlPointsHeld().ToString();
  }

  // Every base of the game on the wire: whether it is a control point, and
  // its radio range only where the faction's map shows the base.
  void Objectives()
  {
    string last = Last();
    int points;
    int shown;
    int hidden;
    string wrong;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      string said = Part(last, "{\"id\":" + StavkaWire.Quote(id) + ",");
      bool onMap = base.IsHQ() || bridge.registry.InRadioRange(base);
      string range = "\"radio_range_meters\":" + StavkaWire.Number(base.GetRadioRange());
      bool right = said.Contains("\"control_point\":" + base.IsControlPoint().ToString());
      if (onMap) right = right && said.Contains(range);
      else right = right && !said.Contains("radio_range_meters");
      if (!right && wrong.IsEmpty()) wrong = "; first wrong: " + said + ", the game: control point " + base.IsControlPoint().ToString() + ", on the map " + onMap.ToString() + ", " + range;
      if (base.IsControlPoint()) points++;
      if (onMap) shown++;
      else hidden++;
    }
    string counted = bridge.registry.bases.Count().ToString() + " bases, " + points.ToString() + " control points, " + shown.ToString() + " on the faction's map, " + hidden.ToString() + " not";
    Check(wrong.IsEmpty() && points > 0 && shown > 0, "every base says whether it is a control point, and its radio range where the faction's map shows it", counted + wrong);
    if (hidden == 0) Unproven("a base the faction's map does not show says no radio range", "the map shows every base");
  }

  // What the HQ may spend on a Seize task's squad, by the executor's own rule.
  int Kept() { return executor.Keep(home, false, price); }

  // The supplies on the wire against the stock, now, of the bases that raise
  // squads: the HQ and the faction's bases with a barracks. False while they
  // differ (the game adds supplies on its own); the caller reads again.
  bool Stock(out string said)
  {
    said = Supplies();
    int available;
    int kept;
    array<SCR_CampaignMilitaryBaseComponent> bases = Bases();
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (StavkaHqSquads.OwnerOf(base) != engine || (!base.IsHQ() && !base.GetServiceByType(SCR_EServicePointType.BARRACKS))) continue;
      int stock = Math.Round(base.GetSupplies());
      int keep = executor.Keep(base, false, price);
      if (keep > stock) keep = stock;
      available += stock;
      kept += keep;
    }
    return said == "\"supplies\":{\"available\":" + available.ToString() + ",\"kept\":" + kept.ToString() + ",\"squad_price\":" + price.ToString() + "}";
  }

  // Whether the executor would raise a squad at the HQ now, with nothing spent.
  bool Pays(out string why)
  {
    string kind;
    SCR_EntityCatalogEntry entry;
    int cost;
    SCR_CampaignMilitaryBaseComponent source;
    bool bootstrap;
    vector at;
    SCR_ResourceConsumer consumer;
    return executor.Recruitable(home.GetOwner().GetOrigin(), false, why, kind, entry, cost, source, bootstrap, at, consumer);
  }

  int Living()
  {
    int count;
    foreach (StavkaHqSquad squad : executor.squads) { if (squad.phase != "lost") count++; }
    return count;
  }

  string Counted() { return "\"squads\":{\"total\":" + Living().ToString() + ",\"free\":" + executor.Waiting().ToString() + "}"; }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    tries = 0;
  }

  void Update(float timeSlice)
  {
    if (bridge) bridge.Update(timeSlice);
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (!bridge || !bridge.hq) { Finish("no seat"); return; }
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", "phase " + phase); Finish("wall"); return; }
    float waited = now - phaseAt;
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      wire.mode = "llm";
      Enter("control", now);
      lastStep = now;
      return;
    }
    if (now - lastStep < STEP_SECONDS) return;
    lastStep = now;
    StavkaHq hq = bridge.hq;
    ChimeraWorld world = GetGame().GetWorld();
    if (phase == "control")
    {
      if (!hq.InControl())
      {
        if (waited > CONTROL_SECONDS) { Check(false, "a tick reply in mode llm puts Stavka in control of the seat"); Finish("no control"); }
        return;
      }
      faction = hq.OwnFaction();
      home = faction.GetMainBase();
      Enter("unasked", now);
      return;
    }
    if (phase == "unasked")
    {
      bool silent = !wire.Saw("/api/tick", "\"victory\"") && !wire.Saw("/api/tick", "\"supplies\"") && !wire.Saw("/api/tick", "\"squads\":{")
        && !wire.Saw("/api/tick", "control_point") && !wire.Saw("/api/tick", "radio_range_meters");
      Check(silent && wire.Count("/api/tick") > 0 && !StavkaHqSquads.Running(engine), "a Commander that never asked hears none of it, and no executor is started for it", wire.Count("/api/tick").ToString() + " ticks");
      wire.reportHqFacts = true;
      Enter("asked", now);
      return;
    }
    if (phase == "asked")
    {
      executor = StavkaHqSquads.Running(engine);
      if (!Check(executor != null, "once asked, in control and with no task yet, the seat's executor runs")) { Finish("no executor"); return; }
      Check(Victory() == Rule() + "}", "the win rule and the game's count for the faction, with no time left to hold while it is short of points", Victory());
      Objectives();
      Check(Squads() == "\"squads\":{\"total\":0,\"free\":0}", "no squads yet", Squads());
      if (!Check(executor.SquadEntry(price) != null && price > 0, "the faction's catalog prices a squad", price.ToString())) { Finish("no price"); return; }
      home.SetSupplies(Kept() + price - 1);
      Enter("poor", now);
      return;
    }
    if (phase == "poor" || phase == "rich")
    {
      string said;
      bool agrees = Stock(said);
      string why;
      bool pays = Pays(why);
      bool rich = phase == "rich";
      bool enough = Member(said, "available") - Member(said, "kept") >= price;
      bool right = agrees && pays == rich && enough == rich;
      tries++;
      if (!right && tries < TRIES)
      {
        // The game may have added supplies meanwhile.
        if (rich) home.SetSupplies(Kept() + price);
        else home.SetSupplies(Kept() + price - 1);
        return;
      }
      string detail = said + "; HQ " + Math.Round(home.GetSupplies()).ToString() + ", keeps " + Kept().ToString() + "; the executor: " + why;
      if (phase == "poor")
      {
        Check(right, "one supply short: what is beyond `kept` does not pay `squad_price`, and the executor raises no squad", detail);
        home.SetSupplies(Kept() + price);
        Enter("rich", now);
        return;
      }
      Check(right, "with exactly the price beyond `kept` it does, and the executor would raise one", detail);
      home.SetSupplies(home.GetSuppliesMax());
      // As the game's EvaluateControlPoints does when a side has its points.
      faction.SetVictoryTimestamp(world.GetServerTimestamp().PlusSeconds(TIMER_SECONDS));
      Enter("timer", now);
      return;
    }
    if (phase == "timer")
    {
      left = Member(Victory(), "seconds_left");
      Check(left > TIMER_SECONDS - 2 * STEP_SECONDS - 1 && left <= TIMER_SECONDS, "while the game's victory timer runs for the faction, what is left of it is said", Victory());
      // As it does when one of those points is being taken.
      faction.SetPauseByBlockTimestamp(world.GetServerTimestamp());
      Enter("paused", now);
      return;
    }
    if (phase == "paused")
    {
      left = Member(Victory(), "seconds_left");
      Enter("still", now);
      return;
    }
    if (phase == "still")
    {
      float later = Member(Victory(), "seconds_left");
      Check(later == left && left > 0, "it stands still while the game holds the timer", left.ToString() + " s, then " + later.ToString() + " s " + STEP_SECONDS.ToString() + " s later");
      faction.SetVictoryTimestamp(null);
      faction.SetPauseByBlockTimestamp(null);
      Enter("cleared", now);
      return;
    }
    if (phase == "cleared")
    {
      Check(Victory() == Rule() + "}", "and is gone when the game drops the timer", Victory());
      StavkaHqOption chosen;
      foreach (StavkaHqOption option : hq.options)
      {
        if (option.kind == "seize" && StavkaHqSquads.CaptureVerdict(bridge.registry.bases.Get(option.targetId)) == "can_capture") { chosen = option; break; }
      }
      if (!chosen)
      {
        Unproven("the squads the seat has and those that wait for a task", "the game offers the side no base AI squads can take");
        Reach(now);
        return;
      }
      taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, chosen.callsign);
      wire.Queue("facts-1", chosen.id, hq.revision);
      Enter("task", now);
      return;
    }
    if (phase == "task")
    {
      if (Living() == 0 && waited < RECRUIT_SECONDS) return;
      if (!Check(Living() > 0, "a squad is raised for the seat's own Seize task", taskId + "; " + executor.lastRefusal)) { Reach(now); return; }
      Enter("recruited", now);
      return;
    }
    if (phase == "recruited")
    {
      tries++;
      bool told = Squads() == Counted() && executor.Waiting() == 0;
      if (!told && tries < TRIES) return;
      Check(told && Living() > 0, "the squads on the task are counted, and none of them is free", Squads() + "; the executor: " + Counted());
      // The game's own way to end a task: the state, then the task is deleted.
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      if (task)
      {
        SCR_TaskSystem.GetInstance().SetTaskState(task, SCR_ETaskState.CANCELLED);
        SCR_TaskSystem.GetInstance().DeleteTask(task);
      }
      Enter("idle", now);
      return;
    }
    if (phase == "idle")
    {
      bool allFree = executor.Waiting() > 0 && executor.Waiting() == Living() && Squads() == Counted();
      if (!allFree && waited < IDLE_SECONDS) return;
      Check(allFree, "once the task is gone every squad that lives is free", Squads() + "; the executor: " + Counted());
      Reach(now);
      return;
    }
    if (phase == "reach")
    {
      if (!bridge.registry.InRadioRange(point))
      {
        if (waited < REACH_SECONDS) return;
        Unproven("`held` counts a control point the faction took", StavkaHqSquads.BaseLabel(point) + " did not come into the faction's radio reach");
        Finish("complete");
        return;
      }
      // The game's own owner change.
      point.SetFaction(faction);
      Enter("point", now);
      return;
    }
    if (phase == "point")
    {
      tries++;
      bool counted = Victory() == Rule() + "}" && faction.GetControlPointsHeld() == 1;
      if (!counted && tries < TRIES) return;
      Check(counted, "the faction takes a control point its radio reaches, and `held` is the game's count, 1", StavkaHqSquads.BaseLabel(point) + "; " + Victory() + "; the game: " + faction.GetControlPointsHeld().ToString());
      if (far == point || bridge.registry.InRadioRange(far))
      {
        Unproven("a control point out of the faction's radio reach is not counted", "the run found none out of reach");
        Finish("complete");
        return;
      }
      far.SetFaction(faction);
      Enter("far", now);
      return;
    }
    if (phase == "far")
    {
      if (bridge.registry.InRadioRange(far))
      {
        Unproven("a control point out of the faction's radio reach is not counted", StavkaHqSquads.BaseLabel(far) + " came into reach");
        Finish("complete");
        return;
      }
      bool unheard = StavkaHqSquads.OwnerOf(far) == engine && Victory() == Rule() + "}" && faction.GetControlPointsHeld() == 1;
      Check(unheard, "a control point it holds out of its radio's reach is not counted, as the game does not count it", StavkaHqSquads.BaseLabel(far) + "; " + Victory() + "; the game: " + faction.GetControlPointsHeld().ToString());
      Finish("complete");
    }
  }

  // The control point nearest the HQ is brought into the faction's radio
  // reach: the HQ's radio is made to reach that far (StavkaRangeNow,
  // StavkaEvidence.c), as no control point is in it at the start.
  void Reach(float now)
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = Bases();
    vector from = home.GetOwner().GetOrigin();
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base.IsControlPoint() || !base.IsInitialized() || StavkaHqSquads.OwnerOf(base) == engine) continue;
      float away = vector.DistanceXZ(base.GetOwner().GetOrigin(), from);
      if (!point || away < vector.DistanceXZ(point.GetOwner().GetOrigin(), from)) point = base;
      if (!far || away > vector.DistanceXZ(far.GetOwner().GetOrigin(), from)) far = base;
    }
    if (!point)
    {
      Unproven("`held` counts a control point the faction took", "the map has no control point to take");
      Finish("complete");
      return;
    }
    if (!bridge.registry.InRadioRange(point)) home.StavkaRangeNow(vector.DistanceXZ(point.GetOwner().GetOrigin(), from) + 10);
    Enter("reach", now);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-facts-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"faction\":" + StavkaWire.Quote(engine)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqFactsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}
