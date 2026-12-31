import type { RoadQuery, RoadSpline, StuntRampMarker } from '../core/types';

/**
 * Road-Graph GPS Navigation & Shortest-Path Router.
 *
 * Samples the live island road splines into a lightweight undirected graph,
 * automatically stitches connector/loop junctions within `JUNCTION_LINK_M`,
 * and runs A* shortest-path routing from any player position to any landmark,
 * stunt ramp, or clicked map coordinate.
 */

export interface MapLandmark {
  id: string;
  name: string;
  kind: 'landmark' | 'town' | 'alpine' | 'canyon' | 'coast' | 'tunnel' | 'ramp';
  x: number;
  z: number;
}

export interface GpsWaypoint {
  x: number;
  z: number;
  label: string;
  kind: MapLandmark['kind'] | 'pin';
}

export interface GpsRoute {
  waypoint: GpsWaypoint;
  /** World-space polyline coordinates [x, z] from car to waypoint. */
  points: Array<[number, number]>;
  /** Total remaining road distance in meters. */
  distanceM: number;
  /** True when no road path exists and the route falls back to a direct line. */
  offRoad?: boolean;
}

interface GraphNode {
  id: number;
  x: number;
  z: number;
  edges: Array<{ to: number; w: number }>;
}

const SAMPLE_SPACING_M = 48;
const JUNCTION_LINK_M = 42;

/** Curated destinations aligned to the Amalfi Coast road network (Positano → Vietri sul Mare). */
export const ISLAND_LANDMARKS: ReadonlyArray<MapLandmark> = [
  { id: 'lm-harbor', name: 'Positano · Spiaggia Grande', kind: 'town', x: 0, z: 380 },
  { id: 'lm-campanile', name: 'Positano · Santa Maria Assunta', kind: 'town', x: 115, z: 560 },
  { id: 'lm-praiano', name: 'Praiano', kind: 'town', x: -562, z: 56 },
  { id: 'lm-furore', name: 'Furore · Fiordo', kind: 'town', x: -1113, z: -1595 },
  { id: 'lm-bridge', name: 'Viadotto della Costiera', kind: 'coast', x: 0, z: 1495 },
  { id: 'lm-lighthouse', name: 'Conca dei Marini · Capo', kind: 'coast', x: 1780, z: 980 },
  { id: 'lm-ravello', name: 'Ravello · Villa Rufolo', kind: 'alpine', x: -1120, z: -720 },
  { id: 'lm-scala', name: 'Scala', kind: 'town', x: -1520, z: -980 },
  { id: 'lm-rally-west', name: 'Agerola · Monte Lattari', kind: 'alpine', x: -1920, z: -410 },
  { id: 'lm-canyon', name: 'Tramonti', kind: 'canyon', x: 1140, z: -680 },
  { id: 'lm-rally-east', name: 'Valle delle Ferriere', kind: 'canyon', x: 1880, z: -600 },
  { id: 'lm-atrani', name: 'Atrani', kind: 'town', x: 0, z: -1000 },
  { id: 'lm-corniche', name: 'Amalfi · Cattedrale di Sant\'Andrea', kind: 'landmark', x: 0, z: -1980 },
  { id: 'lm-minori', name: 'Minori', kind: 'town', x: 1050, z: 323 },
  { id: 'lm-maiori', name: 'Maiori', kind: 'town', x: 1750, z: 323 },
  { id: 'lm-cetara', name: 'Cetara', kind: 'town', x: 1980, z: 300 },
  { id: 'lm-vietri', name: 'Vietri sul Mare', kind: 'town', x: 2230, z: 380 },
];

export class GpsRouter {
  private readonly nodes: GraphNode[] = [];
  private activeWaypoint: GpsWaypoint | null = null;
  private activeRoute: GpsRoute | null = null;
  private lastBuildCount = -1;

  constructor(private readonly roads: RoadQuery) {
    this.rebuildIfNeeded();
  }

