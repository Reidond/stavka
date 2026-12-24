// Two questions about the engineer truck's drive that the game does not answer
// for Stavka: can a truck get from a road to a site at all (StavkaHqSiteWay),
// and has a crewed truck jammed (StavkaHqTruckJam). Read-only engine queries;
// nothing here gives an order or moves anything.

// One site's answer, judged once per match. The engine has no "is there a way"
// query, and its road planner leaves the road at the point nearest the goal
// even when a cliff lies between: the drive then ends UNREACHABLE at its foot.
// So the vehicle navmesh around the site is read as a grid: from every road
// cell outwards, neighbours join when both lie on the mesh and a navmesh ray
// between them is clear. A truck parks on the ring around the HQ point, so a
// ring (almost) none of which joins a road has no way in, and it parks only
// where the ring joins one. Read around a place a truck stands on, the same
// grid gives its way out of there (Out).
class StavkaHqSiteWay
{
  static const string NAVMESH = "BTRlike";
  static const float CELL = 4;
  static const int HALF = 40;
  // Navmesh tiles are 24 m and stream in on request.
  static const float TILE = 24;
  static const float LOAD_SECONDS = 20;
  static const float ROAD_WIDTH = 2;
  static const float RING_MIN = 12;
  static const float RING_MAX = 28;
  // The least share of the ring's navmesh cells that their road must join.
  static const float RING_SHARE = 0.1;
  // Off the road a metre costs the driver AI this much more, and the rest of
  // the way beyond the grid is this much longer than a straight line. With both
  // the way out was the driver's own at 8 of 9 headquarters.
  static const float ROUGH = 3;
  static const float REST = 1.3;
  static const float OUT_METRES = 24;
  // For Leads: vehicles and trees this near to the truck stand in its way.
  static const float STANDS_METRES = 60;
  // The truck's middle passes a vehicle this far from its side: half the
  // truck's width and a little more.
  static const float PASS = 1.5;
  // And a tree this far from its trunk: the width the vehicle navmesh is made
  // for (WalkableRadius 2.6). A ray over it goes through trees, but the driver
  // AI goes round them, however far.
  static const float PASS_TREE = 2.8;
  // A cell with a vehicle or a tree in it.
  static const int SHUT = -1;
  // Reading the grid takes 12 to 112 ms: this much of it in one frame.
  static const int FRAME_MS = 2;

  vector at;
  // 1: a way in; 2: no road near enough to tell; 0: not judged yet; -1: none.
  int state;
  // World time from which the verdict is told (StavkaHqLogistics.Way).
  float tellAt;
  float askedAt = -1;
  string evidence;
  // The places on the ring that the road nearest to them joins: there the
  // driver AI leaves the road, and where that leads nowhere he gets no farther,
  // even if another road joins the place.
  ref array<vector> parks = {};
  // The cheapest way from here to every cell is known (Explore).
  bool explored;
  // What stands around counts as well as the navmesh (Leads).
  bool standing;
  protected ref array<IEntity> m_Vehicles = {};
  protected ref array<vector> m_Trees = {};
  // The grid so far, read for Judge or for Explore, never for both: every
  // cell's place, its mark (0: off the mesh or under water, 1: on it, 2: on it
  // and a road's; for Judge 2 and more: joined to a road, one number for each
  // part of the mesh; or SHUT), and the cells to go on from.
  protected ref array<vector> m_Spots = {};
  protected ref array<int> m_Marks = {};
  protected ref array<int> m_Open;
  protected int m_iNext;
  // Judge: the road cells, the one to go on with, and the last part's number.
  protected ref array<int> m_Starts;
  protected int m_iStartNext;
  protected int m_iPart = 1;
  // The points of the roads around, on the mesh or not.
  protected ref array<vector> m_Roads = {};
  // Explore: each cell's cost from here, the one before it, whether it is
  // queued, and the cell the truck stands in.
  protected ref array<float> m_Costs = {};
  protected ref array<int> m_Back = {};
  protected ref array<bool> m_Queued = {};
  protected int m_iStart = -1;

  static NavmeshWorldComponent Mesh()
  {
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (!aiWorld) return null;
    return aiWorld.GetNavmeshWorldComponent(NAVMESH);
  }

