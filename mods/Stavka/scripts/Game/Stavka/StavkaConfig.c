// This file contains no credentials. Runtime settings are read on authority only
// from $profile:stavka.json; that file must never be packed into an addon.
class StavkaConfig
{
  // The most squads a profile may ask for, whatever they have left. The engine's
  // limit of 128 active AI holds fewer whole ones (StavkaGroups.AIRoom).
  static const int MAX_GROUPS_CEILING = 20;
  static const string PINNED_ORIGIN = "https://stavka.sands.red";
  static const string PROFILE_PATH = "$profile:stavka.json";

  bool enabled;
  string origin = PINNED_ORIGIN;
  string apiKey;
  string accessClientId;
  string accessClientSecret;
  string sessionId;
  string missionId;
  int epoch;
  string mapName = "Arland";
  string engineFaction = "USSR";
  string faction = "OPFOR";
  string doctrine = "balanced";
  int maxGroups = 12;
  int manpower = 48;
  int fullInterval = 12;
  float interval = 5;
  float movementThreshold = 5;
  float contactExpiry = 120;
  float detectionRange = 2000;
  float mapResolution = 250;
  bool adoptExistingGroups;
  bool uploadTerrain = true;
  // Whether the commander's squads wake the engine's own enemy, the ambient
  // patrols of the Conflict world (StavkaOpposition.c). On unless the profile
  // says `"opposition": false`.
  bool opposition = true;
  // The native HQ seat (StavkaHq.c): the Commander takes the faction's AI
  // commander seat in Conflict and nothing else. Profile `"hq_mode": true` or
  // start parameter `-stavkaHqMode 1`.
  bool hqMode;
  // Both native HQ seats in one match (StavkaHq.c, "Both seats"): two bridges,
  // US as BLUFOR and USSR as OPFOR, on the same session, mission, epoch and
  // credentials. Profile `"hq_dual": true` or `-stavkaHqDual 1`; needs HQ mode.
  bool hqDual;
  // HQ mode with squad execution (StavkaHqSquads*.c): declared to the
  // Commander once, at connect (`"hq_squads":true`), so the grant says so
  // before it is given. Profile `"hq_squads": true` or `-stavkaHqSquads 1`;
  // needs HQ mode. Without it no squad is spawned or ordered in HQ mode.
  // With it, once the connect's 200 accepts it, StavkaHqSquads.c recruits AI
  // squads at catalog prices for Stavka's Seize tasks (README, "AI squads for
  // the HQ seat").
  bool hqSquads;
  // Native Establish and logistics (`hq_construction`): declared at connect
  // like hq_squads, which it needs. Profile `"hq_construction": true` or
  // `-stavkaHqConstruction 1`.
  bool hqConstruction;
  // The only side players may join, US or USSR; the other is Stavka's
  // (StavkaPlayers.c). Profile `"player_faction"`; needs HQ mode, and with one
  // seat it is not that seat's side. Empty: players join any side.
  string playerFaction;
  ref map<string, ResourceName> templates = new map<string, ResourceName>();

  // Why a profile that exists was refused: a field name, never a value. Empty
  // when there is no profile or it is turned off, which is nobody's mistake.
  string rejected;
  // There is no profile file at all.
  bool missing;
  // The profile's keys that LoadFrom does not read, which do nothing.
  ref array<string> unknownKeys = {};
  static const ref array<string> KEYS = {
    "enabled", "session_id", "mission_id", "mission_epoch", "api_key", "access_client_id", "access_client_secret", "origin",
    "map_name", "engine_faction", "faction", "doctrine", "max_groups", "manpower", "adopt_existing_groups", "upload_terrain",
    "opposition", "hq_mode", "hq_squads", "hq_construction", "hq_dual", "player_faction", "map_resolution_meters"
  };
  static const string NOT_JSON = "the file (not JSON)";

  // The worlds this process has started a bridge from the profile in. A static
  // outlives its world.
  protected static int s_iWorlds;

