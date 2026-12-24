// How long one capture takes with and without the radio antenna the bridge
// places at a base (StavkaGroups.EnsureAntenna): `-stavkaSmoke 1
// -stavkaSmokeCaptureTime 1`, on Conflict Arland. One squad of the commander's
// stands inside the capture area of the nearest base it can take; the base is
// given to the other playable faction again before every capture, so the same
// soldiers take the same base each time. In order:
//
//   none      the base has no antenna, and no other base of its owner has one;
//   antenna   the bridge placed the antenna at this base;
//   network   its owner also holds the NEIGHBOURS nearest bases, none with one;
//   everyone  the same bases, each with the antenna the bridge placed;
//   again     as `none`, to show what the order of the cases is worth.
//
// The seconds are from the engine's capture start to its change of owner, and
// `planned` is the engine's own timer. No network, no credentials; the result
// is $profile:stavka-capture-time-result.json.
class StavkaCaptureTime
{
  static const float SETTLE = 15;
  static const float LONGEST = 600;
  static const int NEIGHBOURS = 2;

  static ref array<string> CASES = {"none", "antenna", "network", "everyone", "again"};

  ref StavkaConfig config;
  ref StavkaGroups registry;
  string target;
  ref array<string> neighbours = {};
  int stage;
  int index;
  float stageAt;
  float refreshAt;
  float startedAt;
  float planned;
  int soldiers;
  int services;
  int connections;
  int lowest = 1000;
  ref array<string> rows = {};
  bool done;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeCaptureTime", value) && value == "1";
  }

  void Say(string text)
  {
    Print("[StavkaCaptureTime] " + text, LogLevel.NORMAL);
  }

  SCR_CampaignFaction Side(string key)
  {
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(key));
  }

  void Go(int next, float now)
  {
    stage = next;
    stageAt = now;
  }

  void Begin()
  {
    config = new StavkaConfig();
    config.sessionId = "native-capture-time";
    config.missionId = "native-arland";
    config.epoch = 1;
    config.manpower = 100;
    config.ConfigureTemplates();
    registry = new StavkaGroups(config);
    registry.raiseAnywhere = true;
  }

  // The base and its neighbours are the other side's, with an antenna each or
  // none; nobody can take a base while the switch is off.
  void Prepare()
  {
    string name = CASES[index];
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = false;
    foreach (string id, IEntity antenna : registry.antennas)
    {
      if (antenna) SCR_EntityHelper.DeleteEntityAndChildren(antenna);
    }
    registry.antennas.Clear();
    registry.antennaTries.Clear();
    registry.antennaRetry.Clear();
    bool network = name == "network" || name == "everyone";
    SCR_CampaignFaction other = Side(Other());
    registry.bases.Get(target).SetFaction(other);
    foreach (string near : neighbours)
    {
      if (network) registry.bases.Get(near).SetFaction(other);
      else registry.bases.Get(near).SetFaction(Side("FIA"));
    }
  }

  string Other()
  {
    if (config.engineFaction == "USSR") return "US";
    return "USSR";
  }

  // As the bridge does it, in the same tick the switch goes on, but before the
  // engine looks at the base again.
  void Antennas()
  {
    string name = CASES[index];
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = true;
    if (name == "antenna" || name == "everyone") registry.EnsureAntenna(target, registry.bases.Get(target));
    if (name == "everyone")
    {
      foreach (string near : neighbours) registry.EnsureAntenna(near, registry.bases.Get(near));
    }
    SCR_CampaignSeizingComponent.s_bStavkaAISeizing = false;
  }

  int Inside(StavkaManagedGroup squad, SCR_CampaignSeizingComponent seizing)
  {
    array<AIAgent> agents = {};
    squad.entity.GetAgents(agents);
    int count;
    foreach (AIAgent agent : agents)
    {
      if (agent && agent.GetControlledEntity() && vector.DistanceXZ(agent.GetControlledEntity().GetOrigin(), registry.objectives.Get(target).position) < seizing.GetRadius() - 5) count++;
    }
    return count;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (!registry) { Begin(); return; }
    float now = registry.Now();
    if (now < refreshAt) return;
    refreshAt = now + 0.25;
    // The bridge's own refresh would place the antennas the case leaves out.
    if (stage < 2) registry.Refresh();
    if (stage == 0)
    {
      SCR_CampaignMilitaryBaseComponent home;
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
      {
        if (base.IsHQ() && registry.objectives.Get(id).status == "friendly") home = base;
      }
      if (!home) { if (now > 90) Finish("no headquarters"); return; }
      target = Nearest(home.GetOwner().GetOrigin(), true);
      if (target.IsEmpty()) { if (now > 90) Finish("no base in radio range"); return; }
      while (neighbours.Count() < NEIGHBOURS)
      {
        string near = Nearest(registry.objectives.Get(target).position, false);
        if (near.IsEmpty()) break;
        neighbours.Insert(near);
      }
      StavkaCommand spawn = new StavkaCommand();
      spawn.id = "capture-squad";
      spawn.kind = "spawn_group";
      spawn.templateName = "infantry_squad";
      spawn.position = registry.objectives.Get(target).position;
      spawn.hasPosition = true;
      spawn.valid = true;
      registry.Execute(spawn);
      string others;
      foreach (string other : neighbours) others += " " + other;
      Say("target " + target + ", its owner's other bases" + others + ": " + registry.DescribeBase(target));
      Go(1, now);
      return;
    }
    StavkaManagedGroup squad = registry.groups.Get("g-capture-squad");
    SCR_CampaignMilitaryBaseComponent base = registry.bases.Get(target);
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(base);
    if (!squad || !squad.entity) { Finish("the squad was lost"); return; }
    if (stage == 1)
    {
      if (now - stageAt > 90) { Finish("the squad did not stand in the capture area"); return; }
      if (squad.state.current < 6 || Inside(squad, seizing) < squad.state.current) return;
      soldiers = squad.state.current;
      // They stay: no order, and no task that walks them out of the area.
      Prepare();
      Go(2, now);
      return;
    }
    if (stage == 2)
    {
      // The engine takes the new owner in, then the antennas, then the radios.
      if (now - stageAt < SETTLE) return;
      Antennas();
      Go(3, now);
      return;
    }
    if (stage == 3)
    {
      if (now - stageAt < SETTLE) return;
      seizing.StavkaFreshTimer();
      SCR_CampaignSeizingComponent.s_bStavkaAISeizing = true;
      startedAt = 0;
      Go(4, now);
      return;
    }
    if (stage == 4)
    {
      if (now - stageAt > LONGEST) { Finish("case " + CASES[index] + " was not over after " + LONGEST.ToString() + " s: " + registry.DescribeBase(target)); return; }
      lowest = Math.Min(lowest, Inside(squad, seizing));
      if (startedAt == 0)
      {
        if (!base.IsBeingCaptured()) return;
        startedAt = now;
      }
      // Read while it runs: the timer changes with the soldiers in the area.
      float timer = seizing.StavkaPlanned(services, connections);
      if (timer > 0) planned = timer;
      if (!base.GetFaction() || base.GetFaction().GetFactionKey() != config.engineFaction) return;
      string row = "{\"case\":" + StavkaWire.Quote(CASES[index]) + ",\"seconds\":" + (now - startedAt).ToString(-1, 1) + ",\"planned\":" + planned.ToString(-1, 1);
      row += ",\"soldiers\":" + soldiers.ToString() + ",\"lowest_inside\":" + lowest.ToString() + ",\"services\":" + services.ToString() + ",\"radio_connections\":" + connections.ToString();
      row += ",\"range\":" + Math.Round(base.GetRadioRange()).ToString() + "}";
      rows.Insert(row);
      Say("RESULT " + row);
      lowest = 1000;
      planned = 0;
      index++;
      if (index >= CASES.Count()) { Finish(""); return; }
      Prepare();
      Go(2, now);
    }
  }

  // The nearest base that is not a headquarters nor chosen yet; `takeable`
  // asks for one the commander's network reaches.
  string Nearest(vector from, bool takeable)
  {
    string found;
    float nearest = 100000;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
    {
      if (base.IsHQ() || id == target || neighbours.Contains(id) || !StavkaGroups.Seizing(base)) continue;
      if (takeable && !registry.CanTakeNow(base)) continue;
      float distance = vector.DistanceXZ(from, base.GetOwner().GetOrigin());
      if (distance < nearest) { nearest = distance; found = id; }
    }
    return found;
  }

  void Finish(string problem)
  {
    done = true;
    string status = "passed";
    if (!problem.IsEmpty()) { status = "failed"; Say("FAIL " + problem); }
    string all;
    foreach (string row : rows)
    {
      if (!all.IsEmpty()) all += ",";
      all += row;
    }
    string result = "{\"schema_version\":1,\"status\":" + StavkaWire.Quote(status) + ",\"problem\":" + StavkaWire.Quote(problem)
      + ",\"engine_version\":" + StavkaWire.Quote(GetGame().GetBuildVersion()) + ",\"base\":" + StavkaWire.Quote(target) + ",\"captures\":[" + all + "]}";
    FileHandle file = FileIO.OpenFile("$profile:stavka-capture-time-result.json", FileMode.WRITE);
    if (file) { file.Write(result); file.Close(); }
    Say("DONE " + result);
  }
}

