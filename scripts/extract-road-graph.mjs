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
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

for (const node of gltf.nodes || []) {
  if (node.mesh === undefined) continue;
  const mesh = gltf.meshes[node.mesh];
  const name = (node.name || mesh.name || '').toLowerCase();
  if (name !== 'roads' && name !== 'freeway') continue;

  const target = name === 'freeway' ? hwyTris : roadTris;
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

      minX = Math.min(minX, x0, x1, x2);
      minY = Math.min(minY, y0, y1, y2);
      maxX = Math.max(maxX, x0, x1, x2);
      maxY = Math.max(maxY, y0, y1, y2);
      target.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
    }
  }
}

// High-precision 2.5m grid so narrow roads stay intact and skeletons center accurately
const CELL = 2.5;
const pad = 6;
const W = Math.ceil((maxX - minX) / CELL) + pad * 2;
const H = Math.ceil((maxY - minY) / CELL) + pad * 2;
console.log(`Grid: ${W} x ${H} (${((W * H) / 1e6).toFixed(2)} MP) at ${CELL}m/px`);

const DIRS = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0],           [1, 0],
  [-1, 1],  [0, 1],  [1, 1],
];

function edgeFn(ax, ay, bx, by, cx, cy) {
  return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
}

function rdp3d(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  const tolSq = tol * tol;

  while (stack.length > 0) {
    const [a, b] = stack.pop();
    if (b - a <= 1) continue;
    const ax = pts[a][0], ay = pts[a][1];
    const dx = pts[b][0] - ax, dy = pts[b][1] - ay;
    const lenSq = dx * dx + dy * dy;

    let maxD2 = -1;
    let maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, py = pts[i][1] - ay;
      let d2;
      if (lenSq < 1e-6) {
        d2 = px * px + py * py;
      } else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
        const cx = ax + t * dx - pts[i][0];
        const cy = ay + t * dy - pts[i][1];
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
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function extractLayerGraph(triangles, roadType) {
  const skel = new Uint8Array(W * H);
  const gridZ = new Float32Array(W * H).fill(-10000);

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

    const bx0 = Math.max(0, Math.floor(Math.min(gx0, gx1, gx2)));
    const bx1 = Math.min(W - 1, Math.ceil(Math.max(gx0, gx1, gx2)));
    const by0 = Math.max(0, Math.floor(Math.min(gy0, gy1, gy2)));
    const by1 = Math.min(H - 1, Math.ceil(Math.max(gy0, gy1, gy2)));

    const area = edgeFn(gx0, gy0, gx1, gy1, gx2, gy2);
    if (Math.abs(area) < 1e-6) continue;
    const sign = area > 0 ? 1 : -1;
    const invArea = 1 / area;

    for (let py = by0; py <= by1; py++) {
      const cy = py + 0.5;
      for (let px = bx0; px <= bx1; px++) {
        const cx = px + 0.5;
        const e0 = edgeFn(gx1, gy1, gx2, gy2, cx, cy);
        const e1 = edgeFn(gx2, gy2, gx0, gy0, cx, cy);
        const e2 = edgeFn(gx0, gy0, gx1, gy1, cx, cy);
        if (e0 * sign >= -0.35 && e1 * sign >= -0.35 && e2 * sign >= -0.35) {
          const pIdx = py * W + px;
          skel[pIdx] = 1;
          const b0 = Math.max(0, Math.min(1, e0 * invArea));
          const b1 = Math.max(0, Math.min(1, e1 * invArea));
          const b2 = Math.max(0, Math.min(1, e2 * invArea));
          const bSum = b0 + b1 + b2 || 1;
          const z = (b0 * tz0 + b1 * tz1 + b2 * tz2) / bSum;
          if (z > gridZ[pIdx]) gridZ[pIdx] = z;
        }
      }
    }
  }

  // Seal tiny 1-pixel interior pinholes (where >= 5 of 8 neighbors are road) so wide intersections don't form hollow rings!
  for (let pass = 0; pass < 2; pass++) {
    const fill = [];
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        if (skel[idx]) continue;
        const n =
          skel[idx - W - 1] + skel[idx - W] + skel[idx - W + 1] +
          skel[idx - 1] +                     skel[idx + 1] +
          skel[idx + W - 1] + skel[idx + W] + skel[idx + W + 1];
        if (n >= 5) fill.push(idx);
      }
    }
    for (const idx of fill) skel[idx] = 1;
  }

  // 1. Zhang-Suen Thinning (no artificial 45-iter cutoff so wide plazas/intersections thin completely to center)
  let changed = true;
  let iter = 0;
  const toRemove = [];
  while (changed && iter < 150) {
    changed = false;
    iter++;
    for (let step = 0; step < 2; step++) {
      toRemove.length = 0;
      for (let y = 1; y < H - 1; y++) {
        const row = y * W;
        for (let x = 1; x < W - 1; x++) {
          const idx = row + x;
          if (!skel[idx]) continue;
          const p2 = skel[idx - W];
          const p3 = skel[idx - W + 1];
          const p4 = skel[idx + 1];
          const p5 = skel[idx + W + 1];
          const p6 = skel[idx + W];
          const p7 = skel[idx + W - 1];
          const p8 = skel[idx - 1];
          const p9 = skel[idx - W - 1];

          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;

          let A = 0;
          if (!p2 && p3) A++;
          if (!p3 && p4) A++;
          if (!p4 && p5) A++;
          if (!p5 && p6) A++;
          if (!p6 && p7) A++;
          if (!p7 && p8) A++;
          if (!p8 && p9) A++;
          if (!p9 && p2) A++;
          if (A !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }
          toRemove.push(idx);
        }
      }
      if (toRemove.length > 0) {
        changed = true;
        for (const idx of toRemove) skel[idx] = 0;
      }
    }
  }
  console.log(`Layer ${roadType}: thinned in ${iter} iterations`);

  // 2. M-connectivity staircase pruning: removes 2x2 L-corners that cause /\/\/\ triangle ladders!
  for (let dir = 0; dir < 4; dir++) {
    toRemove.length = 0;
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        if (!skel[idx]) continue;
        const N = skel[idx - W];
        const S = skel[idx + W];
        const E = skel[idx + 1];
        const Wp = skel[idx - 1];
        const NE = skel[idx - W + 1];
        const NW = skel[idx - W - 1];
        const SE = skel[idx + W + 1];
        const SW = skel[idx + W - 1];

        let match = false;
        if (dir === 0) match = N && ((E && !NW && !SW && !Wp && !S) || (Wp && !NE && !SE && !E && !S));
        else if (dir === 1) match = S && ((E && !NW && !SW && !Wp && !N) || (Wp && !NE && !SE && !E && !N));
        else if (dir === 2) match = (N && E && !SW) && !(S && Wp);
        else match = (S && Wp && !NE) && !(N && E);

        if (match) {
          // Verify removing idx keeps its 8-neighborhood connected
          const nb = [N, NE, E, SE, S, SW, Wp, NW];
          let trans = 0;
          for (let k = 0; k < 8; k++) {
            if (!nb[k] && nb[(k + 1) & 7]) trans++;
          }
          const sum = N + NE + E + SE + S + SW + Wp + NW;
          if (sum >= 2 && trans === 1) {
            toRemove.push(idx);
          }
        }
      }
    }
    for (const idx of toRemove) skel[idx] = 0;
  }

  // 3. Prune tiny dead-end spurs (<= 4 pixels = 10m whiskers sticking out from corners)
  for (let pass = 0; pass < 4; pass++) {
    const tips = [];
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        if (!skel[idx]) continue;
        let deg = 0;
        for (const [dx, dy] of DIRS) {
          if (skel[(y + dy) * W + (x + dx)]) deg++;
        }
        if (deg === 1) tips.push(idx);
      }
    }
    // Only remove a tip if its single neighbor has deg >= 3 (short spur off a main road) or keep real long dead-ends?
    // Actually tracing <= 4px spurs from junctions is cleaner:
    if (pass === 0) {
      for (const tipIdx of tips) {
        const chain = [tipIdx];
        let cur = tipIdx;
        let prev = -1;
        let hitJunction = false;
        for (let step = 0; step < 5; step++) {
          const cx = cur % W;
          const cy = Math.floor(cur / W);
          let next = -1;
          let deg = 0;
          for (const [dx, dy] of DIRS) {
            const nIdx = (cy + dy) * W + (cx + dx);
            if (skel[nIdx]) {
              deg++;
              if (nIdx !== prev) next = nIdx;
            }
          }
          if (step > 0 && deg >= 3) {
            hitJunction = true;
            chain.pop(); // keep junction pixel itself!
            break;
          }
          if (deg !== 2 && step > 0) break;
          if (next === -1) break;
          prev = cur;
          cur = next;
          chain.push(cur);
        }
        if (hitJunction) {
          for (const c of chain) skel[c] = 0;
        }
      }
    }
  }

  function pixelToWorld(px, py) {
    const idx = py * W + px;
    const wx = minX + (px - pad + 0.5) * CELL;
    const wy = minY + (py - pad + 0.5) * CELL;
    let wz = gridZ[idx];
    if (wz <= -9000) {
      let sum = 0, cnt = 0;
      for (let r = 1; r <= 2 && cnt === 0; r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const nx = px + dx, ny = py + dy;
            if (nx >= 0 && nx < W && ny >= 0 && ny < H) {
              const z = gridZ[ny * W + nx];
              if (z > -9000) {
                sum += z;
                cnt++;
              }
            }
          }
        }
      }
      wz = cnt > 0 ? sum / cnt : 0;
    }
    return [wx, wy, wz];
  }

  // 4. Identify non-degree-2 pixels and merge adjacent junction clusters into ONE clean centroid node!
  const isSpecial = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const idx = row + x;
      if (!skel[idx]) continue;
      let deg = 0;
      for (const [dx, dy] of DIRS) {
        if (skel[(y + dy) * W + (x + dx)]) deg++;
      }
      if (deg !== 2) isSpecial[idx] = 1;
    }
  }

  const pixelClusterNode = new Int32Array(W * H).fill(-1);
  const nodes = [];

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const startIdx = y * W + x;
      if (!isSpecial[startIdx] || pixelClusterNode[startIdx] !== -1) continue;

      const cluster = [startIdx];
      const nodeId = nodes.length;
      pixelClusterNode[startIdx] = nodeId;
      let head = 0;
      let sumX = 0, sumY = 0, sumZ = 0;

      while (head < cluster.length) {
        const cur = cluster[head++];
        const cx = cur % W;
        const cy = Math.floor(cur / W);
        const [wx, wy, wz] = pixelToWorld(cx, cy);
        sumX += wx;
        sumY += wy;
        sumZ += wz;

        for (const [dx, dy] of DIRS) {
          const nIdx = (cy + dy) * W + (cx + dx);
          if (isSpecial[nIdx] && pixelClusterNode[nIdx] === -1) {
            pixelClusterNode[nIdx] = nodeId;
            cluster.push(nIdx);
          }
        }
      }

      const inv = 1 / cluster.length;
      nodes.push([
        sumX * inv,
        sumY * inv,
        Math.round(sumZ * inv * 10) / 10,
      ]);
    }
  }

  // 5. Trace degree-2 chains between junction clusters, smooth pixel jitter, and apply 2.2m RDP!
  const visitedDeg2 = new Uint8Array(W * H);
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

  function emitSmoothedChain(uNode, vNode, chainWorld) {
    // chainWorld includes [nodes[uNode], ...interiorWorldPts, nodes[vNode]]
    let pts = chainWorld;
    if (pts.length > 3) {
      // 3 passes of 3-point Laplacian smoothing on interior pixels to eliminate grid staircase noise
      for (let pass = 0; pass < 3; pass++) {
        const next = [pts[0]];
        for (let i = 1; i < pts.length - 1; i++) {
          const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
          next.push([
            p0[0] * 0.25 + p1[0] * 0.5 + p2[0] * 0.25,
            p0[1] * 0.25 + p1[1] * 0.5 + p2[1] * 0.25,
            p0[2] * 0.25 + p1[2] * 0.5 + p2[2] * 0.25,
          ]);
        }
        next.push(pts[pts.length - 1]);
        pts = next;
      }
      // 2.2m RDP: straight roads collapse to 1 single straight line, curves hug the road!
      pts = rdp3d(pts, 2.2);
    }

    let prev = uNode;
    for (let i = 1; i < pts.length - 1; i++) {
      const midId = nodes.length;
      nodes.push([pts[i][0], pts[i][1], Math.round(pts[i][2] * 10) / 10]);
      addEdge(prev, midId);
      prev = midId;
    }
    addEdge(prev, vNode);
  }

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const startIdx = y * W + x;
      const startNode = pixelClusterNode[startIdx];
      if (startNode === -1) continue;

      for (const [dx, dy] of DIRS) {
        let cx = x + dx;
        let cy = y + dy;
        let cIdx = cy * W + cx;
        if (!skel[cIdx]) continue;

        const nbCluster = pixelClusterNode[cIdx];
        if (nbCluster !== -1) {
          if (nbCluster !== startNode) addEdge(startNode, nbCluster);
          continue;
        }
        if (visitedDeg2[cIdx]) continue;

        const chain = [nodes[startNode]];
        let px = x, py = y;
        let endNode = -1;

        while (true) {
          visitedDeg2[cIdx] = 1;
          chain.push(pixelToWorld(cx, cy));

          let nextX = -1, nextY = -1;
          // Prefer stepping into an end junction cluster if adjacent
          for (const [ndx, ndy] of DIRS) {
            const nx = cx + ndx, ny = cy + ndy;
            if (nx === px && ny === py) continue;
            const nIdx = ny * W + nx;
            if (!skel[nIdx]) continue;
            if (pixelClusterNode[nIdx] !== -1) {
              if (pixelClusterNode[nIdx] !== startNode || chain.length > 4) {
                endNode = pixelClusterNode[nIdx];
                break;
              }
            }
          }
          if (endNode !== -1) break;

          for (const [ndx, ndy] of DIRS) {
            const nx = cx + ndx, ny = cy + ndy;
            if (nx === px && ny === py) continue;
            const nIdx = ny * W + nx;
            if (skel[nIdx] && pixelClusterNode[nIdx] === -1 && !visitedDeg2[nIdx]) {
              nextX = nx;
              nextY = ny;
              break;
            }
          }
          if (nextX === -1) break;
          px = cx;
          py = cy;
          cx = nextX;
          cy = nextY;
          cIdx = cy * W + cx;
        }

        if (endNode !== -1) {
          chain.push(nodes[endNode]);
          emitSmoothedChain(startNode, endNode, chain);
        }
      }
    }
  }

  return { nodes, edges };
}

