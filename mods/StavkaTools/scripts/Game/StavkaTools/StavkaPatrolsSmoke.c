// The run of the game's ambient patrols beside both seats (StavkaPatrols.c),
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokePatrols hold|roam|off -stavkaHqStockFlags 1
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players; about nine minutes, `roam` twenty, `off` two.
//
// Both seats are real bridges (StavkaRuntime) that declare hq_squads; only
// their transport is the acceptance fixture. Players at four bases are stood in
// for by the engine's own temporary observers, which wake the patrols as players
// do. The run keeps the headquarters full of supplies and makes the Seize tasks
// with the game's own call. It counts the patrols' soldiers itself, twice a
// second, and the numbers expected are this file's own.
// The result is $profile:stavka-patrols-smoke-result.json.
class StavkaPatrolSeen
{
  SCR_AmbientPatrolSpawnPointComponent point;
  SCR_AIGroup group;
  ref array<IEntity> members = {};
  // When the run first saw it held, and when it came after that.
  float heldAt;
  float cameAt;
  // It has had soldiers at any time.
  bool had;
}

// One stand-in for a player: where, and on `roam` the way to the next base.
class StavkaPatrolEye
{
  int key;
  vector at;
  vector next;
  float standsUntil;
}

class StavkaPatrolsSmoke
{
  static const int EYES = 1178686100;
  static const int PLACES = 4;
  // A patrol has at most six soldiers, so up to five places may stay free.
  static const int MOST = 48;
  static const int SEAT = 32;
  static const float STEP_SECONDS = 0.5;
  static const float SETTLE_SECONDS = 30;
  static const float PATROLS_SECONDS = 75;
  static const float RECRUIT_SECONDS = 200;
  static const float LOSSES_SECONDS = 60;
  static const float CAPTURED_SECONDS = 2;
  static const float ROOM_SECONDS = 45;
  static const float ROAM_SECONDS = 15 * 60;
  static const float FREE_SECONDS = 60;
  // The speed of a car on a road and a stop at each base.
  static const float DRIVE = 15;
  static const float STAND_SECONDS = 60;

  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire = new StavkaFixtureTransport();
  ref StavkaFixtureTransport ussrWire = new StavkaFixtureTransport();
  string mode;
  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  // settle | patrols | control | recruit | losses | captured | room | back |
  // roam | one | none
  string phase = "settle";
  float phaseAt = -1;
  float nextAt;
  float nextLine;
  ref array<vector> bases = {};
  ref array<ref StavkaPatrolEye> eyes = {};
  ref map<SCR_AmbientPatrolSpawnPointComponent, ref StavkaPatrolSeen> seen = new map<SCR_AmbientPatrolSpawnPointComponent, ref StavkaPatrolSeen>();
  // The patrols' soldiers now, the most at any time while they were held, and
  // the patrols held now.
  int soldiers;
  int most;
  int held;
  bool holding = true;
  // Living patrol soldiers who left the world: with an observer near, and with
  // none, as the game does it.
  int vanished;
  int withdrawn;
  int killed;
  // A patrol that has more soldiers than a moment ago, after its first ones died.
  int refilled;
  ref array<SCR_AmbientPatrolSpawnPointComponent> hit = {};
  // The stand-in at the base that is captured, and that base's patrols that
  // were held and never had a soldier.
  StavkaPatrolEye witness;
  ref array<ref StavkaPatrolSeen> retired = {};
  SCR_AIGroup other;
  bool otherTried;
  int stops;
  int metAtStop;
  int fewestSeats = 64;

  static string Mode()
  {
    string value;
    System.GetCLIParam("stavkaSmokePatrols", value);
    return value;
  }

  static bool Requested()
  {
    return !Mode().IsEmpty();
  }

