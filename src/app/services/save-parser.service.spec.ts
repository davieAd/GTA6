import { TestBed } from '@angular/core/testing';
import { ASAV_COUNTER, ASAV_KEY, aes256CtrCryptSync } from './asav-crypto';
import { SaveParserService } from './save-parser.service';

describe('SaveParserService', () => {
  let service: SaveParserService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(SaveParserService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('should reject an ASAV container with an invalid header checksum', async () => {
    const fakeAsav = new Uint8Array(420);
    const dv = new DataView(fakeAsav.buffer);
    dv.setUint32(0, 0x56415341, true); // "ASAV"
    dv.setUint32(4, 2, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 3, true);
    dv.setUint32(16, 384, true);
    dv.setUint32(20, 368, true);
    dv.setUint32(360, fakeAsav.length, true);
    dv.setUint32(352, 0xdeadbeef, true);

    await expect(service.parseSaveBytes(fakeAsav, '0')).rejects.toThrow(
      'ASAV header checksum mismatch.'
    );
  });

  it('pure-JS AES-256-CTR matches WebCrypto AES-CTR for multi-block payloads', async () => {
    const sample = new Uint8Array(53);
    for (let i = 0; i < sample.length; i++) sample[i] = (i * 17 + 5) & 0xff;

    const jsEncrypted = aes256CtrCryptSync(ASAV_KEY, ASAV_COUNTER, sample);
    const key = await crypto.subtle.importKey('raw', ASAV_KEY, 'AES-CTR', false, ['encrypt']);
    const webEncrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-CTR', counter: ASAV_COUNTER, length: 128 },
        key,
        sample
      )
    );

    expect(Array.from(jsEncrypted)).toEqual(Array.from(webEncrypted));
    const jsDecrypted = aes256CtrCryptSync(ASAV_KEY, ASAV_COUNTER, jsEncrypted);
    expect(Array.from(jsDecrypted)).toEqual(Array.from(sample));
  });
});
