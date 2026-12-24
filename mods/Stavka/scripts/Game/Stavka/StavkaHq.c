// The native HQ seat (`hq_mode`, mods/Stavka/README.md "The native HQ seat").
//
// Conflict has a faction commander role (SCR_FactionCommanderHandlerComponent).
// While no player holds it, SCR_Faction.GetCommanderId() is
// SCR_Faction.AI_COMMANDER_ID (0) and the game's own AI commander acts for the
// faction: SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks gives
// the faction a Seize task on every enemy base its radio reaches, through
// CreateSeizeTask, with author AI_COMMANDER_ID. A player who volunteers or wins
// the vote takes the role, and the AI commander stops.
//
// In HQ mode the Commander takes that AI seat for the profile's faction and
// nothing else: it chooses which of the bases the game would give a Seize task
// gets one, and the task is made by the game's own CreateSeizeTask. No player,
// group, squad, waypoint or role is created or claimed. The one change to the
// game: while the bridge is healthy, CheckSeizeTasks no longer fills the
// faction's bases by itself (StavkaHqSeat below); when the bridge stops, the
// addon calls CheckSeizeTasks again and the AI commander is the game's.
// A Seize task a player commander left on a base when the seat came back is
// chosen like any other option and taken over (Select): no second task is made.
// No task a player made is ever cancelled or deleted.
// Another part of the addon that offers the HQ seat options of its own kind
// (construction: "establish"), registered at run time with
// StavkaHq.RegisterProvider, so this file never names it. It is asked only in
// an epoch whose connect declared the kind's capability and got a 200. Its
// options are listed, and a select reaches it, only while the seat is vacant
// (a select also needs the grant); its tasks are reported read only whatever
// the seat, so a player in the role still sees them. Every fragment is a
// complete JSON object in the Commander's closed schema; the bridge checks
// its shape, size, kind and id (KindFragment) and passes the rest as given.
class StavkaHqProvider
{
  // The kind's options now, one JSON object each, with `"kind":"<kind>"` and
  // option_id "<kind>:<id>". Asked while the seat is vacant, before any grant:
  // the Commander and the operator see options before they grant.
  void Options(SCR_CampaignFaction faction, notnull array<string> optionJson) {}
  // Make the game's task for an option this provider listed. Empty on
  // success with the game's task id, read back; otherwise a refusal reason.
  string Select(SCR_CampaignFaction faction, string optionId, out string taskId) { return "hq_native_refused"; }
  // The kind's live tasks, one JSON object each, with `"kind":"<kind>"`, a
  // task_id and activity. Asked whatever the seat and grant, to report only:
  // a player in the role still sees the faction's tasks. Never makes a task.
  void Tasks(SCR_CampaignFaction faction, notnull array<string> taskJson) {}
  // The `activity` object of a task of another kind (squads on a Seize
  // task), or empty.
  string Activity(SCR_CampaignFaction faction, string taskId) { return ""; }
  // The seat's means as members of `hq`, each led by a comma
  // (`,"squads":{...},"supplies":{...}`), or empty.
  string Facts(SCR_CampaignFaction faction) { return ""; }
}

class StavkaHqOption
{
  string kind = "seize";
  // A provider's option as it sent it.
  string json;
  string id;
  string targetId;
  string label;
  int callsign;
}

class StavkaHq
{
  static const ResourceName SEIZE_PREFAB = "{1CE0D63C852E747B}Prefabs/Tasks/SeizeCampaignMilitaryBaseTaskEntity.et";
  static const int MAX_OPTIONS = 32;
  static const int MAX_TASKS = 32;
  // The Commander's budgets for what a provider hands over.
  static const int MAX_OPTION_BYTES = 512;
  static const int MAX_TASK_BYTES = 1024;
  static const int MAX_ACTIVITY_BYTES = 256;
  // One live establish task per side, as the Commander holds it: no establish
  // option is offered, and none is selected, while the faction has one. Whether a
  // site can be worked at all is the provider's to say, by not listing it.
  static const int MAX_LIVE_ESTABLISH = 1;
  // Live establish tasks at the last refresh.
  int establishLive;
  // The refusals an establish selection may answer with; any other a
  // provider gives is reported as hq_native_refused.
  static bool ProviderRefusal(string reason)
  {
    return reason == "hq_option_unavailable" || reason == "hq_native_refused";
  }

  StavkaConfig config;
  StavkaGroups registry;
  int revision = 1;
  string seat = "vacant";
  string signature;
  ref array<ref StavkaHqOption> options = {};
  ref array<string> taskJson = {};
  // Tasks this seat made or took over, by native task id, with the state last
  // logged.
  ref map<string, string> made = new map<string, string>();
  // The base of each of them, for what is said when it ends.
  ref map<string, string> madeTargets = new map<string, string>();
  // How the reported tasks ended, oldest first (`hq.ended_tasks`), only for a
  // Commander that asked: each entry is sent until a tick that carried it is
  // acknowledged. `endedSent` of them are in the tick in flight.
  static const int MAX_ENDED = 16;
  bool reportEnded;
  // The win rule, and the seat's squads and supplies, only for a Commander
  // that asked (`report_hq_facts`).
  bool reportFacts;
  ref array<string> endedJson = {};
  int endedSent;
  // What ToJson made (StavkaSnapshot.message says why).
  string message;
  // Why Stavka itself is cancelling a task right now, else empty
  // (StavkaHqConstruction).
  static string s_sCancelling;
  bool released;
  // Whether the game's AI commander acts in the seat while the Commander
  // cannot (Yield), and the Seize tasks the game's own fill made meanwhile.
  // Weak: the game deletes its tasks.
  bool yielded;
  ref array<SCR_Task> filled = {};
  // A lent seat is taken again at most this often, so a Commander that comes
  // and goes does not make and withdraw the game's tasks every few seconds.
  static const float RETAKE_SECONDS = 60;
  float retakeAfter;
  // The establish tasks the provider last reported, by task id, with the
  // target_id their validated fragment carried. After the release the
  // provider is not asked again: these ids are looked up in the game alone.
  ref map<string, string> reportedEstablishTargets = new map<string, string>();
  // Whether a tick reply has said `commander_status.mode` "llm" or "degraded" (a live grant).
  bool granted;
  // What the general wants, as the last tick reply said it (`commander_status.intent`).
  protected string m_sIntent;
  ref map<string, bool> ambiguous = new map<string, bool>();
  // What the replicated flag behind the map header's "AI (Stavka)" says now.
  bool shown;

