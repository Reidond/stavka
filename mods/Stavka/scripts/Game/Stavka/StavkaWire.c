// Protocol v1. Keep field names and numeric arrays aligned with @stavka/protocol.
// JsonLoadContext owns parsing; never search response strings for commands.
class StavkaWire
{
  static const int VERSION = 1;
  static const int MAX_BYTES = 900000;
  static const int MAX_COMMANDS = 64;

  static string Quote(string value)
  {
    string encoded = "\"";
    string hex = "0123456789abcdef";
    for (int i = 0; i < value.Length(); i++)
    {
      string character = value.Get(i);
      int code = value.ToAscii(i);
      if (character == "\"") encoded += "\\\"";
      else if (character == "\\") encoded += "\\\\";
      else if (code >= 0 && code < 32) encoded += "\\u00" + hex.Get(code / 16) + hex.Get(code % 16);
      else encoded += character;
    }
    return encoded + "\"";
  }

  static bool IsText(string value, int maxLength = 128)
  {
    if (value.IsEmpty() || value.Length() > maxLength || value != value.Trim()) return false;
    for (int i = 0; i < value.Length(); i++)
    {
      // A byte of a character outside ASCII reads below zero.
      int code = value.ToAscii(i);
      if (code >= 0 && code < 32) return false;
    }
    return true;
  }

  // One line for the players' screens, as the protocol's `PlayersLine`: ASCII
  // letters, digits, spaces and these marks. Nothing in it can be markup, a
  // format parameter or a string-table key.
  static const int MAX_PLAYERS_LINE = 160;
  static const string PLAYERS_LINE_MARKS = ".,;:!?'\"()/+-";
  static bool IsPlayersLine(string value)
  {
    if (!IsText(value, MAX_PLAYERS_LINE)) return false;
    for (int i = 0; i < value.Length(); i++)
    {
      int code = value.ToAscii(i);
      bool plain = code == 32 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      if (!plain && (code < 0 || code > 126 || !PLAYERS_LINE_MARKS.Contains(value.Get(i)))) return false;
    }
    return true;
  }

  // What every player may read once the game has ended, as the protocol's
  // `commander_status.players_debrief`: one to three such lines.
  static const int MAX_PLAYERS_DEBRIEF_LINES = 3;
  static bool IsPlayersDebrief(notnull array<string> lines)
  {
    if (lines.IsEmpty() || lines.Count() > MAX_PLAYERS_DEBRIEF_LINES) return false;
    foreach (string line : lines)
    {
      if (!IsPlayersLine(line)) return false;
    }
    return true;
  }

  // The start of a text that is too long for the wire. Strings are UTF-8 and
  // counted in bytes, so the cut steps back out of a character it would split
  // (its later bytes read -128 to -65), and leaves no space at the end: the
  // Commander refuses either with a 400, which stops the bridge.
  static string Cut(string value, int maxLength = 128)
  {
    if (value.Length() <= maxLength) return value;
    int end = maxLength;
    while (end > 0 && value.ToAscii(end) < -64) end--;
    return value.Substring(0, end).Trim();
  }

  static bool IsFinite(float value)
  {
    return value == value && value > -1.0e30 && value < 1.0e30;
  }

  static string Number(float value)
  {
    // Fixed three decimal places avoid locale-dependent formatting and non-finite JSON.
    if (!IsFinite(value)) return "0";
    return value.ToString(-1, 3);
  }

  static string Position(vector value)
  {
    return "[" + Number(value[0]) + "," + Number(value[1]) + "," + Number(value[2]) + "]";
  }

  static string Boolean(bool value)
  {
    if (value) return "true";
    return "false";
  }

  static bool ReadText(JsonLoadContext context, string name, out string value)
  {
    return context.ReadValue(name, value) && IsText(value);
  }

  static bool ReadPosition(JsonLoadContext context, string name, out vector value)
  {
    array<float> coordinates = {};
    if (!context.ReadValue(name, coordinates) || coordinates.Count() != 3) return false;
    for (int i = 0; i < 3; i++)
    {
      if (!IsFinite(coordinates[i]) || Math.AbsFloat(coordinates[i]) > 1000000) return false;
      value[i] = coordinates[i];
    }
    return true;
  }