  // Asks for the tiles around the site; true once they are all in, or after
  // LOAD_SECONDS (a tile without any navmesh never becomes valid).
  bool Loaded(NavmeshWorldComponent mesh, float now)
  {
    if (askedAt >= 0 && now - askedAt >= LOAD_SECONDS) return true;
    bool all = true;
    float reach = CELL * HALF;
    for (float x = -reach; x <= reach + TILE; x += TILE)
    {
      for (float z = -reach; z <= reach + TILE; z += TILE)
      {
        vector tile = at + Vector(Math.Min(x, reach), 0, Math.Min(z, reach));
        if (mesh.IsTileLoaded(tile)) continue;
        all = false;
        if (askedAt < 0) mesh.LoadTileIn(tile);
      }
    }
    if (askedAt < 0) askedAt = now;
    return all;
  }

  // The grid's cells, until that tick count. True once all are read.
  protected bool Read(notnull AIPathfindingComponent paths, int until)
  {
    BaseWorld world = GetGame().GetWorld();
    int side = HALF * 2 + 1;
    for (int cell = m_Spots.Count(); cell < side * side; cell++)
    {
      if (System.GetTickCount() >= until) return false;
      int a = cell / side;
      int b = cell % side;
      vector spot = at + Vector((a - HALF) * CELL, 0, (b - HALF) * CELL);
      spot[1] = world.GetSurfaceY(spot[0], spot[2]);
      vector snapped = spot;
      int mark = 0;
      // The navmesh goes on over the ground of a lake; the driver AI does not.
      if (paths.GetClosestPositionOnNavmesh(spot, "1 4 1", snapped) && !ChimeraWorldUtils.TryGetWaterSurfaceSimple(world, snapped)) mark = 1;
      m_Marks.Insert(mark);
      m_Spots.Insert(snapped);
    }
    return true;
  }

  // One frame's share of the survey; `state` tells when it is done.
  void Judge(notnull AIPathfindingComponent paths)
  {
    int until = System.GetTickCount() + FRAME_MS;
    if (!Read(paths, until)) return;
    int side = HALF * 2 + 1;
    if (!m_Open)
    {
      m_Open = {};
      m_Starts = {};
      RoadCells(side, m_Marks, m_Starts);
      foreach (int start : m_Starts) m_Marks[start] = 1;
    }
    array<int> stepA = {1, -1, 0, 0, 1, 1, -1, -1};
    array<int> stepB = {0, 0, 1, -1, 1, -1, 1, -1};
    while (true)
    {
      if (System.GetTickCount() >= until) return;
      if (m_iNext >= m_Open.Count())
      {
        // The next part of the mesh, from a road cell in none so far.
        while (m_iStartNext < m_Starts.Count() && m_Marks[m_Starts[m_iStartNext]] != 1) m_iStartNext++;
        if (m_iStartNext >= m_Starts.Count()) break;
        m_iPart++;
        m_Marks[m_Starts[m_iStartNext]] = m_iPart;
        m_Open.Insert(m_Starts[m_iStartNext]);
      }
      int from = m_Open[m_iNext++];
      int fromA = from / side;
      int fromB = from % side;
      for (int m = 0; m < 8; m++)
      {
        int besideA = fromA + stepA[m];
        int besideB = fromB + stepB[m];
        if (besideA < 0 || besideB < 0 || besideA >= side || besideB >= side) continue;
        int beside = besideA * side + besideB;
        if (m_Marks[beside] != 1) continue;
        vector hit;
        if (!paths.RayTrace(m_Spots[from], m_Spots[beside], hit)) continue;
        m_Marks[beside] = m_iPart;
        m_Open.Insert(beside);
      }
    }
    RoadsNear();
    int ring;
    foreach (int index, vector ground : m_Spots)
    {
      float away = vector.DistanceXZ(ground, at);
      if (m_Marks[index] == 0 || away < RING_MIN || away > RING_MAX) continue;
      ring++;
      if (m_Marks[index] < 2 || m_Marks[Cell(side, RoadAt(ground))] != m_Marks[index]) continue;
      parks.Insert(ground);
    }
    state = 1;
    if (m_Starts.IsEmpty()) state = 2;
    else if (parks.Count() < ring * RING_SHARE) state = -1;
    if (ring == 0) state = -1;
    evidence = string.Format("%1 of %2 parking cells on the vehicle navmesh join the road nearest to them (%3 road cells within %4 m)", parks.Count(), ring, m_Starts.Count(), CELL * HALF);
    m_Spots = null;
    m_Marks = null;
    m_Open = null;
    m_Starts = null;
    m_Roads = null;
  }

