import { Injectable, computed, inject, signal } from '@angular/core';
import { LivePlayerService } from './live-player.service';
import { gameWorldToLngLat, lngLatToGameWorld, worldDistanceMeters } from '../utils/coordinates';

export interface RoadGraphEdge {
  to: number;
  dist: number;
}

export interface RoadGraphData {
  nodes: [number, number, number?][]; // [lng, lat, z?]
  edges: [number, number, number][]; // [fromIdx, toIdx, distMeters]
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

  readonly routeCoords3d = computed<[number, number, number][]>(() => {
    const start = this.effectiveStart();
    const dest = this.destination();
    if (!start || !dest) return [];

    if (this.roadGraphLoaded() && this.nodes.length > 0) {
      const roadPath = this.findRoadPath(start, dest);
      if (roadPath.length >= 2) {
        return this.smoothPath3d(roadPath);
      }
    }
    const zStart = this.livePlayer.telemetry()?.z ?? 0;
    return [
      [start[0], start[1], zStart],
      [dest[0], dest[1], zStart],
    ];
  });

  readonly routeCoords = computed<[number, number][]>(() =>
    this.routeCoords3d().map(([lng, lat]) => [lng, lat])
  );

  readonly routeWorldPoints3d = computed<[number, number, number][]>(() =>
    this.routeCoords3d().map(([lng, lat, z]) => {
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

  readonly routeDistanceMeters = computed<number>(() => {
    const pts = this.routeCoords();
    if (pts.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += worldDistanceMeters(pts[i - 1], pts[i]);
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
      for (const [u, v, d] of data.edges) {
        if (u >= 0 && u < this.nodes.length && v >= 0 && v < this.nodes.length) {
          this.adj[u].push({ to: v, dist: d });
          this.adj[v].push({ to: u, dist: d });
        }
      }
      this.roadGraphLoaded.set(true);
    } catch {
      // Optional road graph not present yet; direct routing remains active.
    }
  }

  private getNearestRoadZ(pt: [number, number]): number {
    if (!this.roadGraphLoaded() || this.nodes.length === 0) return 0;
    const idx = this.findNearestNode(pt);
    return idx >= 0 ? this.nodes[idx][2] : 0;
  }

  private findNearestNode(pt: [number, number]): number {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d = worldDistanceMeters(pt, [n[0], n[1]]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findRoadPath(start: [number, number], dest: [number, number]): [number, number, number][] {
    const startIdx = this.findNearestNode(start);
    const goalIdx = this.findNearestNode(dest);
    if (startIdx < 0 || goalIdx < 0) return [];
    if (startIdx === goalIdx) {
      const n = this.nodes[startIdx];
      return [
        [start[0], start[1], n[2]],
        n,
        [dest[0], dest[1], n[2]],
      ];
    }

    const n = this.nodes.length;
    const gScore = new Float64Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    const goalNode = this.nodes[goalIdx];
    const startNode = this.nodes[startIdx];
    gScore[startIdx] = 0;
    const heapIdx: number[] = [startIdx];
    const heapF: number[] = [worldDistanceMeters([startNode[0], startNode[1]], [goalNode[0], goalNode[1]])];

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

    let found = false;
    while (heapIdx.length > 0) {
      const cur = popHeap();

      if (cur === goalIdx) {
        found = true;
        break;
      }
      if (closed[cur]) continue;
      closed[cur] = 1;

      const neighbors = this.adj[cur];
      for (let i = 0; i < neighbors.length; i++) {
        const edge = neighbors[i];
        if (closed[edge.to]) continue;
        const tentativeG = gScore[cur] + edge.dist;
        if (tentativeG < gScore[edge.to]) {
          cameFrom[edge.to] = cur;
          gScore[edge.to] = tentativeG;
          const nb = this.nodes[edge.to];
          const h = worldDistanceMeters([nb[0], nb[1]], [goalNode[0], goalNode[1]]);
          pushHeap(edge.to, tentativeG + h);
        }
      }
    }

    if (!found) return [];

    const path: [number, number, number][] = [];
    let curr = goalIdx;
    while (curr !== -1) {
      path.push(this.nodes[curr]);
      curr = cameFrom[curr];
    }
    path.reverse();

    const firstZ = path[0][2];
    const lastZ = path[path.length - 1][2];
    return [
      [start[0], start[1], this.manualStart() ? firstZ : (this.livePlayer.telemetry()?.z ?? firstZ)],
      ...path,
      [dest[0], dest[1], lastZ],
    ];
  }

  /** Simplifies grid staircases (RDP ~8m) and fillets only near corners (max 12m radius) so straight roads stay straight. */
  private smoothPath3d(raw: [number, number, number][]): [number, number, number][] {
    if (raw.length <= 2) return raw;

    // 1. Ramer-Douglas-Peucker simplification (8m tolerance in world space)
    const worldPts = raw.map(([lng, lat, z]) => {
      const [x, y] = lngLatToGameWorld(lng, lat);
      return { lng, lat, x, y, z };
    });

    const keep = new Uint8Array(worldPts.length);
    keep[0] = 1;
    keep[worldPts.length - 1] = 1;
    const stack: [number, number][] = [[0, worldPts.length - 1]];
    const tolSq = 8 * 8;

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

    // 2. Bounded-radius corner filleting (only smooths within ~12m of corners)
    const maxFilletMeters = 12;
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
      // Nearly straight (< ~10 deg turn): keep straight without fillet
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
