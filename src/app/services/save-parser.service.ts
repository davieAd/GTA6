import { Injectable } from '@angular/core';
import { SaveCountEntry, SaveProgressResult } from '../models/gtavi-map.model';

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

  private async getSaveIndex(): Promise<SaveIndex> {
    if (this.saveIndex) return this.saveIndex;
    const resp = await fetch('assets/data/gtavi-save-index.json');
    if (!resp.ok) throw new Error('Could not load gtavi-save-index.json');
    this.saveIndex = (await resp.json()) as SaveIndex;
    return this.saveIndex;
  }

  private fail(cond: unknown): asserts cond {
    if (!cond) throw new Error('Invalid or unsupported GTA VI save');
  }

  private parseSarcChunks(bytes: Uint8Array): Record<string, any> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u32 = (offset: number) => view.getUint32(offset, true);

    const magic = u32(0);
    // 0x56415341 ("ASAV") is the unextracted PS5 save container before GarlicTransfer decryption
    if (magic === 1447121729) {
      throw new Error(
        'Detected unextracted PS5 ASAV save container. Use GarlicTransfer to extract/decrypt it into SARC0000–SARC0014 (SARC v3) first.'
      );
    }
    // Magic: 0x5643524A (1447121738), version = 3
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

  async parseSaveBytes(bytes: Uint8Array): Promise<SaveProgressResult> {
    const chunks = this.parseSarcChunks(bytes);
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
    return { markers, checklist, counts };
  }
}
