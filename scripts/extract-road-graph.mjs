import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GTAVI_GRID = {
  baseZoom: 8,
  origin: [127, 127],
  left: -15872,
  top: 13312,
  size: 24576,
};

function gameWorldToLngLat(x, y) {
  const n = 2 ** GTAVI_GRID.baseZoom;
  const r = (GTAVI_GRID.origin[0] + (x - GTAVI_GRID.left) / GTAVI_GRID.size) / n;
  const i = (GTAVI_GRID.origin[1] + (GTAVI_GRID.top - y) / GTAVI_GRID.size) / n;
  return [
    Number((r * 360 - 180).toFixed(6)),
    Number(((Math.atan(Math.sinh(Math.PI * (1 - 2 * i))) * 180) / Math.PI).toFixed(6)),
  ];
}

await MeshoptDecoder.ready;

const gzPath = path.join(ROOT_DIR, 'src/assets/tiles/native-3d-v3/geometry.glb.gz');
const glb = zlib.gunzipSync(fs.readFileSync(gzPath));

const jsonLen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
const binChunkOffset = 20 + jsonLen;
const binLen = glb.readUInt32LE(binChunkOffset);
const bin = glb.subarray(binChunkOffset + 8, binChunkOffset + 8 + binLen);

function getBufferViewData(bvIndex) {
  const bv = gltf.bufferViews[bvIndex];
  const ext = bv.extensions?.EXT_meshopt_compression;
  if (ext) {
    const src = bin.subarray(ext.byteOffset || 0, (ext.byteOffset || 0) + ext.byteLength);
    const dst = new Uint8Array(ext.count * ext.byteStride);
    MeshoptDecoder.decodeGltfBuffer(dst, ext.count, ext.byteStride, src, ext.mode, ext.filter || 'NONE');
    return dst;
  }
  const offset = bv.byteOffset || 0;
  return bin.subarray(offset, offset + bv.byteLength);
}

function readAccessor(accIndex) {
  const acc = gltf.accessors[accIndex];
  const bv = gltf.bufferViews[acc.bufferView];
  const raw = getBufferViewData(acc.bufferView);
  const byteOffset = acc.byteOffset || 0;
  const stride = bv.byteStride || 0;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  if (acc.componentType === 5126 && acc.type === 'VEC3') {
    const out = new Float32Array(acc.count * 3);
    const step = stride || 12;
    for (let i = 0; i < acc.count; i++) {
      const o = byteOffset + i * step;
      out[i * 3] = view.getFloat32(o, true);
      out[i * 3 + 1] = view.getFloat32(o + 4, true);
      out[i * 3 + 2] = view.getFloat32(o + 8, true);
    }
    return out;
  }
  if (acc.componentType === 5123 && acc.type === 'SCALAR') {
    const out = new Uint32Array(acc.count);
    const step = stride || 2;
    for (let i = 0; i < acc.count; i++) {
      out[i] = view.getUint16(byteOffset + i * step, true);
    }
    return out;
  }
  if (acc.componentType === 5125 && acc.type === 'SCALAR') {
    const out = new Uint32Array(acc.count);
    const step = stride || 4;
    for (let i = 0; i < acc.count; i++) {
      out[i] = view.getUint32(byteOffset + i * step, true);
    }
    return out;
  }
  throw new Error(`Unsupported accessor: componentType=${acc.componentType} type=${acc.type}`);
}

const roadTris = [];
const hwyTris = [];
const railTris = [];
const bldgTris = [];
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

for (const node of gltf.nodes || []) {
  if (node.mesh === undefined) continue;
  const mesh = gltf.meshes[node.mesh];
  const name = (node.name || mesh.name || '').toLowerCase();
  if (!['roads', 'freeway', 'rail', 'buildings'].includes(name)) continue;

  const target =
    name === 'freeway' ? hwyTris :
    name === 'roads' ? roadTris :
    name === 'rail' ? railTris :
    bldgTris;
  const updateBounds = name === 'roads' || name === 'freeway' || name === 'rail';

  for (const prim of mesh.primitives || []) {
    const pos = readAccessor(prim.attributes.POSITION);
    const idx = prim.indices !== undefined ? readAccessor(prim.indices) : null;
    const count = idx ? idx.length : pos.length / 3;

    for (let i = 0; i < count; i += 3) {
      const i0 = idx ? idx[i] : i;
      const i1 = idx ? idx[i + 1] : i + 1;
      const i2 = idx ? idx[i + 2] : i + 2;

      const x0 = pos[i0 * 3], z0 = pos[i0 * 3 + 1], y0 = -pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], z1 = pos[i1 * 3 + 1], y1 = -pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], z2 = pos[i2 * 3 + 1], y2 = -pos[i2 * 3 + 2];

      if (updateBounds) {
        if (x0 < minX) minX = x0;
        if (x1 < minX) minX = x1;
        if (x2 < minX) minX = x2;
        if (y0 < minY) minY = y0;
        if (y1 < minY) minY = y1;
        if (y2 < minY) minY = y2;
        if (x0 > maxX) maxX = x0;
        if (x1 > maxX) maxX = x1;
        if (x2 > maxX) maxX = x2;
        if (y0 > maxY) maxY = y0;
        if (y1 > maxY) maxY = y1;
        if (y2 > maxY) maxY = y2;
      }
      target.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
    }
  }
}

// High-precision 2.0m/px multi-deck 2.5D grid
const CELL = 2.0;
const DECK_SEP = 2.8;     // >= 2.8m vertical separation at same (px, py) = separate overpass/underpass deck
const NEIGHBOR_DZ = 2.8;  // max z delta between adjacent 2.0m pixels on the same continuous surface
const pad = 8;
const W = Math.ceil((maxX - minX) / CELL) + pad * 2;
const H = Math.ceil((maxY - minY) / CELL) + pad * 2;
console.log(`Grid: ${W} x ${H} (${((W * H) / 1e6).toFixed(2)} MP) at ${CELL}m/px (multi-deck 2.5D)`);

const DIRS = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0],           [1, 0],
  [-1, 1],  [0, 1],  [1, 1],
];

// Clockwise 8-neighbors starting from North (p2..p9 for Zhang-Suen)
const ZS_DIRS = [
  [0, -1],  // p2: N
  [1, -1],  // p3: NE
  [1, 0],   // p4: E
  [1, 1],   // p5: SE
  [0, 1],   // p6: S
  [-1, 1],  // p7: SW
  [-1, 0],  // p8: W
  [-1, -1], // p9: NW
];

function edgeFn(ax, ay, bx, by, cx, cy) {
  return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
}

