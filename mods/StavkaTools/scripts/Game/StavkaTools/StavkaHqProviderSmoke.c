// The acceptance run of the HQ seat's provider seam (StavkaHq.c,
// StavkaHqProvider), enabled only by `-stavkaSmoke 1 -stavkaSmokeHq 1
// -stavkaSmokeHqProvider 1` on a Conflict world with the commander role. No
// network, model or construction code: real US bridges (StavkaRuntime) talk
// to StavkaFixtureTransport, and a stand-in provider of kind "establish"
// hands over fixed fragments. Acceptance and grants come only from the
// bridge's own connect and tick handling. The stand-in makes no game task.
// The result is $profile:stavka-hq-provider-smoke-result.json.
class StavkaHqSmokeProvider : StavkaHqProvider
{
  static const string TASK_ID = "US_EstablishBase_smoke";
  // What a real provider (construction) reports once a player takes the
  // seat: the same task, read only, no crew.
  static const string TASK_IDLE = "{\"task_id\":\"US_EstablishBase_smoke\",\"kind\":\"establish\",\"state\":\"created\",\"activity\":{\"groups\":0,\"members_alive\":0,\"stage\":\"idle\"}}";
  static const string TASK = "{\"task_id\":\"US_EstablishBase_smoke\",\"kind\":\"establish\",\"state\":\"created\",\"activity\":{\"groups\":1,\"members_alive\":4,\"stage\":\"moving\"}}";
  ref array<string> offered = {};
  ref array<string> live = {};
  string refusal;
  string madeId = TASK_ID;
  int options;
  int selects;
  int tasks;

  int Calls() { return options + selects + tasks; }

  // Like construction: a player in the seat stops the crew at once, and the
  // live task is reported read only from then on.
  void OnSeatChanged(string engineFaction, string seat)
  {
    if (engineFaction != "US" || seat != "player") return;
    foreach (int i, string fragment : live)
    {
      if (fragment == TASK) live.Set(i, TASK_IDLE);
    }
  }

  override void Options(SCR_CampaignFaction faction, notnull array<string> optionJson)
  {
    options++;
    foreach (string fragment : offered) optionJson.Insert(fragment);
  }

  override string Select(SCR_CampaignFaction faction, string optionId, out string taskId)
  {
    selects++;
    taskId = "";
    if (!refusal.IsEmpty()) return refusal;
    taskId = madeId;
    live.Insert(TASK);
    return "";
  }

  override void Tasks(SCR_CampaignFaction faction, notnull array<string> taskJson)
  {
    tasks++;
    foreach (string fragment : live) taskJson.Insert(fragment);
  }
}

class StavkaHqProviderSmoke
{
  static const float SETTLE_SECONDS = 60;
  static const float STEP_SECONDS = 1.5;
  static const string SITE_A = "{\"option_id\":\"establish:1\",\"kind\":\"establish\",\"label\":\"Establish base A\",\"position\":[100,0,100],\"target_id\":\"base-x\"}";
  static const string SITE_A_MOVED = "{\"option_id\":\"establish:1\",\"kind\":\"establish\",\"label\":\"Establish base A\",\"position\":[120,0,100],\"target_id\":\"base-x\"}";
  static const string SITE_B = "{\"option_id\":\"establish:2\",\"kind\":\"establish\",\"label\":\"Establish base B\",\"position\":[300,0,300],\"target_id\":\"base-y\"}";
  // Prefix establish:, kind seize: shown as a Seize, it would run as an Establish.
  static const string WRONG_KIND = "{\"option_id\":\"establish:9\",\"kind\":\"seize\",\"label\":\"Seize shown, establish run\"}";
  static const string NO_KIND = "{\"option_id\":\"establish:8\",\"label\":\"no kind\"}";
  static const string NO_SUFFIX = "{\"option_id\":\"establish:\",\"kind\":\"establish\",\"label\":\"no suffix\"}";
  static const string TASK_NO_ID = "{\"kind\":\"establish\",\"state\":\"created\",\"label\":\"task-without-id\"}";
  static const string TASK_WRONG_KIND = "{\"task_id\":\"US_WrongKind_smoke\",\"kind\":\"seize\",\"state\":\"created\"}";
  static const string TASK_LATER = "{\"task_id\":\"US_EstablishBase_smoke\",\"kind\":\"establish\",\"state\":\"created\",\"activity\":{\"groups\":1,\"members_alive\":3,\"stage\":\"building\"}}";

  ref StavkaHqSmokeProvider provider;
  ref StavkaRuntime bridge;
  ref StavkaFixtureTransport wire;
  ref array<string> results = {};
  bool failed;
  bool done;
  int phase;
  float nextAt;
  int mark;
  int revisionMark;

