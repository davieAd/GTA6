import { Injectable, computed, signal } from '@angular/core';
import {
  CustomMarker,
  FilterPreset,
  MapCategory,
  SaveProgressResult,
  SaveStoryDetails,
  TrackingExportBundle,
  UserProfile,
} from '../models/gtavi-map.model';

import {
  DEFAULT_AUTO_DAY_NIGHT,
  DEFAULT_FOVEATED_EFFECT,
  DEFAULT_REGION_BOUNDS_TIMEOUT,
  DEFAULT_SSAO_SETTINGS,
  DEFAULT_TIME_FORMAT_24H,
  DEFAULT_UNIT_SYSTEM,
  DEFAULT_VISIBLE_CATEGORY_KEYS,
  DeviceClass,
  FoveatedDeviceSettings,
  getDefaultFoveatedSettings,
  getDefaultFoveatedShape,
  getDefaultFoveatedSize,
  getDeviceClass,
  isPhone,
} from '../config/settings-defaults';

const STORAGE_KEY = 'gtavi_offline_map_state_v1';
const SAVE_DETAILS_STORAGE_KEY = 'gtavi_save_details_v1';

@Injectable({
  providedIn: 'root',
})
export class TrackingService {
  readonly profiles = signal<UserProfile[]>([]);
  readonly activeProfileId = signal<string>('default');
  readonly activeSaveDetails = signal<SaveStoryDetails | null>(this.loadSaveDetailsFromStorage());

  private loadSaveDetailsFromStorage(): SaveStoryDetails | null {
    try {
      const raw = localStorage.getItem(SAVE_DETAILS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as SaveStoryDetails) : null;
    } catch {
      return null;
    }
  }

