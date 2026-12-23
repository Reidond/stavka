// What every player's map may know about the native HQ seat: which factions'
// AI commander seat Stavka is acting in right now. The server spawns one
// StavkaHqSeat entity in HQ mode and sets a faction's bit only while the seat
// is held, a grant is live, it is not released and no player holds the role;
// replication carries it to every client, joiners included. Nothing here
// changes a role or a player's name. What the general wants is no property:
// it goes to the players of its side one by one (SendIntents), so no other
// machine ever holds it. What a seat's model wanted is a property, for every
// machine, and stays empty until the game has ended (SetAfterEnd).
class StavkaHqSeatComponentClass : ScriptComponentClass
{
}

class StavkaHqSeatComponent : ScriptComponent
{
  static const ResourceName PREFAB = "{5A7D3C9E1B2F4086}Prefabs/Stavka/StavkaHqSeat.et";

  // Bit i: the faction with index i in the FactionManager.
  [RplProp(onRplName: "OnControlChanged")]
  protected int m_iControlled;

  // For the end screen: one record for each seat whose Commander sent lines
  // with its answer to the game's result, "KEY|line|line|line", one record a
  // text line. Empty while the match runs.
  [RplProp(onRplName: "OnAfterEndChanged")]
  protected string m_sAfterEnd;

  protected static StavkaHqSeatComponent s_Instance;
  protected static ref ScriptInvoker s_OnChanged;
  protected static ref ScriptInvoker s_OnAfterEnd;

  // This machine's own player: what they have been told, and of which side.
  static const float NOTICE_SECONDS = 8;
  protected ref StavkaHqSeatNotice m_Notice;
  protected Faction m_NoticeFaction;

  static StavkaHqSeatComponent GetInstance()
  {
    return s_Instance;
  }

  static ScriptInvoker GetOnChanged()
  {
    if (!s_OnChanged) s_OnChanged = new ScriptInvoker();
    return s_OnChanged;
  }

  static ScriptInvoker GetOnAfterEnd()
  {
    if (!s_OnAfterEnd) s_OnAfterEnd = new ScriptInvoker();
    return s_OnAfterEnd;
  }

  // The server's entity, spawned once.
  static StavkaHqSeatComponent Spawn()
  {
    if (s_Instance) return s_Instance;
    Resource resource = Resource.Load(PREFAB);
    if (!resource || !resource.IsValid()) return null;
    IEntity entity = GetGame().SpawnEntityPrefab(resource, GetGame().GetWorld());
    if (!entity) return null;
    return StavkaHqSeatComponent.Cast(entity.FindComponent(StavkaHqSeatComponent));
  }

  static int Bit(Faction faction)
  {
    FactionManager factions = GetGame().GetFactionManager();
    if (!faction || !factions) return 0;
    int index = factions.GetFactionIndex(faction);
    if (index < 0 || index > 30) return 0;
    return 1 << index;
  }

  // On any machine: is Stavka acting in this faction's AI commander seat?
  static bool Controls(Faction faction)
  {
    int bit = Bit(faction);
    return s_Instance && bit != 0 && (s_Instance.m_iControlled & bit) != 0;
  }

  static StavkaHqHolder Holder(notnull SCR_Faction faction)
  {
    if (!faction.IsAICommander()) return StavkaHqHolder.PLAYER;
    if (Controls(faction)) return StavkaHqHolder.STAVKA;
    return StavkaHqHolder.GAME;
  }

