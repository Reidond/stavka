// What one script error costs, enabled only by the authority's start parameters
// `-stavkaSmoke 1 -stavkaSmokeHqErrors 1` on a Conflict world with the commander
// role. No network, credentials, model or players.
//
// First what the engine does with an error, since nothing can catch one and the
// playable addon is written for it. Then errors are planted, one place at a
// time, in the code of one of two real bridges on StavkaFixtureTransport: in a
// refresh, in the timers of the squads and of construction, in an order, in
// what a tick is made of and at the end of the match; and in an order to a
// squad, on a registry of its own. The bridges are the game mode's own, so its
// frame and its end of the match are the real ones. The result is
// $profile:stavka-hq-errors-smoke-result.json.

// The planted errors: reading a field of nothing, which leaves the function it
// is in (StavkaErrorKinds). The classes below ask at the top of a function.
class StavkaPlant
{
  static bool s_bOn;
  // "<place> <engine faction>": how many errors are still to come there, -1
  // for one at every call.
  static ref map<string, int> s_Left = new map<string, int>();
  static ref map<string, int> s_Calls = new map<string, int>();
  static ref map<string, int> s_Errors = new map<string, int>();
  static StavkaErrorKinds s_Nothing;
  static int s_iRead;

  static bool Here(string place, string faction)
  {
    if (!s_bOn) return false;
    string key = place + " " + faction;
    s_Calls.Set(key, s_Calls.Get(key) + 1);
    int left = s_Left.Get(key);
    if (left == 0) return false;
    if (left > 0) s_Left.Set(key, left - 1);
    s_Errors.Set(key, s_Errors.Get(key) + 1);
    return true;
  }
}

