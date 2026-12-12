import { Injectable } from '@angular/core';

export interface BlipIconSpec {
  sprite: string;
  background?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  backgroundScale?: number;
  scale?: number;
}

export interface BlipStylesConfig {
  backgroundScale: number;
  foregroundColor: string;
  colors: Record<string, string>;
  icons: Record<string, BlipIconSpec>;
}

const GTA_BLIP_COLORS = (
  '#fefefe.#e03232.#71cb71.#5db6e5.#fefefe.#eec64e.#c25050.#9c6eaf.#fe7ac3.#f59d79.' +
  '#b18f83.#8dcea7.#70a8ae.#d3d1e7.#8f7e98.#6ac4bf.#d5c398.#ea8e50.#97cae9.#b26287.' +
  '#8f8d79.#a6755e.#afa8a8.#e78d9a.#bbd65b.#0c7b56.#7ac3fe.#ab3ce6.#cda80c.#4561ab.' +
  '#29a5b8.#b89b7b.#c8e0fe.#f0f096.#ed8ca1.#f98a8a.#fbeea5.#fefefe.#2c6db8.#9a9a9a.' +
  '#4c4c4c.#f29d9d.#6cb7d6.#afedae.#ffa75f.#f1f1f1.#ecf029.#ff9a18.#f644a5.#e03a3a.' +
  '#8a6de3.#ff8b5c.#416c41.#b3ddf3.#3a6479.#a0a0a0.#847232.#65b9e7.#4b4175.#e13b3b.' +
  '#f0cb58.#cd3f98.#cfcfcf.#276a9f.#d87b1b.#8e8393.#f0cb57.#65b9e7.#65b9e7.#79cd79.' +
  '#efca57.#efca57.#3d3d3d.#efca57.#65b9e7.#e03232.#782323.#65b9e7.#3a6479.#e03232.' +
  '#65b9e7.#f2a40c.#a4ccaa.#a854f2.#65b9e7.#3d3d3d'
).split('.');

@Injectable({
  providedIn: 'root',
})
export class BlipIconService {
  private styles: BlipStylesConfig | null = null;
  private stylesPromise: Promise<BlipStylesConfig> | null = null;
  private rawImageCache = new Map<string, Promise<HTMLImageElement>>();
  private composedUrlCache = new Map<string, Promise<string>>();

  // Dedicated background Web Worker thread for icon fetching, composition & tinting
  private worker: Worker | null = null;
  private workerNextId = 1;
  private workerPending = new Map<number, (data: ImageData | null) => void>();

