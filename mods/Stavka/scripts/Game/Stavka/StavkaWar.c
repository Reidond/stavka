// The war a match belongs to, in one line on the game's end screen: "This war:
// AI 4, players 3". The Commander keeps the score of the matches before this
// one for each native seat (`commander_status.war`) and sends it with its
// answers; the game's own result adds this match here, so the line needs no
// answer after the end and is shown with the Commander away as well. The side
// that reaches the wins that end a war is named its winner, and the Commander
// starts the next match at none to none.
//
// "AI" is the side whose commander seat Stavka holds, "players" the other. With
// a seat on both sides that reading has no meaning, and no line is shown.
class StavkaWar
{
  // The line for a score of `won` to `lost` before the match and its result
  // ("won", "lost"; anything else adds nothing). Empty for no score, and for a
  // war nobody has won a match of.
  static string Line(int won, int lost, int toWin, string ownResult)
  {
    if (!StavkaWire.IsWarScore(won, lost, toWin)) return "";
    if (ownResult == "won") won++;
    if (ownResult == "lost") lost++;
    if (won >= toWin) return "The AI has won this war " + won.ToString() + " to " + lost.ToString() + ".";
    if (lost >= toWin) return "The players have won this war " + lost.ToString() + " to " + won.ToString() + ".";
    if (won == 0 && lost == 0) return "";
    return "This war: AI " + won.ToString() + ", players " + lost.ToString();
  }

  // The line of a game with these bridges, or empty: only with one native seat
  // among them.
  static string Of(notnull array<ref StavkaRuntime> bridges)
  {
    StavkaRuntime seat;
    foreach (StavkaRuntime bridge : bridges)
    {
      if (!bridge || !bridge.hq) continue;
      if (seat) return "";
      seat = bridge;
    }
    if (!seat) return "";
    return seat.WarLine();
  }

  // Server, once the game has ended for every bridge: every machine may read
  // the line. The numbers stay here.
  static void Publish(notnull array<ref StavkaRuntime> bridges)
  {
    // A client is told that the game mode ended as well, and has no bridge.
    if (!Replication.IsServer()) return;
    string line = Of(bridges);
    SCR_CampaignFactionCommanderHandlerComponent handler = StavkaHq.Handler();
    if (!handler)
    {
      if (!line.IsEmpty()) Print("[Stavka] The war's score could not be published; the end screen shows none.", LogLevel.WARNING);
      return;
    }
    if (!handler.StavkaSetWar(line))
    {
      Print("[Stavka] The war's score could not be published; the end screen shows none.", LogLevel.WARNING);
      return;
    }
    if (!line.IsEmpty()) Print("[Stavka] The players read after the end, of the war: " + line, LogLevel.NORMAL);
  }
}