  static bool Requested()
  {
    string value;
    return System.GetCLIParam("stavkaSmokeHqProvider", value) && value == "1";
  }

  void StavkaHqProviderSmoke()
  {
    provider = new StavkaHqSmokeProvider();
    provider.offered.Insert(SITE_A);
    provider.offered.Insert("not json");
    provider.offered.Insert("{\"option_id\":\"seize:1\",\"kind\":\"establish\"}");
    provider.offered.Insert(WRONG_KIND);
    provider.offered.Insert(NO_KIND);
    provider.offered.Insert(NO_SUFFIX);
    // A second establish:1, later in the list: the first one wins.
    provider.offered.Insert(SITE_A);
    StavkaHq.RegisterProvider("establish", provider);
    StavkaHq.GetOnSeatChanged().Insert(provider.OnSeatChanged);
    // First a US bridge with hq_squads but no hq_construction.
    Begin(false, 200);
  }

  // A US bridge from a normal config, behind the fixture.
  void Begin(bool construction, int connectStatus)
  {
    StavkaConfig config = new StavkaConfig();
    config.enabled = true;
    config.hqMode = true;
    config.hqSquads = true;
    config.hqConstruction = construction;
    config.engineFaction = "US";
    config.faction = "BLUFOR";
    config.ConfigureTemplates();
    config.sessionId = "everon-hq-provider-smoke";
    config.missionId = "everon-hq-provider-smoke";
    config.mapName = "Everon";
    config.epoch = 1;
    config.uploadTerrain = false;
    wire = new StavkaFixtureTransport();
    wire.connectStatus = connectStatus;
    if (connectStatus != 200) wire.connectBody = "{\"error\":\"unknown key hq_construction\"}";
    bridge = new StavkaRuntime();
    bridge.transport = wire;
    if (!bridge.Start(config)) bridge = null;
  }

  void Check(bool condition, string label, string detail = "")
  {
    string line = label;
    if (!detail.IsEmpty()) line += " (" + detail + ")";
    if (condition) Print("[StavkaHqProviderSmoke] PASS " + line, LogLevel.NORMAL);
    else { failed = true; Print("[StavkaHqProviderSmoke] FAIL " + line, LogLevel.ERROR); }
    results.Insert("{\"name\":" + StavkaWire.Quote(label) + ",\"ok\":" + condition.ToString() + ",\"detail\":" + StavkaWire.Quote(detail) + "}");
  }

  static string Receipt(string id, string status, string reason)
  {
    return "{\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":" + StavkaWire.Quote(status) + ",\"reason\":" + StavkaWire.Quote(reason) + "}";
  }

  bool Offers(string optionId)
  {
    if (!bridge || !bridge.hq) return false;
    foreach (StavkaHqOption option : bridge.hq.options) { if (option.id == optionId) return true; }
    return false;
  }

  int EstablishOptions()
  {
    int count;
    if (!bridge || !bridge.hq) return 0;
    foreach (StavkaHqOption option : bridge.hq.options) { if (option.kind == "establish") count++; }
    return count;
  }

  void Update(float timeSlice)
  {
    if (done) return;
    if (bridge) bridge.Update(timeSlice);
    float now = GetGame().GetWorld().GetWorldTime() * 0.001;
    if (now < SETTLE_SECONDS || now < nextAt) return;
    nextAt = now + STEP_SECONDS;
    if (!bridge) { Check(false, "the bridge starts from a normal config"); Finish(); return; }
    Step();
    phase++;
  }

