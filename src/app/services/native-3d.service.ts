import { Injectable } from '@angular/core';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import type * as maplibregl from 'maplibre-gl';
import { GTAVI_GRID } from '../utils/coordinates';

interface ThemePalette {
  background: string;
  colors: Uint16Array;
}

export interface Native3DLayerHandle extends maplibregl.CustomLayerInterface {
  backgroundColor: string;
  setTheme(theme: 'day' | 'night'): Promise<void>;
  dispose(): void;
}

@Injectable({
  providedIn: 'root',
})
export class Native3DService {
  private readonly basePath = 'assets/tiles/native-3d-v3/';

  private async fetchPalette(theme: 'day' | 'night', signal: AbortSignal): Promise<any> {
    const resp = await fetch(`${this.basePath}${theme}.json`, { signal });
    if (!resp.ok) throw new Error(`3D map ${theme} material HTTP ${resp.status}`);
    return resp.json();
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
    const glbBuf = await fetch(`${this.basePath}geometry.glb`, { signal }).then((r) => {
      if (!r.ok) throw new Error(`3D map HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    const rawPalette = await this.fetchPalette(initialTheme, signal);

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
    const camera = new THREE.Camera();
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

      if (priority !== 1 && geom.getAttribute('_palette')) {
        const attr = this.buildPaletteColorAttribute(geom, activePalette);
        if (attr) {
          geom.setAttribute('color', attr);
          colorGeoms.push(geom);
          initialAttrs.push(attr);
        }
      }

      let matForPriority = matByPriority.get(priority);
      if (!matForPriority) {
        const baseMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const cloned = baseMat.clone();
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
        matByPriority.set(priority, cloned);
        materials.add(cloned);
        matForPriority = cloned;
      }

      const mesh = new THREE.Mesh(geom, matForPriority);
      mesh.renderOrder = priority;
      scene.add(mesh);
      obj.geometry.dispose();
    });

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

    const decodeFn = this.decodePalette.bind(this);
    const buildAttrFn = this.buildPaletteColorAttribute.bind(this);
    const fetchPaletteFn = this.fetchPalette.bind(this);

    const layer: Native3DLayerHandle = {
      id: 'native-pause-map-3d',
      type: 'custom',
      renderingMode: '3d',
      get backgroundColor() {
        return activePalette.background;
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
        const mainMatrix = args?.defaultProjectionData?.mainMatrix ?? args;
        camera.projectionMatrix.fromArray(mainMatrix).multiply(worldMatrix);
        renderer.resetState();
        renderer.render(scene, camera);
        renderer.resetState();
        if ('bindVertexArray' in gl) {
          (gl as WebGL2RenderingContext).bindVertexArray(null);
        }
      },
      onRemove() {
        renderer?.dispose();
        renderer = null;
        mapRef = null;
      },
      dispose() {
        internalAbort.abort();
        paletteCache.clear();
        themeColorAttrs.clear();
        colorGeoms.length = 0;
        mapRef = null;
        renderer?.dispose();
        renderer = null;
        scene.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        for (const m of materials) m.dispose();
        scene.clear();
      },
    };

    if (signal.aborted) {
      layer.dispose();
      throw new DOMException('Aborted', 'AbortError');
    }

    return layer;
  }
}