  // The seats held now, by engine faction: two in dual mode, one otherwise.
  // Weak: a seat leaves the map when it is released.
  protected static ref map<string, StavkaHq> s_Live;
  protected static ref ScriptInvoker s_OnTaskMade;
  protected static ref ScriptInvoker s_OnReleased;
  protected static ref ScriptInvoker s_OnSeatChanged;
  protected static ref map<string, ref StavkaHqProvider> s_Providers;
  // The world the providers were registered in: a provider belongs to one
  // world, and a new one starts with none.
  protected static BaseWorld s_ProvidersWorld;

  // One provider per kind; "seize" is the bridge's own and only takes
  // Activity. Called from the provider's own start, behind its own gate.
  static bool RegisterProvider(string kind, StavkaHqProvider provider)
  {
    if (kind.IsEmpty() || !provider) return false;
    if (!s_Providers || s_ProvidersWorld != GetGame().GetWorld()) ResetProviders();
    if (s_Providers.Contains(kind)) return false;
    s_Providers.Set(kind, provider);
    Print("[Stavka] HQ: provider registered for " + kind + ".", LogLevel.NORMAL);
    return true;
  }

  static void ResetProviders()
  {
    s_Providers = new map<string, ref StavkaHqProvider>();
    s_ProvidersWorld = GetGame().GetWorld();
  }

  // Every seat, hold and provider of a previous world goes; called at the
  // start of every game mode on the authority, before anything registers.
  static void ResetWorld()
  {
    s_Live = null;
    SCR_CampaignFactionCommanderHandlerComponent.StavkaUnholdAll();
    ResetProviders();
  }

  static StavkaHqProvider Provider(string kind)
  {
    if (!s_Providers || s_ProvidersWorld != GetGame().GetWorld()) return null;
    return s_Providers.Get(kind);
  }

  // The kind an option id names: the text before ':'.
  static string KindOf(string optionId)
  {
    int colon = optionId.IndexOf(":");
    if (colon <= 0) return "";
    return optionId.Substring(0, colon);
  }

  // One JSON object of at most `limit` bytes; `optionId` read from it when
  // asked. The fields are the Commander's to check.
  static bool Fragment(string json, int limit, out string optionId)
  {
    optionId = "";
    if (json.IsEmpty() || json.Length() > limit || json.Get(0) != "{" || json.Get(json.Length() - 1) != "}") return false;
    JsonLoadContext context = new JsonLoadContext();
    if (!context.LoadFromString(json)) return false;
    if (context.DoesKeyExist("option_id")) context.ReadValue("option_id", optionId);
    return true;
  }

  // A provider's fragment of one kind: Fragment, plus `"kind"` equal to
  // `kind` and a nonempty `idKey`. An option's id must also read
  // "<kind>:<suffix>" with a nonempty suffix, so that the kind the Commander
  // shows and the kind a select runs cannot differ.
  static bool KindFragment(string json, int limit, string kind, string idKey, out string id)
  {
    id = "";
    string unused;
    if (!Fragment(json, limit, unused)) return false;
    JsonLoadContext context = new JsonLoadContext();
    if (!context.LoadFromString(json)) return false;
    string named;
    if (!context.DoesKeyExist("kind") || !context.ReadValue("kind", named) || named != kind) return false;
    string read;
    if (!context.DoesKeyExist(idKey) || !context.ReadValue(idKey, read) || read.IsEmpty()) return false;
    if (idKey == "option_id" && (KindOf(read) != kind || read.Length() <= kind.Length() + 1)) return false;
    id = read;
    return true;
  }

  // Invoked (string engineFaction, string seat) on every change of the seat
  // between "vacant" and "player", before any later selection is answered
  // and before the same refresh reads tasks, activity or provider options.
  static ScriptInvoker GetOnSeatChanged()
  {
    if (!s_OnSeatChanged) s_OnSeatChanged = new ScriptInvoker();
    return s_OnSeatChanged;
  }

  // Which seat and which bridge: the engine faction, the session and epoch.
  string GetFaction() { return config.engineFaction; }
  int GetEpoch() { return config.epoch; }
  // The Commander answered 200 to a connect that declared `hq_squads`. Set
  // only by StavkaRuntime.Response, from the connect answer. An older Commander refuses the key with a 400, so this
  // stays false and the bridge stops.
  bool squadsAccepted;
  // Whether this epoch's connect declared squad execution and was accepted.
  // Squad code acts only when this is true and InControl().
  bool SquadsAccepted() { return config.hqMode && config.hqSquads && squadsAccepted; }

  // The same for construction (`hq_construction`, which needs hq_squads).
  // Set only by StavkaRuntime.Response, from the connect answer.
  bool constructionAccepted;
  bool ConstructionAccepted() { return SquadsAccepted() && config.hqConstruction && constructionAccepted; }

  // The unreleased seat of this engine faction, held or yielded, or null.
  static StavkaHq ForFaction(string engineFaction)
  {
    if (!s_Live) return null;
    return s_Live.Get(engineFaction);
  }

  // Invoked (string engineFaction, string taskId, SCR_CampaignMilitaryBaseComponent base)
  // after a selection made the game's own Seize task, or took over the one the
  // faction had on the base, and it was read back.
  static ScriptInvoker GetOnTaskMade()
  {
    if (!s_OnTaskMade) s_OnTaskMade = new ScriptInvoker();
    return s_OnTaskMade;
  }

  // Invoked (string engineFaction, string kind, string taskId) after a
  // provider's selection (kind "establish") made a task. GetOnTaskMade is
  // for Seize tasks only.
  protected static ref ScriptInvoker s_OnProvidedTaskMade;
  static ScriptInvoker GetOnProvidedTaskMade()
  {
    if (!s_OnProvidedTaskMade) s_OnProvidedTaskMade = new ScriptInvoker();
    return s_OnProvidedTaskMade;
  }

  // Invoked (string engineFaction, string why) once, when that faction's seat
  // goes back to the game. A player taking the role is not a release: read
  // `seat` and InControl().
  static ScriptInvoker GetOnReleased()
  {
    if (!s_OnReleased) s_OnReleased = new ScriptInvoker();
    return s_OnReleased;
  }

  void StavkaHq(StavkaConfig settings, StavkaGroups groups)
  {
    config = settings;
    registry = groups;
  }

  SCR_CampaignFaction OwnFaction()
  {
    if (!GetGame().GetFactionManager()) return null;
    return SCR_CampaignFaction.Cast(GetGame().GetFactionManager().GetFactionByKey(config.engineFaction));
  }