  void StavkaPatrolsSmoke()
  {
    mode = Mode();
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqSquads = true;
    shared.hqDual = true;
    shared.opposition = mode != "off";
    shared.sessionId = "everon-patrols-smoke";
    shared.missionId = "everon-patrols-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    StavkaConfig west = shared.Side("US");
    west.hqSquads = true;
    us = StavkaHqDualSmoke.Bridge(west, usWire);
    StavkaConfig east = shared.Side("USSR");
    east.hqSquads = true;
    ussr = StavkaHqDualSmoke.Bridge(east, ussrWire);
    Check(us != null && ussr != null, "both seats have a real bridge");
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaPatrolsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaPatrolsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaPatrolsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // ------------------------------------------------------------ the stand-ins

  // The places players go to: the bases, those nearest to the middle between
  // both headquarters first.
  void Bases()
  {
    array<SCR_CampaignMilitaryBaseComponent> all = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(all);
    array<vector> homes = {};
    foreach (SCR_CampaignMilitaryBaseComponent home : all) if (home.IsHQ()) homes.Insert(home.GetOwner().GetOrigin());
    array<vector> left = {};
    foreach (SCR_CampaignMilitaryBaseComponent base : all) if (!base.IsHQ()) left.Insert(base.GetOwner().GetOrigin());
    while (!left.IsEmpty())
    {
      int best;
      float least = float.MAX;
      foreach (int i, vector place : left)
      {
        float far = 0;
        foreach (vector corner : homes) far = Math.Max(far, vector.DistanceXZ(place, corner));
        if (far < least) { least = far; best = i; }
      }
      bases.Insert(left[best]);
      left.RemoveOrdered(best);
    }
  }

  void Stand()
  {
    eyes.Clear();
    for (int i = 0; i < PLACES && i < bases.Count(); i++)
    {
      StavkaPatrolEye eye = new StavkaPatrolEye();
      eye.key = EYES + i;
      eye.at = bases[i];
      eye.next = bases[i];
      eyes.Insert(eye);
      StavkaOpposition.Observers().InsertObserverSP(eye.key, eye.at[0], eye.at[2], null);
    }
  }

  // Each stand-in drives to a base nobody else goes to, stops, and drives on.
  void Drive(float now)
  {
    foreach (StavkaPatrolEye eye : eyes)
    {
      float left = vector.DistanceXZ(eye.at, eye.next);
      if (left > 1)
      {
        eye.at = eye.at + vector.Direction(eye.at, eye.next).Normalized() * Math.Min(left, DRIVE * STEP_SECONDS);
        StavkaOpposition.Observers().InsertObserverSP(eye.key, eye.at[0], eye.at[2], null);
        if (vector.DistanceXZ(eye.at, eye.next) <= 1) eye.standsUntil = now + STAND_SECONDS;
        continue;
      }
      if (now < eye.standsUntil) continue;
      if (eye.standsUntil > 0)
      {
        stops++;
        if (Near(eye.at)) metAtStop++;
        eye.standsUntil = 0;
      }
      vector next = eye.at;
      for (int i = 0; i < 40; i++)
      {
        vector place = bases.GetRandomElement();
        float way = vector.DistanceXZ(place, eye.at);
        if (way < 500 || way > 2500) continue;
        bool taken = false;
        foreach (StavkaPatrolEye mate : eyes) if (vector.DistanceXZ(mate.next, place) < 1) taken = true;
        if (!taken) { next = place; break; }
      }
      eye.next = next;
    }
  }

  // Whether a patrol has soldiers within the game's spawn distance.
  bool Near(vector at)
  {
    float reach = SCR_AmbientPatrolSystem.GetInstance().GetSpawnDistance();
    foreach (SCR_AmbientPatrolSpawnPointComponent point, StavkaPatrolSeen patrol : seen)
    {
      if (patrol.members.IsEmpty() || !patrol.members[0]) continue;
      if (vector.DistanceXZ(patrol.members[0].GetOrigin(), at) < reach) return true;
    }
    return false;
  }

  // --------------------------------------------------------------- the count

  void Count(float now)
  {
    SCR_AmbientPatrolSystem system = SCR_AmbientPatrolSystem.GetInstance();
    array<SCR_AmbientPatrolSpawnPointComponent> points = {};
    system.GetPatrols(points);
    soldiers = 0;
    held = 0;
    foreach (SCR_AmbientPatrolSpawnPointComponent point : points)
    {
      SCR_AIGroup group = point.GetSpawnedGroup();
      StavkaPatrolSeen patrol = seen.Get(point);
      if (!patrol)
      {
        if (!group) continue;
        patrol = new StavkaPatrolSeen();
        patrol.point = point;
        seen.Set(point, patrol);
      }
      array<IEntity> present = {};
      foreach (AIAgent agent : StavkaHqAwakeSmoke.Agents(group)) if (agent && agent.GetControlledEntity()) present.Insert(agent.GetControlledEntity());
      int bodies;
      foreach (IEntity member : patrol.members)
      {
        if (member && !SCR_AIDamageHandling.IsAlive(member)) bodies++;
        // A dead one leaves a body; the game takes a living one out only with
        // nobody near.
        else if (!member && (!group || now - group.m_fStavkaWithdrawnAt > 2 * STEP_SECONDS)) vanished++;
        else if (!member) withdrawn++;
      }
      killed += bodies;
      if (patrol.members.Count() > 0 && present.Count() > patrol.members.Count() && hit.Contains(point)) refilled++;
      patrol.members = present;
      if (!present.IsEmpty()) patrol.had = true;
      patrol.group = group;
      soldiers += present.Count();
      if (group && now < group.m_fStavkaHeldUntil)
      {
        held++;
        if (patrol.heldAt == 0) patrol.heldAt = now;
      }
      if (patrol.heldAt > 0 && patrol.cameAt == 0 && !present.IsEmpty()) patrol.cameAt = now;
    }
    if (holding) most = Math.Max(most, soldiers);
  }

  // Of the patrols seen held, how many came later, and the longest wait.
  string Late(out int came)
  {
    came = 0;
    int waited;
    float longest;
    foreach (SCR_AmbientPatrolSpawnPointComponent point, StavkaPatrolSeen patrol : seen)
    {
      if (patrol.heldAt == 0) continue;
      waited++;
      if (patrol.cameAt == 0) continue;
      came++;
      longest = Math.Max(longest, patrol.cameAt - patrol.heldAt);
    }
    return came.ToString() + " of " + waited.ToString() + " held patrols came later, the last after " + Math.Round(longest).ToString() + " s";
  }

  int Seat(string engine)
  {
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    if (!executor) return 0;
    return executor.Soldiers();
  }

  static bool AtLimit()
  {
    SCR_SpawnerAIGroupManagerComponent manager = SCR_SpawnerAIGroupManagerComponent.Cast(GetGame().GetGameMode().FindComponent(SCR_SpawnerAIGroupManagerComponent));
    return !manager || manager.IsAtAILimit();
  }

  string State()
  {
    string text = soldiers.ToString() + " patrol soldiers, " + held.ToString() + " patrols held";
    text += ", most " + most.ToString();
    text += "; seats " + Seat("US").ToString() + " and " + Seat("USSR").ToString();
    text += "; active AI " + GetGame().GetAIWorld().GetCurrentNumOfActiveAIs().ToString();
    text += ", at the limit " + AtLimit().ToString();
    text += "; patrol soldiers killed " + killed.ToString() + ", withdrawn " + withdrawn.ToString();
    text += ", vanished " + vanished.ToString();
    return text;
  }

  // ----------------------------------------------------------------- the seats

  // Five Seize tasks for the seat, on the bases nearest to its headquarters.
  void Tasks(string engine, StavkaHq hq)
  {
    array<SCR_CampaignMilitaryBaseComponent> all = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(all);
    SCR_CampaignMilitaryBaseComponent home;
    foreach (SCR_CampaignMilitaryBaseComponent own : all) if (own.IsHQ() && StavkaHqSquads.OwnerOf(own) == engine) home = own;
    array<SCR_CampaignMilitaryBaseComponent> taken = {};
    while (home && taken.Count() < 5)
    {
      SCR_CampaignMilitaryBaseComponent best;
      foreach (SCR_CampaignMilitaryBaseComponent base : all)
      {
        if (base.IsHQ() || taken.Contains(base) || StavkaHqSquads.CaptureVerdict(base) != "can_capture") continue;
        if (!best || StavkaHqLimitsSmoke.Distance(base, home) < StavkaHqLimitsSmoke.Distance(best, home)) best = base;
      }
      if (!best) return;
      taken.Insert(best);
      SCR_CampaignFaction side = hq.OwnFaction();
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = engine;
      StavkaHq.Handler().CreateSeizeTask(side, best, -1);
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
      string taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, engine, best.GetCallsign());
      if (hq.Made(SCR_TaskSystem.GetTaskFromTaskID(taskId, false), side, best)) StavkaHq.GetOnTaskMade().Invoke(engine, taskId, best);
    }
  }

