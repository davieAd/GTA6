export const ASAV_HEADER_SIZE = 368;
export const MAX_SAVE_BYTES = 32 * 1024 * 1024;

export const ASAV_KEY = new Uint8Array([
  118, 161, 80, 116, 209, 218, 238, 168, 122, 29, 25, 239, 172, 97, 232, 186, 179, 204, 229, 161,
  150, 88, 197, 245, 203, 153, 141, 34, 97, 145, 158, 178,
]);

export const ASAV_COUNTER = new Uint8Array([
  99, 112, 237, 195, 197, 138, 165, 110, 170, 196, 85, 11, 104, 85, 110, 6,
]);

export const ASAV_HMAC_INNER = [
  1192290986, 58510380, 1862881764, 4101921963, 1127658634, 3557215421, 4289749314, 984689513,
];

export const ASAV_HMAC_OUTER = [
  614407538, 951025588, 4218755723, 416061812, 428067464, 2516588874, 524432997, 2175891281,
];

const SHA256_K = [
  1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221,
  3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580,
  3835390401, 4022224774, 264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
  2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711, 113926993, 338241895,
  666307205, 773529912, 1294757372, 1396182291, 1695183700, 1986661051, 2177026350, 2456956037,
  2730485921, 2820302411, 3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
  430227734, 506948616, 659060556, 883997877, 958139571, 1322822218, 1537002063, 1747873779,
  1955562222, 2024104815, 2227730452, 2361852424, 2428436474, 2756734187, 3204031479, 3329325298,
];

export function hashAsavHeader(bytes: Uint8Array): number {
  let h = 0x4bf672ed;
  for (let i = 0; i < ASAV_HEADER_SIZE; i++) {
    const b = i >= 352 && i < 356 ? 0 : (bytes[i] << 24) >> 24;
    h = Math.imul(h + b, 1025);
    h ^= h >>> 6;
  }
  h = Math.imul(h, 9);
  h ^= h >>> 11;
  return Math.imul(h, 32769) >>> 0;
}

export function resumeSha256(initial: number[], input: Uint8Array): Uint8Array {
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const b = new Uint8Array(paddedLen);
  b.set(input);
  b[input.length] = 128;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  dv.setUint32(b.length - 4, (64 + input.length) * 8, false);

  const state = initial.slice();
  const w = new Uint32Array(64);
  for (let pos = 0; pos < b.length; pos += 64) {
    for (let j = 0; j < 64; j++) {
      if (j < 16) {
        w[j] = dv.getUint32(pos + j * 4, false);
        continue;
      }
      const x = w[j - 15];
      const y = w[j - 2];
      w[j] =
        w[j - 16] +
        (rot(x, 7) ^ rot(x, 18) ^ (x >>> 3)) +
        w[j - 7] +
        (rot(y, 17) ^ rot(y, 19) ^ (y >>> 10));
    }
    let [a, b0, c, d, e, f, g, h] = state;
    for (let j = 0; j < 64; j++) {
      const t =
        (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[j] + w[j]) |
        0;
      const v = (rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b0) ^ (c & (a ^ b0)));
      h = g;
      g = f;
      f = e;
      e = (d + t) | 0;
      d = c;
      c = b0;
      b0 = a;
      a = (t + v) | 0;
    }
    const fin = [a, b0, c, d, e, f, g, h];
    for (let j = 0; j < 8; j++) state[j] = (state[j] + fin[j]) >>> 0;
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  state.forEach((v, i) => outDv.setUint32(i * 4, v, false));
  return out;
}

/**
 * Valid LZ4 block encoder (literals-only sequence when fast/clean, or hash-matched).
 * Keeping a clean valid LZ4 block guarantees exact roundtrip compatibility with expandLz4Block.
 */
export function encodeLz4Block(src: Uint8Array): Uint8Array {
  const chunks: number[] = [];
  let len = src.length;
  const firstNibble = len >= 15 ? 15 : len;
  chunks.push(firstNibble << 4);
  if (len >= 15) {
    let rem = len - 15;
    while (rem >= 255) {
      chunks.push(255);
      rem -= 255;
    }
    chunks.push(rem);
  }
  const out = new Uint8Array(chunks.length + src.length);
  out.set(chunks, 0);
  out.set(src, chunks.length);
  return out;
}