  static SCR_CampaignFactionCommanderHandlerComponent Handler()
  {
    return SCR_CampaignFactionCommanderHandlerComponent.Cast(SCR_FactionCommanderHandlerComponent.GetInstance());
  }

  // Take the AI seat: the game's own seize-task fill stops for this faction.
  // Called at game start, before the game's first fill (it runs after
  // SCR_GameModeCampaign.DEFAULT_DELAY), so the bases are left for the
  // Commander to choose.
  bool Hold()
  {
    SCR_CampaignFaction faction = OwnFaction();
    if (!faction || !Handler())
    {
      Print("[Stavka] HQ: no Conflict faction commander for " + config.engineFaction + " in this world; HQ mode needs a Conflict world.", LogLevel.ERROR);
      return false;
    }
    if (ForFaction(config.engineFaction))
    {
      Print("[Stavka] HQ: the " + config.engineFaction + " AI commander seat is already held by another bridge.", LogLevel.ERROR);
      return false;
    }
    SCR_CampaignFactionCommanderHandlerComponent.StavkaHold(config.engineFaction);
    if (!s_Live) s_Live = new map<string, StavkaHq>();
    s_Live.Set(config.engineFaction, this);
    SCR_Task.GetOnTaskStateChanged().Remove(OnTaskState);
    SCR_Task.GetOnTaskStateChanged().Insert(OnTaskState);
    string squads = " No squads are spawned or ordered in this mode.";
    if (config.hqSquads) squads = " AI squads work Stavka's tasks only if the Commander accepts hq_squads for this epoch.";
    Print("[Stavka] HQ: Stavka holds the " + config.engineFaction + " AI commander seat while the bridge runs; the game's own seize tasks for it are paused." + squads, LogLevel.NORMAL);
    return true;
  }

  // The Commander cannot be reached, has no model (mode "degraded") or no
  // grant (none came in the window, or it ended): the game's AI commander acts
  // in the seat meanwhile, so nobody waits. Not a release: the bridge goes on,
  // and takes the seat again under a live grant (Retake). Squads, construction
  // and logistics pause by InControl(), as in any lapse of control.
  void Yield(string why)
  {
    if (released || yielded) return;
    yielded = true;
    SCR_CampaignFactionCommanderHandlerComponent.StavkaUnhold(config.engineFaction);
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    SCR_CampaignFaction faction = OwnFaction();
    if (handler && faction) handler.StavkaCheckSeizeTasks(faction);
    Print("[Stavka] HQ: " + config.engineFaction + " seat lent to the game's AI commander (" + why + "); its own seize tasks resume. Existing tasks are kept.", LogLevel.NORMAL);
    Refresh();
  }

  void Retake()
  {
    if (released || !yielded || registry.Now() < retakeAfter) return;
    yielded = false;
    retakeAfter = registry.Now() + RETAKE_SECONDS;
    SCR_CampaignFactionCommanderHandlerComponent.StavkaHold(config.engineFaction);
    Print("[Stavka] HQ: the Commander is back in mode llm; Stavka holds the " + config.engineFaction + " AI commander seat.", LogLevel.NORMAL);
    Refresh();
  }

  // The game's fill puts a Seize task on every base in reach. Kept, they would
  // stand on the faction's map as if Stavka had chosen every one of them. So
  // the ones nobody has taken go, in the game's own way; one that players work
  // on stays, and is offered like one a player commander left (SeizeTask).
  void WithdrawFilled()
  {
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    int withdrawn;
    foreach (SCR_Task task : filled)
    {
      if (!system || !task || task.GetTaskState() != SCR_ETaskState.CREATED || task.GetTaskAssigneeCount() > 0) continue;
      system.SetTaskState(task, SCR_ETaskState.CANCELLED);
      system.DeleteTask(task);
      withdrawn++;
    }
    filled.Clear();
    Print("[Stavka] HQ: " + withdrawn.ToString() + " seize tasks the game made for " + config.engineFaction + " meanwhile, and nobody took, withdrawn.", LogLevel.NORMAL);
  }

  // Give the seat back to the game: its own fill runs now and from then on.
  void Release(string why)
  {
    if (released) return;
    released = true;
    // The terminal snapshot now, not at the next 1 s refresh: the tick that
    // carries the last receipts (or the outcome) must not serialize cached
    // options or the provider's last activity. Released, Refresh lists no
    // option and asks no provider; it only reads the game. It publishes the
    // map header too.
    Refresh();
    if (s_Live && s_Live.Get(config.engineFaction) == this) s_Live.Remove(config.engineFaction);
    if (yielded)
    {
      Print("[Stavka] HQ: the " + config.engineFaction + " seat stays with the game's AI commander (" + why + ").", LogLevel.NORMAL);
      if (s_OnReleased) s_OnReleased.Invoke(config.engineFaction, why);
      return;
    }
    if (!SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(config.engineFaction)) return;
    SCR_CampaignFactionCommanderHandlerComponent.StavkaUnhold(config.engineFaction);
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    SCR_CampaignFaction faction = OwnFaction();
    if (handler && faction) handler.StavkaCheckSeizeTasks(faction);
    Print("[Stavka] HQ: " + config.engineFaction + " seat returned to the game's AI commander (" + why + "); its own seize tasks resume. Existing tasks are kept.", LogLevel.NORMAL);
    if (s_OnReleased) s_OnReleased.Invoke(config.engineFaction, why);
  }

  // Stavka is in control: seat held, a live grant, not released, no player
  // in the role. Only then does the faction map say "AI (Stavka)".
  bool InControl()
  {
    SCR_CampaignFaction faction = OwnFaction();
    return !released && granted && faction && faction.IsAICommander() && SCR_CampaignFactionCommanderHandlerComponent.StavkaHolds(config.engineFaction);
  }

  void Tell(string intent)
  {
    if (intent == m_sIntent) return;
    m_sIntent = intent;
    if (!intent.IsEmpty()) Print("[Stavka] HQ: the players of " + config.engineFaction + " read: " + intent, LogLevel.NORMAL);
  }

  // What this seat's model wanted, for every player of every side, and only
  // once the game has ended: the bridge hands it over from the answer to the
  // tick that carried the game's own result, and from no other.
  void TellAfterEnd(notnull array<string> lines)
  {
    if (lines.IsEmpty()) return;
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    if (!handler || !handler.StavkaSetAfterEnd(config.engineFaction, lines))
    {
      Print("[Stavka] HQ: the end screen shows nothing of " + config.engineFaction + ": its lines could not be published.", LogLevel.WARNING);
      return;
    }
    string text;
    foreach (string line : lines) text += " " + line;
    Print("[Stavka] HQ: the players read after the end, of " + config.engineFaction + ":" + text, LogLevel.NORMAL);
  }