  bool Load()
  {
    if (!LoadFrom(PROFILE_PATH)) return false;
    // The image stamps every game process with its own epoch (`-stavkaEpoch`,
    // host/reforger/entrypoint.sh), so a restart is a new epoch for the
    // Commander and not a replay of the previous process's tick ids.
    string stamped;
    if (System.GetCLIParam("stavkaEpoch", stamped) && !ApplyProcessEpoch(stamped)) return false;
    if (!ApplyStartParameters()) return false;
    // The game loads the world again in the same process after a match
    // (SCR_BaseGameMode.RestartSession, 75 s after its end unless the server
    // says otherwise). That world's bridge starts again at tick 0, so it is
    // the next epoch. The stamp is the clock in seconds and a world lasts
    // longer than one, so the next process is still above every epoch of this.
    if (epoch > 2147483647 - s_iWorlds) return Refuse("mission_epoch");
    epoch += s_iWorlds;
    s_iWorlds++;
    return true;
  }

  // Accepts a positive decimal integer of at most 2147483647 with no sign,
  // space or leading zero. Parsed by hand: string.ToInt raises a VM exception
  // on text it cannot convert.
  bool ApplyProcessEpoch(string stamped)
  {
    rejected = "stavkaEpoch";
    if (stamped.IsEmpty() || stamped.Length() > 10) return false;
    int value = 0;
    for (int i = 0; i < stamped.Length(); i++)
    {
      int digit = stamped.ToAscii(i) - 48;
      if (digit < 0 || digit > 9) return false;
      if (value > (2147483647 - digit) / 10) return false;
      value = value * 10 + digit;
    }
    if (value <= 0 || value.ToString() != stamped) return false;
    rejected = "";
    epoch = value;
    return true;
  }

  // Start parameters that override the profile for this game process, so an
  // isolated server can run another session on the same read-only profile:
  // `-stavkaHqMode 1`, `-stavkaSessionId`, `-stavkaMissionId`, `-stavkaMapName`,
  // `-stavkaEngineFaction US|USSR`, `-stavkaFaction`.
  // A value that is not acceptable refuses the profile; its value is never
  // printed.
  bool ApplyStartParameters()
  {
    string value;
    if (System.GetCLIParam("stavkaHqMode", value))
    {
      rejected = "stavkaHqMode";
      if (value != "1") return false;
      hqMode = true;
    }
    if (System.GetCLIParam("stavkaHqDual", value))
    {
      rejected = "stavkaHqDual";
      if (value != "1") return false;
      hqDual = true;
    }
    if (System.GetCLIParam("stavkaHqSquads", value))
    {
      rejected = "stavkaHqSquads";
      if (value != "1") return false;
      hqSquads = true;
    }
    if (System.GetCLIParam("stavkaHqConstruction", value))
    {
      rejected = "stavkaHqConstruction";
      if (value != "1") return false;
      hqConstruction = true;
    }
    if (!StartParameter("stavkaSessionId", sessionId)) return false;
    if (!StartParameter("stavkaMissionId", missionId)) return false;
    if (!StartParameter("stavkaMapName", mapName)) return false;
    // The engine faction the seat is taken for (US or USSR) and the protocol
    // faction name the Commander knows it by.
    if (System.GetCLIParam("stavkaEngineFaction", value))
    {
      rejected = "stavkaEngineFaction";
      if (value != "US" && value != "USSR") return false;
      engineFaction = value;
      ConfigureTemplates();
    }
    if (!StartParameter("stavkaFaction", faction)) return false;
    if (hqDual && !hqMode) { rejected = "stavkaHqDual"; return false; }
    if (hqSquads && !hqMode) { rejected = "stavkaHqSquads"; return false; }
    if (hqConstruction && (!hqMode || !hqSquads)) { rejected = "stavkaHqConstruction"; return false; }
    if (!playerFaction.IsEmpty() && (!hqMode || (!hqDual && playerFaction == engineFaction))) return Refuse("player_faction");
    rejected = "";
    return true;
  }

  // A text start parameter replaces `field` when given; false when its value
  // is not acceptable.
  bool StartParameter(string name, inout string field)
  {
    string value;
    if (!System.GetCLIParam(name, value)) return true;
    if (!StartText(value))
    {
      rejected = name;
      return false;
    }
    field = value;
    return true;
  }