const roadGraph = extractLayerGraph(roadTris, 1);
const hwyGraph = extractLayerGraph(hwyTris, 2);
console.log(`Refined Road layer:    ${roadGraph.nodes.length} nodes, ${roadGraph.edges.length} edges`);
console.log(`Refined Highway layer: ${hwyGraph.nodes.length} nodes, ${hwyGraph.edges.length} edges`);

const allNodes = [...roadGraph.nodes, ...hwyGraph.nodes];
const hwyOffset = roadGraph.nodes.length;
const allEdges = [
  ...roadGraph.edges,
  ...hwyGraph.edges.map(([u, v, d, t]) => [u + hwyOffset, v + hwyOffset, d, t]),
];

// Connect road <-> highway at same-level ramp endpoints/junctions (|dz| < 3.5m, dist < 20m)
const BUCKET = 20;
const roadBuckets = new Map();
for (let i = 0; i < roadGraph.nodes.length; i++) {
  const [rx, ry] = roadGraph.nodes[i];
  const key = `${Math.floor(rx / BUCKET)},${Math.floor(ry / BUCKET)}`;
  let list = roadBuckets.get(key);
  if (!list) {
    list = [];
    roadBuckets.set(key, list);
  }
  list.push(i);
}

let bridges = 0;
for (let hi = 0; hi < hwyGraph.nodes.length; hi++) {
  const [hx, hy, hz] = hwyGraph.nodes[hi];
  const bx = Math.floor(hx / BUCKET);
  const by = Math.floor(hy / BUCKET);
  let bestRoad = -1;
  let bestDist = 20;

  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      const list = roadBuckets.get(`${bx + ox},${by + oy}`);
      if (!list) continue;
      for (const ri of list) {
        const [rx, ry, rz] = roadGraph.nodes[ri];
        if (Math.abs(hz - rz) > 3.5) continue;
        const d = Math.hypot(hx - rx, hy - ry);
        if (d < bestDist) {
          bestDist = d;
          bestRoad = ri;
        }
      }
    }
  }
  if (bestRoad !== -1) {
    allEdges.push([bestRoad, hwyOffset + hi, Math.round(bestDist * 10) / 10, 1]);
    bridges++;
  }
}
console.log(`Connected ${bridges} same-level road <-> highway ramp junctions`);

// Prune tiny isolated < 3 node noise
const adjTemp = Array.from({ length: allNodes.length }, () => []);
for (const [u, v] of allEdges) {
  adjTemp[u].push(v);
  adjTemp[v].push(u);
}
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
    for (const v of adjTemp[u]) {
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
  if (compSizes[compId[i]] >= 3) {
    remap[i] = finalNodes.length;
    finalNodes.push(allNodes[i]);
  }
}
const finalEdges = [];
const deg = new Int32Array(finalNodes.length);
for (const [u, v, d, t] of allEdges) {
  const ru = remap[u];
  const rv = remap[v];
  if (ru !== -1 && rv !== -1) {
    finalEdges.push([ru, rv, d, t]);
    deg[ru]++;
    deg[rv]++;
  }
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