  // Once a second on a machine with a player: tell them, in the game's own
  // popup, who commands their side. Read from what is replicated anyway, so
  // nothing is sent for it. Not before they are in the world: the popup would
  // wait for that, and be old by then.
  protected void TellPlayer()
  {
    SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!mode || !mode.IsRunning() || !faction || !SCR_PlayerController.GetLocalControlledEntity()) return;
    if (!m_Notice || m_NoticeFaction != faction)
    {
      m_Notice = new StavkaHqSeatNotice();
      m_NoticeFaction = faction;
    }
    string detail;
    string title = m_Notice.Next(Holder(faction), GetGame().GetWorld().GetWorldTime() * 0.001, detail);
    SCR_PopUpNotification popup = SCR_PopUpNotification.GetInstance();
    if (title.IsEmpty() || !popup) return;
    popup.PopupMsg(title, NOTICE_SECONDS, detail);
    Print("[Stavka] HQ notice to this player (" + faction.GetFactionKey() + "): " + title + ". " + detail, LogLevel.NORMAL);
  }

  // What the players of a side may read of what its general wants, or empty.
  static string IntentFor(Faction faction)
  {
    if (!faction) return "";
    StavkaHq hq = StavkaHq.ForFaction(faction.GetFactionKey());
    if (!hq) return "";
    return hq.PlayersIntent();
  }

  // The server, once a second: every player has the line of the side they are
  // on, or none. So somebody who joins or changes sides has the right one a
  // second later, and one message goes out when it changes.
  protected void SendIntents()
  {
    PlayerManager manager = GetGame().GetPlayerManager();
    array<int> players = {};
    manager.GetPlayers(players);
    foreach (int playerId : players)
    {
      PlayerController controller = manager.GetPlayerController(playerId);
      if (!controller) continue;
      SCR_CampaignFactionCommanderPlayerComponent player = SCR_CampaignFactionCommanderPlayerComponent.Cast(controller.FindComponent(SCR_CampaignFactionCommanderPlayerComponent));
      Faction side = SCR_FactionManager.SGetPlayerFaction(playerId);
      if (player) player.StavkaSendIntent(side, IntentFor(side));
    }
  }

  // Server only.
  void SetControl(Faction faction, bool control)
  {
    if (!Replication.IsServer()) return;
    int bit = Bit(faction);
    if (bit == 0) return;
    int next = m_iControlled & ~bit;
    if (control) next = next | bit;
    if (next == m_iControlled) return;
    m_iControlled = next;
    Replication.BumpMe();
    OnControlChanged();
  }

  protected void OnControlChanged()
  {
    if (s_OnChanged) s_OnChanged.Invoke();
  }

  // Server only, and only from a bridge whose game has ended (StavkaRuntime):
  // what the model in this faction's seat wanted, for every player. Once for a
  // seat; a second bridge of the same faction replaces it.
  bool SetAfterEnd(string factionKey, notnull array<string> lines)
  {
    if (!Replication.IsServer() || !StavkaWire.IsPlayersDebrief(lines)) return false;
    if (factionKey.IsEmpty() || factionKey.Contains("|") || factionKey.Contains("\n")) return false;
    array<ref StavkaAfterEnd> told = {};
    ReadAfterEnd(m_sAfterEnd, told);
    string next;
    foreach (StavkaAfterEnd seat : told)
    {
      if (seat.faction != factionKey) next += seat.Record() + "\n";
    }
    StavkaAfterEnd own = new StavkaAfterEnd();
    own.faction = factionKey;
    own.lines.Copy(lines);
    next += own.Record();
    if (next == m_sAfterEnd) return true;
    m_sAfterEnd = next;
    Replication.BumpMe();
    OnAfterEndChanged();
    return true;
  }

  protected void OnAfterEndChanged()
  {
    if (s_OnAfterEnd) s_OnAfterEnd.Invoke();
  }

  // The records of a replicated text that hold: a faction of this world and one
  // to three plain lines, the wire's own check again. Any other is left out, so
  // a screen shows no text this addon would not have taken from the Commander.
  static void ReadAfterEnd(string text, notnull array<ref StavkaAfterEnd> seats)
  {
    seats.Clear();
    FactionManager factions = GetGame().GetFactionManager();
    if (!factions) return;
    array<string> records = {};
    text.Split("\n", records, true);
    foreach (string record : records)
    {
      array<string> parts = {};
      record.Split("|", parts, false);
      if (parts.Count() < 2 || !factions.GetFactionByKey(parts[0])) continue;
      StavkaAfterEnd seat = new StavkaAfterEnd();
      seat.faction = parts[0];
      for (int i = 1; i < parts.Count(); i++) seat.lines.Insert(parts[i]);
      if (StavkaWire.IsPlayersDebrief(seat.lines)) seats.Insert(seat);
    }
  }

  // On any machine: what may be read now that the game has ended, a seat each.
  static void AfterEnd(notnull array<ref StavkaAfterEnd> seats)
  {
    seats.Clear();
    if (s_Instance) ReadAfterEnd(s_Instance.m_sAfterEnd, seats);
  }

  override void OnPostInit(IEntity owner)
  {
    super.OnPostInit(owner);
    s_Instance = this;
    OnControlChanged();
    OnAfterEndChanged();
    if (Replication.IsServer()) GetGame().GetCallqueue().CallLater(SendIntents, 1000, true);
    if (!System.IsConsoleApp()) GetGame().GetCallqueue().CallLater(TellPlayer, 1000, true);
  }

  override void OnDelete(IEntity owner)
  {
    GetGame().GetCallqueue().Remove(SendIntents);
    GetGame().GetCallqueue().Remove(TellPlayer);
    if (s_Instance == this)
    {
      s_Instance = null;
      OnControlChanged();
      OnAfterEndChanged();
    }
    super.OnDelete(owner);
  }
}

