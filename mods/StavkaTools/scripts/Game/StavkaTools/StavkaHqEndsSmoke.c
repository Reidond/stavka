// How the seat's tasks end and what the Commander hears of it
// (`hq.ended_tasks`, StavkaHq.c), enabled only by the authority's start
// parameters `-stavkaSmoke 1 -stavkaSmokeHqEnds 1` on a Conflict world with the
// commander role. No network, credentials, model or players.
//
// Two real bridges (StavkaRuntime) start from a dual-mode config and talk to
// StavkaFixtureTransport; the one the game offers more bases makes Seize tasks,
// the other only shows that it hears nothing of them. Each task is ended the
// way the game ends one: its state set and the task deleted in the same frame.
// A capture and a lost radio link are the game's own end of the task: the smoke
// only changes the base's owner, or the range of the main base's radio, which
// alone reaches the bases at the start. A player commander is stood in for through the
// game's commander-role entry point. The establish tasks are a stand-in
// provider's fragments, with no task in the game behind them. Everything is
// read from the ticks the bridge sent. The result is
// $profile:stavka-hq-ends-smoke-result.json.
class StavkaHqEndsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float STEP_SECONDS = 3;
  static const float OFFER_SECONDS = 30;
  static const int FAKE_PLAYER_ID = 4246;
  static const string KEY = "\"ended_tasks\"";

  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire;
  ref StavkaFixtureTransport ussrWire;
  // The side whose tasks end, and the other one.
  StavkaRuntime bridge;
  StavkaFixtureTransport wire;
  StavkaFixtureTransport otherWire;
  SCR_CampaignFaction faction;
  ref StavkaHqSmokeProvider provider;

  ref array<string> results = {};
  ref array<string> unproven = {};
  bool failed;
  bool done;
  string stage = "pick";
  float nextAt;
  // The ends to go through, and the one at hand.
  ref array<string> ends = {"unasked", "cancelled", "deleted", "failed", "player", "radio", "captured"};
  int selections;
  string optionId;
  string targetId;
  string taskId;
  float offeredUntil;
  float mainRange;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqEnds", value) && value == "1";
  }

  void StavkaHqEndsSmoke()
  {
    provider = new StavkaHqSmokeProvider();
    StavkaHq.RegisterProvider("establish", provider);
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-ends-smoke";
    shared.missionId = "everon-hq-ends-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    usWire = new StavkaFixtureTransport();
    us = Bridge(shared, "US", usWire);
    ussrWire = new StavkaFixtureTransport();
    ussr = Bridge(shared, "USSR", ussrWire);
  }

  static StavkaRuntime Bridge(StavkaConfig shared, string engineFaction, StavkaFixtureTransport transport)
  {
    StavkaConfig side = shared.Side(engineFaction);
    side.hqSquads = true;
    side.hqConstruction = true;
    return StavkaHqDualSmoke.Bridge(side, transport);
  }

  bool Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqEndsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqEndsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
    return condition;
  }

  void Unproven(string label, string detail)
  {
    Print("[StavkaHqEndsSmoke] UNPROVEN " + label + " (" + detail + ")", LogLevel.WARNING);
    unproven.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // An entry as the protocol writes it, whole: one with a reason more or less
  // does not match.
  string Entry(string outcome, string reason)
  {
    string json = "{\"task_id\":" + StavkaWire.Quote(taskId) + ",\"kind\":\"seize\",\"target_id\":" + StavkaWire.Quote(targetId) + ",\"outcome\":" + StavkaWire.Quote(outcome);
    if (!reason.IsEmpty()) json += ",\"reason\":" + StavkaWire.Quote(reason);
    return json + "}";
  }

  // How many ticks carried this text, a tick sent again counted each time.
  int Carried(string text)
  {
    int count;
    foreach (string body : wire.bodies) { if (body.Contains(text)) count++; }
    return count;
  }

  // What the last tick with ends said of them.
  string Said()
  {
    for (int i = wire.bodies.Count() - 1; i >= 0; i--)
    {
      int at = wire.bodies[i].IndexOf(KEY);
      if (at >= 0) return StavkaHqDualSmoke.Head(wire.bodies[i].Substring(at, wire.bodies[i].Length() - at), 400);
    }
    return "no tick said how a task ended";
  }

  void Forget()
  {
    wire.paths.Clear();
    wire.bodies.Clear();
  }

  SCR_CampaignMilitaryBaseComponent Base(string id) { return bridge.registry.bases.Get(id); }

  void Update(float timeSlice)
  {
    if (done) return;
    if (us) us.Update(timeSlice);
    if (ussr) ussr.Update(timeSlice);
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < SETTLE_SECONDS || now < nextAt) return;
    nextAt = now + STEP_SECONDS;
    if (!us || !ussr || !us.hq || !ussr.hq) { Check(false, "both bridges start"); Finish(); return; }
    if (stage == "pick") Pick(now);
    else if (stage == "make") Make(now);
    else if (stage == "end") End();
    else if (stage == "check") Checked(now);
    else if (stage == "acknowledged") Acknowledged(now);
    else if (stage == "gone") Gone();
    else if (stage == "limit") Limit();
    else if (stage == "refused") Refused();
    else if (stage == "last") Last();
  }

  void Pick(float now)
  {
    usWire.mode = "llm";
    ussrWire.mode = "llm";
    bridge = us;
    wire = usWire;
    otherWire = ussrWire;
    if (ussr.hq.options.Count() > us.hq.options.Count())
    {
      bridge = ussr;
      wire = ussrWire;
      otherWire = usWire;
    }
    faction = bridge.hq.OwnFaction();
    if (bridge.hq.options.IsEmpty())
    {
      Unproven("how a Seize task ends", "the game offered neither side a base this match");
      Finish();
      return;
    }
    StavkaHqOption option = bridge.hq.options[0];
    optionId = option.id;
    targetId = option.targetId;
    taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, faction.GetFactionKey(), option.callsign);
    Next(now);
  }

  void Next(float now)
  {
    offeredUntil = now + OFFER_SECONDS;
    stage = "make";
  }

  void Make(float now)
  {
    bool offered;
    foreach (StavkaHqOption option : bridge.hq.options) { if (option.id == optionId) offered = true; }
    if (!offered)
    {
      if (now < offeredUntil) return;
      Check(false, ends[0] + ": the base is offered again after the last task ended", targetId);
      Finish();
      return;
    }
    Forget();
    selections++;
    wire.Queue("ends-" + selections.ToString(), optionId, bridge.hq.revision);
    stage = "end";
  }

  // The game's own way: the state, then the task is deleted at once.
  void End()
  {
    string end = ends[0];
    SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!Check(task && system && wire.Last("/api/tick").Contains("\"task_id\":" + StavkaWire.Quote(taskId)), end + ": the seat made a Seize task and reports it", taskId)) { Finish(); return; }
    stage = "check";
    if (end == "captured") { Base(targetId).SetFaction(faction); return; }
    if (end == "radio") { mainRange = MainRadio(1); return; }
    if (end == "player") StavkaHq.Handler().SetFactionCommander(faction, FAKE_PLAYER_ID);
    if (end == "failed") system.SetTaskState(task, SCR_ETaskState.FAILED);
    else if (end != "deleted") system.SetTaskState(task, SCR_ETaskState.CANCELLED);
    system.DeleteTask(task);
    // The Commander is away for the next tick and the one sent again for it.
    if (end == "cancelled") wire.tickStatus = 503;
  }

  // The range of the main base's radio, set as the game does when an antenna
  // comes or goes. Returns what it was.
  float MainRadio(float range)
  {
    SCR_CampaignMilitaryBaseComponent main = faction.GetMainBase();
    float before = main.GetRadioRange();
    SCR_CoverageRadioComponent radio = SCR_CoverageRadioComponent.Cast(main.GetOwner().FindComponent(SCR_CoverageRadioComponent));
    for (int i = 0; i < radio.TransceiversCount(); i++)
    {
      RelayTransceiver relay = RelayTransceiver.Cast(radio.GetTransceiver(i));
      if (relay) relay.SetRange(range);
    }
    SCR_GameModeCampaign.GetInstance().GetBaseManager().RecalculateRadioCoverage(faction);
    return before;
  }

  void Checked(float now)
  {
    string end = ends[0];
    string last = wire.Last("/api/tick");
    if (end == "unasked")
    {
      Check(Carried(KEY) == 0 && !last.Contains(StavkaWire.Quote(taskId) + ",\"kind\""), "a Commander that never asked: the task leaves the ticks and nothing says how it ended", Said());
      usWire.reportEndedTasks = true;
      ussrWire.reportEndedTasks = true;
    }
    else if (end == "cancelled")
    {
      Check(Carried(Entry("cancelled", "")) == 2 && wire.SentAgain() == 2, "cancelled, and the game shows no reason: none is given; the entry is sent again while no tick is answered", Said());
      wire.tickStatus = 200;
      nextAt = now + 6;
      stage = "acknowledged";
      return;
    }
    else if (end == "deleted" || end == "failed") Check(Carried(Entry(end, "")) == 1 && Carried(KEY) == 1, end + ": said so, with no reason, in one tick", Said());
    else if (end == "player")
    {
      Check(Carried(Entry("cancelled", "a player held the faction's commander role")) == 1 && Carried(KEY) == 1, "cancelled while a player held the commander role: that is what the game shows", Said());
      StavkaHq.Handler().SetFactionCommander(faction, SCR_Faction.AI_COMMANDER_ID);
    }
    else if (end == "radio")
    {
      Check(!SCR_TaskSystem.GetTaskFromTaskID(taskId, false), "radio lost: the game itself ended the task", taskId + ", main base radio " + mainRange.ToString() + " m -> 1 m");
      Check(Carried(Entry("cancelled", "the base is out of the faction's radio reach")) == 1 && Carried(KEY) == 1, "radio lost: cancelled, the base is out of the faction's radio reach", Said());
      MainRadio(mainRange);
    }
    else if (end == "captured")
    {
      Check(!SCR_TaskSystem.GetTaskFromTaskID(taskId, false), "captured: the game itself ended the task", taskId);
      Check(Carried(Entry("completed", "the base is the faction's")) == 1 && Carried(KEY) == 1, "captured: completed, the base is the faction's", Said());
      Establish();
      return;
    }
    ends.RemoveOrdered(0);
    Next(now);
  }

  void Acknowledged(float now)
  {
    Check(Carried(Entry("cancelled", "")) == 3 && wire.SentAgain() == 3 && !wire.Last("/api/tick").Contains(KEY), "once a tick that carried it is answered the entry is gone", Said());
    ends.RemoveOrdered(0);
    Next(now);
  }

  static string Id(string group, int number)
  {
    if (number < 10) return "ends-" + group + "0" + number.ToString();
    return "ends-" + group + number.ToString();
  }

  static string Fragment(string id) { return "{\"task_id\":" + StavkaWire.Quote(id) + ",\"kind\":\"establish\",\"target_id\":\"base-x\",\"state\":\"created\"}"; }
  static string Deleted(string id) { return "{\"task_id\":" + StavkaWire.Quote(id) + ",\"kind\":\"establish\",\"target_id\":\"base-x\",\"outcome\":\"deleted\"}"; }

  void Establish()
  {
    Forget();
    for (int i = 1; i <= 20; i++) provider.live.Insert(Fragment(Id("a", i)));
    stage = "gone";
  }

  void Gone()
  {
    Check(wire.Last("/api/tick").Contains(Fragment("ends-a20")) && Carried(KEY) == 0, "20 live establish tasks are reported");
    provider.live.Clear();
    stage = "limit";
  }

  void Limit()
  {
    int sent;
    for (int n = 1; n <= 20; n++) sent += Carried(Deleted(Id("a", n)));
    Check(sent == 16 && Carried(KEY) == 1, "20 ends at once: 16 are sent, each as an establish task the game no longer holds", Said());
    // Ten end in a tick nobody answers, ten more before it is sent again: the
    // four oldest make room.
    Forget();
    for (int i = 1; i <= 20; i++) provider.live.Insert(Fragment(Id("b", i)));
    stage = "refused";
  }

  void Refused()
  {
    if (provider.live.Count() == 20)
    {
      Check(wire.Last("/api/tick").Contains(Fragment("ends-b20")) && Carried(KEY) == 0, "20 more are reported, and nothing is said again");
      for (int i = 0; i < 10; i++) provider.live.RemoveOrdered(0);
      bridge.hq.Refresh();
      wire.tickStatus = 503;
      return;
    }
    Check(Carried(Deleted("ends-b10")) == 2 && Carried(Deleted("ends-b11")) == 0, "ten ends in a tick that is not answered", Said());
    provider.live.Clear();
    bridge.hq.Refresh();
    wire.tickStatus = 200;
    nextAt += 5;
    stage = "last";
  }

  void Last()
  {
    int second;
    foreach (string body : wire.bodies) { if (body.Contains(Deleted("ends-b11")) && !body.Contains(Deleted("ends-b10")) && body.Contains(Deleted("ends-b20"))) second++; }
    Check(second == 1 && Carried(Deleted("ends-b11")) == 1 && Carried(Deleted("ends-b10")) == 3 && !wire.Last("/api/tick").Contains(KEY), "the answer clears what that tick carried and nothing else: the ten later ends go in the next tick, once", Said());
    Check(!otherWire.Saw("/api/tick", Tasks()), "the other side hears nothing of these Seize tasks");
    Finish();
  }

  string Tasks() { return "\"task_id\":\"" + faction.GetFactionKey() + "_Seize"; }

  void Finish()
  {
    done = true;
    if (us) us.Stop();
    if (ussr) ussr.Stop();
    string status = "passed";
    if (failed) status = "failed";
    else if (!unproven.IsEmpty()) status = "inconclusive";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-ends-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + ",\"unproven\":" + StavkaSnapshot.Join(unproven) + "}");
      file.Close();
    }
    Print("[StavkaHqEndsSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
