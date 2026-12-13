import { Injectable } from '@angular/core';
import {
  CharacterSaveProfile,
  SaveCountEntry,
  SaveProgressResult,
  SaveStoryDetails,
} from '../models/gtavi-map.model';

interface SaveCatalog {
  models: Record<string, string>;
  labels: Record<string, string>;
  bookNames: Record<string, string>;
  gunNames: Record<string, string>;
}

const ASAV_HEADER_SIZE = 368;
const ASAV_KEY = new Uint8Array([
  118, 161, 80, 116, 209, 218, 238, 168, 122, 29, 25, 239, 172, 97, 232, 186, 179, 204, 229, 161,
  150, 88, 197, 245, 203, 153, 141, 34, 97, 145, 158, 178,
]);
const ASAV_COUNTER = new Uint8Array([
  99, 112, 237, 195, 197, 138, 165, 110, 170, 196, 85, 11, 104, 85, 110, 6,
]);
const ASAV_HMAC_INNER = [
  1192290986, 58510380, 1862881764, 4101921963, 1127658634, 3557215421, 4289749314, 984689513,
];
const ASAV_HMAC_OUTER = [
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

interface SaveIndex {
  inventory: Record<string, Record<string, string>>;
  sets: Record<string, Record<string, string[]>>;
  stunts: Record<string, Record<string, [string, string]>>;
  drones: Record<string, [string, string, string, string][]>;
  inventoryTotals: Record<string, string[]>;
  robberies: Record<string, Record<string, string>>;
  operations: Record<string, Record<string, string>>;
  valuables: Record<string, { total: number; keys?: string[]; splitSafes?: boolean }>;
  wymanCars: Record<string, string>;
  scoopContainers: Record<string, [string, string]>;
  hoops: Record<string, string>;
  meditations: Record<string, string[]>;
  racingTrials: Record<string, string>;
  rangeLevels: Record<string, string>;
  poolTables: Record<string, string>;
  raceSeries: Record<string, { id: string; total: number; markerKeys: string[]; checklistKeys: string[] }>;
  robberyTargets: Record<string, string[]>;
}

const LOOT_FLAGS: Record<string, number> = {
  cashRegisters: 512,
  cashDrawers: 512,
  safes: 1024,
  vaults: 2048,
};

export const MAX_SAVE_BYTES = 32 * 1024 * 1024;

@Injectable({
  providedIn: 'root',
})
export class SaveParserService {
  private saveIndex: SaveIndex | null = null;
  private saveCatalog: SaveCatalog | null = null;

  private async getSaveIndex(): Promise<SaveIndex> {
    if (this.saveIndex) return this.saveIndex;
    const resp = await fetch('assets/data/gtavi-save-index.json');
    if (!resp.ok) throw new Error('Could not load gtavi-save-index.json');
    this.saveIndex = (await resp.json()) as SaveIndex;
    return this.saveIndex;
  }

  private async getSaveCatalog(): Promise<SaveCatalog> {
    if (this.saveCatalog) return this.saveCatalog;
    const resp = await fetch('assets/data/gtavi-save-catalog.json');
    if (!resp.ok) throw new Error('Could not load gtavi-save-catalog.json');
    this.saveCatalog = (await resp.json()) as SaveCatalog;
    return this.saveCatalog;
  }

  private hashAsavHeader(bytes: Uint8Array): number {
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

  private resumeSha256(initial: number[], input: Uint8Array): Uint8Array {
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

  private expandLz4Block(src: Uint8Array, targetSize: number): Uint8Array {
    this.fail(targetSize > 0 && targetSize <= MAX_SAVE_BYTES);
    const out = new Uint8Array(targetSize);
    let p = 0;
    let q = 0;
    const readLen = (n: number) => {
      if (n === 15) {
        let v = 0;
        do {
          this.fail(p < src.length);
          v = src[p++];
          n += v;
        } while (v === 255);
      }
      return n;
    };
    while (p < src.length) {
      const token = src[p++];
      const litLen = readLen(token >> 4);
      this.fail(p + litLen <= src.length && q + litLen <= targetSize);
      out.set(src.subarray(p, p + litLen), q);
      p += litLen;
      q += litLen;
      if (p === src.length) break;
      this.fail(p + 2 <= src.length);
      const dist = src[p] | (src[p + 1] << 8);
      p += 2;
      const matchLen = readLen(token & 15) + 4;
      this.fail(dist > 0 && dist <= q && q + matchLen <= targetSize);
      for (let i = 0; i < matchLen; i++, q++) {
        out[q] = out[q - dist];
      }
    }
    this.fail(q === targetSize);
    return out;
  }

  private async decodeAsavToJsav(
    bytes: Uint8Array,
    fileName: string
  ): Promise<{ jsav: Uint8Array; title: string; savedAt: number; verified: boolean }> {
    if (bytes.length < ASAV_HEADER_SIZE + 32 || bytes.length > MAX_SAVE_BYTES) {
      throw new Error('Truncated or oversized ASAV save container.');
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u32 = (off: number) => dv.getUint32(off, true);
    const ver = u32(4);
    this.fail((ver === 1 || ver === 2) && u32(8) === 1 && u32(12) === 3);
    this.fail(u32(16) === 384 && u32(20) === ASAV_HEADER_SIZE && u32(360) === bytes.length);
    if (u32(352) !== this.hashAsavHeader(bytes)) {
      throw new Error('ASAV header checksum mismatch.');
    }

    const inner = this.resumeSha256(ASAV_HMAC_INNER, bytes.subarray(0, -32));
    const tag = this.resumeSha256(ASAV_HMAC_OUTER, inner);
    const expectedTag = bytes.subarray(bytes.length - 32);
    if (!tag.every((v, i) => v === expectedTag[i])) {
      throw new Error('ASAV save integrity check failed.');
    }

    const key = await crypto.subtle.importKey('raw', ASAV_KEY, 'AES-CTR', false, ['decrypt']);
    const decrypted = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-CTR', counter: ASAV_COUNTER, length: 128 },
        key,
        new Uint8Array(bytes.subarray(ASAV_HEADER_SIZE, -32))
      )
    );
    const pad = decrypted[decrypted.length - 1];
    this.fail(pad >= 1 && pad <= 16 && decrypted.subarray(-pad).every((x) => x === pad));
    this.fail(decrypted.length - pad + ASAV_HEADER_SIZE === u32(24));

    const jsav = this.expandLz4Block(
      decrypted.subarray(0, -pad),
      u32(28) - ASAV_HEADER_SIZE
    );
    const savedAt = u32(32) * 1000;
    const title =
      new TextDecoder('utf-16le').decode(bytes.subarray(40, 296)).split('\0')[0] || fileName;
    return { jsav, title, savedAt, verified: true };
  }

  private fail(cond: unknown): asserts cond {
    if (!cond) throw new Error('Invalid or unsupported GTA VI save');
  }

  private parseSarcChunks(bytes: Uint8Array): Record<string, any> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u32 = (offset: number) => view.getUint32(offset, true);

    const magic = u32(0);
    // Magic: 0x5643524A ("JSAV" / 1447121738), version = 3
    this.fail(bytes.length >= 16 && bytes.length <= MAX_SAVE_BYTES && magic === 1447121738 && u32(4) === 3);

    const primaryCount = u32(8);
    const totalCount = primaryCount + u32(12);
    const headerEnd = 16 + totalCount * 20;
    this.fail(primaryCount > 0 && headerEnd <= bytes.length);

    const chunks: Record<string, any> = {};
    let cursor = headerEnd;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const targetIds = ['$0xe4fcc5fa', '$0x0635cbd9', '$0x940e954d', '$0x5399d3f4'];

    for (let i = 0; i < totalCount; i++) {
      const entryOffset = 16 + i * 20;
      const start = u32(entryOffset + 12);
      const end = start + u32(entryOffset + 16);
      this.fail(start < end && start >= cursor && end <= bytes.length);
      cursor = end;

      const chunkId = '$0x' + u32(entryOffset).toString(16).padStart(8, '0');
      if (i >= primaryCount || !targetIds.includes(chunkId)) continue;

      const parsed = JSON.parse(decoder.decode(bytes.subarray(start, end)))?.$0x7a47cb05?.[chunkId];
      this.fail(!chunks[chunkId] && parsed && typeof parsed === 'object');
      chunks[chunkId] = parsed;
    }
    return chunks;
  }

  private readTypedArray(obj: any, key: string, expectedType: string): number[] {
    const val = obj[key];
    if (expectedType === 'boolean') {
      this.fail(Array.isArray(val) && val.every((x) => typeof x === 'boolean'));
      return (val as boolean[]).map(Number);
    }
    this.fail(val?.$content === expectedType);
    const data = val.$data ?? [];
    this.fail(Array.isArray(data) && data.every(Number.isSafeInteger));
    return data as number[];
  }

  private readInventoryFlags(chunk: any): Map<number, boolean> {
    const out = new Map<number, boolean>();
    for (const key of ['$0xbc515b02', '$0xa474d047']) {
      const section = chunk[key];
      if (!section) continue;
      const ids = this.readTypedArray(section, '$0x2c99b768', 'int_array');
      const flags = this.readTypedArray(section, '$0xcab27d5f', 'char_array');
      this.fail(ids.length === flags.length);
      for (let i = 0; i < ids.length; i++) {
        const flag = (flags[i] & 1) !== 0;
        const hash = ids[i] >>> 0;
        out.set(hash, flag || out.get(hash) === true);
      }
    }
    return out;
  }

  private readStatTable(
    chunk: any,
    tableKey: string,
    valueType: string,
    buckets: number[]
  ): Map<number, Map<string, number>> {
    const result = new Map<number, Map<string, number>>(buckets.map((b) => [b, new Map()]));
    const table = chunk[tableKey];
    if (!table) return result;

    const bucketArr = this.readTypedArray(chunk, '$0x50983a95', 'int_array');
    const keyArr = this.readTypedArray(chunk, '$0x592f1d24', 'int_array');
    const scopeArr = this.readTypedArray(chunk, '$0xe93457ea', 'int_array');

    const bIdx = this.readTypedArray(table, '$0x92f37a48', 'int_array');
    const kIdx = this.readTypedArray(table, '$0x4d20ff5b', 'int_array');
    const sIdx = this.readTypedArray(table, '$0x46be9d78', 'int_array');
    const vals = this.readTypedArray(table, '$0x450ce2f0', valueType);
    this.fail([bIdx, kIdx, sIdx].every((a) => a.length === vals.length));

    for (let i = 0; i < vals.length; i++) {
      const b = bucketArr[bIdx[i]];
      const k = keyArr[kIdx[i]];
      const s = scopeArr[sIdx[i]];
      this.fail(b !== undefined && k !== undefined && s !== undefined);
      const bucketMap = result.get(b >>> 0);
      if (!bucketMap) continue;
      const compositeKey =
        (s >>> 0).toString(16).padStart(8, '0') + '/' + (k >>> 0).toString(16).padStart(8, '0');
      this.fail(!bucketMap.has(compositeKey));
      bucketMap.set(compositeKey, vals[i]);
    }
    return result;
  }

  private readRobberyBitmasks(chunk: any): Map<string, number> {
    const out = new Map<string, number>();
    const list = chunk?.$0xe7c7e525;
    if (list === undefined) return out;
    this.fail(Array.isArray(list));
    for (const item of list) {
      const rawId = item?.$0xacec22be?.$data;
      const flags = item?.$0x56df0684;
      this.fail(
        typeof rawId === 'string' && /^0x[\da-f]{1,8}$/i.test(rawId) && Number.isSafeInteger(flags)
      );
      const id = rawId.slice(2).toLowerCase().padStart(8, '0');
      this.fail(!out.has(id));
      if (flags & 524288) out.set(id, flags);
    }
    return out;
  }

  private readScoopContainers(chunk: any, idx: SaveIndex): Set<string> {
    const out = new Set<string>();
    if (!chunk?.$0xf4d28191) return out;
    const nodes = chunk.$0xf4d28191;
    const defs = chunk.$0xed72c8f1 ?? [];
    const props = chunk.$0x96fbfaaf ?? [];
    this.fail(Array.isArray(nodes) && Array.isArray(defs) && Array.isArray(props));

    const SENTINEL = 65535;
    for (const node of nodes) {
      const defIdx = node.$0xc70b07dd;
      if (defIdx === SENTINEL) continue;
      this.fail(Number.isInteger(defIdx) && defs[defIdx]);
      const rawHash = defs[defIdx].$0x7efea5a0?.$data;
      if (typeof rawHash !== 'string' || !/^0x[0-9a-f]{1,8}$/i.test(rawHash)) continue;
      const hash = rawHash.slice(2).toLowerCase().padStart(8, '0');
      const entry = idx.scoopContainers[hash];
      if (!entry) continue;
      const [markerKey, mode] = entry;
      const visited = new Set<number>();
      for (let p = node.$0xe3c18ce6; p !== SENTINEL; p = props[p].$0xc79e0379) {
        this.fail(Number.isInteger(p) && props[p] && !visited.has(p));
        visited.add(p);
        const prop = props[p];
        const propHash = prop.$0x410c5e08?.$data?.toLowerCase();
        const val = prop.$0x38a05778;
        const matches =
          mode === 'doors'
            ? propHash === '0x442eaf97' || propHash === '0x72a40c6d'
            : propHash === '0x2454c1f5';
        if (matches && typeof val === 'number' && val > 0 && val <= 1) {
          out.add(markerKey);
        }
      }
    }
    return out;
  }

  async parseSaveBytes(bytes: Uint8Array, fileName = 'save'): Promise<SaveProgressResult> {
    let jsavBytes = bytes;
    let meta: { title: string; savedAt: number; verified: boolean } = {
      title: fileName,
      savedAt: 0,
      verified: false,
    };

    if (bytes.length >= 4) {
      const magic = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
        0,
        true
      );
      if (magic === 0x56415341) {
        const decoded = await this.decodeAsavToJsav(bytes, fileName);
        jsavBytes = decoded.jsav;
        meta = { title: decoded.title, savedAt: decoded.savedAt, verified: decoded.verified };
      }
    }

    const chunks = this.parseSarcChunks(jsavBytes);
    const idx = await this.getSaveIndex();
    const inv = this.readInventoryFlags(chunks['$0xe4fcc5fa'] ?? {});
    const statsChunk = chunks['$0x0635cbd9'] ?? {};

    const charStats = this.readStatTable(statsChunk, '$0x456ae73c', 'char_array', [
      2439299055, 3766345154, 2293736063,
    ]);
    const stuntBits = charStats.get(2439299055)!;
    const trialRanks = charStats.get(2293736063)!;
    const meditationsTotal = charStats.get(3766345154)!.get('5b5eeffe/00000000');

    const boolStats = this.readStatTable(statsChunk, '$0x77096582', 'boolean', [
      1106332968, 2806771261, 4240986932,
    ]);
    const hoopStats = boolStats.get(1106332968)!;
    const meditationStats = boolStats.get(2806771261)!;
    const poolStats = boolStats.get(4240986932)!;

    const intStats = this.readStatTable(statsChunk, '$0x40ee3695', 'int_array', [
      1019739057, 3607868412, 2233506915,
    ]);
    const robberyCounts = intStats.get(1019739057)!;
    const raceSeriesCounts = intStats.get(3607868412)!;
    const groupTotals = intStats.get(2233506915)!;

    const robberyMasks = this.readRobberyBitmasks(chunks['$0x940e954d']);

    const opStats = this.readStatTable(statsChunk, '$0x085ee24c', 'int_array', [
      1591280980, 1994915241,
    ]);
    const opDoneMap = opStats.get(1591280980)!;
    const opValuablesMap = opStats.get(1994915241)!;

    const markers = new Map<string, boolean>();
    const checklist = new Map<string, boolean>();
    const perCategory = new Map<string, Map<string, boolean>>();

    const record = (
      target: Map<string, boolean>,
      key: string,
      category: string,
      subId: string,
      value: boolean
    ) => {
      target.set(key, value);
      const m = perCategory.get(category) ?? new Map<string, boolean>();
      m.set(subId, value);
      perCategory.set(category, m);
    };

    for (const [cat, entries] of Object.entries(idx.inventory)) {
      for (const [markerKey, hex] of Object.entries(entries)) {
        const val = inv.get(parseInt(hex, 16));
        if (val !== undefined) record(markers, markerKey, cat, hex, val);
      }
    }

    for (const key of this.readScoopContainers(chunks['$0x5399d3f4'], idx)) {
      record(markers, key, 'native_scoop_containers', key, true);
    }

    for (const [key, id] of Object.entries(idx.hoops)) {
      const val = hoopStats.get('5b5eeffe/' + id);
      if (val !== undefined) record(markers, key, 'native_world_basketball_hoops', id, val === 1);
    }

    for (const [key, id] of Object.entries(idx.poolTables)) {
      const val = poolStats.get('5b5eeffe/' + id);
      if (val !== undefined) record(markers, key, 'native_world_pool_tables', id, val === 1);
    }

    for (const [key, id] of Object.entries(idx.racingTrials)) {
      const val = trialRanks.get('5b5eeffe/' + id);
      if (val !== undefined && val >= 0 && val <= 4) {
        record(markers, key, 'racing_challenges', id, val > 0);
      }
    }

    for (const [key, id] of Object.entries(idx.rangeLevels)) {
      const val = trialRanks.get(id);
      if (val !== undefined && val >= 0 && val <= 4) {
        record(checklist, key, 'native_region_shooting_ranges', id, val > 0);
      }
    }

    for (const [key, hex] of Object.entries(idx.wymanCars)) {
      const val = inv.get(parseInt(hex, 16));
      if (val !== undefined) record(checklist, key, 'native_wyman_cars', hex, val);
    }

    let linkedMeditations = 0;
    for (const [key, ids] of Object.entries(idx.meditations)) {
      const vals = ids.map((id) => meditationStats.get('5b5eeffe/' + id));
      linkedMeditations += vals.filter((v) => v !== undefined).length;
      const done = vals.includes(1);
      if (done || vals.every((v) => v === 0)) {
        record(markers, key, 'native_meditations', key, done);
      }
    }

    for (const [cat, sets] of Object.entries(idx.sets)) {
      for (const [key, hexes] of Object.entries(sets)) {
        const vals = hexes.map((h) => inv.get(parseInt(h, 16)));
        if (vals.every((v) => v !== undefined)) {
          record(markers, key, cat, key, vals.every(Boolean));
        }
      }
    }

    for (const [cat, entries] of Object.entries(idx.stunts)) {
      for (const [key, [id, challengeKey]] of Object.entries(entries)) {
        const val = stuntBits.get('5b5eeffe/' + id);
        if (val !== undefined) {
          record(markers, key, cat, id, (val & 1) !== 0);
          if (challengeKey) record(checklist, challengeKey, 'stunt_challenges', id, (val & 2) !== 0);
        }
      }
    }

    for (const [key, list] of Object.entries(idx.drones)) {
      const multi = list.length > 1;
      for (const [scope, id, mKey, cKey] of list) {
        const val = stuntBits.get(scope + '/' + id);
        if (val !== undefined) {
          record(
            multi ? checklist : markers,
            multi ? mKey : key,
            'top_fun_drones',
            mKey,
            (val & 1) !== 0
          );
          record(checklist, cKey, 'drone_challenges', mKey, (val & 2) !== 0);
        }
      }
    }

    const opValuablesTotal = { done: 0, total: 0 };
    for (const [cat, entries] of Object.entries(idx.operations)) {
      for (const [key, id] of Object.entries(entries)) {
        const comp = id + '/00000000';
        const opDone = opDoneMap.get(comp);
        if (opDone !== undefined && opDone >= 0) record(markers, key, cat, id, opDone > 0);
        const valMeta = idx.valuables[key];
        const valDone = opValuablesMap.get(comp);
        if (!valMeta || valDone === undefined || valDone < 0 || valDone > valMeta.total) continue;
        opValuablesTotal.done += valDone;
        opValuablesTotal.total += valMeta.total;
        if (!valMeta.keys || (valDone !== 0 && valDone !== valMeta.total)) continue;
        const prefix = `robbery:${key}:`;
        for (const k of valMeta.keys) checklist.set(prefix + k, valDone > 0);
        if (valMeta.splitSafes) checklist.set(prefix + 'safes', false);
      }
    }

    const counts = new Map<string, SaveCountEntry>();
    for (const [cat, map] of perCategory) {
      counts.set(cat, {
        done: [...map.values()].filter(Boolean).length,
        total: map.size,
      });
    }

    for (const [cat, entry] of Object.entries(idx.raceSeries)) {
      const val = raceSeriesCounts.get('5b5eeffe/' + entry.id);
      if (val === undefined || val < 0 || val > entry.total) continue;
      const exact = val === 0 || val === entry.total;
      if (exact) {
        for (const k of entry.markerKeys) markers.set(k, val === entry.total);
        for (const k of entry.checklistKeys) checklist.set(k, val === entry.total);
      }
      counts.set(cat, {
        done: val,
        total: entry.total,
        linked: exact ? entry.markerKeys.length + entry.checklistKeys.length : 0,
      });
    }

    if (opValuablesTotal.total) counts.set('operation_valuables', opValuablesTotal);
    if (meditationsTotal !== undefined && meditationsTotal >= 0 && meditationsTotal <= 18) {
      counts.set('native_meditations', {
        done: meditationsTotal,
        total: 18,
        linked: linkedMeditations,
      });
    }

    for (const [cat, entries] of Object.entries(idx.robberies)) {
      for (const [key, id] of Object.entries(entries)) {
        const cnt = robberyCounts.get('5b5eeffe/' + id);
        const mask = robberyMasks.get(id);
        const maskHit = mask !== undefined && (mask & 3584) !== 0;
        if (maskHit || (cnt !== undefined && cnt >= 0)) {
          record(markers, key, cat, id, maskHit || (cnt ?? 0) > 0);
        }
        if (mask !== undefined) {
          for (const target of idx.robberyTargets[key] ?? []) {
            record(
              checklist,
              `robbery:${key}:${target}`,
              `robbery_loot_${target}`,
              id,
              (mask & LOOT_FLAGS[target]) !== 0
            );
          }
        }
      }
    }

    for (const [cat, hexes] of Object.entries(idx.inventoryTotals)) {
      const vals = hexes.map((h) => inv.get(parseInt(h, 16)));
      if (!vals.some((v) => v === undefined)) {
        counts.set(cat, {
          done: vals.filter(Boolean).length,
          total: vals.length,
          linked: perCategory.get(cat)?.size ?? 0,
        });
      }
    }

    this.fail(counts.size || checklist.size);
    const details = await this.extractStoryDetails(jsavBytes, meta).catch(() => undefined);
    return { markers, checklist, counts, details };
  }

  private async extractStoryDetails(
    jsavBytes: Uint8Array,
    meta: { title: string; savedAt: number; verified: boolean }
  ): Promise<SaveStoryDetails | undefined> {
    const dv = new DataView(jsavBytes.buffer, jsavBytes.byteOffset, jsavBytes.byteLength);
    const nc = dv.getUint32(8, true);
    const ns = dv.getUint32(12, true);
    const end = 16 + 20 * (nc + ns);
    if (end >= jsavBytes.length) return undefined;

    let start = end;
    while (start < jsavBytes.length && jsavBytes[start] !== 123) start++;
    let tail = jsavBytes.length;
    while (tail > start && jsavBytes[tail - 1] === 0) tail--;
    if (start >= tail) return undefined;

    const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsavBytes.subarray(start, tail)));
    if (!Array.isArray(doc?.CodeSaveBlocks) || !Array.isArray(doc?.ScriptSaveBlocks)) {
      return undefined;
    }

    const catalog = await this.getSaveCatalog();
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
    const col = (v: any): any[] => (Array.isArray(v) ? v : v?.$data || []);

    const blocks: Record<string, any> = Object.assign(
      {},
      ...doc.CodeSaveBlocks.map((x: any) => Object.values(x)[0])
    );
    const scripts: Record<string, any> = Object.assign(
      {},
      ...doc.ScriptSaveBlocks.map((x: any) => Object.values(x)[0])
    );

    // Vehicles
    const vehicles: { model: string; plate: string }[] = (
      blocks['$0x7e56d644']?.['$0x74b31be3'] || []
    ).map((rec: any) => {
      const a = Uint8Array.from(rec?.['$0x08ccb621']?.['$data'] || []);
      if (a.length < 24) return { model: 'Unknown', plate: '—' };
      const k = hex(new DataView(a.buffer, a.byteOffset, a.byteLength).getUint32(16, true));
      const txt = new TextDecoder('latin1').decode(a);
      const plates = [...txt.matchAll(/(?<![A-Z0-9 ])([A-Z0-9 ]{8})(?![A-Z0-9 ])/g)]
        .map((m) => m[1].trim())
        .filter((s) => /[A-Z]/.test(s));
      return {
        model: catalog.models[k] || `Model ${k}`,
        plate: plates.length === 1 ? plates[0] : '—',
      };
    });

    // Money & Stats
    const money: SaveStoryDetails['money'] = {};
    const stats: { label: string; value: number | string | boolean }[] = [];
    const statMap = new Map<string, any>();

    const section = blocks['$0x0635cbd9'] || {};
    for (const t of Object.values<any>(section)) {
      if (!t?.['$0x92f37a48']) continue;
      const fields: [string, string][] = [
        ['$0x92f37a48', '$0x50983a95'],
        ['$0x4d20ff5b', '$0x592f1d24'],
        ['$0x46be9d78', '$0xe93457ea'],
      ];
      col(t['$0x450ce2f0']).forEach((value: any, i: number) => {
        const ids = fields.map(([f, lookup]) => col(section[lookup])[col(t[f])[i]]);
        if (ids.some((v) => v === undefined)) return;
        const [base, item, owner] = ids.map(hex);
        if (base === '6cd9e9f2' && item === '00000000' && Number.isSafeInteger(value)) {
          if (owner === '25350e5c') money.jason = value;
          else if (owner === 'b3634b85') money.lucia = value;
        }
        const label = catalog.labels[`${base}.${item}.${owner}`];
        if (label) {
          stats.push({ label, value });
          statMap.set(label, value);
        }
      });
    }

    const ledger = scripts['$0x6296c122']?.['$0x45a134ec'];
    const chk = ledger?.['$0x1e1e8a08']?.at(-1)?.['$0x818f6f6d'];
    if (Number.isSafeInteger(chk)) money.checking = chk;
    const sav = ledger?.['$0xf4a14422']?.at(-1)?.['$0x818f6f6d'];
    if (Number.isSafeInteger(sav)) money.savings = sav;

    // Books & Guns
    const books: { name: string; status: string }[] = [];
    const colBlock = blocks['$0xe4fcc5fa']?.['$0xbc515b02'];
    const bIds = col(colBlock?.['$0x2c99b768']);
    const bFlags = col(colBlock?.['$0xcab27d5f']);
    const bTimes = col(colBlock?.['$0xa7cc5745']);
    if (bIds.length && bFlags.length === bIds.length && bTimes.length === bIds.length) {
      bIds.forEach((raw: number, i: number) => {
        const label = catalog.bookNames[hex(raw)];
        if (!label) return;
        const found = bFlags[i] === 5 && bTimes[i] === 1;
        const empty = bFlags[i] === 0 && bTimes[i] === 0;
        books.push({ name: label, status: found ? 'Found' : empty ? 'Unmarked' : 'Saved' });
      });
    }

    const guns: { owner: string; name: string; status: string }[] = [];
    const invEntries = blocks['$0xe4fcc5fa']?.['$0xa474d047'];
    if (Array.isArray(invEntries)) {
      const chars: Record<string, string> = { c0000002: 'Lucia', c0000003: 'Jason' };
      for (const rec of invEntries) {
        const owner = chars[hex(rec?.['$0x9480b7d1'])];
        const name = catalog.gunNames[hex(rec?.['$0xc98b0234'])];
        const statusHash = rec?.['$0x4261be64'] >>> 0;
        if (owner && name && (statusHash === 0x7a78c04d || statusHash === 0x1d2757a5)) {
          guns.push({ owner, name, status: statusHash === 0x7a78c04d ? 'Owned' : 'Previously Owned' });
        }
      }
    }

    const num = (k: string): number | undefined => {
      const v = statMap.get(k);
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    };
    const resolveModel = (k: string): string | undefined => {
      const v = num(k);
      if (!v) return undefined;
      return catalog.models[hex(v)] || `Model ${hex(v)}`;
    };
    const resolveWeapon = (k: string): string | undefined => {
      const v = num(k);
      if (!v) return undefined;
      return catalog.gunNames[hex(v)] || `Weapon ${hex(v)}`;
    };

    const buildChar = (who: 'Jason' | 'Lucia', fullName: string): CharacterSaveProfile => ({
      name: who,
      fullName,
      pocketCash: who === 'Jason' ? money.jason : money.lucia,
      moneyEarned: num(`MONEY EARNED (${who})`),
      timePlayedMs: num(
        who === 'Jason'
          ? 'TIME PLAYED AS JASON | TIME PLAYED (Jason)'
          : 'TIME PLAYED AS LUCIA | TIME PLAYED (Lucia)'
      ),
      timeInCombatMs: num(`TIME IN COMBAT (${who})`),
      strengthLevelUps: num(`STRENGTH LEVELED UP (${who})`),
      cardioLevelUps: num(`CARDIO LEVELED UP (${who})`),
      focusLevelUps: num(`FOCUS LEVELED UP (${who})`),
      gymExercises: num(`GYM EXERCISES COMPLETED (${who})`),
      robberiesCommitted: num(`ROBBERIES COMMITTED (${who})`),
      cleanRobberies: num(`CLEAN ROBBERIES (${who})`),
      vehiclesStolen: num(`VEHICLES STOLEN (${who})`),
      stealthTakedowns: num(`STEALTH TAKEDOWNS (${who})`),
      timesWanted: num(`TIMES WANTED (${who})`),
      crimesReported: num(`CRIMES REPORTED (${who})`),
      totalAccuracyPct: num(`TOTAL ACCURACY (${who})`),
      favoriteVehicle: resolveModel(`OVERALL VEHICLE (${who})`),
      favoriteWeapon: resolveWeapon(`WEAPON (${who})`),
    });

    return {
      title: meta.title,
      savedAt: meta.savedAt,
      verified: meta.verified,
      blocks: doc.CodeSaveBlocks.length + doc.ScriptSaveBlocks.length,
      storyCompletionPct: num('STORY COMPLETION'),
      overallCompletionPct: num('100% COMPLETION'),
      timePlayedMs: num('TIME PLAYED'),
      timeTogetherMs: num('TIME PLAYED TOGETHER'),
      robberiesTogether: num('ROBBERIES TOGETHER'),
      gangOpsTogether: num('GANG OPERATIONS HIT TOGETHER'),
      money,
      activity: {
        wanted: num('TIMES WANTED'),
        deaths: num('TOTAL DEATHS'),
        shots: num('SHOTS FIRED'),
        fish: num('FISHING: FISH CAUGHT'),
      },
      jason: buildChar('Jason', 'Jason Duval'),
      lucia: buildChar('Lucia', 'Lucia Caminos'),
      vehicles,
      books,
      guns,
      stats,
    };
  }
}
