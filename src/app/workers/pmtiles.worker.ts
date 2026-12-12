import { Protocol } from 'pmtiles';

const protocol = new Protocol();

self.addEventListener('message', async (event: MessageEvent) => {
  const { id, params, abortSignal } = event.data as {
    id: number;
    params: { url: string; type?: string };
    abortSignal?: boolean;
  };

  if (abortSignal) return;

  try {
    const controller = new AbortController();
    const res = await protocol.tile(params as any, controller);
    const data = res?.data;
    if (data instanceof ArrayBuffer) {
      (self as unknown as Worker).postMessage({ id, result: res }, [data]);
    } else if (ArrayBuffer.isView(data)) {
      const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      (self as unknown as Worker).postMessage(
        { id, result: { ...res, data: buf } },
        [buf]
      );
    } else {
      (self as unknown as Worker).postMessage({ id, result: res });
    }
  } catch (err: any) {
    (self as unknown as Worker).postMessage({
      id,
      error: err?.message || 'PMTiles worker error',
    });
  }
});
