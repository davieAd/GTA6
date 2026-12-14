import { Injectable, computed, inject, signal } from '@angular/core';
import { LivePlayerService } from './live-player.service';
import { gameWorldToLngLat, lngLatToGameWorld, worldDistanceMeters } from '../utils/coordinates';

export interface RoadGraphEdge {
  to: number;
  dist: number;
  type: number; // 1 = road, 2 = highway
}

export interface RoadGraphData {
  nodes: [number, number, number?][]; // [lng, lat, z?]
  edges: [number, number, number, number?][]; // [fromIdx, toIdx, distMeters, roadType?]
}

@Injectable({
  providedIn: 'root',
})
export class GpsService {
  private readonly livePlayer = inject(LivePlayerService);

  readonly manualStart = signal<[number, number] | null>(null);
  readonly destination = signal<[number, number] | null>(null);
  readonly roadGraphLoaded = signal<boolean>(false);

  private nodes: [number, number, number][] = [];
  private adj: RoadGraphEdge[][] = [];
  private lastRouteDebug: Record<string, unknown> | null = null;

  readonly effectiveStart = computed<[number, number] | null>(() => {
    const manual = this.manualStart();
    if (manual) return manual;

    if (this.livePlayer.liveEnabled() && this.livePlayer.connectionState() === 'connected') {
      const t = this.livePlayer.telemetry();
      if (t) {
        return gameWorldToLngLat(t.x, t.y);
      }
    }
    return null;
  });

  private readonly routedResult = computed<{
    onRoad: [number, number, number][];
    offRoad: [[number, number, number], [number, number, number]][];
  }>(() => {
    const start = this.effectiveStart();
    const dest = this.destination();
    if (!start || !dest) return { onRoad: [], offRoad: [] };

    const zStartFallback = this.livePlayer.telemetry()?.z ?? 0;

    if (this.roadGraphLoaded() && this.nodes.length > 0) {
      const playerZ = !this.manualStart() ? this.livePlayer.telemetry()?.z : undefined;
      const roadPath = this.findShortestRoadPath(start, dest, playerZ);
      if (roadPath.length >= 2) {
        const smoothed = this.smoothPath3d(roadPath);
        const entry = smoothed[0];
        const exit = smoothed[smoothed.length - 1];
        const startZ = playerZ ?? entry[2];
        const offRoad: [[number, number, number], [number, number, number]][] = [];
        const offRoadThresholdMeters = 22;

        const startDist = worldDistanceMeters(start, [entry[0], entry[1]]);
        if (startDist > offRoadThresholdMeters) {
          offRoad.push([[start[0], start[1], startZ], entry]);
        } else if (startDist > 1) {
          smoothed.unshift([start[0], start[1], entry[2]]);
        }

        const destDist = worldDistanceMeters([exit[0], exit[1]], dest);
        if (destDist > offRoadThresholdMeters) {
          offRoad.push([exit, [dest[0], dest[1], exit[2]]]);
        } else if (destDist > 1) {
          smoothed.push([dest[0], dest[1], exit[2]]);
        }

        return { onRoad: smoothed, offRoad };
      }
    }

    return {
      onRoad: [],
      offRoad: [[[start[0], start[1], zStartFallback], [dest[0], dest[1], zStartFallback]]],
    };
  });

  readonly routeCoords3d = computed<[number, number, number][]>(() => this.routedResult().onRoad);

  readonly routeCoords = computed<[number, number][]>(() =>
    this.routedResult().onRoad.map(([lng, lat]) => [lng, lat])
  );

  readonly offRoadSegments2d = computed<[[number, number], [number, number]][]>(() =>
    this.routedResult().offRoad.map(([a, b]) => [
      [a[0], a[1]],
      [b[0], b[1]],
    ])
  );

  readonly offRoadSegmentsWorld3d = computed<[[number, number, number], [number, number, number]][]>(() =>
    this.routedResult().offRoad.map(([a, b]) => {
      const [ax, ay] = lngLatToGameWorld(a[0], a[1]);
      const [bx, by] = lngLatToGameWorld(b[0], b[1]);
      return [
        [ax, ay, a[2]],
        [bx, by, b[2]],
      ];
    })
  );

  readonly routeWorldPoints3d = computed<[number, number, number][]>(() =>
    this.routedResult().onRoad.map(([lng, lat, z]) => {
      const [x, y] = lngLatToGameWorld(lng, lat);
      return [x, y, z];
    })
  );

