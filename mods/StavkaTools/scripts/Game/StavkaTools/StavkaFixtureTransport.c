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
  int mapStatus = 200;
  // Milliseconds the next tick is asked for in.
  int tickRateHint = 250;
  // The errors run: answer a tick as the deployment does when it is no JSON or
  // has an empty text (the app), and when its HQ revision is older or comes
  // again with other options (the Commander). A tick with the other side's
  // identity is the other seat's and changes nothing here.
  bool strict;
  int unreadable;
  int regressed;
  int foreign;
  protected int m_iRevision;
  protected string m_sOptions;
  // How many of the next requests to `cutPath` arrive cut off: the app answers
  // that they are no JSON.
  int cut;
  string cutPath = "/api/tick";
  // How many of the next answers to a tick are lost although the Commander took
  // the tick. It gives a tick it took the same reply again, orders included,
  // and refuses the same tick with another content.
  int lost;
  protected int m_iTaken = -1;
  protected string m_sTaken;
  protected string m_sTakenReply;
  // What tick replies say: commander_status.mode ("rule" or "llm", a grant),
  // whether they ask for the outcome, for how native tasks ended, for the keys
  // a direct-squad session is asked for (`capturable`, `controllable`), for
  // what the seat is told (`report_hq_facts`), and for a full snapshot.
  string mode = "rule";
  bool reportOutcome;
  bool reportEndedTasks;
  bool reportFields;
  bool reportHqFacts;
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
    if (cut > 0 && path == cutPath)
    {
      cut--;
      owner.Response(generation, 400, "{\"error\":{\"code\":\"MALFORMED_BODY\",\"message\":\"cut\"}}");
      return SENT;
    }
    if (path == "/api/connect")
    {
      owner.Response(generation, connectStatus, connectBody);
      return SENT;
    }
    if (path == "/api/tick")
    {
      int tickId = -1;
      JsonLoadContext request = new JsonLoadContext();
      bool read = request.LoadFromString(body);
      if (read) request.ReadValue("tick_id", tickId);
      if (strict)
      {
        string refusal = Refusal(config, body, read);
        if (!refusal.IsEmpty()) { owner.Response(generation, 400, "{\"error\":{\"code\":" + StavkaWire.Quote(refusal) + ",\"message\":\"refused\"}}"); return SENT; }
      }
      if (m_iTaken >= 0 && tickId == m_iTaken)
      {
        if (body != m_sTaken) owner.Response(generation, 409, "{\"error\":{\"code\":\"TICK_REPLAYED\",\"message\":\"refused\"}}");
        else if (lost > 0) { lost--; owner.Response(generation, 0, ""); }
        else owner.Response(generation, tickStatus, m_sTakenReply);
        return SENT;
      }
      array<string> asked = {};
      if (reportOutcome) asked.Insert("\"report_outcome\":true");
      if (reportEndedTasks) asked.Insert("\"report_ended_tasks\":true");
      if (reportFields) asked.Insert("\"report_capturable\":true,\"report_player_control\":true");
      if (reportHqFacts) asked.Insert("\"report_hq_facts\":true");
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
      if (lost > 0)
      {
        lost--;
        m_iTaken = tickId;
        m_sTaken = body;
        m_sTakenReply = reply;
        owner.Response(generation, 0, "");
        return SENT;
      }
      owner.Response(generation, tickStatus, reply);
      return SENT;
    }
    if (mapStatus == 200) owner.Response(generation, 200, "{\"protocol_version\":1,\"accepted\":true}");
    else owner.Response(generation, mapStatus, "{\"error\":{\"code\":\"MAP_REFUSED\",\"message\":\"refused\"}}");
    return SENT;
  }

  protected string Refusal(StavkaConfig config, string body, bool read)
  {
    if (!read) { unreadable++; return "MALFORMED_BODY"; }
    if (body.Contains(":\"\"")) { unreadable++; return "INVALID_MESSAGE"; }
    if (!body.Contains(config.IdentityJson())) { foreign++; return ""; }
    string start = "\"hq\":{\"revision\":";
    int at = body.IndexOf(start);
    if (at < 0) return "";
    at += start.Length();
    int comma = body.IndexOfFrom(at, ",");
    int revision = body.Substring(at, comma - at).ToInt();
    string options = body.Substring(comma, body.IndexOfFrom(comma, ",\"tasks\":") - comma);
    if (revision < m_iRevision || (revision == m_iRevision && options != m_sOptions)) { regressed++; return "BAD_REQUEST"; }
    m_iRevision = revision;
    m_sOptions = options;
    return "";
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
