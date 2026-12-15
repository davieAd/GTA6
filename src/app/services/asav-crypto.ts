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

// Standard AES S-box and Rcon for pure-JS AES-256-CTR fallback when crypto.subtle is unavailable (e.g. HTTP Tailscale/LAN).
const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function expandAes256Key(key: Uint8Array): Uint8Array {
  const rk = new Uint8Array(240);
  rk.set(key, 0);
  let bytesGenerated = 32;
  let rconIdx = 0;
  const temp = new Uint8Array(4);

  while (bytesGenerated < 240) {
    temp[0] = rk[bytesGenerated - 4];
    temp[1] = rk[bytesGenerated - 3];
    temp[2] = rk[bytesGenerated - 2];
    temp[3] = rk[bytesGenerated - 1];

    if (bytesGenerated % 32 === 0) {
      const t0 = temp[0];
      temp[0] = AES_SBOX[temp[1]] ^ AES_RCON[rconIdx++];
      temp[1] = AES_SBOX[temp[2]];
      temp[2] = AES_SBOX[temp[3]];
      temp[3] = AES_SBOX[t0];
    } else if (bytesGenerated % 32 === 16) {
      temp[0] = AES_SBOX[temp[0]];
      temp[1] = AES_SBOX[temp[1]];
      temp[2] = AES_SBOX[temp[2]];
      temp[3] = AES_SBOX[temp[3]];
    }

    for (let i = 0; i < 4; i++) {
      rk[bytesGenerated] = rk[bytesGenerated - 32] ^ temp[i];
      bytesGenerated++;
    }
  }
  return rk;
}

function xtime(x: number): number {
  return ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
}

function aes256EncryptBlock(input: Uint8Array, rk: Uint8Array, out: Uint8Array): void {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i] ^ rk[i];

  for (let round = 1; round <= 14; round++) {
    // SubBytes + ShiftRows
    const t0 = AES_SBOX[s[0]];
    const t1 = AES_SBOX[s[5]];
    const t2 = AES_SBOX[s[10]];
    const t3 = AES_SBOX[s[15]];
    const t4 = AES_SBOX[s[4]];
    const t5 = AES_SBOX[s[9]];
    const t6 = AES_SBOX[s[14]];
    const t7 = AES_SBOX[s[3]];
    const t8 = AES_SBOX[s[8]];
    const t9 = AES_SBOX[s[13]];
    const t10 = AES_SBOX[s[2]];
    const t11 = AES_SBOX[s[7]];
    const t12 = AES_SBOX[s[12]];
    const t13 = AES_SBOX[s[1]];
    const t14 = AES_SBOX[s[6]];
    const t15 = AES_SBOX[s[11]];

    const rOff = round * 16;
    if (round < 14) {
      // MixColumns + AddRoundKey
      const cols = [
        [t0, t1, t2, t3],
        [t4, t5, t6, t7],
        [t8, t9, t10, t11],
        [t12, t13, t14, t15],
      ];
      for (let c = 0; c < 4; c++) {
        const [a0, a1, a2, a3] = cols[c];
        const tmp = a0 ^ a1 ^ a2 ^ a3;
        const base = c * 4;
        s[base] = a0 ^ tmp ^ xtime(a0 ^ a1) ^ rk[rOff + base];
        s[base + 1] = a1 ^ tmp ^ xtime(a1 ^ a2) ^ rk[rOff + base + 1];
        s[base + 2] = a2 ^ tmp ^ xtime(a2 ^ a3) ^ rk[rOff + base + 2];
        s[base + 3] = a3 ^ tmp ^ xtime(a3 ^ a0) ^ rk[rOff + base + 3];
      }
    } else {
      out[0] = t0 ^ rk[rOff];
      out[1] = t1 ^ rk[rOff + 1];
      out[2] = t2 ^ rk[rOff + 2];
      out[3] = t3 ^ rk[rOff + 3];
      out[4] = t4 ^ rk[rOff + 4];
      out[5] = t5 ^ rk[rOff + 5];
      out[6] = t6 ^ rk[rOff + 6];
      out[7] = t7 ^ rk[rOff + 7];
      out[8] = t8 ^ rk[rOff + 8];
      out[9] = t9 ^ rk[rOff + 9];
      out[10] = t10 ^ rk[rOff + 10];
      out[11] = t11 ^ rk[rOff + 11];
      out[12] = t12 ^ rk[rOff + 12];
      out[13] = t13 ^ rk[rOff + 13];
      out[14] = t14 ^ rk[rOff + 14];
      out[15] = t15 ^ rk[rOff + 15];
    }
  }
}

export function aes256CtrCryptSync(
  keyBytes: Uint8Array,
  counterBytes: Uint8Array,
  data: Uint8Array
): Uint8Array {
  const rk = expandAes256Key(keyBytes);
  const ctr = new Uint8Array(counterBytes);
  const keystream = new Uint8Array(16);
  const out = new Uint8Array(data.length);

  for (let offset = 0; offset < data.length; offset += 16) {
    aes256EncryptBlock(ctr, rk, keystream);
    const blockLen = Math.min(16, data.length - offset);
    for (let i = 0; i < blockLen; i++) {
      out[offset + i] = data[offset + i] ^ keystream[i];
    }
    for (let i = 15; i >= 0; i--) {
      ctr[i] = (ctr[i] + 1) & 0xff;
      if (ctr[i] !== 0) break;
    }
  }
  return out;
}

export async function aes256CtrCrypt(
  keyBytes: Uint8Array,
  counterBytes: Uint8Array,
  data: Uint8Array
): Promise<Uint8Array> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const keyCopy = new Uint8Array(keyBytes);
    const ctrCopy = new Uint8Array(counterBytes);
    const dataCopy = new Uint8Array(data);
    const key = await crypto.subtle.importKey('raw', keyCopy, 'AES-CTR', false, ['decrypt']);
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-CTR', counter: ctrCopy, length: 128 },
        key,
        dataCopy
      )
    );
  }
  return aes256CtrCryptSync(keyBytes, counterBytes, data);
}
