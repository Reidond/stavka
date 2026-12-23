// What a test needs to know about the players, for the player tool
// (host/README.md, "Playing it"): written by the server, enabled only by the
// authority's start parameter
//   -stavkaReport 1
// It reads and writes a file, and changes nothing in the world.
//
// $profile:stavka-report.jsonl gets one line of JSON after another:
//   "kind":"player"  ten times a second for every connected player: where they
//                    are, where they look, their side, group and vehicle
//   "kind":"world"   once a second: every live task of the sides, who has the
//                    commander role, Stavka's squads and what they do, and the
//                    soldiers, vehicles and command post signs near a player
// Players are written by their session number, never by name. Angles are
// compass bearings in degrees, places are world metres, `t` is the world's
// clock in seconds and `utc` the host's.
//
// On the player's own machine it only prints, in the game's console log, what
// the map's commander line says each time that changes, and what it is made of.
class StavkaReporter
{
  static const float PLAYER_SECONDS = 0.1;
  static const float WORLD_SECONDS = 1;
  static const float NEAR = 60;

  protected ref FileHandle file;
  protected float nextPlayer;
  protected float nextWorld;
  // The entities of the sphere query at hand.
  protected ref array<IEntity> found = {};

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaReport", value) && value == "1";
  }

  void StavkaReporter()
  {
    file = FileIO.OpenFile("$profile:stavka-report.jsonl", FileMode.WRITE);
    if (!file) Print("[StavkaReporter] cannot write its file.", LogLevel.ERROR);
  }

  void Update()
  {
    if (!file) return;
    float now = GetGame().GetWorld().GetWorldTime() / 1000;
    if (now < nextPlayer) return;
    nextPlayer = now + PLAYER_SECONDS;
    PlayerManager players = GetGame().GetPlayerManager();
    array<int> ids = {};
    players.GetPlayers(ids);
    foreach (int id : ids) Line(now, "player", Player(players, id));
    if (now < nextWorld) return;
    nextWorld = now + WORLD_SECONDS;
    Line(now, "world", World(players, ids));
  }

  protected void Line(float now, string kind, string rest)
  {
    file.WriteLine("{\"kind\":\"" + kind + "\",\"t\":" + now.ToString() + ",\"utc\":" + System.GetUnixTime().ToString() + "," + rest + "}");
  }

  protected static string Place(vector at)
  {
    return "[" + Round(at[0]) + "," + Round(at[1]) + "," + Round(at[2]) + "]";
  }

  protected static string Round(float value)
  {
    return (Math.Round(value * 100) / 100).ToString();
  }

  // A direction as a compass bearing, 0 north, 90 east.
  protected static float Bearing(vector way)
  {
    float bearing = Math.Atan2(way[0], way[2]) * Math.RAD2DEG;
    if (bearing < 0) bearing += 360;
    return bearing;
  }

  protected static string Text(string value)
  {
    return StavkaWire.Quote(value);
  }

  protected static string Bool(bool value)
  {
    if (value) return "true";
    return "false";
  }

  protected string Player(PlayerManager players, int id)
  {
    string faction;
    Faction side = SCR_FactionManager.SGetPlayerFaction(id);
    if (side) faction = side.GetFactionKey();
    string text = "\"id\":" + id.ToString() + ",\"faction\":" + Text(faction);
    text += Group(id);
    SCR_ChimeraCharacter body = SCR_ChimeraCharacter.Cast(players.GetPlayerControlledEntity(id));
    if (!body) return text + ",\"deployed\":false,\"alive\":false";
    CharacterControllerComponent controller = body.GetCharacterController();
    text += ",\"deployed\":true,\"alive\":" + Bool(controller && !controller.IsDead());
    text += ",\"at\":" + Place(body.GetOrigin()) + ",\"body\":" + Round(Bearing(body.GetWorldTransformAxis(2)));
    AimingComponent head = body.GetHeadAimingComponent();
    if (head)
    {
      vector looks = head.GetAimingDirectionWorld();
      text += ",\"looks\":" + Round(Bearing(looks)) + ",\"up\":" + Round(Math.Asin(Math.Clamp(looks[1], -1, 1)) * Math.RAD2DEG);
    }
    IEntity vehicle = CompartmentAccessComponent.GetVehicleIn(body);
    if (!vehicle) return text + ",\"vehicle\":null";
    Physics physics = vehicle.GetPhysics();
    float speed;
    if (physics) speed = physics.GetVelocity().Length();
    return text + ",\"vehicle\":{\"name\":" + Text(Name(vehicle)) + ",\"heading\":" + Round(Bearing(vehicle.GetWorldTransformAxis(2))) + ",\"speed\":" + Round(speed) + "}";
  }

  protected string Group(int id)
  {
    SCR_GroupsManagerComponent manager = SCR_GroupsManagerComponent.GetInstance();
    SCR_AIGroup group;
    if (manager) group = manager.GetPlayerGroup(id);
    if (!group) return ",\"group\":null";
    int soldiers;
    SCR_AIGroup recruits = group.GetSlave();
    if (recruits) soldiers = recruits.GetAgentsCount();
    return ",\"group\":{\"id\":" + group.GetGroupID().ToString() + ",\"leader\":" + Bool(group.IsPlayerLeader(id))
      + ",\"players\":" + group.GetPlayerCount().ToString() + ",\"recruits\":" + soldiers.ToString() + "}";
  }

  protected static string Name(IEntity entity)
  {
    string path = entity.GetPrefabData().GetPrefabName();
    return FilePath.StripExtension(FilePath.StripPath(path));
  }

  protected string World(PlayerManager players, notnull array<int> ids)
  {
    string text = "\"commander\":{";
    string tasks;
    string squads;
    foreach (int index, string key : {"US", "USSR"})
    {
      if (index > 0) text += ",";
      text += "\"" + key + "\":" + Commander(key);
      tasks = Append(tasks, Tasks(key));
      squads = Append(squads, Squads(key));
    }
    string near;
    foreach (int id : ids)
    {
      IEntity body = players.GetPlayerControlledEntity(id);
      if (!body) continue;
      near = Append(near, Near(body, players));
    }
    return text + "},\"bases\":[" + Bases() + "],\"tasks\":[" + tasks + "],\"squads\":[" + squads + "],\"near\":[" + near + "]";
  }

  protected static string Append(string list, string more)
  {
    if (list.IsEmpty() || more.IsEmpty()) return list + more;
    return list + "," + more;
  }

  // Every base a side holds, by its name on the map.
  protected string Bases()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.Cast(GetGame().GetGameMode());
    if (!campaign || !campaign.GetBaseManager()) return "";
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    string text;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (!base || !base.GetFaction() || !base.GetOwner()) continue;
      text = Append(text, "{\"name\":" + Text(WidgetManager.Translate(base.GetBaseName())) + ",\"faction\":" + Text(base.GetFaction().GetFactionKey())
        + ",\"at\":" + Place(base.GetOwner().GetOrigin()) + "}");
    }
    return text;
  }

  // The role's holder: a player's number, 0 for nobody (Stavka or the game's
  // own AI has the seat then; the squads and tasks say which).
  protected string Commander(string key)
  {
    SCR_Faction side = SCR_Faction.Cast(GetGame().GetFactionManager().GetFactionByKey(key));
    if (!side) return "null";
    int holder = side.GetCommanderId();
    if (holder < 0) holder = 0;
    return holder.ToString();
  }

  protected string Tasks(string key)
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return "";
    array<SCR_Task> tasks = {};
    system.GetTasksByState(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, key);
    string text;
    foreach (SCR_Task task : tasks)
    {
      text = Append(text, "{\"id\":" + Text(task.GetTaskID()) + ",\"faction\":\"" + key + "\",\"title\":" + Text(task.GetTaskName())
        + ",\"state\":" + Text(typename.EnumToString(SCR_ETaskState, task.GetTaskState())) + ",\"assignees\":" + task.GetTaskAssigneeCount().ToString()
        + ",\"at\":" + Place(task.GetOrigin()) + "}");
    }
    return text;
  }

  protected string Squads(string key)
  {
    StavkaHqSquads executor = StavkaHqSquads.Running(key);
    if (!executor) return "";
    string text;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      string at = "null";
      if (!squad.members.IsEmpty() && squad.members[0]) at = Place(squad.members[0].GetOrigin());
      text = Append(text, "{\"id\":" + Text(squad.id) + ",\"faction\":\"" + key + "\",\"phase\":" + Text(squad.phase) + ",\"task\":" + Text(squad.taskId)
        + ",\"alive\":" + squad.alive.ToString() + ",\"at\":" + at + "}");
    }
    return text;
  }

  protected bool Keep(IEntity entity)
  {
    if (SCR_ChimeraCharacter.Cast(entity) || Vehicle.Cast(entity) || entity.FindComponent(SCR_FactionCommanderSignupComponent)) found.Insert(entity);
    return true;
  }

  protected string Near(notnull IEntity body, PlayerManager players)
  {
    found.Clear();
    GetGame().GetWorld().QueryEntitiesBySphere(body.GetOrigin(), NEAR, Keep);
    string text;
    foreach (IEntity entity : found)
    {
      if (entity == body) continue;
      string line = "{\"at\":" + Place(entity.GetOrigin());
      SCR_ChimeraCharacter soldier = SCR_ChimeraCharacter.Cast(entity);
      if (soldier)
      {
        CharacterControllerComponent controller = soldier.GetCharacterController();
        if (!controller || controller.IsDead()) continue;
        line += ",\"what\":\"soldier\",\"faction\":" + Text(soldier.GetFactionKey()) + ",\"player\":" + players.GetPlayerIdFromControlledEntity(entity).ToString()
          + ",\"squad\":" + Text(SquadOf(entity)) + ",\"recruited\":" + Bool(Recruited(entity)) + ",\"riding\":" + Bool(CompartmentAccessComponent.GetVehicleIn(soldier) != null);
      }
      else if (Vehicle.Cast(entity)) line += ",\"what\":\"vehicle\",\"name\":" + Text(Name(entity)) + ",\"heading\":" + Round(Bearing(entity.GetWorldTransformAxis(2)));
      else line += ",\"what\":\"sign\",\"heading\":" + Round(Bearing(entity.GetWorldTransformAxis(2)));
      text = Append(text, line + "}");
    }
    return text;
  }

  // Stavka's squad a soldier belongs to, or that a player recruited them from.
  protected static string SquadOf(IEntity soldier)
  {
    foreach (string key : {"US", "USSR"})
    {
      StavkaHqSquads executor = StavkaHqSquads.Running(key);
      if (!executor) continue;
      foreach (StavkaHqSquad squad : executor.squads)
      {
        if (squad.members.Contains(soldier) || squad.detached.Contains(soldier)) return squad.id;
      }
    }
    return "";
  }

  // Whether a player has the soldier in their own group now: the game keeps
  // recruits in a group of their own that has the player's as its master.
  protected static bool Recruited(notnull IEntity soldier)
  {
    AIControlComponent control = AIControlComponent.Cast(soldier.FindComponent(AIControlComponent));
    if (!control || !control.GetControlAIAgent()) return false;
    SCR_AIGroup group = SCR_AIGroup.Cast(control.GetControlAIAgent().GetParentGroup());
    return group && group.GetMaster() != null;
  }
}