  void Feed(string engine)
  {
    array<SCR_CampaignMilitaryBaseComponent> all = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(all);
    foreach (SCR_CampaignMilitaryBaseComponent own : all) if (own.IsHQ() && StavkaHqSquads.OwnerOf(own) == engine) own.SetSupplies(own.GetSuppliesMax());
    StavkaHqSquads executor = StavkaHqSquads.ForFaction(engine);
    if (executor && executor.nextRecruit > StavkaHqSquads.Now() + 4) executor.nextRecruit = StavkaHqSquads.Now() + 4;
  }

  // ------------------------------------------------------------------ the run

  // A group of the patrols' own tier and faction that is no patrol: it gets its
  // soldiers while patrols are held. And what the first test costs every group.
  void Other(vector at)
  {
    otherTried = true;
    ResourceName prefab;
    foreach (SCR_AmbientPatrolSpawnPointComponent point, StavkaPatrolSeen patrol : seen)
    {
      if (patrol.group && prefab.IsEmpty()) prefab = patrol.group.GetPrefabData().GetPrefabName();
    }
    EntitySpawnParams parameters = new EntitySpawnParams();
    parameters.TransformMode = ETransformMode.WORLD;
    parameters.Transform[3] = at + Vector(60, 0, 60);
    other = SCR_AIGroup.Cast(GetGame().SpawnEntityPrefab(Resource.Load(prefab), GetGame().GetWorld(), parameters));
    if (!other) return;
    other.SetImportance(SCR_EAISpawnImportance.LOW);
    int calls = 200000;
    int began = System.GetTickCount();
    for (int i = 0; i < calls; i++) other.StavkaHeld();
    int plain = System.GetTickCount() - began;
    SCR_AIGroup waiting;
    foreach (SCR_AmbientPatrolSpawnPointComponent spot, StavkaPatrolSeen one : seen) if (one.group && one.members.IsEmpty()) waiting = one.group;
    began = System.GetTickCount();
    if (waiting) for (int j = 0; j < calls; j++) waiting.StavkaHeld();
    int patrols = System.GetTickCount() - began;
    began = System.GetTickCount();
    int none;
    for (int k = 0; k < 1000; k++) SCR_AmbientPatrolSystem.GetInstance().StavkaSoldiers(none);
    int count = System.GetTickCount() - began;
    string text = "[StavkaPatrolsSmoke] COST ms for " + calls.ToString() + " calls: any group " + plain.ToString();
    text += ", a held patrol " + patrols.ToString();
    text += "; ms for 1000 counts of " + seen.Count().ToString() + " patrols " + count.ToString();
    PrintFormat("%1", text, level: LogLevel.NORMAL);
  }

