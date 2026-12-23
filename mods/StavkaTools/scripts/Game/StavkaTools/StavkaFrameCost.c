// What Stavka costs the server's frames. This file holds the clock and the
// parts it times; the run that uses it is StavkaFramesRun.c. Off, as in every
// other run, each part below goes straight to the playable addon's own code.
//
// The engine gives scripts a clock of whole milliseconds and no profiler. So
// there are two ways to time a call:
// - as it is (the default): whole milliseconds. Right on average over many
//   calls, and for what matters to a frame, the calls of several milliseconds.
// - fine (`-stavkaSmokeFramesFine 1`): each side of a call waits for the clock's
//   next millisecond and counts its turns there, against the turns of a whole
//   millisecond just before the call, which gives some ten microseconds. The
//   waits lengthen the frames, so such a run says nothing about them.

class StavkaFramePart
{
  string name;
  int calls;
  int totalMs;
  // The rest of the total, under a millisecond.
  int restUs;
  int maxUs;
  int windowCalls;
  int windowUs;
  int windowMaxUs;
  // Calls by length: steps of 10 us to 1 ms, of 100 us to 20 ms, of 1 ms on.
  ref map<int, int> lengths = new map<int, int>();

  static int Step(int us)
  {
    if (us < 1000) return us / 10 * 10;
    if (us < 20000) return us / 100 * 100;
    return us / 1000 * 1000;
  }

  void Add(int us)
  {
    calls++;
    restUs += us;
    totalMs += restUs / 1000;
    restUs = restUs % 1000;
    maxUs = Math.Max(maxUs, us);
    windowCalls++;
    windowUs += us;
    windowMaxUs = Math.Max(windowMaxUs, us);
    int step = Step(us);
    lengths.Set(step, lengths.Get(step) + 1);
  }

  // The length that `share` of the calls do not exceed, to its step.
  int Percentile(float share)
  {
    array<int> steps = {};
    foreach (int step, int count : lengths) steps.Insert(step);
    steps.Sort();
    int left = Math.Ceil(calls * share);
    foreach (int length : steps)
    {
      left -= lengths.Get(length);
      if (left <= 0) return length;
    }
    return maxUs;
  }

  float TotalUs()
  {
    return totalMs * 1000.0 + restUs;
  }

  void NextWindow()
  {
    windowCalls = 0;
    windowUs = 0;
    windowMaxUs = 0;
  }
}

class StavkaFrameClock
{
  // The fixture in the network's place: not Stavka's cost, so its own share is
  // taken off the call it happens in.
  static const string FIXTURE = "fixture";

  static bool s_On;
  static bool s_Fine;
  // Turns of the waiting loop in one millisecond.
  static int s_Turns = 1;
  static ref map<string, ref StavkaFramePart> s_Parts = new map<string, ref StavkaFramePart>();
  // The calls under way, outermost first: name, start, and what is not theirs.
  static ref array<string> s_Open = {};
  static ref array<int> s_From = {};
  static ref array<int> s_WaitUs = {};
  static ref array<int> s_OutsideUs = {};
  static ref array<int> s_InnerUs = {};
  // Stavka's time since the frame's start, and its calls of 1 ms and more.
  static int s_FrameUs;
  static string s_FrameParts;

  static void Start(bool fine)
  {
    s_On = true;
    s_Parts.Clear();
    s_Fine = fine;
  }

  // The time in milliseconds; fine: at the clock's next step, `turns` later.
  static int Edge(out int turns)
  {
    turns = 0;
    int now = System.GetTickCount();
    if (!s_Fine) return now;
    int next = System.GetTickCount();
    while (next == now)
    {
      turns++;
      next = System.GetTickCount();
    }
    return next;
  }

  static int WaitUs(int turns)
  {
    if (!s_Fine) return 0;
    return Math.Min(turns * 1000.0 / s_Turns, 1000);
  }

  static void Begin(string part)
  {
    int turns;
    int waited;
    int from = Edge(turns);
    if (s_Fine)
    {
      waited = WaitUs(turns) + 1000;
      from = Edge(turns);
      s_Turns = Math.Max(turns, 1);
    }
    s_Open.Insert(part);
    s_WaitUs.Insert(waited);
    s_OutsideUs.Insert(0);
    s_InnerUs.Insert(0);
    s_From.Insert(from);
  }

  static void End(string part)
  {
    int turns;
    int now = Edge(turns);
    int waited = WaitUs(turns);
    int last = s_Open.Count() - 1;
    // A script error left calls open: they are not counted.
    while (last >= 0 && s_Open[last] != part) { Drop(last); last--; }
    if (last < 0) return;
    int own = Math.Max(0, (now - s_From[last]) * 1000 - waited - s_OutsideUs[last]);
    int outside = s_OutsideUs[last] + s_WaitUs[last] + waited;
    int stavka = own;
    if (part == FIXTURE)
    {
      stavka = s_InnerUs[last];
      outside += Math.Max(0, own - stavka);
      own = Math.Max(0, own - stavka);
    }
    Drop(last);
    StavkaFramePart record = s_Parts.Get(part);
    if (!record)
    {
      record = new StavkaFramePart();
      record.name = part;
      s_Parts.Set(part, record);
    }
    record.Add(own);
    if (own >= 1000) s_FrameParts += " " + part + "=" + (own / 1000).ToString();
    if (last > 0)
    {
      s_OutsideUs[last - 1] = s_OutsideUs[last - 1] + outside;
      s_InnerUs[last - 1] = s_InnerUs[last - 1] + stavka;
    }
    else s_FrameUs += stavka;
  }

