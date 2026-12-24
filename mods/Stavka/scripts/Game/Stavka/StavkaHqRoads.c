// Does a truck's way lead over mines? The map has rows of live anti-tank mines
// across some roads, and the driver AI drives into them. The game plans a drive
// only for a vehicle that has its order. So the map's roads are read once per
// match, their ends joined to the roads they meet, and the shortest way over
// them is taken from each base a trip begins at. Read-only, a few milliseconds a
// frame; nothing here gives an order or moves anything.
// Only the mines the map itself brought count: no side may learn here of a mine
// somebody laid.
modded class SCR_PressureTriggerComponent
{
  override void ActivateTrigger()
  {
    super.ActivateTrigger();
    StavkaHqRoads.s_Mines.Insert(this);
  }
}

class StavkaHqRoads
{
  // A road end this near to a point of another road meets it. With it the way
  // on Everon was within 6 % of the game's own on drives of 1.1 km and more.
  static const float JOIN = 6;
  // A place is reached from the road points this near to it, else from those
  // within REACH_FAR. Off the road a metre counts for ROUGH.
  static const float REACH = 60;
  static const float REACH_FAR = 160;
  static const float ROUGH = 1.5;
  // Farther off the roads the way leaves them at the point nearest to the
  // place, as the game's own does. Up to this far.
  static const float REACH_OFF = 640;
  static const float CELL = 64;
  static const float STEP = 25;
  // A mine this near to the middle of a road is under a truck's wheels.
  static const float UNDER = 2;
  // A truck driving straight across the ground keeps this clear of one.
  static const float CLEAR = 4;

  // Every mine that became live. One that goes off is deleted: null here.
  static ref array<SCR_PressureTriggerComponent> s_Mines = {};
  // Every point of every road in order, and whether it is its road's first.
  protected ref array<vector> m_Points = {};
  protected ref array<bool> m_First = {};
  protected ref array<int> m_Ends = {};
  protected ref map<int, ref array<int>> m_Joins = new map<int, ref array<int>>();
  // The points in each CELL square of the map.
  protected ref map<int, ref array<int>> m_Grid = new map<int, ref array<int>>();
  protected ref array<BaseRoad> m_Roads;
  protected int m_iRoad;
  protected int m_iEnd;
  protected int m_iMine;
  // The mines on the piece of road from a point to the next of its road.
  protected ref map<int, ref array<SCR_PressureTriggerComponent>> m_Mines = new map<int, ref array<SCR_PressureTriggerComponent>>();
  // The bases asked for, and once known the metres from each to every point and
  // the point before it on that way.
  protected ref array<vector> m_From = {};
  protected ref array<ref array<float>> m_Metres = {};
  protected ref array<ref array<int>> m_Before = {};
  // The road point each place asked for is reached from, by base and place.
  protected ref map<string, int> m_Reached = new map<string, int>();
  // The search under way: points by their metres, STEP to a bucket.
  protected ref array<ref array<int>> m_Buckets;
  protected int m_iBucket;
  protected int m_iNext;
  protected bool m_bWorking;

  void ~StavkaHqRoads()
  {
    if (GetGame() && GetGame().GetCallqueue()) GetGame().GetCallqueue().Remove(Work);
  }

  // From the map's file, or put down by a minefield that is.
  protected static bool OfTheMap(notnull IEntity mine)
  {
    IEntity field = mine.GetParent();
    return mine.IsLoaded() || (field && field.IsLoaded() && field.FindComponent(SCR_EffectsModuleComponent));
  }

  // The live mines of the map this near to a place.
  static void MinesNear(vector place, float reach, notnull array<vector> into)
  {
    foreach (SCR_PressureTriggerComponent mine : s_Mines)
    {
      if (!mine || !mine.IsActivated() || !OfTheMap(mine.GetOwner())) continue;
      vector at = mine.GetOwner().GetOrigin();
      if (vector.DistanceXZ(at, place) <= reach) into.Insert(at);
    }
  }

  // Does the straight line lead a truck over one of these mines?
  static bool Crosses(notnull array<vector> mines, vector from, vector to)
  {
    from[1] = 0;
    to[1] = 0;
    foreach (vector mine : mines)
      if (Math3D.PointLineSegmentDistance(Vector(mine[0], 0, mine[2]), from, to) <= CLEAR) return true;
    return false;
  }

