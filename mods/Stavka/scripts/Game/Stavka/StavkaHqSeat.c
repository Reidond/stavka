// What every player's map may know about the native HQ seat: which factions'
// AI commander seat Stavka is acting in right now. The server spawns one
// StavkaHqSeat entity in HQ mode and sets a faction's bit only while the seat
// is held, a grant is live, it is not released and no player holds the role;
// replication carries it to every client, joiners included. Nothing else is
// replicated, and nothing here changes a role or a player's name.
class StavkaHqSeatComponentClass : ScriptComponentClass
{
}

class StavkaHqSeatComponent : ScriptComponent
{
  static const ResourceName PREFAB = "{5A7D3C9E1B2F4086}Prefabs/Stavka/StavkaHqSeat.et";

  // Bit i: the faction with index i in the FactionManager.
  [RplProp(onRplName: "OnControlChanged")]
  protected int m_iControlled;

  protected static StavkaHqSeatComponent s_Instance;
  protected static ref ScriptInvoker s_OnChanged;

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

  override void OnPostInit(IEntity owner)
  {
    super.OnPostInit(owner);
    s_Instance = this;
    OnControlChanged();
    if (!System.IsConsoleApp()) GetGame().GetCallqueue().CallLater(TellPlayer, 1000, true);
  }

  override void OnDelete(IEntity owner)
  {
    GetGame().GetCallqueue().Remove(TellPlayer);
    if (s_Instance == this)
    {
      s_Instance = null;
      OnControlChanged();
    }
    super.OnDelete(owner);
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

// The faction map's commander header says "AI (Stavka)" while Stavka acts in
// the AI seat of the local player's faction. A player commander's name, a
// vacant seat Stavka does not hold, and every other map are left as the game
// draws them.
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

  override void UpdateHUDValues()
  {
    super.UpdateHUDValues();
    if (!m_wCommanderNameWrapper || !m_wCommanderName || !m_wCommanderNameWrapper.IsVisible()) return;
    SCR_Faction faction = SCR_Faction.Cast(SCR_FactionManager.SGetLocalPlayerFaction());
    if (!faction || !faction.IsAICommander() || !StavkaHqSeatComponent.Controls(faction)) return;
    m_wCommanderName.SetTextFormat(CURRENT_COMMANDER_PLAYER_TEXT, WidgetManager.Translate(CURRENT_COMMANDER_AI_TEXT) + " (Stavka)");
  }
}
