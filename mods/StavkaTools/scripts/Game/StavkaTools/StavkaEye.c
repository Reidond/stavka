// A player far away, beside any run on the HQ seat, enabled by
//   -stavkaSmoke 1 -stavkaSmokeEye 1
//
// A server without a player has no observer, and then the engine keeps every
// soldier awake. In a match it switches off a soldier who is more than about
// 1 km from every player (the maximum LOD: no walking, no shooting, no driving).
// This puts one of the engine's own temporary observers 4 km from the nearest
// base within 3 km of the seats' headquarters, and logs how long a soldier of a
// seat's squads was switched off, by what the squad did then:
//   [StavkaEye] 24 soldiers seen, the longest switched off 1 s, ...; moving 1 s, ...
class StavkaEye
{
  static const int OBSERVER = 1178686020;
  static const float AWAY_METRES = 4000;
  static const float LOG_SECONDS = 30;
  // The seat looks after its squads once a second.
  static const float AWAKE_SECONDS = 3;

  ref array<vector> places = {};
  vector eye;
  float nextAt;
  float nextLog;
  // Of each soldier now switched off, since when; and every soldier seen.
  ref map<AIAgent, float> since = new map<AIAgent, float>();
  ref set<AIAgent> seen = new set<AIAgent>();
  float longest;
  ref map<string, float> byWork = new map<string, float>();
  // How near a soldier of the seats' squads came to the observer.
  float nearest = float.MAX;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeEye", value) && value == "1";
  }

  static bool Off(notnull AIAgent agent)
  {
    return !agent.IsAIActivated() || agent.GetLOD() == AIAgent.GetMaxLOD();
  }

  // The headquarters of both sides the seats are held for, and the bases within
  // 3 km of them.
  void Open()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent home : bases)
    {
      if (!home.IsHQ() || !StavkaHq.ForFaction(StavkaHqSquads.OwnerOf(home))) continue;
      foreach (SCR_CampaignMilitaryBaseComponent base : bases)
      {
        vector at = base.GetOwner().GetOrigin();
        if (vector.DistanceXZ(at, home.GetOwner().GetOrigin()) < 3000) places.Insert(at);
      }
    }
    if (places.IsEmpty()) return;
    // The place nearest to 4 km from the nearest of them, or the farthest.
    float best = -1;
    for (int x = 400; x <= 12800; x += 400)
    {
      for (int z = 400; z <= 12800; z += 400)
      {
        float near = float.MAX;
        foreach (vector place : places) near = Math.Min(near, vector.DistanceXZ(Vector(x, 0, z), place));
        bool better = near > best;
        if (best >= AWAY_METRES) better = near >= AWAY_METRES && near < best;
        if (!better) continue;
        best = near;
        eye = Vector(x, 0, z);
      }
    }
    ObserversSystem observers = ObserversSystem.Cast(ChimeraWorld.CastFrom(GetGame().GetWorld()).FindSystem(ObserversSystem));
    observers.InsertObserverSP(OBSERVER, eye[0], eye[2], null);
    Print("[StavkaEye] an observer stands at " + eye.ToString() + ", " + Math.Round(best).ToString() + " m from the nearest base of the seats.", LogLevel.NORMAL);
  }

  // What the squad does now: its phase, and on lease who has it and how far
  // that work is.
  static string Work(string faction, StavkaHqSquad squad)
  {
    if (squad.phase != "leased") return squad.phase;
    string work = squad.lessee;
    string delivery = StavkaHqLogistics.StavkaStage(squad.id);
    if (!delivery.IsEmpty()) work += " " + delivery;
    foreach (StavkaHqBuild build : StavkaHqConstruction.ForFaction(faction).builds)
    {
      if (build.leaseHeld && build.squadId == squad.id) work += " " + build.stage;
    }
    return work;
  }

  void Update()
  {
    float now = StavkaHqSquads.Now();
    if (now < nextAt) return;
    nextAt = now + 0.5;
    if (places.IsEmpty()) Open();
    if (places.IsEmpty()) return;
    Look("US", now);
    Look("USSR", now);
    if (now < nextLog || seen.IsEmpty()) return;
    nextLog = now + LOG_SECONDS;
    Print("[StavkaEye] " + Text(), LogLevel.NORMAL);
  }

  void Look(string faction, float now)
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(faction);
    StavkaHq hq = StavkaHq.ForFaction(faction);
    if (!executor || executor.stopped || !hq || hq.seat == "player") return;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (!squad.group || squad.phase == "player") continue;
      string work = Work(faction, squad);
      float worst;
      array<AIAgent> agents = {};
      squad.group.GetAgents(agents);
      foreach (AIAgent agent : agents)
      {
        if (!agent || !StavkaHqSquads.Alive(agent.GetControlledEntity())) continue;
        seen.Insert(agent);
        nearest = Math.Min(nearest, vector.DistanceXZ(agent.GetControlledEntity().GetOrigin(), eye));
        if (!Off(agent)) { since.Remove(agent); continue; }
        if (!since.Contains(agent)) since.Set(agent, now);
        worst = Math.Max(worst, now - since.Get(agent));
      }
      longest = Math.Max(longest, worst);
      if (!byWork.Contains(work) || worst > byWork.Get(work)) byWork.Set(work, worst);
    }
  }

  string Text()
  {
    if (seen.IsEmpty()) return "no soldier yet";
    string text = seen.Count().ToString() + " soldiers seen, the longest switched off " + Math.Round(longest).ToString() + " s, " + Math.Round(nearest).ToString() + " m or more from the observer;";
    foreach (string work, float worst : byWork)
    {
      text += " " + work + " " + Math.Round(worst).ToString() + " s,";
    }
    return text;
  }
}

modded class StavkaHqLogistics
{
  // The stage of the delivery that has the squad on lease, or "".
  static string StavkaStage(string squadId)
  {
    if (!s_Instance) return "";
    foreach (string key, StavkaHqDelivery delivery : s_Instance.m_Deliveries)
    {
      if (delivery.leased && delivery.squadId == squadId) return delivery.stage;
    }
    return "";
  }

  // A delivery takes the group and lets go of it, with its own switch.
  static void StavkaTakeAndLetGo(SCR_AIGroup group)
  {
    StavkaHqDelivery delivery = new StavkaHqDelivery();
    delivery.group = group;
    PreventMaxLOD(delivery);
    AllowMaxLOD(delivery);
  }
}
