// FORCED, for cases near, watched, looked and left of the logistics run
// (StavkaHqLogisticsSmoke.c): a soldier of the faction, spawned from one of its
// player loadouts with no AI and no client, whom the product's Players lists
// as a living player. He stands where the case puts him, facing where it says,
// and the product is asked about the engineer truck with him there.
modded class StavkaHqLogistics
{
  static ChimeraCharacter s_StavkaStandIn;
  // How often the product held a vehicle back for a player, and its last reason.
  static int s_StavkaHeld;
  static string s_StavkaHeldFor;

  override protected void Players(notnull array<ChimeraCharacter> into)
  {
    super.Players(into);
    if (s_StavkaStandIn && Alive(s_StavkaStandIn)) into.Insert(s_StavkaStandIn);
  }

  override protected string Seen(notnull IEntity vehicle, bool failed)
  {
    string seen = super.Seen(vehicle, failed);
    if (seen != "")
    {
      s_StavkaHeld++;
      s_StavkaHeldFor = seen;
    }
    return seen;
  }

  // The case's own question: not counted as the product's.
  static string StavkaSeen(notnull IEntity vehicle, bool failed)
  {
    if (!s_Instance) return "no logistics";
    int held = s_StavkaHeld;
    string heldFor = s_StavkaHeldFor;
    string seen = s_Instance.Seen(vehicle, failed);
    s_StavkaHeld = held;
    s_StavkaHeldFor = heldFor;
    return seen;
  }

  static bool StavkaTaken(notnull Vehicle truck)
  {
    return s_Instance && s_Instance.Taken(truck);
  }

  static bool StavkaFailed(notnull IEntity vehicle)
  {
    return s_Instance && s_Instance.Failed(vehicle);
  }

  static Vehicle StavkaTruck(string faction)
  {
    if (!s_Instance) return null;
    return s_Instance.FindTruck(faction);
  }

  // left: how long the product has seen the truck stand alone, -1: it does not.
  static float StavkaAlone(notnull Vehicle truck)
  {
    if (!s_Instance || !s_Instance.m_AloneSince.Contains(truck)) return -1;
    return StavkaHqSquads.Now() - s_Instance.m_AloneSince.Get(truck);
  }

  static void StavkaLongAlone(notnull Vehicle truck)
  {
    if (s_Instance && s_Instance.m_AloneSince.Contains(truck)) s_Instance.m_AloneSince.Set(truck, StavkaHqSquads.Now() - ALONE_SECONDS);
  }
}

class StavkaHqStandIn
{
  static const float BESIDE = 5;
  static const float OFF = 60;
  static const float CLOSE = 20;
  static const float FAR = 150;
  static const float BOARD_SECONDS = 30;
  static const float FALL = 50;
  static const float OFF_ROAD = 400;
  static const float SEEN_SECONDS = 5;
  static const string NEAR_SAID = "a player is within 30 m";
  static const string LOOK_SAID = "a player nearer than 100 m looks at it";

  protected StavkaHqLogisticsSmoke m_Smoke;
  protected Vehicle m_Truck;
  protected int m_iStep;
  protected float m_fStepAt = -1;
  // watched and looked: the bearing tried, and the one with a clear view.
  protected int m_iBearing;
  protected vector m_vSpot;
  // The first bearing with the truck in view, what the product said there of
  // a failed drive, the first bearing with something between, and those where
  // the product held nothing though the line to the truck's middle was free.
  protected int m_iClear = -1;
  protected string m_sAfter;
  protected string m_sHidden;
  protected int m_iMissed;
  protected bool m_bReached;
  // near: the box before the case took from it, and what was seen of his boarding.
  protected float m_fBox;
  protected bool m_bGettingIn;
  // left: since when nothing keeps the truck from the side but the time.
  protected float m_fAloneAt;

  void StavkaHqStandIn(notnull StavkaHqLogisticsSmoke smoke, notnull Vehicle truck)
  {
    m_Smoke = smoke;
    m_Truck = truck;
  }

  // Once a second before Stavka has control. True: the table is through, and
  // he stands where the rest of the run needs him.
  bool Step(float now)
  {
    if (!m_Truck) return true;
    if (m_Smoke.caseName == "near") return Near(now);
    if (m_Smoke.caseName == "left") return Left(now);
    return Watched(now);
  }