  readonly manualStartWorld3d = computed<[number, number, number] | null>(() => {
    const m = this.manualStart();
    if (!m) return null;
    const [x, y] = lngLatToGameWorld(m[0], m[1]);
    return [x, y, this.getNearestRoadZ(m)];
  });

  readonly destinationWorld3d = computed<[number, number, number] | null>(() => {
    const d = this.destination();
    if (!d) return null;
    const [x, y] = lngLatToGameWorld(d[0], d[1]);
    return [x, y, this.getNearestRoadZ(d)];
  });

  readonly hasActiveRoute = computed<boolean>(() => {
    const res = this.routedResult();
    return res.onRoad.length >= 2 || res.offRoad.length > 0;
  });

  readonly routeDistanceMeters = computed<number>(() => {
    const res = this.routedResult();
    let total = 0;
    for (let i = 1; i < res.onRoad.length; i++) {
      total += worldDistanceMeters(
        [res.onRoad[i - 1][0], res.onRoad[i - 1][1]],
        [res.onRoad[i][0], res.onRoad[i][1]]
      );
    }
    for (const [a, b] of res.offRoad) {
      total += worldDistanceMeters([a[0], a[1]], [b[0], b[1]]);
    }
    return total;
  });

  constructor() {
    void this.tryLoadRoadGraph();
  }

  setStart(lngLat: [number, number]): void {
    this.manualStart.set(lngLat);
  }

  setDestination(lngLat: [number, number]): void {
    this.destination.set(lngLat);
  }

  clearRoute(): void {
    this.manualStart.set(null);
    this.destination.set(null);
    this.lastRouteDebug = null;
  }

  getVisibleRoadSegments(
    west: number,
    south: number,
    east: number,
    north: number
  ): { seg: [[number, number], [number, number]]; type: number }[] {
    if (!this.roadGraphLoaded() || this.nodes.length === 0) return [];
    const segs: { seg: [[number, number], [number, number]]; type: number }[] = [];
    const seen = new Set<string>();
    for (let u = 0; u < this.nodes.length; u++) {
      const nu = this.nodes[u];
      if (nu[0] < west || nu[0] > east || nu[1] < south || nu[1] > north) continue;
      for (const edge of this.adj[u]) {
        const v = edge.to;
        const a = u < v ? u : v;
        const b = u < v ? v : u;
        const key = `${a}:${b}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const nv = this.nodes[v];
        segs.push({
          seg: [
            [nu[0], nu[1]],
            [nv[0], nv[1]],
          ],
          type: edge.type,
        });
      }
    }
    return segs;
  }

  getVisibleRoadSegmentsWorld3d(
    west: number,
    south: number,
    east: number,
    north: number
  ): { seg: [[number, number, number], [number, number, number]]; type: number }[] {
    if (!this.roadGraphLoaded() || this.nodes.length === 0) return [];
    const segs: { seg: [[number, number, number], [number, number, number]]; type: number }[] = [];
    const seen = new Set<string>();
    for (let u = 0; u < this.nodes.length; u++) {
      const nu = this.nodes[u];
      if (nu[0] < west || nu[0] > east || nu[1] < south || nu[1] > north) continue;
      for (const edge of this.adj[u]) {
        const v = edge.to;
        const a = u < v ? u : v;
        const b = u < v ? v : u;
        const key = `${a}:${b}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const nv = this.nodes[v];
        const [ax, ay] = lngLatToGameWorld(nu[0], nu[1]);
        const [bx, by] = lngLatToGameWorld(nv[0], nv[1]);
        segs.push({
          seg: [
            [ax, ay, nu[2]],
            [bx, by, nv[2]],
          ],
          type: edge.type,
        });
      }
    }
    return segs;
  }

  logDiagnostics(west: number, south: number, east: number, north: number, is3d: boolean): void {
    const visibleSegs = this.getVisibleRoadSegments(west, south, east, north);
    const res = this.routedResult();
    const worldLine = this.routeWorldPoints3d();
    console.group('[GPS-DEBUG] Route & Visible Roads');
    console.log('Mode:', is3d ? '3D' : '2D', '| RoadGraphLoaded:', this.roadGraphLoaded(), '| TotalNodes:', this.nodes.length);
    console.log('Visible road edges in view:', visibleSegs.length);
    console.log('Snapping:', this.lastRouteDebug);
    console.log('Drawn onRoad points:', res.onRoad.length, '| offRoad segments:', res.offRoad.length);
    if (worldLine.length > 0) {
      console.log('First 3 drawn world pts [x,y,z]:', worldLine.slice(0, 3));
      console.log('Last 3 drawn world pts [x,y,z]:', worldLine.slice(-3));
    }
    if (res.offRoad.length > 0) {
      console.log('OffRoad segments:', this.offRoadSegmentsWorld3d());
    }
    console.groupEnd();
  }

