// The game's own end screen, under its sentence about who won: what the model
// in each AI commander seat Stavka held wanted, in a few plain lines, for the
// players of every side. The lines come from the Commander with its answer to
// the game's result (StavkaSetAfterEnd in StavkaHqSeat.c), so there are none
// while a match runs, and this draws none before the game mode says it is
// over. The viewer's own side first. Above them one line about the war this
// match belongs to (StavkaWar), when there is one.
modded class SCR_GameOverScreenContentUIComponent
{
  protected static const ResourceName STAVKA_FONT = "{3E7733BAC8C831F6}UI/Fonts/RobotoCondensed/RobotoCondensed_Regular.fnt";
  protected static const ResourceName STAVKA_HEADING_FONT = "{EABA4FE9D014CCEF}UI/Fonts/RobotoCondensed/RobotoCondensed_Bold.fnt";
  protected static const int STAVKA_FONT_SIZE = 16;
  protected static const int STAVKA_HEADING_SIZE = 14;
  protected static const float STAVKA_BLOCK_GAP = 18;
  protected static const float STAVKA_LINE_GAP = 4;

  protected ref array<Widget> m_aStavkaAfterEnd = {};
  protected string m_sStavkaShown;
  protected string m_sStavkaShownWar;

  override void InitContent(SCR_GameOverScreenUIContentData endScreenUIContent)
  {
    super.InitContent(endScreenUIContent);
    StavkaHqSeatView.GetOnAfterEnd().Remove(StavkaDrawAfterEnd);
    StavkaHqSeatView.GetOnAfterEnd().Insert(StavkaDrawAfterEnd);
    StavkaDrawAfterEnd();
  }

  override void HandlerDeattached(Widget w)
  {
    StavkaHqSeatView.GetOnAfterEnd().Remove(StavkaDrawAfterEnd);
    super.HandlerDeattached(w);
  }

  // Whose commander a block is about, as this viewer reads it.
  static string StavkaHeading(string seatFaction, string viewerFaction)
  {
    if (viewerFaction.IsEmpty()) return seatFaction + " COMMANDER (STAVKA AI)";
    if (viewerFaction == seatFaction) return "YOUR COMMANDER (STAVKA AI)";
    return "ENEMY COMMANDER (STAVKA AI)";
  }

  // A plain text widget that looks up no string table and reads no markup, so
  // a line is shown as it is written.
  protected void StavkaAddText(notnull WorkspaceWidget workspace, notnull Widget column, string text, bool heading, float top)
  {
    WidgetFlags flags = WidgetFlags.VISIBLE | WidgetFlags.IGNORE_CURSOR | WidgetFlags.NOFOCUS | WidgetFlags.BLEND | WidgetFlags.WRAP_TEXT | WidgetFlags.NO_LOCALIZATION;
    TextWidget line = TextWidget.Cast(workspace.CreateWidget(WidgetType.TextWidgetTypeID, flags, Color.White, 0, column));
    if (!line) return;
    // A new text widget is centred; the game's own text on this screen is not.
    line.ClearFlags(WidgetFlags.CENTER | WidgetFlags.VCENTER);
    if (heading)
    {
      line.SetFont(STAVKA_HEADING_FONT);
      line.SetExactFontSize(STAVKA_HEADING_SIZE);
      line.SetOpacity(0.7);
    }
    else
    {
      line.SetFont(STAVKA_FONT);
      line.SetExactFontSize(STAVKA_FONT_SIZE);
    }
    line.SetTextWrapping(true);
    LayoutSlot.SetHorizontalAlign(line, LayoutHorizontalAlign.Stretch);
    LayoutSlot.SetPadding(line, 0, top, 0, 0);
    line.SetText(text);
    m_aStavkaAfterEnd.Insert(line);
  }

  protected void StavkaDrawAfterEnd()
  {
    foreach (Widget old : m_aStavkaAfterEnd)
    {
      if (old) old.RemoveFromHierarchy();
    }
    m_aStavkaAfterEnd.Clear();
    SCR_BaseGameMode mode = SCR_BaseGameMode.Cast(GetGame().GetGameMode());
    WorkspaceWidget workspace = GetGame().GetWorkspace();
    if (!m_wRoot || !workspace || !mode || mode.GetState() != SCR_EGameModeState.POSTGAME) return;
    array<ref StavkaAfterEnd> seats = {};
    StavkaHqSeatView.AfterEnd(seats);
    string war = StavkaHqSeatView.War();
    if (seats.IsEmpty() && war.IsEmpty()) return;
    // The column the game's own sentence stands in
    // (UI/layouts/HUD/GameOver/EndScreen/EndScreenContent_Default.layout).
    Widget description = m_wRoot.FindAnyWidget(m_sDebriefingName);
    Widget column;
    if (description) column = description.GetParent();
    if (!VerticalLayoutWidget.Cast(column))
    {
      Print("[Stavka] End screen: this screen has no text column; the debrief is not shown.", LogLevel.WARNING);
      return;
    }
    string viewer;
    Faction own = SCR_FactionManager.SGetLocalPlayerFaction();
    if (own) viewer = own.GetFactionKey();
    if (!war.IsEmpty()) StavkaAddText(workspace, column, war, false, STAVKA_BLOCK_GAP);
    if (war != m_sStavkaShownWar)
    {
      m_sStavkaShownWar = war;
      if (!war.IsEmpty()) Print("[Stavka] End screen: the score of the war is shown to this player (" + viewer + "): " + war, LogLevel.NORMAL);
    }
    string shown;
    for (int pass = 0; pass < 2; pass++)
    {
      foreach (StavkaAfterEnd seat : seats)
      {
        bool ownSide = seat.faction == viewer;
        if (ownSide != (pass == 0)) continue;
        StavkaAddText(workspace, column, StavkaHeading(seat.faction, viewer), true, STAVKA_BLOCK_GAP);
        foreach (string line : seat.lines) StavkaAddText(workspace, column, line, false, STAVKA_LINE_GAP);
        shown += " " + seat.faction + " (" + seat.lines.Count().ToString() + " lines)";
      }
    }
    if (shown == m_sStavkaShown || shown.IsEmpty()) return;
    m_sStavkaShown = shown;
    Print("[Stavka] End screen: the debrief of" + shown + " is shown to this player (" + viewer + ").", LogLevel.NORMAL);
  }
}