/** True 3D Ramer-Douglas-Peucker preserving both XY curvature and Z bridge/hill elevation profiles. */
function rdpTrue3d(pts, tolXY, tolZ) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  const invTolXYSq = 1 / (tolXY * tolXY);
  const invTolZSq = 1 / (tolZ * tolZ);

  while (stack.length > 0) {
    const [a, b] = stack.pop();
    if (b - a <= 1) continue;
    const ax = pts[a][0], ay = pts[a][1], az = pts[a][2];
    const dx = pts[b][0] - ax, dy = pts[b][1] - ay, dz = pts[b][2] - az;
    const lenSq2d = dx * dx + dy * dy;

    let maxNormErr = -1;
    let maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, py = pts[i][1] - ay;
      let t = 0;
      if (lenSq2d > 1e-6) {
        t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq2d));
      }
      const ex = ax + t * dx - pts[i][0];
      const ey = ay + t * dy - pts[i][1];
      const ez = az + t * dz - pts[i][2];
      const normErr = (ex * ex + ey * ey) * invTolXYSq + (ez * ez) * invTolZSq;
      if (normErr > maxNormErr) {
        maxNormErr = normErr;
        maxIdx = i;
      }
    }
    if (maxNormErr > 1.0 && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

class MultiDeckGrid {
  constructor(initialCap = 262144) {
    this.cellHead = new Int32Array(W * H).fill(-1);
    this.cap = initialCap;
    this.count = 0;
    this.vPx = new Int32Array(initialCap);
    this.vPy = new Int32Array(initialCap);
    this.vZ = new Float32Array(initialCap);
    this.vZSum = new Float64Array(initialCap);
    this.vZCnt = new Uint16Array(initialCap);
    this.vNext = new Int32Array(initialCap);
    this.vAlive = new Uint8Array(initialCap);
  }

  _grow() {
    const nextCap = this.cap * 2;
    const copy = ( T, src ) => { const a = new T(nextCap); a.set(src); return a; };
    this.vPx = copy(Int32Array, this.vPx);
    this.vPy = copy(Int32Array, this.vPy);
    this.vZ = copy(Float32Array, this.vZ);
    this.vZSum = copy(Float64Array, this.vZSum);
    this.vZCnt = copy(Uint16Array, this.vZCnt);
    this.vNext = copy(Int32Array, this.vNext);
    this.vAlive = copy(Uint8Array, this.vAlive);
    this.cap = nextCap;
  }

  addSample(px, py, z) {
    if (px < 1 || px >= W - 1 || py < 1 || py >= H - 1) return -1;
    const cIdx = py * W + px;
    let cur = this.cellHead[cIdx];
    let bestV = -1;
    let bestDz = DECK_SEP;
    while (cur !== -1) {
      const dz = Math.abs(this.vZ[cur] - z);
      if (dz < bestDz) {
        bestDz = dz;
        bestV = cur;
      }
      cur = this.vNext[cur];
    }
    if (bestV !== -1) {
      const cnt = this.vZCnt[bestV] + 1;
      if (cnt < 65535) {
        this.vZSum[bestV] += z;
        this.vZCnt[bestV] = cnt;
        this.vZ[bestV] = this.vZSum[bestV] / cnt;
      }
      this.vAlive[bestV] = 1;
      return bestV;
    }
    if (this.count >= this.cap) this._grow();
    const id = this.count++;
    this.vPx[id] = px;
    this.vPy[id] = py;
    this.vZ[id] = z;
    this.vZSum[id] = z;
    this.vZCnt[id] = 1;
    this.vAlive[id] = 1;
    this.vNext[id] = this.cellHead[cIdx];
    this.cellHead[cIdx] = id;
    return id;
  }

  findAliveAt(px, py, z, maxDz = NEIGHBOR_DZ) {
    if (px < 0 || px >= W || py < 0 || py >= H) return -1;
    let cur = this.cellHead[py * W + px];
    let best = -1;
    let bestDz = maxDz;
    while (cur !== -1) {
      if (this.vAlive[cur]) {
        const dz = Math.abs(this.vZ[cur] - z);
        if (dz < bestDz) {
          bestDz = dz;
          best = cur;
        }
      }
      cur = this.vNext[cur];
    }
    return best;
  }

  findAnyAt(px, py, z, maxDz = NEIGHBOR_DZ) {
    if (px < 0 || px >= W || py < 0 || py >= H) return -1;
    let cur = this.cellHead[py * W + px];
    let best = -1;
    let bestDz = maxDz;
    while (cur !== -1) {
      const dz = Math.abs(this.vZ[cur] - z);
      if (dz < bestDz) {
        bestDz = dz;
        best = cur;
      }
      cur = this.vNext[cur];
    }
    return best;
  }

  hasDeckAbove(px, py, zBelow, minClearance = 2.8) {
    if (px < 0 || px >= W || py < 0 || py >= H) return false;
    let cur = this.cellHead[py * W + px];
    while (cur !== -1) {
      if (this.vZ[cur] - zBelow >= minClearance) return true;
      cur = this.vNext[cur];
    }
    return false;
  }

  rasterizeTriangles(triangles, edgePadPx = 0.42) {
    for (let t = 0; t < triangles.length; t += 9) {
      const gx0 = (triangles[t] - minX) / CELL + pad;
      const gy0 = (triangles[t + 1] - minY) / CELL + pad;
      const tz0 = triangles[t + 2];
      const gx1 = (triangles[t + 3] - minX) / CELL + pad;
      const gy1 = (triangles[t + 4] - minY) / CELL + pad;
      const tz1 = triangles[t + 5];
      const gx2 = (triangles[t + 6] - minX) / CELL + pad;
      const gy2 = (triangles[t + 7] - minY) / CELL + pad;
      const tz2 = triangles[t + 8];

      const bx0 = Math.max(1, Math.floor(Math.min(gx0, gx1, gx2) - edgePadPx));
      const bx1 = Math.min(W - 2, Math.ceil(Math.max(gx0, gx1, gx2) + edgePadPx));
      const by0 = Math.max(1, Math.floor(Math.min(gy0, gy1, gy2) - edgePadPx));
      const by1 = Math.min(H - 2, Math.ceil(Math.max(gy0, gy1, gy2) + edgePadPx));
      if (bx0 > bx1 || by0 > by1) continue;

      const area = edgeFn(gx0, gy0, gx1, gy1, gx2, gy2);
      if (Math.abs(area) < 1e-6) continue;
      const sign = area > 0 ? 1 : -1;
      const invArea = 1 / area;

      const len0 = Math.hypot(gx2 - gx1, gy2 - gy1) || 1;
      const len1 = Math.hypot(gx0 - gx2, gy0 - gy2) || 1;
      const len2 = Math.hypot(gx1 - gx0, gy1 - gy0) || 1;
      const thresh0 = -edgePadPx * len0;
      const thresh1 = -edgePadPx * len1;
      const thresh2 = -edgePadPx * len2;

      for (let py = by0; py <= by1; py++) {
        const cy = py + 0.5;
        for (let px = bx0; px <= bx1; px++) {
          const cx = px + 0.5;
          const e0 = edgeFn(gx1, gy1, gx2, gy2, cx, cy);
          if (e0 * sign < thresh0) continue;
          const e1 = edgeFn(gx2, gy2, gx0, gy0, cx, cy);
          if (e1 * sign < thresh1) continue;
          const e2 = edgeFn(gx0, gy0, gx1, gy1, cx, cy);
          if (e2 * sign < thresh2) continue;

          const b0 = Math.max(0, Math.min(1, e0 * invArea));
          const b1 = Math.max(0, Math.min(1, e1 * invArea));
          const b2 = Math.max(0, Math.min(1, e2 * invArea));
          const bSum = b0 + b1 + b2 || 1;
          const z = (b0 * tz0 + b1 * tz1 + b2 * tz2) / bSum;
          this.addSample(px, py, z);
        }
      }
    }
  }
}

// 1. Rasterize rail, freeway, roads, and building elevation bounds
const railGrid = new MultiDeckGrid(131072);
railGrid.rasterizeTriangles(railTris, 0.45);

const roadGrid = new MultiDeckGrid(2097152);
roadGrid.rasterizeTriangles(roadTris, 0.42);

const hwyGrid = new MultiDeckGrid(262144);
hwyGrid.rasterizeTriangles(hwyTris, 0.42);

// Building min/max Z per 2m cell to distinguish elevated building overhangs from solid ground walls
const bldgMinZ = new Float32Array(W * H).fill(1e9);
const bldgMaxZ = new Float32Array(W * H).fill(-1e9);
for (let t = 0; t < bldgTris.length; t += 9) {
  const gx0 = (bldgTris[t] - minX) / CELL + pad;
  const gy0 = (bldgTris[t + 1] - minY) / CELL + pad;
  const tz0 = bldgTris[t + 2];
  const gx1 = (bldgTris[t + 3] - minX) / CELL + pad;
  const gy1 = (bldgTris[t + 4] - minY) / CELL + pad;
  const tz1 = bldgTris[t + 5];
  const gx2 = (bldgTris[t + 6] - minX) / CELL + pad;
  const gy2 = (bldgTris[t + 7] - minY) / CELL + pad;
  const tz2 = bldgTris[t + 8];

  const bx0 = Math.max(0, Math.floor(Math.min(gx0, gx1, gx2)));
  const bx1 = Math.min(W - 1, Math.ceil(Math.max(gx0, gx1, gx2)));
  const by0 = Math.max(0, Math.floor(Math.min(gy0, gy1, gy2)));
  const by1 = Math.min(H - 1, Math.ceil(Math.max(gy0, gy1, gy2)));
  const loZ = Math.min(tz0, tz1, tz2);
  const hiZ = Math.max(tz0, tz1, tz2);
  const area = edgeFn(gx0, gy0, gx1, gy1, gx2, gy2);
  if (Math.abs(area) < 1e-6) continue;
  const sign = area > 0 ? 1 : -1;
  for (let py = by0; py <= by1; py++) {
    for (let px = bx0; px <= bx1; px++) {
      if (
        edgeFn(gx1, gy1, gx2, gy2, px + 0.5, py + 0.5) * sign >= -0.3 &&
        edgeFn(gx2, gy2, gx0, gy0, px + 0.5, py + 0.5) * sign >= -0.3 &&
        edgeFn(gx0, gy0, gx1, gy1, px + 0.5, py + 0.5) * sign >= -0.3
      ) {
        const idx = py * W + px;
        if (loZ < bldgMinZ[idx]) bldgMinZ[idx] = loZ;
        if (hiZ > bldgMaxZ[idx]) bldgMaxZ[idx] = hiZ;
      }
    }
  }
}

console.log(`Voxels rasterized -> roads: ${roadGrid.count}, freeway: ${hwyGrid.count}, rail: ${railGrid.count}`);

// 2. Heal same-level train line (rail) crossings where rail boolean-carved out roads!
// Build a rail-corridor grid that also seals 1-2px gravel gaps between parallel double tracks at the same height.
const railCorridor = new MultiDeckGrid(196608);
for (let v = 0; v < railGrid.count; v++) {
  railCorridor.addSample(railGrid.vPx[v], railGrid.vPy[v], railGrid.vZ[v]);
}
const railGapPatches = [];
const AXES = [[1, 0], [0, 1], [1, 1], [1, -1]];
for (let v = 0; v < railGrid.count; v++) {
  const px = railGrid.vPx[v];
  const py = railGrid.vPy[v];
  const lz = railGrid.vZ[v];
  for (const [dx, dy] of AXES) {
    for (let gap = 1; gap <= 2; gap++) {
      const mx = px + dx * gap;
      const my = py + dy * gap;
      if (railCorridor.findAnyAt(mx, my, lz, 1.8) !== -1) continue;
      const other = railGrid.findAnyAt(px + dx * (gap + 1), py + dy * (gap + 1), lz, 1.6);
      if (other !== -1) {
        railGapPatches.push([mx, my, (lz + railGrid.vZ[other]) * 0.5]);
      }
    }
  }
}
for (const [mx, my, mz] of railGapPatches) {
  railCorridor.addSample(mx, my, mz);
}

// Now check every railCorridor voxel: if roads touches the rail corridor directly on BOTH opposite sides
// along an axis at matching elevation (|dz| < 2.2m, total rail crossing width <= 10px = 20m), patch roads across it!
const origRoadCount = roadGrid.count;
function findOrigRoadAt(px, py, z, maxDz = 2.2) {
  if (px < 0 || px >= W || py < 0 || py >= H) return -1;
  let cur = roadGrid.cellHead[py * W + px];
  let best = -1;
  let bestDz = maxDz;
  while (cur !== -1) {
    if (cur < origRoadCount) {
      const dz = Math.abs(roadGrid.vZ[cur] - z);
      if (dz < bestDz) {
        bestDz = dz;
        best = cur;
      }
    }
    cur = roadGrid.vNext[cur];
  }
  return best;
}

const railRoadPatches = [];
for (let v = 0; v < railCorridor.count; v++) {
  const px = railCorridor.vPx[v];
  const py = railCorridor.vPy[v];
  const lz = railCorridor.vZ[v];
  if (findOrigRoadAt(px, py, lz, 2.2) !== -1) continue;

  for (const [dx, dy] of AXES) {
    // Walk + direction ONLY through contiguous railCorridor pixels until hitting original road
    let rA = -1, zA = 0;
    for (let r = 1; r <= 7; r++) {
      const nx = px + dx * r, ny = py + dy * r;
      const rHit = findOrigRoadAt(nx, ny, lz, 2.2);
      if (rHit !== -1) {
        rA = r;
        zA = roadGrid.vZ[rHit];
        break;
      }
      if (railCorridor.findAnyAt(nx, ny, lz, 2.0) === -1) break;
    }
    if (rA === -1) continue;

    let rB = -1, zB = 0;
    for (let r = 1; r <= 7; r++) {
      const nx = px - dx * r, ny = py - dy * r;
      const rHit = findOrigRoadAt(nx, ny, lz, 2.2);
      if (rHit !== -1) {
        rB = r;
        zB = roadGrid.vZ[rHit];
        break;
      }
      if (railCorridor.findAnyAt(nx, ny, lz, 2.0) === -1) break;
    }
    if (rB !== -1 && rA + rB <= 10 && Math.abs(zA - zB) < 2.4) {
      const zInterp = (zA * rB + zB * rA) / (rA + rB);
      railRoadPatches.push([px, py, zInterp]);
      break;
    }
  }
}
for (const [px, py, z] of railRoadPatches) {
  roadGrid.addSample(px, py, z);
}
console.log(`Healed ${railRoadPatches.length} same-level rail-crossing pixels into roads sheet`);

function voxelToWorld(grid, v) {
  return [
    minX + (grid.vPx[v] - pad + 0.5) * CELL,
    minY + (grid.vPy[v] - pad + 0.5) * CELL,
    grid.vZ[v],
  ];
}

/**
 * Multi-deck 2.5D medial-axis skeletonization & dense 3D centerline extraction.
 * Overpasses and underpasses on different Z decks thin completely independently without interfering!
 */
function extractMultiDeckGraph(grid, roadType) {
  // Step A: Seal 1-pixel pinholes per height sheet (prevents hollow loops on wide streets/intersections)
  for (let pass = 0; pass < 2; pass++) {
    const candidateCells = new Set();
    const curCount = grid.count;
    for (let v = 0; v < curCount; v++) {
      const px = grid.vPx[v];
      const py = grid.vPy[v];
      for (const [dx, dy] of DIRS) {
        const nx = px + dx, ny = py + dy;
        if (nx >= 1 && nx < W - 1 && ny >= 1 && ny < H - 1) {
          candidateCells.add(ny * W + nx);
        }
      }
    }
    const fills = [];
    for (const cIdx of candidateCells) {
      const px = cIdx % W;
      const py = (cIdx - px) / W;
      // Collect neighbor z values around (px, py)
      const nzs = [];
      for (const [dx, dy] of DIRS) {
        let cur = grid.cellHead[(py + dy) * W + (px + dx)];
        while (cur !== -1) {
          if (grid.vAlive[cur]) nzs.push(grid.vZ[cur]);
          cur = grid.vNext[cur];
        }
      }
      if (nzs.length < 5) continue;
      // Check if >= 5 distinct directions agree within 2.0m of some height not yet at (px, py)
      for (let i = 0; i < nzs.length; i++) {
        const refZ = nzs[i];
        if (grid.findAliveAt(px, py, refZ, DECK_SEP) !== -1) continue;
        let matchDirs = 0;
        let sumZ = 0;
        for (const [dx, dy] of DIRS) {
          const nb = grid.findAliveAt(px + dx, py + dy, refZ, 2.0);
          if (nb !== -1) {
            matchDirs++;
            sumZ += grid.vZ[nb];
          }
        }
        if (matchDirs >= 5) {
          fills.push([px, py, sumZ / matchDirs]);
          break;
        }
      }
    }
    for (const [fx, fy, fz] of fills) {
      grid.addSample(fx, fy, fz);
    }
  }

  let multiDeckPixels = 0;
  for (let i = 0; i < W * H; i++) {
    const h = grid.cellHead[i];
    if (h !== -1 && grid.vNext[h] !== -1) multiDeckPixels++;
  }
  console.log(`Layer ${roadType}: ${grid.count} total deck-voxels (${multiDeckPixels} multi-deck overpass/underpass cells)`);

  // Keep a dense list of currently alive voxels so Zhang-Suen only visits occupied road voxels!
  let active = new Int32Array(grid.count);
  let activeLen = 0;
  for (let v = 0; v < grid.count; v++) {
    if (grid.vAlive[v]) active[activeLen++] = v;
  }

  // Step B: Height-matched Multi-Deck Zhang-Suen Thinning
  let changed = true;
  let iter = 0;
  const toRemove = [];
  const nb8 = new Uint8Array(8);

  while (changed && iter < 180) {
    changed = false;
    iter++;
    for (let step = 0; step < 2; step++) {
      toRemove.length = 0;
      for (let ai = 0; ai < activeLen; ai++) {
        const v = active[ai];
        if (!grid.vAlive[v]) continue;
        const px = grid.vPx[v];
        const py = grid.vPy[v];
        const vz = grid.vZ[v];

        let B = 0;
        for (let k = 0; k < 8; k++) {
          const hit = grid.findAliveAt(px + ZS_DIRS[k][0], py + ZS_DIRS[k][1], vz) !== -1 ? 1 : 0;
          nb8[k] = hit;
          B += hit;
        }
        if (B < 2 || B > 6) continue;

        let A = 0;
        for (let k = 0; k < 8; k++) {
          if (!nb8[k] && nb8[(k + 1) & 7]) A++;
        }
        if (A !== 1) continue;

        const p2 = nb8[0], p4 = nb8[2], p6 = nb8[4], p8 = nb8[6];
        if (step === 0) {
          if (p2 && p4 && p6) continue;
          if (p4 && p6 && p8) continue;
        } else {
          if (p2 && p4 && p8) continue;
          if (p2 && p6 && p8) continue;
        }
        toRemove.push(v);
      }
      if (toRemove.length > 0) {
        changed = true;
        for (let i = 0; i < toRemove.length; i++) {
          grid.vAlive[toRemove[i]] = 0;
        }
      }
    }
    // Compact active list periodically for maximum speed
    if (changed && (iter & 3) === 0) {
      let write = 0;
      for (let i = 0; i < activeLen; i++) {
        const v = active[i];
        if (grid.vAlive[v]) active[write++] = v;
      }
      activeLen = write;
    }
  }
  {
    let write = 0;
    for (let i = 0; i < activeLen; i++) {
      const v = active[i];
      if (grid.vAlive[v]) active[write++] = v;
    }
    activeLen = write;
  }
  console.log(`Layer ${roadType}: thinned in ${iter} iterations -> ${activeLen} skeleton voxels`);

  // Step C: Height-matched M-connectivity staircase pruning (eliminates /\/\/\ 2x2 L-corners)
  for (let dir = 0; dir < 4; dir++) {
    toRemove.length = 0;
    for (let ai = 0; ai < activeLen; ai++) {
      const v = active[ai];
      if (!grid.vAlive[v]) continue;
      const px = grid.vPx[v], py = grid.vPy[v], vz = grid.vZ[v];
      for (let k = 0; k < 8; k++) {
        nb8[k] = grid.findAliveAt(px + ZS_DIRS[k][0], py + ZS_DIRS[k][1], vz) !== -1 ? 1 : 0;
      }
      const N = nb8[0], NE = nb8[1], E = nb8[2], SE = nb8[3], S = nb8[4], SW = nb8[5], Wp = nb8[6], NW = nb8[7];
      let match = false;
      if (dir === 0) match = N && ((E && !NW && !SW && !Wp && !S) || (Wp && !NE && !SE && !E && !S));
      else if (dir === 1) match = S && ((E && !NW && !SW && !Wp && !N) || (Wp && !NE && !SE && !E && !N));
      else if (dir === 2) match = N && E && !SW && !(S && Wp);
      else match = S && Wp && !NE && !(N && E);

      if (match) {
        let trans = 0;
        let sum = 0;
        for (let k = 0; k < 8; k++) {
          sum += nb8[k];
          if (!nb8[k] && nb8[(k + 1) & 7]) trans++;
        }
        if (sum >= 2 && trans === 1) toRemove.push(v);
      }
    }
    for (const v of toRemove) grid.vAlive[v] = 0;
  }

  // Rebuild exact symmetric height-matched adjacency on surviving skeleton voxels!
  // Symmetric adjacency guarantees if u sees v, v sees u — preventing any one-way chain drop!
  const skelVoxels = [];
  for (let ai = 0; ai < activeLen; ai++) {
    const v = active[ai];
    if (grid.vAlive[v]) skelVoxels.push(v);
  }

  const vAdj = new Map();
  for (const v of skelVoxels) vAdj.set(v, []);
  for (const v of skelVoxels) {
    const px = grid.vPx[v], py = grid.vPy[v], vz = grid.vZ[v];
    const listV = vAdj.get(v);
    for (const [dx, dy] of DIRS) {
      const nb = grid.findAliveAt(px + dx, py + dy, vz);
      if (nb !== -1 && nb > v && vAdj.has(nb)) {
        listV.push(nb);
        vAdj.get(nb).push(v);
      }
    }
  }

  // Step D: Prune short <= 5px (10m) corner whiskers branching off junctions (deg >= 3), while preserving real road ends!
  for (let pass = 0; pass < 2; pass++) {
    const tips = [];
    for (const [v, list] of vAdj) {
      if (list.length === 1) tips.push(v);
    }
    for (const tip of tips) {
      if (!vAdj.has(tip) || vAdj.get(tip).length !== 1) continue;
      const chain = [tip];
      let cur = tip;
      let prev = -1;
      let hitJunction = false;
      for (let step = 0; step < 5; step++) {
        const list = vAdj.get(cur);
        if (!list) break;
        if (step > 0 && list.length >= 3) {
          hitJunction = true;
          chain.pop(); // keep junction voxel
          break;
        }
        if (step > 0 && list.length !== 2) break;
        const next = list[0] === prev ? list[1] : list[0];
        if (next === undefined) break;
        prev = cur;
        cur = next;
        chain.push(cur);
      }
      if (hitJunction) {
        for (const rem of chain) {
          const nbs = vAdj.get(rem) || [];
          for (const nb of nbs) {
            const arr = vAdj.get(nb);
            if (arr) {
              const ix = arr.indexOf(rem);
              if (ix !== -1) arr.splice(ix, 1);
            }
          }
          vAdj.delete(rem);
        }
      }
    }
  }

  // Step E: Cluster contiguous non-degree-2 voxels (deg !== 2) into single centroid junction/endpoint nodes
  const isSpecial = new Set();
  for (const [v, list] of vAdj) {
    if (list.length !== 2) isSpecial.add(v);
  }

  const voxelClusterNode = new Map();
  const nodes = [];

  for (const startV of isSpecial) {
    if (voxelClusterNode.has(startV)) continue;
    const nodeId = nodes.length;
    const cluster = [startV];
    voxelClusterNode.set(startV, nodeId);
    let head = 0;
    let sumX = 0, sumY = 0, sumZ = 0;

    while (head < cluster.length) {
      const cur = cluster[head++];
      const [wx, wy, wz] = voxelToWorld(grid, cur);
      sumX += wx;
      sumY += wy;
      sumZ += wz;
      for (const nb of vAdj.get(cur) || []) {
        if (isSpecial.has(nb) && !voxelClusterNode.has(nb)) {
          voxelClusterNode.set(nb, nodeId);
          cluster.push(nb);
        }
      }
    }
    const inv = 1 / cluster.length;
    nodes.push([sumX * inv, sumY * inv, Math.round(sumZ * inv * 10) / 10]);
  }

  // Also ensure pure closed loops (e.g. standalone roundabout with all deg === 2!) get an anchor node so they are never skipped!
  const visitedDeg2 = new Set();
  const edges = [];
  const edgeSet = new Set();

  function addEdge(u, v) {
    if (u === v) return;
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const key = `${a}:${b}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    const dx = nodes[u][0] - nodes[v][0];
    const dy = nodes[u][1] - nodes[v][1];
    const dist = Math.round(Math.hypot(dx, dy) * 10) / 10;
    edges.push([u, v, dist, roadType]);
  }

  // Sample exact surface Z from original multi-deck grid near (wx, wy, refZ) when subdividing straight segments
  function sampleDeckZ(wx, wy, refZ) {
    const px = Math.round((wx - minX) / CELL + pad - 0.5);
    const py = Math.round((wy - minY) / CELL + pad - 0.5);
    let sum = 0, cnt = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const hit = grid.findAnyAt(px + dx, py + dy, refZ, 2.4);
        if (hit !== -1) {
          sum += grid.vZ[hit];
          cnt++;
        }
      }
    }
    return cnt > 0 ? sum / cnt : refZ;
  }

  const MAX_SEG_METERS = 18.0; // Dense points along straightaways & bridges too!

  function emitDenseRefinedChain(uNode, vNode, chainWorld) {
    let pts = chainWorld;
    if (pts.length > 3) {
      // 2 gentle passes of (0.2, 0.6, 0.2) smoothing: eliminates 2m pixel staircase while hugging tight corners
      for (let pass = 0; pass < 2; pass++) {
        const next = [pts[0]];
        for (let i = 1; i < pts.length - 1; i++) {
          const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
          next.push([
            p0[0] * 0.2 + p1[0] * 0.6 + p2[0] * 0.2,
            p0[1] * 0.2 + p1[1] * 0.6 + p2[1] * 0.2,
            p0[2] * 0.2 + p1[2] * 0.6 + p2[2] * 0.2,
          ]);
        }
        next.push(pts[pts.length - 1]);
        pts = next;
      }
      // True 3D RDP: 0.65m XY tolerance + 0.35m Z tolerance keeps high curve & bridge-arch fidelity!
      pts = rdpTrue3d(pts, 0.65, 0.35);
    }

    // Subdivide any chord > MAX_SEG_METERS so straight roads/bridges also have dense, height-accurate vertices
    const densePts = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (segLen > MAX_SEG_METERS) {
        const steps = Math.ceil(segLen / MAX_SEG_METERS);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const mx = a[0] + (b[0] - a[0]) * t;
          const my = a[1] + (b[1] - a[1]) * t;
          const mzLin = a[2] + (b[2] - a[2]) * t;
          const mz = sampleDeckZ(mx, my, mzLin);
          densePts.push([mx, my, mz]);
        }
      }
      densePts.push(b);
    }

    let prev = uNode;
    for (let i = 1; i < densePts.length - 1; i++) {
      const midId = nodes.length;
      nodes.push([densePts[i][0], densePts[i][1], Math.round(densePts[i][2] * 10) / 10]);
      addEdge(prev, midId);
      prev = midId;
    }
    if (prev !== vNode) {
      addEdge(prev, vNode);
    }
  }

  // Step F: Trace every chain between special clusters
  for (const [startV, startNode] of voxelClusterNode) {
    for (const nb of vAdj.get(startV) || []) {
      const nbNode = voxelClusterNode.get(nb);
      if (nbNode !== undefined) {
        if (nbNode !== startNode) {
          emitDenseRefinedChain(startNode, nbNode, [nodes[startNode], nodes[nbNode]]);
        }
        continue;
      }
      if (visitedDeg2.has(nb)) continue;

      const chain = [nodes[startNode]];
      let prev = startV;
      let cur = nb;
      let endNode = -1;

      while (true) {
        visitedDeg2.add(cur);
        chain.push(voxelToWorld(grid, cur));
        const list = vAdj.get(cur) || [];
        let nextDeg2 = -1;
        for (const cand of list) {
          if (cand === prev) continue;
          const cNode = voxelClusterNode.get(cand);
          if (cNode !== undefined) {
            if (cNode !== startNode || chain.length > 3) {
              endNode = cNode;
              break;
            }
          } else if (!visitedDeg2.has(cand)) {
            nextDeg2 = cand;
          }
        }
        if (endNode !== -1 || nextDeg2 === -1) break;
        prev = cur;
        cur = nextDeg2;
      }

      if (endNode !== -1) {
        chain.push(nodes[endNode]);
        emitDenseRefinedChain(startNode, endNode, chain);
      }
    }
  }

  // Also capture any pure degree-2 closed loops (isolated roundabouts/tracks with 0 junctions)
  for (const [v, list] of vAdj) {
    if (list.length !== 2 || visitedDeg2.has(v)) continue;
    const anchorId = nodes.length;
    const anchorPos = voxelToWorld(grid, v);
    nodes.push([anchorPos[0], anchorPos[1], Math.round(anchorPos[2] * 10) / 10]);
    visitedDeg2.add(v);

    const chain = [nodes[anchorId]];
    let prev = v;
    let cur = list[0];
    let closedLoop = false;
    while (cur !== undefined) {
      if (cur === v) {
        closedLoop = true;
        break;
      }
      if (visitedDeg2.has(cur)) break;
      visitedDeg2.add(cur);
      chain.push(voxelToWorld(grid, cur));
      const cList = vAdj.get(cur) || [];
      const next = cList[0] === prev ? cList[1] : cList[0];
      prev = cur;
      cur = next;
    }
    if (closedLoop && chain.length >= 5) {
      chain.push(nodes[anchorId]);
      emitDenseRefinedChain(anchorId, anchorId, chain);
    }
  }

  return { nodes, edges };
}

const roadGraph = extractMultiDeckGraph(roadGrid, 1);
const hwyGraph = extractMultiDeckGraph(hwyGrid, 2);
console.log(`Extracted Road layer:    ${roadGraph.nodes.length} nodes, ${roadGraph.edges.length} edges`);
console.log(`Extracted Highway layer: ${hwyGraph.nodes.length} nodes, ${hwyGraph.edges.length} edges`);

const allNodes = [...roadGraph.nodes, ...hwyGraph.nodes];
const hwyOffset = roadGraph.nodes.length;
const allEdges = [
  ...roadGraph.edges,
  ...hwyGraph.edges.map(([u, v, d, t]) => [u + hwyOffset, v + hwyOffset, d, t]),
];

// Build dynamic adjacency helper for BFS distance checks & exact edge splitting
let adj = Array.from({ length: allNodes.length }, () => []);
const globalEdgeSet = new Set();

function registerEdge(u, v, type) {
  if (u === v) return false;
  const a = u < v ? u : v;
  const b = u < v ? v : u;
  const key = `${a}:${b}`;
  if (globalEdgeSet.has(key)) return false;
  globalEdgeSet.add(key);
  const d = Math.round(Math.hypot(allNodes[u][0] - allNodes[v][0], allNodes[u][1] - allNodes[v][1]) * 10) / 10;
  allEdges.push([u, v, d, type]);
  while (adj.length <= Math.max(u, v)) adj.push([]);
  adj[u].push([v, d, type]);
  adj[v].push([u, d, type]);
  return true;
}

// Re-init allEdges cleanly through registerEdge
const seedEdges = allEdges.splice(0, allEdges.length);
for (const [u, v, , t] of seedEdges) {
  registerEdge(u, v, t);
}

function localGraphDistance(start, target, maxDist) {
  if (start === target) return 0;
  const distMap = new Map([[start, 0]]);
  const q = [start];
  let best = Infinity;
  while (q.length > 0) {
    // Simple small-radius Dijkstra/BFS
    let bestQi = 0;
    let bestQd = distMap.get(q[0]);
    for (let i = 1; i < q.length; i++) {
      const d = distMap.get(q[i]);
      if (d < bestQd) {
        bestQd = d;
        bestQi = i;
      }
    }
    const u = q[bestQi];
    q[bestQi] = q[q.length - 1];
    q.pop();

    if (u === target) return bestQd;
    if (bestQd >= maxDist || bestQd >= best) continue;

    for (const [v, ed] of adj[u] || []) {
      const nd = bestQd + ed;
      if (nd <= maxDist && nd < (distMap.get(v) ?? Infinity)) {
        distMap.set(v, nd);
        if (v === target && nd < best) best = nd;
        q.push(v);
      }
    }
  }
  return best;
}

/** Spatial index over edges for fast point-to-edge projection */
function buildEdgeGrid(edgeFilterFn, bucketSize = 28) {
  const buckets = new Map();
  for (let ei = 0; ei < allEdges.length; ei++) {
    if (!edgeFilterFn(allEdges[ei], ei)) continue;
    const [u, v] = allEdges[ei];
    const x0 = Math.floor(Math.min(allNodes[u][0], allNodes[v][0]) / bucketSize);
    const x1 = Math.floor(Math.max(allNodes[u][0], allNodes[v][0]) / bucketSize);
    const y0 = Math.floor(Math.min(allNodes[u][1], allNodes[v][1]) / bucketSize);
    const y1 = Math.floor(Math.max(allNodes[u][1], allNodes[v][1]) / bucketSize);
    for (let bx = x0; bx <= x1; bx++) {
      for (let by = y0; by <= y1; by++) {
        const k = `${bx},${by}`;
        let arr = buckets.get(k);
        if (!arr) {
          arr = [];
          buckets.set(k, arr);
        }
        arr.push(ei);
      }
    }
  }
  return { buckets, bucketSize };
}

function findClosestEdgeProjection(wx, wy, wz, edgeGrid, maxDist, maxDz, excludeNode = -1) {
  const { buckets, bucketSize } = edgeGrid;
  const bx0 = Math.floor((wx - maxDist) / bucketSize);
  const bx1 = Math.floor((wx + maxDist) / bucketSize);
  const by0 = Math.floor((wy - maxDist) / bucketSize);
  const by1 = Math.floor((wy + maxDist) / bucketSize);
  const seen = new Set();
  let best = null;

  for (let bx = bx0; bx <= bx1; bx++) {
    for (let by = by0; by <= by1; by++) {
      const list = buckets.get(`${bx},${by}`);
      if (!list) continue;
      for (const ei of list) {
        if (seen.has(ei)) continue;
        seen.add(ei);
        const [u, v, , type] = allEdges[ei];
        if (u === excludeNode || v === excludeNode) continue;
        const ux = allNodes[u][0], uy = allNodes[u][1], uz = allNodes[u][2];
        const vx = allNodes[v][0], vy = allNodes[v][1], vz = allNodes[v][2];
        const dx = vx - ux, dy = vy - uy;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((wx - ux) * dx + (wy - uy) * dy) / lenSq)) : 0;
        const px = ux + t * dx;
        const py = uy + t * dy;
        const pz = uz + t * (vz - uz);
        if (Math.abs(pz - wz) > maxDz) continue;
        const dist = Math.hypot(wx - px, wy - py);
        if (dist < maxDist && (!best || dist < best.dist)) {
          best = { ei, u, v, t, px, py, pz, dist, type };
        }
      }
    }
  }
  return best;
}

function snapOrSplitEdge(hit) {
  const { u, v, px, py, pz, type } = hit;
  if (Math.hypot(px - allNodes[u][0], py - allNodes[u][1]) <= 2.5) return u;
  if (Math.hypot(px - allNodes[v][0], py - allNodes[v][1]) <= 2.5) return v;
  const midId = allNodes.length;
  allNodes.push([px, py, Math.round(pz * 10) / 10]);
  adj.push([]);
  registerEdge(u, midId, type);
  registerEdge(midId, v, type);
  return midId;
}

// 3. Connect same-level Road <-> Highway ramps using exact shared asphalt seam validation (supports wide 36m+ freeways without jumping grass medians!)
const rampSeamGrid = new MultiDeckGrid(32768);
for (let v = 0; v < hwyGrid.count; v++) {
  const px = hwyGrid.vPx[v], py = hwyGrid.vPy[v], hz = hwyGrid.vZ[v];
  let touchesRoad = false;
  for (let dy = -1; dy <= 1 && !touchesRoad; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (findOrigRoadAt(px + dx, py + dy, hz, 1.8) !== -1) {
        touchesRoad = true;
        break;
      }
    }
  }
  if (touchesRoad) rampSeamGrid.addSample(px, py, hz);
}

function isNearRampSeam(wx, wy, wz, radiusMeters) {
  const cx = Math.round((wx - minX) / CELL + pad - 0.5);
  const cy = Math.round((wy - minY) / CELL + pad - 0.5);
  const rPx = Math.ceil(radiusMeters / CELL);
  const rSq = rPx * rPx;
  for (let dy = -rPx; dy <= rPx; dy++) {
    for (let dx = -rPx; dx <= rPx; dx++) {
      if (dx * dx + dy * dy > rSq) continue;
      if (rampSeamGrid.findAnyAt(cx + dx, cy + dy, wz, 2.8) !== -1) return true;
    }
  }
  return false;
}

let rampConnections = 0;
{
  const roadEdgeGrid = buildEdgeGrid((e) => e[3] === 1);
  for (let hi = 0; hi < hwyGraph.nodes.length; hi++) {
    const hNode = hwyOffset + hi;
    const degH = adj[hNode].length;
    const [hx, hy, hz] = allNodes[hNode];
    const nearSeam = isNearRampSeam(hx, hy, hz, 22);
    if (!nearSeam && degH === 2) continue;
    const maxSearch = nearSeam ? 36 : (degH === 1 ? 24 : 16);
    const hit = findClosestEdgeProjection(hx, hy, hz, roadEdgeGrid, maxSearch, 3.4, hNode);
    if (!hit) continue;
    if (localGraphDistance(hNode, hit.u, 75) < 70) continue;
    const targetNode = snapOrSplitEdge(hit);
    if (connectWithDenseSpan(hNode, targetNode, 1)) rampConnections++;
  }

  const hwyEdgeGrid = buildEdgeGrid((e) => e[3] === 2);
  for (let ri = 0; ri < roadGraph.nodes.length; ri++) {
    const degR = adj[ri].length;
    if (degR !== 1 && degR < 3) continue;
    const [rx, ry, rz] = allNodes[ri];
    const nearSeam = isNearRampSeam(rx, ry, rz, 18);
    if (!nearSeam && degR >= 3) continue;
    const maxSearch = nearSeam ? 38 : 22;
    const hit = findClosestEdgeProjection(rx, ry, rz, hwyEdgeGrid, maxSearch, 3.4, ri);
    if (!hit) continue;
    if (localGraphDistance(ri, hit.u, 75) < 70) continue;
    const targetNode = snapOrSplitEdge(hit);
    if (connectWithDenseSpan(ri, targetNode, 1)) rampConnections++;
  }
}
console.log(`Connected ${rampConnections} exact same-level road <-> highway ramp merges`);

// 4. Smart Continuation & Interligation across:
//    - Multi-track same-level railroad crossings
//    - Underpasses beneath freeway, road bridges, rail viaducts, or elevated building overhangs
//    - Drawbridge spans & narrow mesh seams
function classifySegmentContext(x0, y0, z0, x1, y1, z1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.ceil(dist / 1.5));
  let hasSameLevelRail = false;
  let hasOverpassAbove = false;
  let hasSameLevelRoadOrHwy = false;
  let hitsSolidBuildingWall = false;

  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const wx = x0 + (x1 - x0) * t;
    const wy = y0 + (y1 - y0) * t;
    const wz = z0 + (z1 - z0) * t;
    const px = Math.round((wx - minX) / CELL + pad - 0.5);
    const py = Math.round((wy - minY) / CELL + pad - 0.5);
    if (px < 1 || px >= W - 1 || py < 1 || py >= H - 1) continue;

    // Check 3x3 neighborhood for rail, overpass decks, or solid ground-level buildings
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (railCorridor.findAnyAt(nx, ny, wz, 2.5) !== -1) hasSameLevelRail = true;
        if (
          hwyGrid.hasDeckAbove(nx, ny, wz, 2.8) ||
          roadGrid.hasDeckAbove(nx, ny, wz, 2.8) ||
          railGrid.hasDeckAbove(nx, ny, wz, 2.8)
        ) {
          hasOverpassAbove = true;
        }
        if (roadGrid.findAnyAt(nx, ny, wz, 2.2) !== -1 || hwyGrid.findAnyAt(nx, ny, wz, 2.2) !== -1) {
          hasSameLevelRoadOrHwy = true;
        }
      }
    }

    const cIdx = py * W + px;
    const bLo = bldgMinZ[cIdx];
    const bHi = bldgMaxZ[cIdx];
    if (bHi > -1e8) {
      if (bLo >= wz + 2.5) {
        // Elevated building overhang / tunnel portal above road!
        hasOverpassAbove = true;
      } else if (bLo <= wz + 1.2 && bHi >= wz + 2.2) {
        // Solid building wall standing right on the ground at road level!
        hitsSolidBuildingWall = true;
      }
    }
  }
  return { hasSameLevelRail, hasOverpassAbove, hasSameLevelRoadOrHwy, hitsSolidBuildingWall };
}

/** Outward unit direction of a deg===1 tip averaged over up to ~12m of its incoming road chain */
function computeTipOutwardDir(tip) {
  if ((adj[tip] || []).length !== 1) return null;
  let cur = tip;
  let prev = -1;
  let walked = 0;
  while (walked < 12) {
    const nbs = adj[cur] || [];
    if (cur !== tip && nbs.length !== 2) break;
    let next = -1;
    let stepD = 0;
    for (const [nb, d] of nbs) {
      if (nb !== prev) {
        next = nb;
        stepD = d;
        break;
      }
    }
    if (next === -1) break;
    prev = cur;
    cur = next;
    walked += stepD;
  }
  if (cur === tip) return null;
  const dx = allNodes[tip][0] - allNodes[cur][0];
  const dy = allNodes[tip][1] - allNodes[cur][1];
  const len = Math.hypot(dx, dy);
  return len > 1e-4 ? [dx / len, dy / len] : null;
}

function connectWithDenseSpan(u, v, type) {
  const [x0, y0, z0] = allNodes[u];
  const [x1, y1, z1] = allNodes[v];
  const dist = Math.hypot(x1 - x0, y1 - y0);
  if (dist <= 18) {
    return registerEdge(u, v, type);
  }
  const steps = Math.ceil(dist / 16);
  let prev = u;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const midId = allNodes.length;
    allNodes.push([
      x0 + (x1 - x0) * t,
      y0 + (y1 - y0) * t,
      Math.round((z0 + (z1 - z0) * t) * 10) / 10,
    ]);
    adj.push([]);
    registerEdge(prev, midId, type);
    prev = midId;
  }
  return registerEdge(prev, v, type);
}

// Pass 4A: Tip-to-Tip collinear continuation (drawbridges, multi-track rail crossings, cut underpasses)
let tipToTipStitches = 0;
{
  const tips = [];
  const tipDirs = new Map();
  for (let i = 0; i < allNodes.length; i++) {
    if ((adj[i] || []).length === 1) {
      const dir = computeTipOutwardDir(i);
      if (dir) {
        tips.push(i);
        tipDirs.set(i, dir);
      }
    }
  }

  const candidates = [];
  for (let a = 0; a < tips.length; a++) {
    const u = tips[a];
    const [ux, uy, uz] = allNodes[u];
    const [dux, duy] = tipDirs.get(u);
    for (let b = a + 1; b < tips.length; b++) {
      const v = tips[b];
      const [vx, vy, vz] = allNodes[v];
      const dx = vx - ux, dy = vy - uy;
      const dist = Math.hypot(dx, dy);
      if (dist < 1.5 || dist > 55) continue;
      const dz = Math.abs(vz - uz);
      if (dz > Math.max(2.6, dist * 0.10)) continue;

      const [dvx, dvy] = tipDirs.get(v);
      const nx = dx / dist, ny = dy / dist;
      const dotU = dux * nx + duy * ny;
      const dotV = -(dvx * nx + dvy * ny);
      const oppose = -(dux * dvx + duy * dvy);

      if (dist <= 12) {
        if (dotU < 0.40 || dotV < 0.40) continue;
      } else {
        if (dotU < 0.70 || dotV < 0.70 || oppose < 0.50) continue;
      }
      candidates.push({ u, v, dist });
    }
  }

  candidates.sort((a, b) => a.dist - b.dist);
  const stitched = new Set();

  for (const { u, v, dist } of candidates) {
    if (stitched.has(u) || stitched.has(v)) continue;
    const minDetour = Math.max(75, dist * 4.0);
    if (localGraphDistance(u, v, minDetour) < minDetour) continue;

    const [ux, uy, uz] = allNodes[u];
    const [vx, vy, vz] = allNodes[v];
    const ctx = classifySegmentContext(ux, uy, uz, vx, vy, vz);
    if (ctx.hitsSolidBuildingWall && !ctx.hasOverpassAbove) continue;

    const validReason =
      dist <= 14 ||
      (ctx.hasSameLevelRail && dist <= 42) ||
      (ctx.hasOverpassAbove && dist <= 55) ||
      (ctx.hasSameLevelRoadOrHwy && dist <= 26);

    if (!validReason) continue;

    const typeU = adj[u][0]?.[2] ?? 1;
    const typeV = adj[v][0]?.[2] ?? 1;
    const edgeType = typeU === 2 && typeV === 2 ? 2 : 1;
    if (connectWithDenseSpan(u, v, edgeType)) {
      stitched.add(u);
      stitched.add(v);
      tipToTipStitches++;
    }
  }
}

// Pass 4B: Tip-to-Edge T-continuation across rail crossings, underpasses, or pinched T-intersections
let tipToEdgeStitches = 0;
{
  const allEdgeGrid = buildEdgeGrid(() => true);
  const remainingTips = [];
  for (let i = 0; i < allNodes.length; i++) {
    if ((adj[i] || []).length === 1) remainingTips.push(i);
  }

  for (const u of remainingTips) {
    if ((adj[u] || []).length !== 1) continue;
    const dir = computeTipOutwardDir(u);
    if (!dir) continue;
    const [ux, uy, uz] = allNodes[u];
    const [dux, duy] = dir;

    // Sample forward along tip heading to find the nearest valid edge hit in front of the tip
    let bestHit = null;
    for (const probeDist of [6, 12, 18, 25]) {
      const px = ux + dux * probeDist;
      const py = uy + duy * probeDist;
      const hit = findClosestEdgeProjection(px, py, uz, allEdgeGrid, 10, 2.6, u);
      if (!hit) continue;
      const vx = hit.px - ux, vy = hit.py - uy;
      const dist = Math.hypot(vx, vy);
      if (dist < 1.5 || dist > 34) continue;
      const dotU = (dux * vx + duy * vy) / dist;
      if (dotU < 0.72) continue;
      if (!bestHit || dist < bestHit.actualDist) {
        bestHit = { ...hit, actualDist: dist };
      }
      if (dist <= 12) break;
    }
    if (!bestHit) continue;

    const dist = bestHit.actualDist;
    const minDetour = Math.max(65, dist * 4.0);
    if (localGraphDistance(u, bestHit.u, minDetour) < minDetour) continue;

    const ctx = classifySegmentContext(ux, uy, uz, bestHit.px, bestHit.py, bestHit.pz);
    if (ctx.hitsSolidBuildingWall && !ctx.hasOverpassAbove) continue;

    const validReason =
      dist <= 12 ||
      (ctx.hasSameLevelRail && dist <= 34) ||
      (ctx.hasOverpassAbove && dist <= 34) ||
      (ctx.hasSameLevelRoadOrHwy && dist <= 18);

    if (!validReason) continue;

    const targetNode = snapOrSplitEdge(bestHit);
    const typeU = adj[u][0]?.[2] ?? 1;
    const edgeType = typeU === 2 && bestHit.type === 2 ? 2 : 1;
    if (connectWithDenseSpan(u, targetNode, edgeType)) {
      tipToEdgeStitches++;
    }
  }
}
console.log(`Stitched continuations -> tip-to-tip: ${tipToTipStitches}, tip-to-edge: ${tipToEdgeStitches}`);

// 5. Prune tiny isolated < 4 node noise fragments
const compId = new Int32Array(allNodes.length).fill(-1);
const compSizes = [];
let curComp = 0;
for (let i = 0; i < allNodes.length; i++) {
  if (compId[i] !== -1) continue;
  const q = [i];
  compId[i] = curComp;
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    for (const [v] of adj[u] || []) {
      if (compId[v] === -1) {
        compId[v] = curComp;
        q.push(v);
      }
    }
  }
  compSizes.push(q.length);
  curComp++;
}

const remap = new Int32Array(allNodes.length).fill(-1);
const finalNodes = [];
for (let i = 0; i < allNodes.length; i++) {
  if (compSizes[compId[i]] >= 4) {
    remap[i] = finalNodes.length;
    finalNodes.push(allNodes[i]);
  }
}

const finalEdges = [];
const finalEdgeDedup = new Set();
const deg = new Int32Array(finalNodes.length);
for (const [u, v, , t] of allEdges) {
  const ru = remap[u];
  const rv = remap[v];
  if (ru === -1 || rv === -1 || ru === rv) continue;
  const a = ru < rv ? ru : rv;
  const b = ru < rv ? rv : ru;
  const key = `${a}:${b}`;
  if (finalEdgeDedup.has(key)) continue;
  finalEdgeDedup.add(key);
  const d = Math.round(Math.hypot(finalNodes[ru][0] - finalNodes[rv][0], finalNodes[ru][1] - finalNodes[rv][1]) * 10) / 10;
  finalEdges.push([ru, rv, d, t]);
  deg[ru]++;
  deg[rv]++;
}

const degCounts = new Map();
for (const x of deg) degCounts.set(x, (degCounts.get(x) || 0) + 1);
console.log('Degree distribution:', [...degCounts.entries()].sort((a, b) => a[0] - b[0]));

const nodesLngLat = finalNodes.map(([wx, wy, wz]) => {
  const [lng, lat] = gameWorldToLngLat(wx, wy);
  return [lng, lat, wz];
});
const outPath = path.join(ROOT_DIR, 'src/assets/data/gtavi/road-graph.json');
fs.writeFileSync(outPath, JSON.stringify({ nodes: nodesLngLat, edges: finalEdges }));
const stat = fs.statSync(outPath);
console.log(`Final graph: ${finalNodes.length} nodes, ${finalEdges.length} edges (${(stat.size / 1024).toFixed(1)} KB)`);
