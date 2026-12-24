// How the acceptance runs attach to the playable addon: `modded` classes on
// top of its own, so the playable addon knows nothing of them. Loaded without
// `-stavkaSmoke 1` this file changes nothing: the bridge starts as it does
// without this addon.

modded class StavkaRuntime
{
  // Smoke mode replaces the bridge for the whole process: the runtime is never
  // created, so a check cannot issue a request to the backend. Only the runs of
  // several matches start their bridges as a server does, on the fixture (Start).
  static bool StavkaAsOnServer()
  {
    return StavkaMatchesSmoke.Requested() || StavkaEvening.Requested();
  }

  override static void StartAll(notnull array<ref StavkaRuntime> runtimes)
  {
    if (SCR_BaseGameMode.StavkaSmokeRequested() && !StavkaAsOnServer()) return;
    super.StartAll(runtimes);
  }

  // An acceptance run may give a runtime a stand-in for the game's REST client
  // (StavkaFixtureTransport) before Start; any other process refuses one.
  // Everything above the transport, connect, tick, receipts and stop, is the
  // same either way.
  override bool Start(notnull StavkaConfig loaded)
  {
    if (SCR_BaseGameMode.StavkaSmokeRequested() && StavkaAsOnServer()) transport = new StavkaFixtureTransport();
    if (!transport || (StavkaFixtureTransport.Cast(transport) && !SCR_BaseGameMode.StavkaSmokeRequested()))
    {
      Print("[Stavka] A bridge outside an acceptance run talks only to the Commander; bridge disabled.", LogLevel.ERROR);
      return false;
    }
    // `-stavkaSmokePlayerFaction US|USSR`: the profile's `player_faction` for
    // this run's bridges (StavkaOneSideSmoke.c).
    if (SCR_BaseGameMode.StavkaSmokeRequested() && !StavkaOneSideSmoke.PlayerFaction().IsEmpty()) loaded.playerFaction = StavkaOneSideSmoke.PlayerFaction();
    return super.Start(loaded);
  }
}

