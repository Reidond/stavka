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
  }

  override void OnDelete(IEntity owner)
  {
    if (s_Instance == this)
    {
      s_Instance = null;
      OnControlChanged();
    }
    super.OnDelete(owner);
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
