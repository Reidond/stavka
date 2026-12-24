// What the AI of a side does, in words for that side's players: where its
// squads and its truck are going, and what it paid last. Built on the server
// from the executors' own state, with no word of the model, and sent the way of
// the general's line (StavkaSendIntents), so only the side's own machines get
// it. It moves nothing and marks nothing on the map.
class StavkaHqReport
{
  // How long a purchase is told of.
  static const float PURCHASE_SECONDS = 180;
  // Destinations named one by one; the squads of any more are counted.
  static const int MAX_PLACES = 4;

  // Empty while Stavka is not in control of the side, or has nothing to say.
  static string For(string engineFaction)
  {
    StavkaHq hq = StavkaHq.ForFaction(engineFaction);
    if (!hq || !hq.InControl()) return "";
    string text;
    StavkaHqSquads executor = StavkaHqSquads.Running(engineFaction);
    if (executor) text = Squads(executor);
    if (hq.ConstructionAccepted()) text = Add(text, Truck(StavkaHqConstruction.ForFaction(engineFaction)));
    if (executor) text = Add(text, Purchase(executor, StavkaHqSquads.Now()));
    return text;
  }

  protected static string Add(string text, string sentence)
  {
    if (text.IsEmpty()) return sentence;
    if (sentence.IsEmpty()) return text;
    return text + " " + sentence;
  }

  // "Squads: 2 to Levie, 1 taking Laruns, 1 holding Morton, 1 waiting." The
  // truck's crew, a squad a player has or ordered, and one with nobody alive
  // are not Stavka's to send now, and are left out.
  static string Squads(StavkaHqSquads executor)
  {
    array<string> places = {};
    array<int> counts = {};
    int waiting;
    foreach (StavkaHqSquad squad : executor.squads)
    {
      if (squad.alive <= 0) continue;
      if (squad.phase == "idle") waiting++;
      if (!squad.target || (squad.phase != "moving" && squad.phase != "holding")) continue;
      string place = "to ";
      if (squad.phase == "holding")
      {
        // With a task it is there already. One whose side took the base first is
        // told to hold it while still on the road.
        if (!squad.taskId.IsEmpty()) place = "taking ";
        else if (executor.Nearest(squad, squad.target.GetOwner().GetOrigin()) <= StavkaHqSquads.SeizeRadius(squad.target)) place = "holding ";
      }
      place += Place(squad.target, executor.faction);
      int known = places.Find(place);
      if (known < 0)
      {
        places.Insert(place);
        counts.Insert(1);
      }
      else counts[known] = counts[known] + 1;
    }
    string text;
    int more;
    foreach (int i, string where : places)
    {
      if (i >= MAX_PLACES) more += counts[i];
      else text += ", " + counts[i].ToString() + " " + where;
    }
    if (more > 0) text += ", " + more.ToString() + " elsewhere";
    if (waiting > 0) text += ", " + waiting.ToString() + " waiting";
    if (text.IsEmpty()) return "";
    return "Squads: " + text.Substring(2, text.Length() - 2) + ".";
  }

  // The truck of the build that is open now, once it has somewhere to go.
  static string Truck(StavkaHqConstruction construction)
  {
    if (!construction || construction.stopped) return "";
    foreach (StavkaHqBuild build : construction.builds)
    {
      if (build.done) continue;
      string stage = construction.Stage(build);
      if (stage != "moving" && stage != "building") continue;
      string toward;
      StavkaHqSite site = construction.known.Get(build.siteId);
      if (site && !site.targetName.IsEmpty()) toward = " toward " + site.targetName;
      if (stage == "building") return "Truck: building a base" + toward + ".";
      return "Truck: on its way to build a base" + toward + ".";
    }
    return "";
  }

  // A base as a player of the side calls it. The game's own name for a main base
  // is the same on both sides, and Stavka's adds the side's key for the model.
  static string Place(SCR_CampaignMilitaryBaseComponent base, string engineFaction)
  {
    if (!base.IsHQ()) return StavkaGroups.BaseName(base, "a base");
    if (base.GetFaction() && base.GetFaction().GetFactionKey() == engineFaction) return "the main base";
    return "the enemy's main base";
  }

  // "New squad: 300 supplies from Levie, 585 left there." What is left is the
  // stock right after the purchase, not a promise.
  static string Purchase(StavkaHqSquads executor, float now)
  {
    if (executor.ledger.IsEmpty()) return "";
    StavkaHqRecruit last = executor.ledger[executor.ledger.Count() - 1];
    if (now - last.at > PURCHASE_SECONDS) return "";
    return "New squad: " + last.price.ToString() + " supplies from " + last.payerName + ", " + Math.Round(last.after).ToString() + " left there.";
  }
}
