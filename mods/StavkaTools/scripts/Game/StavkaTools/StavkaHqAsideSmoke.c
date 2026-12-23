// The run of where squads stand up beside a respawn point (StavkaHqSquads.Aside)
// at every base of a map, enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeHqAside 1
// on any Conflict world. No seat, network, credentials or players; three
// minutes and two more for every eight bases.
//
// A fire team of the game's stands up at each base's place and is sent to the
// nearest other base. One that does not set out may have no way there: it is
// sent to a place players respawn at, which its base's players leave as well.
// Nothing harms the teams, neither mines on the way nor the patrols.
// For each it logs what is wrong with the places round the
// respawn point that the game's own search for open ground accepts.
// The result is $profile:stavka-hq-aside-smoke-result.json.

class StavkaHqAsidePlace
{
  string label;
  bool barracks;
  SCR_CampaignMilitaryBaseComponent base;
  vector target;
  vector at;
  // A place players of the base spawn at.
  vector home;
  SCR_AIGroup group;
  AIWaypoint waypoint;
  int alive;
  // Who has left the place, and who got on the way to the other base or to `home`.
  ref set<AIAgent> gone = new set<AIAgent>();
  ref set<AIAgent> onWay = new set<AIAgent>();
  // Where the others are.
  string behind;
}

class StavkaHqAsideSmoke
{
  static const float SETTLE_SECONDS = 30;
  // The navmesh round every respawn point is streamed in, and every place
  // chosen again now and then: a place is judged once its tile is there.
  static const float NAVMESH_SECONDS = 60;
  static const float ASK_SECONDS = 5;
  static const int BATCH = 8;
  static const float MARCH_SECONDS = 120;
  static const float MARCH_METRES = 60;
  static const float OFF_METRES = 20;
  static const float HOME_SECONDS = 60;
  static const float HOME_METRES = 20;
  static const float CLEAR_METRES = 20;
  static const float SPAWN_METRES = 130;
  static const float WALL_SECONDS = 25 * 60;
  // Of the side that holds the bases when a match begins: nobody shoots at it.
  static const ResourceName SQUAD = "{5BEA04939D148B1D}Prefabs/Groups/INDFOR/Group_FIA_FireTeam.et";
  static const int SOLDIERS = 5;

