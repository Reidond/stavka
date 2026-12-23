// Pending snapshots are immutable until acknowledged. Movement thresholds compare
// against acknowledged positions so sub-threshold motion accumulates correctly.
class StavkaSnapshot
{
  ref StavkaGroups registry;
  ref map<string, string> baselineGroups = new map<string, string>();
  ref map<string, vector> baselinePositions = new map<string, vector>();
  ref map<string, string> pendingGroups = new map<string, string>();
  ref map<string, vector> pendingPositions = new map<string, vector>();
  ref map<string, string> pendingReceipts = new map<string, string>();
  ref array<string> baselineObjectives = {};
  ref array<string> baselineContacts = {};
  ref array<string> pendingObjectives = {};
  ref array<string> pendingContacts = {};
  int pendingEventCount;
  int acknowledgedTick = -1;
  // The stock mission's result (StavkaRuntime.Outcome), set once the game
  // mode ended and only for a Commander that asked for it: every tick's
  // mission carries it whole from then on.
  string outcomeJson;

  // What Build made; whoever calls it empties this first. A function that a
  // script error leaves gives back what it gave last time, here an older tick
  // or the other side's, so nothing sends what Build returns.
  string message;

  void StavkaSnapshot(StavkaGroups groups) { registry = groups; }

  static string Join(array<string> values)
  {
    string result;
    foreach (int index, string value : values)
    {
      if (index > 0) result += ",";
      result += value;
    }
    return "[" + result + "]";
  }

  // The players of a faction in the game now. The game keeps a player's
  // faction, so one who is dead or choosing where to spawn counts too.
  static int PlayersOf(string engineFaction)
  {
    int count;
    array<int> players = {};
    GetGame().GetPlayerManager().GetPlayers(players);
    foreach (int playerId : players)
    {
      Faction side = SCR_FactionManager.SGetPlayerFaction(playerId);
      if (side && side.GetFactionKey() == engineFaction) count++;
    }
    return count;
  }

  // The Commander knows only what its own side can know (PRODUCT.md 5.5), and
  // nobody on it can count the other side's players: `enemy` is always 0. The
  // protocol requires the field, so it stays on the wire.
  string MissionJson()
  {
    StavkaConfig config = registry.config;
    string outcome;
    if (!outcomeJson.IsEmpty()) outcome = ",\"outcome\":" + outcomeJson;
    return "{\"id\":" + StavkaWire.Quote(config.missionId) + ",\"epoch\":" + config.epoch.ToString()
      + ",\"name\":" + StavkaWire.Quote(config.missionId) + ",\"map\":" + StavkaWire.Quote(config.mapName)
      + ",\"time_elapsed_seconds\":" + StavkaWire.Number(registry.Now())
      + ",\"player_count\":{\"friendly\":" + PlayersOf(config.engineFaction).ToString() + ",\"enemy\":0}" + outcome + "}";
  }

