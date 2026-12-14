import { Injectable } from '@angular/core';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshoptDecoder } from 'meshoptimizer';
import type * as maplibregl from 'maplibre-gl';
import { GTAVI_GRID } from '../utils/coordinates';

interface ThemePalette {
  background: string;
  colors: Uint16Array;
}

export interface MarkerBillboardItem {
  mercX: number;
  mercY: number;
  w: number;
  h: number;
  alpha: number;
  icon: string;
  img: HTMLCanvasElement | HTMLImageElement;
}

export interface Native3DLayerHandle extends maplibregl.CustomLayerInterface {
  backgroundColor: string;
  setTheme(theme: 'day' | 'night'): Promise<void>;
  setSsaoMode(mode: 'on' | 'debug' | 'off'): void;
  setSsaoStrength(strength: number): void;
  setSsaoHeight(height: number): void;
  setDebugTransform(oxDeg: number, oyDeg: number, sx: number, sy: number): void;
  projectGameWorldToScreen(x: number, y: number, z: number, width: number, height: number): { x: number; y: number } | null;
  setGpsRoute(
    worldPoints: [number, number, number][],
    offRoadSegments?: [[number, number, number], [number, number, number]][]
  ): void;
  setDebugRoads(segments: { seg: [[number, number, number], [number, number, number]]; type: number }[]): void;
  setMarkerBillboards(items: MarkerBillboardItem[], viewportW: number, viewportH: number): void;
  dispose(): void;
}

export interface RegionHoverWallHandle extends maplibregl.CustomLayerInterface {
  setGeometry(geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon | null): void;
  setOpacity(opacity: number): void;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

@Injectable({
  providedIn: 'root',
})
export class Native3DService {
  private readonly basePath = 'assets/tiles/native-3d-v3/';
  private readonly cacheName = 'gtavi-3d-v3';

  private async openCache(): Promise<Cache | null> {
    if (typeof caches === 'undefined') return null;
    try {
      return await caches.open(this.cacheName);
    } catch {
      return null;
    }
  }

  private async fetchCachedBuffer(
    url: string,
    signal: AbortSignal,
    gzipped = false
  ): Promise<ArrayBuffer> {
    const cache = await this.openCache();
    const cacheKey = url.replace(/\.gz$/, '');
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) return hit.arrayBuffer();
    }

    const resp = await fetch(url, { signal });
    if (!resp.ok) throw new Error(`3D map HTTP ${resp.status}`);

    let buf = await resp.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    const isGzipMagic = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
    if (gzipped && isGzipMagic && typeof DecompressionStream !== 'undefined') {
      const decompressed = new Response(
        new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
      );
      buf = await decompressed.arrayBuffer();
    }

