import { Injectable } from '@angular/core';
import {
  ASAV_COUNTER,
  ASAV_HEADER_SIZE,
  ASAV_HMAC_INNER,
  ASAV_HMAC_OUTER,
  ASAV_KEY,
  MAX_SAVE_BYTES,
  encodeLz4Block,
  hashAsavHeader,
  resumeSha256,
} from './asav-crypto';

interface SaveCatalog {
  models: Record<string, string>;
  labels: Record<string, string>;
  bookNames: Record<string, string>;
  gunNames: Record<string, string>;
}

const AMMO_NAMES: Record<string, string> = {
  '0d05319f': 'Assault Rifle Ammo',
  '2144350e': 'Frag Grenade',
  '6aa1343f': 'Machine Gun Ammo',
  '743d4f54': 'Pistol Ammo',
  '64356159': 'Revolver Ammo',
  '96a68870': 'RPG Ammo',
  '90083d3b': 'Shotgun Ammo',
  '0fbfda6f': 'Small Game Rifle Ammo',
  '6c7d23b8': 'SMG Ammo',
  '4c98087b': 'Sniper Rifle Ammo',
  '785b097b': 'Speargun Ammo',
  f84b15c2: 'Sticky Bomb',
  '7bcb8955': 'Tactical Rifle Ammo',
};

const AMMO_SLOT_HASH = 0xb0117842;
const OWNED_SLOT_HASH = 0x7a78c04d;
const UNOWNED_SLOT_HASH = 0x1d2757a5;

export interface AmmoEditEntry {
  index: number;
  hash: string;
  label: string;
  count: number;
}

export interface WeaponRecordEdit {
  index: number;
  hash: string;
  label: string;
  favorite: boolean;
  owned: boolean;
  hasOwnershipSlot: boolean;
}

export interface DiscoveredGunEdit {
  index: number;
  hash: string;
  label: string;
  addWithStandardKit: boolean;
}

export interface CharacterWeaponEdit {
  entryIndex: number;
  owner: 'Jason' | 'Lucia';
  ammo: AmmoEditEntry[];
  weapons: WeaponRecordEdit[];
  discoveredGuns: DiscoveredGunEdit[];
}

export interface EditableSaveFields {
  checking: number | null;
  savings: number | null;
  jasonPocket: number | null;
  luciaPocket: number | null;
  wanted: number | null;
  deaths: number | null;
  shots: number | null;
  fish: number | null;
  jason: CharacterWeaponEdit;
  lucia: CharacterWeaponEdit;
}

export interface EditableSaveSession {
  fileName: string;
  title: string;
  isAsav: boolean;
  header368: Uint8Array | null;
  jsavPrefix: Uint8Array;
  jsavSuffixLen: number;
  originalDocJson: string;
  fields: EditableSaveFields;
}

@Injectable({
  providedIn: 'root',
})
export class SaveEditorService {
  private catalog: SaveCatalog | null = null;

  private async getCatalog(): Promise<SaveCatalog> {
    if (this.catalog) return this.catalog;
    const resp = await fetch('assets/data/gtavi-save-catalog.json');
    if (!resp.ok) throw new Error('Could not load gtavi-save-catalog.json');
    this.catalog = (await resp.json()) as SaveCatalog;
    return this.catalog;
  }

  private expandLz4Block(src: Uint8Array, targetSize: number): Uint8Array {
    if (targetSize <= 0 || targetSize > MAX_SAVE_BYTES) {
      throw new Error('Invalid LZ4 target size');
    }
    const out = new Uint8Array(targetSize);
    let p = 0;
    let q = 0;
    const readLen = (n: number) => {
      if (n === 15) {
        let v = 0;
        do {
          if (p >= src.length) throw new Error('Truncated LZ4 stream');
          v = src[p++];
          n += v;
        } while (v === 255);
      }
      return n;
    };
    while (p < src.length) {
      const token = src[p++];
      const litLen = readLen(token >> 4);
      out.set(src.subarray(p, p + litLen), q);
      p += litLen;
      q += litLen;
      if (p === src.length) break;
      const dist = src[p] | (src[p + 1] << 8);
      p += 2;
      const matchLen = readLen(token & 15) + 4;
      for (let i = 0; i < matchLen; i++, q++) {
        out[q] = out[q - dist];
      }
    }
    return out;
  }