  // What this side's players may read now: nothing while Stavka is not in
  // control, whatever it wanted last.
  string PlayersIntent()
  {
    if (!InControl()) return "";
    return m_sIntent;
  }

  // Has the side a base to go for: one on offer now, or a live Seize task?
  bool AnyToSeize()
  {
    foreach (StavkaHqOption option : options) if (option.kind == "seize") return true;
    return !made.IsEmpty();
  }

  // Lent to the game for a while under a grant that still runs: the Commander
  // is silent or has no model, and no player holds the role.
  bool Lent()
  {
    SCR_CampaignFaction faction = OwnFaction();
    return yielded && granted && !released && faction && faction.IsAICommander();
  }

  void Publish()
  {
    bool control = InControl();
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    if (handler) handler.StavkaSetControl(OwnFaction(), control);
    if (control == shown) return;
    shown = control;
    if (control) Print("[Stavka] HQ: takeover; the " + config.engineFaction + " map header reads AI (Stavka) at r" + revision.ToString() + ".", LogLevel.NORMAL);
    else Print("[Stavka] HQ: the " + config.engineFaction + " map header is the game's own again.", LogLevel.NORMAL);
  }

  // The faction's live Seize task on a base, or null: the one this seat made or
  // took over when there is one, else one a player commander left. The game
  // lets a player put a second one on the same base.
  SCR_Task SeizeTask(SCR_CampaignMilitaryBaseComponent base, SCR_CampaignFaction faction)
  {
    SCR_Task found;
    array<SCR_Task> tasks = {};
    SCR_TaskSystem system = SCR_TaskSystem.GetInstance();
    if (!system) return null;
    system.GetTasksByStateFiltered(tasks, SCR_ETaskState.CREATED | SCR_ETaskState.ASSIGNED, faction.GetFactionKey(), -1, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    foreach (SCR_Task task : tasks)
    {
      SCR_CampaignMilitaryBaseTaskEntity baseTask = SCR_CampaignMilitaryBaseTaskEntity.Cast(task);
      if (!baseTask || baseTask.GetMilitaryBase() != base) continue;
      found = task;
      if (made.Contains(task.GetTaskID())) break;
    }
    return found;
  }

  // The game's own conditions for the AI commander's Seize task on a base,
  // from SCR_CampaignFactionCommanderHandlerComponent.CheckSeizeTasks and
  // CreateSeizeTask (game 1.9.0.42). Empty when the task may be made, or the
  // one a player commander left there taken over.
  string Refusal(SCR_CampaignMilitaryBaseComponent base, SCR_CampaignFaction faction)
  {
    if (!faction) return "hq_native_refused";
    if (!faction.IsAICommander()) return "hq_seat_held_by_player";
    if (!faction.IsPlayable() || !faction.IsTasksEnabled()) return "hq_option_unavailable";
    if (!base || !base.IsValidForSeizeTask()) return "hq_option_unavailable";
    SCR_CampaignFaction owner = base.GetCampaignFaction();
    if (!owner || owner == faction) return "hq_option_unavailable";
    if (!base.IsHQRadioTrafficPossible(faction)) return "hq_option_unavailable";
    SCR_Task live = SeizeTask(base, faction);
    if (live && made.Contains(live.GetTaskID())) return "hq_option_unavailable";
    if (live) return "";
    SCR_GroupTaskManagerComponent manager = SCR_GroupTaskManagerComponent.GetInstance();
    if (!manager || !manager.CanCreateNewTaskWithResourceName(SEIZE_PREFAB, faction)) return "hq_option_unavailable";
    return "";
  }

  // Only players can take this base and none of the faction's is in the game:
  // a Seize task there would wait for nobody. Asked only where AI squads work
  // the tasks; without them every task is for players and the game's own AI.
  bool NobodyCanTake(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!SquadsAccepted()) return false;
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(base);
    return seizing && seizing.StavkaRequiresPlayer() && StavkaSnapshot.PlayersOf(config.engineFaction) == 0;
  }

  // A Seize option's label. A control point says so, as the faction's map
  // marks it: only control points count towards the win. The mark leads, so
  // the length limit never cuts it. The note says how far the base's own radio
  // relays, by the game's number now: what taking it brings into reach, or
  // that it brings nothing. The note is never cut: a long name is.
  static string SeizeLabel(SCR_CampaignMilitaryBaseComponent base, string id)
  {
    string label = "Seize ";
    if (base && base.IsControlPoint()) label += "control point ";
    label += StavkaGroups.BaseName(base, id);
    string note;
    if (base && base.GetRadioRange() <= 1) note = "; relays no radio";
    else if (base) note = "; relays radio " + Math.Round(base.GetRadioRange()).ToString() + " m around it";
    return StavkaWire.Cut(label, 128 - note.Length()) + note;
  }