  // How far he stands from the truck now (-1: he is gone).
  float Metres()
  {
    if (!m_Truck || !StavkaHqLogistics.s_StavkaStandIn) return -1;
    return vector.Distance(StavkaHqLogistics.s_StavkaStandIn.GetOrigin(), m_Truck.GetOrigin());
  }

  //------------------------------------------------------------------------------------------------
  // near: beside the truck, getting in, out again, taking supplies.

  protected bool Near(float now)
  {
    ChimeraCharacter body = StavkaHqLogistics.s_StavkaStandIn;
    CompartmentAccessComponent access;
    if (body) access = body.GetCompartmentAccessComponent();
    if (m_iStep == 0)
    {
      if (!m_Smoke.CaseCheck(Stand(Beside(), true), "a soldier from a player loadout stands in for a living player")) return true;
      m_fBox = StavkaHqConstruction.Supplies(m_Truck);
      m_iStep = 1;
      return false;
    }
    if (m_iStep == 1)
    {
      float metres = vector.Distance(body.GetOrigin(), m_Truck.GetOrigin());
      m_Smoke.CaseCheck(metres <= 15 && !StavkaHqLogistics.StavkaTaken(m_Truck) && StavkaHqLogistics.StavkaTruck(m_Smoke.engine) == m_Truck, "a living player who only stands beside the truck does not hold it back", Math.Round(metres).ToString() + " m from it");
      BaseCompartmentSlot seat = Seat();
      if (!access || !seat || !access.GetInVehicle(m_Truck, seat, false, -1, ECloseDoorAfterActions.INVALID, false))
      {
        m_Smoke.Unproven("case near: a player getting into the truck holds it back", "the soldier could not be told to get in");
        m_iStep = 4;
        return false;
      }
      m_fStepAt = now;
      m_iStep = 2;
    }
    if (m_iStep == 2)
    {
      if (access.IsGettingIn() && !m_bGettingIn)
      {
        m_bGettingIn = true;
        m_Smoke.CaseCheck(StavkaHqLogistics.StavkaTaken(m_Truck) && StavkaHqLogistics.StavkaTruck(m_Smoke.engine) != m_Truck, "a player getting into the truck holds it back", Math.Round(now - m_fStepAt).ToString() + " s after he started");
      }
      if (!access.IsInCompartment() && now - m_fStepAt <= BOARD_SECONDS) return false;
      if (!m_bGettingIn) m_Smoke.Unproven("case near: a player getting into the truck holds it back", "he was never seen getting in");
      if (access.IsInCompartment()) m_Smoke.CaseCheck(StavkaHqLogistics.StavkaTruck(m_Smoke.engine) != m_Truck, "with him aboard the truck is not chosen");
      else m_Smoke.Unproven("case near: with him aboard the truck is not chosen", "he did not get in within " + BOARD_SECONDS.ToString() + " s");
      // A new soldier beside it: the one aboard goes with his seat.
      Stand(Beside(), true);
      m_iStep = 3;
      return false;
    }
    if (m_iStep == 3)
    {
      m_Smoke.CaseCheck(!StavkaHqLogistics.StavkaTaken(m_Truck) && StavkaHqLogistics.StavkaTruck(m_Smoke.engine) == m_Truck, "once nobody is in it or getting in, the truck is free again");
      m_iStep = 4;
    }
    if (m_iStep == 4)
    {
      Box(m_fBox - FALL);
      Print(string.Format("[StavkaHqLogisticsSmoke] case near: FORCED: %1 supplies leave the truck's box (%2 -> %3) with him beside it.", FALL, m_fBox, StavkaHqConstruction.Supplies(m_Truck)), LogLevel.NORMAL);
      m_fStepAt = now;
      m_iStep = 5;
      return false;
    }
    if (m_iStep == 5)
    {
      // The product looks once a second.
      if (now - m_fStepAt < 2) return false;
      m_Smoke.CaseCheck(StavkaHqLogistics.StavkaTaken(m_Truck) && StavkaHqLogistics.StavkaTruck(m_Smoke.engine) != m_Truck, "supplies that leave its box with a player beside it hold the truck back");
      Box(m_fBox);
      m_iStep = 6;
      return false;
    }
    if (now - m_fStepAt < StavkaHqLogistics.TAKING_SECONDS + 3) return false;
    m_Smoke.CaseCheck(!StavkaHqLogistics.StavkaTaken(m_Truck) && StavkaHqLogistics.StavkaTruck(m_Smoke.engine) == m_Truck, "a minute after the last supplies left it, the truck is free again", Math.Round(now - m_fStepAt).ToString() + " s");
    return true;
  }