  setSaveDetails(details: SaveStoryDetails | null): void {
    this.activeSaveDetails.set(details);
    try {
      if (details) {
        localStorage.setItem(SAVE_DETAILS_STORAGE_KEY, JSON.stringify(details));
      } else {
        localStorage.removeItem(SAVE_DETAILS_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors for optional save details cache
    }
  }

  // Executable Auto-Save & Backup state (Documents\gtavi-map)
  readonly isExecutableMode = signal<boolean>(false);
  readonly autoSaveEnabled = signal<boolean>(true);
  readonly saveDirectory = signal<string>('Documents\\gtavi-map');
  readonly saveFilePath = signal<string>('Documents\\gtavi-map\\gtavi-map-tracking.json');
  readonly backupDirectory = signal<string>('Documents\\gtavi-map\\backup');
  readonly lastAutoSavedAt = signal<string | null>(null);
  readonly lastBackupFile = signal<string | null>(null);
  readonly backupCount = signal<number>(0);
  readonly autoSaveStatus = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');

  // View & UI Settings
  readonly language = signal<string>('en');
  readonly timeFormat24h = signal<boolean>(DEFAULT_TIME_FORMAT_24H);
  readonly autoDayNight = signal<boolean>(DEFAULT_AUTO_DAY_NIGHT);
  readonly unitSystem = signal<'metric' | 'imperial'>(DEFAULT_UNIT_SYSTEM);
  readonly foveatedEffect = signal<'thin' | 'fade' | 'shrink' | 'off'>(DEFAULT_FOVEATED_EFFECT);
  readonly foveatedShape = signal<'rounded-square' | 'circle'>(getDefaultFoveatedShape());
  readonly foveatedSize = signal<number>(getDefaultFoveatedSize());
  readonly selectedTileset = signal<'game' | 'night'>('game');
  readonly always3DMode = signal<boolean>(true);
  readonly is3DMode = signal<boolean>(true);
  readonly ssaoMode = signal<'on' | 'debug' | 'off'>(DEFAULT_SSAO_SETTINGS.mode);
  readonly ssaoDebug = signal<boolean>(DEFAULT_SSAO_SETTINGS.debug);
  readonly ssaoStrength = signal<number>(DEFAULT_SSAO_SETTINGS.strength);
  readonly ssaoHeight = signal<number>(DEFAULT_SSAO_SETTINGS.height);
  readonly markerSize = signal<number>(1);
  readonly regionLabelsEnabled = signal<boolean>(true);
  readonly regionBoundsTimeout = signal<boolean>(DEFAULT_REGION_BOUNDS_TIMEOUT);
  readonly spiderfyEnabled = signal<boolean>(true);
  readonly showCustomization = signal<boolean>(true);
  readonly showImportExport = signal<boolean>(true);
  readonly mapCenter = signal<[number, number] | null>(null);
  readonly mapZoom = signal<number | null>(null);
  readonly mapPitch = signal<number | null>(null);
  readonly mapBearing = signal<number | null>(null);
  readonly expandedSections = signal<{ [key: string]: boolean } | null>(null);
  readonly expandedSubsections = signal<{ [key: string]: boolean } | null>(null);
  readonly expandedWildlifeGroups = signal<{ [key: string]: boolean } | null>(null);
  readonly expandedVehicleTypes = signal<{ [key: string]: boolean } | null>(null);

  readonly searchQuery = signal<string>('');
  readonly activeTool = signal<'none' | 'distance' | 'radius'>('none');

  readonly activeProfile = computed<UserProfile | null>(() => {
    const list = this.profiles();
    const id = this.activeProfileId();
    return list.find((p) => p.id === id) || list[0] || null;
  });

  readonly collectedMarkersMap = computed<{ [key: string]: boolean }>(() => {
    return this.activeProfile()?.collectedMarkers || {};
  });

  readonly checklistCompletedMap = computed<{ [key: string]: boolean }>(() => {
    return this.activeProfile()?.checklistCompleted || {};
  });

  readonly collectedCount = computed<number>(() => {
    const m = this.collectedMarkersMap();
    return Object.keys(m).filter((k) => m[k]).length;
  });

  readonly visibleCategoriesSet = computed<Set<string>>(() => {
    return new Set(this.activeProfile()?.visibleCategories || []);
  });

  readonly trackedCategories = computed<string[]>(() => {
    return this.activeProfile()?.trackedCategories || [];
  });

  readonly customMarkers = computed<CustomMarker[]>(() => {
    return this.activeProfile()?.customMarkers || [];
  });

  readonly presets = computed<FilterPreset[]>(() => {
    return this.activeProfile()?.presets || [];
  });

  readonly hideCollected = computed<boolean>(() => {
    return this.activeProfile()?.hideCollected ?? false;
  });

  private defaultVisibleKeys: string[] = [];
  private initialized = false;
  private foveatedByDevice: Record<DeviceClass, FoveatedDeviceSettings> = {
    desktop: getDefaultFoveatedSettings('desktop'),
    mobile: getDefaultFoveatedSettings('mobile'),
  };

  constructor() {
    this.loadFromLocalStorageSync();
    // На телефоні завжди стартуємо в 2D; 3D можна ввімкнути кнопкою.
    if (isPhone()) this.is3DMode.set(false);
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(max-width: 639px)');
      const onDeviceChange = () => {
        const next = this.foveatedByDevice[getDeviceClass()];
        this.foveatedEffect.set(next.effect);
        this.foveatedShape.set(next.shape);
        this.foveatedSize.set(next.size);
      };
      mq.addEventListener('change', onDeviceChange);
    }
  }

  private loadFromLocalStorageSync(): boolean {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as TrackingExportBundle;
      if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        this.profiles.set(parsed.profiles);
        this.activeProfileId.set(parsed.activeProfileId || parsed.profiles[0].id);
        if (parsed.settings) {
          this.applyLoadedSettings(parsed.settings);
        }
        return true;
      }
    } catch {
      console.warn('Failed to parse gtavi_offline_map_state_v1');
    }
    return false;
  }

  initialize(categories: MapCategory[]): void {
    const validKeys = new Set(categories.map((c) => c.key));
    const filteredDefaults = DEFAULT_VISIBLE_CATEGORY_KEYS.filter((k) => validKeys.has(k));
    this.defaultVisibleKeys =
      filteredDefaults.length > 0
        ? filteredDefaults
        : categories.filter((c) => c.defaultVisible).map((c) => c.key);
    const defaultTracked = categories.filter((c) => c.collectible).map((c) => c.key);

    const loaded = this.loadFromLocalStorageSync();
    this.initialized = true;

    if (!loaded) {
      const defaultProfile: UserProfile = {
        id: 'default',
        name: 'Default Profile',
        createdAt: new Date().toISOString(),
        collectedMarkers: {},
        checklistCompleted: {},
        trackedCategories: defaultTracked,
        visibleCategories: [...this.defaultVisibleKeys],
        customMarkers: [],
        presets: this.buildDefaultPresets(categories),
        hideCollected: false,
      };
      this.profiles.set([defaultProfile]);
      this.activeProfileId.set('default');
      this.saveToLocalStorageOnly();
    }

    void this.initExecutableStorage();
  }

  private buildDefaultPresets(categories: MapCategory[]): FilterPreset[] {
    const collectibles = categories.filter((c) => c.collectible).map((c) => c.key);
    const robberies = categories
      .filter((c) => c.sectionKey === 'robberies')
      .map((c) => c.key);
    return [
      { id: 'preset_default', title: 'Default', isDefault: true, hotkey: 'Alt + 1', categories: [...this.defaultVisibleKeys] },
      { id: 'preset_collectibles', title: 'Collectibles Only', isDefault: true, hotkey: 'Alt + 2', categories: collectibles },
      { id: 'preset_robberies', title: 'Robberies & Ops', isDefault: true, hotkey: 'Alt + 3', categories: robberies },
      { id: 'preset_empty', title: 'Clear Map', isDefault: true, hotkey: 'Alt + 4', categories: [] },
    ];
  }

  private async initExecutableStorage(): Promise<void> {
    try {
      const resp = await fetch('/api/local-storage/load', { cache: 'no-store' });
      if (!resp.ok) return;
      const payload = await resp.json();
      if (!payload || !payload.available) return;

      this.isExecutableMode.set(true);
      this.autoSaveEnabled.set(payload.autoSaveEnabled ?? true);
      if (payload.saveDirectory) this.saveDirectory.set(payload.saveDirectory);
      if (payload.saveFilePath) this.saveFilePath.set(payload.saveFilePath);
      if (payload.backupDirectory) this.backupDirectory.set(payload.backupDirectory);
      if (payload.lastSavedAt) this.lastAutoSavedAt.set(payload.lastSavedAt);
      if (payload.lastBackupFile) this.lastBackupFile.set(payload.lastBackupFile);
      if (typeof payload.backupCount === 'number') this.backupCount.set(payload.backupCount);

      if (
        payload.hasSavedFile &&
        payload.data &&
        Array.isArray(payload.data.profiles) &&
        payload.data.profiles.length > 0
      ) {
        this.profiles.set(payload.data.profiles);
        this.activeProfileId.set(payload.data.activeProfileId || payload.data.profiles[0].id);
        if (payload.data.settings) {
          this.applyLoadedSettings(payload.data.settings);
        }
        this.saveToLocalStorageOnly();
        this.autoSaveStatus.set('saved');
      } else if (this.autoSaveEnabled()) {
        await this.syncToExecutableFile(true);
      }
    } catch {
      this.isExecutableMode.set(false);
    }
  }

  private updateActiveProfile(updater: (profile: UserProfile) => UserProfile): void {
    const targetId = this.activeProfile()?.id ?? this.activeProfileId();
    this.profiles.update((list) =>
      list.map((p) => (p.id === targetId ? updater({ ...p }) : p))
    );
    this.saveToStorage();
  }

  private applyLoadedSettings(s: NonNullable<TrackingExportBundle['settings']>): void {
    this.language.set(s.language || 'en');
    this.timeFormat24h.set(s.timeFormat24h ?? DEFAULT_TIME_FORMAT_24H);
    this.autoDayNight.set(s.autoDayNight ?? DEFAULT_AUTO_DAY_NIGHT);
    this.unitSystem.set(s.unitSystem ?? DEFAULT_UNIT_SYSTEM);
    this.foveatedByDevice = {
      desktop: {
        ...getDefaultFoveatedSettings('desktop'),
        ...(s.foveatedByDevice?.desktop ?? {}),
      },
      mobile: {
        ...getDefaultFoveatedSettings('mobile'),
        ...(s.foveatedByDevice?.mobile ?? {}),
      },
    };
    const activeFoveated = this.foveatedByDevice[getDeviceClass()];
    this.foveatedEffect.set(activeFoveated.effect);
    this.foveatedShape.set(activeFoveated.shape);
    this.foveatedSize.set(activeFoveated.size);
    this.selectedTileset.set(s.tileset || 'game');
    const always3D = s.always3DMode ?? true;
    this.always3DMode.set(always3D);
    this.is3DMode.set(always3D ? true : (s.is3DMode ?? true));
    if (s.ssaoMode === 'on' || s.ssaoMode === 'debug' || s.ssaoMode === 'off') {
      this.ssaoMode.set(s.ssaoMode);
    }
    if (typeof s.ssaoDebug === 'boolean') {
      this.ssaoDebug.set(s.ssaoDebug);
    }
    if (typeof s.ssaoStrength === 'number' && Number.isFinite(s.ssaoStrength)) {
      this.ssaoStrength.set(Math.max(0, Math.min(1, s.ssaoStrength)));
    }
    if (typeof s.ssaoHeight === 'number' && Number.isFinite(s.ssaoHeight)) {
      this.ssaoHeight.set(Math.max(0, s.ssaoHeight));
    }
    this.markerSize.set(s.markerSize || 1);
    this.regionLabelsEnabled.set(s.regionLabelsEnabled ?? true);
    this.regionBoundsTimeout.set(s.regionBoundsTimeout ?? DEFAULT_REGION_BOUNDS_TIMEOUT);
    this.spiderfyEnabled.set(s.spiderfyEnabled ?? true);
    this.showCustomization.set(s.showCustomization ?? true);
    this.showImportExport.set(s.showImportExport ?? true);
    if (Array.isArray(s.mapCenter) && s.mapCenter.length === 2) {
      this.mapCenter.set([Number(s.mapCenter[0]), Number(s.mapCenter[1])]);
    }
    if (typeof s.mapZoom === 'number' && Number.isFinite(s.mapZoom)) {
      this.mapZoom.set(s.mapZoom);
    }
    if (typeof s.mapPitch === 'number' && Number.isFinite(s.mapPitch)) {
      this.mapPitch.set(s.mapPitch);
    }
    if (typeof s.mapBearing === 'number' && Number.isFinite(s.mapBearing)) {
      this.mapBearing.set(s.mapBearing);
    }
    if (s.expandedSections && typeof s.expandedSections === 'object') {
      this.expandedSections.set({ ...s.expandedSections });
    }
    if (s.expandedSubsections && typeof s.expandedSubsections === 'object') {
      this.expandedSubsections.set({ ...s.expandedSubsections });
    }
    if (s.expandedWildlifeGroups && typeof s.expandedWildlifeGroups === 'object') {
      this.expandedWildlifeGroups.set({ ...s.expandedWildlifeGroups });
    }
    if (s.expandedVehicleTypes && typeof s.expandedVehicleTypes === 'object') {
      this.expandedVehicleTypes.set({ ...s.expandedVehicleTypes });
    }
  }

  updateFoveatedSetting(patch: Partial<FoveatedDeviceSettings>): void {
    const dev = getDeviceClass();
    const next = { ...this.foveatedByDevice[dev], ...patch };
    this.foveatedByDevice[dev] = next;
    this.foveatedEffect.set(next.effect);
    this.foveatedShape.set(next.shape);
    this.foveatedSize.set(next.size);
    this.saveToStorage();
  }

  saveMapView(center: [number, number], zoom: number, pitch: number, bearing: number): void {
    this.mapCenter.set(center);
    this.mapZoom.set(zoom);
    this.mapPitch.set(pitch);
    this.mapBearing.set(bearing);
    this.saveToStorage();
  }

  saveExpandedState(
    expandedSections: { [key: string]: boolean },
    expandedSubsections: { [key: string]: boolean },
    expandedWildlifeGroups: { [key: string]: boolean },
    expandedVehicleTypes: { [key: string]: boolean }
  ): void {
    this.expandedSections.set({ ...expandedSections });
    this.expandedSubsections.set({ ...expandedSubsections });
    this.expandedWildlifeGroups.set({ ...expandedWildlifeGroups });
    this.expandedVehicleTypes.set({ ...expandedVehicleTypes });
    this.saveToStorage();
  }

  createExportBundle(): TrackingExportBundle {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      app: 'gtavi-map-offline',
      activeProfileId: this.activeProfileId(),
      profiles: this.profiles(),
      settings: {
        language: this.language(),
        timeFormat24h: this.timeFormat24h(),
        autoDayNight: this.autoDayNight(),
        unitSystem: this.unitSystem(),
        foveatedEffect: this.foveatedEffect(),
        foveatedShape: this.foveatedShape(),
        foveatedSize: this.foveatedSize(),
        foveatedByDevice: {
          desktop: { ...this.foveatedByDevice.desktop },
          mobile: { ...this.foveatedByDevice.mobile },
        },
        tileset: this.selectedTileset(),
        always3DMode: this.always3DMode(),
        is3DMode: this.is3DMode(),
        ssaoMode: this.ssaoMode(),
        ssaoDebug: this.ssaoDebug(),
        ssaoStrength: this.ssaoStrength(),
        ssaoHeight: this.ssaoHeight(),
        markerSize: this.markerSize(),
        regionLabelsEnabled: this.regionLabelsEnabled(),
        regionBoundsTimeout: this.regionBoundsTimeout(),
        spiderfyEnabled: this.spiderfyEnabled(),
        showCustomization: this.showCustomization(),
        showImportExport: this.showImportExport(),
        ...(this.mapCenter() ? { mapCenter: this.mapCenter()! } : {}),
        ...(this.mapZoom() !== null ? { mapZoom: this.mapZoom()! } : {}),
        ...(this.mapPitch() !== null ? { mapPitch: this.mapPitch()! } : {}),
        ...(this.mapBearing() !== null ? { mapBearing: this.mapBearing()! } : {}),
        ...(this.expandedSections() ? { expandedSections: this.expandedSections()! } : {}),
        ...(this.expandedSubsections()
          ? { expandedSubsections: this.expandedSubsections()! }
          : {}),
        ...(this.expandedWildlifeGroups()
          ? { expandedWildlifeGroups: this.expandedWildlifeGroups()! }
          : {}),
        ...(this.expandedVehicleTypes()
          ? { expandedVehicleTypes: this.expandedVehicleTypes()! }
          : {}),
      },
    };
  }

  private saveToLocalStorageOnly(): void {
    if (!this.initialized || this.profiles().length === 0) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.createExportBundle()));
    } catch (e) {
      console.error('Could not save tracking state to localStorage', e);
    }
  }

  saveToStorage(): void {
    this.saveToLocalStorageOnly();
    if (this.isExecutableMode() && this.autoSaveEnabled()) {
      void this.syncToExecutableFile(false);
    }
  }

  async syncToExecutableFile(forceBackup = false): Promise<void> {
    if (!this.isExecutableMode()) return;
    this.autoSaveStatus.set('saving');
    try {
      const resp = await fetch('/api/local-storage/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceBackup, data: this.createExportBundle() }),
      });
      if (resp.ok) {
        const res = await resp.json();
        if (res.lastSavedAt) this.lastAutoSavedAt.set(res.lastSavedAt);
        if (res.lastBackupFile) this.lastBackupFile.set(res.lastBackupFile);
        if (typeof res.backupCount === 'number') this.backupCount.set(res.backupCount);
        this.autoSaveStatus.set('saved');
      } else {
        this.autoSaveStatus.set('error');
      }
    } catch {
      this.autoSaveStatus.set('error');
    }
  }

  async toggleAutoSave(enabled: boolean): Promise<void> {
    this.autoSaveEnabled.set(enabled);
    if (!this.isExecutableMode()) return;
    try {
      await fetch('/api/local-storage/autosave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (enabled) await this.syncToExecutableFile(true);
    } catch {
      // Ignore
    }
  }

  async createManualBackup(): Promise<void> {
    if (this.isExecutableMode()) {
      await this.syncToExecutableFile(true);
    } else {
      this.downloadJsonBackup();
    }
  }

  async openSaveFolder(): Promise<void> {
    if (!this.isExecutableMode()) return;
    try {
      await fetch('/api/local-storage/open-folder', { method: 'POST' });
    } catch {
      // Ignore
    }
  }

  // Collected & Checklist
  isMarkerCollected(key: string): boolean {
    return !!this.collectedMarkersMap()[key];
  }

  toggleMarkerCollected(key: string, force?: boolean): void {
    this.updateActiveProfile((p) => {
      const next = { ...p.collectedMarkers };
      const target = force !== undefined ? force : !next[key];
      if (target) next[key] = true;
      else delete next[key];
      return { ...p, collectedMarkers: next };
    });
  }

  markMultipleCollected(keys: string[], collected: boolean): void {
    this.updateActiveProfile((p) => {
      const next = { ...p.collectedMarkers };
      for (const k of keys) {
        if (collected) next[k] = true;
        else delete next[k];
      }
      return { ...p, collectedMarkers: next };
    });
  }

  isChecklistDone(key: string): boolean {
    return !!this.checklistCompletedMap()[key];
  }

  toggleChecklistItem(key: string): void {
    this.updateActiveProfile((p) => {
      const next = { ...p.checklistCompleted };
      if (next[key]) delete next[key];
      else next[key] = true;
      return { ...p, checklistCompleted: next };
    });
  }

  applySaveProgress(diff: SaveProgressResult): void {
    this.updateActiveProfile((p) => {
      const nextCollected = { ...p.collectedMarkers };
      for (const [k, val] of diff.markers) {
        if (val) nextCollected[k] = true;
        else delete nextCollected[k];
      }
      const nextChecklist = { ...p.checklistCompleted };
      for (const [k, val] of diff.checklist) {
        if (val) nextChecklist[k] = true;
        else delete nextChecklist[k];
      }
      return {
        ...p,
        collectedMarkers: nextCollected,
        checklistCompleted: nextChecklist,
      };
    });
  }

  setHideCollected(hide: boolean): void {
    this.updateActiveProfile((p) => ({ ...p, hideCollected: hide }));
  }

  // Category visibility
  toggleCategoryVisibility(categoryKey: string): void {
    this.updateActiveProfile((p) => {
      const set = new Set(p.visibleCategories);
      if (set.has(categoryKey)) set.delete(categoryKey);
      else set.add(categoryKey);
      return { ...p, visibleCategories: Array.from(set) };
    });
  }

  soloCategory(categoryKey: string): void {
    this.updateActiveProfile((p) => ({ ...p, visibleCategories: [categoryKey] }));
  }

  showAllCategories(allKeys: string[]): void {
    this.updateActiveProfile((p) => ({ ...p, visibleCategories: [...allKeys] }));
  }

  hideAllCategories(): void {
    this.updateActiveProfile((p) => ({ ...p, visibleCategories: [] }));
  }

  resetFilters(): void {
    this.searchQuery.set('');
    this.updateActiveProfile((p) => ({
      ...p,
      visibleCategories: [...this.defaultVisibleKeys],
      hideCollected: false,
    }));
  }

  toggleGroupCategories(categoryKeys: string[]): void {
    const vis = this.visibleCategoriesSet();
    const allVisible = categoryKeys.every((k) => vis.has(k));
    this.updateActiveProfile((p) => {
      const next = new Set(p.visibleCategories);
      for (const k of categoryKeys) {
        if (allVisible) next.delete(k);
        else next.add(k);
      }
      return { ...p, visibleCategories: Array.from(next) };
    });
  }

  // Custom Markers
  addCustomMarker(marker: Omit<CustomMarker, 'key' | 'createdAt'>): CustomMarker {
    const created: CustomMarker = {
      ...marker,
      key: 'user_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      createdAt: new Date().toISOString(),
    };
    this.updateActiveProfile((p) => ({
      ...p,
      customMarkers: [created, ...p.customMarkers],
    }));
    return created;
  }

  updateCustomMarker(updated: CustomMarker): void {
    this.updateActiveProfile((p) => ({
      ...p,
      customMarkers: p.customMarkers.map((m) => (m.key === updated.key ? updated : m)),
    }));
  }

  deleteCustomMarker(key: string): void {
    this.updateActiveProfile((p) => ({
      ...p,
      customMarkers: p.customMarkers.filter((m) => m.key !== key),
    }));
  }

  clearCustomMarkers(): void {
    this.updateActiveProfile((p) => ({ ...p, customMarkers: [] }));
  }

  // Presets
  applyPreset(preset: FilterPreset): void {
    this.updateActiveProfile((p) => ({ ...p, visibleCategories: [...preset.categories] }));
  }

  saveCurrentAsPreset(title: string): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    this.updateActiveProfile((p) => ({
      ...p,
      presets: [
        ...p.presets,
        {
          id: 'preset_' + Date.now(),
          title: trimmed,
          hotkey: p.presets.length < 9 ? `Alt + ${p.presets.length + 1}` : undefined,
          categories: [...p.visibleCategories],
        },
      ],
    }));
  }

  deletePreset(id: string): void {
    this.updateActiveProfile((p) => ({
      ...p,
      presets: p.presets.filter((pr) => pr.id !== id),
    }));
  }

  // Profiles
  createProfile(name: string, categories: MapCategory[]): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const newProfile: UserProfile = {
      id: 'prof_' + Date.now(),
      name: trimmed,
      createdAt: new Date().toISOString(),
      collectedMarkers: {},
      checklistCompleted: {},
      trackedCategories: categories.filter((c) => c.collectible).map((c) => c.key),
      visibleCategories: [...this.defaultVisibleKeys],
      customMarkers: [],
      presets: this.buildDefaultPresets(categories),
      hideCollected: false,
    };
    this.profiles.update((list) => [...list, newProfile]);
    this.activeProfileId.set(newProfile.id);
    this.saveToStorage();
  }

  switchProfile(id: string): void {
    if (this.profiles().some((p) => p.id === id)) {
      this.activeProfileId.set(id);
      this.saveToStorage();
    }
  }

  deleteProfile(id: string): void {
    if (this.profiles().length <= 1) return;
    this.profiles.update((list) => list.filter((p) => p.id !== id));
    if (this.activeProfileId() === id) {
      this.activeProfileId.set(this.profiles()[0].id);
    }
    this.saveToStorage();
  }

  resetProgressKeepingCustomMarkers(): void {
    this.updateActiveProfile((p) => ({
      ...p,
      collectedMarkers: {},
      checklistCompleted: {},
      hideCollected: false,
      visibleCategories: [...this.defaultVisibleKeys],
    }));
  }

  // Export / Import (supports both gtavi-map-tracking and GTAVIMap gta-vi-map-backup)
  downloadJsonBackup(): void {
    const json = JSON.stringify(this.createExportBundle(), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `gta-vi-map-backup-${ts}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  importFromJsonString(
    jsonText: string,
    mode: 'replace' | 'merge' = 'replace'
  ): { success: boolean; message: string } {
    try {
      const parsed = JSON.parse(jsonText);

      // 1. gtavi-map-offline bundle format
      if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        if (mode === 'replace') {
          this.profiles.set(parsed.profiles);
          this.activeProfileId.set(parsed.activeProfileId || parsed.profiles[0].id);
        } else {
          const imp: UserProfile =
            parsed.profiles.find((p: UserProfile) => p.id === parsed.activeProfileId) ||
            parsed.profiles[0];
          this.updateActiveProfile((p) => ({
            ...p,
            collectedMarkers: { ...p.collectedMarkers, ...(imp.collectedMarkers || {}) },
            checklistCompleted: { ...p.checklistCompleted, ...(imp.checklistCompleted || {}) },
            customMarkers: [...(imp.customMarkers || []), ...p.customMarkers],
          }));
        }
        this.saveToStorage();
        return { success: true, message: 'Tracking backup imported successfully.' };
      }

      // 2. Upstream GTAVIMap localforage backup format: { version: 1, storage: { collected: [], checklist_completed: [], user_markers: [] } }
      if (parsed && parsed.version === 1 && parsed.storage && typeof parsed.storage === 'object') {
        const st = parsed.storage as Record<string, any>;
        const collectedMap: { [k: string]: boolean } = {};
        if (Array.isArray(st['collected'])) {
          for (const k of st['collected']) collectedMap[String(k)] = true;
        }
        const checklistMap: { [k: string]: boolean } = {};
        if (Array.isArray(st['checklist_completed'])) {
          for (const k of st['checklist_completed']) checklistMap[String(k)] = true;
        }
        const customList: CustomMarker[] = Array.isArray(st['user_markers'])
          ? st['user_markers'].map((u: any) => ({
              key: u.key || 'user_' + Date.now(),
              title: u.title || 'Marker',
              description: u.description || '',
              icon: u.icon || 'radar_poi',
              background: u.background || 'circle',
              color: u.color || '#ff4fa3',
              scale: Number(u.scale) || 0.45,
              lng: Number(u.lng ?? u.x ?? -0.66),
              lat: Number(u.lat ?? u.y ?? 0.41),
              createdAt: new Date().toISOString(),
            }))
          : [];

        this.updateActiveProfile((p) => ({
          ...p,
          collectedMarkers:
            mode === 'replace' ? collectedMap : { ...p.collectedMarkers, ...collectedMap },
          checklistCompleted:
            mode === 'replace' ? checklistMap : { ...p.checklistCompleted, ...checklistMap },
          customMarkers: mode === 'replace' ? customList : [...customList, ...p.customMarkers],
        }));
        if (st['tileset'] === 'night' || st['tileset'] === 'game') {
          this.selectedTileset.set(st['tileset']);
        }
        if (typeof st['marker_size'] === 'number') {
          this.markerSize.set(st['marker_size']);
        }
        this.saveToStorage();
        return {
          success: true,
          message: `Imported ${Object.keys(collectedMap).length} collected markers from GTAVIMap backup.`,
        };
      }

      return { success: false, message: 'Unrecognized backup JSON format.' };
    } catch (e: any) {
      return { success: false, message: `Invalid JSON: ${e?.message || 'Parse error'}` };
    }
  }
}