// What one seat's model wanted, for the end screen: its faction's key and one
// to three plain lines.
class StavkaAfterEnd
{
  string faction;
  ref array<string> lines = {};

  string Record()
  {
    string record = faction;
    foreach (string line : lines) record += "|" + line;
    return record;
  }
}

// Who acts in a side's commander seat, as every machine can tell.
enum StavkaHqHolder
{
  GAME,
  STAVKA,
  PLAYER
}

// What one player is told about who commands their side, and when. Only a
// holder that stays is told, so a seat that changes hands twice in half a
// minute says nothing; and no more than one notice in QUIET_SECONDS, except
// that a player has taken the seat from Stavka. What is between the game's AI
// and a player is the game's to say.
class StavkaHqSeatNotice
{
  static const float SETTLE_SECONDS = 30;
  static const float PLAYER_SETTLE_SECONDS = 5;
  static const float QUIET_SECONDS = 180;

  protected StavkaHqHolder m_eSeen = StavkaHqHolder.GAME;
  protected float m_fSince;
  protected StavkaHqHolder m_eTold = StavkaHqHolder.GAME;
  protected float m_fQuietUntil;
  protected bool m_bStavkaTold;

  // Asked about once a second. The notice to show now with its second line, or
  // empty.
  string Next(StavkaHqHolder holder, float now, out string detail)
  {
    detail = "";
    if (holder != m_eSeen)
    {
      m_eSeen = holder;
      m_fSince = now;
    }
    if (holder == m_eTold) return "";
    if (holder == StavkaHqHolder.PLAYER)
    {
      if (now - m_fSince < PLAYER_SETTLE_SECONDS) return "";
    }
    else if (now - m_fSince < SETTLE_SECONDS || now < m_fQuietUntil) return "";
    bool stavkaLeft = m_eTold == StavkaHqHolder.STAVKA;
    m_eTold = holder;
    if (holder != StavkaHqHolder.STAVKA && !stavkaLeft) return "";
    m_fQuietUntil = now + QUIET_SECONDS;
    if (holder == StavkaHqHolder.PLAYER)
    {
      detail = "It gives no orders while a player commands your side.";
      return "Stavka's AI has handed over command";
    }
    if (holder == StavkaHqHolder.GAME)
    {
      detail = "Stavka's AI gives no orders until it is back.";
      return "The game's AI commands your side for now";
    }
    detail = "A language model chooses your side's new objectives.";
    if (m_bStavkaTold) return "Stavka's AI commands your side again";
    m_bStavkaTold = true;
    return "Stavka's AI commands your side";
  }
}

// One player's own line of what their side's general wants: on the server what
// was last sent to them, on their machine what came. The message goes to the
// player's own machine only (RplRcver.Owner).
modded class SCR_CampaignFactionCommanderPlayerComponent
{
  protected string m_sStavkaIntent;
  protected string m_sStavkaIntentSide;

  // Server only.
  void StavkaSendIntent(Faction side, string line)
  {
    if (line.IsEmpty() && m_sStavkaIntent.IsEmpty()) return;
    string key;
    if (side) key = side.GetFactionKey();
    if (line == m_sStavkaIntent && key == m_sStavkaIntentSide) return;
    m_sStavkaIntent = line;
    m_sStavkaIntentSide = key;
    Rpc(StavkaRpcDo_Intent, key, line);
  }

  [RplRpc(RplChannel.Reliable, RplRcver.Owner)]
  protected void StavkaRpcDo_Intent(string side, string line)
  {
    if (!StavkaWire.IsPlayersLine(line)) line = "";
    m_sStavkaIntent = line;
    m_sStavkaIntentSide = side;
    Print("[Stavka] HQ intent for this player (" + side + "): " + line, LogLevel.NORMAL);
    StavkaHqSeatComponent.GetOnChanged().Invoke();
  }

  // Empty for a side the line was not sent for.
  string StavkaIntent(notnull Faction side)
  {
    if (side.GetFactionKey() != m_sStavkaIntentSide) return "";
    return m_sStavkaIntent;
  }
}