  private getWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      return null;
    }
    try {
      this.worker = new Worker(new URL('../workers/blip-icon.worker', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent) => {
        const { id, width, height, buffer, empty } = event.data as {
          id: number;
          width?: number;
          height?: number;
          buffer?: ArrayBuffer;
          empty?: boolean;
        };
        const resolve = this.workerPending.get(id);
        this.workerPending.delete(id);
        if (!resolve) return;
        if (empty || !buffer || !width || !height) {
          resolve(null);
        } else {
          resolve(new ImageData(new Uint8ClampedArray(buffer), width, height));
        }
      };
      this.worker.onerror = () => {
        for (const resolve of this.workerPending.values()) resolve(null);
        this.workerPending.clear();
        this.worker = null;
      };
      return this.worker;
    } catch {
      return null;
    }
  }

  async init(): Promise<void> {
    await this.getStyles();
  }

  private getStyles(): Promise<BlipStylesConfig> {
    if (this.styles) return Promise.resolve(this.styles);
    if (!this.stylesPromise) {
      this.stylesPromise = fetch('assets/data/blip-styles.json')
        .then((r) => r.json())
        .then((cfg: BlipStylesConfig) => {
          this.styles = cfg;
          return cfg;
        })
        .catch(() => {
          const fallback: BlipStylesConfig = {
            backgroundScale: 0.875,
            foregroundColor: '#000000',
            colors: {},
            icons: {},
          };
          this.styles = fallback;
          return fallback;
        });
    }
    return this.stylesPromise;
  }

  resolveHexColor(color: unknown): string | undefined {
    if (typeof color === 'number' && Number.isInteger(color) && color >= 0 && color < GTA_BLIP_COLORS.length) {
      return GTA_BLIP_COLORS[color];
    }
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
      return color.toLowerCase();
    }
    return undefined;
  }

  buildIconId(iconName: string, color?: unknown): string {
    const hex = this.resolveHexColor(color);
    return hex ? `${iconName}--tint-${hex.slice(1)}` : iconName;
  }

  private loadRawPng(name: string): Promise<HTMLImageElement> {
    const existing = this.rawImageCache.get(name);
    if (existing) return existing;

    const prom = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load icon ${name}`));
      img.src = `assets/images/icons/${name}.png`;
    }).catch((err) => {
      this.rawImageCache.delete(name);
      throw err;
    });

    this.rawImageCache.set(name, prom);
    return prom;
  }

  private tintSource(
    src: HTMLImageElement | HTMLCanvasElement,
    hex: string
  ): HTMLCanvasElement | null {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = ('naturalWidth' in src ? src.naturalWidth : 0) || src.width;
    canvas.height = ('naturalHeight' in src ? src.naturalHeight : 0) || src.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || !canvas.width || !canvas.height) return null;

    ctx.drawImage(src, 0, 0);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i] + d[i + 1] + d[i + 2]) / 765;
      d[i] = Math.round(rgb[0] * lum);
      d[i + 1] = Math.round(rgb[1] * lum);
      d[i + 2] = Math.round(rgb[2] * lum);
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  private drawLayer(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    colorHex: string | undefined,
    scale: number,
    w: number,
    h: number
  ): void {
    const dw = w * scale;
    const dh = h * scale;
    const tinted = colorHex ? this.tintSource(img, colorHex) : null;
    ctx.drawImage(tinted ?? img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  async renderIconImageData(iconId: string): Promise<ImageData | HTMLImageElement | null> {
    const worker = this.getWorker();
    if (worker) {
      const workerResult = await new Promise<ImageData | null>((resolve) => {
        const id = this.workerNextId++;
        this.workerPending.set(id, resolve);
        worker.postMessage({
          id,
          iconId,
          baseOrigin: new URL('.', document.baseURI).href.replace(/\/$/, ''),
        });
      });
      if (workerResult) return workerResult;
    }

    const styles = await this.getStyles();
    const tintMatch = /^(.+)--tint-([0-9a-f]{6})$/i.exec(iconId);
    const baseName = tintMatch ? tintMatch[1] : iconId;
    const tintHex = tintMatch ? `#${tintMatch[2]}` : undefined;

    const spec = styles.icons[baseName];
    if (!spec) {
      try {
        const raw = await this.loadRawPng(baseName);
        if (tintHex) {
          const tinted = this.tintSource(raw, tintHex);
          const ctx = tinted?.getContext('2d');
          return ctx && tinted ? ctx.getImageData(0, 0, tinted.width, tinted.height) : raw;
        }
        return raw;
      } catch {
        return null;
      }
    }

    try {
      const [spriteImg, bgImg] = await Promise.all([
        this.loadRawPng(spec.sprite),
        spec.background ? this.loadRawPng(spec.background) : Promise.resolve(undefined),
      ]);

      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 96;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;

      const fgScale = spec.scale ?? (bgImg ? styles.backgroundScale : 1);
      if (bgImg && spec.background) {
        const bgHex = spec.backgroundColor
          ? styles.colors[spec.backgroundColor] ?? this.resolveHexColor(spec.backgroundColor)
          : undefined;
        this.drawLayer(
          ctx,
          bgImg,
          bgHex,
          spec.backgroundScale ?? fgScale,
          canvas.width,
          canvas.height
        );
      }

      const rawFg = spec.foregroundColor ?? (bgImg ? styles.foregroundColor : undefined);
      const fgHex = rawFg ? styles.colors[rawFg] ?? this.resolveHexColor(rawFg) : undefined;
      this.drawLayer(ctx, spriteImg, fgHex, fgScale, canvas.width, canvas.height);

      if (tintHex) {
        const finalTinted = this.tintSource(canvas, tintHex);
        const fCtx = finalTinted?.getContext('2d');
        if (fCtx && finalTinted) {
          return fCtx.getImageData(0, 0, finalTinted.width, finalTinted.height);
        }
      }

      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      return null;
    }
  }

  getSidebarIconUrl(iconName: string): Promise<string> {
    const cached = this.composedUrlCache.get(iconName);
    if (cached) return cached;

    const prom = this.renderIconImageData(iconName).then((res) => {
      if (!res) return `assets/images/icons/${iconName}.png`;
      if (res instanceof HTMLImageElement) return res.src;
      const c = document.createElement('canvas');
      c.width = res.width;
      c.height = res.height;
      c.getContext('2d')?.putImageData(res, 0, 0);
      return c.toDataURL();
    });
    this.composedUrlCache.set(iconName, prom);
    return prom;
  }
}
