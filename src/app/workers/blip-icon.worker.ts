interface BlipIconSpec {
  sprite: string;
  background?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  backgroundScale?: number;
  scale?: number;
}

interface BlipStylesConfig {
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

let stylesConfig: BlipStylesConfig | null = null;
const bitmapCache = new Map<string, Promise<ImageBitmap>>();

function resolveHexColor(color: unknown): string | undefined {
  if (typeof color === 'number' && Number.isInteger(color) && color >= 0 && color < GTA_BLIP_COLORS.length) {
    return GTA_BLIP_COLORS[color];
  }
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
    return color.toLowerCase();
  }
  return undefined;
}

function loadBitmap(baseOrigin: string, name: string): Promise<ImageBitmap> {
  const existing = bitmapCache.get(name);
  if (existing) return existing;

  const prom = fetch(`${baseOrigin}/assets/images/icons/${name}.png`)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.blob();
    })
    .then((blob) => createImageBitmap(blob))
    .catch((err) => {
      bitmapCache.delete(name);
      throw err;
    });

  bitmapCache.set(name, prom);
  return prom;
}

function tintCanvas(
  src: ImageBitmap | OffscreenCanvas,
  hex: string
): OffscreenCanvas | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const w = src.width;
  const h = src.height;
  if (!w || !h) return null;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(src, 0, 0);
  const imgData = ctx.getImageData(0, 0, w, h);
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

function drawLayer(
  ctx: OffscreenCanvasRenderingContext2D,
  img: ImageBitmap,
  colorHex: string | undefined,
  scale: number,
  w: number,
  h: number
): void {
  const dw = w * scale;
  const dh = h * scale;
  const tinted = colorHex ? tintCanvas(img, colorHex) : null;
  ctx.drawImage(tinted ?? img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

async function renderIcon(baseOrigin: string, iconId: string): Promise<ImageData | null> {
  if (!stylesConfig) {
    try {
      const resp = await fetch(`${baseOrigin}/assets/data/blip-styles.json`);
      stylesConfig = (await resp.json()) as BlipStylesConfig;
    } catch {
      stylesConfig = { backgroundScale: 0.875, foregroundColor: '#000000', colors: {}, icons: {} };
    }
  }

  const tintMatch = /^(.+)--tint-([0-9a-f]{6})$/i.exec(iconId);
  const baseName = tintMatch ? tintMatch[1] : iconId;
  const tintHex = tintMatch ? `#${tintMatch[2]}` : undefined;
  const spec = stylesConfig.icons[baseName];

  if (!spec) {
    try {
      const bmp = await loadBitmap(baseOrigin, baseName);
      if (tintHex) {
        const tinted = tintCanvas(bmp, tintHex);
        const ctx = tinted?.getContext('2d');
        return ctx && tinted ? ctx.getImageData(0, 0, tinted.width, tinted.height) : null;
      }
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, bmp.width, bmp.height);
    } catch {
      return null;
    }
  }

  try {
    const [spriteBmp, bgBmp] = await Promise.all([
      loadBitmap(baseOrigin, spec.sprite),
      spec.background ? loadBitmap(baseOrigin, spec.background) : Promise.resolve(undefined),
    ]);

    const canvas = new OffscreenCanvas(96, 96);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const fgScale = spec.scale ?? (bgBmp ? stylesConfig.backgroundScale : 1);
    if (bgBmp && spec.background) {
      const bgHex = spec.backgroundColor
        ? stylesConfig.colors[spec.backgroundColor] ?? resolveHexColor(spec.backgroundColor)
        : undefined;
      drawLayer(ctx, bgBmp, bgHex, spec.backgroundScale ?? fgScale, 96, 96);
    }

    const rawFg = spec.foregroundColor ?? (bgBmp ? stylesConfig.foregroundColor : undefined);
    const fgHex = rawFg ? stylesConfig.colors[rawFg] ?? resolveHexColor(rawFg) : undefined;
    drawLayer(ctx, spriteBmp, fgHex, fgScale, 96, 96);

    if (tintHex) {
      const finalTinted = tintCanvas(canvas, tintHex);
      const fCtx = finalTinted?.getContext('2d');
      if (fCtx && finalTinted) {
        return fCtx.getImageData(0, 0, finalTinted.width, finalTinted.height);
      }
    }

    return ctx.getImageData(0, 0, 96, 96);
  } catch {
    return null;
  }
}

self.addEventListener('message', async (event: MessageEvent) => {
  const { id, iconId, baseOrigin } = event.data as {
    id: number;
    iconId: string;
    baseOrigin: string;
  };

  try {
    const imgData = await renderIcon(baseOrigin, iconId);
    if (imgData) {
      const buf = imgData.data.buffer;
      (self as unknown as Worker).postMessage(
        { id, width: imgData.width, height: imgData.height, buffer: buf },
        [buf]
      );
    } else {
      (self as unknown as Worker).postMessage({ id, empty: true });
    }
  } catch {
    (self as unknown as Worker).postMessage({ id, empty: true });
  }
});