  // The US takes the base, of those with a stand-in, that has the most held
  // patrols that never had a soldier.
  void Capture()
  {
    array<SCR_CampaignMilitaryBaseComponent> all = {};
    SCR_GameModeCampaign.GetInstance().GetBaseManager().GetBases(all);
    SCR_CampaignMilitaryBaseComponent taken;
    foreach (StavkaPatrolEye eye : eyes)
    {
      foreach (SCR_CampaignMilitaryBaseComponent base : all)
      {
        if (vector.DistanceXZ(base.GetOwner().GetOrigin(), eye.at) > 1) continue;
        array<ref StavkaPatrolSeen> own = {};
        foreach (SCR_AmbientPatrolSpawnPointComponent point : base.StavkaPatrolPoints())
        {
          StavkaPatrolSeen patrol = seen.Get(point);
          if (patrol && patrol.group && patrol.group.StavkaHeld() && !patrol.had) own.Insert(patrol);
        }
        if (own.Count() <= retired.Count()) continue;
        retired = own;
        taken = base;
        witness = eye;
      }
    }
    if (!taken) return;
    string text = "[StavkaPatrolsSmoke] the US takes " + taken.GetBaseName() + " with " + retired.Count().ToString();
    text += " held of its " + taken.StavkaPatrolPoints().Count().ToString() + " patrols;";
    int dormant;
    foreach (StavkaPatrolSeen one : retired) if (one.group.IsDormant()) dormant++;
    text += " the game calls " + dormant.ToString() + " of the held dormant";
    PrintFormat("%1", text, level: LogLevel.NORMAL);
    taken.SetFaction(us.hq.OwnFaction());
  }

