import { PMTiles, Protocol, RangeResponse, Source } from 'pmtiles';

interface ChunkManifest {
  chunkSize: number;
  totalSize: number;
  parts: number;
}

class ChunkedFetchSource implements Source {
  private manifestPromise: Promise<ChunkManifest> | null = null;

  constructor(private readonly url: string) {}

  getKey(): string {
    return this.url;
  }

  private getManifest(signal?: AbortSignal): Promise<ChunkManifest> {
    if (!this.manifestPromise) {
      this.manifestPromise = fetch(`${this.url}.json`, { signal }).then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${this.url}.json`);
        return resp.json() as Promise<ChunkManifest>;
      });
      this.manifestPromise.catch(() => {
        this.manifestPromise = null;
      });
    }
    return this.manifestPromise;
  }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal
  ): Promise<RangeResponse> {
    const { chunkSize } = await this.getManifest(signal);
    const startChunk = Math.floor(offset / chunkSize);
    const endChunk = Math.floor((offset + length - 1) / chunkSize);

    const buffers: Uint8Array[] = [];
    let totalLen = 0;

    for (let c = startChunk; c <= endChunk; c++) {
      const chunkStart = Math.max(0, offset - c * chunkSize);
      const chunkEnd = Math.min(chunkSize - 1, offset + length - 1 - c * chunkSize);
      const partUrl = `${this.url}.part${String(c).padStart(2, '0')}`;
      const resp = await fetch(partUrl, {
        headers: { Range: `bytes=${chunkStart}-${chunkEnd}` },
        signal,
      });
      if (!resp.ok && resp.status !== 206) {
        throw new Error(`HTTP ${resp.status} fetching ${partUrl}`);
      }
      const raw = await resp.arrayBuffer();
      const slice =
        resp.status === 206
          ? new Uint8Array(raw)
          : new Uint8Array(raw, chunkStart, chunkEnd - chunkStart + 1);
      buffers.push(slice);
      totalLen += slice.byteLength;
    }

    if (buffers.length === 1 && buffers[0].byteOffset === 0 && buffers[0].byteLength === buffers[0].buffer.byteLength) {
      return { data: buffers[0].buffer as ArrayBuffer };
    }
    const merged = new Uint8Array(totalLen);
    let pos = 0;
    for (const b of buffers) {
      merged.set(b, pos);
      pos += b.byteLength;
    }
    return { data: merged.buffer };
  }
}

function ensureArchiveRegistered(requestUrl: string): void {
  if (!requestUrl.startsWith('pmtiles://')) return;
  const raw = requestUrl.slice('pmtiles://'.length);
  const archiveUrl = raw.replace(/\/\d+\/\d+\/\d+$/, '');
  if (!protocol.get(archiveUrl)) {
    protocol.add(new PMTiles(new ChunkedFetchSource(archiveUrl)));
  }
}

const protocol = new Protocol();
const activeControllers = new Map<number, AbortController>();

self.addEventListener('message', async (event: MessageEvent) => {
  const { id, params, abort } = event.data as {
    id: number;
    params?: { url: string; type?: string };
    abort?: boolean;
  };

  if (abort) {
    const controller = activeControllers.get(id);
    if (controller) {
      controller.abort();
      activeControllers.delete(id);
    }
    return;
  }

  if (!params) return;

  const controller = new AbortController();
  activeControllers.set(id, controller);

  try {
    ensureArchiveRegistered(params.url);
    const res = await protocol.tile(params as any, controller);
    if (controller.signal.aborted) return;

    const data = res?.data;
    if (data instanceof ArrayBuffer) {
      (self as unknown as Worker).postMessage({ id, result: res }, [data]);
    } else if (ArrayBuffer.isView(data)) {
      const buf =
        data.buffer instanceof ArrayBuffer &&
        data.byteOffset === 0 &&
        data.byteLength === data.buffer.byteLength
          ? data.buffer
          : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      (self as unknown as Worker).postMessage(
        { id, result: { ...res, data: buf } },
        [buf]
      );
    } else {
      (self as unknown as Worker).postMessage({ id, result: res });
    }
  } catch (err: any) {
    if (controller.signal.aborted || err?.name === 'AbortError') return;
    (self as unknown as Worker).postMessage({
      id,
      error: err?.message || 'PMTiles worker error',
    });
  } finally {
    activeControllers.delete(id);
  }
});