  static bool DecodeConnect(string body, out float interval)
  {
    if (body.Length() > MAX_BYTES) return false;
    JsonLoadContext context = new JsonLoadContext();
    int version;
    bool accepted;
    bool full;
    return context.LoadFromString(body) && context.ReadValue("protocol_version", version) && version == VERSION
      && context.ReadValue("accepted", accepted) && accepted
      && context.ReadValue("request_full_snapshot", full)
      && context.ReadValue("tick_rate_hint", interval) && IsFinite(interval) && interval > 0;
  }

  // The `error.code` of a refusal, or empty. Only of a text that begins as the
  // service writes one: to read a member of an `error` that is no object, as
  // others answer, crashes the game (1.9.0.42).
  static string ErrorCode(string body)
  {
    if (!body.StartsWith("{\"error\":{") || body.Length() > 4096) return "";
    JsonLoadContext context = new JsonLoadContext();
    string code;
    if (!context.LoadFromString(body) || !context.StartObject("error") || !context.ReadValue("code", code)) return "";
    return code;
  }

  static bool IsEmptyBodyRejection(string body)
  {
    return ErrorCode(body) == "EMPTY_REQUEST_BODY";
  }

  // The app refused the body itself, before the Commander saw it. A refusal by
  // the Commander is BAD_REQUEST.
  static bool Unreadable(int status, string body)
  {
    if (status != 400) return false;
    string code = ErrorCode(body);
    return code == "MALFORMED_BODY" || code == "INVALID_MESSAGE";
  }

  // Whether to send the same request again, three times at most: none of its
  // body arrived, or the app could not read what did although `sent` is whole.
  static bool RetryBody(int status, string body, string sent, int previousFailures)
  {
    if (status != 400 || previousFailures < 0 || previousFailures >= 3) return false;
    if (IsEmptyBodyRejection(body)) return true;
    return ErrorCode(body) == "MALFORMED_BODY" && IsJson(sent);
  }

  static bool IsJson(string text)
  {
    JsonLoadContext context = new JsonLoadContext();
    return context.LoadFromString(text);
  }

  static float TickIntervalSeconds(float milliseconds)
  {
    // Protocol hints use milliseconds; native world time uses seconds.
    return Math.Clamp(milliseconds / 1000, 0.1, 60);
  }