  // Letters, digits, '-', '_' and '.', 1 to 64 characters.
  static bool StartText(string value)
  {
    if (value.IsEmpty() || value.Length() > 64) return false;
    for (int i = 0; i < value.Length(); i++)
    {
      int code = value.ToAscii(i);
      if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code == 45 || code == 95 || code == 46)) return false;
    }
    return true;
  }

  // Why the profile is refused: the field's name, which the server log gets.
  bool Refuse(string field)
  {
    rejected = field;
    return false;
  }

  // What the server's owner reads when no bridge starts (Load was false): one
  // plain line that says the addon is off, why, and the file, key or start
  // parameter to look at. A name, never a value. The host agent takes
  // `Profile refused: ` with `; bridge disabled` for a stop and an `Off: `
  // line for nothing (host/agent/src/bridge.ts).
  string Off()
  {
    string stock = "this server plays the stock game";
    if (missing) return "Off: no profile (" + PROFILE_PATH + " is not there), so " + stock + ". The AI commander is a service that serves only its author's server; there is nothing to set up here.";
    if (rejected.IsEmpty()) return "Off: \"enabled\" is false in " + PROFILE_PATH + ", so " + stock + ".";
    string what = rejected + " in " + PROFILE_PATH + " is missing or not acceptable";
    if (rejected == NOT_JSON) what = PROFILE_PATH + " is not valid JSON";
    // A start parameter's name also stands for the profile key it replaces
    // (ApplyStartParameters).
    else if (rejected.StartsWith("stavka")) what = "the start parameter -" + rejected + ", or the key it replaces in " + PROFILE_PATH + ", is not acceptable";
    return "Profile refused: " + what + "; bridge disabled, so " + stock + ". Correct it and restart the server.";
  }

  // What the owner reads about keys that do nothing, most likely misspelt:
  // their names, never a value.
  string Unknown()
  {
    string names;
    foreach (string key : unknownKeys) names += " " + StavkaWire.Quote(StavkaWire.Cut(key));
    return "Unknown keys in " + PROFILE_PATH + ", which do nothing:" + names + ". Check their spelling and restart the server.";
  }

  // The profile keys an HTTP status refuses: 401 is the service's own check of
  // api_key, 403 is Cloudflare Access's check of the two access keys
  // (apps/stavka/src/worker/game-handlers.ts). Empty for any other status.
  static string RefusedKeys(int status)
  {
    if (status == 401) return "api_key";
    if (status == 403) return "access_client_id and access_client_secret";
    return "";
  }

  // The line for an answer that ends the bridge: asking again would be
  // refused again. `waitedMinutes` is how long a bridge whose keys the service
  // had accepted went on asking first (KeysRefused). The host agent reads
  // `Bridge stopped after HTTP <status>`.
  static string Stopped(int status, int waitedMinutes = 0)
  {
    string line = "Bridge stopped after HTTP " + status.ToString();
    string after = " The game goes on without the AI commander.";
    string keys = RefusedKeys(status);
    if (keys.IsEmpty()) return line + ": the service refused the request and would refuse it again." + after + " Restart the server to try again.";
    string check = " Check " + keys + " in " + PROFILE_PATH + " and restart the server.";
    if (waitedMinutes > 0) return line + ": the service refused " + keys + " for " + waitedMinutes.ToString() + " minutes." + after + check;
    return line + ": the service refused " + keys + "." + after + check + " The service gives keys to its author's server only.";
  }

  // The line for refused keys that the service had accepted, which is not
  // final at once: a key that is being replaced is refused for a while.
  static string KeysRefused(int status, int minutes)
  {
    return "Waiting: the service refused " + RefusedKeys(status) + " (HTTP " + status.ToString() + "), which it had accepted before. The game goes on without new orders and the bridge keeps asking for "
      + minutes.ToString() + " minutes before it stops. This passes by itself while the service is being changed; if a key was replaced, put the new one in " + PROFILE_PATH + " and restart the server.";
  }

  // The line for a service that gives no answer the bridge can use, at the
  // first request of an outage. `status` is 0 without an HTTP status: no
  // REST client, a timeout, or a reply that was not understood.
  string Waiting(int status)
  {
    string answer = "no usable reply";
    if (status > 0) answer = "HTTP " + status.ToString();
    return "Waiting: the service at " + origin + " does not answer (" + answer + "). The game goes on without new orders and the bridge keeps asking. " + PROFILE_PATH
      + " needs no change; check that this server reaches the internet and was not started with -noBackend.";
  }

  // False with `rejected` empty: no profile, or one that says it is off.
  bool LoadFrom(string path)
  {
    JsonLoadContext context = new JsonLoadContext();
    rejected = "";
    missing = !FileIO.FileExists(path);
    if (missing) return false;
    if (!context.LoadFromFile(path)) return Refuse(NOT_JSON);
    if (!context.ReadValue("enabled", enabled)) return Refuse("enabled");
    if (!enabled) return false;
    string key;
    for (int at = 0; context.ReadMapKey(at, key); at++)
    {
      if (!KEYS.Contains(key)) unknownKeys.Insert(key);
    }
    if (!StavkaWire.ReadText(context, "session_id", sessionId)) return Refuse("session_id");
    if (!StavkaWire.ReadText(context, "mission_id", missionId)) return Refuse("mission_id");
    if (!context.ReadValue("mission_epoch", epoch) || epoch < 0) return Refuse("mission_epoch");
    if (!StavkaWire.ReadText(context, "api_key", apiKey) || !HeaderSafe(apiKey)) return Refuse("api_key");
    if (!StavkaWire.ReadText(context, "access_client_id", accessClientId) || !HeaderSafe(accessClientId)) return Refuse("access_client_id");
    if (!StavkaWire.ReadText(context, "access_client_secret", accessClientSecret) || !HeaderSafe(accessClientSecret)) return Refuse("access_client_secret");
    if (context.DoesKeyExist("origin") && !context.ReadValue("origin", origin)) return Refuse("origin");
    // The deployment has exactly one public origin; do not follow redirects or
    // allow credentials to be sent to arbitrary endpoints from mission assets.
    if (origin != PINNED_ORIGIN) return Refuse("origin");
    if (context.DoesKeyExist("map_name") && !StavkaWire.ReadText(context, "map_name", mapName)) return Refuse("map_name");
    // Map content hashing uses the protocol's ASCII canonical JSON representation.
    for (int i = 0; i < mapName.Length(); i++)
    {
      if (mapName.ToAscii(i) < 32 || mapName.ToAscii(i) > 126) return Refuse("map_name");
    }
    if (context.DoesKeyExist("engine_faction") && !StavkaWire.ReadText(context, "engine_faction", engineFaction)) return Refuse("engine_faction");
    ConfigureTemplates();
    if (templates.Count() == 0) return Refuse("engine_faction");
    if (context.DoesKeyExist("faction") && !StavkaWire.ReadText(context, "faction", faction)) return Refuse("faction");
    if (context.DoesKeyExist("doctrine") && !StavkaWire.ReadText(context, "doctrine", doctrine)) return Refuse("doctrine");
    if (doctrine != "balanced" && doctrine != "aggressive" && doctrine != "defensive") return Refuse("doctrine");
    if (context.DoesKeyExist("max_groups") && !context.ReadValue("max_groups", maxGroups)) return Refuse("max_groups");
    if (maxGroups < 1 || maxGroups > MAX_GROUPS_CEILING) return Refuse("max_groups");
    if (context.DoesKeyExist("manpower") && !context.ReadValue("manpower", manpower)) return Refuse("manpower");
    if (manpower < 0 || manpower > 10000) return Refuse("manpower");
    if (context.DoesKeyExist("adopt_existing_groups") && !context.ReadValue("adopt_existing_groups", adoptExistingGroups)) return Refuse("adopt_existing_groups");
    if (context.DoesKeyExist("upload_terrain") && !context.ReadValue("upload_terrain", uploadTerrain)) return Refuse("upload_terrain");
    if (context.DoesKeyExist("opposition") && !context.ReadValue("opposition", opposition)) return Refuse("opposition");
    if (context.DoesKeyExist("hq_mode") && !context.ReadValue("hq_mode", hqMode)) return Refuse("hq_mode");
    if (context.DoesKeyExist("hq_construction") && !context.ReadValue("hq_construction", hqConstruction)) return Refuse("hq_construction");
    if (context.DoesKeyExist("hq_squads") && !context.ReadValue("hq_squads", hqSquads)) return Refuse("hq_squads");
    if (context.DoesKeyExist("hq_dual") && !context.ReadValue("hq_dual", hqDual)) return Refuse("hq_dual");
    if (context.DoesKeyExist("player_faction") && (!StavkaWire.ReadText(context, "player_faction", playerFaction) || (playerFaction != "US" && playerFaction != "USSR"))) return Refuse("player_faction");
    if (context.DoesKeyExist("map_resolution_meters") && !context.ReadValue("map_resolution_meters", mapResolution)) return Refuse("map_resolution_meters");
    if (!StavkaWire.IsFinite(mapResolution) || mapResolution < 50 || mapResolution > 2000) return Refuse("map_resolution_meters");
    return true;
  }

  // The protocol faction each engine faction is known by in dual mode.
  static string DualFaction(string engine)
  {
    if (engine == "US") return "BLUFOR";
    if (engine == "USSR") return "OPFOR";
    return "";
  }

  // One side's settings in dual mode: everything is shared but the faction.
  StavkaConfig Side(string engine)
  {
    StavkaConfig side = new StavkaConfig();
    side.enabled = enabled;
    side.origin = origin;
    side.apiKey = apiKey;
    side.accessClientId = accessClientId;
    side.accessClientSecret = accessClientSecret;
    side.sessionId = sessionId;
    side.missionId = missionId;
    side.epoch = epoch;
    side.mapName = mapName;
    side.doctrine = doctrine;
    side.maxGroups = maxGroups;
    side.manpower = manpower;
    side.fullInterval = fullInterval;
    side.interval = interval;
    side.movementThreshold = movementThreshold;
    side.contactExpiry = contactExpiry;
    side.detectionRange = detectionRange;
    side.mapResolution = mapResolution;
    side.adoptExistingGroups = adoptExistingGroups;
    side.uploadTerrain = uploadTerrain;
    side.opposition = opposition;
    side.hqMode = true;
    side.hqDual = true;
    side.hqSquads = hqSquads;
    side.hqConstruction = hqConstruction;
    side.playerFaction = playerFaction;
    side.engineFaction = engine;
    side.faction = DualFaction(engine);
    side.ConfigureTemplates();
    return side;
  }

  void ConfigureTemplates()
  {
    templates.Clear();
    if (engineFaction == "USSR")
    {
      templates.Insert("infantry_squad", "{E552DABF3636C2AD}Prefabs/Groups/OPFOR/Group_USSR_RifleSquad.et");
    }
    else if (engineFaction == "US")
    {
      templates.Insert("infantry_squad", "{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et");
    }
  }

  static bool HeaderSafe(string value)
  {
    return StavkaWire.IsText(value, 4096) && !value.Contains(",") && !value.Contains("\r") && !value.Contains("\n");
  }

  string IdentityJson()
  {
    return "\"protocol_version\":1,\"session_id\":" + StavkaWire.Quote(sessionId) + ",\"faction\":" + StavkaWire.Quote(faction)
      + ",\"mission_epoch\":" + epoch.ToString();
  }

  string HeaderDefinition()
  {
    // Enfusion 1.8 accepts at most three custom headers. Keep both auth gates;
    // carry the mission epoch in the JSON envelope instead of a fourth header.
    return "Authorization,Bearer " + apiKey + ",CF-Access-Client-Id," + accessClientId
      + ",CF-Access-Client-Secret," + accessClientSecret;
  }

  string ConnectJson()
  {
    string hq;
    if (hqMode) hq = ",\"hq_mode\":true";
    if (hqMode && hqSquads) hq += ",\"hq_squads\":true";
    if (hqMode && hqSquads && hqConstruction) hq += ",\"hq_construction\":true";
    return "{" + IdentityJson() + ",\"mission_id\":" + StavkaWire.Quote(missionId)
      + ",\"map_name\":" + StavkaWire.Quote(mapName) + ",\"doctrine\":" + StavkaWire.Quote(doctrine) + hq + "}";
  }
}