// The faction map's commander header says "AI (Stavka)" while Stavka acts in
// the AI seat of the local player's faction, and under it what its general
// wants. A player commander's name, a vacant seat Stavka does not hold, and
// every other map are left as the game draws them.
modded class SCR_CampaignMapInfoDisplay
{
  override bool DisplayStartDrawInit(IEntity owner)
  {
    bool result = super.DisplayStartDrawInit(owner);
    StavkaHqSeatComponent.GetOnChanged().Insert(StavkaOnSeatChanged);
    return result;
  }

  override void DisplayStopDraw(IEntity owner)
  {
    StavkaHqSeatComponent.GetOnChanged().Remove(StavkaOnSeatChanged);
    super.DisplayStopDraw(owner);
  }

  protected void StavkaOnSeatChanged()
  {
    if (!m_wRoot || !m_bInitDone || !m_Campaign) return;
    UpdateHUDValues();
  }

  // In the header's own frame (UI/layouts/Campaign/CampaignMenuScoreUI.layout),
  // under the commander's name: 50 for the score and 32 for the name, and 70
  // more while the countdown to the end runs between them.
  protected static const float STAVKA_INTENT_TOP = 84;
  protected static const float STAVKA_COUNTDOWN = 70;
  protected static const float STAVKA_HEADER_HEIGHT = 260;
  protected static const float STAVKA_INTENT_WIDTH = 340;
  protected static const ResourceName STAVKA_INTENT_FONT = "{3E7733BAC8C831F6}UI/Fonts/RobotoCondensed/RobotoCondensed_Regular.fnt";
  protected Widget m_wStavkaIntentBox;
  protected TextWidget m_wStavkaIntent;

  // A plain text widget that looks up no string table, so the line is shown as
  // it is written.
  protected bool StavkaMakeIntent()
  {
    if (m_wStavkaIntent) return true;
    Widget header = m_wRoot.FindAnyWidget("Overlay0");
    WorkspaceWidget workspace = GetGame().GetWorkspace();
    if (!header || !workspace) return false;
    FrameSlot.SetSizeY(header, STAVKA_HEADER_HEIGHT);
    WidgetFlags flags = WidgetFlags.VISIBLE | WidgetFlags.IGNORE_CURSOR | WidgetFlags.NOFOCUS;
    SizeLayoutWidget box = SizeLayoutWidget.Cast(workspace.CreateWidget(WidgetType.SizeLayoutWidgetTypeID, flags, Color.White, 0, header));
    if (!box) return false;
    box.EnableWidthOverride(true);
    box.SetWidthOverride(STAVKA_INTENT_WIDTH);
    OverlaySlot.SetHorizontalAlign(box, LayoutHorizontalAlign.Right);
    OverlaySlot.SetVerticalAlign(box, LayoutVerticalAlign.Top);
    m_wStavkaIntentBox = box;
    m_wStavkaIntent = TextWidget.Cast(workspace.CreateWidget(WidgetType.TextWidgetTypeID, flags | WidgetFlags.BLEND | WidgetFlags.RALIGN | WidgetFlags.WRAP_TEXT | WidgetFlags.NO_LOCALIZATION, Color.White, 0, box));
    if (!m_wStavkaIntent) return false;
    m_wStavkaIntent.SetFont(STAVKA_INTENT_FONT);
    m_wStavkaIntent.SetExactFontSize(15);
    m_wStavkaIntent.SetTextWrapping(true);
    m_wStavkaIntent.SetShadow(5);
    return true;
  }

  protected void StavkaDrawIntent(string line)
  {
    if (line.IsEmpty())
    {
      if (m_wStavkaIntentBox) m_wStavkaIntentBox.SetVisible(false);
      return;
    }
    if (!StavkaMakeIntent()) return;
    float top = STAVKA_INTENT_TOP;
    if (m_wCountdownOverlay && m_wCountdownOverlay.IsVisible()) top += STAVKA_COUNTDOWN;
    OverlaySlot.SetPadding(m_wStavkaIntentBox, 0, top, 8, 0);
    m_wStavkaIntent.SetText(line);
    m_wStavkaIntentBox.SetVisible(true);
  }

  override void UpdateHUDValues()
  {
    super.UpdateHUDValues();
    StavkaDrawIntent("");
    if (!m_wCommanderNameWrapper || !m_wCommanderName || !m_wCommanderNameWrapper.IsVisible()) return;
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!faction || !faction.IsAICommander() || !StavkaHqSeatComponent.Controls(faction)) return;
    SCR_CampaignFactionCommanderPlayerComponent player = SCR_CampaignFactionCommanderPlayerComponent.GetLocalCampaignCommanderComponent();
    if (player) StavkaDrawIntent(player.StavkaIntent(faction));
    m_wCommanderName.SetTextFormat(CURRENT_COMMANDER_PLAYER_TEXT, WidgetManager.Translate(CURRENT_COMMANDER_AI_TEXT) + " (Stavka)");
  }
}