  string Build(int tick, bool forceFull)
  {
    StavkaConfig config = registry.config;
    bool full = forceFull || acknowledgedTick < 0 || tick % config.fullInterval == 0;
    pendingGroups.Clear();
    pendingPositions.Clear();
    pendingObjectives.Clear();
    pendingContacts.Clear();
    pendingReceipts.Clear();
    array<string> groupJson = {};
    array<string> moved = {};
    array<string> destroyed = {};
    array<string> objectiveJson = {};
    array<string> removedObjectives = {};
    array<string> contactJson = {};
    array<string> expiredContacts = {};
    array<string> receiptJson = {};
    foreach (string id, StavkaManagedGroup group : registry.groups)
    {
      // A Commander that was not asked for `controllable` cannot be told a
      // player has the squad; for it the squad leaves the snapshot, as it
      // always did, and comes back when the player lets go.
      if (!group.state.controllable && !StavkaGroupState.s_bReportPlayerControl) continue;
      string metadata = group.state.Metadata();
      pendingGroups.Set(id, metadata);
      pendingPositions.Set(id, group.state.position);
      if (full || !baselineGroups.Contains(id) || baselineGroups.Get(id) != metadata)
        groupJson.Insert(group.state.ToJson());
      else if (vector.Distance(baselinePositions.Get(id), group.state.position) >= config.movementThreshold)
        moved.Insert("{\"id\":" + StavkaWire.Quote(id) + ",\"position\":" + StavkaWire.Position(group.state.position) + "}");
      else pendingPositions.Set(id, baselinePositions.Get(id));
    }
    foreach (string previousId, string previousMetadata : baselineGroups)
    {
      if (!pendingGroups.Contains(previousId)) destroyed.Insert(StavkaWire.Quote(previousId));
    }
    foreach (string objectiveId, StavkaObjectiveState objective : registry.objectives)
    {
      pendingObjectives.Insert(objectiveId);
      objectiveJson.Insert(objective.ToJson());
    }
    foreach (string oldObjectiveId : baselineObjectives)
    {
      if (pendingObjectives.Find(oldObjectiveId) < 0) removedObjectives.Insert(StavkaWire.Quote(oldObjectiveId));
    }
    foreach (string contactId, StavkaKnownEnemy contact : registry.contacts)
    {
      pendingContacts.Insert(contactId);
      contactJson.Insert(contact.ToJson(registry.Now()));
    }
    foreach (string oldContactId : baselineContacts)
    {
      if (pendingContacts.Find(oldContactId) < 0) expiredContacts.Insert(StavkaWire.Quote(oldContactId));
    }
    foreach (string commandId, string receipt : registry.dirtyReceipts)
    {
      // Keep envelopes comfortably inside the native REST response/request limit.
      if (receiptJson.Count() >= 256) break;
      pendingReceipts.Set(commandId, receipt);
      receiptJson.Insert(receipt);
    }
    pendingEventCount = registry.events.Count();
    string hqJson;
    if (registry.hq)
    {
      registry.hq.message = "";
      registry.hq.ToJson();
      if (registry.hq.message.IsEmpty()) return "";
      hqJson = ",\"hq\":" + registry.hq.message;
      registry.hq.endedSent = registry.hq.endedJson.Count();
    }
    string resources = "{\"manpower\":" + config.manpower.ToString() + ",\"vehicle_pool\":0,\"reinforcement_cooldown_seconds\":0,\"max_active_units\":" + registry.SquadCap().ToString() + "}";
    string body = "{" + config.IdentityJson() + ",\"tick_id\":" + tick.ToString() + ",\"timestamp\":" + System.GetUnixTime().ToString()
      + ",\"full_snapshot_interval\":" + config.fullInterval.ToString() + ",\"sergeant_reports\":[],\"events\":" + Join(registry.events)
      + ",\"command_results\":" + Join(receiptJson);
    if (full)
    {
      message = body + ",\"type\":\"full\",\"snapshot\":{\"mission\":" + MissionJson() + ",\"objectives\":" + Join(objectiveJson)
        + ",\"friendly_groups\":" + Join(groupJson) + ",\"known_enemies\":" + Join(contactJson) + ",\"resources\":" + resources + hqJson + "}}";
      return message;
    }
    body += ",\"type\":\"delta\",\"since_tick\":" + acknowledgedTick.ToString() + ",\"changes\":{\"mission\":" + MissionJson();
    body += ",\"groups_upserted\":" + Join(groupJson) + ",\"groups_moved\":" + Join(moved) + ",\"groups_destroyed\":" + Join(destroyed);
    body += ",\"objectives_upserted\":" + Join(objectiveJson) + ",\"objectives_removed\":" + Join(removedObjectives);
    body += ",\"known_enemies_upserted\":" + Join(contactJson) + ",\"known_enemies_expired\":" + Join(expiredContacts);
    message = body + ",\"resources\":" + resources + hqJson + "}}";
    return message;
  }

  void Acknowledge(int tick)
  {
    acknowledgedTick = tick;
    baselineGroups.Clear();
    baselinePositions.Clear();
    foreach (string id, string metadata : pendingGroups) baselineGroups.Insert(id, metadata);
    foreach (string positionId, vector position : pendingPositions) baselinePositions.Insert(positionId, position);
    baselineObjectives.Copy(pendingObjectives);
    baselineContacts.Copy(pendingContacts);
    foreach (string commandId, string receipt : pendingReceipts)
    {
      // A native order may have completed while its accepted receipt was in flight.
      if (registry.dirtyReceipts.Get(commandId) == receipt) registry.dirtyReceipts.Remove(commandId);
    }
    for (int i = 0; i < pendingEventCount && registry.events.Count() > 0; i++) registry.events.RemoveOrdered(0);
    if (registry.hq) registry.hq.EndedAcknowledged();
  }
}