  // The stand-in at the captured base goes to the place 600 m from it that has
  // the fewest other patrols in reach and all of the base's.
  void StepBack()
  {
    SCR_AmbientPatrolSystem system = SCR_AmbientPatrolSystem.GetInstance();
    array<SCR_AmbientPatrolSpawnPointComponent> points = {};
    system.GetPatrols(points);
    int fewest = points.Count() + 1;
    vector best = witness.at;
    for (int turn = 0; turn < 360; turn += 15)
    {
      vector way = Vector(turn, 0, 0);
      vector place = witness.at + way.AnglesToVector() * 600;
      bool sees = true;
      foreach (StavkaPatrolSeen own : retired) if (vector.DistanceXZ(own.point.GetOwner().GetOrigin(), place) > system.GetSpawnDistance() - 10) sees = false;
      if (!sees) continue;
      int near = 0;
      foreach (SCR_AmbientPatrolSpawnPointComponent point : points) if (!point.IsEliminated() && vector.DistanceXZ(point.GetOwner().GetOrigin(), place) < system.GetDespawnDistance()) near++;
      if (near >= fewest) continue;
      fewest = near;
      best = place;
    }
    Print("[StavkaPatrolsSmoke] one stand-in stays, " + Math.Round(vector.DistanceXZ(best, witness.at)).ToString() + " m from the base, with " + fewest.ToString() + " patrols in reach.", LogLevel.NORMAL);
    StavkaOpposition.Observers().InsertObserverSP(witness.key, best[0], best[2], null);
  }

  // Of the held patrols of the captured base: those the game retired, and those
  // that have come all the same.
  string Retired(out int gone, out int came)
  {
    gone = 0;
    came = 0;
    foreach (StavkaPatrolSeen patrol : retired)
    {
      if (patrol.point.IsEliminated() && !patrol.point.GetSpawnedGroup()) gone++;
      if (patrol.had) came++;
    }
    return gone.ToString() + " of " + retired.Count().ToString() + " retired, " + came.ToString() + " came; " + State();
  }

  // Three patrols die and a fourth loses one soldier.
  int Kill()
  {
    int groups, dead;
    foreach (SCR_AmbientPatrolSpawnPointComponent point, StavkaPatrolSeen patrol : seen)
    {
      if (patrol.members.Count() < 3 || groups >= 4) continue;
      groups++;
      hit.Insert(point);
      foreach (int i, IEntity member : patrol.members)
      {
        if (groups == 4 && i > 0) break;
        SCR_DamageManagerComponent damage = SCR_DamageManagerComponent.Cast(member.FindComponent(SCR_DamageManagerComponent));
        if (!damage) continue;
        damage.Kill(Instigator.CreateInstigator(null));
        dead++;
      }
    }
    return dead;
  }