modded class SCR_BaseGameMode
{
  protected ref StavkaSmoke m_StavkaSmoke;
  protected ref StavkaFramesRun m_StavkaFramesRun;
  protected ref StavkaTrials m_StavkaTrials;
  protected ref StavkaCoreSmoke m_StavkaCoreSmoke;
  protected ref StavkaJoinSmoke m_StavkaJoinSmoke;
  protected ref StavkaOffSmoke m_StavkaOffSmoke;
  protected ref StavkaCaptureTime m_StavkaCaptureTime;
  protected ref StavkaNoticeSmoke m_StavkaNoticeSmoke;
  protected ref StavkaMatchesSmoke m_StavkaMatchesSmoke;
  protected ref StavkaEvening m_StavkaEvening;
  protected ref StavkaHqSmoke m_StavkaHqSmoke;
  protected ref StavkaHqDualSmoke m_StavkaHqDualSmoke;
  protected ref StavkaHqProviderSmoke m_StavkaHqProviderSmoke;
  protected ref StavkaHqSquadsSmoke m_StavkaHqSquadsSmoke;
  protected ref StavkaHqLogisticsSmoke m_StavkaHqLogisticsSmoke;
  protected ref StavkaHqPlayerSmoke m_StavkaHqPlayerSmoke;
  protected ref StavkaHqNoticeSmoke m_StavkaHqNoticeSmoke;
  protected ref StavkaHqHandbackSmoke m_StavkaHqHandbackSmoke;
  protected ref StavkaHqVisitSmoke m_StavkaHqVisitSmoke;
  protected ref StavkaHqLimitsSmoke m_StavkaHqLimitsSmoke;
  protected ref StavkaHqChoicesSmoke m_StavkaHqChoicesSmoke;
  protected ref StavkaHqLapseSmoke m_StavkaHqLapseSmoke;
  protected ref StavkaHqDropsSmoke m_StavkaHqDropsSmoke;
  protected ref StavkaHqBuilderSmoke m_StavkaHqBuilderSmoke;
  protected ref StavkaHqWornSmoke m_StavkaHqWornSmoke;
  protected ref StavkaHqRecruitSmoke m_StavkaHqRecruitSmoke;
  protected ref StavkaHqAsideSmoke m_StavkaHqAsideSmoke;
  protected ref StavkaHqEndsSmoke m_StavkaHqEndsSmoke;
  protected ref StavkaHqAfterEndSmoke m_StavkaHqAfterEndSmoke;
  protected ref StavkaHqAwakeSmoke m_StavkaHqAwakeSmoke;
  protected ref StavkaPatrolsSmoke m_StavkaPatrolsSmoke;
  protected ref StavkaHiddenBaseSmoke m_StavkaHiddenBaseSmoke;
  protected ref StavkaEye m_StavkaEye;
  protected ref StavkaHqFactsSmoke m_StavkaHqFactsSmoke;
  protected ref StavkaReporter m_StavkaReporter;
  protected ref StavkaWireSmoke m_StavkaWireSmoke;
  protected ref StavkaHqErrorsSmoke m_StavkaHqErrorsSmoke;
  protected bool m_StavkaSmokeChecked;

  static bool StavkaSmokeRequested()
  {
    string mode;
    return System.GetCLIParam("stavkaSmoke", mode) && mode == "1";
  }

  // The playable addon's own OnGameModeStart runs first: it resets the seats,
  // holds and providers of the world and subscribes the squads, then finds no
  // bridge to start (StavkaRuntime.StartAll above). A run that needs the seat
  // takes it here, in the same call, before the game's first seize-task fill.
  override protected void OnGameModeStart()
  {
    super.OnGameModeStart();
    if (!Replication.IsServer()) return;
    // `-stavkaReport 1`: what the player tool needs to know (StavkaReporter.c),
    // beside any run or none.
    if (StavkaReporter.Requested()) m_StavkaReporter = new StavkaReporter();
    // `-stavkaSmokeEye 1`, beside a run of the HQ seat: an observer 4 km away
    // (StavkaEye.c).
    if (StavkaSmokeRequested() && StavkaEye.Requested()) m_StavkaEye = new StavkaEye();
    // `-stavkaSmoke 1 -stavkaSmokeMatches none|grant`: two matches in this
    // process (StavkaMatchesSmoke.c); super has started the bridge.
    if (StavkaSmokeRequested() && StavkaMatchesSmoke.Requested()) { m_StavkaMatchesSmoke = new StavkaMatchesSmoke(m_aStavkaRuntimes); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeFrames match|stock|sites`: what Stavka costs
    // the frames (StavkaFramesRun.c).
    if (StavkaSmokeRequested() && StavkaFramesRun.Requested()) { m_StavkaFramesRun = new StavkaFramesRun(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeEvening MINUTES`: matches one after the other
    // for hours (StavkaEvening.c); super has started the bridges.
    if (StavkaSmokeRequested() && StavkaEvening.Requested()) { m_StavkaEvening = new StavkaEvening(m_aStavkaRuntimes); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeOneSide 1`: the squads' run of a match where
    // players may join one side only (StavkaOneSideSmoke.c).
    if (StavkaSmokeRequested() && StavkaOneSideSmoke.Asked()) { m_StavkaHqSquadsSmoke = new StavkaOneSideSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqSquads 1`: the squad execution run owns
    // the process (StavkaHqSquadsSmoke.c). It starts here, after the reset,
    // so its seats do not depend on the order of modded game modes.
    // `-stavkaSmoke 1 -stavkaSmokeHqLogistics 1`: the integrated construction
    // and logistics run (StavkaHqLogisticsSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqLogisticsSmoke.Requested()) { m_StavkaHqLogisticsSmoke = new StavkaHqLogisticsSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSquadsSmoke.Requested()) { m_StavkaHqSquadsSmoke = new StavkaHqSquadsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqPlayer 1`: the commander handoff with a
    // real player (StavkaHqPlayerSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqPlayerSmoke.Requested()) { m_StavkaHqPlayerSmoke = new StavkaHqPlayerSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqHandback 1`: a simulated takeover with an
    // Establish task open (StavkaHqHandbackSmoke.c) owns the process.
    if (StavkaSmokeRequested() && StavkaHqHandbackSmoke.Requested()) { m_StavkaHqHandbackSmoke = new StavkaHqHandbackSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqVisit 1`: simulated visits of a player
    // commander who leaves Seize tasks behind (StavkaHqVisitSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqVisitSmoke.Requested()) { m_StavkaHqVisitSmoke = new StavkaHqVisitSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqNotice 1`: what a player is told about who
    // commands their side (StavkaHqNoticeSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqNoticeSmoke.Requested()) { m_StavkaHqNoticeSmoke = new StavkaHqNoticeSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqLimits 1`: what the seat's squads may take
    // and which bases they hold (StavkaHqLimitsSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqLimitsSmoke.Requested()) { m_StavkaHqLimitsSmoke = new StavkaHqLimitsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqChoices 1`: what the seat offers and what
    // idle squads choose (StavkaHqChoicesSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqChoicesSmoke.Requested()) { m_StavkaHqChoicesSmoke = new StavkaHqChoicesSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqLapse 1`: what squads do when the seat is
    // lost and back, and when they stand still (StavkaHqLapseSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqLapseSmoke.Requested()) { m_StavkaHqLapseSmoke = new StavkaHqLapseSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqDrops 1`: what a squad does whose waypoint
    // goes before it is there (StavkaHqDropsSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqDropsSmoke.Requested()) { m_StavkaHqDropsSmoke = new StavkaHqDropsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqBuilder 1`: what the squad does that built a
    // base (StavkaHqBuilderSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqBuilderSmoke.Requested()) { m_StavkaHqBuilderSmoke = new StavkaHqBuilderSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqWorn 1`: squads that cannot do their task any
    // more (StavkaHqWornSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqWornSmoke.Requested()) { m_StavkaHqWornSmoke = new StavkaHqWornSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqRecruit 1`: where squads are recruited once
    // the side holds a control point (StavkaHqRecruitSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqRecruitSmoke.Requested()) { m_StavkaHqRecruitSmoke = new StavkaHqRecruitSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqAside 1`: where a squad stands up at every
    // base of the map (StavkaHqAsideSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqAsideSmoke.Requested()) { m_StavkaHqAsideSmoke = new StavkaHqAsideSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqEnds 1`: how the seat's tasks end and what
    // the Commander hears of it (StavkaHqEndsSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqEndsSmoke.Requested()) { m_StavkaHqEndsSmoke = new StavkaHqEndsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqAfterEnd 1`: what every player may read
    // once the game has ended (StavkaHqAfterEndSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqAfterEndSmoke.Requested()) { m_StavkaHqAfterEndSmoke = new StavkaHqAfterEndSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqAwake 1`: the seat's squads with the only
    // player far away (StavkaHqAwakeSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqAwakeSmoke.Requested()) { m_StavkaHqAwakeSmoke = new StavkaHqAwakeSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqFacts 1`: what the seat's Commander is
    // told once it asks (StavkaHqFactsSmoke.c).
    if (StavkaSmokeRequested() && StavkaHqFactsSmoke.Requested()) { m_StavkaHqFactsSmoke = new StavkaHqFactsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokePatrols hold|roam|off`: the game's ambient
    // patrols beside both seats (StavkaPatrolsSmoke.c).
    if (StavkaSmokeRequested() && StavkaPatrolsSmoke.Requested()) { m_StavkaPatrolsSmoke = new StavkaPatrolsSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHiddenBase 1`: which built bases the
    // Commander is told of (StavkaHiddenBaseSmoke.c); with
    // `-stavkaSmokeHiddenBaseSquads 1` where the bridge orders squads.
    if (StavkaSmokeRequested() && StavkaHiddenBaseSmoke.Requested()) { m_StavkaHiddenBaseSmoke = new StavkaHiddenBaseSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqOff 1`: what refused keys and a silent
    // service do to the seat (StavkaOffSmoke.c).
    if (StavkaSmokeRequested() && StavkaOffSmoke.SeatRequested()) { m_StavkaOffSmoke = new StavkaOffSmoke(true); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeWire 1`: the texts, numbers, replies and the
    // largest bodies of the wire, with both seats (StavkaWireSmoke.c).
    if (StavkaSmokeRequested() && StavkaWireSmoke.Requested()) { m_StavkaWireSmoke = new StavkaWireSmoke(); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHqErrors 1`: what one script error costs
    // (StavkaHqErrorsSmoke.c). Its bridges are this game mode's own.
    if (StavkaSmokeRequested() && StavkaHqErrorsSmoke.Requested()) { m_StavkaHqErrorsSmoke = new StavkaHqErrorsSmoke(m_aStavkaRuntimes); m_StavkaSmokeChecked = true; return; }
    // `-stavkaSmoke 1 -stavkaSmokeHq 1`: the HQ seat's acceptance run. It holds
    // the seat here, before the game's first seize-task fill.
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested() && StavkaHqProviderSmoke.Requested()) { m_StavkaHqProviderSmoke = new StavkaHqProviderSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested() && StavkaHqDualSmoke.Requested()) { m_StavkaHqDualSmoke = new StavkaHqDualSmoke(); m_StavkaSmokeChecked = true; return; }
    if (StavkaSmokeRequested() && StavkaHqSmoke.Requested()) { m_StavkaHqSmoke = new StavkaHqSmoke(); m_StavkaSmokeChecked = true; return; }
  }

  override protected void EOnFrame(IEntity owner, float timeSlice)
  {
    super.EOnFrame(owner, timeSlice);
    if (!m_StavkaSmokeChecked && Replication.IsServer())
    {
      m_StavkaSmokeChecked = true;
      // `-stavkaSmokeFirstOrder <trials>` runs the first-order trials in
      // place of the smoke's assertions.
      if (StavkaSmokeRequested() && StavkaTrials.Requested() > 0) m_StavkaTrials = new StavkaTrials();
      // `-stavkaSmokeCore 1`: the bridge's own rules (StavkaCoreSmoke.c).
      else if (StavkaSmokeRequested() && StavkaCoreSmoke.Requested()) m_StavkaCoreSmoke = new StavkaCoreSmoke();
      // `-stavkaSmokeJoin 1`: a worn squad that joins another where a player
      // would see it vanish (StavkaJoinSmoke.c).
      else if (StavkaSmokeRequested() && StavkaJoinSmoke.Requested()) m_StavkaJoinSmoke = new StavkaJoinSmoke();
      // `-stavkaSmokeOff 1`: what the owner reads when the service refuses
      // the bridge or does not answer it (StavkaOffSmoke.c).
      else if (StavkaSmokeRequested() && StavkaOffSmoke.Requested()) m_StavkaOffSmoke = new StavkaOffSmoke(false);
      // `-stavkaSmokeCaptureTime 1`: what an antenna costs a capture (StavkaCaptureTime.c).
      else if (StavkaSmokeRequested() && StavkaCaptureTime.Requested()) m_StavkaCaptureTime = new StavkaCaptureTime();
      // `-stavkaSmokeNotice 1`: what the players of both sides are told where
      // the squads are ordered directly (StavkaNoticeSmoke.c).
      else if (StavkaSmokeRequested() && StavkaNoticeSmoke.Requested()) m_StavkaNoticeSmoke = new StavkaNoticeSmoke();
      else if (StavkaSmokeRequested()) m_StavkaSmoke = new StavkaSmoke();
    }
    if (m_StavkaReporter) m_StavkaReporter.Update();
    if (m_StavkaSmoke) m_StavkaSmoke.Update(timeSlice);
    if (m_StavkaFramesRun) m_StavkaFramesRun.Update(timeSlice);
    if (m_StavkaMatchesSmoke) m_StavkaMatchesSmoke.Update();
    if (m_StavkaEvening) m_StavkaEvening.Update();
    if (m_StavkaHqSmoke) m_StavkaHqSmoke.Update(timeSlice);
    if (m_StavkaHqDualSmoke) m_StavkaHqDualSmoke.Update(timeSlice);
    if (m_StavkaHqProviderSmoke) m_StavkaHqProviderSmoke.Update(timeSlice);
    if (m_StavkaHqSquadsSmoke) m_StavkaHqSquadsSmoke.Update(timeSlice);
    if (m_StavkaHqLogisticsSmoke) m_StavkaHqLogisticsSmoke.Update(timeSlice);
    if (m_StavkaHqPlayerSmoke) m_StavkaHqPlayerSmoke.Update(timeSlice);
    if (m_StavkaHqNoticeSmoke) m_StavkaHqNoticeSmoke.Update(timeSlice);
    if (m_StavkaHqHandbackSmoke) m_StavkaHqHandbackSmoke.Update(timeSlice);
    if (m_StavkaHqVisitSmoke) m_StavkaHqVisitSmoke.Update(timeSlice);
    if (m_StavkaHqLimitsSmoke) m_StavkaHqLimitsSmoke.Update(timeSlice);
    if (m_StavkaHqChoicesSmoke) m_StavkaHqChoicesSmoke.Update(timeSlice);
    if (m_StavkaHqLapseSmoke) m_StavkaHqLapseSmoke.Update(timeSlice);
    if (m_StavkaHqDropsSmoke) m_StavkaHqDropsSmoke.Update(timeSlice);
    if (m_StavkaHqBuilderSmoke) m_StavkaHqBuilderSmoke.Update(timeSlice);
    if (m_StavkaHqWornSmoke) m_StavkaHqWornSmoke.Update(timeSlice);
    if (m_StavkaHqRecruitSmoke) m_StavkaHqRecruitSmoke.Update(timeSlice);
    if (m_StavkaHqAsideSmoke) m_StavkaHqAsideSmoke.Update(timeSlice);
    if (m_StavkaHqEndsSmoke) m_StavkaHqEndsSmoke.Update(timeSlice);
    if (m_StavkaHqAfterEndSmoke) m_StavkaHqAfterEndSmoke.Update(timeSlice);
    if (m_StavkaHqAwakeSmoke) m_StavkaHqAwakeSmoke.Update(timeSlice);
    if (m_StavkaPatrolsSmoke) m_StavkaPatrolsSmoke.Update(timeSlice);
    if (m_StavkaHiddenBaseSmoke) m_StavkaHiddenBaseSmoke.Update(timeSlice);
    if (m_StavkaEye) m_StavkaEye.Update();
    if (m_StavkaHqFactsSmoke) m_StavkaHqFactsSmoke.Update(timeSlice);
    if (m_StavkaWireSmoke) m_StavkaWireSmoke.Update(timeSlice);
    if (m_StavkaHqErrorsSmoke) m_StavkaHqErrorsSmoke.Update();
    if (m_StavkaTrials) m_StavkaTrials.Update(timeSlice);
    if (m_StavkaCoreSmoke) m_StavkaCoreSmoke.Update(timeSlice);
    if (m_StavkaJoinSmoke) m_StavkaJoinSmoke.Update(timeSlice);
    if (m_StavkaOffSmoke) m_StavkaOffSmoke.Update(timeSlice);
    if (m_StavkaCaptureTime) m_StavkaCaptureTime.Update(timeSlice);
    if (m_StavkaNoticeSmoke) m_StavkaNoticeSmoke.Update(timeSlice);
  }

  override protected void OnGameModeEnd(SCR_GameModeEndData endData)
  {
    if (m_StavkaMatchesSmoke) m_StavkaMatchesSmoke.Ended();
    if (m_StavkaEvening) m_StavkaEvening.Ended(endData);
    if (m_StavkaHqLogisticsSmoke) m_StavkaHqLogisticsSmoke.Finish("the game ended the match");
    if (m_StavkaHqPlayerSmoke) m_StavkaHqPlayerSmoke.Finish("the game ended the match");
    if (m_StavkaHqHandbackSmoke) m_StavkaHqHandbackSmoke.Finish("the game ended the match");
    if (m_StavkaHqVisitSmoke) m_StavkaHqVisitSmoke.Finish("the game ended the match");
    if (m_StavkaHqSquadsSmoke) { m_StavkaHqSquadsSmoke.OnGameEnd(endData); m_StavkaHqSquadsSmoke.Finish("the game ended the match"); }
    super.OnGameModeEnd(endData);
  }
}