  static StavkaTickReply DecodeTick(string body, int expectedTick)
  {
    if (body.Length() > MAX_BYTES) return null;
    JsonLoadContext context = new JsonLoadContext();
    if (!context.LoadFromString(body)) return null;
    StavkaTickReply reply = new StavkaTickReply();
    int version;
    int tick;
    if (!context.ReadValue("protocol_version", version) || version != VERSION) return null;
    if (!context.ReadValue("tick_id", tick) || tick != expectedTick) return null;
    if (!context.ReadValue("tick_rate_hint", reply.interval) || !IsFinite(reply.interval) || reply.interval <= 0) return null;
    if (!context.ReadValue("request_full_snapshot", reply.full)) return null;
    if (!context.StartObject("config_updates")) return null;
    if (context.DoesKeyExist("full_snapshot_interval"))
    {
      if (!context.ReadValue("full_snapshot_interval", reply.fullInterval) || reply.fullInterval < 1) return null;
    }
    if (context.DoesKeyExist("delta_movement_threshold_meters"))
    {
      if (!context.ReadValue("delta_movement_threshold_meters", reply.movementThreshold) || !IsFinite(reply.movementThreshold) || reply.movementThreshold < 0) return null;
    }
    if (context.DoesKeyExist("contact_expiry_seconds"))
    {
      if (!context.ReadValue("contact_expiry_seconds", reply.contactExpiry) || !IsFinite(reply.contactExpiry) || reply.contactExpiry <= 0) return null;
    }
    if (context.DoesKeyExist("detection_range_meters"))
    {
      if (!context.ReadValue("detection_range_meters", reply.detectionRange) || !IsFinite(reply.detectionRange) || reply.detectionRange <= 0) return null;
    }
    if (context.DoesKeyExist("report_capturable"))
    {
      if (!context.ReadValue("report_capturable", reply.reportCapturable)) return null;
    }
    if (context.DoesKeyExist("report_player_control"))
    {
      if (!context.ReadValue("report_player_control", reply.reportPlayerControl)) return null;
    }
    if (context.DoesKeyExist("report_outcome"))
    {
      if (!context.ReadValue("report_outcome", reply.reportOutcome)) return null;
    }
    if (context.DoesKeyExist("report_ended_tasks"))
    {
      if (!context.ReadValue("report_ended_tasks", reply.reportEndedTasks)) return null;
    }
    if (context.DoesKeyExist("report_hq_facts"))
    {
      if (!context.ReadValue("report_hq_facts", reply.reportHqFacts)) return null;
    }
    if (!context.EndObject() || !context.StartObject("commander_status")) return null;
    if (!ReadText(context, "mode", reply.mode)) return null;
    if (reply.mode != "rule" && reply.mode != "llm" && reply.mode != "degraded") return null;
    bool connected;
    bool decisionPending;
    int activeGroups;
    string doctrine;
    if (!context.ReadValue("connected", connected) || !context.ReadValue("decision_pending", decisionPending)) return null;
    if (!context.ReadValue("active_groups", activeGroups) || activeGroups < 0 || !ReadText(context, "doctrine", doctrine)) return null;
    // Only for the players' screens: a line that is not one is not shown, and
    // the reply is good.
    if (context.DoesKeyExist("intent") && (!context.ReadValue("intent", reply.intent) || !IsPlayersLine(reply.intent)))
    {
      reply.intent = "";
      Print("[Stavka] The Commander's intent is not a plain line of text; the players see none.", LogLevel.WARNING);
    }
    // Only for the end screen, and the same rule: lines that are not one to
    // three plain lines are not shown, and the reply is good.
    if (context.DoesKeyExist("players_debrief"))
    {
      // A JSON null reads as no array at all.
      array<string> lines = {};
      if (context.ReadValue("players_debrief", lines) && lines && IsPlayersDebrief(lines)) reply.playersDebrief = lines;
      else Print("[Stavka] The Commander's lines for after the match are not one to three plain lines of text; the players see none.", LogLevel.WARNING);
    }
    if (!context.EndObject()) return null;
    int count;
    if (!context.StartArray("commands", count) || count < 0 || count > MAX_COMMANDS) return null;
    map<string, bool> seen = new map<string, bool>();
    for (int i = 0; i < count; i++)
    {
      if (!context.StartObject()) return null;
      StavkaCommand command = new StavkaCommand();
      if (!ReadText(context, "command_id", command.id) || seen.Contains(command.id)) return null;
      seen.Insert(command.id, true);
      if (!ReadText(context, "type", command.kind)) return null;
      if (!context.StartObject("params")) return null;
      command.valid = command.ReadParams(context);
      if (!context.EndObject() || !context.EndObject()) return null;
      reply.commands.Insert(command);
    }
    if (!context.EndArray()) return null;
    return reply;
  }
}