  // Keeps of the roads' points those that can be the nearest to a place on the
  // ring.
  protected void RoadsNear()
  {
    float least = float.MAX;
    foreach (vector road : m_Roads) least = Math.Min(least, vector.DistanceXZ(road, at));
    array<vector> near = {};
    foreach (vector point : m_Roads) if (vector.DistanceXZ(point, at) <= least + RING_MAX * 2) near.Insert(point);
    m_Roads = near;
  }

  // The point of a road nearest to that place.
  protected vector RoadAt(vector place)
  {
    vector best = place;
    float nearest = float.MAX;
    foreach (vector road : m_Roads)
    {
      float away = vector.DistanceXZ(road, place);
      if (away >= nearest) continue;
      nearest = away;
      best = road;
    }
    return best;
  }

  // The cell that point lies in; -1: off the grid.
  protected int Cell(int side, vector point)
  {
    int a = Math.Round((point[0] - at[0]) / CELL) + HALF;
    int b = Math.Round((point[2] - at[2]) / CELL) + HALF;
    if (a < 0 || b < 0 || a >= side || b >= side) return -1;
    return a * side + b;
  }

  // The point itself when the ring joins a road there (or nothing is known),
  // otherwise the nearest place that does, a cell inside the ring's edges.
  vector Park(vector point)
  {
    vector best = point;
    float nearest = float.MAX;
    foreach (vector park : parks)
    {
      float away = vector.DistanceXZ(park, point);
      if (away <= CELL * 0.75) return point;
      float middle = vector.DistanceXZ(park, at);
      if (away >= nearest || middle < RING_MIN + CELL || middle > RING_MAX - CELL) continue;
      nearest = away;
      best = park;
    }
    return best;
  }

  // One frame's share of the grid and of the cheapest way from here to each of
  // its cells; `explored` tells when it is done.
  void Explore(notnull AIPathfindingComponent paths)
  {
    int until = System.GetTickCount() + FRAME_MS;
    if (!Read(paths, until)) return;
    int side = HALF * 2 + 1;
    if (!m_Open)
    {
      m_Open = {};
      array<int> roads = {};
      RoadCells(side, m_Marks, roads);
      if (standing) GetGame().GetWorld().QueryEntitiesBySphere(at, STANDS_METRES, AddStanding);
      foreach (IEntity vehicle : m_Vehicles) ShutCells(side, vehicle.GetOrigin(), vehicle);
      foreach (vector tree : m_Trees) ShutCells(side, tree, null);
      float nearest = CELL * 3;
      foreach (int index, vector spot : m_Spots)
      {
        m_Costs.Insert(float.MAX);
        m_Back.Insert(-1);
        m_Queued.Insert(false);
        if (m_Marks[index] <= 0 || vector.DistanceXZ(spot, at) >= nearest) continue;
        nearest = vector.DistanceXZ(spot, at);
        m_iStart = index;
      }
      if (m_iStart >= 0)
      {
        m_Costs[m_iStart] = 0;
        m_Open.Insert(m_iStart);
      }
      return;
    }
    array<int> stepA = {1, -1, 0, 0, 1, 1, -1, -1};
    array<int> stepB = {0, 0, 1, -1, 1, -1, 1, -1};
    vector hit;
    while (m_iNext < m_Open.Count())
    {
      if (System.GetTickCount() >= until) return;
      int cell = m_Open[m_iNext++];
      m_Queued[cell] = false;
      for (int m = 0; m < 8; m++)
      {
        int besideA = cell / side + stepA[m];
        int besideB = cell % side + stepB[m];
        if (besideA < 0 || besideB < 0 || besideA >= side || besideB >= side) continue;
        int beside = besideA * side + besideB;
        if (m_Marks[beside] <= 0) continue;
        // Not across the corner of what stands beside.
        if (m >= 4 && (m_Marks[besideA * side + cell % side] == SHUT || m_Marks[(cell / side) * side + besideB] == SHUT)) continue;
        float cost = vector.Distance(m_Spots[cell], m_Spots[beside]);
        if (m_Marks[cell] != 2 || m_Marks[beside] != 2) cost *= ROUGH;
        cost += m_Costs[cell];
        if (cost >= m_Costs[beside] || !paths.RayTrace(m_Spots[cell], m_Spots[beside], hit)) continue;
        m_Costs[beside] = cost;
        m_Back[beside] = cell;
        if (m_Queued[beside]) continue;
        m_Queued[beside] = true;
        m_Open.Insert(beside);
      }
    }
    explored = true;
  }