modded class SCR_CampaignMapInfoDisplay
{
  protected string m_sStavkaReported;

  override void UpdateHUDValues()
  {
    super.UpdateHUDValues();
    if (!m_wCommanderName || !m_wCommanderNameWrapper) return;
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!faction) return;
    string reads = "a player's name";
    if (faction.IsAICommander()) reads = "\"" + m_wCommanderName.GetText() + "\"";
    string now = "shown " + m_wCommanderNameWrapper.IsVisible().ToString() + ", reads " + reads
      + "; AI commander " + faction.IsAICommander().ToString() + ", holder " + faction.GetCommanderId().ToString();
    if (now == m_sStavkaReported) return;
    m_sStavkaReported = now;
    Print("[StavkaReporter] the map's commander line: " + now, LogLevel.NORMAL);
  }
}

// `-stavkaReportStart US_X_Z,USSR_X_Z` puts the two main bases on the starting
// places nearest to these points, so that a scenario meets the same ground
// every time. The game draws them at random otherwise.
modded class SCR_CampaignMilitaryBaseManager
{
  override void SelectHQs(notnull array<SCR_CampaignMilitaryBaseComponent> candidates, notnull array<SCR_CampaignMilitaryBaseComponent> controlPoints, out notnull array<SCR_CampaignMilitaryBaseComponent> selectedHQs)
  {
    string asked;
    array<string> sides = {};
    if (System.GetCLIParam("stavkaReportStart", asked)) asked.Split(",", sides, true);
    if (sides.Count() != 2)
    {
      super.SelectHQs(candidates, controlPoints, selectedHQs);
      return;
    }
    selectedHQs.Clear();
    foreach (string side : sides) selectedHQs.Insert(StavkaNearest(candidates, side));
    Print("[StavkaReporter] the main bases are where the start parameter says.", LogLevel.NORMAL);
  }

  protected static SCR_CampaignMilitaryBaseComponent StavkaNearest(notnull array<SCR_CampaignMilitaryBaseComponent> candidates, string side)
  {
    array<string> words = {};
    side.Split("_", words, true);
    vector place = Vector(words[1].ToFloat(), 0, words[2].ToFloat());
    SCR_CampaignMilitaryBaseComponent nearest;
    foreach (SCR_CampaignMilitaryBaseComponent candidate : candidates)
    {
      if (!nearest || vector.DistanceXZ(candidate.GetOwner().GetOrigin(), place) < vector.DistanceXZ(nearest.GetOwner().GetOrigin(), place)) nearest = candidate;
    }
    return nearest;
  }
}
