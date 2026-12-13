import { DEFAULT_MAP_VIEW } from '../config/settings-defaults';

export const GTAVI_GRID = {
  baseZoom: 8,
  origin: [127, 127] as const,
  left: -15872,
  top: 13312,
  size: 24576,
};

export const GTAVI_MAP_CONFIG = {
  bounds: [-1.40625, 0, 0, 1.4061088354351563] as [number, number, number, number],
  center: DEFAULT_MAP_VIEW.center,
  zoom: DEFAULT_MAP_VIEW.zoom,
  minZoom: 8,
  maxZoom: 17,
  tileMaxZoom: 17,
  tileSize: 256,
  dayBackground: '#549cb4',
  nightBackground: '#272962',
};

export function gameWorldToLngLat(x: number, y: number): [number, number] {
  const n = 2 ** GTAVI_GRID.baseZoom;
  const r = (GTAVI_GRID.origin[0] + (x - GTAVI_GRID.left) / GTAVI_GRID.size) / n;
  const i = (GTAVI_GRID.origin[1] + (GTAVI_GRID.top - y) / GTAVI_GRID.size) / n;
  return [
    r * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - 2 * i))) * 180) / Math.PI,
  ];
}

export function lngLatToGameWorld(lng: number, lat: number): [number, number] {
  const n = 2 ** GTAVI_GRID.baseZoom;
  const r = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return [
    GTAVI_GRID.left + (((lng + 180) / 360) * n - GTAVI_GRID.origin[0]) * GTAVI_GRID.size,
    GTAVI_GRID.top - (r * n - GTAVI_GRID.origin[1]) * GTAVI_GRID.size,
  ];
}

export function worldDistanceMeters(a: [number, number], b: [number, number]): number {
  const [ax, ay] = lngLatToGameWorld(a[0], a[1]);
  const [bx, by] = lngLatToGameWorld(b[0], b[1]);
  return Math.hypot(bx - ax, by - ay);
}