modded class StavkaGroups
{
  override void Refresh()
  {
    if (StavkaPlant.Here("registry", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Refresh();
  }

  override void Spawn(StavkaCommand command)
  {
    if (StavkaPlant.Here("spawn", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Spawn(command);
  }
}

modded class StavkaHq
{
  override void Refresh()
  {
    if (StavkaPlant.Here("seat", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Refresh();
  }

  override void Select(StavkaCommand command)
  {
    if (StavkaPlant.Here("order", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Select(command);
  }

  override string ToJson()
  {
    if (StavkaPlant.Here("json", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    return super.ToJson();
  }
}

modded class StavkaSnapshot
{
  override string Build(int tick, bool forceFull)
  {
    if (StavkaPlant.Here("body", registry.config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    return super.Build(tick, forceFull);
  }

  // Another kind: a call on nothing gives an empty text, and the message goes on
  // with it.
  override string MissionJson()
  {
    string mission = super.MissionJson();
    StavkaErrorKinds none;
    if (StavkaPlant.Here("mission", registry.config.engineFaction)) mission.Replace(StavkaWire.Quote(registry.config.mapName), StavkaWire.Quote(none.Name()));
    return mission;
  }
}

modded class StavkaHqSquads
{
  override void ObserveSquads(float now)
  {
    if (StavkaPlant.Here("squads", faction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.ObserveSquads(now);
  }

  override void Issue(StavkaHq hq, float now)
  {
    StavkaPlant.Here("issue", faction);
    super.Issue(hq, now);
  }
}

modded class StavkaHqConstruction
{
  override void Tick()
  {
    if (StavkaPlant.Here("build", faction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Tick();
  }
}

modded class StavkaHqLogistics
{
  override static void Stop(string why)
  {
    if (StavkaPlant.Here("trucks", "")) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.Stop(why);
  }
}

modded class StavkaRuntime
{
  override void End(SCR_GameModeEndData endData)
  {
    if (StavkaPlant.Here("end", config.engineFaction)) StavkaPlant.s_iRead = StavkaPlant.s_Nothing.value;
    super.End(endData);
  }
}

// What the engine does after an error, as far as the addon is written for it.
class StavkaErrorKinds
{
  static ref array<string> s_Went = {};
  static int s_iTimer;
  static int s_iOtherTimer;
  int value;
  string kept;

  string Name() { return "name"; }

  // Each of these reads a field of nothing.
  static void Leave() { StavkaErrorKinds none; int x = none.value; s_Went.Insert("left function"); }
  static void Between() { Leave(); s_Went.Insert("between"); }
  static void Heard() { s_Went.Insert("heard"); }
  static void Timer() { s_iTimer++; StavkaErrorKinds none; int x = none.value; s_iTimer = -1000; }
  static void OtherTimer() { s_iOtherTimer++; }
  string Text(string text, bool wrong)
  {
    StavkaErrorKinds none;
    int x;
    if (wrong) x = none.value;
    kept = text;
    return text;
  }
}

class StavkaHqErrorsSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float WATCH_SECONDS = 5;

  ref StavkaRuntime us;
  ref StavkaRuntime ussr;
  ref StavkaFixtureTransport usWire;
  ref StavkaFixtureTransport ussrWire;
  ref array<string> results = {};
  bool failed;
  bool done;
  bool gameEnded;
  int phase;
  float nextAt = 10;
  // Counts at the start of the phase (Mark).
  ref map<string, int> calls = new map<string, int>();
  ref map<string, int> errors = new map<string, int>();
  int usTick;
  int ussrTick;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqErrors", value) && value == "1";
  }

  void StavkaHqErrorsSmoke(array<ref StavkaRuntime> runtimes)
  {
    StavkaPlant.s_bOn = true;
    StavkaConfig shared = new StavkaConfig();
    shared.enabled = true;
    shared.hqMode = true;
    shared.hqDual = true;
    shared.sessionId = "everon-hq-errors-smoke";
    shared.missionId = "everon-hq-errors-smoke";
    shared.mapName = "Everon";
    shared.epoch = 1;
    shared.uploadTerrain = false;
    usWire = new StavkaFixtureTransport();
    usWire.strict = true;
    us = StavkaHqEndsSmoke.Bridge(shared, "US", usWire);
    ussrWire = new StavkaFixtureTransport();
    ussrWire.strict = true;
    ussr = StavkaHqEndsSmoke.Bridge(shared, "USSR", ussrWire);
    if (us) runtimes.Insert(us);
    if (ussr) runtimes.Insert(ussr);
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqErrorsSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqErrorsSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  // ---------------------------------------------------------------- counting

  void Mark()
  {
    calls.Copy(StavkaPlant.s_Calls);
    errors.Copy(StavkaPlant.s_Errors);
    usTick = us.tick;
    ussrTick = ussr.tick;
  }

  int Calls(string key) { return StavkaPlant.s_Calls.Get(key) - calls.Get(key); }
  int Errors(string key) { return StavkaPlant.s_Errors.Get(key) - errors.Get(key); }
  // Ticks answered since then.
  int UsTicks() { return us.tick - usTick; }
  int UssrTicks() { return ussr.tick - ussrTick; }

  void Plant(string key, int count = -1)
  {
    Print("[StavkaHqErrorsSmoke] planted: " + key + ", " + count.ToString() + ".", LogLevel.NORMAL);
    Mark();
    StavkaPlant.s_Left.Set(key, count);
  }

  void Clear(string key)
  {
    StavkaPlant.s_Left.Set(key, 0);
    Print("[StavkaHqErrorsSmoke] cleared: " + key + ", " + Errors(key).ToString() + " errors.", LogLevel.NORMAL);
  }

  static bool OncePerSecond(int count) { return count >= WATCH_SECONDS - 1 && count <= WATCH_SECONDS + 1; }

  bool Commands(StavkaRuntime bridge, string engineFaction)
  {
    return bridge.active && bridge.hq.InControl() && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(engineFaction);
  }

  string Ticks() { return UsTicks().ToString() + " US and " + UssrTicks().ToString() + " USSR ticks"; }

  // ------------------------------------------------------------------ phases

  void Update()
  {
    if (done) return;
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < nextAt) return;
    nextAt = now + WATCH_SECONDS;
    if (!us || !ussr || !us.hq || !ussr.hq) { Check(false, "both bridges start"); Finish(); return; }
    phase++;
    Step(now);
  }

  void Step(float now)
  {
    if (phase == 1) { Kinds(); return; }
    if (phase == 2)
    {
      GetGame().GetCallqueue().Remove(StavkaErrorKinds.Timer);
      GetGame().GetCallqueue().Remove(StavkaErrorKinds.OtherTimer);
      Check(StavkaErrorKinds.s_iTimer >= 9 && StavkaErrorKinds.s_iOtherTimer >= 9, "the engine: a timer that ends in an error runs again at its next time, and the other timers run",
        StavkaErrorKinds.s_iTimer.ToString() + " and " + StavkaErrorKinds.s_iOtherTimer.ToString() + " runs in 5 s, one each 0.5 s");
      usWire.mode = "llm";
      ussrWire.mode = "llm";
      nextAt = SETTLE_SECONDS;
      return;
    }
    if (phase == 3)
    {
      Check(Commands(us, "US") && Commands(ussr, "USSR") && StavkaHqSquads.ForFaction("US") && StavkaHqSquads.ForFaction("USSR") && StavkaHqConstruction.Peek("US") && StavkaHqConstruction.Peek("USSR"),
        "before any error: both sides are commanded, with squads and construction");
      Plant("registry US");
      return;
    }
    if (phase == 4)
    {
      Clear("registry US");
      Refreshed("registry", "the registry's refresh");
      Plant("seat US");
      return;
    }
    if (phase == 5)
    {
      Clear("seat US");
      Refreshed("seat", "the seat's refresh");
      Plant("squads US");
      return;
    }
    if (phase == 6)
    {
      Clear("squads US");
      Check(OncePerSecond(Errors("squads US")) && OncePerSecond(Calls("issue US")), "an error in every run of the US squads' timer: the run goes on after it, once a second", Errors("squads US").ToString() + " errors, orders looked at " + Calls("issue US").ToString() + " times");
      Check(OncePerSecond(Calls("squads USSR")) && OncePerSecond(Calls("issue USSR")), "meanwhile the USSR squads' timer runs", Calls("squads USSR").ToString() + " times");
      Plant("build US");
      return;
    }
    if (phase == 7)
    {
      Clear("build US");
      Check(OncePerSecond(Errors("build US")) && OncePerSecond(Calls("build USSR")), "an error in US construction: USSR construction, in the same timer, runs", Calls("build USSR").ToString() + " times");
      Plant("build USSR");
      return;
    }
    if (phase == 8)
    {
      Clear("build USSR");
      Check(OncePerSecond(Errors("build USSR")) && OncePerSecond(Calls("build US")), "and the other way round", Calls("build US").ToString() + " times");
      Plant("order US", 2);
      usWire.Queue("errors-1", "seize:1", us.hq.revision);
      return;
    }
    if (phase == 9)
    {
      Check(usWire.Saw("/api/tick", Receipt("errors-1")), "an order that ends in an error is answered as failed");
      Check(Commands(us, "US") && UsTicks() > 10 && Commands(ussr, "USSR") && UssrTicks() > 10, "the bridges tick on after it", Ticks());
      // As the Commander does with an order it has no answer to.
      usWire.Queue("errors-1", "seize:1", us.hq.revision);
      return;
    }
    if (phase == 10)
    {
      Check(Calls("order US") == 1, "the same order again is not carried out again", Calls("order US").ToString() + " times carried out");
      Clear("order US");
      SquadOrder();
      // No base has this number, so the answer is known.
      usWire.Queue("errors-2", "seize:99999", us.hq.revision);
      return;
    }
    if (phase == 11)
    {
      Check(usWire.Saw("/api/tick", StavkaHqDualSmoke.Receipt("errors-2", "failed", "hq_option_unavailable")), "the next order gets its own answer");
      Check(usWire.unreadable + ussrWire.unreadable + usWire.regressed + ussrWire.regressed == 0, "no tick was refused so far");
      Plant("json USSR", 1);
      return;
    }
    if (phase == 12)
    {
      Check(ussrWire.regressed == 0 && ussrWire.foreign == 0, "an error in what the USSR side is offered: no tick says it is offered what the US side is", ussrWire.regressed.ToString() + " refused by the Commander");
      Check(Errors("json USSR") == 1 && Commands(ussr, "USSR") && UssrTicks() > 2, "the next USSR tick is good and Stavka still commands USSR", Ticks());
      Check(Commands(us, "US") && UsTicks() > 10, "US is commanded all the while");
      Plant("body US", 1);
      return;
    }
    if (phase == 13)
    {
      Check(Errors("body US") == 1 && Commands(us, "US") && UsTicks() > 2, "an error that cuts a US tick off: an older one does not go in its place, the next one is good and Stavka still commands US", Ticks());
      Plant("mission US", 1);
      return;
    }
    if (phase == 14)
    {
      Check(usWire.unreadable == 1 && Commands(us, "US") && UsTicks() > 2, "an error that leaves an empty text in a US tick: the app refuses that tick, the next one is good and Stavka still commands US", Ticks());
      Check(Commands(ussr, "USSR") && UssrTicks() > 10, "USSR is commanded all the while");
      Plant("mission US");
      nextAt = now + 10;
      return;
    }
    if (phase == 15)
    {
      Check(us.active && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("US") && Errors("mission US") >= 3 && Errors("mission US") <= 4, "an error in every US tick: the game's AI commander gets the seat, and the bridge goes on asking, less and less often",
        Errors("mission US").ToString() + " errors in 10 s");
      Check(Commands(ussr, "USSR") && UssrTicks() > 20, "meanwhile USSR is commanded", Ticks());
      Clear("mission US");
      // Keys refused ten minutes ago in the same outage, one more tick the app
      // cannot read, and keys refused again after it. Nothing waits for the
      // clock: the start of the wait and the next request are moved.
      us.keysRefused = true;
      us.keysRefusedAt = now - StavkaRuntime.KEYS_WAIT_MINUTES * 60;
      Plant("mission US", 1);
      usWire.tickStatus = 401;
      us.nextRequest = now;
      nextAt = now + 1;
      return;
    }
    if (phase == 16)
    {
      Check(us.active && Errors("mission US") == 1 && !us.keysRefused, "a tick the app cannot read ends a wait for refused keys: the app looks at the keys first");
      us.nextRequest = now;
      nextAt = now + 1;
      return;
    }
    if (phase == 17)
    {
      Check(us.active && us.keysRefused, "keys refused after it are waited out from then on");
      usWire.tickStatus = 200;
      us.nextRequest = now;
      nextAt = now + 12;
      return;
    }
    if (phase == 18)
    {
      Check(Commands(us, "US") && usWire.Count("/api/connect") == 1, "the error is gone: Stavka commands US again, with no new connect");
      EndMatch();
      Finish();
    }
  }

  // The same in a direct-squad session, where an order is to spawn or send a
  // squad. The error comes before a squad is made.
  void SquadOrder()
  {
    StavkaConfig settings = new StavkaConfig();
    settings.engineFaction = "US";
    StavkaGroups registry = new StavkaGroups(settings);
    StavkaCommand order = new StavkaCommand();
    order.id = "errors-squad";
    order.kind = "spawn_group";
    order.valid = true;
    Plant("spawn US");
    registry.Execute(order);
    registry.Execute(order);
    StavkaCommandReceipt receipt = registry.receipts.Get(order.id);
    string answer = "no answer";
    if (receipt) answer = receipt.ToJson();
    Check(receipt && receipt.status == "failed" && receipt.reason == "script_error", "an order to a squad that ends in an error is answered as failed", answer);
    Check(Calls("spawn US") == 1, "and that order again is not carried out again", Calls("spawn US").ToString() + " times carried out");
    Clear("spawn US");
  }

  static string Receipt(string id) { return "{\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":\"failed\""; }

  void Refreshed(string place, string name)
  {
    Check(OncePerSecond(Errors(place + " US")), "an error in every run of " + name + " of US: one a second, not one a frame", Errors(place + " US").ToString() + " errors");
    Check(Commands(us, "US") && UsTicks() > 10, "the US bridge ticks on", Ticks());
    Check(OncePerSecond(Calls(place + " USSR")) && Commands(ussr, "USSR") && UssrTicks() > 10, "the USSR bridge, updated after it in the same frame, refreshes and ticks on", Calls(place + " USSR").ToString() + " refreshes");
  }

  // Called from the frame, in the engine's call: what an error left out is
  // missing from s_Went.
  void Kinds()
  {
    StavkaErrorKinds.s_Went.Clear();
    StavkaErrorKinds.Between();
    StavkaErrorKinds.s_Went.Insert("caller");
    Check(Went() == "between,caller", "the engine: reading a field of nothing leaves the function, and its callers go on", Went());
    StavkaErrorKinds one = new StavkaErrorKinds();
    StavkaErrorKinds other = new StavkaErrorKinds();
    one.Text("one", false);
    string got = other.Text("other", true);
    Check(got == "one" && other.kept.IsEmpty(), "the engine: a function that is left gives back what it gave last time, here another object's; a field keeps its own", "[" + got + "], [" + other.kept + "]");
    StavkaErrorKinds.s_Went.Clear();
    ScriptInvoker invoker = new ScriptInvoker();
    invoker.Insert(StavkaErrorKinds.Leave);
    invoker.Insert(StavkaErrorKinds.Heard);
    invoker.Invoke();
    StavkaErrorKinds.s_Went.Insert("caller");
    Check(Went() == "heard,caller", "the engine: a listener that ends in an error does not keep the next one or the caller from going on", Went());
    GetGame().GetCallqueue().CallLater(StavkaErrorKinds.Timer, 500, true);
    GetGame().GetCallqueue().CallLater(StavkaErrorKinds.OtherTimer, 500, true);
  }

  static string Went()
  {
    string all;
    foreach (int i, string went : StavkaErrorKinds.s_Went)
    {
      if (i > 0) all += ",";
      all += went;
    }
    return all;
  }

  void OnGameEnded(SCR_GameModeEndData endData) { gameEnded = true; }

  // The game's own end, with an error in both things the addon does before it.
  void EndMatch()
  {
    SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
    mode.GetOnGameModeEnd().Insert(OnGameEnded);
    Plant("end US");
    Plant("trucks ");
    array<int> winners = {};
    winners.Insert(GetGame().GetFactionManager().GetFactionIndex(StavkaHqDualSmoke.FactionOf("US")));
    mode.EndGameMode(SCR_GameModeEndData.Create(EGameOverTypes.FACTION_VICTORY_SCORE, null, winners));
    Check(StavkaPlant.s_Errors.Get("end US") == 1 && StavkaPlant.s_Errors.Get("trucks ") == 1, "the match ends with an error in the US bridge's end and one in the trucks' end");
    Check(gameEnded && mode.GetState() == SCR_EGameModeState.POSTGAME, "the game's own end of the match runs all the same", SCR_Enum.GetEnumName(SCR_EGameModeState, mode.GetState()));
    Check(StavkaHq.ForFaction("USSR") == null, "the USSR bridge ends as always: its seat goes back to the game");
    mode.GetOnGameModeEnd().Remove(OnGameEnded);
    StavkaPlant.s_Left.Clear();
  }

  void Finish()
  {
    done = true;
    StavkaPlant.s_bOn = false;
    if (us) us.Stop();
    if (ussr) ussr.Stop();
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-errors-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqErrorsSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