  void Refresh()
  {
    SCR_CampaignFaction faction = OwnFaction();
    string nextSeat = "vacant";
    if (faction && !faction.IsAICommander()) nextSeat = "player";
    // Once released the seat is the game's: the real seat is still tracked
    // for the revision, but nothing claims it back or reacts to it here
    // (termination is the release notification alone).
    if (nextSeat != seat && !released)
    {
      if (nextSeat == "player") Print("[Stavka] HQ: a player took the " + config.engineFaction + " commander role; Stavka selects nothing while a player holds it.", LogLevel.NORMAL);
      else if (yielded) Print("[Stavka] HQ: the " + config.engineFaction + " commander role is vacant again; the game's AI acts in it until the Commander is back.", LogLevel.NORMAL);
      else Print("[Stavka] HQ: the " + config.engineFaction + " commander role is vacant again; the AI seat is Stavka's.", LogLevel.NORMAL);
    }
    // The seat and its subscribers first: squads suspend, construction stops
    // and logistics halts before this refresh reads any task's activity or
    // any provider's options. Otherwise the first snapshot with a player in
    // the seat would still carry the AI's moving crews, read just before.
    bool seatChanged = nextSeat != seat;
    seat = nextSeat;
    Publish();
    if (seatChanged && s_OnSeatChanged && !released) s_OnSeatChanged.Invoke(config.engineFaction, seat);
    if (!filled.IsEmpty() && !yielded && !released && seat == "vacant") WithdrawFilled();
    options.Clear();
    array<int> callsigns = {};
    map<int, string> ids = new map<int, string>();
    // The game names a base, and its Seize task id, by callsign
    // (SEIZE_TASK_ID, FindBaseByCallsign). A callsign two bases share would
    // make the option ambiguous: neither is offered.
    map<int, int> uses = new map<int, int>();
    foreach (string counted, SCR_CampaignMilitaryBaseComponent any : registry.bases)
    {
      if (any) uses.Set(any.GetCallsign(), uses.Get(any.GetCallsign()) + 1);
    }
    // A lent seat offers nothing: a selection would be refused, and the
    // Commander would have paid a model request for it.
    bool offers = faction && nextSeat == "vacant" && !released && !yielded;
    if (offers)
    {
      foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
      {
        if (!base || !Refusal(base, faction).IsEmpty() || NobodyCanTake(base)) continue;
        if (uses.Get(base.GetCallsign()) != 1)
        {
          if (!ambiguous.Contains(id)) Print("[Stavka] HQ " + config.engineFaction + ": " + id + " shares callsign " + base.GetCallsign().ToString() + " with another base; not offered.", LogLevel.WARNING);
          ambiguous.Set(id, true);
          continue;
        }
        callsigns.Insert(base.GetCallsign());
        ids.Set(base.GetCallsign(), id);
      }
    }
    callsigns.Sort();
    foreach (int callsign : callsigns)
    {
      if (options.Count() >= MAX_OPTIONS) break;
      string targetId = ids.Get(callsign);
      StavkaHqOption option = new StavkaHqOption();
      option.id = "seize:" + callsign.ToString();
      option.targetId = targetId;
      option.callsign = callsign;
      option.label = SeizeLabel(registry.bases.Get(targetId), targetId);
      options.Insert(option);
    }
    // Tasks first: the live establish count below is this refresh's.
    // Options need the seat vacant but no grant: they are what the Commander
    // and the operator look at before granting. Only Select needs the grant.
    RefreshTasks();
    StavkaHqProvider establish = Provider("establish");
    if (offers && establish && ConstructionAccepted() && establishLive < MAX_LIVE_ESTABLISH)
    {
      array<string> offered = {};
      establish.Options(faction, offered);
      map<string, bool> seen = new map<string, bool>();
      foreach (string fragment : offered)
      {
        if (options.Count() >= MAX_OPTIONS) break;
        string optionId;
        if (!KindFragment(fragment, MAX_OPTION_BYTES, "establish", "option_id", optionId) || seen.Contains(optionId))
        {
          Print("[Stavka] HQ " + config.engineFaction + ": an establish option was not a single JSON object of kind establish with a new establish:<id> option_id within " + MAX_OPTION_BYTES.ToString() + " bytes; not offered.", LogLevel.WARNING);
          continue;
        }
        seen.Set(optionId, true);
        StavkaHqOption provided = new StavkaHqOption();
        provided.kind = "establish";
        provided.id = optionId;
        provided.json = fragment;
        options.Insert(provided);
      }
    }
    string next = nextSeat;
    // The revision covers the seat and every field of every option, exactly
    // as sent: the Commander refuses a revision it saw with other content.
    // Tasks, their state and activity never move it.
    foreach (StavkaHqOption listed : options) next += "|" + OptionJson(listed);
    if (next == signature) return;
    if (!signature.IsEmpty()) revision++;
    signature = next;
    string eligible;
    foreach (StavkaHqOption logged : options)
    {
      if (!eligible.IsEmpty()) eligible += ", ";
      eligible += logged.id + " " + logged.targetId;
    }
    if (eligible.IsEmpty()) eligible = "none";
    Print("[Stavka] HQ " + config.engineFaction + " r" + revision.ToString() + ": seat " + seat + "; eligible " + eligible + "; tasks " + taskJson.Count().ToString() + ".", LogLevel.NORMAL);
  }

  void RefreshTasks()
  {
    taskJson.Clear();
    array<string> gone = {};
    foreach (string taskId, string last : made)
    {
      SCR_Task task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      string state = "ended";
      if (task)
      {
        SCR_ETaskState taskState = task.GetTaskState();
        if (taskState == SCR_ETaskState.CREATED) state = "created";
        else if (taskState == SCR_ETaskState.ASSIGNED) state = "assigned";
        else if (taskState == SCR_ETaskState.COMPLETED) state = "completed";
        else if (taskState == SCR_ETaskState.FAILED) state = "failed";
        else if (taskState == SCR_ETaskState.CANCELLED) state = "cancelled";
        else state = "progressed";
      }
      if (state != last)
      {
        Print("[Stavka] HQ " + config.engineFaction + " task " + taskId + ": " + last + " -> " + state + ".", LogLevel.NORMAL);
        made.Set(taskId, state);
      }
      if (state != "created" && state != "assigned") { gone.Insert(taskId); continue; }
      if (taskJson.Count() >= MAX_TASKS) continue;
      string json = "{\"task_id\":" + StavkaWire.Quote(taskId) + ",\"kind\":\"seize\"";
      SCR_CampaignMilitaryBaseTaskEntity baseTask = SCR_CampaignMilitaryBaseTaskEntity.Cast(task);
      string squads;
      if (baseTask) squads = SquadsJson(baseTask.GetMilitaryBase());
      if (baseTask && baseTask.GetMilitaryBase())
      {
        foreach (string id, SCR_CampaignMilitaryBaseComponent base : registry.bases)
        {
          if (base == baseTask.GetMilitaryBase()) { json += ",\"target_id\":" + StavkaWire.Quote(id); break; }
        }
      }
      taskJson.Insert(json + ",\"state\":" + StavkaWire.Quote(state) + squads + SeizeActivity(taskId) + "}");
    }
    foreach (string ended : gone)
    {
      // The game sets the final state just before it deletes a task, and
      // TaskEnded has taken it off the list then: this one had none.
      if (!released && made.Get(ended) == "ended") Ended(ended, "seize", madeTargets.Get(ended), "deleted", "");
      made.Remove(ended);
      madeTargets.Remove(ended);
    }
    StavkaHqProvider establish = Provider("establish");
    SCR_CampaignFaction faction = OwnFaction();
    establishLive = 0;
    // Reported whatever the seat and grant, read only: while a player holds
    // the role the faction's live tasks stay visible. Making a task is
    // Select's, which needs a vacant seat and a grant.
    if (establish && faction && !released && ConstructionAccepted())
    {
      array<string> fragments = {};
      establish.Tasks(faction, fragments);
      // Conservative: every fragment the provider gives counts toward the
      // live cap, also one dropped below as malformed or a duplicate.
      establishLive = fragments.Count();
      map<string, string> before = new map<string, string>();
      before.Copy(reportedEstablishTargets);
      reportedEstablishTargets.Clear();
      map<string, bool> reported = new map<string, bool>();
      foreach (string fragment : fragments)
      {
        if (taskJson.Count() >= MAX_TASKS) break;
        string taskId;
        if (!KindFragment(fragment, MAX_TASK_BYTES, "establish", "task_id", taskId) || reported.Contains(taskId))
        {
          Print("[Stavka] HQ " + config.engineFaction + ": an establish task was not a single JSON object of kind establish with a new task_id within " + MAX_TASK_BYTES.ToString() + " bytes; not reported.", LogLevel.WARNING);
          continue;
        }
        reported.Set(taskId, true);
        reportedEstablishTargets.Set(taskId, TargetOf(fragment));
        taskJson.Insert(fragment);
      }
      foreach (string left, string leftTarget : before)
      {
        if (!reported.Contains(left) && !SCR_TaskSystem.GetTaskFromTaskID(left, false)) Ended(left, "establish", leftTarget, "deleted", "");
      }
    }
    else if (released) ReleasedTasks(faction);
  }

