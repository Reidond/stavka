// Can a soldier walk from one place to another? The engine has no such query,
// and its navmesh is loaded only around soldiers, so most of a way of 100 m is
// not on it. The ground itself is known everywhere: it is read as a grid
// around the goal, only as far as the search needs it, and neighbouring cells
// join when the ground between them is neither steep nor under deep water.
//
// Walls, fences and buildings are not looked at: a soldier finds his way round
// or through them, and for one who does not see StavkaGroups.Arrivals. A
// bridge counts as the water under it.
//
// Read-only engine queries; nothing here gives an order or moves anything. One
// object answers for one goal, and what one search has read serves the next.
class StavkaFootWay
{
  static const float CELL = 5;
  // The grid reaches 200 m from the goal: a way round beyond that is none.
  static const int HALF = 40;
  static const int SIDE = 81;
  // The most cells joined in one search, so that one without an end is short.
  static const int MOST_CELLS = 1500;
  // The steepest ground, as metres up per metre: 40 degrees. On Everon with
  // 1.9.0.42 the soldiers' navmesh has 98 % of the ground below 35 degrees,
  // 92 % from 35 to 40, 75 % from 45 to 50 and 22 % from 60 to 65.
  static const float STEEP = 0.84;
  // Metres of water a soldier wades through.
  static const float WADE = 0.8;

  protected vector m_Goal;
  // The cells the goal can be reached from, as far as they are known.
  protected ref set<int> m_Joined = new set<int>();

  void StavkaFootWay(vector goal)
  {
    m_Goal = goal;
    m_Joined.Insert(Cell(goal));
  }

  protected int Cell(vector place)
  {
    int a = Math.Round((place[0] - m_Goal[0]) / CELL) + HALF;
    int b = Math.Round((place[2] - m_Goal[2]) / CELL) + HALF;
    if (a < 0 || b < 0 || a >= SIDE || b >= SIDE) return -1;
    return a * SIDE + b;
  }

  protected vector Ground(vector place)
  {
    place[1] = GetGame().GetWorld().GetSurfaceY(place[0], place[2]);
    return place;
  }

  protected vector Spot(int cell)
  {
    int a = cell / SIDE;
    int b = cell % SIDE;
    return Ground(m_Goal + Vector((a - HALF) * CELL, 0, (b - HALF) * CELL));
  }

  // Whether a soldier walks from one cell to the one beside it.
  protected bool Step(vector from, vector to)
  {
    BaseWorld world = GetGame().GetWorld();
    vector middle = Ground((from + to) * 0.5);
    float rise = Math.Max(Math.AbsFloat(middle[1] - from[1]), Math.AbsFloat(to[1] - middle[1]));
    if (rise > STEEP * vector.DistanceXZ(from, middle)) return false;
    vector depth = Vector(0, WADE, 0);
    return !ChimeraWorldUtils.TryGetWaterSurfaceSimple(world, middle + depth) && !ChimeraWorldUtils.TryGetWaterSurfaceSimple(world, to + depth);
  }

  // Whether a soldier who stands there can walk to the goal. The search goes
  // on from the cell nearest the goal, so over open ground it reads little
  // more than the straight line.
  bool Reaches(vector place)
  {
    int start = Cell(place);
    if (start < 0) return false;
    if (m_Joined.Contains(start)) return true;
    array<int> open = {start};
    array<float> metres = {vector.DistanceXZ(place, m_Goal)};
    set<int> seen = new set<int>();
    seen.Insert(start);
    array<int> stepA = {1, -1, 0, 0, 1, 1, -1, -1};
    array<int> stepB = {0, 0, 1, -1, 1, -1, 1, -1};
    while (!open.IsEmpty() && seen.Count() < MOST_CELLS)
    {
      int best;
      foreach (int i, float left : metres)
      {
        if (left < metres[best]) best = i;
      }
      int cell = open[best];
      open.Remove(best);
      metres.Remove(best);
      vector from = Spot(cell);
      int cellA = cell / SIDE;
      int cellB = cell % SIDE;
      for (int m = 0; m < 8; m++)
      {
        int besideA = cellA + stepA[m];
        int besideB = cellB + stepB[m];
        if (besideA < 0 || besideB < 0 || besideA >= SIDE || besideB >= SIDE) continue;
        int beside = besideA * SIDE + besideB;
        if (seen.Contains(beside)) continue;
        vector to = Spot(beside);
        if (!Step(from, to)) continue;
        seen.Insert(beside);
        if (m_Joined.Contains(beside))
        {
          foreach (int walked : seen) m_Joined.Insert(walked);
          return true;
        }
        open.Insert(beside);
        metres.Insert(vector.DistanceXZ(to, m_Goal));
      }
    }
    return false;
  }
}