  // What stands around here. The navmesh does not know the vehicles, nor does
  // the driver AI's way: it drives into them.
  protected bool AddStanding(IEntity entity)
  {
    if (Tree.Cast(entity))
    {
      if (entity.GetPhysics()) m_Trees.Insert(entity.GetOrigin());
      return true;
    }
    Vehicle vehicle = Vehicle.Cast(entity);
    if (vehicle && vector.DistanceXZ(vehicle.GetOrigin(), at) > 1 && !m_Vehicles.Contains(vehicle)) m_Vehicles.Insert(vehicle);
    return true;
  }

  // The cells this vehicle, or without one this tree, stands in or too near to.
  // A road is wide enough beside its trees.
  protected void ShutCells(int side, vector stands, IEntity vehicle)
  {
    int middleA = Math.Round((stands[0] - at[0]) / CELL) + HALF;
    int middleB = Math.Round((stands[2] - at[2]) / CELL) + HALF;
    int reach = 1;
    if (vehicle) reach = 3;
    for (int a = Math.Max(middleA - reach, 0); a <= Math.Min(middleA + reach, side - 1); a++)
    {
      for (int b = Math.Max(middleB - reach, 0); b <= Math.Min(middleB + reach, side - 1); b++)
      {
        int cell = a * side + b;
        if (vector.DistanceXZ(m_Spots[cell], at) <= CELL) continue;
        if (vehicle && Stands(vehicle, m_Spots[cell])) m_Marks[cell] = SHUT;
        if (!vehicle && m_Marks[cell] != 2 && vector.DistanceXZ(m_Spots[cell], stands) < PASS_TREE) m_Marks[cell] = SHUT;
      }
    }
  }

  // The truck's middle cannot be at that spot for this vehicle.
  protected static bool Stands(notnull IEntity vehicle, vector spot)
  {
    vector mins, maxs;
    vehicle.GetBounds(mins, maxs);
    vector local = vehicle.CoordToLocal(spot);
    return local[0] > mins[0] - PASS && local[0] < maxs[0] + PASS && local[2] > mins[2] - PASS && local[2] < maxs[2] + PASS;
  }

  // Once explored: does any way from here lead off the grid?
  bool Leads()
  {
    int side = HALF * 2 + 1;
    foreach (int i, float cost : m_Costs)
    {
      if (cost == float.MAX) continue;
      if (i / side == 0 || i % side == 0 || i / side == side - 1 || i % side == side - 1) return true;
    }
    return false;
  }

  // The point to face for the drive from here to the goal, once explored: the
  // farthest one within OUT_METRES in a clear line on the cheapest way there
  // over the grid. Zero: no way.
  vector Out(notnull AIPathfindingComponent paths, vector goal)
  {
    if (m_iStart < 0) return vector.Zero;
    int side = HALF * 2 + 1;
    // Out over the edge that is best for a goal beyond it, else to the goal.
    float reach = CELL * HALF;
    bool beyond = Math.AbsFloat(goal[0] - at[0]) > reach || Math.AbsFloat(goal[2] - at[2]) > reach;
    int last = -1;
    float least = float.MAX;
    foreach (int i, vector end : m_Spots)
    {
      if (m_Costs[i] == float.MAX) continue;
      float total = vector.DistanceXZ(end, goal);
      if (beyond)
      {
        int endA = i / side;
        int endB = i % side;
        if (endA > 0 && endB > 0 && endA < side - 1 && endB < side - 1) continue;
        total = total * REST + m_Costs[i];
      }
      if (total >= least) continue;
      least = total;
      last = i;
    }
    array<int> line = {};
    while (last >= 0 && last != m_iStart)
    {
      line.Insert(last);
      last = m_Back[last];
    }
    vector exit = vector.Zero;
    vector hit;
    for (int j = line.Count() - 1; j >= 0; j--)
    {
      vector ahead = m_Spots[line[j]];
      if (vector.DistanceXZ(ahead, at) > OUT_METRES || !paths.RayTrace(m_Spots[m_iStart], ahead, hit)) break;
      exit = ahead;
    }
    return exit;
  }