  private async decodeInputToJsav(
    bytes: Uint8Array,
    fileName: string
  ): Promise<{ jsav: Uint8Array; isAsav: boolean; header368: Uint8Array | null; title: string }> {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, true);

    // JSAV container directly (magic 0x5643524A = 1447121738)
    if (magic === 1447121738) {
      return { jsav: bytes, isAsav: false, header368: null, title: fileName };
    }

    // ASAV encrypted container
    if (bytes.length < ASAV_HEADER_SIZE + 32 || bytes.length > MAX_SAVE_BYTES) {
      throw new Error('Unsupported or truncated GTA VI save file.');
    }
    if (dv.getUint32(352, true) !== hashAsavHeader(bytes)) {
      throw new Error('ASAV header checksum mismatch.');
    }
    const inner = resumeSha256(ASAV_HMAC_INNER, bytes.subarray(0, -32));
    const tag = resumeSha256(ASAV_HMAC_OUTER, inner);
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
    const jsav = this.expandLz4Block(
      decrypted.subarray(0, -pad),
      dv.getUint32(28, true) - ASAV_HEADER_SIZE
    );
    const title =
      new TextDecoder('utf-16le').decode(bytes.subarray(40, 296)).split('\0')[0] || fileName;
    return {
      jsav,
      isAsav: true,
      header368: new Uint8Array(bytes.subarray(0, ASAV_HEADER_SIZE)),
      title,
    };
  }

  async loadSession(bytes: Uint8Array, fileName: string): Promise<EditableSaveSession> {
    const { jsav, isAsav, header368, title } = await this.decodeInputToJsav(bytes, fileName);
    const dv = new DataView(jsav.buffer, jsav.byteOffset, jsav.byteLength);
    const nc = dv.getUint32(8, true);
    const ns = dv.getUint32(12, true);
    let start = 16 + 20 * (nc + ns);
    while (start < jsav.length && jsav[start] !== 123) start++;
    let tail = jsav.length;
    while (tail > start && jsav[tail - 1] === 0) tail--;

    const originalDocJson = new TextDecoder('utf-8', { fatal: true }).decode(
      jsav.subarray(start, tail)
    );
    const doc = JSON.parse(originalDocJson);
    const catalog = await this.getCatalog();
    const fields = this.extractFields(doc, catalog);

    return {
      fileName,
      title,
      isAsav,
      header368,
      jsavPrefix: new Uint8Array(jsav.subarray(0, start)),
      jsavSuffixLen: jsav.length - tail,
      originalDocJson,
      fields,
    };
  }

  private extractFields(doc: any, catalog: SaveCatalog): EditableSaveFields {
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

    const ledger = scripts['$0x6296c122']?.['$0x45a134ec'];
    const checking = ledger?.['$0x1e1e8a08']?.at(-1)?.['$0x818f6f6d'] ?? null;
    const savings = ledger?.['$0xf4a14422']?.at(-1)?.['$0x818f6f6d'] ?? null;

    let jasonPocket: number | null = null;
    let luciaPocket: number | null = null;
    let wanted: number | null = null;
    let deaths: number | null = null;
    let shots: number | null = null;
    let fish: number | null = null;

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
          if (owner === '25350e5c') jasonPocket = value;
          else if (owner === 'b3634b85') luciaPocket = value;
        }
        const label = catalog.labels[`${base}.${item}.${owner}`];
        if (label === 'TIMES WANTED') wanted = Number(value);
        else if (label === 'TOTAL DEATHS') deaths = Number(value);
        else if (label === 'SHOTS FIRED') shots = Number(value);
        else if (label === 'FISHING: FISH CAUGHT') fish = Number(value);
      });
    }

    const wArray: any[] = blocks['$0xd3f59a5e']?.['$0x789bdd41'] || [];
    const buildCharInv = (ownerHex: string, ownerName: 'Jason' | 'Lucia'): CharacterWeaponEdit => {
      const entryIndex = wArray.findIndex((e) => hex(e?.['$0x3e226822']) === ownerHex);
      const entry = entryIndex >= 0 ? wArray[entryIndex] : null;
      const ammo: AmmoEditEntry[] = [];
      const weapons: WeaponRecordEdit[] = [];
      const discoveredGuns: DiscoveredGunEdit[] = [];

      if (entry?.['$0xfc8f2620']) {
        const fc = entry['$0xfc8f2620'];
        const hashes: number[] = fc['$0xbe8e255c']?.['$data'] || [];
        const slots: number[] = fc['$0x12ae4287']?.['$data'] || [];
        const counts: number[] = fc['$0xe3fead7a']?.['$data'] || [];

        for (let i = 0; i < hashes.length; i++) {
          const h = hex(hashes[i]);
          if ((slots[i] >>> 0) === AMMO_SLOT_HASH && AMMO_NAMES[h]) {
            ammo.push({ index: i, hash: h, label: AMMO_NAMES[h], count: counts[i] ?? 0 });
          }
        }
        ammo.sort((a, b) => a.label.localeCompare(b.label));
      }

      if (entry?.['$0xc500ddf4']) {
        const wep = entry['$0xc500ddf4'];
        const hashes: number[] = wep['$0xbe8e255c']?.['$data'] || [];
        const slots: number[] = wep['$0x12ae4287']?.['$data'] || [];
        const favs: boolean[] = wep['$0x953769aa'] || [];
        const counts: Record<string, number> = {};

        for (let i = 0; i < hashes.length; i++) {
          const h = hex(hashes[i]);
          const baseName = catalog.gunNames[h];
          if (!baseName) continue;
          counts[h] = (counts[h] || 0) + 1;
          const label = `${baseName} · record ${counts[h]}`;
          const slot = slots[i] >>> 0;
          const isOwned = slot === OWNED_SLOT_HASH;
          const isUnowned = slot === UNOWNED_SLOT_HASH;
          weapons.push({
            index: i,
            hash: h,
            label,
            favorite: !!favs[i],
            owned: isOwned,
            hasOwnershipSlot: isOwned || isUnowned,
          });
          if (isUnowned) {
            discoveredGuns.push({
              index: i,
              hash: h,
              label: baseName,
              addWithStandardKit: false,
            });
          }
        }
      }

      return { entryIndex, owner: ownerName, ammo, weapons, discoveredGuns };
    };

    return {
      checking,
      savings,
      jasonPocket,
      luciaPocket,
      wanted,
      deaths,
      shots,
      fish,
      jason: buildCharInv('c0000003', 'Jason'),
      lucia: buildCharInv('c0000002', 'Lucia'),
    };
  }

  buildEditedDoc(session: EditableSaveSession, fields: EditableSaveFields): any {
    const doc = JSON.parse(session.originalDocJson);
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

    const ledger = scripts['$0x6296c122']?.['$0x45a134ec'];
    if (fields.checking !== null && ledger?.['$0x1e1e8a08']?.at(-1)) {
      ledger['$0x1e1e8a08'].at(-1)['$0x818f6f6d'] = Math.max(0, Math.round(fields.checking));
    }
    if (fields.savings !== null && ledger?.['$0xf4a14422']?.at(-1)) {
      ledger['$0xf4a14422'].at(-1)['$0x818f6f6d'] = Math.max(0, Math.round(fields.savings));
    }

    const section = blocks['$0x0635cbd9'] || {};
    for (const t of Object.values<any>(section)) {
      if (!t?.['$0x92f37a48']) continue;
      const arr = col(t['$0x450ce2f0']);
      const fieldRefs: [string, string][] = [
        ['$0x92f37a48', '$0x50983a95'],
        ['$0x4d20ff5b', '$0x592f1d24'],
        ['$0x46be9d78', '$0xe93457ea'],
      ];
      arr.forEach((_: any, i: number) => {
        const ids = fieldRefs.map(([f, lookup]) => col(section[lookup])[col(t[f])[i]]);
        if (ids.some((v) => v === undefined)) return;
        const [base, item, owner] = ids.map(hex);
        if (base === '6cd9e9f2' && item === '00000000') {
          if (owner === '25350e5c' && fields.jasonPocket !== null) {
            arr[i] = Math.max(0, Math.round(fields.jasonPocket));
          } else if (owner === 'b3634b85' && fields.luciaPocket !== null) {
            arr[i] = Math.max(0, Math.round(fields.luciaPocket));
          }
        }
        const label = this.catalog?.labels[`${base}.${item}.${owner}`];
        if (label === 'TIMES WANTED' && fields.wanted !== null) arr[i] = Math.max(0, Math.round(fields.wanted));
        else if (label === 'TOTAL DEATHS' && fields.deaths !== null) arr[i] = Math.max(0, Math.round(fields.deaths));
        else if (label === 'SHOTS FIRED' && fields.shots !== null) arr[i] = Math.max(0, Math.round(fields.shots));
        else if (label === 'FISHING: FISH CAUGHT' && fields.fish !== null) arr[i] = Math.max(0, Math.round(fields.fish));
      });
    }

    const wArray: any[] = blocks['$0xd3f59a5e']?.['$0x789bdd41'] || [];
    for (const charEdit of [fields.jason, fields.lucia]) {
      if (charEdit.entryIndex < 0 || !wArray[charEdit.entryIndex]) continue;
      const entry = wArray[charEdit.entryIndex];

      const ammoCounts: number[] | undefined = entry['$0xfc8f2620']?.['$0xe3fead7a']?.['$data'];
      if (ammoCounts) {
        for (const a of charEdit.ammo) {
          ammoCounts[a.index] = Math.max(0, Math.round(a.count));
        }
      }

      const wep = entry['$0xc500ddf4'];
      if (wep) {
        const favs: boolean[] | undefined = wep['$0x953769aa'];
        const slots: number[] | undefined = wep['$0x12ae4287']?.['$data'];
        for (const w of charEdit.weapons) {
          if (favs && w.index < favs.length) favs[w.index] = w.favorite;
          if (slots && w.hasOwnershipSlot && w.index < slots.length) {
            slots[w.index] = w.owned ? OWNED_SLOT_HASH : UNOWNED_SLOT_HASH;
          }
        }
        for (const d of charEdit.discoveredGuns) {
          if (d.addWithStandardKit && slots && d.index < slots.length) {
            slots[d.index] = OWNED_SLOT_HASH;
          }
        }
      }
    }

    return doc;
  }

  exportJsav(session: EditableSaveSession, fields: EditableSaveFields): Uint8Array {
    const doc = this.buildEditedDoc(session, fields);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
    const out = new Uint8Array(session.jsavPrefix.length + jsonBytes.length + session.jsavSuffixLen);
    out.set(session.jsavPrefix, 0);
    out.set(jsonBytes, session.jsavPrefix.length);
    return out;
  }

  async exportAsav(session: EditableSaveSession, fields: EditableSaveFields): Promise<Uint8Array> {
    if (!session.header368) {
      throw new Error('Original ASAV header is required to export an ASAV slot.');
    }
    const jsav = this.exportJsav(session, fields);
    const compressed = encodeLz4Block(jsav);
    const pad = 16 - (compressed.length % 16);
    const padded = new Uint8Array(compressed.length + pad);
    padded.set(compressed, 0);
    padded.fill(pad, compressed.length);

    const key = await crypto.subtle.importKey('raw', ASAV_KEY, 'AES-CTR', false, ['encrypt']);
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-CTR', counter: ASAV_COUNTER, length: 128 },
        key,
        padded
      )
    );

    const totalLen = ASAV_HEADER_SIZE + encrypted.length + 32;
    const out = new Uint8Array(totalLen);
    out.set(session.header368, 0);
    out.set(encrypted, ASAV_HEADER_SIZE);

    const dv = new DataView(out.buffer);
    dv.setUint32(24, compressed.length + ASAV_HEADER_SIZE, true);
    dv.setUint32(28, jsav.length + ASAV_HEADER_SIZE, true);
    dv.setUint32(32, Math.floor(Date.now() / 1000), true);
    dv.setUint32(360, totalLen, true);
    dv.setUint32(352, hashAsavHeader(out), true);

    const inner = resumeSha256(ASAV_HMAC_INNER, out.subarray(0, totalLen - 32));
    const tag = resumeSha256(ASAV_HMAC_OUTER, inner);
    out.set(tag, totalLen - 32);
    return out;
  }
}
