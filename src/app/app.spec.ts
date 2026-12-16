import { describe, expect, it, beforeEach } from 'vitest';
import { gameWorldToLngLat, lngLatToGameWorld } from './utils/coordinates';
import { TrackingService } from './services/tracking.service';
import { SaveParserService } from './services/save-parser.service';
import { BRET_HUNTING_SETS } from './services/map-data.service';
import { MapCategory } from './models/gtavi-map.model';
import enLocale from '../assets/locales/en.json';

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

  it('persists and restores sidebar section and subsection collapse states in localStorage', () => {
    localStorage.clear();
    const svc = new TrackingService();
    svc.initialize([]);
    svc.saveExpandedState(
      { locations: false, robberies: true, vehicles: true },
      { poi: true, shops: false },
      { unique: false },
      { native_vehicle_sedans: true }
    );

    const reloaded = new TrackingService();
    reloaded.initialize([]);
    expect(reloaded.expandedSections()).toEqual({ locations: false, robberies: true, vehicles: true });
    expect(reloaded.expandedSubsections()).toEqual({ poi: true, shops: false });
    expect(reloaded.expandedWildlifeGroups()).toEqual({ unique: false });
    expect(reloaded.expandedVehicleTypes()).toEqual({ native_vehicle_sedans: true });
  });

  it('persists hideAllCategories, toggleGroupCategories, and SSAO toggles in localStorage', () => {
    localStorage.clear();
    const cats: MapCategory[] = [
      {
        key: 'cat_a',
        groupKey: 'poi',
        sectionKey: 'locations',
        label: 'Cat A',
        icon: 'radar_poi',
        collectible: false,
        markers: [],
        defaultVisible: true,
      },
      {
        key: 'cat_b',
        groupKey: 'poi',
        sectionKey: 'locations',
        label: 'Cat B',
        icon: 'radar_poi',
        collectible: false,
        markers: [],
        defaultVisible: true,
      },
    ];
    const svc = new TrackingService();
    svc.initialize(cats);
    expect(svc.visibleCategoriesSet().size).toBe(2);

    svc.toggleGroupCategories(['cat_a', 'cat_b']);
    expect(svc.visibleCategoriesSet().size).toBe(0);

    let reloaded = new TrackingService();
    reloaded.initialize(cats);
    expect(reloaded.visibleCategoriesSet().size).toBe(0);

    reloaded.showAllCategories(['cat_a', 'cat_b']);
    reloaded.hideAllCategories();
    reloaded.ssaoMode.set('off');
    reloaded.ssaoDebug.set(true);
    reloaded.saveToStorage();

    const reloaded2 = new TrackingService();
    reloaded2.initialize(cats);
    expect(reloaded2.visibleCategoriesSet().size).toBe(0);
    expect(reloaded2.ssaoMode()).toBe('off');
    expect(reloaded2.ssaoDebug()).toBe(true);

    // Simulate an early saveMapView before initialize() completes (e.g. map moveend during async load)
    const earlySvc = new TrackingService();
    earlySvc.saveMapView([-0.5, 0.5], 12, 45, 10);
    earlySvc.initialize(cats);
    expect(earlySvc.visibleCategoriesSet().size).toBe(0);
    expect(earlySvc.ssaoMode()).toBe('off');
    expect(earlySvc.ssaoDebug()).toBe(true);
  });

  it('defines all 15 Bret hunting sets with localized ui.wildlife species keys', () => {
    expect(BRET_HUNTING_SETS).toHaveLength(15);
    const dict = enLocale as Record<string, string>;
    BRET_HUNTING_SETS.forEach((set, idx) => {
      expect(set.badge).toBe(`Hunting ${idx + 1}`);
      expect(set.species.length).toBeGreaterThan(0);
      for (const sp of set.species) {
        expect(dict[`ui.wildlife.${sp}`]).toBeTruthy();
      }
    });
  });
});