  // The game set a state on a task, whoever asked for it: read only.
  static void OnTaskState(SCR_Task task, SCR_ETaskState state)
  {
    if (!task || !s_Live) return;
    string outcome;
    if (state == SCR_ETaskState.COMPLETED) outcome = "completed";
    else if (state == SCR_ETaskState.FAILED) outcome = "failed";
    else if (state == SCR_ETaskState.CANCELLED) outcome = "cancelled";
    else return;
    foreach (string key, StavkaHq live : s_Live)
    {
      if (live && live.reportEnded) live.TaskEnded(task.GetTaskID(), outcome);
    }
  }

  // A reported task ended. The game deletes it in the same frame, so it leaves
  // the lists here: the game may make another under the same id at once.
  void TaskEnded(string taskId, string outcome)
  {
    if (made.Contains(taskId))
    {
      string targetId = madeTargets.Get(taskId);
      Ended(taskId, "seize", targetId, outcome, EndReason(outcome, registry.bases.Get(targetId)));
      made.Remove(taskId);
      madeTargets.Remove(taskId);
    }
    else if (reportedEstablishTargets.Contains(taskId))
    {
      Ended(taskId, "establish", reportedEstablishTargets.Get(taskId), outcome, EndReason(outcome, null));
      reportedEstablishTargets.Remove(taskId);
    }
  }

  // What the game shows at the moment it ends a task, or that Stavka does it.
  // Empty when neither says anything: the game keeps no reason of its own.
  string EndReason(string outcome, SCR_CampaignMilitaryBaseComponent base)
  {
    if (!s_sCancelling.IsEmpty()) return "Stavka cancelled it: " + s_sCancelling;
    SCR_CampaignFaction faction = OwnFaction();
    if (!faction) return "";
    if (outcome == "completed" && base && base.GetCampaignFaction() == faction) return "the base is the faction's";
    string reason;
    if (outcome == "cancelled" && base && !base.IsHQRadioTrafficPossible(faction)) reason = "the base is out of the faction's radio reach";
    if (faction.IsAICommander()) return reason;
    if (!reason.IsEmpty()) reason += "; ";
    return reason + "a player held the faction's commander role";
  }

  void Ended(string taskId, string kind, string targetId, string outcome, string reason)
  {
    if (!reportEnded) return;
    string json = "{\"task_id\":" + StavkaWire.Quote(taskId) + ",\"kind\":" + StavkaWire.Quote(kind);
    if (!targetId.IsEmpty()) json += ",\"target_id\":" + StavkaWire.Quote(targetId);
    json += ",\"outcome\":" + StavkaWire.Quote(outcome);
    if (!reason.IsEmpty()) json += ",\"reason\":" + StavkaWire.Quote(StavkaWire.Cut(reason));
    if (endedJson.Count() >= MAX_ENDED)
    {
      endedJson.RemoveOrdered(0);
      if (endedSent > 0) endedSent--;
    }
    endedJson.Insert(json + "}");
    if (reason.IsEmpty()) reason = "no reason shown";
    Print("[Stavka] HQ " + config.engineFaction + " task " + taskId + " ended: " + outcome + " (" + reason + ").", LogLevel.NORMAL);
  }

  void EndedAcknowledged()
  {
    for (int i = 0; i < endedSent && endedJson.Count() > 0; i++) endedJson.RemoveOrdered(0);
    endedSent = 0;
  }

  // After the release: each establish task the provider last reported that
  // the game still holds live, read only, with the game's own state and an
  // idle activity (Stavka orders no group for it any more; no vehicle or
  // supplies are claimed). An ended one is dropped and never comes back.
  void ReleasedTasks(SCR_CampaignFaction faction)
  {
    array<string> ended = {};
    foreach (string taskId, string targetId : reportedEstablishTargets)
    {
      // Only the game's live Establish task of this faction under that id.
      SCR_EstablishBaseTaskEntity task = SCR_EstablishBaseTaskEntity.Cast(SCR_TaskSystem.GetTaskFromTaskID(taskId, false));
      string state;
      if (task && faction && task.GetOwnerFactionKeys() && task.GetOwnerFactionKeys().Contains(faction.GetFactionKey()))
      {
        if (task.GetTaskState() == SCR_ETaskState.CREATED) state = "created";
        else if (task.GetTaskState() == SCR_ETaskState.ASSIGNED) state = "assigned";
      }
      if (state.IsEmpty()) { ended.Insert(taskId); continue; }
      establishLive++;
      if (taskJson.Count() >= MAX_TASKS) continue;
      string json = "{\"task_id\":" + StavkaWire.Quote(taskId) + ",\"kind\":\"establish\"";
      if (!targetId.IsEmpty()) json += ",\"target_id\":" + StavkaWire.Quote(targetId);
      taskJson.Insert(json + ",\"state\":" + StavkaWire.Quote(state) + ",\"activity\":{\"groups\":0,\"members_alive\":0,\"stage\":\"idle\"}}");
    }
    foreach (string gone : ended) reportedEstablishTargets.Remove(gone);
  }