modded class SCR_CampaignSeizingComponent
{
  // The next capture starts from nothing, not from what an earlier one left.
  void StavkaFreshTimer()
  {
    m_fInterruptedCaptureDuration = 0;
    m_fInterruptedCaptureTimestamp = null;
  }

  // The engine's timer of the capture that runs, in seconds, 0 when none does,
  // with what lengthens it: the base's services that count and the radios of
  // its owner that reach it (RefreshSeizingTimer).
  float StavkaPlanned(out int servicesCount, out int radios)
  {
    if (m_fSeizingStartTimestamp == 0 || m_fSeizingEndTimestamp == 0) return 0;
    array<SCR_EServicePointType> types = {
      SCR_EServicePointType.ARMORY, SCR_EServicePointType.HELIPAD, SCR_EServicePointType.BARRACKS, SCR_EServicePointType.RADIO_ANTENNA,
      SCR_EServicePointType.FIELD_HOSPITAL, SCR_EServicePointType.LIGHT_VEHICLE_DEPOT, SCR_EServicePointType.HEAVY_VEHICLE_DEPOT
    };
    servicesCount = 0;
    foreach (SCR_EServicePointType type : types)
    {
      if (m_Base.GetServiceDelegateByType(type)) servicesCount++;
    }
    radios = 0;
    SCR_CoverageRadioComponent radio = SCR_CoverageRadioComponent.Cast(m_Base.GetOwner().FindComponent(SCR_CoverageRadioComponent));
    SCR_CampaignFaction owner = m_Base.GetCampaignFaction();
    if (radio && owner && owner.IsPlayable()) radios = radio.GetRadiosInRangeOfCount(owner.GetFactionRadioEncryptionKey());
    return m_fSeizingEndTimestamp.DiffMilliseconds(m_fSeizingStartTimestamp) / 1000;
  }
}
