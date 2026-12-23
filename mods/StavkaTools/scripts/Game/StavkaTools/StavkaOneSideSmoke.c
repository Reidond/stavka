// The run of a match where players may join one side only (StavkaPlayers.c),
// enabled only by the authority's start parameters
//   -stavkaSmoke 1 -stavkaSmokeOneSide 1
//   [-stavkaSmokePlayerFaction US|USSR]  (default US: USSR is the closed side)
//   [-stavkaSmokeMinutes N]              (default 45)
// on Conflict HQ Commander (worlds/MP/CTI_Campaign_HQC_Eden.ent). No network,
// credentials, model or players.
//
// It is the squads' run with both seats (StavkaHqSquadsSmoke.c: its bridges,
// policy, checks and result file) under the key, without the simulated
// commander takeovers. Added here: which factions a player could join, a
// scenario restart the way an administrator makes one, all else in the
// second match; there a bridge of the closed side that stops for good and a
// new one; and the end: the run waits for a base the closed side's squads
// took on foot, then gives that side the control points it lacks by the
// game's own owner change, with an HQ radio that reaches them all, as the
// bases between do in a match, and moves its victory clock, fifteen minutes
// in a match, to five seconds. What a real client shows is not seen here: the
// server has none.
//
// `-stavkaSmokePlayerFaction US|USSR` without this run gives the key to any
// other run that starts bridges.
class StavkaOneSideSmoke : StavkaHqSquadsSmoke
{
  static const float STOPPED_SECONDS = 10;
  static const float WIN_SECONDS = 60;
  static const ResourceName CONTROLLER = "{6F89FDA38F7C3B86}Prefabs/Characters/Core/DefaultPlayerControllerMP_CampaignHQC.et";

  // These outlive the first match's world.
  protected static int s_iMatch;
  protected static bool s_bFailed;
  protected static ref array<string> s_aResults = {};

  string players;
  string closed;
  // start | stopped | again | match
  string stage = "start";
  float since;
  ref array<string> joinFaults = {};