  // The target_id of a validated task fragment, or "".
  static string TargetOf(string fragment)
  {
    string targetId;
    JsonLoadContext context = new JsonLoadContext();
    if (context.LoadFromString(fragment) && context.DoesKeyExist("target_id")) context.ReadValue("target_id", targetId);
    return targetId;
  }

  // `,"activity":{...}` of a Seize task, from the "seize" provider (squad
  // execution), only in an accepted hq_squads epoch. Never moves the revision.
  string SeizeActivity(string taskId)
  {
    StavkaHqProvider squads = Provider("seize");
    SCR_CampaignFaction faction = OwnFaction();
    if (!squads || !faction || released || !SquadsAccepted()) return "";
    string activity = squads.Activity(faction, taskId);
    string unused;
    if (activity.IsEmpty() || !Fragment(activity, MAX_ACTIVITY_BYTES, unused)) return "";
    return ",\"activity\":" + activity;
  }

  // The task the game holds under that id is a live Seize task of this
  // faction on this base: the receipt says completed only then.
  bool Made(SCR_Task task, SCR_CampaignFaction faction, SCR_CampaignMilitaryBaseComponent base)
  {
    SCR_SeizeCampaignMilitaryBaseTaskEntity seize = SCR_SeizeCampaignMilitaryBaseTaskEntity.Cast(task);
    if (!seize || seize.GetMilitaryBase() != base) return false;
    SCR_ETaskState state = seize.GetTaskState();
    if (state != SCR_ETaskState.CREATED && state != SCR_ETaskState.ASSIGNED) return false;
    array<string> owners = seize.GetOwnerFactionKeys();
    return owners && owners.Contains(faction.GetFactionKey());
  }

  // `,"squads":"can_capture"|"cannot_capture"` on an option or task, only in
  // an epoch whose connect declared hq_squads and was accepted: whether the
  // engine lets AI alone take the base (its seizing component's
  // m_bCapturingRequiresPlayer, as the world sets it). No key on a base with
  // no seizing component, or in any other epoch.
  string SquadsJson(SCR_CampaignMilitaryBaseComponent base)
  {
    if (!SquadsAccepted() || !base) return "";
    SCR_CampaignSeizingComponent seizing = StavkaGroups.Seizing(base);
    if (!seizing) return "";
    if (seizing.StavkaRequiresPlayer()) return ",\"squads\":\"cannot_capture\"";
    return ",\"squads\":\"can_capture\"";
  }

  string OptionJson(StavkaHqOption option)
  {
    if (!option.json.IsEmpty()) return option.json;
    return "{\"option_id\":" + StavkaWire.Quote(option.id) + ",\"kind\":\"seize\",\"target_id\":" + StavkaWire.Quote(option.targetId)
      + ",\"label\":" + StavkaWire.Quote(option.label) + SquadsJson(registry.bases.Get(option.targetId)) + "}";
  }

  // `,"victory":{...}`: the game's win rule and where this faction stands in
  // it now, read from the game each time. `held` is the game's own count (a
  // control point the faction holds and its radio still reaches).
  // `seconds_left`, in whole seconds, is there while the game's victory timer
  // runs for the faction, and stands still while a point of it is being taken.
  // Never moves the revision.
  string VictoryJson()
  {
    SCR_GameModeCampaign campaign = SCR_GameModeCampaign.GetInstance();
    SCR_CampaignFaction faction = OwnFaction();
    ChimeraWorld world = GetGame().GetWorld();
    if (!campaign || !campaign.GetBaseManager() || !faction || !world) return "";
    array<SCR_CampaignMilitaryBaseComponent> bases = {};
    campaign.GetBaseManager().GetBases(bases);
    int total;
    foreach (SCR_CampaignMilitaryBaseComponent base : bases)
    {
      if (base && base.IsControlPoint()) total++;
    }
    string json = ",\"victory\":{\"needed\":" + campaign.GetControlPointTreshold().ToString() + ",\"total\":" + total.ToString()
      + ",\"hold_seconds\":" + StavkaWire.Number(campaign.GetVictoryTimer()) + ",\"held\":" + faction.GetControlPointsHeld().ToString();
    WorldTimestamp wins = faction.GetVictoryTimestamp();
    if (wins != 0)
    {
      WorldTimestamp from = world.GetServerTimestamp();
      if (faction.GetPauseByBlockTimestamp() != 0) from = faction.GetPauseByBlockTimestamp();
      json += ",\"seconds_left\":" + StavkaWire.Number(Math.Round(Math.Max(0, wins.DiffSeconds(from))));
    }
    return json + "}";
  }

  string ToJson()
  {
    array<string> optionJson = {};
    foreach (StavkaHqOption option : options) optionJson.Insert(OptionJson(option));
    string ended;
    if (!endedJson.IsEmpty()) ended = ",\"ended_tasks\":" + StavkaSnapshot.Join(endedJson);
    string facts;
    if (reportFacts)
    {
      facts = VictoryJson();
      StavkaHqProvider squads = Provider("seize");
      SCR_CampaignFaction faction = OwnFaction();
      if (squads && faction && !released && SquadsAccepted()) facts += squads.Facts(faction);
    }
    message = "{\"revision\":" + revision.ToString() + ",\"seat\":" + StavkaWire.Quote(seat) + ",\"options\":" + StavkaSnapshot.Join(optionJson)
      + ",\"tasks\":" + StavkaSnapshot.Join(taskJson) + ended + facts + "}";
    return message;
  }

