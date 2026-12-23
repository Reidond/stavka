// The Commander's side of the wire for acceptance runs (`-stavkaSmoke 1`):
// a StavkaRestTransport that answers a real StavkaRuntime's requests in place
// of the network, so the bridge's own connect, tick, receipt, grant, handback,
// outcome and disconnect code runs unchanged. StavkaRuntime.Start refuses it
// in any other process (StavkaAcceptance.c). It answers at once, keeps every connect, map and
// disconnect (a few per bridge), the last HISTORY ticks and a count per path,
// so a long run does not grow.
class StavkaFixtureTransport : StavkaRestTransport
{
  // The answer to /api/connect: a status and a body.
  int connectStatus = 200;
  static const string VALID_CONNECT = "{\"protocol_version\":1,\"accepted\":true,\"request_full_snapshot\":true,\"tick_rate_hint\":250}";
  string connectBody = VALID_CONNECT;
  static const int HISTORY = 64;
  int tickStatus = 200;
  // Milliseconds the next tick is asked for in.
  int tickRateHint = 250;
  // What tick replies say: commander_status.mode ("rule" or "llm", a grant),
  // whether they ask for the outcome, for how native tasks ended, for the keys
  // a direct-squad session is asked for (`capturable`, `controllable`), and
  // for a full snapshot.
  string mode = "rule";
  bool reportOutcome;
  bool reportEndedTasks;
  bool reportFields;
  bool requestFull;
  // `commander_status.intent` as JSON, or empty for a Commander without it.
  string intentJson;
  // `commander_status.players_debrief` as JSON, sent with every reply, or
  // empty for a Commander without it.
  string playersDebriefJson;
  // Commands for the next tick reply, as the Commander writes them.
  ref array<string> queued = {};
  // The last HISTORY requests, in order, and how many went to each path.
  ref array<string> paths = {};
  ref array<string> bodies = {};
  ref map<string, int> counts = new map<string, int>();
  ref array<string> otherPaths = {};
  ref array<string> otherBodies = {};

  void Keep(string path, string body)
  {
    counts.Set(path, counts.Get(path) + 1);
    if (path != "/api/tick")
    {
      otherPaths.Insert(path);
      otherBodies.Insert(body);
      return;
    }
    paths.Insert(path);
    bodies.Insert(body);
    while (paths.Count() > HISTORY)
    {
      paths.RemoveOrdered(0);
      bodies.RemoveOrdered(0);
    }
  }

  void Queue(string commandId, string optionId, int revision)
  {
    queued.Insert("{\"command_id\":" + StavkaWire.Quote(commandId) + ",\"type\":\"select_hq_task\",\"params\":{\"option_id\":" + StavkaWire.Quote(optionId) + ",\"revision\":" + revision.ToString() + "}}");
  }

  override int Post(StavkaRuntime owner, int generation, StavkaConfig config, string path, string body)
  {
    Keep(path, body);
    if (path == "/api/connect")
    {
      owner.Response(generation, connectStatus, connectBody);
      return SENT;
    }
    if (path == "/api/tick")
    {
      int tickId = -1;
      JsonLoadContext request = new JsonLoadContext();
      if (request.LoadFromString(body)) request.ReadValue("tick_id", tickId);
      array<string> asked = {};
      if (reportOutcome) asked.Insert("\"report_outcome\":true");
      if (reportEndedTasks) asked.Insert("\"report_ended_tasks\":true");
      if (reportFields) asked.Insert("\"report_capturable\":true,\"report_player_control\":true");
      string updates;
      foreach (int i, string key : asked)
      {
        if (i > 0) updates += ",";
        updates += key;
      }
      string intent;
      if (!intentJson.IsEmpty()) intent = ",\"intent\":" + intentJson;
      if (!playersDebriefJson.IsEmpty()) intent += ",\"players_debrief\":" + playersDebriefJson;
      string reply = "{\"protocol_version\":1,\"tick_id\":" + tickId.ToString() + ",\"tick_rate_hint\":" + tickRateHint.ToString() + ",\"request_full_snapshot\":" + requestFull.ToString()
        + ",\"config_updates\":{" + updates + "},\"commander_status\":{\"mode\":" + StavkaWire.Quote(mode)
        + ",\"connected\":true,\"decision_pending\":false,\"active_groups\":0,\"doctrine\":\"balanced\"" + intent + "},\"commands\":" + StavkaSnapshot.Join(queued) + "}";
      queued.Clear();
      owner.Response(generation, tickStatus, reply);
      return SENT;
    }
    owner.Response(generation, 200, "{\"protocol_version\":1,\"accepted\":true}");
    return SENT;
  }

  override void Disconnect(StavkaConfig config, string body)
  {
    Keep("/api/disconnect", body);
  }

  // Whether any request on this path carried this text.
  bool Saw(string path, string text)
  {
    foreach (int i, string seen : paths)
    {
      if (seen == path && bodies[i].Contains(text)) return true;
    }
    foreach (int j, string other : otherPaths)
    {
      if (other == path && otherBodies[j].Contains(text)) return true;
    }
    return false;
  }

  // The last request body on this path, or empty.
  string Last(string path)
  {
    for (int i = paths.Count() - 1; i >= 0; i--)
    {
      if (paths[i] == path) return bodies[i];
    }
    for (int j = otherPaths.Count() - 1; j >= 0; j--)
    {
      if (otherPaths[j] == path) return otherBodies[j];
    }
    return "";
  }

  // The first kept request body on this path that carries this text, or
  // empty: the first serialization of a state, not the last.
  string First(string path, string text)
  {
    foreach (int i, string seen : paths)
    {
      if (seen == path && bodies[i].Contains(text)) return bodies[i];
    }
    foreach (int j, string other : otherPaths)
    {
      if (other == path && otherBodies[j].Contains(text)) return otherBodies[j];
    }
    return "";
  }

  // The most times in a row one tick body was sent, byte for byte.
  int SentAgain()
  {
    int most;
    int run;
    string last;
    foreach (string body : bodies)
    {
      if (body == last) run++;
      else run = 1;
      last = body;
      most = Math.Max(most, run);
    }
    return most;
  }

  int Count(string path)
  {
    return counts.Get(path);
  }
}