  // Is there a live mine of the map on the way? -1 while the way is being
  // worked out, else 0 or 1, and where the one nearest to `from` lies.
  int Mined(vector from, vector to, out vector where)
  {
    int base = Known(from);
    if (base < 0) return -1;
    int mined = 0;
    int point = Reached(base, to);
    while (point >= 0)
    {
      int before = m_Before[base][point];
      array<SCR_PressureTriggerComponent> mines = null;
      if (before == point - 1) mines = m_Mines.Get(before);
      else if (before == point + 1) mines = m_Mines.Get(point);
      if (mines)
      {
        foreach (SCR_PressureTriggerComponent mine : mines)
        {
          if (!mine || !mine.IsActivated()) continue;
          mined = 1;
          where = mine.GetOwner().GetOrigin();
        }
      }
      point = before;
    }
    return mined;
  }

  // Which of the bases asked for this is, -1 while its ways are worked out.
  protected int Known(vector from)
  {
    int base = -1;
    foreach (int i, vector known : m_From) if (vector.DistanceXZ(known, from) < 1) base = i;
    if (base < 0) m_From.Insert(from);
    if (base >= 0 && base < m_Metres.Count() && (!m_Buckets || base < m_Metres.Count() - 1)) return base;
    if (!m_bWorking) GetGame().GetCallqueue().CallLater(Work, 0, true);
    m_bWorking = true;
    return -1;
  }

  // The road point the place is reached from, -1: none.
  protected int Reached(int base, vector to)
  {
    string asked = base.ToString() + " " + to.ToString();
    int from;
    if (m_Reached.Find(asked, from)) return from;
    from = -1;
    array<int> near = {};
    array<float> metres = {};
    Near(to, near, metres);
    float best = float.MAX;
    foreach (int n, int point : near)
    {
      if (metres[n] + m_Metres[base][point] >= best) continue;
      best = metres[n] + m_Metres[base][point];
      from = point;
    }
    for (float reach = REACH_FAR * 2; near.IsEmpty() && from < 0 && reach <= REACH_OFF; reach *= 2)
    {
      array<int> around = {};
      Around(to, reach, around);
      best = reach;
      foreach (int off : around)
      {
        float away = vector.DistanceXZ(m_Points[off], to);
        if (away >= best || m_Metres[base][off] == float.MAX) continue;
        best = away;
        from = off;
      }
    }
    m_Reached.Set(asked, from);
    return from;
  }

  // One frame's share.
  protected void Work()
  {
    int from = System.GetTickCount();
    int until = from + StavkaHqSiteWay.FRAME_MS;
    if (!Read(until) || !Meet(until) || !Lay(until)) return;
    if (m_Buckets)
    {
      if (Search(until)) m_Buckets = null;
      return;
    }
    if (m_Metres.Count() < m_From.Count())
    {
      // It is a frame's share by itself.
      if (System.GetTickCount() == from) Begin(m_From[m_Metres.Count()]);
      return;
    }
    m_bWorking = false;
    GetGame().GetCallqueue().Remove(Work);
  }

  protected bool Read(int until)
  {
    if (!m_Roads)
    {
      m_Roads = {};
      vector mins, maxs;
      GetGame().GetWorld().GetBoundBox(mins, maxs);
      SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
      if (aiWorld && aiWorld.GetRoadNetworkManager()) aiWorld.GetRoadNetworkManager().GetRoadsInAABB(mins, maxs, m_Roads);
      return false;
    }
    for (; m_iRoad < m_Roads.Count(); m_iRoad++)
    {
      if (System.GetTickCount() >= until) return false;
      array<vector> line = {};
      m_Roads[m_iRoad].GetPoints(line);
      foreach (int i, vector point : line)
      {
        int index = m_Points.Insert(point);
        m_First.Insert(i == 0);
        if (i == 0 || i == line.Count() - 1) m_Ends.Insert(index);
        int cell = Cell(point[0], point[2]);
        array<int> inside = m_Grid.Get(cell);
        if (!inside)
        {
          inside = {};
          m_Grid.Set(cell, inside);
        }
        inside.Insert(index);
      }
    }
    return true;
  }

  // Joins each road end to the points it meets, both ways.
  protected bool Meet(int until)
  {
    for (; m_iEnd < m_Ends.Count(); m_iEnd++)
    {
      if (System.GetTickCount() >= until) return false;
      int end = m_Ends[m_iEnd];
      array<int> around = {};
      Around(m_Points[end], JOIN, around);
      foreach (int point : around)
      {
        if (point == end || vector.DistanceXZ(m_Points[point], m_Points[end]) > JOIN) continue;
        Join(end, point);
        Join(point, end);
      }
    }
    return true;
  }

