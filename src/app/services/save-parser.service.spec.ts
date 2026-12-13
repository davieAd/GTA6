import { TestBed } from '@angular/core/testing';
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
});
