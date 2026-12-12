import { Protocol } from 'pmtiles';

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