  //------------------------------------------------------------------------------------------------
  // left: driven off, with him beside it, with a load of his in it, then alone.

  protected bool Left(float now)
  {
    if (m_iStep > 0 && m_iStep < 5 && now - m_fStepAt < SEEN_SECONDS) return false;
    bool free = StavkaHqLogistics.StavkaTruck(m_Smoke.engine) == m_Truck;
    bool counted = StavkaHqLogisticsSmoke.CountedDown(m_Truck);
    float alone = StavkaHqLogistics.StavkaAlone(m_Truck);
    string said = "free " + free.ToString() + ", on the clean-up list " + counted.ToString() + ", alone for " + Math.Round(alone).ToString() + " s, box " + StavkaHqConstruction.Supplies(m_Truck).ToString();
    if (m_iStep == 0)
    {
      m_fBox = StavkaHqConstruction.Supplies(m_Truck);
      Box(m_fBox - FALL);
    }
    else if (m_iStep == 1)
    {
      vector from = m_Truck.GetOrigin();
      if (!m_Smoke.CaseCheck(DriveOff() && Stand(Beside(), true), "the truck is put on a road away from its headquarters, a living player beside it", Math.Round(vector.DistanceXZ(from, m_Truck.GetOrigin())).ToString() + " m")) return true;
      Print("[StavkaHqLogisticsSmoke] case left: FORCED: the engineer truck is put from " + from.ToString() + " to " + m_Truck.GetOrigin().ToString() + ".", LogLevel.WARNING);
    }
    else if (m_iStep == 2)
    {
      m_Smoke.CaseCheck(!free && !counted && alone < 0, "driven off, with a player beside it, it is not the side's, and the game does not clean it up", said);
      Stand(Away(FAR), true);
      Box(m_fBox);
    }
    else if (m_iStep == 3)
    {
      // As if it had stood there for five minutes.
      StavkaHqLogistics.StavkaLongAlone(m_Truck);
      free = StavkaHqLogistics.StavkaTruck(m_Smoke.engine) == m_Truck;
      m_Smoke.CaseCheck(!free && counted && alone >= 0, "with a load of his in it, it stays his however long it stands, and the game may clean it up", said);
      Box(m_fBox - FALL);
      m_fAloneAt = now;
    }
    else if (m_iStep == 4)
    {
      m_Smoke.CaseCheck(!free && !counted && alone >= 0 && alone <= SEEN_SECONDS + 1, "without it, its time alone begins anew, and the game does not clean it up", said);
    }
    else
    {
      if (!free && now - m_fAloneAt <= StavkaHqLogistics.ALONE_SECONDS + 10) return false;
      m_Smoke.CaseCheck(free && now - m_fAloneAt >= StavkaHqLogistics.ALONE_SECONDS, "left alone for five minutes, it is the side's again where it stands", Math.Round(now - m_fAloneAt).ToString() + " s, " + said);
      return true;
    }
    m_fStepAt = now;
    m_iStep++;
    return false;
  }

  // Puts the truck on the road point whose distance is nearest to OFF_ROAD.
  protected bool DriveOff()
  {
    vector at = m_Truck.GetOrigin();
    array<BaseRoad> roads = {};
    SCR_AIWorld.Cast(GetGame().GetAIWorld()).GetRoadNetworkManager().GetRoadsInAABB(at - Vector(OFF_ROAD, 200, OFF_ROAD), at + Vector(OFF_ROAD, 200, OFF_ROAD), roads);
    float best = 50;
    vector put[4];
    foreach (BaseRoad road : roads)
    {
      if (road.GetWidth() < 4) continue;
      array<vector> line = {};
      road.GetPoints(line);
      for (int i = 1; i < line.Count(); i++)
      {
        float miss = Math.AbsFloat(vector.DistanceXZ(line[i], at) - OFF_ROAD);
        if (miss >= best) continue;
        best = miss;
        Math3D.DirectionAndUpMatrix(vector.Direction(line[i - 1], line[i]).Normalized(), vector.Up, put);
        put[3] = line[i] + vector.Up * 0.5;
      }
    }
    if (best >= 50) return false;
    m_Truck.Teleport(put);
    m_Truck.GetPhysics().SetVelocity("0 -0.1 0");
    return true;
  }