  // `select_hq_task`: the Commander picks one option of a revision it saw.
  // Every condition is the game's, asked again now.
  void Select(StavkaCommand command)
  {
    Refresh();
    Print("[Stavka] HQ " + config.engineFaction + " select " + command.id + ": " + command.optionId + " at r" + command.hqRevision.ToString() + " (current r" + revision.ToString() + ", seat " + seat + ").", LogLevel.NORMAL);
    if (seat != "vacant") { registry.Result(command.id, "failed", "hq_seat_held_by_player"); return; }
    bool establishing = KindOf(command.optionId) == "establish";
    if (establishing && !ConstructionAccepted()) { registry.Result(command.id, "failed", "hq_construction_disabled"); return; }
    if (released || yielded || !granted) { registry.Result(command.id, "failed", "hq_option_unavailable"); return; }
    if (command.hqRevision != revision) { registry.Result(command.id, "failed", "hq_revision_stale"); return; }
    StavkaHqOption chosen;
    foreach (StavkaHqOption option : options)
    {
      if (option.id == command.optionId) { chosen = option; break; }
    }
    if (!chosen) { registry.Result(command.id, "failed", "hq_option_unavailable"); return; }
    SCR_CampaignFaction faction = OwnFaction();
    if (chosen.kind != "seize") { SelectProvided(command, chosen, faction); return; }
    SCR_CampaignMilitaryBaseComponent base = registry.bases.Get(chosen.targetId);
    string refusal = Refusal(base, faction);
    if (!refusal.IsEmpty()) { registry.Result(command.id, "failed", refusal); return; }
    SCR_CampaignFactionCommanderHandlerComponent handler = Handler();
    if (!handler) { registry.Result(command.id, "failed", "hq_native_refused"); return; }
    // A player commander's task on the base is taken over as it stands: its id,
    // its assignees and its place on the map stay.
    SCR_Task task = SeizeTask(base, faction);
    string taskId;
    string how = "taken over by";
    if (task) taskId = task.GetTaskID();
    else
    {
      // The vanilla AI commander's own call; the task id is the game's.
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = faction.GetFactionKey();
      handler.CreateSeizeTask(faction, base, -1);
      SCR_CampaignFactionCommanderHandlerComponent.s_sStavkaHqCreating = "";
      taskId = string.Format(SCR_CampaignFactionCommanderHandlerComponent.SEIZE_TASK_ID, faction.GetFactionKey(), base.GetCallsign());
      task = SCR_TaskSystem.GetTaskFromTaskID(taskId, false);
      how = "made by";
    }
    if (!Made(task, faction, base))
    {
      Print("[Stavka] HQ " + config.engineFaction + " select " + command.id + ": the game made no task for " + chosen.targetId + ".", LogLevel.WARNING);
      registry.Result(command.id, "failed", "hq_native_refused");
      return;
    }
    made.Set(taskId, "created");
    madeTargets.Set(taskId, chosen.targetId);
    Print("[Stavka] HQ " + config.engineFaction + " select " + command.id + ": native task " + taskId + " (Seize " + chosen.targetId + ") " + how + " the " + faction.GetFactionKey() + " AI commander seat; visible to the faction's players.", LogLevel.NORMAL);
    registry.Result(command.id, "completed", taskId);
    if (s_OnTaskMade) s_OnTaskMade.Invoke(faction.GetFactionKey(), taskId, base);
    Refresh();
  }

  // An option of a provider's kind: the provider makes and reads back the
  // game's task. Seat, grant, revision and listing were checked above.
  void SelectProvided(StavkaCommand command, StavkaHqOption chosen, SCR_CampaignFaction faction)
  {
    StavkaHqProvider provider = Provider(chosen.kind);
    if (!provider || !faction) { registry.Result(command.id, "failed", "hq_native_refused"); return; }
    // The backstop again, now: Select refreshed the tasks, and a select
    // earlier in the same reply made one.
    if (chosen.kind == "establish" && establishLive >= MAX_LIVE_ESTABLISH) { registry.Result(command.id, "failed", "hq_option_unavailable"); return; }
    string taskId;
    string refusal = provider.Select(faction, chosen.id, taskId);
    if (!refusal.IsEmpty() || taskId.IsEmpty())
    {
      if (refusal.IsEmpty() || !ProviderRefusal(refusal)) refusal = "hq_native_refused";
      Print("[Stavka] HQ " + config.engineFaction + " select " + command.id + ": " + chosen.id + " refused (" + refusal + ").", LogLevel.WARNING);
      registry.Result(command.id, "failed", refusal);
      return;
    }
    Print("[Stavka] HQ " + config.engineFaction + " select " + command.id + ": native task " + taskId + " (" + chosen.id + ") made by the " + faction.GetFactionKey() + " AI commander seat.", LogLevel.NORMAL);
    registry.Result(command.id, "completed", taskId);
    if (s_OnProvidedTaskMade) s_OnProvidedTaskMade.Invoke(faction.GetFactionKey(), chosen.kind, taskId);
    Refresh();
  }
}

// The game's AI commander fills a faction's bases with Seize tasks through
// CreateSeizeTask, from CheckSeizeTasks (every change of base owner, radio
// coverage, the faction's tasks switch or its commander). While Stavka holds
// the faction's AI seat that fill is paused for that faction only, and Stavka's
// own selection goes through the same call.
modded class SCR_CampaignFactionCommanderHandlerComponent
{
  // The factions whose AI seat Stavka holds: one, or US and USSR in dual mode.
  protected static ref array<string> s_aStavkaHqFactions;
  // The faction a Stavka selection is being made for right now, else empty:
  // only that faction's call passes the hold.
  static string s_sStavkaHqCreating;

  static bool StavkaHolds(string factionKey)
  {
    return s_aStavkaHqFactions && !factionKey.IsEmpty() && s_aStavkaHqFactions.Contains(factionKey);
  }

  static void StavkaHold(string factionKey)
  {
    if (!s_aStavkaHqFactions) s_aStavkaHqFactions = {};
    if (!s_aStavkaHqFactions.Contains(factionKey)) s_aStavkaHqFactions.Insert(factionKey);
  }

  static void StavkaUnhold(string factionKey)
  {
    if (s_aStavkaHqFactions) s_aStavkaHqFactions.RemoveItem(factionKey);
  }

  static void StavkaUnholdAll()
  {
    s_aStavkaHqFactions = null;
    s_sStavkaHqCreating = "";
  }

  override void CreateSeizeTask(notnull SCR_CampaignFaction faction, SCR_CampaignMilitaryBaseComponent targetBase, int playerid)
  {
    // Only the AI commander's fill comes here (CheckSeizeTasks, which itself
    // skips a faction a player commands); a player commander's tasks go
    // through SCR_CampaignFactionCommanderPlayerComponent and are never held.
    string key = faction.GetFactionKey();
    if (key != s_sStavkaHqCreating && StavkaHolds(key) && faction.IsAICommander()) return;
    StavkaHq seat = StavkaHq.ForFaction(key);
    bool lent = seat && seat.yielded && targetBase && !GetTaskOnBase(targetBase, faction, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    super.CreateSeizeTask(faction, targetBase, playerid);
    if (!lent) return;
    SCR_Task task = GetTaskOnBase(targetBase, faction, SCR_SeizeCampaignMilitaryBaseTaskEntity);
    if (task) seat.filled.Insert(task);
  }

  void StavkaCheckSeizeTasks(notnull SCR_CampaignFaction faction)
  {
    CheckSeizeTasks(faction, -1);
  }
}