  private rebuildIfNeeded(): void {
    const splines = this.roads.splines;
    if (splines.length === this.lastBuildCount && this.nodes.length > 0) return;
    this.lastBuildCount = splines.length;
    this.nodes.length = 0;

    // 1) Sample every spline into evenly spaced nodes with sequential edges.
    for (let sIdx = 0; sIdx < splines.length; sIdx++) {
      const sp = splines[sIdx];
      const samples = sp.samples;
      if (samples.length < 2) continue;
      const startId = this.nodes.length;
      let prevId = -1;
      let prevX = 0;
      let prevZ = 0;
      let acc = 0;

      for (let i = 0; i < samples.length; i++) {
        const pt = samples[i].point;
        const isEnd = i === samples.length - 1;
        if (i > 0) {
          const prevPt = samples[i - 1].point;
          acc += Math.hypot(pt.x - prevPt.x, pt.z - prevPt.z);
        }
        if (i === 0 || acc >= SAMPLE_SPACING_M || isEnd) {
          const id = this.nodes.length;
          const node: GraphNode = { id, x: pt.x, z: pt.z, edges: [] };
          this.nodes.push(node);
          if (prevId >= 0) {
            const w = Math.hypot(pt.x - prevX, pt.z - prevZ);
            this.nodes[prevId].edges.push({ to: id, w });
            node.edges.push({ to: prevId, w });
          }
          prevId = id;
          prevX = pt.x;
          prevZ = pt.z;
          acc = 0;
        }
      }

      if (sp.closed && prevId > startId) {
        const first = this.nodes[startId];
        const last = this.nodes[prevId];
        const w = Math.hypot(first.x - last.x, first.z - last.z);
        last.edges.push({ to: startId, w });
        first.edges.push({ to: prevId, w });
      }
    }

    // 2) Stitch junctions across loops and connectors within JUNCTION_LINK_M.
    const cell = 60;
    const grid = new Map<number, number[]>();
    const key = (cx: number, cz: number): number => ((cx + 1024) << 12) | (cz + 1024);
    for (const n of this.nodes) {
      const cx = Math.floor(n.x / cell);
      const cz = Math.floor(n.z / cell);
      const k = key(cx, cz);
      let list = grid.get(k);
      if (!list) {
        list = [];
        grid.set(k, list);
      }
      list.push(n.id);
    }

    const maxD2 = JUNCTION_LINK_M * JUNCTION_LINK_M;
    for (const a of this.nodes) {
      const cx = Math.floor(a.x / cell);
      const cz = Math.floor(a.z / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = grid.get(key(cx + ox, cz + oz));
          if (!bucket) continue;
          for (let j = 0; j < bucket.length; j++) {
            const bid = bucket[j];
            if (bid <= a.id) continue;
            // Skip immediate neighbors on the same spline sequence
            if (bid - a.id <= 2) continue;
            const b = this.nodes[bid];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const d2 = dx * dx + dz * dz;
            if (d2 <= maxD2) {
              const w = Math.sqrt(d2);
              a.edges.push({ to: b.id, w });
              b.edges.push({ to: a.id, w });
            }
          }
        }
      }
    }
  }

  private nearestNode(x: number, z: number): GraphNode | null {
    if (this.nodes.length === 0) return null;
    let best = this.nodes[0];
    let bestD2 = (best.x - x) ** 2 + (best.z - z) ** 2;
    for (let i = 1; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d2 = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = n;
      }
    }
    return best;
  }

  /** Compute A* shortest path along the road network between two world points. */
  computeRoute(fromX: number, fromZ: number, waypoint: GpsWaypoint): GpsRoute {
    this.rebuildIfNeeded();
    const start = this.nearestNode(fromX, fromZ);
    const goal = this.nearestNode(waypoint.x, waypoint.z);
    if (!start || !goal || start.id === goal.id) {
      return {
        waypoint,
        points: [[fromX, fromZ], [waypoint.x, waypoint.z]],
        distanceM: Math.hypot(waypoint.x - fromX, waypoint.z - fromZ),
        offRoad: true,
      };
    }

    const nCount = this.nodes.length;
    const gScore = new Float32Array(nCount);
    const fScore = new Float32Array(nCount);
    const cameFrom = new Int32Array(nCount);
    const inOpen = new Uint8Array(nCount);
    const closed = new Uint8Array(nCount);
    gScore.fill(Infinity);
    fScore.fill(Infinity);
    cameFrom.fill(-1);

    const open: number[] = [start.id];
    inOpen[start.id] = 1;
    gScore[start.id] = 0;
    fScore[start.id] = Math.hypot(goal.x - start.x, goal.z - start.z);

    let found = false;
    while (open.length > 0) {
      // Pop node with lowest fScore (graph has ~450 nodes -> very fast)
      let bestIdx = 0;
      let bestF = fScore[open[0]];
      for (let i = 1; i < open.length; i++) {
        const f = fScore[open[i]];
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const curId = open[bestIdx];
      open[bestIdx] = open[open.length - 1];
      open.pop();
      inOpen[curId] = 0;

      if (curId === goal.id) {
        found = true;
        break;
      }
      closed[curId] = 1;
      const cur = this.nodes[curId];
      for (let e = 0; e < cur.edges.length; e++) {
        const edge = cur.edges[e];
        if (closed[edge.to]) continue;
        const tentative = gScore[curId] + edge.w;
        if (tentative < gScore[edge.to]) {
          cameFrom[edge.to] = curId;
          gScore[edge.to] = tentative;
          const nb = this.nodes[edge.to];
          fScore[edge.to] = tentative + Math.hypot(goal.x - nb.x, goal.z - nb.z);
          if (!inOpen[edge.to]) {
            open.push(edge.to);
            inOpen[edge.to] = 1;
          }
        }
      }
    }

    if (!found) {
      return {
        waypoint,
        points: [[fromX, fromZ], [waypoint.x, waypoint.z]],
        distanceM: Math.hypot(waypoint.x - fromX, waypoint.z - fromZ),
        offRoad: true,
      };
    }

    const rev: Array<[number, number]> = [[waypoint.x, waypoint.z]];
    let cur = goal.id;
    while (cur !== -1) {
      const node = this.nodes[cur];
      rev.push([node.x, node.z]);
      if (cur === start.id) break;
      cur = cameFrom[cur];
    }
    rev.push([fromX, fromZ]);
    rev.reverse();

    let dist = 0;
    for (let i = 1; i < rev.length; i++) {
      dist += Math.hypot(rev[i][0] - rev[i - 1][0], rev[i][1] - rev[i - 1][1]);
    }
    return { waypoint, points: rev, distanceM: dist };
  }

  /** Set active GPS destination and compute initial route. */
  setWaypoint(fromX: number, fromZ: number, waypoint: GpsWaypoint | null): GpsRoute | null {
    this.activeWaypoint = waypoint;
    if (!waypoint) {
      this.activeRoute = null;
      return null;
    }
    this.activeRoute = this.computeRoute(fromX, fromZ, waypoint);
    return this.activeRoute;
  }

  getWaypoint(): GpsWaypoint | null {
    return this.activeWaypoint;
  }

  getRoute(): GpsRoute | null {
    return this.activeRoute;
  }

  /**
   * Update distance & reroute smoothly when the player advances or deviates.
   * Returns `{ arrived: true, label }` once within 32m of the destination.
   */
  update(px: number, pz: number): { arrived: boolean; label: string } | null {
    if (!this.activeWaypoint) return null;
    const directD = Math.hypot(this.activeWaypoint.x - px, this.activeWaypoint.z - pz);
    if (directD < 34) {
      const label = this.activeWaypoint.label;
      this.activeWaypoint = null;
      this.activeRoute = null;
      return { arrived: true, label };
    }
    // Recompute route cleanly every update call (fast on ~450 nodes, throttled in caller)
    this.activeRoute = this.computeRoute(px, pz, this.activeWaypoint);
    return null;
  }

  /** Return all selectable pins (landmarks, rock tunnels, and stunt ramps) for the full map UI. */
  getAllPins(
    ramps: readonly StuntRampMarker[],
    tunnels: ReadonlyArray<{ id: string; name: string; points: Array<[number, number]> }> = [],
  ): MapLandmark[] {
    const out: MapLandmark[] = [...ISLAND_LANDMARKS];
    for (const t of tunnels) {
      if (t.points.length === 0) continue;
      const mid = t.points[Math.floor(t.points.length * 0.5)];
      out.push({
        id: `tunnel-${t.id}`,
        name: t.name,
        kind: 'tunnel',
        x: mid[0],
        z: mid[1],
      });
    }
    for (const r of ramps) {
      out.push({
        id: `ramp-${r.id}`,
        name: r.name,
        kind: 'ramp',
        x: r.x,
        z: r.z,
      });
    }
    return out;
  }

  /** Return nearest road point + heading yaw for safe Fast Travel drops. */
  nearestRoadPose(x: number, z: number): { x: number; z: number; yaw: number } {
    const splines: readonly RoadSpline[] = this.roads.splines;
    let bestD2 = Infinity;
    let bx = x;
    let bz = z;
    let yaw = 0;
    for (const sp of splines) {
      const samples = sp.samples;
      for (let i = 0; i < samples.length; i++) {
        const pt = samples[i].point;
        const dx = pt.x - x;
        const dz = pt.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bx = pt.x;
          bz = pt.z;
          if (samples.length < 2) {
            yaw = 0;
          } else if (!sp.closed && i === samples.length - 1) {
            // Open splines have no wrap-around edge: head into the last
            // sample from the previous one instead of pointing back to start.
            const prev = samples[i - 1].point;
            yaw = Math.atan2(pt.x - prev.x, pt.z - prev.z);
          } else {
            const next = samples[(i + 1) % samples.length].point;
            yaw = Math.atan2(next.x - pt.x, next.z - pt.z);
          }
        }
      }
    }
    return { x: bx, z: bz, yaw };
  }
}