  void Step()
  {
    StavkaHq hq = bridge.hq;
    if (phase == 0)
    {
      Check(bridge.connected && hq.SquadsAccepted() && !hq.ConstructionAccepted() && !wire.Last("/api/connect").Contains("hq_construction"), "hq_construction not declared: not accepted", wire.Last("/api/connect"));
      Check(provider.Calls() == 0 && !wire.Saw("/api/tick", "establish"), "not negotiated: the provider is never asked and nothing establish is sent");
      wire.Queue("p-0", "establish:1", hq.revision);
      return;
    }
    if (phase == 1)
    {
      Check(wire.Saw("/api/tick", Receipt("p-0", "failed", "hq_construction_disabled")) && provider.Calls() == 0, "not negotiated: an establish select fails hq_construction_disabled");
      // The Commander refuses a tick: this bridge stops and gives the seat back.
      wire.tickStatus = 400;
      return;
    }
    if (phase == 2)
    {
      Check(!bridge.active && StavkaHq.ForFaction("US") == null, "the first bridge stopped and released the seat");
      Begin(true, 400);
      nextAt += 3;
      return;
    }
    if (phase == 3)
    {
      Check(bridge && wire.Saw("/api/connect", "\"hq_squads\":true,\"hq_construction\":true") && !bridge.active && !hq.ConstructionAccepted() && StavkaHq.ForFaction("US") == null && provider.Calls() == 0,
        "a 400 to a connect with hq_construction: not accepted, the bridge stops, the provider is never asked");
      Begin(true, 200);
      nextAt += 3;
      return;
    }
    if (phase == 4)
    {
      Check(bridge.connected && hq.ConstructionAccepted() && wire.Last("/api/connect").Contains("\"hq_squads\":true,\"hq_construction\":true"), "a 200 to a connect with hq_construction accepts it");
      Check(Offers("establish:1") && wire.Last("/api/tick").Contains(SITE_A) && provider.options > 0, "the provider's option is sent as given");
      Check(EstablishOptions() == 1, "malformed, foreign-kind or duplicate fragments are not offered", EstablishOptions().ToString() + " establish options");
      Check(!Offers("establish:9") && !Offers("establish:8") && !Offers("establish:") && !wire.Last("/api/tick").Contains("Seize shown"), "an establish: id with kind seize, a missing kind or an empty suffix is not offered");
      revisionMark = hq.revision;
      return;
    }
    if (phase == 5)
    {
      Check(hq.revision == revisionMark, "the same options keep the revision", "r" + revisionMark.ToString() + " -> r" + hq.revision.ToString());
      provider.offered.Set(0, SITE_A_MOVED);
      return;
    }
    if (phase == 6)
    {
      Check(hq.revision > revisionMark && wire.Last("/api/tick").Contains(SITE_A_MOVED), "a moved site moves the revision", "r" + revisionMark.ToString() + " -> r" + hq.revision.ToString());
      mark = provider.selects;
      wire.Queue("p-1", "establish:1", hq.revision);
      return;
    }
    if (phase == 7)
    {
      Check(wire.Saw("/api/tick", Receipt("p-1", "failed", "hq_option_unavailable")) && provider.selects == mark, "no grant: no establish select reaches the provider");
      wire.mode = "llm";
      return;
    }
    if (phase == 8)
    {
      Check(hq.InControl(), "a grant by tick reply");
      provider.refusal = "some_internal_reason";
      mark = provider.selects;
      wire.Queue("p-2", "establish:1", hq.revision + 5);
      wire.Queue("p-3", "establish:9", hq.revision);
      wire.Queue("p-3b", "establish:8", hq.revision);
      wire.Queue("p-4", "establish:1", hq.revision);
      return;
    }
    if (phase == 9)
    {
      Check(wire.Saw("/api/tick", Receipt("p-2", "failed", "hq_revision_stale")), "a stale revision never reaches the provider");
      Check(wire.Saw("/api/tick", Receipt("p-3", "failed", "hq_option_unavailable")) && wire.Saw("/api/tick", Receipt("p-3b", "failed", "hq_option_unavailable")), "an option not listed (also a dropped wrong-kind or kindless one) never reaches the provider");
      Check(wire.Saw("/api/tick", Receipt("p-4", "failed", "hq_native_refused")) && provider.selects == mark + 1, "an unknown provider refusal reads hq_native_refused");
      provider.refusal = "hq_option_unavailable";
      wire.Queue("p-5", "establish:1", hq.revision);
      return;
    }
    if (phase == 10)
    {
      Check(wire.Saw("/api/tick", Receipt("p-5", "failed", "hq_option_unavailable")), "a listed provider refusal passes");
      provider.refusal = "";
      wire.Queue("p-6", "establish:1", hq.revision);
      return;
    }
    if (phase == 11)
    {
      Check(wire.Saw("/api/tick", Receipt("p-6", "completed", provider.madeId)), "the provider's read-back task id is the receipt");
      Check(wire.Last("/api/tick").Contains(StavkaHqSmokeProvider.TASK) && !Offers("establish:1"), "a live establish task is sent as given, and no new site is offered");
      revisionMark = hq.revision;
      mark = provider.selects;
      wire.Queue("p-7", "establish:1", hq.revision);
      provider.live.Set(0, TASK_LATER);
      provider.live.Insert(TASK_LATER);
      provider.live.Insert(TASK_NO_ID);
      return;
    }
    if (phase == 12)
    {
      Check(wire.Saw("/api/tick", "\"command_id\":\"p-7\"") && !wire.Saw("/api/tick", Receipt("p-7", "completed", provider.madeId)) && provider.selects == mark, "a live establish task: a second site is refused before the provider");
      Check(wire.Last("/api/tick").Contains(TASK_LATER) && hq.revision == revisionMark, "activity churn keeps the revision");
      string tick = wire.Last("/api/tick");
      // The task_id field only: a completed receipt carries the same bare id.
      string field = "\"task_id\":\"" + StavkaHqSmokeProvider.TASK_ID + "\"";
      int first = tick.IndexOf(field);
      Check(first >= 0 && tick.IndexOfFrom(first + 1, field) < 0 && !tick.Contains("task-without-id"), "a duplicate task id or a task without one is not reported");
      provider.offered.Insert(SITE_B);
      provider.live.Clear();
      provider.live.Insert(TASK_WRONG_KIND);
      return;
    }
    if (phase == 13)
    {
      Check(!wire.Last("/api/tick").Contains("US_WrongKind_smoke") && !Offers("establish:1") && !Offers("establish:2"), "a task of another kind is not reported, and still counts toward the live cap");
      provider.live.Clear();
      return;
    }
    if (phase == 14)
    {
      Check(Offers("establish:1") && Offers("establish:2"), "no live establish task: sites are offered again");
      mark = provider.selects;
      wire.Queue("p-8", "establish:1", hq.revision);
      wire.Queue("p-9", "establish:2", hq.revision);
      return;
    }
    if (phase == 15)
    {
      Check(wire.Saw("/api/tick", Receipt("p-8", "completed", provider.madeId)) && wire.Saw("/api/tick", "\"command_id\":\"p-9\"") && !wire.Saw("/api/tick", Receipt("p-9", "completed", provider.madeId)) && provider.selects == mark + 1,
        "two selects in one reply: only the first site is made");
      // A live establish task with its crew at work when the player comes.
      provider.live.Clear();
      provider.live.Insert(StavkaHqSmokeProvider.TASK);
      SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
      SCR_CampaignFaction faction = hq.OwnFaction();
      if (handler && faction) handler.SetFactionCommander(faction, 4244);
      return;
    }
    if (phase == 16)
    {
      mark = provider.selects;
      Check(hq.seat == "player" && !Offers("establish:1") && wire.Last("/api/tick").Contains("\"seat\":\"player\""), "a player commander: no establish option");
      // The first tick that says a player holds the seat, not the last one.
      string firstSeat = wire.First("/api/tick", "\"seat\":\"player\"");
      string shown = firstSeat;
      int seatAt = firstSeat.IndexOf("\"seat\":");
      if (seatAt >= 0) shown = firstSeat.Substring(seatAt, firstSeat.Length() - seatAt);
      Check(!firstSeat.IsEmpty() && firstSeat.Contains(StavkaHqSmokeProvider.TASK_IDLE) && !firstSeat.Contains("\"stage\":\"moving\""),
        "the first snapshot with a player in the seat reads the task as the stopped provider does (read only, no crew), never the crew at work", StavkaHqDualSmoke.Head(shown, 400));
      wire.Queue("p-10", "establish:1", hq.revision);
      return;
    }
    if (phase == 17)
    {
      Check(wire.Saw("/api/tick", Receipt("p-10", "failed", "hq_seat_held_by_player")) && provider.selects == mark, "a player commander: an establish select is refused before the provider");
      SCR_CampaignFactionCommanderHandlerComponent back = StavkaHq.Handler();
      SCR_CampaignFaction own = hq.OwnFaction();
      if (back && own) back.SetFactionCommander(own, SCR_Faction.AI_COMMANDER_ID);
      wire.mode = "rule";
      return;
    }
    if (phase == 18)
    {
      Check(bridge.active && !hq.InControl() && !Offers("establish:1") && !SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds("US"), "the grant ends: the seat goes to the game's AI, no establish option is listed, and the bridge goes on");
      bridge.Stop();
      Check(StavkaHq.ForFaction("US") == null, "the bridge stops: the seat is released");
      mark = provider.Calls();
      return;
    }
    if (phase == 19)
    {
      Check(provider.Calls() == mark, "released: the provider is not asked again");
      Finish();
    }
  }

  void Finish()
  {
    done = true;
    StavkaHq.GetOnSeatChanged().Remove(provider.OnSeatChanged);
    if (bridge) bridge.Stop();
    string status = "passed";
    if (failed) status = "failed";
    FileHandle file = FileIO.OpenFile("$profile:stavka-hq-provider-smoke-result.json", FileMode.WRITE);
    if (file)
    {
      file.Write("{\"status\":\"" + status + "\",\"assertions\":" + StavkaSnapshot.Join(results) + "}");
      file.Close();
    }
    Print("[StavkaHqProviderSmoke] DONE " + status + " " + results.Count().ToString() + " assertions.", LogLevel.NORMAL);
  }
}