class StavkaTickReply
{
  float interval;
  bool full;
  int fullInterval = -1;
  float movementThreshold = -1;
  float contactExpiry = -1;
  float detectionRange = -1;
  // The Commander reads `capturable` on an objective. One that never says so
  // refuses a body with a key it does not know, so the key is sent only then.
  bool reportCapturable;
  // The Commander reads `controllable` on a group and the
  // `group_control_returned` event. One that never says so sees a squad a
  // player took leave the snapshot, as it always did.
  bool reportPlayerControl;
  // The Commander reads `mission.outcome` and the disconnect's `outcome`, the
  // stock mission's own result. One that never says so refuses the key.
  bool reportOutcome;
  // The Commander reads `hq.ended_tasks`, how each native task ended. One that
  // never says so refuses the key.
  bool reportEndedTasks;
  // The Commander reads `control_point` and `radio_range_meters` on an
  // objective and `hq.victory`, `hq.squads` and `hq.supplies`. One that never
  // says so refuses the keys.
  bool reportHqFacts;
  string mode;
  // What the general wants now, for its own side's players, or empty.
  string intent;
  // What the seat's model wanted, for every player once the game has ended
  // (`commander_status.players_debrief`), or none. The Commander sends it only
  // in answer to a tick that carried the game's own result.
  ref array<string> playersDebrief = {};
  ref array<ref StavkaCommand> commands = {};
}

class StavkaCommand
{
  string id;
  string kind;
  string groupId;
  string templateName;
  string faction;
  string behavior;
  string objectiveId;
  string action;
  string status;
  string assignee;
  vector position;
  bool hasPosition;
  float radius = 30;
  // `select_hq_task` (StavkaHq.c): the option and the `hq` revision it was seen at.
  string optionId;
  int hqRevision;
  bool valid;
  // It answers a snapshot too old to act on (StavkaRuntime.ORDERS_SECONDS).
  bool late;

  bool ReadParams(JsonLoadContext context)
  {
    if (kind == "select_hq_task")
    {
      if (!StavkaWire.ReadText(context, "option_id", optionId)) return false;
      return context.ReadValue("revision", hqRevision) && hqRevision >= 0;
    }
    if (kind == "spawn_group")
    {
      if (!StavkaWire.ReadText(context, "template", templateName)) return false;
      if (context.DoesKeyExist("faction") && !StavkaWire.ReadText(context, "faction", faction)) return false;
      if (context.DoesKeyExist("behavior") && !StavkaWire.ReadText(context, "behavior", behavior)) return false;
      if (context.DoesKeyExist("target_objective") && !StavkaWire.ReadText(context, "target_objective", objectiveId)) return false;
      hasPosition = StavkaWire.ReadPosition(context, "position", position);
      return hasPosition;
    }
    if (kind == "set_objective")
    {
      if (!StavkaWire.ReadText(context, "objective_id", objectiveId) || !StavkaWire.ReadText(context, "action", action)) return false;
      if (context.DoesKeyExist("position"))
      {
        hasPosition = StavkaWire.ReadPosition(context, "position", position);
        if (!hasPosition) return false;
      }
      if (context.DoesKeyExist("status") && !StavkaWire.ReadText(context, "status", status)) return false;
      if (!status.IsEmpty() && status != "friendly" && status != "enemy" && status != "neutral" && status != "contested") return false;
      if (action == "create") return hasPosition;
      if (action == "update") return hasPosition || !status.IsEmpty();
      if (action == "remove") return true;
      if (action == "assign") return StavkaWire.ReadText(context, "assignee_group_id", assignee);
      return false;
    }
    if (!StavkaWire.ReadText(context, "group_id", groupId)) return false;
    if (kind == "despawn_group") return true;
    if (kind == "move_group" || kind == "attack_group" || kind == "sweep_group")
    {
      if (context.DoesKeyExist("behavior") && !StavkaWire.ReadText(context, "behavior", behavior)) return false;
      hasPosition = StavkaWire.ReadPosition(context, "destination", position);
      return hasPosition;
    }
    if (kind == "defend_group" || kind == "patrol_group")
    {
      if (context.DoesKeyExist("radius"))
      {
        if (!context.ReadValue("radius", radius) || !StavkaWire.IsFinite(radius) || radius <= 0 || radius > 2000) return false;
      }
      else if (kind == "patrol_group") return false;
      hasPosition = StavkaWire.ReadPosition(context, "position", position);
      return hasPosition;
    }
    return false;
  }
}

class StavkaCommandReceipt
{
  string id;
  string status;
  string reason;

