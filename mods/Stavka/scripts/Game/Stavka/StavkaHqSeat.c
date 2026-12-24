// What every player's map may know about the native HQ seat: which factions'
// AI commander seat Stavka is acting in right now. The server sets a faction's
// bit only while the seat is held, a grant is live, it is not released and no
// player holds the role; replication carries it to every client, joiners
// included. Nothing here changes a role or a player's name. What the general
// wants is no property: it goes to the players of its side one by one
// (StavkaSendIntents), so no other machine ever holds it. What a seat's model
// wanted is a property, for every machine, and stays empty until the game has
// ended (StavkaSetAfterEnd).
//
// The bits stand on the game mode's own component, beside the game's commander
// ids. An entity of the addon's own does not work: replication refuses one whose
// prefab is not in a resourceDatabase.rdb, and an addon loaded as loose files
// has none. The server then has the entity, and no client gets it.
modded class SCR_CampaignFactionCommanderHandlerComponent
{
  // Bit i: the faction with index i in the FactionManager.
  [RplProp(onRplName: "StavkaOnControlChanged")]
  protected int m_iStavkaControlled;
  // Direct squads (Arland), where Stavka holds no seat: whose AI squads it gives
  // their orders, and for which of these sides a language model decides now.
  [RplProp()]
  protected int m_iStavkaSquads;
  [RplProp()]
  protected int m_iStavkaSquadsModel;

  // For the end screen: one record for each seat whose Commander sent lines
  // with its answer to the game's result, "KEY|line|line|line", one record a
  // text line. Empty while the match runs.
  [RplProp(onRplName: "StavkaOnAfterEndChanged")]
  protected string m_sStavkaAfterEnd;

  // This machine's own player: what they have been told, and of which side.
  protected static const float STAVKA_NOTICE_SECONDS = 8;
  protected ref StavkaHqSeatNotice m_StavkaNotice;
  protected Faction m_StavkaNoticeFaction;
  // The character this player had when last looked at.
  protected IEntity m_StavkaBody;

  protected int StavkaBit(Faction faction)
  {
    FactionManager factions = GetGame().GetFactionManager();
    if (!faction || !factions) return 0;
    int index = factions.GetFactionIndex(faction);
    if (index < 0 || index > 30) return 0;
    return 1 << index;
  }

  bool StavkaControls(Faction faction)
  {
    return (m_iStavkaControlled & StavkaBit(faction)) != 0;
  }

  // Is Stavka acting in the seat of a side this one fights, or giving its
  // squads their orders?
  bool StavkaControlsEnemyOf(notnull Faction faction)
  {
    return ((m_iStavkaControlled | m_iStavkaSquads) & ~StavkaBit(faction)) != 0;
  }

  // Who gives a side's AI squads their orders where Stavka holds no seat: GAME
  // when nobody does.
  StavkaHqHolder StavkaSquadsHolder(Faction faction)
  {
    int bit = StavkaBit(faction);
    if ((m_iStavkaSquads & bit) == 0) return StavkaHqHolder.GAME;
    if ((m_iStavkaSquadsModel & bit) == 0) return StavkaHqHolder.SQUADS_RULES;
    return StavkaHqHolder.SQUADS_MODEL;
  }

  // Server only.
  void StavkaSetSquads(Faction faction, bool ordered, bool model)
  {
    if (!Replication.IsServer()) return;
    int bit = StavkaBit(faction);
    int squads = m_iStavkaSquads & ~bit;
    int models = m_iStavkaSquadsModel & ~bit;
    if (ordered) squads = squads | bit;
    if (ordered && model) models = models | bit;
    if (squads == m_iStavkaSquads && models == m_iStavkaSquadsModel) return;
    m_iStavkaSquads = squads;
    m_iStavkaSquadsModel = models;
    Replication.BumpMe();
  }

  // Server only.
  void StavkaSetControl(Faction faction, bool control)
  {
    if (!Replication.IsServer()) return;
    int bit = StavkaBit(faction);
    int next = m_iStavkaControlled & ~bit;
    if (control) next = next | bit;
    if (next == m_iStavkaControlled) return;
    m_iStavkaControlled = next;
    Replication.BumpMe();
    StavkaOnControlChanged();
  }

  protected void StavkaOnControlChanged()
  {
    StavkaHqSeatView.GetOnChanged().Invoke();
  }

  // Server only, and only from a bridge whose game has ended (StavkaRuntime):
  // what the model in this faction's seat wanted, for every player. Once for a
  // seat; a second bridge of the same faction replaces it.
  bool StavkaSetAfterEnd(string factionKey, notnull array<string> lines)
  {
    if (!Replication.IsServer() || !StavkaWire.IsPlayersDebrief(lines)) return false;
    if (factionKey.IsEmpty() || factionKey.Contains("|") || factionKey.Contains("\n")) return false;
    array<ref StavkaAfterEnd> told = {};
    StavkaHqSeatView.ReadAfterEnd(m_sStavkaAfterEnd, told);
    string next;
    foreach (StavkaAfterEnd seat : told)
    {
      if (seat.faction != factionKey) next += seat.Record() + "\n";
    }
    StavkaAfterEnd own = new StavkaAfterEnd();
    own.faction = factionKey;
    own.lines.Copy(lines);
    next += own.Record();
    if (next == m_sStavkaAfterEnd) return true;
    m_sStavkaAfterEnd = next;
    Replication.BumpMe();
    StavkaOnAfterEndChanged();
    return true;
  }

  protected void StavkaOnAfterEndChanged()
  {
    StavkaHqSeatView.GetOnAfterEnd().Invoke();
  }

  // The replicated text as it stands on this machine.
  string StavkaAfterEndText()
  {
    return m_sStavkaAfterEnd;
  }

  // Once a second on a machine with a player: tell them, in the game's own
  // popup, who commands their side and the enemy's, and at a spawn what their
  // general wants. Read from what their machine has anyway, so nothing is sent
  // for it. Not before they are in the world: the popup would wait for that,
  // and be old by then.
  protected void StavkaTellPlayer()
  {
    SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!mode || !mode.IsRunning() || !faction || !SCR_PlayerController.GetLocalControlledEntity()) return;
    if (!m_StavkaNotice || m_StavkaNoticeFaction != faction)
    {
      m_StavkaNotice = new StavkaHqSeatNotice(faction.GetFactionKey());
      m_StavkaNoticeFaction = faction;
    }
    IEntity body = SCR_PlayerController.GetLocalMainEntity();
    bool spawned = body && body != m_StavkaBody;
    if (body) m_StavkaBody = body;
    string plan;
    SCR_CampaignFactionCommanderPlayerComponent player = SCR_CampaignFactionCommanderPlayerComponent.GetLocalCampaignCommanderComponent();
    if (player) plan = player.StavkaIntent(faction);
    string detail;
    string title = m_StavkaNotice.Next(StavkaHqSeatView.Holder(faction), GetGame().GetWorld().GetWorldTime() * 0.001, detail, plan, spawned, StavkaControlsEnemyOf(faction), m_iStavkaSquads != 0);
    SCR_PopUpNotification popup = SCR_PopUpNotification.GetInstance();
    if (title.IsEmpty() || !popup) return;
    popup.PopupMsg(title, STAVKA_NOTICE_SECONDS, detail);
    Print("[Stavka] HQ notice to this player (" + faction.GetFactionKey() + "): " + title + ". " + detail, LogLevel.NORMAL);
  }

  // The server, once a second: every player has the line of the side they are
  // on, or none. So somebody who joins or changes sides has the right one a
  // second later, and one message goes out when it changes.
  protected void StavkaSendIntents()
  {
    PlayerManager manager = GetGame().GetPlayerManager();
    array<int> players = {};
    manager.GetPlayers(players);
    // Put together once for each side, however many players it has.
    map<string, string> reports = new map<string, string>();
    foreach (int playerId : players)
    {
      PlayerController controller = manager.GetPlayerController(playerId);
      if (!controller) continue;
      SCR_CampaignFactionCommanderPlayerComponent player = SCR_CampaignFactionCommanderPlayerComponent.Cast(controller.FindComponent(SCR_CampaignFactionCommanderPlayerComponent));
      Faction side = SCR_FactionManager.SGetPlayerFaction(playerId);
      if (!player) continue;
      string key;
      if (side) key = side.GetFactionKey();
      if (!reports.Contains(key)) reports.Set(key, StavkaHqSeatView.ReportFor(side));
      player.StavkaSendIntent(side, StavkaHqSeatView.IntentFor(side), reports.Get(key));
    }
  }

  override void EOnInit(IEntity owner)
  {
    super.EOnInit(owner);
    if (Replication.IsServer()) GetGame().GetCallqueue().CallLater(StavkaSendIntents, 1000, true);
    if (!System.IsConsoleApp()) GetGame().GetCallqueue().CallLater(StavkaTellPlayer, 1000, true);
  }

  override void OnDelete(IEntity owner)
  {
    GetGame().GetCallqueue().Remove(StavkaSendIntents);
    GetGame().GetCallqueue().Remove(StavkaTellPlayer);
    super.OnDelete(owner);
  }
}