  void Enter(string next, float now)
  {
    phase = next;
    phaseAt = now;
    nextLine = now + 15;
    Print("[StavkaPatrolsSmoke] phase " + next + ": " + State(), LogLevel.NORMAL);
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (failed && phaseAt < 0) { Finish("no bridge"); return; }
    us.Update(timeSlice);
    ussr.Update(timeSlice);
    float now = StavkaHqSquads.Now();
    if (phaseAt < 0) phaseAt = now;
    if (now < nextAt) return;
    nextAt = now + STEP_SECONDS;
    Count(now);
    float waited = now - phaseAt;
    if (now >= nextLine) { nextLine = now + 15; Print("[StavkaPatrolsSmoke] " + phase + " " + Math.Round(waited).ToString() + " s: " + State(), LogLevel.NORMAL); }
    if (phase == "settle")
    {
      if (waited < SETTLE_SECONDS) return;
      if (!GetGame().AreGameFlagsSet(EGameFlags.SpawnAI) || !StavkaOpposition.Observers())
      {
        Unproven("the game's patrols run", "no SpawnAI flag: start with -stavkaHqStockFlags 1");
        Finish("no patrols on this server");
        return;
      }
      holding = mode != "off";
      Check(soldiers == 0, "no patrol is in the world with nobody near", soldiers.ToString() + " soldiers");
      Bases();
      Stand();
      Enter("patrols", now);
      return;
    }
    if (phase == "patrols")
    {
      if (mode != "off" && !otherTried && waited > 45) Other(eyes[0].at);
      if (waited < PATROLS_SECONDS) return;
      if (mode == "off")
      {
        int touched;
        foreach (SCR_AmbientPatrolSpawnPointComponent point, StavkaPatrolSeen patrol : seen)
          if (patrol.group && (patrol.group.m_fStavkaHeldUntil > 0 || patrol.group.m_fStavkaComesUntil > 0)) touched++;
        Check(soldiers > 2 * MOST, "with the opposition off in the profile the patrols fill the world as in the game", State());
        Check(touched == 0 && !SCR_AmbientPatrolSystem.GetInstance().StavkaHolds(), "and no patrol was asked about", touched.ToString() + " of " + seen.Count().ToString());
        Finish("complete");
        return;
      }
      Check(soldiers <= MOST && soldiers > MOST - 6 && held > 0, "players at four bases wake 48 patrol soldiers and the other patrols are held", State());
      int others = StavkaHqAwakeSmoke.Agents(other).Count();
      Check(others > 1, "a group of the same tier that is no patrol gets its soldiers", others.ToString() + " soldiers");
      if (other) SCR_EntityHelper.DeleteEntityAndChildren(other);
      usWire.mode = "llm";
      ussrWire.mode = "llm";
      Enter("control", now);
      return;
    }
    if (phase == "control")
    {
      if (us.hq.InControl() && ussr.hq.InControl())
      {
        Tasks("US", us.hq);
        Tasks("USSR", ussr.hq);
        Enter("recruit", now);
        return;
      }
      if (waited < 30) return;
      Check(false, "both seats are in control");
      Finish("no control");
      return;
    }
    Feed("US");
    Feed("USSR");
    if (phase == "recruit")
    {
      bool full = Seat("US") >= SEAT && Seat("USSR") >= SEAT;
      if (!full && waited < RECRUIT_SECONDS) return;
      Check(full && !AtLimit(), "both seats recruit their 32 soldiers beside the patrols, and a player could still hire", Math.Round(waited).ToString() + " s; " + State());
      if (mode == "roam")
      {
        fewestSeats = 2 * SEAT;
        Enter("roam", now);
        return;
      }
      int dead = Kill();
      Print("[StavkaPatrolsSmoke] killed " + dead.ToString() + " patrol soldiers", LogLevel.NORMAL);
      // From here on, of the patrols held now: the first come before the next count.
      foreach (SCR_AmbientPatrolSpawnPointComponent again, StavkaPatrolSeen fresh : seen)
      {
        fresh.heldAt = 0;
        fresh.cameAt = 0;
        if (fresh.group && now < fresh.group.m_fStavkaHeldUntil) fresh.heldAt = now;
      }
      Enter("losses", now);
      return;
    }
    if (phase == "losses")
    {
      if (waited < LOSSES_SECONDS) return;
      int came;
      string late = Late(came);
      Check(came >= 2 && soldiers <= MOST, "when patrols die, held ones come in their place", late + "; " + State());
      Print("[StavkaPatrolsSmoke] patrols that got a soldier back: " + refilled.ToString(), LogLevel.NORMAL);
      Capture();
      if (!witness)
      {
        Unproven("a capture retires the base's held patrols", "no base with a stand-in has a held patrol that never had soldiers");
        us.Stop();
        Enter("one", now);
        return;
      }
      Enter("captured", now);
      return;
    }
    if (phase == "captured")
    {
      if (waited < CAPTURED_SECONDS) return;
      int gone, early;
      string after = Retired(gone, early);
      Check(gone == retired.Count(), "a capture retires the base's held patrols", after);
      // Room for all of them: the patrols elsewhere leave with their players.
      foreach (StavkaPatrolEye eye : eyes) if (eye != witness) StavkaOpposition.Observers().RemoveObserverSP(eye.key);
      StepBack();
      Enter("room", now);
      return;
    }
    if (phase == "room")
    {
      if (waited < ROOM_SECONDS) return;
      int still, strayed;
      string roomy = Retired(still, strayed);
      Check(held == 0 && soldiers <= MOST - 6 && strayed == 0, "and none of them appears there when there is room", roomy);
      Stand();
      Enter("back", now);
      return;
    }
    if (phase == "back")
    {
      if (waited < ROOM_SECONDS) return;
      us.Stop();
      Enter("one", now);
      return;
    }
    if (phase == "roam")
    {
      Drive(now);
      fewestSeats = Math.Min(fewestSeats, Seat("US") + Seat("USSR"));
      if (waited < ROAM_SECONDS) return;
      int arrived;
      string roamed = Late(arrived);
      Check(arrived >= 5, "patrols that were held come while players move from base to base", roamed);
      Check(stops > 0 && metAtStop * 2 > stops, "players meet patrols at most of the bases they stop at", metAtStop.ToString() + " of " + stops.ToString() + " stops of 60 s; the seats' soldiers never under " + fewestSeats.ToString());
      us.Stop();
      Enter("one", now);
      return;
    }
    if (phase == "one")
    {
      if (waited < 20) return;
      Check(SCR_AmbientPatrolSystem.GetInstance().StavkaHolds() && soldiers <= MOST, "the bridge of one seat stops and the other still holds the patrols", State());
      Check(most <= MOST, "never more than 48 patrol soldiers while Stavka plays", "most " + most.ToString());
      Check(vanished == 0, "no living patrol soldier left the world with a player near", vanished.ToString() + " did; " + withdrawn.ToString() + " left with nobody near, " + killed.ToString() + " were killed");
      holding = false;
      ussr.Stop();
      Enter("none", now);
      return;
    }
    if (waited < FREE_SECONDS) return;
    Check(!SCR_AmbientPatrolSystem.GetInstance().StavkaHolds() && soldiers > MOST, "when Stavka stops, the held patrols come as the game likes", State());
    Finish("complete");
  }

  void Finish(string why)
  {
    if (done) return;
    done = true;
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-patrols-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"why\":" + StavkaWire.Quote(why) + ",\"mode\":" + StavkaWire.Quote(mode)
        + ",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaPatrolsSmoke] DONE " + status + " (" + why + ")", LogLevel.NORMAL);
  }
}

modded class SCR_CampaignMilitaryBaseComponent
{
  array<SCR_AmbientPatrolSpawnPointComponent> StavkaPatrolPoints()
  {
    return m_aRemnants;
  }
}

modded class SCR_AIGroup
{
  // When the game last took this group's soldiers out with no observer in range,
  // judged where the group stands before they go.
  float m_fStavkaWithdrawnAt = -1000;

  override void DespawnMembers()
  {
    if (!HasObserverInRange(m_fDespawnDistance)) m_fStavkaWithdrawnAt = StavkaHqSquads.Now();
    super.DespawnMembers();
  }
}