  ref array<ref StavkaHqAsidePlace> places = {};
  ref array<string> results = {};
  bool failed;
  bool done;
  float startedAt = -1;
  float lastStep;
  // settle | navmesh | march | home
  string phase = "settle";
  float phaseAt;
  float askedAt;
  int next;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqAside", value) && value == "1";
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqAsideSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqAsideSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Collect()
  {
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(bases);
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base.IsInitialized() || !base.GetSpawnPoint()) continue;
      StavkaHqAsidePlace place = new StavkaHqAsidePlace();
      place.base = base;
      place.label = StavkaHqSquads.BaseLabel(base);
      place.barracks = base.IsHQ() || base.GetServiceByType(SCR_EServicePointType.BARRACKS) != null;
      vector here = base.GetOwner().GetOrigin();
      foreach (SCR_CampaignMilitaryBaseComponent other : bases)
      {
        vector there = other.GetOwner().GetOrigin();
        if (other != base && (place.target == vector.Zero || vector.DistanceXZ(there, here) < vector.DistanceXZ(place.target, here))) place.target = there;
      }
      places.Insert(place);
      Around(place);
    }
  }

  // The places the game's search accepts round the respawn point, and what is
  // wrong with them. Asks for the navmesh tiles of all.
  string Around(StavkaHqAsidePlace place)
  {
    vector middle = place.base.GetSpawnPoint().GetOrigin();
    int accepted;
    int water;
    int slope;
    int off;
    for (int ring = 0; ring < 3; ring++)
    {
      for (int turn = 0; turn < 8; turn++)
      {
        vector asked = middle + StavkaHqConstruction.Rotate("0 0 1", turn * 45) * (StavkaHqSquads.ASIDE_METRES + ring * StavkaHqSquads.ASIDE_STEP);
        asked[1] = GetGame().GetWorld().GetSurfaceY(asked[0], asked[2]);
        vector found;
        if (!SCR_WorldTools.FindEmptyTerrainPosition(found, asked, StavkaHqSquads.ASIDE_SEARCH, StavkaHqSquads.SPAWN_CLEAR, 2)) continue;
        accepted++;
        string land = StavkaHqConstruction.LandRefusal(found);
        if (land == "water") water++;
        else if (land == "slope") slope++;
        else if (!StavkaHqSquads.CanLeave(found)) off++;
      }
    }
    return accepted.ToString() + " of 24 places are open ground to the game, of these " + water.ToString() + " water, " + slope.ToString() + " steep and " + off.ToString() + " off the navmesh";
  }

  void Send(StavkaHqAsidePlace place, vector goal)
  {
    if (place.waypoint) SCR_EntityHelper.DeleteEntityAndChildren(place.waypoint);
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = goal;
    Resource order = Resource.Load(StavkaHqSquads.WP_SEIZE);
    AIWaypoint waypoint = AIWaypoint.Cast(GetGame().SpawnEntityPrefab(order, GetGame().GetWorld(), parameters));
    waypoint.SetCompletionRadius(5);
    place.waypoint = waypoint;
    place.group.AddWaypoint(waypoint);
  }

  void Stand(StavkaHqAsidePlace place)
  {
    SCR_SpawnPoint respawn = place.base.GetSpawnPoint();
    string around = Around(place);
    place.at = StavkaHqSquads.Aside(respawn, place.target);
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = place.at;
    Resource squad = Resource.Load(SQUAD);
    SCR_AIGroup group = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(squad, GetGame().GetWorld(), parameters));
    place.group = group;
    if (!Check(group != null, "a fire team stands up at " + place.label)) return;
    Send(place, StavkaHqSquads.OpenGround(place.target, StavkaHqSquads.SPAWN_SEARCH, StavkaHqSquads.SPAWN_CLEAR));
    vector angles;
    vector home;
    respawn.GetPositionAndRotation(home, angles);
    place.home = home;
    float beside = vector.DistanceXZ(place.at, respawn.GetOrigin());
    float clear = beside;
    array<SCR_SpawnPositionComponent> positions = {};
    SCR_SpawnPositionComponentManager manager = SCR_SpawnPositionComponentManager.GetInstance(false);
    if (manager) manager.GetSpawnPositionsInRange(place.at, 300, positions);
    foreach (SCR_SpawnPositionComponent position : positions) clear = Math.Min(clear, vector.DistanceXZ(place.at, position.GetOwner().GetOrigin()));
    string kind = "";
    if (place.barracks) kind = ", recruits";
    string land = StavkaHqConstruction.LandRefusal(place.at);
    bool loaded = GetGame().GetAIWorld().GetNavmeshWorldComponent("Soldiers").IsTileLoaded(place.at);
    bool leaves = StavkaHqSquads.CanLeave(place.at);
    Check(land.IsEmpty() && loaded && leaves && clear >= CLEAR_METRES && beside <= SPAWN_METRES, "a squad's place at " + place.label + kind + " is dry, not steep, on the navmesh and clear of the respawn places",
      place.at.ToString() + ", " + Math.Round(beside).ToString() + " m from the respawn point, " + Math.Round(clear).ToString() + " m from the nearest of " + positions.Count().ToString() + " spawn places, land '" + land + "', navmesh loaded " + loaded.ToString() + ", can leave " + leaves.ToString() + "; " + around);
  }

  // Did all of them get on their way?
  bool Away(StavkaHqAsidePlace place)
  {
    place.alive = 0;
    place.behind = "";
    array<AIAgent> agents = {};
    if (place.group) place.group.GetAgents(agents);
    foreach (AIAgent agent : agents)
    {
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(agent.GetControlledEntity());
      if (!StavkaHqSquads.Alive(soldier)) continue;
      // The ground is the subject, not what lies or shoots on the way.
      soldier.GetDamageManager().EnableDamageHandling(false);
      place.alive++;
      vector stands = soldier.GetOrigin();
      float walked = vector.DistanceXZ(stands, place.at);
      if (walked >= OFF_METRES) place.gone.Insert(agent);
      if (walked >= MARCH_METRES || (phase == "home" && vector.DistanceXZ(stands, place.home) <= HOME_METRES)) place.onWay.Insert(agent);
      if (place.onWay.Contains(agent)) continue;
      float above = stands[1] - GetGame().GetWorld().GetSurfaceY(stands[0], stands[2]);
      place.behind += "; one is " + Math.Round(walked).ToString() + " m from the place at " + stands.ToString() + ", " + (Math.Round(above * 10) * 0.1).ToString() + " m above the ground";
    }
    return place.onWay.Count() == SOLDIERS;
  }

  // The place let them out: all of them left it, and all but one got on the way.
  // That one hangs on something farther on, which is no fault of the place.
  bool LetOut(notnull StavkaHqAsidePlace place)
  {
    return place.alive == SOLDIERS && place.gone.Count() == SOLDIERS && place.onWay.Count() >= SOLDIERS - 1;
  }

  string Told(notnull StavkaHqAsidePlace place)
  {
    return place.alive.ToString() + " soldiers, " + place.gone.Count().ToString() + " left the place, " + place.onWay.Count().ToString() + " got on the way" + place.behind;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    float now = StavkaHqSquads.Now();
    if (startedAt < 0) { startedAt = now; phaseAt = now; lastStep = now; }
    if (now - lastStep < 1) return;
    lastStep = now;
    if (now - startedAt > WALL_SECONDS) { Check(false, "the run ends in time", "base " + next.ToString()); Finish("wall"); return; }
    float waited = now - phaseAt;
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      Collect();
      phase = "navmesh";
      phaseAt = now;
      return;
    }
    if (phase == "navmesh")
    {
      if (now - askedAt >= ASK_SECONDS)
      {
        askedAt = now;
        foreach (StavkaHqAsidePlace asked : places) StavkaHqSquads.Aside(asked.base.GetSpawnPoint(), asked.target);
      }
      if (waited < NAVMESH_SECONDS) return;
      Batch(now);
      return;
    }
    bool all = true;
    bool march = phase == "march";
    bool late = !march || waited >= MARCH_SECONDS;
    for (int i = next; i < next + BATCH && i < places.Count(); i++)
    {
      if (!Away(places[i]) && !(late && LetOut(places[i]))) all = false;
    }
    if (!all && march && late)
    {
      phase = "home";
      phaseAt = now;
      for (int k = next; k < next + BATCH && k < places.Count(); k++)
      {
        if (!places[k].group || LetOut(places[k])) continue;
        Print("[StavkaHqAsideSmoke] " + places[k].label + ": " + Told(places[k]) + " to the nearest base, " + Math.Round(vector.DistanceXZ(places[k].at, places[k].target)).ToString() + " m off, after " + Math.Round(waited).ToString() + " s; sent to " + places[k].home.ToString() + ", where players respawn.", LogLevel.NORMAL);
        Send(places[k], places[k].home);
      }
      return;
    }
    if (!all && (march || waited < HOME_SECONDS)) return;
    for (int j = next; j < next + BATCH && j < places.Count(); j++)
    {
      StavkaHqAsidePlace place = places[j];
      Check(LetOut(place), "its soldiers leave " + place.label, Told(place));
      if (place.group) SCR_EntityHelper.DeleteEntityAndChildren(place.group);
    }
    next += BATCH;
    if (next >= places.Count()) { Finish("complete"); return; }
    Batch(now);
  }

  void Batch(float now)
  {
    phase = "march";
    phaseAt = now;
    for (int i = next; i < next + BATCH && i < places.Count(); i++) Stand(places[i]);
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-aside-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqAsideSmoke] DONE " + status + " (" + why + ", " + places.Count().ToString() + " bases)", LogLevel.NORMAL);
  }
}