// The seat as any machine can ask about it.
class StavkaHqSeatView
{
  protected static ref ScriptInvoker s_OnChanged;
  protected static ref ScriptInvoker s_OnAfterEnd;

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
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    if (handler) ReadAfterEnd(handler.StavkaAfterEndText(), seats);
  }

  // Is Stavka acting in this faction's AI commander seat?
  static bool Controls(Faction faction)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    return handler && handler.StavkaControls(faction);
  }

  static StavkaHqHolder Holder(notnull SCR_Faction faction)
  {
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    if (handler && handler.StavkaSquadsHolder(faction) != StavkaHqHolder.GAME) return handler.StavkaSquadsHolder(faction);
    if (!faction.IsAICommander()) return StavkaHqHolder.PLAYER;
    if (Controls(faction)) return StavkaHqHolder.STAVKA;
    return StavkaHqHolder.GAME;
  }

  // What the players of a side may read of what its general wants, or empty.
  // Known to the server alone.
  static string IntentFor(Faction faction)
  {
    if (!faction) return "";
    StavkaHq hq = StavkaHq.ForFaction(faction.GetFactionKey());
    if (!hq) return "";
    return hq.PlayersIntent();
  }

  // What they may read of what its AI does, or empty. Known to the server alone.
  static string ReportFor(Faction faction)
  {
    if (!faction) return "";
    return StavkaHqReport.For(faction.GetFactionKey());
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

// Who acts in a side's commander seat, as every machine can tell; or, where
// Stavka holds no seat, what gives the side's AI squads their orders.
enum StavkaHqHolder
{
  GAME,
  STAVKA,
  PLAYER,
  SQUADS_RULES,
  SQUADS_MODEL
}

// What one player is told, and when: who commands their side; at a spawn what
// their general wants now; and once that Stavka commands the enemy, never what
// it wants there. Only a holder that stays is told, so a seat that changes
// hands twice in half a minute says nothing; and no more than one notice in
// QUIET_SECONDS, except that a player has taken the seat from Stavka. What is
// between the game's AI and a player is the game's to say.
//
// No more than PER_HOUR an hour come without the player's own doing. One that
// is due then waits, and is dropped if it is no longer true. A spawn is the
// player's own doing; the same plan is not told twice.
class StavkaHqSeatNotice
{
  static const float SETTLE_SECONDS = 30;
  static const float PLAYER_SETTLE_SECONDS = 5;
  static const float QUIET_SECONDS = 180;
  static const int PER_HOUR = 3;
  static const float HOUR_SECONDS = 3600;

  protected StavkaHqHolder m_eSeen = StavkaHqHolder.GAME;
  protected float m_fSince;
  protected StavkaHqHolder m_eTold = StavkaHqHolder.GAME;
  protected float m_fQuietUntil;
  protected bool m_bStavkaTold;
  // When each notice of the last hour came that no spawn brought.
  protected ref array<float> m_aTold = {};
  protected string m_sPlanTold;
  // Since when Stavka commands the enemy; -1 while it does not.
  protected float m_fEnemySince = -1;
  protected bool m_bEnemyTold;
  // The side as the game writes it, for what is said of its squads.
  protected string m_sSide;

  void StavkaHqSeatNotice(string side = "")
  {
    m_sSide = side;
  }

  // Asked about once a second. The notice to show now with its second line, or
  // empty. `plan` is what the player may read of their general's, `spawned`
  // that they came into the world since the last time, `squads` that Stavka
  // orders squads directly and holds no seat.
  string Next(StavkaHqHolder holder, float now, out string detail, string plan = "", bool spawned = false, bool enemy = false, bool squads = false)
  {
    detail = "";
    if (holder != m_eSeen)
    {
      m_eSeen = holder;
      m_fSince = now;
    }
    if (!enemy) m_fEnemySince = -1;
    else if (m_fEnemySince < 0) m_fEnemySince = now;
    while (!m_aTold.IsEmpty() && now - m_aTold[0] >= HOUR_SECONDS) m_aTold.RemoveOrdered(0);
    bool mayTell = m_aTold.Count() < PER_HOUR;
    string title;
    if (mayTell) title = Seat(holder, now, plan, detail);
    if (title.IsEmpty() && now >= m_fQuietUntil)
    {
      if (spawned && holder == StavkaHqHolder.STAVKA && m_eTold == holder && !plan.IsEmpty() && plan != m_sPlanTold)
      {
        m_fQuietUntil = now + QUIET_SECONDS;
        m_sPlanTold = plan;
        detail = plan;
        return "The AI commander's plan";
      }
      if (mayTell && !m_bEnemyTold && enemy && now - m_fEnemySince >= SETTLE_SECONDS)
      {
        m_bEnemyTold = true;
        title = "Stavka's AI commands the enemy side";
        if (squads)
        {
          title = "Stavka commands the enemy's AI squads";
          detail = "A language model decides, or simple rules while it is off.";
        }
      }
    }
    if (title.IsEmpty()) return "";
    m_fQuietUntil = now + QUIET_SECONDS;
    m_aTold.Insert(now);
    return title;
  }

  // Who commands the player's side, if that is to be told now.
  protected string Seat(StavkaHqHolder holder, float now, string plan, out string detail)
  {
    if (holder == m_eTold) return "";
    if (holder == StavkaHqHolder.PLAYER)
    {
      if (now - m_fSince < PLAYER_SETTLE_SECONDS) return "";
    }
    else if (now - m_fSince < SETTLE_SECONDS || now < m_fQuietUntil) return "";
    bool stavkaLeft = m_eTold == StavkaHqHolder.STAVKA;
    StavkaHqHolder before = m_eTold;
    m_eTold = holder;
    if (OfSquads(before) || OfSquads(holder)) return SquadsTold(before, holder, detail);
    if (holder != StavkaHqHolder.STAVKA && !stavkaLeft) return "";
    if (holder == StavkaHqHolder.PLAYER)
    {
      detail = "It returns if the commander steps down or is relieved by vote (player list).";
      return "Stavka's AI has handed over command";
    }
    if (holder == StavkaHqHolder.GAME)
    {
      detail = "Stavka's AI gives no orders until it is back.";
      return "The game's AI commands your side for now";
    }
    detail = "Its plan is on the map, under the commander's name.";
    if (!plan.IsEmpty())
    {
      detail = plan;
      m_sPlanTold = plan;
    }
    if (m_bStavkaTold) return "Stavka's AI commands your side again";
    m_bStavkaTold = true;
    return "Stavka's AI commands your side";
  }

  protected static bool OfSquads(StavkaHqHolder holder)
  {
    return holder == StavkaHqHolder.SQUADS_RULES || holder == StavkaHqHolder.SQUADS_MODEL;
  }

  // Direct squads: what gives them their orders now, in place of `before`.
  protected string SquadsTold(StavkaHqHolder before, StavkaHqHolder holder, out string detail)
  {
    if (!OfSquads(holder))
    {
      detail = m_sSide + " AI squads get no new orders.";
      return "Stavka has stopped commanding";
    }
    if (holder == StavkaHqHolder.SQUADS_RULES)
    {
      detail = "Simple rules give the orders, not a language model. You get none.";
      if (before != StavkaHqHolder.SQUADS_MODEL) return "Stavka commands " + m_sSide + " squads";
      detail = "Simple rules give " + m_sSide + " squads their orders now.";
      return "Stavka's AI has stopped commanding";
    }
    detail = "A language model gives the game's AI soldiers their orders. You get none.";
    if (m_bStavkaTold) return "Stavka's AI commands " + m_sSide + " squads again";
    m_bStavkaTold = true;
    return "Stavka's AI commands " + m_sSide + " squads";
  }
}

// One player's own lines of what their side's general wants and its AI does: on
// the server what was last sent to them, on their machine what came. The message
// goes to the player's own machine only (RplRcver.Owner).
modded class SCR_CampaignFactionCommanderPlayerComponent
{
  protected string m_sStavkaIntent;
  protected string m_sStavkaReport;
  protected string m_sStavkaIntentSide;

  // Server only.
  void StavkaSendIntent(Faction side, string line, string report)
  {
    if (line.IsEmpty() && m_sStavkaIntent.IsEmpty() && report.IsEmpty() && m_sStavkaReport.IsEmpty()) return;
    string key;
    if (side) key = side.GetFactionKey();
    if (line == m_sStavkaIntent && report == m_sStavkaReport && key == m_sStavkaIntentSide) return;
    m_sStavkaIntent = line;
    m_sStavkaReport = report;
    m_sStavkaIntentSide = key;
    Rpc(StavkaRpcDo_Intent, key, line, report);
  }

  [RplRpc(RplChannel.Reliable, RplRcver.Owner)]
  protected void StavkaRpcDo_Intent(string side, string line, string report)
  {
    if (!StavkaWire.IsPlayersLine(line)) line = "";
    if (line != m_sStavkaIntent || side != m_sStavkaIntentSide) Print("[Stavka] HQ intent for this player (" + side + "): " + line, LogLevel.NORMAL);
    if (report != m_sStavkaReport || side != m_sStavkaIntentSide) Print("[Stavka] HQ report for this player (" + side + "): " + report, LogLevel.NORMAL);
    m_sStavkaIntent = line;
    m_sStavkaReport = report;
    m_sStavkaIntentSide = side;
    StavkaHqSeatView.GetOnChanged().Invoke();
  }

  // Empty for a side the line was not sent for.
  string StavkaIntent(notnull Faction side)
  {
    if (side.GetFactionKey() != m_sStavkaIntentSide) return "";
    return m_sStavkaIntent;
  }

  string StavkaReport(notnull Faction side)
  {
    if (side.GetFactionKey() != m_sStavkaIntentSide) return "";
    return m_sStavkaReport;
  }
}

// The faction map's commander header says "AI (Stavka)" while Stavka acts in
// the AI seat of the local player's faction, and under it what its general
// wants and what its AI does. A player commander's name, a vacant seat Stavka
// does not hold, and every other map are left as the game draws them.
modded class SCR_CampaignMapInfoDisplay
{
  override bool DisplayStartDrawInit(IEntity owner)
  {
    bool result = super.DisplayStartDrawInit(owner);
    StavkaHqSeatView.GetOnChanged().Insert(StavkaOnSeatChanged);
    return result;
  }

  override void DisplayStopDraw(IEntity owner)
  {
    StavkaHqSeatView.GetOnChanged().Remove(StavkaOnSeatChanged);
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
  protected static const float STAVKA_HEADER_HEIGHT = 600;
  protected static const float STAVKA_INTENT_WIDTH = 356;
  protected static const float STAVKA_INTENT_SIDES = 8;
  protected static const float STAVKA_INTENT_ENDS = 4;
  // How dark the map is made behind the words: snow and bare rock are as white
  // as they are.
  protected static const float STAVKA_INTENT_SHADE = 0.4;
  protected static const ResourceName STAVKA_INTENT_FONT = "{EABA4FE9D014CCEF}UI/Fonts/RobotoCondensed/RobotoCondensed_Bold.fnt";
  protected Widget m_wStavkaIntentBox;
  protected TextWidget m_wStavkaIntent;
  // The game's own messages (an objective made or cancelled, a base lost) begin
  // at the same height, for ten seconds each and up to six at a time.
  protected Widget m_wStavkaMessages;
  protected float m_fStavkaIntentTop = -1;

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
    m_fStavkaIntentTop = -1;
    Widget layers = workspace.CreateWidget(WidgetType.OverlayWidgetTypeID, flags, Color.White, 0, box);
    if (!layers) return false;
    SizeLayoutSlot.SetHorizontalAlign(layers, LayoutHorizontalAlign.Stretch);
    ImageWidget shade = ImageWidget.Cast(workspace.CreateWidget(WidgetType.ImageWidgetTypeID, flags | WidgetFlags.BLEND | WidgetFlags.STRETCH, new Color(0, 0, 0, STAVKA_INTENT_SHADE), 0, layers));
    if (!shade) return false;
    // Its own size would be 64, more than one line of words.
    shade.SetSize(1, 1);
    OverlaySlot.SetHorizontalAlign(shade, LayoutHorizontalAlign.Stretch);
    OverlaySlot.SetVerticalAlign(shade, LayoutVerticalAlign.Stretch);
    m_wStavkaIntent = TextWidget.Cast(workspace.CreateWidget(WidgetType.TextWidgetTypeID, flags | WidgetFlags.BLEND | WidgetFlags.WRAP_TEXT | WidgetFlags.NO_LOCALIZATION, Color.White, 0, layers));
    if (!m_wStavkaIntent) return false;
    OverlaySlot.SetHorizontalAlign(m_wStavkaIntent, LayoutHorizontalAlign.Stretch);
    OverlaySlot.SetPadding(m_wStavkaIntent, STAVKA_INTENT_SIDES, STAVKA_INTENT_ENDS, STAVKA_INTENT_SIDES, STAVKA_INTENT_ENDS);
    // A new text widget is centred, and while it is, RALIGN does nothing.
    m_wStavkaIntent.ClearFlags(WidgetFlags.CENTER | WidgetFlags.VCENTER);
    m_wStavkaIntent.SetFlags(WidgetFlags.RALIGN);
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
    m_wStavkaIntent.SetText(line);
    m_wStavkaIntentBox.SetVisible(true);
    StavkaPlaceIntent();
  }

  // Under the commander's name, and under the game's messages while there are any.
  protected void StavkaPlaceIntent()
  {
    if (!m_wStavkaIntentBox || !m_wStavkaIntentBox.IsVisible()) return;
    float top = STAVKA_INTENT_TOP;
    if (m_wCountdownOverlay && m_wCountdownOverlay.IsVisible()) top += STAVKA_COUNTDOWN;
    top = Math.Max(top, StavkaMessagesEnd());
    if (top == m_fStavkaIntentTop) return;
    m_fStavkaIntentTop = top;
    OverlaySlot.SetPadding(m_wStavkaIntentBox, 0, top, 8, 0);
  }

  // How far below the header's top the last of the game's messages ends, or 0.
  protected float StavkaMessagesEnd()
  {
    if (!m_wStavkaMessages)
    {
      SCR_HUDManagerComponent hud = GetGame().GetHUDManager();
      if (!hud) return 0;
      SCR_InfoDisplay log = hud.FindInfoDisplay(SCR_NotificationsLogDisplay);
      if (!log || !log.GetRootWidget()) return 0;
      m_wStavkaMessages = log.GetRootWidget().FindAnyWidget("VerticalLayout0");
    }
    Widget header = m_wRoot.FindAnyWidget("Overlay0");
    if (!m_wStavkaMessages || !header || !m_wStavkaMessages.IsVisibleInHierarchy()) return 0;
    float width, height, x, y, headerY;
    m_wStavkaMessages.GetScreenSize(width, height);
    if (height < 1) return 0;
    m_wStavkaMessages.GetScreenPos(x, y);
    header.GetScreenPos(x, headerY);
    return GetGame().GetWorkspace().DPIUnscale(y + height - headerY);
  }

  // The game redraws the header only when the match changes; its messages come
  // and go between.
  override void DisplayUpdate(IEntity owner, float timeSlice)
  {
    super.DisplayUpdate(owner, timeSlice);
    StavkaPlaceIntent();
  }

  override void UpdateHUDValues()
  {
    super.UpdateHUDValues();
    StavkaDrawIntent("");
    if (!m_wCommanderNameWrapper || !m_wCommanderName || !m_wCommanderNameWrapper.IsVisible()) return;
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!faction || !faction.IsAICommander() || !StavkaHqSeatView.Controls(faction)) return;
    SCR_CampaignFactionCommanderPlayerComponent player = SCR_CampaignFactionCommanderPlayerComponent.GetLocalCampaignCommanderComponent();
    if (player)
    {
      string lines = player.StavkaIntent(faction);
      string report = player.StavkaReport(faction);
      if (!lines.IsEmpty() && !report.IsEmpty()) lines += "\n\n";
      StavkaDrawIntent(lines + report);
    }
    m_wCommanderName.SetTextFormat(CURRENT_COMMANDER_PLAYER_TEXT, WidgetManager.Translate(CURRENT_COMMANDER_AI_TEXT) + " (Stavka)");
  }
}
