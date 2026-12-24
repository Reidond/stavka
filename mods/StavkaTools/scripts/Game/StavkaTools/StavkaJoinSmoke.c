// The acceptance run of a worn squad that joins another where a player would
// see it vanish (StavkaGroups.Host, StavkaGroups.Join, StavkaFootWay.c),
// enabled only by the authority's start parameters
// `-stavkaSmoke 1 -stavkaSmokeJoin 1` on either Conflict world. No network,
// credentials, model or players: a soldier of a squad stands in for a player
// who is near (StavkaGroups.s_StavkaPretendBody). A real direct-squad bridge
// talks to StavkaFixtureTransport in place of the Commander, on open dry ground
// 400 m and more from the headquarters. Pairs of a worn squad and another 90 m
// from it:
//
// - gun: one of the worn squad mans a machine gun and the other squad holds a
//   post. They join; weapons, post, strength, losses and receipt are checked,
//   and that they get there.
// - cap: the commander has as many squads as it may. A worn one joins, and the
//   new one comes. One who joined is unconscious past the time a joiner has: he
//   stays in the squad, and walks to it once he wakes.
// - truck: one sits in a car: refused. He is out of it: they join. One of them
//   cannot get there: he leaves the squad, and goes when no player is near.
// - full: four and three are more than a squad: refused. Four and two join. One
//   who joined is under fire past his time: he stays in the squad. Without the
//   fire he has a minute, and leaves it.
// - held: a player is in the other squad, in the worn one, or leads one of its
//   soldiers, the other squad has a waypoint of somebody else's, or is on its
//   way to a post: refused. Without all that they join.
// - hired: later, a player far away has a soldier of the new squad and nobody is
//   near the others: they are removed, and he keeps his soldier.
// - sea: later, a worn squad in deep water and another on the shore: refused.
// - team: later, two and a whole squad of four that holds the place it was
//   raised at: refused. Two of the four are lost: they join, and four is still
//   the squad's full strength.
//
// Then StavkaFootWay alone: over open ground, through deep water and up a
// terrace. Last the bridge stops with a soldier in no squad: he goes when no
// player is near. The result is $profile:stavka-join-smoke-result.json.
class StavkaJoinSmoke
{
  static const float SETTLE_SECONDS = 15;
  static const float APART = 90;
  static const float PAIRS_APART = 260;
  static const int STAND_IN_PLAYER = 9001;
  static const ResourceName GUN = "{723870DBB19D30B0}Prefabs/Weapons/Tripods/Tripod_6T5_PKM.et";
  static const ResourceName FOUR = "{30ED11AA4F0D41E5}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et";
  static const ResourceName CAR = "{259EE7B78C51B624}Prefabs/Vehicles/Wheeled/UAZ469/UAZ469.et";

  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  int phase;
  float nextAt = SETTLE_SECONDS;
  float phaseAt;
  ref array<string> pairs = {"gun", "truck", "full", "held", "cap"};
  // Where the worn squads stand, and which way the others are from them.
  ref array<vector> spots = {};
  vector inland;
  vector side;
  // What the soldiers of a worn squad carried before they joined.
  ref map<IEntity, string> carried = new map<IEntity, string>();
  IEntity gunner;
  AIWaypoint post;
  SCR_AIGroup emptied;
  IEntity stuck;
  vector stuckAt;
  // Who joined unconscious, and who joined under fire and stays where he is.
  IEntity knocked;
  bool knock;
  IEntity pinned;
  vector pinnedAt;
  bool fire;
  int tries;
  ref array<IEntity> joined = {};
  float joinedAt;
  int lossesBefore;
  int capBefore;
  vector shore;
  vector sea;
  ref array<string> waited = {};
  SCR_AIGroup employer;
  IEntity hired;
  ref array<IEntity> unhired = {};
  int longestFrame;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeJoin", value) && value == "1";
  }

  static float Now()
  {
    return GetGame().GetWorld().GetWorldTime() * 0.001;
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaJoinSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaJoinSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaJoinSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Go(int next, float seconds)
  {
    phase = next;
    phaseAt = Now();
    nextAt = phaseAt + seconds;
  }

  StavkaManagedGroup Squad(string id)
  {
    return bridge.registry.groups.Get("g-" + id);
  }

  string Answer(string id)
  {
    StavkaCommandReceipt receipt = bridge.registry.receipts.Get(id);
    if (!receipt) return "none";
    if (receipt.reason.IsEmpty()) return receipt.status;
    return receipt.status + " " + receipt.reason;
  }

  static vector Ground(vector place)
  {
    place[1] = GetGame().GetWorld().GetSurfaceY(place[0], place[2]);
    return place;
  }

  vector Worn(int pair)
  {
    return spots[pair];
  }

  vector Other(int pair)
  {
    return Ground(Worn(pair) + inland * APART);
  }

  // The order is given at once, as the bridge gives it when a tick brings it.
  string Retire(string id, string squad, IEntity player)
  {
    StavkaCommand command = new StavkaCommand();
    command.id = id;
    command.kind = "despawn_group";
    command.groupId = "g-" + squad;
    command.valid = true;
    StavkaGroups.s_StavkaPretendBody = player;
    int began = System.GetTickCount();
    bridge.registry.Execute(command);
    longestFrame = Math.Max(longestFrame, System.GetTickCount() - began);
    return Answer(id);
  }

  IEntity Leader(string id)
  {
    if (!Squad(id) || !Squad(id).entity) return null;
    return Squad(id).entity.GetLeaderEntity();
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (Now() >= nextAt)
    {
      nextAt = Now() + 0.5;
      Step(Now());
    }
    if (done) return;
    // The soldier who cannot get there is put back where he was.
    if (stuck && StavkaGroups.Alive(stuck)) Put(stuck, stuckAt);
    if (pinned && StavkaGroups.Alive(pinned)) Put(pinned, pinnedAt);
    if (knock && knocked && !Unconscious(knocked)) Damage(knocked).ForceUnconsciousness();
    if (fire && pinned && Threat(pinned) && Threat(pinned).GetSuppressionMeasure() < 0.6) Threat(pinned).ThreatBulletImpact(5);
    if (bridge) bridge.Update(timeSlice);
  }

  static SCR_CharacterDamageManagerComponent Damage(IEntity soldier)
  {
    return SCR_CharacterDamageManagerComponent.Cast(SCR_DamageManagerComponent.GetDamageManager(soldier));
  }

  static bool Unconscious(IEntity soldier)
  {
    ChimeraCharacter character = ChimeraCharacter.Cast(soldier);
    return character && character.GetCharacterController().IsUnconscious();
  }

  static SCR_AIThreatSystem Threat(IEntity soldier)
  {
    AIAgent agent = StavkaGroups.AgentOf(soldier);
    if (!agent) return null;
    SCR_AIUtilityComponent utility = SCR_AIUtilityComponent.Cast(agent.FindComponent(SCR_AIUtilityComponent));
    if (!utility) return null;
    return utility.m_ThreatSystem;
  }

  static void Put(IEntity soldier, vector place)
  {
    BaseGameEntity body = BaseGameEntity.Cast(soldier);
    vector transform[4];
    body.GetWorldTransform(transform);
    if (vector.DistanceXZ(transform[3], place) < 1.5) return;
    transform[3] = Ground(place) + Vector(0, 0.1, 0);
    body.Teleport(transform);
  }

  void Step(float now)
  {
    if (phase == 0) { Begin(); return; }
    if (phase == 1) { Form(); return; }
    if (phase == 2) { Wear(now); return; }
    if (phase == 3) { Seat(); return; }
    if (phase == 4) { JoinAll(); return; }
    if (phase == 5) { After(); return; }
    if (phase == 6) { Walk(now); return; }
    if (phase == 7) { NewSquad(now); return; }
    if (phase == 8) { Late(now); return; }
    if (phase == 9) { Gone(now); return; }
    if (phase == 10) { Swim(); return; }
    if (phase == 11) { Swimmers(now); return; }
    if (phase == 12) { Ashore(); return; }
    if (phase == 13) { Ways(); return; }
    if (phase == 14) { Freed(now); return; }
    if (phase == 15) { Over(now); return; }
    if (phase == 16) { Hire(); return; }
    if (phase == 17) { Hired(); return; }
    if (phase == 18) { KeepsHired(); return; }
  }

  void Begin()
  {
    StavkaConfig config = new StavkaConfig();
    config.enabled = true;
    config.sessionId = "join-smoke";
    config.missionId = "join-smoke";
    config.epoch = 1;
    config.uploadTerrain = false;
    config.opposition = false;
    config.manpower = 120;
    config.ConfigureTemplates();
    wire = new StavkaFixtureTransport();
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) { bridge = null; Check(false, "a direct-squad bridge starts"); Finish(); return; }
    Go(1, 5);
  }

  void Form()
  {
    vector home;
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (base.IsHQ() && base.GetFaction() && base.GetFaction().GetFactionKey() == bridge.config.engineFaction) home = base.GetOwner().GetOrigin();
    }
    if (home == vector.Zero) { Check(false, "the commander has a headquarters"); Finish(); return; }
    vector minimum, maximum;
    GetGame().GetWorld().GetBoundBox(minimum, maximum);
    inland = (minimum + maximum) * 0.5 - home;
    inland[1] = 0;
    inland.Normalize();
    side = Vector(-inland[2], 0, inland[0]);
    FindSpots(home);
    if (spots.Count() <= pairs.Count()) { Check(false, "there is open ground for each pair", spots.Count().ToString()); Finish(); return; }
    foreach (int index, string pair : pairs)
    {
      wire.queued.Insert(StavkaCoreSmoke.SpawnAt(pair, Worn(index)));
      wire.queued.Insert(StavkaCoreSmoke.SpawnAt(pair + "-other", Other(index)));
    }
    Go(2, 5);
  }

  // The nearest places for a pair, apart from each other and from every base:
  // one for each, and one for the squad of four.
  void FindSpots(vector home)
  {
    for (float away = 400; away <= 2000; away += 100)
    {
      for (int turn = 0; turn < 360; turn += 10)
      {
        vector place = Ground(home + Vector(Math.Sin(turn * Math.DEG2RAD), 0, Math.Cos(turn * Math.DEG2RAD)) * away);
        if (!Apart(place) || !MayRaise(place) || !MayRaise(place + inland * APART) || !MayRaise(place + side * 30) || !Open(place)) continue;
        spots.Insert(place);
        if (spots.Count() > pairs.Count()) return;
      }
    }
  }

  bool Apart(vector place)
  {
    foreach (vector taken : spots)
    {
      if (vector.DistanceXZ(place, taken) < PAIRS_APART) return false;
    }
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      if (vector.DistanceXZ(place, base.GetOwner().GetOrigin()) < 250) return false;
    }
    return true;
  }

  // Whether a squad may be raised there. The addon refuses one within 300 m of
  // a base its side does not hold (`spawn_not_at_held_objective`); 330 m leaves
  // it some room.
  bool MayRaise(vector place)
  {
    foreach (string id, SCR_CampaignMilitaryBaseComponent base : bridge.registry.bases)
    {
      Faction holder = base.GetFaction();
      if (holder && holder.GetFactionKey() == bridge.config.engineFaction) continue;
      if (vector.DistanceXZ(place, base.GetOwner().GetOrigin()) < 330) return false;
    }
    return true;
  }

  // Dry and nowhere steeper than 20 degrees, from a worn squad to the other.
  bool Open(vector place)
  {
    for (int across = -2; across <= 2; across++)
    {
      vector before;
      for (int along = -2; along <= 11; along++)
      {
        vector here = Ground(place + inland * (along * 10) + side * (across * 15));
        if (Wet(here, -2)) return false;
        if (along > -2 && Math.AbsFloat(here[1] - before[1]) > 3.6) return false;
        before = here;
      }
    }
    return true;
  }

  // The squads as a fight leaves them.
  void Wear(float now)
  {
    foreach (string waiting : pairs)
    {
      if (Answer(waiting).StartsWith("completed") && Answer(waiting + "-other").StartsWith("completed")) continue;
      if (now - phaseAt < 60) return;
      Check(false, "the squads form up", waiting + " " + Answer(waiting) + ", the other " + Answer(waiting + "-other"));
      Finish();
      return;
    }
    foreach (int index, string pair : pairs)
    {
      int keep = 2;
      if (pair == "full") keep = 3;
      Leave(Squad(pair), keep);
      Leave(Squad(pair + "-other"), 4);
      wire.queued.Insert(StavkaCoreSmoke.Order("hold-" + pair, "defend_group", "\"group_id\":\"g-" + pair + "-other\",\"position\":" + StavkaWire.Position(Other(index)) + ",\"radius\":25"));
    }
    Go(3, 12);
  }

  static void Leave(StavkaManagedGroup squad, int keep)
  {
    array<AIAgent> agents = {};
    squad.entity.GetAgents(agents);
    for (int i = keep; i < agents.Count(); i++)
    {
      SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.GetDamageManager(agents[i].GetControlledEntity());
      if (damage) damage.Kill(Instigator.CreateInstigator(null));
    }
  }

  void Seat()
  {
    gunner = Mount("gun", GUN, ECompartmentType.TURRET);
    Mount("truck", CAR, ECompartmentType.PILOT);
    Go(4, 1.5);
  }

  // Puts the last soldier of the squad on a gun or in a car beside it.
  IEntity Mount(string id, ResourceName prefab, ECompartmentType type)
  {
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    vector place;
    SCR_WorldTools.FindEmptyTerrainPosition(place, Squad(id).state.position, 40, 4, 3);
    parameters.Transform[3] = place;
    IEntity seat = GetGame().SpawnEntityPrefab(Resource.Load(prefab), GetGame().GetWorld(), parameters);
    array<AIAgent> agents = {};
    Squad(id).entity.GetAgents(agents);
    if (!seat || agents.IsEmpty()) return null;
    IEntity soldier = agents[agents.Count() - 1].GetControlledEntity();
    CompartmentAccessComponent access = ChimeraCharacter.Cast(soldier).GetCompartmentAccessComponent();
    BaseCompartmentSlot slot = access.FindFreeCompartment(seat, type);
    if (slot) access.GetInVehicle(seat, slot, true, -1, ECloseDoorAfterActions.INVALID, false);
    return soldier;
  }

  void JoinAll()
  {
    StavkaGroups registry = bridge.registry;
    // A player leads the other squad, is in the worn one, or has a soldier of it.
    IEntity near = Leader("held-other");
    // The engine deletes a group its last player leaves once there are two
    // groups of players (SCR_GroupsManagerComponent.OnGroupPlayerRemoved).
    Squad("held").entity.SetCanDeleteIfNoPlayer(false);
    Squad("held-other").entity.SetCanDeleteIfNoPlayer(false);
    Squad("held-other").entity.AddPlayer(STAND_IN_PLAYER);
    Check(Retire("join-held-other", "held", near) == "failed cannot_despawn_now", "a worn squad does not join one a player leads", Answer("join-held-other"));
    Squad("held-other").entity.RemovePlayer(STAND_IN_PLAYER);
    Squad("held").entity.AddPlayer(STAND_IN_PLAYER);
    Check(Retire("join-held-worn", "held", near) == "failed group_not_controllable", "a squad a player leads joins none", Answer("join-held-worn"));
    Squad("held").entity.RemovePlayer(STAND_IN_PLAYER);
    Recruited(near);
    AIWaypoint foreign = registry.PlaceWaypoint(Squad("held-other"), "{93291E72AC23930F}Prefabs/AI/Waypoints/AIWaypoint_Defend.et", Other(3), 25);
    Check(Retire("join-held-ordered", "held", near) == "failed cannot_despawn_now", "a worn squad does not join one with somebody else's order", Answer("join-held-ordered"));
    Squad("held-other").entity.RemoveWaypoint(foreign);
    SCR_EntityHelper.DeleteEntityAndChildren(foreign);
    registry.Execute(Hold("hold-held-far", "held-other", Worn(0)));
    string way = Squad("held-other").state.status + ", " + Math.Round(vector.DistanceXZ(Squad("held-other").state.position, Worn(0))).ToString() + " m from its post";
    Check(Retire("join-held-marching", "held", near) == "failed cannot_despawn_now" && Squad("held"), "a worn squad does not join one on its way to a post", Answer("join-held-marching") + ", the other " + way);
    registry.Execute(Hold("hold-held-back", "held-other", Other(3)));
    string between;
    if (Squad("held")) between = Between(Squad("held"), Squad("held-other"));
    Check(Retire("join-held", "held", near) == "completed", "without a player and that order, and with the other at its post, the same squad joins it", Answer("join-held") + ", " + between);

    Check(Retire("join-full", "full", Leader("full-other")) == "failed cannot_despawn_now" && Squad("full"), "three and four are more than a squad: the worn one stays", Answer("join-full"));
    Leave(Squad("full"), 2);
    Check(CompartmentAccessComponent.GetVehicleIn(Last("truck")) != null, "a soldier of a worn squad sits in a car");
    Check(Retire("join-truck", "truck", Leader("truck-other")) == "failed cannot_despawn_now" && Squad("truck"), "a squad with a soldier in a car joins none", Answer("join-truck"));

    // As many squads as the commander may have.
    registry.config.maxGroups = registry.groups.Count();
    capBefore = registry.SquadCap();
    string refusedNew = "cap-refused";
    registry.Execute(Spawn(refusedNew, Worn(4) + side * 30));
    Check(capBefore == registry.groups.Count() && Answer(refusedNew) == "failed reinforcement_limit", "with as many squads as the commander may have there is no new one", capBefore.ToString() + " squads, " + Answer(refusedNew));

    // The man at the machine gun, and a post to take up.
    StavkaManagedGroup worn = Squad("gun");
    StavkaManagedGroup other = Squad("gun-other");
    Check(ChimeraCharacter.Cast(gunner).IsInVehicle() && !Vehicle.Cast(CompartmentAccessComponent.GetVehicleIn(gunner)), "a soldier of a worn squad mans a machine gun");
    foreach (IEntity member : worn.members)
    {
      if (!StavkaGroups.Alive(member)) continue;
      joined.Insert(member);
      carried.Set(member, Weapons(member));
    }
    post = other.waypoint;
    emptied = worn.entity;
    lossesBefore = registry.lossesTold.Count();
    int reserve = registry.config.manpower;
    joinedAt = Now();
    between = Between(worn, other);
    string gone = Retire("join-gun", "gun", Leader("gun-other"));
    Check(gone == "completed" && !Squad("gun"), "a worn squad a player would see vanish joins another", gone + ", " + between);
    Check(other.state.current == 6 && other.entity.GetAgentsCount() == 6 && other.members.Count() == 6, "the other squad has the soldiers of both at once", other.state.current.ToString() + " soldiers");
    Check(registry.config.manpower == reserve, "joining costs and returns no manpower", registry.config.manpower.ToString());

    // At the cap. One of the two falls unconscious.
    knocked = Last("cap");
    knock = true;
    string freed = Retire("join-cap", "cap", Leader("cap-other"));
    Check(freed == "completed" && registry.groups.Count() == capBefore - 2, "at the cap a worn squad joins another", freed + ", " + registry.groups.Count().ToString() + " squads of " + registry.config.maxGroups.ToString());
    registry.Execute(Spawn("cap-new", Worn(4) + side * 30));
    Check(Answer("cap-new").StartsWith("accepted"), "and the new squad comes in its place", Answer("cap-new") + ", active " + GetGame().GetAIWorld().GetCurrentNumOfActiveAIs().ToString() + " of " + GetGame().GetAIWorld().GetLimitOfActiveAIs().ToString());
    StavkaGroups.s_StavkaPretendBody = Leader("truck-other");
    Go(5, 1.5);
  }

  // A player recruits one of the worn squad's soldiers, and lets him go.
  void Recruited(IEntity near)
  {
    SCR_GroupsManagerComponent manager = SCR_GroupsManagerComponent.GetInstance();
    SCR_AIGroup players;
    if (manager) players = manager.CreateNewPlayableGroup(Squad("held").entity.GetFaction());
    if (!players || !players.GetSlave()) { Unproven("a squad with a soldier a player recruited joins none", "no group of players here"); return; }
    players.AddPlayer(STAND_IN_PLAYER);
    IEntity recruit = Last("held");
    players.GetSlave().AddAgentFromControlledEntity(recruit);
    Check(Retire("join-held-recruit", "held", near) == "failed cannot_despawn_now", "a squad with a soldier a player recruited joins none", Answer("join-held-recruit"));
    players.GetSlave().RemoveAgentFromControlledEntity(recruit);
    players.RemovePlayer(STAND_IN_PLAYER);
    Squad("held").entity.AddAgent(StavkaGroups.AgentOf(recruit));
  }

  // What stands between a worn squad and another, in the addon's own terms.
  string Between(StavkaManagedGroup worn, StavkaManagedGroup other)
  {
    StavkaFootWay way = new StavkaFootWay(other.state.position);
    string text = "whole " + bridge.registry.Whole(worn).ToString() + " and " + bridge.registry.Whole(other).ToString() + ", the other " + other.state.status + " at " + StavkaGroups.Place(other.state.position) + ";";
    foreach (IEntity member : worn.members)
    {
      vector place = member.GetOrigin();
      bool reaches = way.Reaches(place);
      text += " one at " + StavkaGroups.Place(place) + ", " + Math.Round(vector.Distance(place, other.state.position)).ToString() + " m, " + Math.Round(place[1] - GetGame().GetWorld().GetSurfaceY(place[0], place[2])).ToString() + " m up, walks there " + reaches.ToString() + ";";
    }
    return text;
  }

  IEntity Last(string id)
  {
    array<AIAgent> agents = {};
    Squad(id).entity.GetAgents(agents);
    return agents[agents.Count() - 1].GetControlledEntity();
  }

  static StavkaCommand Spawn(string id, vector place)
  {
    StavkaCommand command = new StavkaCommand();
    command.id = id;
    command.kind = "spawn_group";
    command.templateName = "infantry_squad";
    command.position = place;
    command.hasPosition = true;
    command.valid = true;
    return command;
  }

  static StavkaCommand Hold(string id, string squad, vector place)
  {
    StavkaCommand command = new StavkaCommand();
    command.id = id;
    command.kind = "defend_group";
    command.groupId = "g-" + squad;
    command.position = place;
    command.hasPosition = true;
    command.radius = 25;
    command.valid = true;
    return command;
  }

  static string Weapons(IEntity soldier)
  {
    BaseWeaponManagerComponent manager = BaseWeaponManagerComponent.Cast(soldier.FindComponent(BaseWeaponManagerComponent));
    array<IEntity> weapons = {};
    if (manager) manager.GetWeaponsList(weapons);
    string text;
    foreach (IEntity weapon : weapons)
    {
      if (weapon) text += FilePath.StripPath(weapon.GetPrefabData().GetPrefabName()) + " ";
    }
    return text;
  }

  // The losses reported since the first join, but for the soldier killed so
  // that the third squad has room (JoinAll).
  string Losses()
  {
    string losses;
    for (int i = lossesBefore; i < bridge.registry.lossesTold.Count(); i++)
    {
      if (bridge.registry.lossesTold[i] != "casualty g-full") losses += bridge.registry.lossesTold[i] + " ";
    }
    return losses;
  }

  void After()
  {
    StavkaManagedGroup other = Squad("gun-other");
    string between = Between(Squad("full"), Squad("full-other"));
    pinned = Last("full");
    pinnedAt = pinned.GetOrigin();
    fire = true;
    Check(Retire("join-full-two", "full", Leader("full-other")) == "completed" && Squad("full-other") && Squad("full-other").state.current == 6, "with one soldier fewer the same squad joins it", Answer("join-full-two") + ", " + between);
    Check(!emptied, "the empty group is gone from the world");
    Check(ToldGone("g-gun") && ToldSix("g-gun-other"), "the Commander hears that the worn squad is gone and how strong the other is");
    Check(wire.Saw("/api/tick", StavkaCoreSmoke.Receipt("join-gun", "completed", "")) || Answered("join-gun"), "its order to remove the squad is answered as done");
    Check(other.waypoint == post && post && Answer("hold-gun") == "accepted" && other.state.status == "defending", "the other squad keeps its post and its order", other.state.status + ", " + Answer("hold-gun"));
    int here;
    foreach (IEntity soldier : joined)
    {
      if (StavkaGroups.AgentOf(soldier).GetParentGroup() == other.entity && StavkaGroups.AgentOf(soldier).GetPermanentLOD() == 0) here++;
    }
    Check(here == joined.Count(), "the soldiers who joined are kept awake like the others", here.ToString() + " of " + joined.Count().ToString());
    Go(6, 1);
  }

  // Whether the last word of the wire on a squad is that it is gone.
  bool ToldGone(string id)
  {
    for (int i = wire.bodies.Count() - 1; i >= 0; i--)
    {
      string body = wire.bodies[i];
      if (body.Contains("{\"id\":" + StavkaWire.Quote(id) + ",")) return false;
      if (body.Contains("\"type\":\"full\"")) return true;
      int from = body.IndexOf("\"groups_destroyed\":[");
      if (from < 0) continue;
      string destroyed = body.Substring(from, body.Length() - from);
      destroyed = destroyed.Substring(0, destroyed.IndexOf("]"));
      if (destroyed.Contains(StavkaWire.Quote(id))) return true;
    }
    return false;
  }

  // Whether the wire has said that a squad has six soldiers.
  bool ToldSix(string id)
  {
    foreach (string body : wire.bodies)
    {
      int from = body.IndexOf("{\"id\":" + StavkaWire.Quote(id) + ",\"faction\"");
      if (from < 0) continue;
      string squad = body.Substring(from, body.Length() - from);
      squad = squad.Substring(0, squad.IndexOf("\"behavior\""));
      if (squad.Contains("\"current\":6,")) return true;
    }
    return false;
  }

  bool Answered(string id)
  {
    foreach (string body : wire.bodies)
    {
      if (body.Contains("\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":\"completed\"")) return true;
    }
    return false;
  }

  // They walk to the post. Meanwhile the soldier in the car gets out, or is
  // taken out of it, and the third squad joins with one who cannot get there.
  void Walk(float now)
  {
    StavkaManagedGroup other = Squad("gun-other");
    if (Squad("truck") && now - joinedAt > 6) Truck();
    if (done) return;
    float farthest;
    foreach (IEntity soldier : joined)
    {
      if (soldier && StavkaGroups.Alive(soldier)) farthest = Math.Max(farthest, vector.DistanceXZ(soldier.GetOrigin(), other.destination));
    }
    if ((farthest > 40 || !other.joiners.IsEmpty()) && now - joinedAt < 170) return;
    string took = Math.Round(now - joinedAt).ToString() + " s, the last " + Math.Round(farthest).ToString() + " m from the post, " + other.joiners.Count().ToString() + " still on their way";
    Check(farthest <= 40 && other.joiners.IsEmpty() && joined.Count() == 2, "the soldiers who joined walk to the other squad's post", took);
    Check(gunner && StavkaGroups.Alive(gunner) && !ChimeraCharacter.Cast(gunner).IsInVehicle() && vector.DistanceXZ(gunner.GetOrigin(), other.destination) <= 40, "also the one who manned the machine gun");
    string changed;
    foreach (IEntity owner, string weapons : carried)
    {
      if (!owner || Weapons(owner) != weapons) changed += weapons + "now " + Weapons(owner) + "; ";
    }
    if (changed.IsEmpty()) changed = "each";
    Check(changed == "each", "they have the weapons they had", changed);
    Check(Losses().IsEmpty(), "no loss is reported to the Commander", Losses());
    Go(7, 0.5);
  }

  void Truck()
  {
    IEntity driver = Last("truck");
    if (ChimeraCharacter.Cast(driver).IsInVehicle())
    {
      ChimeraCharacter.Cast(driver).GetCompartmentAccessComponent().GetOutVehicle(EGetOutType.TELEPORT, -1, ECloseDoorAfterActions.INVALID, false);
      return;
    }
    // He may still be climbing out.
    tries++;
    string answer = Retire("join-truck-" + tries.ToString(), "truck", Leader("truck-other"));
    if (answer != "completed" && tries < 20) return;
    Check(answer == "completed" && !Squad("truck") && Squad("truck-other").state.current == 6, "once he is out of the car the squad joins another", answer + ", asked " + tries.ToString() + " times");
    if (answer != "completed") { Finish(); return; }
    stuck = driver;
    stuckAt = driver.GetOrigin();
  }

  void NewSquad(float now)
  {
    if (Answer("cap-new").StartsWith("accepted") && now - phaseAt < 40) return;
    Check(Answer("cap-new").StartsWith("completed") && Squad("cap-new") && Squad("cap-new").state.current == 6, "the new squad forms up", Answer("cap-new"));
    Check(bridge.registry.groups.Count() < capBefore && Squad("cap-other").state.current == 6, "both squads the worn ones joined are whole", bridge.registry.groups.Count().ToString() + " squads");
    Go(8, 1);
  }

  // The soldier who cannot get there.
  void Late(float now)
  {
    StavkaManagedGroup other = Squad("truck-other");
    if (!stuck || !other) { Check(false, "the third squad joined with one who cannot get there"); Finish(); return; }
    if (bridge.registry.strays.IsEmpty() && now - joinedAt < 260) return;
    Check(bridge.registry.strays.Contains(stuck) && other.state.current == 5 && other.entity.GetAgentsCount() == 5, "a soldier who does not get there leaves the squad", Math.Round(now - joinedAt).ToString() + " s after the first join, the squad has " + other.state.current.ToString());
    Check(stuck && StavkaGroups.Alive(stuck) && StavkaGroups.AgentOf(stuck).GetParentGroup() == null, "with a player near he stays in the world, in no squad");
    Check(Losses().IsEmpty(), "and is not reported as a loss", Losses());
    Check(Unconscious(knocked) && In("cap-other", knocked) && Squad("cap-other").state.current == 6, "one who is unconscious that long stays in the squad", Squad("cap-other").state.current.ToString() + " soldiers");
    Check(StavkaGroups.Pinned(pinned) && In("full-other", pinned) && Squad("full-other").state.current == 6, "one who is under fire that long stays in the squad", Squad("full-other").state.current.ToString() + " soldiers");
    Go(9, 4);
  }

  bool In(string id, IEntity soldier)
  {
    return soldier && StavkaGroups.AgentOf(soldier).GetParentGroup() == Squad(id).entity && Squad(id).members.Contains(soldier);
  }

  void Gone(float now)
  {
    if (StavkaGroups.s_StavkaPretendBody)
    {
      Check(stuck != null, "he is still there while the player is");
      StavkaGroups.s_StavkaPretendBody = null;
      nextAt = now + 2;
      return;
    }
    Check(!stuck && bridge.registry.strays.IsEmpty(), "he goes when no player is near");
    Check(longestFrame <= 30, "choosing the squad to join takes no long frame", longestFrame.ToString() + " ms at most");
    Go(16, 0.1);
  }

  // A player recruits a soldier of the squad that came at the cap and goes far
  // away with him.
  void Hire()
  {
    StavkaManagedGroup squad = Squad("cap-new");
    if (squad) employer = StavkaCoreSmoke.Players(squad.entity.GetFaction());
    if (!employer) { Unproven("a squad is removed with a player far away who has a soldier of it", "no squad or no group of players here"); Go(10, 0.1); return; }
    hired = StavkaCoreSmoke.Hire(bridge.registry, employer, squad);
    foreach (IEntity member : squad.members)
    {
      if (member != hired) unhired.Insert(member);
    }
    vector away;
    foreach (vector spot : spots)
    {
      if (vector.DistanceXZ(spot, squad.state.position) > vector.DistanceXZ(away, squad.state.position) || away == vector.Zero) away = spot;
    }
    Put(hired, away);
    Go(17, 1.5);
  }

  void Hired()
  {
    float nearest = 100000;
    foreach (IEntity soldier : unhired) nearest = Math.Min(nearest, vector.Distance(soldier.GetOrigin(), hired.GetOrigin()));
    // The player stands where his soldier does.
    string answer = Retire("remove-hired", "cap-new", hired);
    StavkaGroups.s_StavkaPretendBody = null;
    Check(nearest > StavkaGroups.DESPAWN_SIGHT && answer == "completed" && !Squad("cap-new"), "a squad is removed though a player far away has a soldier of it", answer + ", " + unhired.Count().ToString() + " soldiers, the nearest " + Math.Round(nearest).ToString() + " m from him");
    Go(18, 1);
  }

  void KeepsHired()
  {
    int left;
    foreach (IEntity soldier : unhired)
    {
      if (soldier) left++;
    }
    Check(left == 0 && hired && StavkaGroups.Alive(hired) && StavkaGroups.PlayerGroupOf(hired) == employer, "and he keeps his soldier", left.ToString() + " of the others left");
    StavkaCoreSmoke.Dismiss(employer);
    Go(10, 0.1);
  }

  static bool Wet(vector place, float deep)
  {
    return GetGame().GetWorld().GetSurfaceY(place[0], place[2]) < GetGame().GetWorld().GetOceanBaseHeight() - deep;
  }

  // A place on the shore, and one 100 m from it in water too deep to stand in.
  bool FindShore()
  {
    vector minimum, maximum;
    GetGame().GetWorld().GetBoundBox(minimum, maximum);
    array<vector> ways = {"100 0 0", "-100 0 0", "0 0 100", "0 0 -100"};
    for (float x = minimum[0] + 200; x < maximum[0] - 200; x += 30)
    {
      for (float z = minimum[2] + 200; z < maximum[2] - 200; z += 30)
      {
        vector land = Vector(x, 0, z);
        if (Wet(land, -2) || !Wet(land, -30) || !MayRaise(land)) continue;
        foreach (vector away : ways)
        {
          if (!Wet(land + away * 0.5, 2) || !Wet(land + away, 2) || !MayRaise(land + away)) continue;
          shore = Ground(land);
          sea = Ground(land + away);
          return true;
        }
      }
    }
    return false;
  }

  // A worn squad in the sea, and another on the shore 100 m from it. On land
  // one beside a squad whose full strength is four.
  void Swim()
  {
    StavkaGroups registry = bridge.registry;
    registry.config.maxGroups = 20;
    registry.config.templates.Insert("four", FOUR);
    registry.Execute(Spawn("team", Worn(pairs.Count())));
    StavkaCommand four = Spawn("team-other", Other(pairs.Count()));
    four.templateName = "four";
    four.behavior = "defend";
    registry.Execute(four);
    waited = {"team", "team-other"};
    if (FindShore())
    {
      registry.Execute(Spawn("sea", sea));
      registry.Execute(Spawn("shore", shore));
      waited.Insert("sea");
      waited.Insert("shore");
    }
    else Unproven("a worn squad does not join one across deep water", "no shore on this map");
    Go(11, 5);
  }

  void Swimmers(float now)
  {
    foreach (string id : waited)
    {
      if (Answer(id).StartsWith("completed")) continue;
      if (now - phaseAt < 60) return;
      Check(false, "the squads in the sea, on the shore and of four form up", id + " " + Answer(id));
      Finish();
      return;
    }
    Leave(Squad("team"), 2);
    if (waited.Contains("sea"))
    {
      Leave(Squad("sea"), 2);
      Leave(Squad("shore"), 4);
    }
    Go(12, 3);
  }

  void Ashore()
  {
    if (waited.Contains("sea"))
    {
      string between = Between(Squad("sea"), Squad("shore"));
      Check(Retire("join-sea", "sea", Leader("shore")) == "failed cannot_despawn_now" && Squad("sea") && Squad("sea").state.current == 2, "a worn squad does not join one across deep water", Answer("join-sea") + ", " + between);
    }
    Check(Retire("join-team", "team", Leader("team-other")) == "failed cannot_despawn_now" && Squad("team") && Squad("team-other").state.current == 4 && Squad("team-other").state.maximum == 4, "a whole squad of four takes nobody in", Answer("join-team") + ", " + Strength("team-other"));
    Leave(Squad("team-other"), 2);
    Go(13, 3);
  }

  string Strength(string id)
  {
    if (!Squad(id)) return "gone";
    return Squad(id).state.current.ToString() + " of " + Squad(id).state.maximum.ToString();
  }

  void Ways()
  {
    if (Squad("team"))
    {
      string between = Between(Squad("team"), Squad("team-other"));
      Check(Retire("join-team-two", "team", Leader("team-other")) == "completed" && Strength("team-other") == "4 of 4", "with two of the four lost it takes two in, and four is its full strength", Answer("join-team-two") + ", " + Strength("team-other") + ", " + between);
    }
    // A way over land that is as long, for the same search.
    vector start = Worn(0);
    vector goal = Other(0);
    int began = System.GetTickCount();
    StavkaFootWay open = new StavkaFootWay(goal);
    bool walks = open.Reaches(start);
    int took = System.GetTickCount() - began;
    Check(walks, "there is a way over open ground", took.ToString() + " ms");
    if (shore != vector.Zero) NoWay("through deep water", shore, sea);
    // The same way with a terrace across it, too steep and not too steep.
    StavkaTerraceWay cliff = new StavkaTerraceWay(goal);
    cliff.middle = (start + goal) * 0.5;
    cliff.up = inland;
    cliff.height = 8;
    StavkaTerraceWay bank = new StavkaTerraceWay(goal);
    bank.middle = cliff.middle;
    bank.up = inland;
    bank.height = 0.8;
    Check(!cliff.Reaches(start) && bank.Reaches(start), "there is no way up a cliff, and one up a bank");
    // The one wakes, and nobody shoots at the other any more.
    knock = false;
    if (knocked) Damage(knocked).FullHeal();
    fire = false;
    StavkaGroups.s_StavkaPretendBody = Leader("full-other");
    Go(14, 1);
  }

  void Freed(float now)
  {
    StavkaGroups registry = bridge.registry;
    // Just healed he crawls, half a metre a second, with up to 70 m to go.
    if ((!registry.strays.Contains(pinned) || !Squad("cap-other").joiners.IsEmpty()) && now - phaseAt < 300) return;
    string took = Math.Round(now - phaseAt).ToString() + " s, ";
    Check(In("cap-other", knocked) && Squad("cap-other").joiners.IsEmpty() && Squad("cap-other").state.current == 6, "once awake he walks to his squad", took + Strength("cap-other"));
    Check(registry.strays.Contains(pinned) && Squad("full-other").state.current == 5 && now - phaseAt >= StavkaGroups.JOIN_AGAIN, "without the fire the other has a minute, does not come and leaves the squad", took + Strength("full-other"));
    // The bridge is over while he stands there.
    bridge.Stop();
    Go(15, 4);
  }

  void Over(float now)
  {
    if (StavkaGroups.s_StavkaPretendBody)
    {
      Check(pinned != null, "after the bridge is over he is still there while the player is");
      StavkaGroups.s_StavkaPretendBody = null;
      nextAt = now + 3;
      return;
    }
    Check(!pinned && bridge.registry.strays.IsEmpty(), "and he goes when no player is near");
    Finish();
  }

  // Neither way is there a way between the two, and each search ends soon.
  void NoWay(string what, vector a, vector b)
  {
    int began = System.GetTickCount();
    StavkaFootWay toB = new StavkaFootWay(b);
    bool there = toB.Reaches(a);
    int took = System.GetTickCount() - began;
    began = System.GetTickCount();
    StavkaFootWay toA = new StavkaFootWay(a);
    bool back = toA.Reaches(b);
    took = Math.Max(took, System.GetTickCount() - began);
    Check(!there && !back && took <= 60, "there is no way " + what, "from " + StavkaGroups.Place(a) + " to " + StavkaGroups.Place(b) + ", " + took.ToString() + " ms at most");
  }

  void Finish()
  {
    done = true;
    StavkaGroups.s_StavkaPretendBody = null;
    if (bridge) bridge.Stop();
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-join-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaJoinSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}

// The ground of the map with a terrace across it: beyond a line everything is
// higher.
class StavkaTerraceWay : StavkaFootWay
{
  vector middle;
  vector up;
  float height;

  void StavkaTerraceWay(vector goal)
  {
  }

  override protected vector Ground(vector place)
  {
    place = super.Ground(place);
    vector beyond = place - middle;
    beyond[1] = 0;
    if (vector.Dot(beyond, up) > 0) place[1] = place[1] + height;
    return place;
  }
}