  // Puts each mine of the map on the pieces of road it lies on.
  protected bool Lay(int until)
  {
    for (; m_iMine < s_Mines.Count(); m_iMine++)
    {
      if (System.GetTickCount() >= until) return false;
      SCR_PressureTriggerComponent mine = s_Mines[m_iMine];
      if (!mine || !OfTheMap(mine.GetOwner())) continue;
      vector at = mine.GetOwner().GetOrigin();
      array<int> around = {};
      Around(at, CELL, around);
      foreach (int point : around)
      {
        if (point + 1 >= m_Points.Count() || m_First[point + 1]) continue;
        vector a = Vector(m_Points[point][0], 0, m_Points[point][2]);
        vector b = Vector(m_Points[point + 1][0], 0, m_Points[point + 1][2]);
        if (Math3D.PointLineSegmentDistance(Vector(at[0], 0, at[2]), a, b) > UNDER) continue;
        array<SCR_PressureTriggerComponent> on = m_Mines.Get(point);
        if (!on)
        {
          on = {};
          m_Mines.Set(point, on);
        }
        on.Insert(mine);
      }
    }
    return true;
  }

  protected void Join(int from, int to)
  {
    array<int> joined = m_Joins.Get(from);
    if (!joined)
    {
      joined = {};
      m_Joins.Set(from, joined);
    }
    if (!joined.Contains(to)) joined.Insert(to);
  }

  protected void Begin(vector from)
  {
    array<float> metres = {};
    array<int> before = {};
    metres.Reserve(m_Points.Count());
    before.Reserve(m_Points.Count());
    for (int i = 0; i < m_Points.Count(); i++)
    {
      metres.Insert(float.MAX);
      before.Insert(-1);
    }
    m_Metres.Insert(metres);
    m_Before.Insert(before);
    m_Buckets = {};
    m_iBucket = 0;
    m_iNext = 0;
    array<int> near = {};
    array<float> away = {};
    Near(from, near, away);
    foreach (int n, int point : near) Reach(metres, -1, point, away[n]);
  }

  // The shortest way to every point, nearest first. True once all are known.
  protected bool Search(int until)
  {
    array<float> metres = m_Metres[m_Metres.Count() - 1];
    for (; m_iBucket < m_Buckets.Count(); m_iBucket++)
    {
      array<int> bucket = m_Buckets[m_iBucket];
      while (m_iNext < bucket.Count())
      {
        if (System.GetTickCount() >= until) return false;
        int point = bucket[m_iNext++];
        float so = metres[point];
        // A shorter way came first.
        if (so < m_iBucket * STEP) continue;
        if (!m_First[point]) Reach(metres, point, point - 1, so + vector.Distance(m_Points[point], m_Points[point - 1]));
        if (point + 1 < m_Points.Count() && !m_First[point + 1]) Reach(metres, point, point + 1, so + vector.Distance(m_Points[point], m_Points[point + 1]));
        array<int> joined = m_Joins.Get(point);
        if (!joined) continue;
        foreach (int other : joined) Reach(metres, point, other, so + vector.Distance(m_Points[point], m_Points[other]));
      }
      m_iNext = 0;
    }
    return true;
  }

  protected void Reach(notnull array<float> metres, int before, int point, float away)
  {
    if (away >= metres[point]) return;
    metres[point] = away;
    m_Before[m_Before.Count() - 1][point] = before;
    int bucket = away / STEP;
    while (m_Buckets.Count() <= bucket) m_Buckets.Insert({});
    m_Buckets[bucket].Insert(point);
  }

  // The road points a place is reached from, and how far each is from it.
  protected void Near(vector place, notnull array<int> points, notnull array<float> metres)
  {
    array<float> reaches = {REACH, REACH_FAR};
    foreach (float reach : reaches)
    {
      array<int> around = {};
      Around(place, reach, around);
      foreach (int point : around)
      {
        float away = vector.Distance(m_Points[point], place);
        if (away > reach) continue;
        points.Insert(point);
        metres.Insert(away * ROUGH);
      }
      if (!points.IsEmpty()) return;
    }
  }

  protected void Around(vector place, float reach, notnull array<int> points)
  {
    for (float x = Math.Floor((place[0] - reach) / CELL); x * CELL <= place[0] + reach; x++)
    {
      for (float z = Math.Floor((place[2] - reach) / CELL); z * CELL <= place[2] + reach; z++)
      {
        array<int> inside = m_Grid.Get(Cell(x * CELL + 1, z * CELL + 1));
        if (inside) points.InsertAll(inside);
      }
    }
  }

  protected static int Cell(float x, float z)
  {
    int column = Math.Floor(x / CELL);
    int row = Math.Floor(z / CELL);
    return column * 4096 + row;
  }
}
