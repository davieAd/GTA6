import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { LivePlayerService } from './live-player.service';
import { gameWorldToLngLat, worldDistanceMeters } from '../utils/coordinates';

export interface RoadGraphNode {
  id: number;
  lng: number;
  lat: number;
}

export interface RoadGraphEdge {
  to: number;
  dist: number;
}

export interface RoadGraphData {
  nodes: [number, number][]; // [lng, lat]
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

  private nodes: [number, number][] = [];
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

  readonly routeCoords = computed<[number, number][]>(() => {
    const start = this.effectiveStart();
    const dest = this.destination();
    if (!start || !dest) return [];

    if (this.roadGraphLoaded() && this.nodes.length > 0) {
      const roadPath = this.findRoadPath(start, dest);
      if (roadPath.length >= 2) {
        return roadPath;
      }
    }
    return [start, dest];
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

      this.nodes = data.nodes;
      this.adj = Array.from({ length: data.nodes.length }, () => []);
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

  private findNearestNode(pt: [number, number]): number {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const d = worldDistanceMeters(pt, this.nodes[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findRoadPath(start: [number, number], dest: [number, number]): [number, number][] {
    const startIdx = this.findNearestNode(start);
    const goalIdx = this.findNearestNode(dest);
    if (startIdx < 0 || goalIdx < 0) return [];
    if (startIdx === goalIdx) return [start, this.nodes[startIdx], dest];

    const n = this.nodes.length;
    const gScore = new Float64Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    gScore[startIdx] = 0;
    const heapIdx: number[] = [startIdx];
    const heapF: number[] = [worldDistanceMeters(this.nodes[startIdx], this.nodes[goalIdx])];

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
          const h = worldDistanceMeters(this.nodes[edge.to], this.nodes[goalIdx]);
          pushHeap(edge.to, tentativeG + h);
        }
      }
    }

    if (!found) return [];

    const path: [number, number][] = [];
    let curr = goalIdx;
    while (curr !== -1) {
      path.push(this.nodes[curr]);
      curr = cameFrom[curr];
    }
    path.reverse();
    return [start, ...path, dest];
  }
}
