import { describe, expect, it, beforeEach } from 'vitest';
import { gameWorldToLngLat, lngLatToGameWorld } from './utils/coordinates';
import { TrackingService } from './services/tracking.service';
import { SaveParserService } from './services/save-parser.service';
import { MapCategory } from './models/gtavi-map.model';

describe('GTAVI Map Core Logic', () => {
  it('converts game-world coordinates to LngLat and back accurately', () => {
    const x = -2573.551;
    const y = -3050.731;
    const [lng, lat] = gameWorldToLngLat(x, y);
    const [rx, ry] = lngLatToGameWorld(lng, lat);
    expect(rx).toBeCloseTo(x, 3);
    expect(ry).toBeCloseTo(y, 3);
  });

  it('tracks collected markers, custom markers, and GTAVIMap backup import/export', () => {
    localStorage.clear();
    const svc = new TrackingService();
    const sampleCats: MapCategory[] = [
      {
        key: 'native_cards_jack_of_hearts',
        groupKey: 'collectible_cards',
        sectionKey: 'collections',
        label: 'Jack of Hearts',
        icon: 'jack_of_hearts_blip',
        collectible: true,
        markers: [],
        defaultVisible: true,
      },
    ];
    svc.initialize(sampleCats);
    svc.toggleMarkerCollected('card_1', true);
    expect(svc.isMarkerCollected('card_1')).toBe(true);
    expect(svc.collectedCount()).toBe(1);

    const cm = svc.addCustomMarker({
      title: 'My Stash',
      description: 'Note',
      icon: 'radar_poi',
      background: 'circle',
      color: '#ff4fa3',
      scale: 0.45,
      lng: -0.66,
      lat: 0.41,
    });
    expect(svc.customMarkers().length).toBe(1);
    expect(cm.title).toBe('My Stash');

    const upstreamBackup = JSON.stringify({
      version: 1,
      storage: {
        collected: ['card_2', 'card_3'],
        checklist_completed: ['chk_1'],
        user_markers: [{ key: 'u1', title: 'Imported Pin', lng: -0.65, lat: 0.42 }],
      },
    });
    const res = svc.importFromJsonString(upstreamBackup, 'replace');
    expect(res.success).toBe(true);
    expect(svc.collectedCount()).toBe(2);
    expect(svc.isChecklistDone('chk_1')).toBe(true);
    expect(svc.customMarkers()[0].title).toBe('Imported Pin');
  });

  it('rejects invalid SARC save headers and identifies ASAV containers', async () => {
    const parser = new SaveParserService();
    const badBytes = new Uint8Array(32);
    await expect(parser.parseSaveBytes(badBytes)).rejects.toThrow();

    const asavBytes = new Uint8Array(32);
    new DataView(asavBytes.buffer).setUint32(0, 1447121729, true);
    await expect(parser.parseSaveBytes(asavBytes)).rejects.toThrow(/ASAV/);
  });
});