  static bool Asked()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeOneSide", value) && value == "1";
  }

  // The key for the bridges of this process; empty without one.
  static string PlayerFaction()
  {
    string value;
    if (System.GetCLIParam("stavkaSmokePlayerFaction", value) && (value == "US" || value == "USSR")) return value;
    if (Asked()) return "US";
    return "";
  }

  void StavkaOneSideSmoke()
  {
    players = PlayerFaction();
    closed = "USSR";
    if (players == "USSR") closed = "US";
    s_iMatch++;
    if (s_iMatch == 1) { CheckProfiles(); return; }
    foreach (string result : s_aResults) results.Insert(result);
    if (s_bFailed) failed = true;
    // The closed side's first bridge stops at its first connect.
    if (wires.Get(closed)) wires.Get(closed).connectStatus = 401;
  }

  // The first faction that is not as it must be when players may join `only`,
  // or any side when that is empty: one that is closed has no room for a
  // player and is still playable for the game. Empty when all are right.
  static string Fault(string only)
  {
    array<Faction> all = {};
    GetGame().GetFactionManager().GetFactionsList(all);
    int sides;
    foreach (Faction one : all)
    {
      SCR_Faction faction = SCR_Faction.Cast(one);
      if (!faction) continue;
      string key = faction.GetFactionKey();
      if (key == "US" || key == "USSR" || key == "FIA") sides++;
      else if (!faction.IsPlayable()) continue;
      bool open = only.IsEmpty() || key == only;
      int limit = 0;
      if (open) limit = -1;
      if (!faction.IsPlayable() || faction.GetPlayerLimit() != limit || faction.IsAvailableForPlayer() != open)
        return key + ": playable " + faction.IsPlayable().ToString() + ", limit " + faction.GetPlayerLimit().ToString() + ", room for a player " + faction.IsAvailableForPlayer().ToString();
    }
    if (sides != 3) return sides.ToString() + " of US, USSR and FIA";
    return "";
  }

  // The first side for which the server's answer to a player's request to join
  // is not what it must be. It is asked of a player controller of the game's
  // own with no client behind it. Empty when all answers are right.
  static string Answer(string only)
  {
    IEntity controller = GetGame().SpawnEntityPrefab(Resource.Load(CONTROLLER), GetGame().GetWorld());
    if (!controller) return "no player controller";
    string wrong;
    SCR_PlayerFactionAffiliationComponent player = SCR_PlayerFactionAffiliationComponent.Cast(controller.FindComponent(SCR_PlayerFactionAffiliationComponent));
    if (!player) wrong = "the player controller has no side";
    array<string> sides = {"US", "USSR", "FIA"};
    foreach (string side : sides)
    {
      if (!wrong.IsEmpty()) break;
      bool accepted = player.StavkaAccepts(GetGame().GetFactionManager().GetFactionByKey(side));
      if (accepted != (only.IsEmpty() || side == only)) wrong = side + " accepted " + accepted.ToString();
    }
    SCR_EntityHelper.DeleteEntityAndChildren(controller);
    return wrong;
  }

  static void LogFactions()
  {
    SCR_FactionManager factions = SCR_FactionManager.Cast(GetGame().GetFactionManager());
    string line = "[StavkaHqSquadsSmoke] Factions, whose playable state can change here: " + factions.CanChangeFactionsPlayable().ToString() + ".";
    array<Faction> all = {};
    factions.GetFactionsList(all);
    foreach (Faction one : all)
    {
      SCR_Faction faction = SCR_Faction.Cast(one);
      if (faction) line += " " + faction.GetFactionKey() + " playable " + faction.IsPlayable().ToString() + " limit " + faction.GetPlayerLimit().ToString() + ";";
    }
    PrintFormat("%1", line, level: LogLevel.NORMAL);
  }

  // What a profile with these keys gives: the side players may join, "any", or
  // the line the server's owner reads.
  static string Profile(string keys)
  {
    string path = "$profile:stavka-one-side-smoke-profile.json";
    FileHandle file = FileIO.OpenFile(path, FileMode.WRITE);
    if (!file) return "no file";
    file.Write("{\"enabled\":true,\"session_id\":\"one-side\",\"mission_id\":\"one-side\",\"mission_epoch\":1,\"api_key\":\"none\",\"access_client_id\":\"none\",\"access_client_secret\":\"none\"" + keys + "}");
    file.Close();
    StavkaConfig probe = new StavkaConfig();
    string read;
    if (probe.LoadFrom(path) && probe.ApplyStartParameters())
    {
      read = "any";
      if (!probe.playerFaction.IsEmpty()) read = probe.playerFaction;
      if (probe.Side("US").playerFaction != probe.playerFaction || probe.Side("USSR").playerFaction != probe.playerFaction) read = "lost";
    }
    else read = probe.Off();
    FileIO.DeleteFile(path);
    return read;
  }

  void CheckProfiles()
  {
    string both = ",\"hq_mode\":true,\"hq_dual\":true";
    string refusal = "Profile refused: player_faction in $profile:stavka.json is missing or not acceptable; bridge disabled";
    Check(Profile(both) == "any", "a profile without the key closes no side");
    Check(Profile(both + ",\"player_faction\":\"US\"") == "US" && Profile(both + ",\"player_faction\":\"USSR\"") == "USSR", "both seats: either side can be the players'");
    Check(Profile(",\"hq_mode\":true,\"engine_faction\":\"USSR\",\"player_faction\":\"US\"") == "US", "one seat: the players' side is the other");
    array<string> wrong = {both + ",\"player_faction\":\"FIA\"", both + ",\"player_faction\":\"us\"", both + ",\"player_faction\":\"\"", both + ",\"player_faction\":true",
      ",\"player_faction\":\"US\"", ",\"hq_mode\":true,\"engine_faction\":\"US\",\"player_faction\":\"US\""};
    foreach (string keys : wrong)
    {
      string line = Profile(keys);
      Check(line.StartsWith(refusal), "a player_faction that cannot be used is refused by name: " + keys.Substring(1, keys.Length() - 1), line);
    }
  }

  override void Update(float timeSlice)
  {
    super.Update(timeSlice);
    if (done || startedAt < 0) return;
    float now = Now();
    if (stage == "start" && now - startedAt > 1)
    {
      stage = "stopped";
      LogFactions();
      Check(Fault(players).IsEmpty(), "match " + s_iMatch.ToString() + ": at the start a player could join " + players + " only, and the closed sides are still playable for the game", Fault(players));
      Check(Answer(players).IsEmpty(), "match " + s_iMatch.ToString() + ": the server accepts a request to join " + players + " and refuses one to join another side", Answer(players));
      SCR_Faction side = SCR_Faction.Cast(GetGame().GetFactionManager().GetFactionByKey(closed));
      side.SetIsPlayable(false);
      Check(side.IsPlayable(), "the game's own SetIsPlayable changes nothing in Conflict");
      if (s_iMatch > 1) return;
      s_aResults.Copy(results);
      s_bFailed = failed;
      done = true;
      Print("[StavkaHqSquadsSmoke] The scenario restarts now; no game mode end.", LogLevel.NORMAL);
      GameStateTransitions.RequestScenarioRestart();
    }
    else if (stage == "stopped" && now - startedAt > STOPPED_SECONDS)
    {
      stage = "again";
      Check(!bridges.Get(closed).active && StavkaHq.ForFaction(closed) == null && Fault("").IsEmpty(), "the " + closed + " bridge stopped for good: a player could join every side again", Fault(""));
      Check(Answer("").IsEmpty(), "the server then accepts a request to join any side", Answer(""));
      StavkaConfig config = shared.Side(closed);
      config.hqSquads = true;
      StavkaFixtureTransport wire = new StavkaFixtureTransport();
      StavkaRuntime runtime = Bridge(config, wire);
      Check(runtime != null && runtime.hq != null, closed + ": a new bridge holds the seat");
      if (!runtime) { Finish("no bridge for " + closed); return; }
      bridges.Set(closed, runtime);
      wires.Set(closed, wire);
      // As at the start of a world.
      StavkaPlayers.StartWorld();
    }
    else if (stage == "again" && now - startedAt > STOPPED_SECONDS + 5)
    {
      stage = "match";
      Check(Fault(players).IsEmpty(), "with the new bridge a player could join " + players + " only", Fault(players));
    }
  }

  override void Observe()
  {
    super.Observe();
    string fault = Fault(players);
    if (!fault.IsEmpty() && joinFaults.Count() < 3) joinFaults.Insert(fault);
  }

  // The closed side's own capture is what the run waits for.
  override bool Captured()
  {
    StavkaHqSquads executor = StavkaHqSquads.Last(closed);
    return executor && executor.captures > 0;
  }

  override void Takeovers()
  {
    foreach (string engine : engines) takenOver.Set(engine, true);
  }

  override void EndSteps(float now)
  {
    if (now < nextStep) return;
    nextStep = now + STEP_SECONDS;
    SCR_CampaignFaction side = SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(closed));
    if (endStep == 1)
    {
      StavkaHqSquads executor = StavkaHqSquads.Last(closed);
      Check(executor && executor.recruits > 0, closed + ": the closed side recruits squads");
      if (Captured()) Check(true, closed + ": the closed side's squads took a base", executor.captures.ToString());
      Check(joinFaults.IsEmpty(), "a player could join " + players + " only through the whole match", StavkaSnapshot.Join(joinFaults));
      int given = GivePoints(side);
      Print("[StavkaHqSquadsSmoke] " + closed + " gets " + given.ToString() + " control points.", LogLevel.NORMAL);
      endStep = 2;
      since = now;
      return;
    }
    if (endStep == 2)
    {
      if (side.GetVictoryTimestamp() == 0 && now - since < WIN_SECONDS) return;
      Check(side.GetVictoryTimestamp() != 0 && Fault(players).IsEmpty(), closed + ": the closed side's control points start its victory clock", side.GetControlPointsHeld().ToString() + " points");
      if (side.GetVictoryTimestamp() == 0) { Finish("no victory clock"); return; }
      ChimeraWorld world = GetGame().GetWorld();
      side.SetVictoryTimestamp(world.GetServerTimestamp().PlusSeconds(5));
      endStep = 3;
      since = now;
      return;
    }
    if (now - since < WIN_SECONDS) return;
    if (side.GetPauseByBlockTimestamp() != 0) Unproven(closed + ": the closed side wins", "an enemy at a control point stops its clock");
    else Check(false, closed + ": the closed side wins");
    Finish("the match did not end");
  }

  // The control points the side lacks to win. The game counts one only while
  // the side's HQ radio reaches it.
  int GivePoints(SCR_CampaignFaction side)
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    int held, given;
    foreach (SCR_CampaignMilitaryBaseComponent own : bases)
    {
      if (own.IsControlPoint() && StavkaHqSquads.OwnerOf(own) == closed) held++;
    }
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (held + given >= campaign.GetControlPointTreshold()) break;
      if (!base.IsControlPoint() || base.IsHQ() || !base.IsInitialized() || StavkaHqSquads.OwnerOf(base) == closed) continue;
      base.SetFaction(side);
      given++;
    }
    if (Home(closed)) StavkaHqRecruitSmoke.Widen(Home(closed), 20000);
    campaign.GetBaseManager().RecalculateRadioCoverageForced(side);
    return given;
  }

  override void OnGameEnd(SCR_GameModeEndData endData)
  {
    super.OnGameEnd(endData);
    Check(winner == closed && Fault(players).IsEmpty(), closed + ": the closed side wins the match", winner);
  }
}

modded class SCR_PlayerFactionAffiliationComponent
{
  // The server's own test of a request to join a side.
  bool StavkaAccepts(Faction faction)
  {
    return CanRequestFaction_S(faction);
  }
}