  protected vector Beside()
  {
    return m_Truck.CoordToParent(Vector(BESIDE, 0, 0));
  }

  protected BaseCompartmentSlot Seat()
  {
    BaseCompartmentManagerComponent compartments = BaseCompartmentManagerComponent.Cast(m_Truck.FindComponent(BaseCompartmentManagerComponent));
    if (!compartments) return null;
    array<BaseCompartmentSlot> slots = {};
    compartments.GetCompartments(slots);
    foreach (BaseCompartmentSlot slot : slots)
    {
      if (slot.GetType() == ECompartmentType.CARGO && !slot.GetOccupant()) return slot;
    }
    return null;
  }

  protected void Box(float supplies)
  {
    SCR_CampaignBuildingProviderComponent provider = StavkaHqConstruction.Provider(m_Truck);
    if (provider) SCR_ResourceComponent.FindResourceComponent(provider.GetOwner()).GetContainer(EResourceType.SUPPLIES).SetResourceValue(supplies);
  }

  //------------------------------------------------------------------------------------------------
  // watched and looked: what the product says of the truck with him at
  // different places, then the place the run goes on with.

  protected bool Watched(float now)
  {
    if (m_iStep == 0)
    {
      if (!m_Smoke.CaseCheck(Stand(Away(OFF), true), "a soldier from a player loadout stands in for a living player")) return true;
      m_iStep = 1;
      return false;
    }
    string seen = StavkaHqLogistics.StavkaSeen(m_Truck, false);
    string after = StavkaHqLogistics.StavkaSeen(m_Truck, true);
    if (m_iStep == 1)
    {
      // He faces the truck from eight sides in turn.
      string sight = Sight();
      int degrees = m_iBearing * 45;
      Print(string.Format("[StavkaHqLogisticsSmoke] case %1: from %2 m at bearing %3, facing the truck: \"%4\" (%5; %6).", m_Smoke.caseName, OFF, degrees, seen, Facing(), sight), LogLevel.NORMAL);
      if (seen == LOOK_SAID && m_iClear < 0)
      {
        m_iClear = m_iBearing;
        m_sAfter = after;
      }
      if (seen == "" && !m_bReached && m_sHidden == "") m_sHidden = "bearing " + degrees.ToString() + ": " + sight;
      if (seen != LOOK_SAID && m_bReached) m_iMissed++;
      m_iBearing++;
      if (m_iBearing < 8)
      {
        Stand(Away(OFF), true);
        return false;
      }
      string label = "a player " + OFF.ToString() + " m off with the truck in clear view before him holds its turn and its change of place";
      m_Smoke.CaseCheck(m_iMissed == 0, "wherever the line from his eye to the truck's middle is free, he holds it", m_iMissed.ToString() + " of 8 bearings");
      if (m_sHidden != "") m_Smoke.CaseCheck(true, "facing the truck with something between, he holds nothing", m_sHidden);
      else m_Smoke.Unproven("case " + m_Smoke.caseName + ": facing the truck with something between, he holds nothing", "the truck was in view from every bearing");
      if (m_iClear < 0)
      {
        m_Smoke.Unproven("case " + m_Smoke.caseName + ": " + label, "from no bearing is the truck in clear view");
        m_iBearing = 0;
        m_vSpot = Away(OFF);
        return Settle();
      }
      m_iBearing = m_iClear;
      m_vSpot = Away(OFF);
      degrees = m_iClear * 45;
      m_Smoke.CaseCheck(true, label, "bearing " + degrees.ToString());
      m_Smoke.CaseCheck(m_sAfter == "", "once a drive from there has failed, his look holds nothing", m_sAfter);
      Stand(m_vSpot, false);
      m_iStep = 2;
      return false;
    }
    if (m_iStep == 2)
    {
      m_Smoke.CaseCheck(seen == "", "with his back to the truck he holds nothing", seen + " (" + Facing() + ")");
      Stand(Away(CLOSE), false);
      m_iStep = 4;
      return false;
    }
    if (m_iStep == 4)
    {
      m_Smoke.CaseCheck(seen == NEAR_SAID && after == NEAR_SAID, "a player " + CLOSE.ToString() + " m off holds it wherever he looks, after a failed drive too", seen + " / " + after);
      Stand(Away(FAR), true);
      m_iStep = 5;
      return false;
    }
    m_Smoke.CaseCheck(seen == "", "a player " + FAR.ToString() + " m off holds nothing, whatever he looks at", seen);
    return Settle();
  }