  // The cells roads run through, on the mesh: marked joined and queued. Their
  // points, on the mesh or not, go into m_Roads.
  protected void RoadCells(int side, notnull array<int> marks, notnull array<int> open)
  {
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (!aiWorld || !aiWorld.GetRoadNetworkManager()) return;
    float reach = CELL * HALF;
    array<BaseRoad> roads = {};
    aiWorld.GetRoadNetworkManager().GetRoadsInAABB(at - Vector(reach, 200, reach), at + Vector(reach, 200, reach), roads);
    foreach (BaseRoad road : roads)
    {
      if (!road || road.GetWidth() < ROAD_WIDTH) continue;
      array<vector> line = {};
      road.GetPoints(line);
      for (int i = 1; i < line.Count(); i++)
      {
        float span = Math.Max(vector.DistanceXZ(line[i - 1], line[i]), 0.1);
        for (float along = 0; along <= span; along += CELL)
        {
          vector point = line[i - 1] + (line[i] - line[i - 1]) * (along / span);
          int cell = Cell(side, point);
          if (cell < 0) continue;
          m_Roads.Insert(point);
          if (marks[cell] != 1) continue;
          marks[cell] = 2;
          open.Insert(cell);
        }
      }
    }
  }
}

// A truck with its driver at the wheel that stands still for STILL_SECONDS, or
// stays within METRES of one place for SECONDS, is jammed. The game spawns
// every starting vehicle facing north, wherever its place is: nose against a
// house or a wall, the driver AI backs off a few metres and drives into it
// again, for minutes. It does reverse for a move to a point close behind, so
// each jam is answered with one such move, and from the second on with a road
// close by to drive to next: its way to the goal may lead back into the same
// place, the way from the road need not (StavkaHqLogistics.BackOff).
class StavkaHqTruckJam
{
  static const float METRES = 8;
  // Long enough for a turn in several moves: cut short, it starts over.
  static const float SECONDS = 45;
  // Before the game's own STUCK, which orders the crew out (seen from 12 s
  // after a truck stopped for good).
  static const float STILL_METRES = 1;
  static const float STILL_SECONDS = 8;
  // The least time a back-off gets to show.
  static const float TRY_SECONDS = 12;
  static const int TRIES = 6;
  // And the longest it keeps its squad and its site at one place: a crew the
  // game puts out each time may need minutes to board again.
  static const float HELD_SECONDS = 600;
  // This far from where it first jammed, the truck is free again.
  static const float FREE_METRES = 60;
  // Within the driver's own limit for reversing (seen: it backs up to a point
  // 15 m behind, and turns round, or tries to, for one at 25 m).
  static const float BACK_METRES = 15;
  static const float BACK_RADIUS = 3;
  // The road to make for is at least this far off, more on later tries.
  static const float ROAD_METRES = 20;
  static const float ROAD_REACH = 120;
  static const float ROAD_RADIUS = 6;

  vector anchor;
  float anchorAt = -1;
  vector still;
  float stillAt = -1;
  float triedAt = -1;
  vector first;
  float firstAt;
  int tries;

  // A new drive order: the clock starts again, the tries stay spent. It runs
  // from the order on: a truck that never moves off is jammed as soon as its
  // time to start is over (Starting). The game's STUCK often comes in the 8 s
  // after that.
  void Restart(vector position, float now)
  {
    anchorAt = -1;
    still = position;
    stillAt = now;
  }

  // The leg is over: what the truck jammed at on it is behind it.
  void Forget()
  {
    tries = 0;
  }

  // Seconds in which the truck was not to move (it waits at a gate) are none
  // of the time it has to get free.
  void Waited(float seconds)
  {
    if (tries > 0) firstAt += seconds;
  }