  string ToJson()
  {
    string result = "{\"command_id\":" + StavkaWire.Quote(id) + ",\"status\":" + StavkaWire.Quote(status);
    if (!reason.IsEmpty()) result += ",\"reason\":" + StavkaWire.Quote(reason);
    return result + "}";
  }
}

class StavkaObjectiveState
{
  string id;
  string name;
  vector position;
  string status = "neutral";
  float progress;
  bool nativeBase;
  // Whether the commander's faction can take this base now: 1 yes, 0 no,
  // -1 not said (a base it holds, or an objective that is not a base).
  int capturable = -1;
  // Off until the Commander asks for the key (`config_updates.report_capturable`).
  static bool s_bReportCapturable;
  // Whether the game counts this base for the win, and how far its own radio
  // passes the faction's signal on (-1: not said, as for a base the faction's
  // map does not show).
  bool controlPoint;
  float radioRange = -1;
  // Off until the Commander asks for the keys (`config_updates.report_hq_facts`).
  static bool s_bReportHqFacts;

  string ToJson()
  {
    string json = "{\"id\":" + StavkaWire.Quote(id) + ",\"name\":" + StavkaWire.Quote(name) + ",\"position\":" + StavkaWire.Position(position)
      + ",\"status\":" + StavkaWire.Quote(status) + ",\"capture_progress\":" + StavkaWire.Number(progress);
    if (s_bReportCapturable && capturable == 1) json += ",\"capturable\":true";
    else if (s_bReportCapturable && capturable == 0) json += ",\"capturable\":false";
    if (s_bReportHqFacts && nativeBase)
    {
      if (controlPoint) json += ",\"control_point\":true";
      else json += ",\"control_point\":false";
      if (radioRange >= 0) json += ",\"radio_range_meters\":" + StavkaWire.Number(radioRange);
    }
    return json + "}";
  }
}

class StavkaGroupState
{
  string id;
  string faction;
  string templateName;
  vector position;
  int current;
  int maximum;
  string behavior = "native";
  string status = "idle";
  // False while a player has the squad (StavkaGroups.PlayerHold): it stays in
  // the snapshot, takes no orders, and says so.
  bool controllable = true;
  // Off until the Commander asks for the key (`config_updates.report_player_control`).
  static bool s_bReportPlayerControl;

  string StrengthJson()
  {
    return "{\"current\":" + current.ToString() + ",\"max\":" + maximum.ToString() + "}";
  }

  string Metadata()
  {
    return faction + ":" + templateName + ":" + current.ToString() + ":" + maximum.ToString() + ":" + behavior + ":" + status + ":" + controllable.ToString();
  }

  string ToJson()
  {
    return "{\"id\":" + StavkaWire.Quote(id) + ",\"faction\":" + StavkaWire.Quote(faction) + ",\"template\":" + StavkaWire.Quote(templateName)
      + ",\"position\":" + StavkaWire.Position(position) + ",\"strength\":" + StrengthJson() + ",\"behavior\":" + StavkaWire.Quote(behavior) + ",\"status\":" + StavkaWire.Quote(status) + ControlJson() + "}";
  }

  string ControlJson()
  {
    if (controllable || !s_bReportPlayerControl) return "";
    return ",\"controllable\":false";
  }
}

class StavkaKnownEnemy
{
  string id;
  string reporter;
  // "infantry" or "vehicle" from the engine's own class of the perceived
  // target (BaseTarget.GetUnitType), "unknown" for anything else.
  string type = "unknown";
  vector position;
  float observedAt;

  string ToJson(float now)
  {
    string confidence = "confirmed";
    if (now - observedAt > 15) confidence = "stale";
    return "{\"id\":" + StavkaWire.Quote(id) + ",\"reported_by\":" + StavkaWire.Quote(reporter)
      + ",\"type\":" + StavkaWire.Quote(type) + ",\"estimated_count\":1,\"last_known_position\":" + StavkaWire.Position(position)
      + ",\"confidence\":" + StavkaWire.Quote(confidence) + ",\"age_seconds\":" + StavkaWire.Number(Math.Max(0, now - observedAt)) + "}";
  }
}