  // looked: he goes on looking at the truck. watched: he turns his back.
  protected bool Settle()
  {
    bool looks = m_Smoke.caseName == "looked";
    Stand(m_vSpot, looks);
    StavkaHqLogistics.s_StavkaHeld = 0;
    StavkaHqLogistics.s_StavkaHeldFor = "";
    Print(string.Format("[StavkaHqLogisticsSmoke] case %1: FORCED: a living player stands at %2, %3 m from the engineer truck at %4, looking at it %5.", m_Smoke.caseName, m_vSpot, Math.Round(vector.Distance(m_vSpot, m_Truck.GetOrigin())), m_Truck.GetOrigin(), looks), LogLevel.NORMAL);
    return true;
  }

  protected vector Away(float metres)
  {
    float bearing = m_iBearing * 45 * Math.DEG2RAD;
    return m_Truck.GetOrigin() + Vector(Math.Sin(bearing) * metres, 0, Math.Cos(bearing) * metres);
  }

  // Where his body and his head point, against the way to the truck.
  protected string Facing()
  {
    ChimeraCharacter body = StavkaHqLogistics.s_StavkaStandIn;
    if (!body) return "gone";
    vector to = vector.Direction(body.EyePosition(), m_Truck.GetOrigin()).Normalized();
    string head = "none";
    AimingComponent aiming = body.GetHeadAimingComponent();
    if (aiming) head = vector.Dot(aiming.GetAimingDirectionWorld().Normalized(), to).ToString();
    return "cosine to the truck: body " + vector.Dot(body.GetWorldTransformAxis(2), to).ToString() + ", head " + head;
  }

  // What a line from his eye to the truck's middle meets, drawn as the product
  // draws it, which looks at the truck's nose and tail as well.
  protected string Sight()
  {
    ChimeraCharacter body = StavkaHqLogistics.s_StavkaStandIn;
    if (!body) return "gone";
    TraceParam trace = new TraceParam();
    trace.Start = body.EyePosition();
    trace.End = m_Truck.CoordToParent(Vector(0, StavkaHqLogistics.LOOK_ABOVE, 0));
    trace.Flags = TraceFlags.WORLD | TraceFlags.ENTS;
    trace.LayerMask = EPhysicsLayerPresets.Projectile;
    trace.Exclude = body;
    float part = GetGame().GetWorld().TraceMove(trace, null);
    string met = "the ground or nothing";
    m_bReached = part >= 1;
    if (trace.TraceEnt)
    {
      IEntity root = trace.TraceEnt.GetRootParent();
      met = root.ClassName();
      if (root.GetPrefabData()) met = FilePath.StripPath(root.GetPrefabData().GetPrefabName());
      if (root == m_Truck)
      {
        met = "the truck";
        m_bReached = true;
      }
    }
    float up = trace.Start[1] - body.GetOrigin()[1];
    return "his eye " + up.ToString() + " m up, the line to its middle free for " + part.ToString() + " of the way, then " + met;
  }

  // A new soldier at `at`, facing the truck or away from it; the one before goes.
  protected bool Stand(vector at, bool facing)
  {
    if (StavkaHqLogistics.s_StavkaStandIn) SCR_EntityHelper.DeleteEntityAndChildren(StavkaHqLogistics.s_StavkaStandIn);
    StavkaHqLogistics.s_StavkaStandIn = null;
    SCR_BasePlayerLoadout loadout = GetGame().GetLoadoutManager().GetRandomFactionLoadout(GetGame().GetFactionManager().GetFactionByKey(m_Smoke.engine));
    if (!loadout) return false;
    Resource resource = Resource.Load(loadout.GetLoadoutResource());
    if (!resource || !resource.IsValid()) return false;
    at[1] = GetGame().GetWorld().GetSurfaceY(at[0], at[2]);
    vector to = vector.Direction(at, m_Truck.GetOrigin());
    to[1] = 0;
    float yaw = to.ToYaw();
    if (!facing) yaw += 180;
    EntitySpawnParams params = new EntitySpawnParams();
    params.TransformMode = ETransformMode.WORLD;
    Math3D.AnglesToMatrix(Vector(yaw, 0, 0), params.Transform);
    params.Transform[3] = at;
    StavkaHqLogistics.s_StavkaStandIn = ChimeraCharacter.Cast(GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld(), params));
    return StavkaHqLogistics.s_StavkaStandIn != null;
  }
}