    if (cache) {
      void cache
        .put(
          cacheKey,
          new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } })
        )
        .catch(() => {});
    }
    return buf;
  }

  private async fetchPalette(theme: 'day' | 'night', signal: AbortSignal): Promise<any> {
    const url = `${this.basePath}${theme}.json`;
    const cache = await this.openCache();
    if (cache) {
      const hit = await cache.match(url);
      if (hit) return hit.json();
    }
    const resp = await fetch(url, { signal });
    if (!resp.ok) throw new Error(`3D map ${theme} material HTTP ${resp.status}`);
    const text = await resp.text();
    if (cache) {
      void cache
        .put(url, new Response(text, { headers: { 'Content-Type': 'application/json' } }))
        .catch(() => {});
    }
    return JSON.parse(text);
  }

  private decodePalette(raw: any, theme: 'day' | 'night', userData: any): ThemePalette {
    const { colors: hex, background, encoding } = raw;
    const slots = userData?.nativePaletteSlots;
    if (
      raw?.schema !== 1 ||
      raw?.theme !== theme ||
      typeof userData?.nativePalette !== 'string' ||
      raw?.id !== userData.nativePalette ||
      !Number.isInteger(slots) ||
      slots < 1 ||
      typeof hex !== 'string' ||
      hex.length !== slots * 6 ||
      !/^[0-9a-f]+$/i.test(hex) ||
      typeof background !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(background) ||
      encoding !== (theme === 'day' ? 'linear8' : 'srgb8')
    ) {
      throw new Error(`Invalid 3D map ${theme} material`);
    }

    const out = new Uint16Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      const byteVal = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      if (encoding === 'linear8') {
        out[i] = byteVal * 257;
      } else {
        const n = byteVal / 255;
        const lin = n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        out[i] = Math.round(lin * 65535);
      }
    }
    return { background, colors: out };
  }

  private buildPaletteColorAttribute(
    geom: THREE.BufferGeometry,
    palette: ThemePalette
  ): THREE.BufferAttribute | null {
    const palAttr = geom.getAttribute('_palette');
    const posAttr = geom.getAttribute('position');
    if (!palAttr || palAttr.itemSize !== 1 || palAttr.count !== posAttr.count) {
      return null;
    }
    const count = palAttr.count;
    const arr = new Uint16Array(count * 3);
    const colors = palette.colors;
    const colorLen = colors.length;
    const palArr = palAttr instanceof THREE.BufferAttribute ? palAttr.array : null;

    if (palArr) {
      for (let i = 0, j = 0; i < count; i++, j += 3) {
        const idx = palArr[i] * 3;
        if (idx >= 0 && idx + 2 < colorLen) {
          arr[j] = colors[idx];
          arr[j + 1] = colors[idx + 1];
          arr[j + 2] = colors[idx + 2];
        }
      }
    } else {
      for (let i = 0, j = 0; i < count; i++, j += 3) {
        const idx = palAttr.getX(i) * 3;
        if (idx >= 0 && idx + 2 < colorLen) {
          arr[j] = colors[idx];
          arr[j + 1] = colors[idx + 1];
          arr[j + 2] = colors[idx + 2];
        }
      }
    }

    const colorAttr = new THREE.BufferAttribute(arr, 3, true);
    colorAttr.needsUpdate = true;
    return colorAttr;
  }

  async createLayer(
    signal: AbortSignal,
    initialTheme: 'day' | 'night' = 'day'
  ): Promise<Native3DLayerHandle> {
    await MeshoptDecoder.ready;
    const [glbBuf, rawPalette] = await Promise.all([
      this.fetchCachedBuffer(`${this.basePath}geometry.glb.gz`, signal, true),
      this.fetchPalette(initialTheme, signal),
    ]);

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.parseAsync(glbBuf, this.basePath);
    const userData = gltf.scene.userData;
    let activePalette = this.decodePalette(rawPalette, initialTheme, userData);
    let activeTheme: 'day' | 'night' = initialTheme;

    const internalAbort = new AbortController();
    const paletteCache = new Map<string, Promise<ThemePalette>>([
      [initialTheme, Promise.resolve(activePalette)],
    ]);
    let themeReqId = 0;

    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.matrixAutoUpdate = false;
    const camera = new THREE.Camera();

    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xffffff, Math.PI);
    const sunLight = new THREE.DirectionalLight(0xfff8ed, 0);
    sunLight.position.set(0.65, 1.0, 0.45);
    const fillLight = new THREE.DirectionalLight(0x9ec5ff, 0);
    fillLight.position.set(-0.7, 0.4, -0.6);
    scene.add(hemiLight, sunLight, fillLight);
    const colorGeoms: THREE.BufferGeometry[] = [];
    const initialAttrs: THREE.BufferAttribute[] = [];
    const themeColorAttrs = new Map<string, THREE.BufferAttribute[]>([
      [initialTheme, initialAttrs],
    ]);
    const materials = new Set<THREE.Material>();
    const matByPriority = new Map<number, THREE.Material>();
    let waterMat: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | null = null;

    const surfacePriority: Record<string, number> = {
      land: 0,
      water: 1,
      shore: 2,
      terrainpatch: 2.5,
      roads: 3,
      freeway: 4,
      rail: 5,
      runway: 6,
      buildings: 7,
      buildingdetail: 8,
      markings: 9,
    };

    const aoUniforms = {
      uAoHeight: { value: 300.0 },
      uAoStrength: { value: 0.175 },
    };
    let maxBuildingY = 0;

    const groupedGeoms = new Map<
      string,
      { priority: number; mat: THREE.Material; geoms: THREE.BufferGeometry[] }
    >();

    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const geom = obj.geometry.clone().applyMatrix4(obj.matrixWorld);
      let node: THREE.Object3D | null = obj;
      let priority = 0;
      while (node) {
        const cleanName = node.name.replace(/_\d+$/, '');
        if (Object.hasOwn(surfacePriority, cleanName)) {
          priority = surfacePriority[cleanName];
          break;
        }
        node = node.parent;
      }

      if (priority === 7) {
        geom.computeBoundingBox();
        if (geom.boundingBox && geom.boundingBox.max.y > maxBuildingY) {
          maxBuildingY = geom.boundingBox.max.y;
        }
      }

      let matForPriority = matByPriority.get(priority);
      if (!matForPriority) {
        const baseMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const isLitStructure = priority === 4 || priority === 7 || priority === 8;
        let cloned: THREE.Material;
        if (isLitStructure) {
          cloned = new THREE.MeshBasicMaterial({
            vertexColors: true,
            polygonOffset: priority > 0,
            polygonOffsetFactor: 0,
            polygonOffsetUnits: -2 * priority,
          });
        } else {
          cloned = baseMat.clone();
          cloned.polygonOffset = priority > 0;
          cloned.polygonOffsetFactor = 0;
          cloned.polygonOffsetUnits = -2 * priority;
          if ('vertexColors' in cloned) {
            if (priority === 1) {
              (cloned as any).vertexColors = false;
              (cloned as any).color?.set(activePalette.background);
              waterMat = cloned as any;
            } else {
              (cloned as any).vertexColors = true;
            }
          }
        }
        matByPriority.set(priority, cloned);
        materials.add(cloned);
        matForPriority = cloned;
      }

      const attrSig = Object.keys(geom.attributes).sort().join(',');
      const groupKey = `${priority}|${attrSig}|${geom.index ? 1 : 0}`;
      let entry = groupedGeoms.get(groupKey);
      if (!entry) {
        entry = { priority, mat: matForPriority, geoms: [] };
        groupedGeoms.set(groupKey, entry);
      }
      entry.geoms.push(geom);
      obj.geometry.dispose();
    });

    for (const { priority, mat, geoms } of groupedGeoms.values()) {
      let finalGeoms: THREE.BufferGeometry[];
      if (geoms.length > 1) {
        const merged = mergeGeometries(geoms, false);
        if (merged) {
          for (const g of geoms) g.dispose();
          finalGeoms = [merged];
        } else {
          finalGeoms = geoms;
        }
      } else {
        finalGeoms = geoms;
      }

      for (const geom of finalGeoms) {
        if (priority !== 1 && geom.getAttribute('_palette')) {
          const attr = this.buildPaletteColorAttribute(geom, activePalette);
          if (attr) {
            geom.setAttribute('color', attr);
            colorGeoms.push(geom);
            initialAttrs.push(attr);
          }
        }
        const mesh = new THREE.Mesh(geom, mat);
        mesh.renderOrder = priority;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrixWorld(true);
        scene.add(mesh);
      }
    }

    if (maxBuildingY > 0) {
      aoUniforms.uAoHeight.value = Math.max(4, maxBuildingY * 0.14);
    }

    const w = 1 / (GTAVI_GRID.size * 2 ** GTAVI_GRID.baseZoom);
    const tx = (GTAVI_GRID.origin[0] - GTAVI_GRID.left / GTAVI_GRID.size) / 2 ** GTAVI_GRID.baseZoom;
    const ty = (GTAVI_GRID.origin[1] + GTAVI_GRID.top / GTAVI_GRID.size) / 2 ** GTAVI_GRID.baseZoom;
    const worldMatrix = new THREE.Matrix4().set(
      w, 0, 0, tx,
      0, 0, w, ty,
      0, w, 0, 0,
      0, 0, 0, 1
    );

    let renderer: THREE.WebGLRenderer | null = null;
    let mapRef: maplibregl.Map | null = null;
    let ssaoTarget: THREE.WebGLRenderTarget | null = null;
    let lastW = 0;
    let lastH = 0;
    const lastMainMatrix = new THREE.Matrix4();
    let hasMainMatrix = false;
    let gpsMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
    let gpsOffRoadLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial> | null = null;
    let debugRoadLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null;

    // Ground-level 3D marker billboards (occluded by buildings via depthTest)
    const ATLAS_SIZE = 2048;
    const CELL_SIZE = 64;
    const ATLAS_COLS = ATLAS_SIZE / CELL_SIZE; // 32x32 = 1024 icon slots
    const atlasCanvas = document.createElement('canvas');
    atlasCanvas.width = ATLAS_SIZE;
    atlasCanvas.height = ATLAS_SIZE;
    const atlasCtx = atlasCanvas.getContext('2d');
    const atlasTex = new THREE.CanvasTexture(atlasCanvas);
    atlasTex.flipY = false;
    atlasTex.minFilter = THREE.LinearFilter;
    atlasTex.magFilter = THREE.LinearFilter;
    atlasTex.generateMipmaps = false;
    const atlasSlots = new Map<string, [number, number, number, number]>();
    let nextAtlasSlot = 0;

    const ensureAtlasSlot = (
      icon: string,
      img: HTMLCanvasElement | HTMLImageElement
    ): [number, number, number, number] | null => {
      const existing = atlasSlots.get(icon);
      if (existing) return existing;
      if (!atlasCtx || nextAtlasSlot >= ATLAS_COLS * ATLAS_COLS) return null;
      const idx = nextAtlasSlot++;
      const col = idx % ATLAS_COLS;
      const row = Math.floor(idx / ATLAS_COLS);
      const px = col * CELL_SIZE + 1;
      const py = row * CELL_SIZE + 1;
      const inner = CELL_SIZE - 2;
      atlasCtx.clearRect(col * CELL_SIZE, row * CELL_SIZE, CELL_SIZE, CELL_SIZE);
      atlasCtx.drawImage(img, px, py, inner, inner);
      atlasTex.needsUpdate = true;
      const uv: [number, number, number, number] = [
        px / ATLAS_SIZE,
        py / ATLAS_SIZE,
        (px + inner) / ATLAS_SIZE,
        (py + inner) / ATLAS_SIZE,
      ];
      atlasSlots.set(icon, uv);
      return uv;
    };

    const markerViewport = new THREE.Vector2(1280, 720);
    const makeMarkerMaterial = (alphaMul: number, depthFunc: THREE.DepthModes) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uAtlas: { value: atlasTex },
          uViewport: { value: markerViewport },
          uAlphaMul: { value: alphaMul },
        },
        vertexShader: /* glsl */ `
          attribute vec2 aCorner;
          attribute vec2 aSize;
          attribute float aAlpha;
          uniform vec2 uViewport;
          varying vec2 vUv;
          varying float vAlpha;
          void main() {
            vUv = uv;
            vAlpha = aAlpha;
            vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            clip.xy += (aCorner * aSize / max(uViewport, vec2(1.0))) * clip.w;
            clip.z -= 0.0002 * clip.w;
            gl_Position = clip;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uAtlas;
          uniform float uAlphaMul;
          varying vec2 vUv;
          varying float vAlpha;
          void main() {
            vec4 tex = texture2D(uAtlas, vUv);
            float a = tex.a * vAlpha * uAlphaMul;
            if (a < 0.02) discard;
            gl_FragColor = vec4(tex.rgb, a);
          }
        `,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        depthFunc,
        side: THREE.DoubleSide,
      });
    const markerMaterial = makeMarkerMaterial(1.0, THREE.LessEqualDepth);
    const markerOccludedMaterial = makeMarkerMaterial(0.35, THREE.GreaterDepth);
    let markerMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
    let markerOccludedMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
    let markerCapacity = 0;
    const debugRoadMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthTest: true,
      depthWrite: false,
    });
    const gpsOffRoadMaterial = new THREE.LineDashedMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.72,
      dashSize: 8,
      gapSize: 8,
      depthTest: true,
      depthWrite: false,
    });
    const gpsMaterial = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: /* glsl */ `
        attribute float aProgress;
        attribute float aDist;
        varying float vProgress;
        varying float vDist;
        void main() {
          vProgress = aProgress;
          vDist = aDist;
          gl_Position = projectionMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vProgress;
        varying float vDist;
        void main() {
          float alpha = smoothstep(0.0, 28.0, vDist) * 0.84;
          vec3 col = mix(vec3(0.22, 0.74, 0.97), vec3(0.055, 0.647, 0.914), vProgress);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const invProjMatrix = new THREE.Matrix4();
    const ssaoScene = new THREE.Scene();
    const ssaoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const ssaoGeo = new THREE.PlaneGeometry(2, 2);
    const ssaoUniforms = {
      tColor: { value: null as THREE.Texture | null },
      tDepth: { value: null as THREE.DepthTexture | null },
      uInvProj: { value: invProjMatrix },
      uTexelSize: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
      uAoStrength: aoUniforms.uAoStrength,
      uAoHeight: aoUniforms.uAoHeight,
      uDebugMode: { value: 0 },
    };
    const ssaoMat = new THREE.ShaderMaterial({
      uniforms: ssaoUniforms,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform mat4 uInvProj;
        uniform vec2 uTexelSize;
        uniform float uAoStrength;
        uniform float uAoHeight;
        uniform float uDebugMode;
        varying vec2 vUv;

        float ign(vec2 px) {
          return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
        }

        void main() {
          vec4 col = texture2D(tColor, vUv);
          if (col.a < 0.01) discard;
          if (uDebugMode > 1.5) {
            gl_FragColor = col;
            return;
          }
          float d0 = texture2D(tDepth, vUv).r;
          if (d0 >= 0.9999) {
            gl_FragColor = uDebugMode > 0.5 ? vec4(1.0, 1.0, 1.0, col.a) : col;
            return;
          }

          float angle = ign(vUv / uTexelSize) * 6.2831853;
          float ca = cos(angle);
          float sa = sin(angle);
          mat2 rot = mat2(ca, -sa, sa, ca);

          // Symmetric screen-space depth-obscurance (d is linear in screen space on flat planes)
          float radiusPx = 12.0;
          float maxDepthDiff = 0.015;
          float occ = 0.0;

          vec2 taps[8];
          taps[0] = vec2( 0.25,  0.00);
          taps[1] = vec2( 0.20,  0.20);
          taps[2] = vec2( 0.00,  0.42);
          taps[3] = vec2(-0.35,  0.35);
          taps[4] = vec2( 0.65,  0.00);
          taps[5] = vec2( 0.50,  0.50);
          taps[6] = vec2( 0.00,  0.85);
          taps[7] = vec2(-0.68,  0.68);

          for (int i = 0; i < 8; i++) {
            vec2 off = rot * taps[i] * radiusPx * uTexelSize;
            vec2 uv1 = clamp(vUv + off, 0.001, 0.999);
            vec2 uv2 = clamp(vUv - off, 0.001, 0.999);
            float d1 = texture2D(tDepth, uv1).r;
            float d2 = texture2D(tDepth, uv2).r;
            float diff1 = d0 - d1;
            float diff2 = d0 - d2;
            // Weight valid nearby occluders; reject distant foreground objects (> maxDepthDiff)
            float w1 = (diff1 > 0.00001 && diff1 < maxDepthDiff) ? smoothstep(0.0, 0.0004, diff1) * (1.0 - smoothstep(0.002, maxDepthDiff, diff1)) : 0.0;
            float w2 = (diff2 > 0.00001 && diff2 < maxDepthDiff) ? smoothstep(0.0, 0.0004, diff2) * (1.0 - smoothstep(0.002, maxDepthDiff, diff2)) : 0.0;
            float avgDiff = d0 - 0.5 * (d1 + d2);
            if (avgDiff > 0.00001) {
              occ += max(w1, w2) * smoothstep(0.0, 0.0003, avgDiff);
            }
          }

          float ao = clamp((occ / 8.0) * 1.8, 0.0, 1.0);
          if (uAoHeight > 0.0) {
            vec4 worldPos = uInvProj * vec4(vUv * 2.0 - 1.0, d0 * 2.0 - 1.0, 1.0);
            float heightY = worldPos.y / max(abs(worldPos.w), 1e-6);
            float heightMask = 1.0 - smoothstep(uAoHeight * 0.85, uAoHeight * 1.15 + 1.0, heightY);
            ao *= heightMask;
          }
          vec3 shaded = uDebugMode > 0.5
            ? mix(vec3(1.0), vec3(1.0, 0.0, 0.0), ao)
            : col.rgb * (1.0 - ao * uAoStrength);
          gl_FragColor = vec4(shaded, col.a);
          #include <colorspace_fragment>
        }
      `,
      blending: THREE.NoBlending,
      transparent: false,
      depthTest: false,
      depthWrite: false,
    });
    ssaoScene.add(new THREE.Mesh(ssaoGeo, ssaoMat));

    const decodeFn = this.decodePalette.bind(this);
    const buildAttrFn = this.buildPaletteColorAttribute.bind(this);
    const fetchPaletteFn = this.fetchPalette.bind(this);

    let currentSsaoMode: 'on' | 'debug' | 'off' = 'on';
    const applyLighting = (_theme: 'day' | 'night', _mode: 'on' | 'debug' | 'off') => {
      hemiLight.color.setHex(0xffffff);
      hemiLight.groundColor.setHex(0xffffff);
      hemiLight.intensity = Math.PI;
      sunLight.intensity = 0;
      fillLight.intensity = 0;
    };

    const layer: Native3DLayerHandle = {
      id: 'native-pause-map-3d',
      type: 'custom',
      renderingMode: '3d',
      get backgroundColor() {
        return activePalette.background;
      },
      setSsaoMode(mode: 'on' | 'debug' | 'off') {
        currentSsaoMode = mode;
        ssaoUniforms.uDebugMode.value = mode === 'debug' ? 1 : mode === 'off' ? 2 : 0;
        applyLighting(activeTheme, mode);
        mapRef?.triggerRepaint();
      },
      setSsaoStrength(strength: number) {
        const clamped = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0.175;
        aoUniforms.uAoStrength.value = clamped;
        mapRef?.triggerRepaint();
      },
      setSsaoHeight(height: number) {
        const clamped = Number.isFinite(height) ? Math.max(0, height) : 24;
        aoUniforms.uAoHeight.value = clamped;
        mapRef?.triggerRepaint();
      },
      setDebugTransform(oxDeg: number, oyDeg: number, sx: number, sy: number) {
        const oxMerc = oxDeg / 360;
        const oyMerc = -oyDeg / 360;
        const wx = w * sx;
        const wy = w * sy;
        const cx = tx + w * 0; // anchor at world origin
        const cy = ty;
        worldMatrix.set(
          wx, 0, 0, cx + oxMerc,
          0, 0, wy, cy + oyMerc,
          0, w, 0, 0,
          0, 0, 0, 1
        );
        mapRef?.triggerRepaint();
      },
      async setTheme(theme: 'day' | 'night') {
        if (internalAbort.signal.aborted) return;
        const req = ++themeReqId;
        if (theme === activeTheme) return;
        let prom = paletteCache.get(theme);
        if (!prom) {
          prom = fetchPaletteFn(theme, internalAbort.signal).then((raw) =>
            decodeFn(raw, theme, userData)
          );
          paletteCache.set(theme, prom);
          prom.catch(() => paletteCache.delete(theme));
        }
        const next = await prom;
        if (internalAbort.signal.aborted || req !== themeReqId || next === activePalette) return;

        let cachedAttrs = themeColorAttrs.get(theme);
        if (!cachedAttrs) {
          cachedAttrs = new Array<THREE.BufferAttribute>(colorGeoms.length);
          for (let i = 0; i < colorGeoms.length; i++) {
            const attr = buildAttrFn(colorGeoms[i], next);
            if (attr) cachedAttrs[i] = attr;
          }
          themeColorAttrs.set(theme, cachedAttrs);
        }
        for (let i = 0; i < colorGeoms.length; i++) {
          const attr = cachedAttrs[i];
          if (attr) colorGeoms[i].setAttribute('color', attr);
        }

        (waterMat as any)?.color?.set(next.background);
        activePalette = next;
        activeTheme = theme;
        applyLighting(theme, currentSsaoMode);
        mapRef?.triggerRepaint();
      },
      onAdd(map, gl) {
        renderer = new THREE.WebGLRenderer({
          canvas: map.getCanvas(),
          context: gl,
          antialias: true,
          alpha: true,
        });
        renderer.autoClear = false;
        mapRef = map;
      },
      render(gl, args: any) {
        if (!renderer) return;
        const canvas = renderer.domElement;
        const wPx = canvas.width;
        const hPx = canvas.height;
        if (wPx <= 0 || hPx <= 0) return;

        const mainMatrix = args?.defaultProjectionData?.mainMatrix ?? args;
        lastMainMatrix.fromArray(mainMatrix);
        hasMainMatrix = true;
        camera.projectionMatrix.fromArray(mainMatrix).multiply(worldMatrix);

        if (currentSsaoMode === 'off') {
          renderer.resetState();
          renderer.render(scene, camera);
          renderer.resetState();
          if ('bindVertexArray' in gl) {
            (gl as WebGL2RenderingContext).bindVertexArray(null);
          }
          return;
        }

        if (!ssaoTarget || lastW !== wPx || lastH !== hPx) {
          lastW = wPx;
          lastH = hPx;
          renderer.setPixelRatio(1);
          renderer.setSize(wPx, hPx, false);
          ssaoTarget?.dispose();
          const depthTex = new THREE.DepthTexture(wPx, hPx, THREE.UnsignedIntType);
          depthTex.format = THREE.DepthFormat;
          depthTex.minFilter = THREE.NearestFilter;
          depthTex.magFilter = THREE.NearestFilter;
          depthTex.generateMipmaps = false;
          ssaoTarget = new THREE.WebGLRenderTarget(wPx, hPx, {
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            format: THREE.RGBAFormat,
            type: THREE.HalfFloatType,
            depthBuffer: true,
            depthTexture: depthTex,
          });
          ssaoUniforms.tColor.value = ssaoTarget.texture;
          ssaoUniforms.tDepth.value = depthTex;
        }
        ssaoUniforms.uTexelSize.value.set(1 / wPx, 1 / hPx);
        invProjMatrix.copy(camera.projectionMatrix).invert();

        const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
        renderer.resetState();
        renderer.setRenderTarget(ssaoTarget);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, false);
        renderer.render(scene, camera);

        renderer.setRenderTarget(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
        (renderer.state as any).bindFramebuffer?.(gl.FRAMEBUFFER, prevFbo);
        renderer.render(ssaoScene, ssaoCamera);
        renderer.resetState();
        if ('bindVertexArray' in gl) {
          (gl as WebGL2RenderingContext).bindVertexArray(null);
        }
      },
      onRemove() {
        ssaoTarget?.dispose();
        ssaoTarget = null;
        renderer?.dispose();
        renderer = null;
        mapRef = null;
      },
      projectGameWorldToScreen(x: number, y: number, z: number, width: number, height: number) {
        if (!hasMainMatrix || width <= 0 || height <= 0) return null;
        const mercX = tx + w * x;
        const mercY = ty - w * y;
        const mercZ = w * z;
        const clip = new THREE.Vector4(mercX, mercY, mercZ, 1).applyMatrix4(lastMainMatrix);
        if (clip.w <= 0) return null;
        return {
          x: ((clip.x / clip.w) * 0.5 + 0.5) * width,
          y: (0.5 - (clip.y / clip.w) * 0.5) * height,
        };
      },
      setGpsRoute(
        worldPoints: [number, number, number][],
        offRoadSegments: [[number, number, number], [number, number, number]][] = []
      ) {
        if (gpsMesh) {
          scene.remove(gpsMesh);
          gpsMesh.geometry.dispose();
          gpsMesh = null;
        }
        if (gpsOffRoadLines) {
          scene.remove(gpsOffRoadLines);
          gpsOffRoadLines.geometry.dispose();
          gpsOffRoadLines = null;
        }
        if (offRoadSegments.length > 0) {
          const lineVerts = new Float32Array(offRoadSegments.length * 6);
          for (let i = 0; i < offRoadSegments.length; i++) {
            const [a, b] = offRoadSegments[i];
            const base = i * 6;
            lineVerts[base] = a[0];
            lineVerts[base + 1] = a[2] + 1.4;
            lineVerts[base + 2] = -a[1];
            lineVerts[base + 3] = b[0];
            lineVerts[base + 4] = b[2] + 1.4;
            lineVerts[base + 5] = -b[1];
          }
          const lineGeo = new THREE.BufferGeometry();
          lineGeo.setAttribute('position', new THREE.BufferAttribute(lineVerts, 3));
          gpsOffRoadLines = new THREE.LineSegments(lineGeo, gpsOffRoadMaterial);
          gpsOffRoadLines.computeLineDistances();
          gpsOffRoadLines.frustumCulled = false;
          gpsOffRoadLines.renderOrder = 2;
          scene.add(gpsOffRoadLines);
        }
        if (worldPoints.length >= 2) {
          const n = worldPoints.length;
          const cumDist = new Float32Array(n);
          let totalDist = 0;
          for (let i = 1; i < n; i++) {
            const dx = worldPoints[i][0] - worldPoints[i - 1][0];
            const dy = worldPoints[i][1] - worldPoints[i - 1][1];
            const dz = worldPoints[i][2] - worldPoints[i - 1][2];
            totalDist += Math.hypot(dx, dy, dz);
            cumDist[i] = totalDist;
          }
          const invTotal = totalDist > 1e-3 ? 1 / totalDist : 1;
          const halfWidth = 2.8;
          const positions = new Float32Array(n * 2 * 3);
          const progress = new Float32Array(n * 2);
          const distAttr = new Float32Array(n * 2);
          const indices: number[] = [];

          for (let i = 0; i < n; i++) {
            const [gx, gy, gz] = worldPoints[i];
            const prev = worldPoints[Math.max(0, i - 1)];
            const next = worldPoints[Math.min(n - 1, i + 1)];
            let txDir = next[0] - prev[0];
            let tyDir = next[1] - prev[1];
            const len = Math.hypot(txDir, tyDir) || 1;
            txDir /= len;
            tyDir /= len;
            // Perpendicular in XY game plane
            const nx = -tyDir * halfWidth;
            const ny = txDir * halfWidth;

            // Three.js scene space: (x_game, z_game, -y_game)
            const yHeight = gz + 0.6;
            const base = i * 6;
            positions[base] = gx + nx;
            positions[base + 1] = yHeight;
            positions[base + 2] = -(gy + ny);
            positions[base + 3] = gx - nx;
            positions[base + 4] = yHeight;
            positions[base + 5] = -(gy - ny);

            const p = cumDist[i] * invTotal;
            progress[i * 2] = p;
            progress[i * 2 + 1] = p;
            distAttr[i * 2] = cumDist[i];
            distAttr[i * 2 + 1] = cumDist[i];

            if (i < n - 1) {
              const v0 = i * 2;
              const v1 = v0 + 1;
              const v2 = v0 + 2;
              const v3 = v0 + 3;
              indices.push(v0, v1, v2, v1, v3, v2);
            }
          }

          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          geo.setAttribute('aProgress', new THREE.BufferAttribute(progress, 1));
          geo.setAttribute('aDist', new THREE.BufferAttribute(distAttr, 1));
          geo.setIndex(indices);
          gpsMesh = new THREE.Mesh(geo, gpsMaterial);
          gpsMesh.frustumCulled = false;
          gpsMesh.renderOrder = 2;
          scene.add(gpsMesh);
        }
        mapRef?.triggerRepaint();
      },
      setDebugRoads(segments: { seg: [[number, number, number], [number, number, number]]; type: number }[]) {
        if (debugRoadLines) {
          scene.remove(debugRoadLines);
          debugRoadLines.geometry.dispose();
          debugRoadLines = null;
        }
        if (segments.length > 0) {
          const verts = new Float32Array(segments.length * 6);
          const colors = new Float32Array(segments.length * 6);
          for (let i = 0; i < segments.length; i++) {
            const { seg, type } = segments[i];
            const [a, b] = seg;
            const base = i * 6;
            verts[base] = a[0];
            verts[base + 1] = a[2] + 0.8;
            verts[base + 2] = -a[1];
            verts[base + 3] = b[0];
            verts[base + 4] = b[2] + 0.8;
            verts[base + 5] = -b[1];

            // Orange (#f97316) for highways, Yellow (#facc15) for normal roads
            const cr = type === 2 ? 0.976 : 0.980;
            const cg = type === 2 ? 0.451 : 0.800;
            const cb = type === 2 ? 0.086 : 0.082;
            colors[base] = cr;
            colors[base + 1] = cg;
            colors[base + 2] = cb;
            colors[base + 3] = cr;
            colors[base + 4] = cg;
            colors[base + 5] = cb;
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
          geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
          debugRoadLines = new THREE.LineSegments(geo, debugRoadMaterial);
          debugRoadLines.frustumCulled = false;
          debugRoadLines.renderOrder = 2;
          scene.add(debugRoadLines);
        }
        mapRef?.triggerRepaint();
      },
      setMarkerBillboards(items, viewportW, viewportH) {
        if (viewportW > 0 && viewportH > 0) {
          markerViewport.set(viewportW, viewportH);
        }
        const count = items.length;
        if (count === 0) {
          if (markerMesh) {
            markerMesh.geometry.setDrawRange(0, 0);
            markerMesh.visible = false;
          }
          if (markerOccludedMesh) {
            markerOccludedMesh.visible = false;
          }
          return;
        }

        if (!markerMesh || count > markerCapacity) {
          if (markerMesh) {
            scene.remove(markerMesh);
            markerMesh.geometry.dispose();
          }
          if (markerOccludedMesh) {
            scene.remove(markerOccludedMesh);
          }
          markerCapacity = Math.max(1024, Math.ceil(count * 1.25));
          const vCount = markerCapacity * 4;
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
          geo.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
          geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
          geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
          geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(vCount), 1));
          const indices = new Uint32Array(markerCapacity * 6);
          for (let i = 0; i < markerCapacity; i++) {
            const vb = i * 4;
            const ib = i * 6;
            indices[ib] = vb;
            indices[ib + 1] = vb + 1;
            indices[ib + 2] = vb + 2;
            indices[ib + 3] = vb;
            indices[ib + 4] = vb + 2;
            indices[ib + 5] = vb + 3;
          }
          geo.setIndex(new THREE.BufferAttribute(indices, 1));
          markerMesh = new THREE.Mesh(geo, markerMaterial);
          markerMesh.frustumCulled = false;
          markerMesh.renderOrder = 10;
          scene.add(markerMesh);

          markerOccludedMesh = new THREE.Mesh(geo, markerOccludedMaterial);
          markerOccludedMesh.frustumCulled = false;
          markerOccludedMesh.renderOrder = 11;
          scene.add(markerOccludedMesh);
        }

        const geo = markerMesh.geometry;
        const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
        const cornerAttr = geo.getAttribute('aCorner') as THREE.BufferAttribute;
        const sizeAttr = geo.getAttribute('aSize') as THREE.BufferAttribute;
        const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
        const alphaAttr = geo.getAttribute('aAlpha') as THREE.BufferAttribute;

        const posArr = posAttr.array as Float32Array;
        const cornerArr = cornerAttr.array as Float32Array;
        const sizeArr = sizeAttr.array as Float32Array;
        const uvArr = uvAttr.array as Float32Array;
        const alphaArr = alphaAttr.array as Float32Array;

        let drawn = 0;
        for (let i = 0; i < count; i++) {
          const item = items[i];
          const uv = ensureAtlasSlot(item.icon, item.img);
          if (!uv) continue;
          const gx = (item.mercX - tx) / w;
          const gy = 0.5;
          const gz = (item.mercY - ty) / w;

          const vBase = drawn * 4;
          const p3 = vBase * 3;
          const p2 = vBase * 2;

          posArr[p3] = gx; posArr[p3 + 1] = gy; posArr[p3 + 2] = gz;
          posArr[p3 + 3] = gx; posArr[p3 + 4] = gy; posArr[p3 + 5] = gz;
          posArr[p3 + 6] = gx; posArr[p3 + 7] = gy; posArr[p3 + 8] = gz;
          posArr[p3 + 9] = gx; posArr[p3 + 10] = gy; posArr[p3 + 11] = gz;

          cornerArr[p2] = -1; cornerArr[p2 + 1] = 1;
          cornerArr[p2 + 2] = 1; cornerArr[p2 + 3] = 1;
          cornerArr[p2 + 4] = 1; cornerArr[p2 + 5] = -1;
          cornerArr[p2 + 6] = -1; cornerArr[p2 + 7] = -1;

          sizeArr[p2] = item.w; sizeArr[p2 + 1] = item.h;
          sizeArr[p2 + 2] = item.w; sizeArr[p2 + 3] = item.h;
          sizeArr[p2 + 4] = item.w; sizeArr[p2 + 5] = item.h;
          sizeArr[p2 + 6] = item.w; sizeArr[p2 + 7] = item.h;

          uvArr[p2] = uv[0]; uvArr[p2 + 1] = uv[1];
          uvArr[p2 + 2] = uv[2]; uvArr[p2 + 3] = uv[1];
          uvArr[p2 + 4] = uv[2]; uvArr[p2 + 5] = uv[3];
          uvArr[p2 + 6] = uv[0]; uvArr[p2 + 7] = uv[3];

          alphaArr[vBase] = item.alpha;
          alphaArr[vBase + 1] = item.alpha;
          alphaArr[vBase + 2] = item.alpha;
          alphaArr[vBase + 3] = item.alpha;
          drawn++;
        }

        posAttr.needsUpdate = true;
        cornerAttr.needsUpdate = true;
        sizeAttr.needsUpdate = true;
        uvAttr.needsUpdate = true;
        alphaAttr.needsUpdate = true;
        geo.setDrawRange(0, drawn * 6);
        markerMesh.visible = drawn > 0;
        if (markerOccludedMesh) markerOccludedMesh.visible = drawn > 0;
      },
      dispose() {
        internalAbort.abort();
        paletteCache.clear();
        themeColorAttrs.clear();
        colorGeoms.length = 0;
        mapRef = null;
        ssaoTarget?.dispose();
        ssaoTarget = null;
        ssaoGeo.dispose();
        ssaoMat.dispose();
        ssaoScene.clear();
        renderer?.dispose();
        renderer = null;
        scene.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        for (const m of materials) m.dispose();
        gpsMesh?.geometry.dispose();
        gpsMesh = null;
        gpsMaterial.dispose();
        gpsOffRoadLines?.geometry.dispose();
        gpsOffRoadLines = null;
        gpsOffRoadMaterial.dispose();
        debugRoadLines?.geometry.dispose();
        debugRoadLines = null;
        debugRoadMaterial.dispose();
        markerMesh?.geometry.dispose();
        markerMesh = null;
        markerOccludedMesh = null;
        markerMaterial.dispose();
        markerOccludedMaterial.dispose();
        atlasTex.dispose();
        atlasSlots.clear();
        scene.clear();
      },
    };

    if (signal.aborted) {
      layer.dispose();
      throw new DOMException('Aborted', 'AbortError');
    }

    return layer;
  }

  /** Creates a MapLibre 3D custom layer that renders an animated fading blue wall on hovered region bounds. */
  createHoverWallLayer(
    fromLngLat: (lngLat: [number, number], altitude?: number) => { x: number; y: number; z?: number }
  ): RegionHoverWallHandle {
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.matrixAutoUpdate = false;
    const camera = new THREE.Camera();
    let renderer: THREE.WebGLRenderer | null = null;
    let mapRef: maplibregl.Map | null = null;
    let enabled = false;
    let wallMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;

    const uniforms = {
      uTime: { value: 0 },
      uHeight: { value: 0.0005 },
      uOpacity: { value: 1 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `
        uniform float uHeight;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 pos = vec3(position.xy, position.z * uHeight);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 3.0) * smoothstep(1.0, 0.15, vUv.y);
          float baseGlow = smoothstep(0.14, 0.0, vUv.y) * 0.45;
          float wave = 0.85 + 0.15 * sin(vUv.y * 12.0 - uTime * 3.0);
          float shimmer = 0.90 + 0.10 * sin(vUv.x * 24.0 + uTime * 1.8);
          vec3 color = mix(vec3(0.08, 0.55, 1.0), vec3(0.45, 0.85, 1.0), 1.0 - vUv.y);
          float alpha = clamp((fade * 0.65 + baseGlow) * wave * shimmer, 0.0, 0.85) * clamp(uOpacity, 0.0, 1.0);
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });

    const clearMesh = () => {
      if (!wallMesh) return;
      scene.remove(wallMesh);
      wallMesh.geometry.dispose();
      wallMesh = null;
    };

    const buildWallGeometry = (geom: GeoJSON.Polygon | GeoJSON.MultiPolygon): THREE.BufferGeometry | null => {
      const rings: number[][][] =
        geom.type === 'Polygon'
          ? geom.coordinates
          : geom.coordinates.flat();
      if (!rings.length) return null;

      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      let vertOffset = 0;

      for (const ring of rings) {
        if (ring.length < 2) continue;
        let dist = 0;
        const pts: { x: number; y: number; u: number }[] = [];
        for (let i = 0; i < ring.length; i++) {
          const mc = fromLngLat([ring[i][0], ring[i][1]], 0);
          if (i > 0) {
            const prev = pts[i - 1];
            dist += Math.hypot(mc.x - prev.x, mc.y - prev.y);
          }
          pts.push({ x: mc.x, y: mc.y, u: dist });
        }
        const totalDist = Math.max(dist, 1e-6);
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const ua = a.u / totalDist;
          const ub = b.u / totalDist;
          // 4 vertices per segment: bottom-a, bottom-b, top-b, top-a
          positions.push(
            a.x, a.y, 0,
            b.x, b.y, 0,
            b.x, b.y, 1,
            a.x, a.y, 1
          );
          uvs.push(ua, 0, ub, 0, ub, 1, ua, 1);
          indices.push(
            vertOffset, vertOffset + 1, vertOffset + 2,
            vertOffset, vertOffset + 2, vertOffset + 3
          );
          vertOffset += 4;
        }
      }

      if (!positions.length) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      return geo;
    };

    let hoverRepaintTimer: ReturnType<typeof setTimeout> | null = null;
    const clearHoverRepaintTimer = () => {
      if (hoverRepaintTimer !== null) {
        clearTimeout(hoverRepaintTimer);
        hoverRepaintTimer = null;
      }
    };

    const layer: RegionHoverWallHandle = {
      id: 'region-hover-wall-3d',
      type: 'custom',
      renderingMode: '3d',
      setEnabled(next: boolean) {
        enabled = next;
        if (!next) {
          clearHoverRepaintTimer();
          clearMesh();
        }
        mapRef?.triggerRepaint();
      },
      setOpacity(opacity: number) {
        uniforms.uOpacity.value = Math.max(0, Math.min(1, opacity));
        mapRef?.triggerRepaint();
      },
      setGeometry(geom) {
        clearHoverRepaintTimer();
        clearMesh();
        uniforms.uOpacity.value = 1;
        if (geom && enabled) {
          const geo = buildWallGeometry(geom);
          if (geo) {
            wallMesh = new THREE.Mesh(geo, material);
            wallMesh.frustumCulled = false;
            scene.add(wallMesh);
          }
        }
        mapRef?.triggerRepaint();
      },
      onAdd(map, gl) {
        renderer = new THREE.WebGLRenderer({
          canvas: map.getCanvas(),
          context: gl,
          antialias: true,
          alpha: true,
        });
        renderer.autoClear = false;
        mapRef = map;
      },
      render(gl, args: any) {
        if (!renderer || !enabled || !wallMesh || !mapRef) return;
        const zoom = mapRef.getZoom();
        uniforms.uHeight.value = Math.min(0.00024, Math.max(0.000005, 0.000032 * Math.pow(2, 12 - zoom)));
        uniforms.uTime.value = performance.now() * 0.001;

        const mainMatrix = args?.defaultProjectionData?.mainMatrix ?? args;
        camera.projectionMatrix.fromArray(mainMatrix);
        renderer.resetState();
        renderer.render(scene, camera);
        renderer.resetState();
        if ('bindVertexArray' in gl) {
          (gl as WebGL2RenderingContext).bindVertexArray(null);
        }
        if (hoverRepaintTimer === null) {
          hoverRepaintTimer = setTimeout(() => {
            hoverRepaintTimer = null;
            if (enabled && wallMesh && mapRef) {
              mapRef.triggerRepaint();
            }
          }, 40);
        }
      },
      onRemove() {
        clearHoverRepaintTimer();
        clearMesh();
        renderer?.dispose();
        renderer = null;
        mapRef = null;
      },
      dispose() {
        clearHoverRepaintTimer();
        clearMesh();
        material.dispose();
        renderer?.dispose();
        renderer = null;
        mapRef = null;
        scene.clear();
      },
    };

    return layer;
  }
}