  protected static void Drop(int index)
  {
    s_Open.Remove(index);
    s_From.Remove(index);
    s_WaitUs.Remove(index);
    s_OutsideUs.Remove(index);
    s_InnerUs.Remove(index);
  }

  static void NextFrame()
  {
    s_FrameUs = 0;
    s_FrameParts = "";
  }
}

modded class StavkaRuntime
{
  override void Update(float timeSlice)
  {
    if (!StavkaFrameClock.s_On) { super.Update(timeSlice); return; }
    StavkaFrameClock.Begin("bridge");
    super.Update(timeSlice);
    StavkaFrameClock.End("bridge");
  }

  override void Response(int requestGeneration, int status, string body)
  {
    if (!StavkaFrameClock.s_On) { super.Response(requestGeneration, status, body); return; }
    StavkaFrameClock.Begin("answer");
    super.Response(requestGeneration, status, body);
    StavkaFrameClock.End("answer");
  }
}

modded class StavkaFixtureTransport
{
  override int Post(StavkaRuntime owner, int generation, StavkaConfig config, string path, string body)
  {
    if (!StavkaFrameClock.s_On) return super.Post(owner, generation, config, path, body);
    StavkaFrameClock.Begin(StavkaFrameClock.FIXTURE);
    int sent = super.Post(owner, generation, config, path, body);
    StavkaFrameClock.End(StavkaFrameClock.FIXTURE);
    return sent;
  }
}

modded class StavkaGroups
{
  override void Refresh()
  {
    if (!StavkaFrameClock.s_On) { super.Refresh(); return; }
    StavkaFrameClock.Begin("bases");
    super.Refresh();
    StavkaFrameClock.End("bases");
  }

  override void Execute(StavkaCommand command)
  {
    if (!StavkaFrameClock.s_On) { super.Execute(command); return; }
    StavkaFrameClock.Begin("order");
    super.Execute(command);
    StavkaFrameClock.End("order");
  }
}

modded class StavkaHq
{
  override void Refresh()
  {
    if (!StavkaFrameClock.s_On) { super.Refresh(); return; }
    StavkaFrameClock.Begin("seat");
    super.Refresh();
    StavkaFrameClock.End("seat");
  }
}

modded class StavkaSnapshot
{
  override string Build(int tick, bool forceFull)
  {
    if (!StavkaFrameClock.s_On) return super.Build(tick, forceFull);
    StavkaFrameClock.Begin("snapshot");
    string body = super.Build(tick, forceFull);
    StavkaFrameClock.End("snapshot");
    return body;
  }
}

modded class StavkaWire
{
  override static StavkaTickReply DecodeTick(string body, int expectedTick)
  {
    if (!StavkaFrameClock.s_On) return super.DecodeTick(body, expectedTick);
    StavkaFrameClock.Begin("reply_json");
    StavkaTickReply reply = super.DecodeTick(body, expectedTick);
    StavkaFrameClock.End("reply_json");
    return reply;
  }
}

modded class StavkaTerrain
{
  override static string Upload(StavkaConfig config)
  {
    if (!StavkaFrameClock.s_On) return super.Upload(config);
    StavkaFrameClock.Begin("map");
    string body = super.Upload(config);
    StavkaFrameClock.End("map");
    return body;
  }
}

modded class StavkaHqSquads
{
  override void Tick()
  {
    if (!StavkaFrameClock.s_On) { super.Tick(); return; }
    StavkaFrameClock.Begin("squads");
    super.Tick();
    StavkaFrameClock.End("squads");
  }
}

modded class StavkaHqConstruction
{
  override void Tick()
  {
    if (!StavkaFrameClock.s_On) { super.Tick(); return; }
    StavkaFrameClock.Begin("construction");
    super.Tick();
    StavkaFrameClock.End("construction");
  }

  override void Refresh(StavkaGroups registry)
  {
    if (!StavkaFrameClock.s_On) { super.Refresh(registry); return; }
    StavkaFrameClock.Begin("sites");
    super.Refresh(registry);
    StavkaFrameClock.End("sites");
  }
}

modded class StavkaHqLogistics
{
  override protected void Tick()
  {
    if (!StavkaFrameClock.s_On) { super.Tick(); return; }
    StavkaFrameClock.Begin("logistics");
    super.Tick();
    StavkaFrameClock.End("logistics");
  }

  override bool Ready(string faction, vector placePos, int supplies, out string why)
  {
    if (!StavkaFrameClock.s_On) return super.Ready(faction, placePos, supplies, why);
    StavkaFrameClock.Begin("truck_ready");
    bool ready = super.Ready(faction, placePos, supplies, why);
    StavkaFrameClock.End("truck_ready");
    return ready;
  }

  override int Way(string faction, vector placePos)
  {
    if (!StavkaFrameClock.s_On) return super.Way(faction, placePos);
    StavkaFrameClock.Begin("way");
    int way = super.Way(faction, placePos);
    StavkaFrameClock.End("way");
    return way;
  }
}

modded class StavkaHqSiteWay
{
  override void Judge(notnull AIPathfindingComponent paths)
  {
    if (!StavkaFrameClock.s_On) { super.Judge(paths); return; }
    StavkaFrameClock.Begin("judge");
    super.Judge(paths);
    StavkaFrameClock.End("judge");
  }
}