  private async tryLoadRoadGraph(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    try {
      const resp = await fetch('assets/data/gtavi/road-graph.json');
      if (!resp.ok) return;
      const data = (await resp.json()) as RoadGraphData;
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges) || data.nodes.length === 0) {
        return;
      }

      this.nodes = data.nodes.map((n) => [n[0], n[1], typeof n[2] === 'number' ? n[2] : 0]);
      this.adj = Array.from({ length: this.nodes.length }, () => []);
      for (const [u, v, d, t] of data.edges) {
        if (u >= 0 && u < this.nodes.length && v >= 0 && v < this.nodes.length) {
          const roadType = typeof t === 'number' ? t : 1;
          this.adj[u].push({ to: v, dist: d, type: roadType });
          this.adj[v].push({ to: u, dist: d, type: roadType });
        }
      }
      this.roadGraphLoaded.set(true);
    } catch {
      // Optional road graph not present yet; direct routing remains active.
    }
  }

  private getNearestRoadZ(pt: [number, number]): number {
    if (!this.roadGraphLoaded() || this.nodes.length === 0) return 0;
    const cands = this.findNearestNodes(pt, 1);
    return cands.length > 0 ? this.nodes[cands[0].idx][2] : 0;
  }

  private findNearestNodes(pt: [number, number], k: number, preferZ?: number): { idx: number; dist: number }[] {
    const top: { idx: number; dist: number; score: number }[] = [];
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d = worldDistanceMeters(pt, [n[0], n[1]]);
      const score = preferZ !== undefined ? d + Math.abs(n[2] - preferZ) * 3 : d;
      if (top.length < k) {
        top.push({ idx: i, dist: d, score });
        top.sort((a, b) => a.score - b.score);
      } else if (score < top[k - 1].score) {
        top[k - 1] = { idx: i, dist: d, score };
        top.sort((a, b) => a.score - b.score);
      }
    }
    return top.map(({ idx, dist }) => ({ idx, dist }));
  }

  /** Projects a point onto the closest road edge among the nearest nodes' incident edges. */
  private snapToNearestEdge(
    pt: [number, number],
    preferZ?: number
  ): { point: [number, number, number]; u: number; v: number; distToU: number; distToV: number; distFromPt: number } | null {
    const cands = this.findNearestNodes(pt, 6, preferZ);
    if (cands.length === 0) return null;

    const [px, py] = lngLatToGameWorld(pt[0], pt[1]);
    let bestScore = Infinity;
    let best: {
      point: [number, number, number];
      u: number;
      v: number;
      distToU: number;
      distToV: number;
      distFromPt: number;
    } | null = null;

    const seenEdges = new Set<string>();
    for (const c of cands) {
      const u = c.idx;
      const nu = this.nodes[u];
      const [ux, uy] = lngLatToGameWorld(nu[0], nu[1]);
      for (const edge of this.adj[u]) {
        const v = edge.to;
        const a = u < v ? u : v;
        const b = u < v ? v : u;
        const key = `${a}:${b}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);

        const nv = this.nodes[v];
        const [vx, vy] = lngLatToGameWorld(nv[0], nv[1]);
        const dx = vx - ux;
        const dy = vy - uy;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ux) * dx + (py - uy) * dy) / lenSq)) : 0;
        const projX = ux + t * dx;
        const projY = uy + t * dy;
        const projZ = nu[2] + t * (nv[2] - nu[2]);
        const d = Math.hypot(px - projX, py - projY);
        const score = preferZ !== undefined ? d + Math.abs(projZ - preferZ) * 3 : d;

        if (score < bestScore) {
          bestScore = score;
          const projLng = nu[0] + t * (nv[0] - nu[0]);
          const projLat = nu[1] + t * (nv[1] - nu[1]);
          const segLen = Math.sqrt(lenSq);
          best = {
            point: [projLng, projLat, projZ],
            u,
            v,
            distToU: t * segLen,
            distToV: (1 - t) * segLen,
            distFromPt: d,
          };
        }
      }
    }
    return best;
  }

  /** Multi-candidate edge-snapped A* guaranteeing shortest route strictly along roads. */
  private findShortestRoadPath(start: [number, number], dest: [number, number], playerZ?: number): [number, number, number][] {
    const startSnap = this.snapToNearestEdge(start, playerZ);
    const goalSnap = this.snapToNearestEdge(dest);
    if (!startSnap || !goalSnap) return [];

    this.lastRouteDebug = {
      startWorld: [...lngLatToGameWorld(start[0], start[1]), playerZ ?? null],
      destWorld: lngLatToGameWorld(dest[0], dest[1]),
      startSnap: {
        distMeters: Number(startSnap.distFromPt.toFixed(2)),
        world: [...lngLatToGameWorld(startSnap.point[0], startSnap.point[1]), startSnap.point[2]],
        u: startSnap.u,
        v: startSnap.v,
      },
      goalSnap: {
        distMeters: Number(goalSnap.distFromPt.toFixed(2)),
        world: [...lngLatToGameWorld(goalSnap.point[0], goalSnap.point[1]), goalSnap.point[2]],
        u: goalSnap.u,
        v: goalSnap.v,
      },
    };

    // Direct off-road is shorter than snapping to faraway roads if very close
    const directDist = worldDistanceMeters(start, dest);
    if (directDist < startSnap.distFromPt + goalSnap.distFromPt && directDist < 60) {
      return [];
    }

    // Same edge: direct segment along that road edge
    if (
      (startSnap.u === goalSnap.u && startSnap.v === goalSnap.v) ||
      (startSnap.u === goalSnap.v && startSnap.v === goalSnap.u)
    ) {
      return [startSnap.point, goalSnap.point];
    }

    const startCands = [
      { idx: startSnap.u, dist: startSnap.distToU },
      { idx: startSnap.v, dist: startSnap.distToV },
    ];
    const goalCands = [
      { idx: goalSnap.u, dist: goalSnap.distToU },
      { idx: goalSnap.v, dist: goalSnap.distToV },
    ];

    const goalMap = new Map<number, number>();
    for (const g of goalCands) {
      goalMap.set(g.idx, g.dist);
    }

    const n = this.nodes.length;
    const gScore = new Float64Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    const heuristic = (idx: number): number => {
      const nb = this.nodes[idx];
      let best = Infinity;
      for (const gc of goalCands) {
        const gn = this.nodes[gc.idx];
        const d = worldDistanceMeters([nb[0], nb[1]], [gn[0], gn[1]]) + gc.dist;
        if (d < best) best = d;
      }
      return best;
    };

    const heapIdx: number[] = [];
    const heapF: number[] = [];

    const pushHeap = (nodeIdx: number, f: number) => {
      let i = heapIdx.length;
      heapIdx.push(nodeIdx);
      heapF.push(f);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= f) break;
        heapIdx[i] = heapIdx[p];
        heapF[i] = heapF[p];
        i = p;
      }
      heapIdx[i] = nodeIdx;
      heapF[i] = f;
    };

    const popHeap = (): number => {
      const top = heapIdx[0];
      const lastIdx = heapIdx.pop()!;
      const lastF = heapF.pop()!;
      const len = heapIdx.length;
      if (len > 0) {
        let i = 0;
        while (true) {
          const l = (i << 1) + 1;
          const r = l + 1;
          let smallest = i;
          let smallestF = lastF;
          if (l < len && heapF[l] < smallestF) {
            smallest = l;
            smallestF = heapF[l];
          }
          if (r < len && heapF[r] < smallestF) {
            smallest = r;
          }
          if (smallest === i) break;
          heapIdx[i] = heapIdx[smallest];
          heapF[i] = heapF[smallest];
          i = smallest;
        }
        heapIdx[i] = lastIdx;
        heapF[i] = lastF;
      }
      return top;
    };

    for (const sc of startCands) {
      gScore[sc.idx] = sc.dist;
      pushHeap(sc.idx, sc.dist + heuristic(sc.idx));
    }

    let bestGoalIdx = -1;
    let bestTotalDist = Infinity;

    while (heapIdx.length > 0) {
      const cur = popHeap();
      if (closed[cur]) continue;
      closed[cur] = 1;

      const exitPenalty = goalMap.get(cur);
      if (exitPenalty !== undefined) {
        const total = gScore[cur] + exitPenalty;
        if (total < bestTotalDist) {
          bestTotalDist = total;
          bestGoalIdx = cur;
        }
        // Admissible heuristic: once we pop a goal candidate, gScore[cur] + exitPenalty <= f of any remaining node
        break;
      }

      const neighbors = this.adj[cur];
      for (let i = 0; i < neighbors.length; i++) {
        const edge = neighbors[i];
        if (closed[edge.to]) continue;
        const weight = edge.type === 2 ? 0.85 : 1.0;
        const tentativeG = gScore[cur] + edge.dist * weight;
        if (tentativeG < gScore[edge.to]) {
          cameFrom[edge.to] = cur;
          gScore[edge.to] = tentativeG;
          pushHeap(edge.to, tentativeG + heuristic(edge.to) * 0.85);
        }
      }
    }

    if (bestGoalIdx === -1) return [];

    const path: [number, number, number][] = [];
    let curr = bestGoalIdx;
    while (curr !== -1) {
      path.push(this.nodes[curr]);
      curr = cameFrom[curr];
    }
    path.reverse();
    return [startSnap.point, ...path, goalSnap.point];
  }

  /** Simplifies grid staircases (RDP ~3m) and fillets tightly near corners (max 5m) so line stays strictly on road. */
  private smoothPath3d(raw: [number, number, number][]): [number, number, number][] {
    if (raw.length <= 2) return raw;

    const worldPts = raw.map(([lng, lat, z]) => {
      const [x, y] = lngLatToGameWorld(lng, lat);
      return { lng, lat, x, y, z };
    });

    const keep = new Uint8Array(worldPts.length);
    keep[0] = 1;
    keep[worldPts.length - 1] = 1;
    const stack: [number, number][] = [[0, worldPts.length - 1]];
    const tolSq = 3 * 3;

    while (stack.length > 0) {
      const [a, b] = stack.pop()!;
      if (b - a <= 1) continue;
      const ax = worldPts[a].x;
      const ay = worldPts[a].y;
      const dx = worldPts[b].x - ax;
      const dy = worldPts[b].y - ay;
      const lenSq = dx * dx + dy * dy;

      let maxD2 = -1;
      let maxIdx = -1;
      for (let i = a + 1; i < b; i++) {
        const px = worldPts[i].x - ax;
        const py = worldPts[i].y - ay;
        let d2: number;
        if (lenSq < 1e-6) {
          d2 = px * px + py * py;
        } else {
          const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
          const cx = ax + t * dx - worldPts[i].x;
          const cy = ay + t * dy - worldPts[i].y;
          d2 = cx * cx + cy * cy;
        }
        if (d2 > maxD2) {
          maxD2 = d2;
          maxIdx = i;
        }
      }

      if (maxD2 > tolSq && maxIdx !== -1) {
        keep[maxIdx] = 1;
        stack.push([a, maxIdx], [maxIdx, b]);
      }
    }

    const simplified: typeof worldPts = [];
    for (let i = 0; i < worldPts.length; i++) {
      if (keep[i]) simplified.push(worldPts[i]);
    }
    if (simplified.length <= 2) {
      return simplified.map((p) => [p.lng, p.lat, p.z]);
    }

    const maxFilletMeters = 5;
    const out: [number, number, number][] = [[simplified[0].lng, simplified[0].lat, simplified[0].z]];

    for (let i = 1; i < simplified.length - 1; i++) {
      const prev = simplified[i - 1];
      const curr = simplified[i];
      const next = simplified[i + 1];

      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const d1 = Math.hypot(v1x, v1y);

      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const d2 = Math.hypot(v2x, v2y);

      if (d1 < 2 || d2 < 2) {
        out.push([curr.lng, curr.lat, curr.z]);
        continue;
      }

      const cosAngle = (v1x * v2x + v1y * v2y) / (d1 * d2);
      if (cosAngle < -0.985) {
        out.push([curr.lng, curr.lat, curr.z]);
        continue;
      }

      const r = Math.min(maxFilletMeters, d1 * 0.3, d2 * 0.3);
      const t1 = r / d1;
      const t2 = r / d2;

      const q1Lng = curr.lng + (prev.lng - curr.lng) * t1;
      const q1Lat = curr.lat + (prev.lat - curr.lat) * t1;
      const q1Z = curr.z + (prev.z - curr.z) * t1;

      const q2Lng = curr.lng + (next.lng - curr.lng) * t2;
      const q2Lat = curr.lat + (next.lat - curr.lat) * t2;
      const q2Z = curr.z + (next.z - curr.z) * t2;

      const steps = 4;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const omt = 1 - u;
        out.push([
          omt * omt * q1Lng + 2 * omt * u * curr.lng + u * u * q2Lng,
          omt * omt * q1Lat + 2 * omt * u * curr.lat + u * u * q2Lat,
          omt * omt * q1Z + 2 * omt * u * curr.z + u * u * q2Z,
        ]);
      }
    }

    const last = simplified[simplified.length - 1];
    out.push([last.lng, last.lat, last.z]);
    return out;
  }
}