  // Once a second on a crewed drive: 0 fine, 1 jammed, 2 jammed again with
  // every try or its time spent. stuck: the game gave up on it here, so it is jammed.
  int Observe(vector position, float now, bool stuck)
  {
    if (tries > 0 && vector.DistanceXZ(position, first) > FREE_METRES) tries = 0;
    if (stillAt < 0 || vector.DistanceXZ(position, still) > STILL_METRES)
    {
      still = position;
      stillAt = now;
    }
    if (anchorAt < 0 || vector.DistanceXZ(position, anchor) > METRES)
    {
      anchor = position;
      anchorAt = now;
    }
    if (!stuck && now - anchorAt < SECONDS && now - stillAt < STILL_SECONDS) return 0;
    if (tries > 0 && now - triedAt < TRY_SECONDS) return 0;
    Restart(position, now);
    triedAt = now;
    if (Spent(position, now)) return 2;
    if (tries == 0)
    {
      first = position;
      firstAt = now;
    }
    tries++;
    return 1;
  }

  // Jammed there once more, it is given up.
  bool Spent(vector position, float now)
  {
    if (tries == 0 || vector.DistanceXZ(position, first) > FREE_METRES) return false;
    return tries >= TRIES || now - firstAt >= HELD_SECONDS;
  }

  // The point to back off to: straight behind, or up to 30 degrees to either
  // side or nearer when no clear navmesh ray leads there from the truck; with
  // none, the first of them that is on the navmesh at all.
  static vector Behind(notnull IEntity truck, AIPathfindingComponent paths)
  {
    vector back = truck.GetWorldTransformAxis(2) * -1;
    back[1] = 0;
    back.Normalize();
    vector straight = Ground(truck.GetOrigin() + back * BACK_METRES);
    if (!paths) return straight;
    vector from;
    bool placed = paths.GetClosestPositionOnNavmesh(truck.GetOrigin(), "6 6 6", from);
    vector meshed = vector.Zero;
    array<float> metres = {BACK_METRES, BACK_METRES - 4};
    array<float> turns = {0, 15, -15, 30, -30};
    foreach (float far : metres)
    {
      foreach (float turn : turns)
      {
        vector point = Ground(truck.GetOrigin() + StavkaHqConstruction.Rotate(back, turn) * far);
        vector snapped;
        if (!paths.GetClosestPositionOnNavmesh(point, "1 4 1", snapped)) continue;
        if (meshed == vector.Zero) meshed = point;
        vector hit;
        if (placed && paths.RayTrace(from, snapped, hit)) return point;
      }
    }
    if (meshed != vector.Zero) return meshed;
    return straight;
  }

  // The nearest point of a road at least ROAD_METRES from the truck, twice
  // and three times that on later tries, and none behind mines of the map.
  // False on the first try, or with no such road.
  bool Road(notnull IEntity truck, out vector best)
  {
    if (tries < 2) return false;
    SCR_AIWorld aiWorld = SCR_AIWorld.Cast(GetGame().GetAIWorld());
    if (!aiWorld || !aiWorld.GetRoadNetworkManager()) return false;
    vector from = truck.GetOrigin();
    float least = ROAD_METRES * Math.Floor(tries / 2);
    float nearest = ROAD_REACH;
    array<vector> mines = {};
    StavkaHqRoads.MinesNear(from, ROAD_REACH, mines);
    array<BaseRoad> roads = {};
    aiWorld.GetRoadNetworkManager().GetRoadsInAABB(from - Vector(ROAD_REACH, 50, ROAD_REACH), from + Vector(ROAD_REACH, 50, ROAD_REACH), roads);
    foreach (BaseRoad road : roads)
    {
      if (!road || road.GetWidth() < StavkaHqSiteWay.ROAD_WIDTH) continue;
      array<vector> line = {};
      road.GetPoints(line);
      foreach (vector point : line)
      {
        float metres = vector.DistanceXZ(point, from);
        if (metres < least || metres >= nearest || StavkaHqRoads.Crosses(mines, from, point)) continue;
        nearest = metres;
        best = point;
      }
    }
    return nearest < ROAD_REACH;
  }

  protected static vector Ground(vector point)
  {
    point[1] = GetGame().GetWorld().GetSurfaceY(point[0], point[2]);
    return point;
  }
}
