import {
  AfterViewInit,
  Component,
  ElementRef,
  HostListener,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild,
  WritableSignal,
  computed,
  effect,
  inject,
  isDevMode,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';

import {
  CustomMarker,
  MapCategory,
  MapMarker,
  SaveProgressResult,
} from './models/gtavi-map.model';
import { I18nService, SUPPORTED_LANGUAGES } from './services/i18n.service';
import { BlipIconService } from './services/blip-icon.service';
import { MAIN_SECTIONS, MapDataService } from './services/map-data.service';
import { MAX_SAVE_BYTES, SaveParserService } from './services/save-parser.service';
import {
  MarkerBillboardItem,
  Native3DLayerHandle,
  Native3DService,
  RegionHoverWallHandle,
} from './services/native-3d.service';
import { DEFAULT_SIDEBAR_STATE, getDeviceClass, isPhone } from './config/settings-defaults';
import { JasonLuciaComponent } from './features/jason-lucia/jason-lucia.component';
import { ProgressComponent } from './features/progress/progress.component';
import { PROGRESS_CARDS } from './features/progress/progress-cards.config';
import { SaveEditComponent } from './features/save-edit/save-edit.component';
import { TrackingService } from './services/tracking.service';
import { LivePlayerService } from './services/live-player.service';
import { SaveWatchService } from './services/save-watch.service';
import { GpsService } from './services/gps.service';
import {
  GTAVI_MAP_CONFIG,
  gameWorldToLngLat,
  lngLatToGameWorld,
  worldDistanceMeters,
} from './utils/coordinates';

let pmtilesProtocolRegistered = false;

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, JasonLuciaComponent, ProgressComponent, SaveEditComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, AfterViewInit, OnDestroy {
  readonly i18n = inject(I18nService);
  readonly blipIcons = inject(BlipIconService);
  readonly mapData = inject(MapDataService);
  readonly tracking = inject(TrackingService);
  readonly livePlayer = inject(LivePlayerService);
  readonly saveWatch = inject(SaveWatchService);
  readonly gps = inject(GpsService);
  readonly gpsDebugRoads = signal<boolean>(false);
  readonly gpsDebugLogs = signal<boolean>(false);
  private readonly saveParser = inject(SaveParserService);
  private readonly native3d = inject(Native3DService);
  private readonly ngZone = inject(NgZone);

  readonly languages = SUPPORTED_LANGUAGES;
  readonly mainSections = MAIN_SECTIONS;

  @ViewChild('mapContainer', { static: true }) mapContainer!: ElementRef<HTMLDivElement>;
  @ViewChild('marker3dCanvas') marker3dCanvas?: ElementRef<HTMLCanvasElement>;
  @ViewChild('popupHost') popupHost?: ElementRef<HTMLDivElement>;
  @ViewChild('storySaveInput') storySaveInput!: ElementRef<HTMLInputElement>;
  @ViewChild('storageImportInput') storageImportInput!: ElementRef<HTMLInputElement>;

  map: maplibregl.Map | null = null;
  private markerPopup: maplibregl.Popup | null = null;
  private selectedRingMarker: maplibregl.Marker | null = null;
  private selectedRingKey: string | null = null;
  private playerMarker: maplibregl.Marker | null = null;
  private playerMarkerImg: HTMLImageElement | null = null;
  private playerMarkerPulse: HTMLSpanElement | null = null;
  private gpsStartMarker: maplibregl.Marker | null = null;
  private gpsDestMarker: maplibregl.Marker | null = null;
  private boundsTransformMarkers: maplibregl.Marker[] = [];
  private native3dLayer: Native3DLayerHandle | null = null;
  private hoverWall3dLayer: RegionHoverWallHandle | null = null;
  private native3dAbort: AbortController | null = null;
  private mapResizeObserver: ResizeObserver | null = null;
  private loadedIconSet = new Set<string>();
  private loadingIcons = new Map<string, Promise<void>>();
  private iconCanvasCache = new Map<string, HTMLCanvasElement | HTMLImageElement>();
  private activeRenderMarkers: {
    marker: MapMarker;
    lng: number;
    lat: number;
    mercX: number;
    mercY: number;
    categoryLabel: string;
    collected: boolean;
  }[] = [];
  private overlayRenderKey = '';
  private overlayMarkersVersion = 0;
  private readonly markerGridCellDeg = 0.04;
  private markerSpatialGrid = new Map<number, typeof this.activeRenderMarkers>();
  private peripheryOccupancy = new Uint8Array(0);
  private last3dHitTargets: {
    marker: MapMarker;
    categoryLabel: string;
    collected: boolean;
    x: number;
    y: number;
    r: number;
  }[] = [];
  private is3dOverlayVisible = false;
  private customDomMarkers = new Map<string, maplibregl.Marker>();
  private lastMouseUpdate = 0;
  private lastSpiderfyActive = false;
  private hoveredRegionId: string | number | null = null;
  private readonly regionLabelSizes = new Map<string, { w: number; h: number }>();
  private initDataPromise: Promise<void> | null = null;

  readonly mapLoaded = signal<boolean>(false);
  readonly loadingData = signal<boolean>(true);
  readonly initialSplashVisible = signal<boolean>(true);
  readonly initialSplashFading = signal<boolean>(false);
  readonly sidebarIconUrls = signal<Record<string, string>>({});
  readonly loading3D = signal<boolean>(false);
  readonly error3D = signal<string | null>(null);

  // Temporary Region Bounds Alignment Debug Controls (local dev only)
  readonly isLocalDev = isDevMode();
  readonly showBoundsDebugPanel = signal<boolean>(false);
  readonly boundsDebugShowAll = signal<boolean>(false);
  readonly boundsDebugTargetId = signal<number | null>(null);
  readonly boundsDebugSearch = signal<string>('');
  readonly boundsOffsetLng = signal<number>(0);
  readonly boundsOffsetLat = signal<number>(0);
  readonly boundsScaleLng = signal<number>(1);
  readonly boundsScaleLat = signal<number>(1);
  readonly boundsRotateDeg = signal<number>(0);
  private readonly perRegionTransforms = new Map<
    number,
    { ox: number; oy: number; sx: number; sy: number; rot: number }
  >();
  private readonly perRegionDebugColors = new Map<number, string>();
  private debugColorCounter = 0;

  readonly boundsDebugRegions = computed(() => {
    const q = this.boundsDebugSearch().trim().toLowerCase();
    const feats = this.mapData.regionBoundaries().features;
    return feats
      .map((f) => ({
        id: Number(f.properties?.['id']),
        title: String(f.properties?.['title'] || f.properties?.['id'] || ''),
        level: Number(f.properties?.['level'] ?? 2),
        centerX: Number(f.properties?.['centerX'] ?? -0.68),
        centerY: Number(f.properties?.['centerY'] ?? 0.72),
      }))
      .filter((r) => Number.isFinite(r.id) && (!q || r.title.toLowerCase().includes(q)))
      .sort((a, b) => a.level - b.level || a.title.localeCompare(b.title));
  });

  // Temporary 3D Map Alignment Debug Controls
  readonly mapOffsetLng = signal<number>(0);
  readonly mapOffsetLat = signal<number>(0);
  readonly mapScaleLng = signal<number>(1);
  readonly mapScaleLat = signal<number>(1);

  // Sidebars & Popovers
  readonly activePauseTab = signal<'map' | 'jason-lucia' | 'progress' | 'save-edit'>('map');
  readonly leftSidebarOpen = signal<boolean>(getDeviceClass() !== 'mobile');
  readonly activeLeftTab = signal<
    'all' | 'activities' | 'search' | 'vehicles' | 'robberies' | 'style' | 'food' | 'wildlife' | 'mod' | 'settings' | 'about'
  >('all');
  readonly rightSidebarOpen = signal<boolean>(false);
  readonly rightTab = signal<'progress' | 'markers' | 'presets' | 'tools'>('progress');
  readonly layersMenuOpen = signal<boolean>(false);

  readonly leftNavTabs: {
    id: 'all' | 'activities' | 'search' | 'vehicles' | 'robberies' | 'style' | 'food' | 'wildlife' | 'mod' | 'settings' | 'about';
    label: string;
  }[] = [
    { id: 'all', label: 'All Categories' },
    { id: 'activities', label: 'Activities' },
    { id: 'search', label: 'Search & Collections' },
    { id: 'vehicles', label: 'Vehicles' },
    { id: 'robberies', label: 'Robberies' },
    { id: 'style', label: 'Shops & Style' },
    { id: 'food', label: 'Food & Drink' },
    { id: 'wildlife', label: 'Wildlife' },
    { id: 'mod', label: 'Live Mod' },
    { id: 'settings', label: 'Settings' },
    { id: 'about', label: 'About' },
  ];

  readonly activeLeftTabTitle = computed(() => {
    const titles: Record<string, string> = {
      all: 'MAP FILTERS',
      activities: 'ACTIVITIES',
      search: 'COLLECTIONS',
      vehicles: 'VEHICLES',
      robberies: 'ROBBERIES',
      style: 'SHOPS & STYLE',
      food: 'FOOD & DRINK',
      wildlife: 'WILDLIFE',
      mod: 'LIVE MOD',
      settings: 'SETTINGS',
      about: 'ABOUT',
    };
    return titles[this.activeLeftTab()] || 'MAP FILTERS';
  });

  selectLeftTab(
    tab: 'all' | 'activities' | 'search' | 'vehicles' | 'robberies' | 'style' | 'food' | 'wildlife' | 'mod' | 'settings' | 'about'
  ): void {
    if (this.leftSidebarOpen() && this.activeLeftTab() === tab) {
      this.leftSidebarOpen.set(false);
    } else {
      this.activeLeftTab.set(tab);
      this.leftSidebarOpen.set(true);
    }
  }

  isSectionInLeftTab(secKey: string): boolean {
    const tab = this.activeLeftTab();
    if (tab === 'all') return true;
    if (tab === 'activities') return secKey === 'activities';
    if (tab === 'search') return secKey === 'collections' || secKey === 'easter-eggs';
    if (tab === 'vehicles') return secKey === 'locations';
    if (tab === 'robberies') return secKey === 'robberies';
    if (tab === 'style' || tab === 'food') return secKey === 'locations';
    if (tab === 'wildlife') return false;
    return true;
  }

  showLocationsSubgroup(group: 'poi' | 'transport' | 'shops' | 'style' | 'food'): boolean {
    const tab = this.activeLeftTab();
    if (tab === 'all') return true;
    if (tab === 'vehicles') return group === 'transport';
    if (tab === 'style') return group === 'poi' || group === 'shops' || group === 'style';
    if (tab === 'food') return group === 'food';
    return false;
  }

  showVehiclesSection(): boolean {
    const tab = this.activeLeftTab();
    return tab === 'all' || tab === 'vehicles';
  }

  showWildlifeSection(): boolean {
    const tab = this.activeLeftTab();
    return tab === 'all' || tab === 'wildlife';
  }

  // Accordion states
  readonly expandedSections = signal<{ [key: string]: boolean }>({
    ...DEFAULT_SIDEBAR_STATE.expandedSections,
  });
  readonly expandedWildlifeGroups = signal<{ [key: string]: boolean }>({
    ...DEFAULT_SIDEBAR_STATE.expandedWildlifeGroups,
  });
  readonly poiExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['poi']);
  readonly transportExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['transport']);
  readonly shopsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['shops']);
  readonly styleExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['style']);
  readonly foodDrinkExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['foodDrink']);
  readonly robberyTargetsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['robberyTargets']);
  readonly gangsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['gangs']);
  readonly dropoffsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['dropoffs']);
  readonly wainkExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['waink']);
  readonly explorationExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['exploration']);
  readonly cardsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['cards']);
  readonly missionsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['missions']);
  readonly sportsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['sports']);
  readonly sideActivitiesExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['sideActivities']);
  readonly stuntsExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['stunts']);
  readonly racingExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['racing']);
  readonly randomEncountersExpanded = signal<boolean>(DEFAULT_SIDEBAR_STATE.expandedSubsections['randomEncounters']);
  readonly expandedVehicleTypes = signal<{ [groupKey: string]: boolean }>({
    ...DEFAULT_SIDEBAR_STATE.expandedVehicleTypes,
  });
  private sidebarStateHydrated = false;
  private readonly subsectionSignals: Record<string, WritableSignal<boolean>> = {
    poi: this.poiExpanded,
    transport: this.transportExpanded,
    shops: this.shopsExpanded,
    style: this.styleExpanded,
    foodDrink: this.foodDrinkExpanded,
    robberyTargets: this.robberyTargetsExpanded,
    gangs: this.gangsExpanded,
    dropoffs: this.dropoffsExpanded,
    waink: this.wainkExpanded,
    exploration: this.explorationExpanded,
    cards: this.cardsExpanded,
    missions: this.missionsExpanded,
    sports: this.sportsExpanded,
    sideActivities: this.sideActivitiesExpanded,
    stunts: this.stuntsExpanded,
    racing: this.racingExpanded,
    randomEncounters: this.randomEncountersExpanded,
  };
  readonly currentTimeLabel = signal<string>(this.formatPauseTime());
  private clockTimer: ReturnType<typeof setInterval> | null = null;

  private formatPauseTime(): string {
    const d = new Date();
    let h = d.getHours();
    const m = d.getMinutes().toString().padStart(2, '0');
    if (this.tracking.timeFormat24h()) {
      return `${h.toString().padStart(2, '0')}:${m}`;
    }
    const ampm = h >= 12 ? 'pm' : 'am';
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  }
  readonly vehicleSearch = signal<string>('');
  readonly wildlifeSearch = signal<string>('');
  readonly selectedWildlifeKey = signal<string | null>(null);
  readonly wildlifeCount = signal<number>(0);
  private selectedWildlifeCoords: [number, number][] = [];

  readonly filteredWildlifeGroups = computed(() => {
    const q = this.wildlifeSearch().trim().toLowerCase();
    const groups = this.mapData.wildlifeGroups();
    if (!q) return groups;

    return groups
      .map((wg) => {
        if (wg.sets && wg.sets.length > 0) {
          const sets = wg.sets
            .map((s) => {
              const setMatch =
                s.badge.toLowerCase().includes(q) || s.title.toLowerCase().includes(q);
              if (setMatch) return s;
              const species = s.species.filter((sp) => sp.label.toLowerCase().includes(q));
              return species.length > 0 ? { ...s, species } : null;
            })
            .filter((s): s is NonNullable<typeof s> => s !== null);
          if (sets.length === 0) return null;
          const species = sets.flatMap((s) => s.species);
          return { ...wg, sets, species };
        }

        if (wg.label.toLowerCase().includes(q)) return wg;
        const species = wg.species.filter((sp) => sp.label.toLowerCase().includes(q));
        return species.length > 0 ? { ...wg, species } : null;
      })
      .filter((wg): wg is NonNullable<typeof wg> => wg !== null);
  });

  // Selected Marker / Hover
  readonly selectedMarker = signal<MapMarker | null>(null);
  readonly hoveredMarker = signal<{ title: string; category: string; collected: boolean } | null>(null);
  readonly tooltipPos = signal<{ x: number; y: number }>({ x: 0, y: 0 });
  readonly copiedLink = signal<boolean>(false);

  // Context Menu
  readonly contextMenuPos = signal<{ x: number; y: number; lng: number; lat: number } | null>(null);

  // Modals
  readonly aboutOpen = signal<boolean>(false);
  readonly quickJumpOpen = signal<boolean>(false);
  readonly quickJumpQuery = signal<string>('');
  readonly checklistOpen = signal<boolean>(false);
  readonly checklistCategory = signal<string>('all');
  readonly checklistStatus = signal<'all' | 'uncollected' | 'collected'>('all');
  readonly checklistSearch = signal<string>('');
  readonly lightboxUrl = signal<string | null>(null);
  readonly lightboxCaption = signal<string>('');
  readonly statusToast = signal<{ text: string; isError: boolean } | null>(null);

  // Confirm Dialogs
  readonly confirmDialog = signal<'reset-progress' | 'clear-markers' | 'import-storage' | null>(null);
  private pendingImportJson: string | null = null;

  // Custom Marker Editor
  readonly markerEditorOpen = signal<boolean>(false);
  readonly editingMarkerKey = signal<string | null>(null);
  readonly markerFormTitle = signal<string>('');
  readonly markerFormDesc = signal<string>('');
  readonly markerFormIcon = signal<string>('radar_poi');
  readonly markerFormBg = signal<string>('circle');
  readonly markerFormColor = signal<string>('#ff4fa3');
  readonly markerFormScale = signal<number>(0.45);
  readonly markerFormLng = signal<number>(GTAVI_MAP_CONFIG.center[0]);
  readonly markerFormLat = signal<number>(GTAVI_MAP_CONFIG.center[1]);

  // PS5 Save Import Dialog
  readonly saveDragOver = signal<boolean>(false);
  readonly saveDialogOpen = signal<boolean>(false);
  readonly saveFileName = signal<string>('');
  readonly saveAddedCount = signal<number>(0);
  readonly saveRemovedCount = signal<number>(0);
  readonly saveSummaryRows = signal<{ label: string; value: string }[]>([]);
  private pendingSaveResult: SaveProgressResult | null = null;

  // Profile / Preset inputs
  readonly newProfileName = signal<string>('');
  readonly newPresetTitle = signal<string>('');

  // Coordinates & Tools
  readonly cursorLng = signal<number>(GTAVI_MAP_CONFIG.center[0]);
  readonly cursorLat = signal<number>(GTAVI_MAP_CONFIG.center[1]);
  readonly cameraPitch = signal<number>(0);
  readonly cameraBearing = signal<number>(0);
  readonly cursorWorldX = computed<number>(() =>
    Math.round(lngLatToGameWorld(this.cursorLng(), this.cursorLat())[0])
  );
  readonly cursorWorldY = computed<number>(() =>
    Math.round(lngLatToGameWorld(this.cursorLng(), this.cursorLat())[1])
  );
  readonly distancePoints = signal<[number, number][]>([]);
  readonly radiusCenter = signal<[number, number] | null>(null);
  readonly radiusMeters = signal<number[]>([100, 250, 500]);
  readonly newRadiusInput = signal<number | null>(1000);
  private distanceHandleMarkers: maplibregl.Marker[] = [];
  private radiusHandleMarker: maplibregl.Marker | null = null;
  readonly totalDistanceMeters = computed<number>(() => {
    const pts = this.distancePoints();
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += worldDistanceMeters(pts[i - 1], pts[i]);
    }
    return Math.round(total);
  });

  undoLastDistancePoint(): void {
    this.distancePoints.update((pts) => pts.slice(0, -1));
  }

  clearDistanceTool(): void {
    this.distancePoints.set([]);
    if (this.tracking.activeTool() === 'distance') {
      this.tracking.activeTool.set('none');
    }
  }

  addRadiusRing(): void {
    const val = Number(this.newRadiusInput());
    if (!Number.isFinite(val) || val <= 0) return;
    const rounded = Math.round(val);
    this.radiusMeters.update((list) =>
      list.includes(rounded) ? list : [...list, rounded].sort((a, b) => a - b)
    );
  }

  removeRadiusRing(meters: number): void {
    this.radiusMeters.update((list) => list.filter((m) => m !== meters));
  }

  clearRadiusTool(): void {
    this.radiusCenter.set(null);
    if (this.tracking.activeTool() === 'radius') {
      this.tracking.activeTool.set('none');
    }
  }

  // Search results (live sidebar search)
  readonly searchResults = computed<MapMarker[]>(() => {
    const q = this.tracking.searchQuery().trim().toLowerCase();
    if (!q) return [];
    const all = this.mapData.allMarkers();
    const out: MapMarker[] = [];
    for (const m of all) {
      if (m.title.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)) {
        out.push(m);
        if (out.length >= 60) break;
      }
    }
    return out;
  });

  readonly quickJumpResults = computed<MapMarker[]>(() => {
    const q = this.quickJumpQuery().trim().toLowerCase();
    const all = this.mapData.allMarkers();
    if (!q) return all.slice(0, 30);
    const out: MapMarker[] = [];
    for (const m of all) {
      if (m.title.toLowerCase().includes(q) || m.categoryKey.toLowerCase().includes(q)) {
        out.push(m);
        if (out.length >= 40) break;
      }
    }
    return out;
  });

  readonly totalCollectibles = computed<number>(() => {
    return this.mapData.allMarkers().filter((m) => m.collectible).length;
  });

  readonly completionPercent = computed<number>(() => {
    const total = this.totalCollectibles();
    if (!total) return 0;
    return Math.min(100, Math.round((this.tracking.collectedCount() / total) * 1000) / 10);
  });

  readonly pizzaChartBackground = computed<string>(() => {
    const pct = this.completionPercent();
    return `conic-gradient(#f4a6ce 0% ${pct}%, rgba(255, 255, 255, 0.1) ${pct}% 100%)`;
  });

  readonly categoryProgressList = computed<
    { key: string; label: string; icon: string; done: number; total: number; pct: number }[]
  >(() => {
    const col = this.tracking.collectedMarkersMap();
    return this.mapData
      .categories()
      .filter((c) => c.collectible && c.markers.length > 0)
      .map((c) => {
        const total = c.collectionSize || c.markers.length;
        const done = Math.min(c.markers.filter((m) => !!col[m.key]).length, total);
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
        return { key: c.key, label: c.label, icon: c.icon, done, total, pct };
      })
      .sort((a, b) => b.done - a.done || a.label.localeCompare(b.label));
  });

  readonly vehicleTypeGroups = computed<
    { groupKey: string; label: string; categories: MapCategory[]; totalMarkers: number }[]
  >(() => {
    const q = this.vehicleSearch().trim().toLowerCase();
    const byGroup = new Map<string, MapCategory[]>();
    for (const c of this.categoriesForSection('vehicles')) {
      if (q && !c.label.toLowerCase().includes(q) && !c.groupKey.toLowerCase().includes(q)) {
        continue;
      }
      const arr = byGroup.get(c.groupKey) ?? [];
      arr.push(c);
      byGroup.set(c.groupKey, arr);
    }
    return [...byGroup.entries()]
      .map(([groupKey, categories]) => ({
        groupKey,
        label: this.i18n.t(`base.${groupKey}.name`, undefined, groupKey.replace(/^native_vehicle_/, '').replace(/_/g, ' ')),
        categories: categories.sort((a, b) => a.label.localeCompare(b.label)),
        totalMarkers: categories.reduce((s, c) => s + c.markers.length, 0),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  });

  readonly checklistItems = computed<MapMarker[]>(() => {
    const cat = this.checklistCategory();
    const status = this.checklistStatus();
    const q = this.checklistSearch().trim().toLowerCase();
    const collected = this.tracking.collectedMarkersMap();

    return this.mapData
      .allMarkers()
      .filter((m) => {
        if (cat !== 'all' && m.categoryKey !== cat) return false;
        const isDone = !!collected[m.key];
        if (status === 'collected' && !isDone) return false;
        if (status === 'uncollected' && isDone) return false;
        if (q && !m.title.toLowerCase().includes(q) && !m.description.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .slice(0, 300);
  });

  constructor() {
    effect(() => {
      if (!this.mapLoaded()) return;
      void this.syncMarkersToMap();
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      void this.syncRegionLabelsToMap();
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      this.syncCustomMarkersToMap();
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      this.syncToolsToMap();
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      this.syncPlayerMarkerToMap();
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      this.tracking.is3DMode();
      this.syncGpsToMap();
    });

    effect(() => {
      const evt = this.saveWatch.lastAutoUpdate();
      if (!evt) return;
      const changes = evt.added + evt.removed;
      const suffix = changes > 0 ? ` (+${evt.added} / -${evt.removed})` : '';
      this.showToast(`Save auto-updated: ${evt.displayName}${suffix}`, false);
    });

    effect(() => {
      const err = this.saveWatch.lastError();
      if (!err) return;
      this.showToast(err, true);
    });

    effect(() => {
      if (!this.mapLoaded()) return;
      this.gpsDebugRoads();
      this.tracking.is3DMode();
      this.syncGpsDebugRoads();
    });

    effect(() => {
      const m = this.selectedMarker();
      const sizeMult = this.tracking.markerSize();
      if (!this.mapLoaded() || !this.map) return;
      this.syncAnchoredPopup(m);
      this.syncSelectedRing(m, sizeMult);
    });

    effect(() => {
      const sections = this.expandedSections();
      const wildlife = this.expandedWildlifeGroups();
      const vehicles = this.expandedVehicleTypes();
      const subsections: { [key: string]: boolean } = {};
      for (const [key, sig] of Object.entries(this.subsectionSignals)) {
        subsections[key] = sig();
      }
      if (!this.sidebarStateHydrated) return;
      this.tracking.saveExpandedState(sections, subsections, wildlife, vehicles);
    });

    effect(() => {
      this.tracking.foveatedEffect();
      this.tracking.foveatedShape();
      this.tracking.foveatedSize();
      if (!this.mapLoaded()) return;
      this.overlayRenderKey = '';
      this.render3dMarkerOverlay();
    });
  }

  private syncAnchoredPopup(m: MapMarker | null): void {
    if (!this.map) return;
    if (!m) {
      this.markerPopup?.remove();
      return;
    }
    const hostEl = this.popupHost?.nativeElement;
    if (!hostEl) return;

    if (!this.markerPopup) {
      this.markerPopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        maxWidth: '340px',
        offset: 14,
      });
    }
    this.markerPopup.setLngLat([m.lng, m.lat]).setDOMContent(hostEl).addTo(this.map);
  }

  private syncSelectedRing(m: MapMarker | null, sizeMult: number): void {
    if (!this.map) return;
    if (!m) {
      this.selectedRingMarker?.remove();
      this.selectedRingMarker = null;
      this.selectedRingKey = null;
      return;
    }

    const scale = +(1.1 * Math.max(0.7, sizeMult)).toFixed(3);
    const isNewSelection = this.selectedRingKey !== m.key || !this.selectedRingMarker;

    if (isNewSelection) {
      this.selectedRingMarker?.remove();
      const el = document.createElement('div');
      el.className = 'gtab-ring';
      el.innerHTML =
        `<div class="gtab-ring-s" style="transform:scale(${scale})">` +
        `<svg class="gtab-ring-svg" viewBox="0 0 44 44" width="44" height="44" aria-hidden="true">` +
        `<g transform="rotate(-45 22 22)">` +
        `<circle cx="22" cy="22" r="18" fill="none" stroke="#14161c" stroke-width="5" stroke-dasharray="0 3.20 21.87 3.20" stroke-opacity=".8"></circle>` +
        `<circle cx="22" cy="22" r="18" fill="none" stroke="#e4e5ea" stroke-width="3" stroke-dasharray="0 4.00 20.27 4.00"></circle>` +
        `</g></svg></div>`;

      this.selectedRingMarker = new maplibregl.Marker({
        element: el,
        anchor: 'center',
      })
        .setLngLat([m.lng, m.lat])
        .addTo(this.map);
      this.selectedRingKey = m.key;
    } else if (this.selectedRingMarker) {
      this.selectedRingMarker.setLngLat([m.lng, m.lat]);
      const inner = this.selectedRingMarker.getElement().querySelector<HTMLElement>('.gtab-ring-s');
      if (inner) {
        inner.style.transform = `scale(${scale})`;
      }
    }
  }

  ngOnInit(): void {
    this.restoreSidebarExpandedState();
    this.clockTimer = setInterval(() => {
      this.currentTimeLabel.set(this.formatPauseTime());
      this.syncAutoDayNightTileset();
    }, 30000);
    this.initDataPromise = this.loadInitialData();
  }

  private async loadInitialData(): Promise<void> {
    await Promise.all([this.i18n.init('en'), this.blipIcons.init()]);
    await this.mapData.loadAll();
    this.tracking.initialize(this.mapData.categories());
    this.syncAutoDayNightTileset();
    this.currentTimeLabel.set(this.formatPauseTime());

    const savedLang = this.tracking.language();
    if (savedLang && savedLang !== 'en') {
      await this.i18n.setLanguage(savedLang);
      this.mapData.rebuildLocalizedData();
    }

    this.loadingData.set(false);
    void this.preloadSidebarIcons();
    this.checkUrlMarkerParam();
  }

  ngAfterViewInit(): void {
    this.ngZone.runOutsideAngular(() => {
      this.initMap();
    });
  }

  ngOnDestroy(): void {
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
    for (const m of this.distanceHandleMarkers) m.remove();
    this.distanceHandleMarkers = [];
    this.clearBoundsTransformHandles();
    this.selectedRingMarker?.remove();
    this.selectedRingMarker = null;
    this.playerMarker?.remove();
    this.playerMarker = null;
    this.playerMarkerImg = null;
    this.playerMarkerPulse = null;
    this.gpsStartMarker?.remove();
    this.gpsStartMarker = null;
    this.gpsDestMarker?.remove();
    this.gpsDestMarker = null;
    this.radiusHandleMarker?.remove();
    this.radiusHandleMarker = null;
    this.native3dAbort?.abort();
    this.mapResizeObserver?.disconnect();
    this.mapResizeObserver = null;
    this.native3dLayer?.dispose();
    this.hoverWall3dLayer?.dispose();
    this.map?.remove();
  }

  private restoreSidebarExpandedState(): void {
    const savedSections = this.tracking.expandedSections();
    if (savedSections) {
      this.expandedSections.update((cur) => ({ ...cur, ...savedSections }));
    }
    const savedSubsections = this.tracking.expandedSubsections();
    if (savedSubsections) {
      for (const [key, sig] of Object.entries(this.subsectionSignals)) {
        if (typeof savedSubsections[key] === 'boolean') {
          sig.set(savedSubsections[key]);
        }
      }
    }
    const savedWildlife = this.tracking.expandedWildlifeGroups();
    if (savedWildlife) {
      this.expandedWildlifeGroups.update((cur) => ({ ...cur, ...savedWildlife }));
    }
    const savedVehicles = this.tracking.expandedVehicleTypes();
    if (savedVehicles) {
      this.expandedVehicleTypes.update((cur) => ({ ...cur, ...savedVehicles }));
    }
    this.sidebarStateHydrated = true;
  }

  private checkUrlMarkerParam(): void {
    const params = new URLSearchParams(window.location.search);
    const key = params.get('marker');
    if (!key) return;
    const found = this.mapData.allMarkers().find((m) => m.key === key);
    if (found) {
      this.selectedMarker.set(found);
      if (this.map) {
        this.map.flyTo({ center: [found.lng, found.lat], zoom: 16 });
      }
    }
  }

  private initMap(): void {
    maplibregl.setWorkerUrl('assets/maplibre-gl-worker.js');
    if (!pmtilesProtocolRegistered) {
      if (typeof Worker !== 'undefined') {
        const poolSize = Math.min(4, Math.max(2, navigator.hardwareConcurrency || 3));
        const workers = Array.from({ length: poolSize }, () => ({
          worker: new Worker(new URL('./workers/pmtiles.worker', import.meta.url), {
            type: 'module',
          }),
          inFlight: 0,
        }));
        let nextWorkerIdx = 0;
        let reqId = 1;
        const pending = new Map<
          number,
          {
            resolve: (val: any) => void;
            reject: (err: any) => void;
            slot: { worker: Worker; inFlight: number };
            abortSignal: AbortSignal;
            onAbort: () => void;
          }
        >();

        for (const slot of workers) {
          slot.worker.onmessage = (ev: MessageEvent) => {
            const { id, result, error } = ev.data;
            const entry = pending.get(id);
            if (!entry) return;
            pending.delete(id);
            entry.slot.inFlight = Math.max(0, entry.slot.inFlight - 1);
            entry.abortSignal.removeEventListener('abort', entry.onAbort);
            if (error) entry.reject(new Error(error));
            else entry.resolve(result);
          };
        }

        const pickWorker = () => {
          let best = workers[nextWorkerIdx % workers.length];
          for (let i = 1; i < workers.length; i++) {
            const candidate = workers[(nextWorkerIdx + i) % workers.length];
            if (candidate.inFlight < best.inFlight) {
              best = candidate;
            }
          }
          nextWorkerIdx = (nextWorkerIdx + 1) % workers.length;
          return best;
        };

        maplibregl.addProtocol('pmtiles', (params, abortController) => {
          if (abortController.signal.aborted) {
            return Promise.reject(new DOMException('Aborted', 'AbortError'));
          }
          return new Promise((resolve, reject) => {
            const id = reqId++;
            const slot = pickWorker();
            slot.inFlight++;
            const onAbort = () => {
              const entry = pending.get(id);
              if (!entry) return;
              pending.delete(id);
              entry.slot.inFlight = Math.max(0, entry.slot.inFlight - 1);
              entry.slot.worker.postMessage({ id, abort: true });
              entry.reject(new DOMException('Aborted', 'AbortError'));
            };
            pending.set(id, {
              resolve,
              reject,
              slot,
              abortSignal: abortController.signal,
              onAbort,
            });
            abortController.signal.addEventListener('abort', onAbort, { once: true });
            slot.worker.postMessage({ id, params: { url: params.url, type: params.type } });
          });
        });
      } else {
        const protocol = new Protocol();
        maplibregl.addProtocol('pmtiles', protocol.tile);
      }
      pmtilesProtocolRegistered = true;
    }

    const tileset = this.tracking.autoDayNight()
      ? this.getAutoTilesetForTime()
      : this.tracking.selectedTileset();
    if (this.tracking.selectedTileset() !== tileset) {
      this.tracking.selectedTileset.set(tileset);
    }
    const bg =
      tileset === 'night' ? GTAVI_MAP_CONFIG.nightBackground : GTAVI_MAP_CONFIG.dayBackground;
    const pmtilesUrl =
      tileset === 'night'
        ? `pmtiles://${new URL('assets/tiles/night_v3.pmtiles', document.baseURI).href}`
        : `pmtiles://${new URL('assets/tiles/day_v3.pmtiles', document.baseURI).href}`;

    this.map = new maplibregl.Map({
      container: this.mapContainer.nativeElement,
      style: {
        version: 8,
        sources: {
          'gtavi-tiles': {
            type: 'raster',
            url: pmtilesUrl,
            tileSize: GTAVI_MAP_CONFIG.tileSize,
            minzoom: GTAVI_MAP_CONFIG.minZoom,
            maxzoom: GTAVI_MAP_CONFIG.tileMaxZoom,
            bounds: GTAVI_MAP_CONFIG.bounds,
          },
        },
        layers: [
          {
            id: 'background',
            type: 'background',
            paint: { 'background-color': bg },
          },
          {
            id: 'tiles-layer',
            type: 'raster',
            source: 'gtavi-tiles',
            layout: {
              visibility: this.tracking.is3DMode() ? 'none' : 'visible',
            },
            paint: {
              'raster-fade-duration': 150,
            },
          },
        ],
      },
      center: this.tracking.mapCenter() ?? GTAVI_MAP_CONFIG.center,
      zoom: this.tracking.mapZoom() ?? GTAVI_MAP_CONFIG.zoom,
      pitch: this.tracking.is3DMode() ? (this.tracking.mapPitch() ?? 50) : 0,
      bearing: this.tracking.mapBearing() ?? 0,
      minZoom: GTAVI_MAP_CONFIG.minZoom,
      maxZoom: GTAVI_MAP_CONFIG.maxZoom,
      // iPhone закриває сторінку, якщо карта забирає забагато пам'яті.
      maxTileCacheSize: isPhone() ? 48 : 512,
      ...(isPhone() ? { pixelRatio: Math.min(window.devicePixelRatio || 1, 2) } : {}),
      fadeDuration: 150,
      refreshExpiredTiles: false,
      renderWorldCopies: false,
      boxZoom: false,
      dragRotate: false,
      attributionControl: false,
    });

    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    if (typeof ResizeObserver !== 'undefined') {
      this.mapResizeObserver?.disconnect();
      this.mapResizeObserver = new ResizeObserver(() => {
        this.map?.resize();
      });
      this.mapResizeObserver.observe(this.mapContainer.nativeElement);
    }
    requestAnimationFrame(() => this.map?.resize());

    this.map.on('load', async () => {
      if (!this.map) return;
      this.map.resize();
      this.setupMapLayers();
      this.ngZone.run(() => {
        this.mapLoaded.set(true);
      });

      // Wait for datasets + blip atlas AND initial 3D geometry in parallel
      await Promise.all([
        this.initDataPromise ?? Promise.resolve(),
        this.tracking.is3DMode() ? this.apply3DMode(true, false) : Promise.resolve(),
      ]);

      // Await all active marker icons & region labels before dismissing the splash screen
      await Promise.all([
        this.syncMarkersToMap(true),
        this.syncRegionLabelsToMap(),
      ]);
      this.syncCustomMarkersToMap();
      this.render3dMarkerOverlay();
      this.map.triggerRepaint();

      this.ngZone.run(() => {
        this.initialSplashFading.set(true);
      });
      setTimeout(() => {
        this.ngZone.run(() => {
          this.initialSplashVisible.set(false);
        });
      }, 450);

      const sel = this.selectedMarker();
      if (sel) {
        this.map.flyTo({ center: [sel.lng, sel.lat], zoom: 16 });
      }
    });

    this.map.on('render', () => {
      this.render3dMarkerOverlay();
      this.syncPlayerMarker3dHeight();
      this.syncGpsMarker3dHeights();
    });

    this.map.on('moveend', () => {
      this.syncGpsDebugRoads();
    });

    this.map.on('rotate', () => {
      this.syncPlayerMarkerRotation();
    });

    this.map.on('mousemove', (e) => {
      if (e.originalEvent.buttons !== 0 || this.map?.isMoving()) return;
      const now = performance.now();
      if (now - this.lastMouseUpdate < 50) return;
      this.lastMouseUpdate = now;

      const useOverlay = this.shouldUseMarkerOverlay();
      const hit3d = useOverlay ? this.hitTest3dMarker(e.point.x, e.point.y) : null;
      if (useOverlay && this.map) {
        this.map.getCanvas().style.cursor = hit3d ? 'pointer' : '';
      }

      const prevHover = this.hoveredMarker();
      const hoverChanged = useOverlay && (!!hit3d !== !!prevHover || (hit3d && prevHover && hit3d.marker.title !== prevHover.title));
      const hasHover = useOverlay ? !!hit3d : !!prevHover;
      const lngChanged = Math.abs(e.lngLat.lng - this.cursorLng()) > 1e-5;
      const latChanged = Math.abs(e.lngLat.lat - this.cursorLat()) > 1e-5;
      if (!hasHover && !hoverChanged && !lngChanged && !latChanged) return;

      this.ngZone.run(() => {
        if (lngChanged) this.cursorLng.set(e.lngLat.lng);
        if (latChanged) this.cursorLat.set(e.lngLat.lat);
        if (useOverlay) {
          if (hit3d) {
            this.hoveredMarker.set({
              title: hit3d.marker.title,
              category: hit3d.categoryLabel,
              collected: hit3d.collected,
            });
            this.tooltipPos.set({ x: e.point.x + 14, y: e.point.y + 14 });
          } else if (prevHover) {
            this.hoveredMarker.set(null);
          }
        } else if (hasHover) {
          this.tooltipPos.set({ x: e.point.x + 14, y: e.point.y + 14 });
        }
      });
    });

    this.map.on('click', (e) => {
      const tool = this.tracking.activeTool();
      const hasOpenOverlay = this.contextMenuPos() !== null || this.layersMenuOpen();
      const useOverlay = this.shouldUseMarkerOverlay();
      const hit3d =
        useOverlay && tool !== 'distance' && tool !== 'radius'
          ? this.hitTest3dMarker(e.point.x, e.point.y)
          : null;
      if (!hasOpenOverlay && tool !== 'distance' && tool !== 'radius' && !hit3d) return;

      this.ngZone.run(() => {
        if (this.contextMenuPos() !== null) this.contextMenuPos.set(null);
        if (this.layersMenuOpen()) this.layersMenuOpen.set(false);
        if (tool === 'distance') {
          this.distancePoints.update((pts) => [...pts, [e.lngLat.lng, e.lngLat.lat]]);
          return;
        }
        if (tool === 'radius') {
          this.radiusCenter.set([e.lngLat.lng, e.lngLat.lat]);
          return;
        }
        if (hit3d) {
          this.selectedMarker.set(hit3d.marker);
          this.copiedLink.set(false);
        }
      });
    });

    this.map.on('contextmenu', (e) => {
      e.preventDefault();
      this.ngZone.run(() => {
        this.contextMenuPos.set({
          x: e.point.x,
          y: e.point.y,
          lng: e.lngLat.lng,
          lat: e.lngLat.lat,
        });
      });
    });

    this.map.on('move', () => {
      if (!this.map) return;
      this.render3dMarkerOverlay();
      const p = Math.round(this.map.getPitch());
      const b = Math.round(((this.map.getBearing() % 360) + 360) % 360);
      if (p !== this.cameraPitch()) this.ngZone.run(() => this.cameraPitch.set(p));
      if (b !== this.cameraBearing()) this.ngZone.run(() => this.cameraBearing.set(b));
    });

    let saveViewTimer: ReturnType<typeof setTimeout> | null = null;
    this.map.on('moveend', () => {
      if (!this.map) return;
      if (saveViewTimer) clearTimeout(saveViewTimer);
      saveViewTimer = setTimeout(() => {
        if (!this.map) return;
        const c = this.map.getCenter();
        this.tracking.saveMapView(
          [c.lng, c.lat],
          this.map.getZoom(),
          this.map.getPitch(),
          this.map.getBearing()
        );
      }, 400);
    });

    this.map.on('zoomend', () => {
      if (!this.map || !this.tracking.spiderfyEnabled()) return;
      const isSpiderfyNow = this.map.getZoom() >= 15;
      if (isSpiderfyNow !== this.lastSpiderfyActive) {
        void this.syncMarkersToMap();
      }
    });

    this.map.on('styleimagemissing', (e) => {
      if (this.map && e.id && !e.id.startsWith('region-label-')) {
        if (!this.map.hasImage(e.id)) {
          this.map.addImage(e.id, new ImageData(1, 1), { pixelRatio: 1 });
        }
        void this.loadSingleIcon(e.id);
      }
    });
  }

  locatePlayer(): void {
    const t = this.livePlayer.telemetry();
    if (!this.map || !t) return;
    const [lng, lat] = gameWorldToLngLat(t.x, t.y);
    this.map.flyTo({
      center: [lng, lat],
      zoom: Math.max(this.map.getZoom(), 14),
      duration: 500,
    });
  }

  private syncPlayerMarkerToMap(): void {
    const enabled = this.livePlayer.liveEnabled();
    const t = this.livePlayer.telemetry();
    const stale = this.livePlayer.isStale();
    const follow = this.livePlayer.followPlayer();
    const rotateWithPlayer = this.livePlayer.rotateWithPlayer();

    if (!this.map || !enabled || !t) {
      if (this.playerMarker) {
        this.playerMarker.remove();
        this.playerMarker = null;
        this.playerMarkerImg = null;
        this.playerMarkerPulse = null;
      }
      return;
    }

    const [lng, lat] = gameWorldToLngLat(t.x, t.y);
    const iconSrc = t.locationVisible
      ? 'assets/images/hud/player-arrow-visible.svg'
      : 'assets/images/hud/player-arrow-hidden.svg';

    if (!this.playerMarker || !this.playerMarkerImg || !this.playerMarkerPulse) {
      const el = document.createElement('div');
      el.className = 'gtavi-player-marker pointer-events-none select-none';
      el.style.zIndex = '10';

      const inner = document.createElement('div');
      inner.style.position = 'relative';
      inner.style.width = '36px';
      inner.style.height = '36px';
      inner.style.display = 'flex';
      inner.style.alignItems = 'center';
      inner.style.justifyContent = 'center';
      el.appendChild(inner);

      const pulse = document.createElement('span');
      pulse.className = t.locationVisible
        ? 'gtavi-player-pulse'
        : 'gtavi-player-pulse gtavi-player-pulse--hidden';
      inner.appendChild(pulse);

      const img = document.createElement('img');
      img.src = iconSrc;
      img.alt = 'Player Location';
      img.style.width = '30px';
      img.style.height = '30px';
      img.style.position = 'relative';
      img.style.zIndex = '1';
      img.style.objectFit = 'contain';
      img.style.filter = 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.9))';
      inner.appendChild(img);

      this.playerMarkerPulse = pulse;
      this.playerMarkerImg = img;
      this.playerMarker = new maplibregl.Marker({
        element: el,
        anchor: 'center',
      })
        .setLngLat([lng, lat])
        .addTo(this.map);
    } else {
      if (!this.playerMarkerImg.src.endsWith(iconSrc)) {
        this.playerMarkerImg.src = iconSrc;
      }
      this.playerMarkerPulse.className = t.locationVisible
        ? 'gtavi-player-pulse'
        : 'gtavi-player-pulse gtavi-player-pulse--hidden';
      this.playerMarker.setLngLat([lng, lat]);
    }

    this.syncPlayerMarkerRotation();
    this.syncPlayerMarker3dHeight();
    this.playerMarkerImg.style.opacity = stale ? '0.45' : '1';
    this.playerMarkerPulse.style.display = stale ? 'none' : 'block';

    if ((follow || rotateWithPlayer) && !stale) {
      this.map.easeTo({
        ...(follow ? { center: [lng, lat] as [number, number] } : {}),
        ...(rotateWithPlayer ? { bearing: t.heading } : {}),
        duration: 150,
      });
    }
  }

  private syncPlayerMarker3dHeight(): void {
    const t = this.livePlayer.telemetry();
    if (!this.playerMarker || !this.map || !t) return;

    if (this.tracking.is3DMode() && this.native3dLayer) {
      const container = this.map.getContainer();
      const w = container.clientWidth;
      const h = container.clientHeight;
      const p0 = this.native3dLayer.projectGameWorldToScreen(t.x, t.y, 0, w, h);
      const pZ = this.native3dLayer.projectGameWorldToScreen(t.x, t.y, t.z, w, h);
      if (p0 && pZ) {
        this.playerMarker.setOffset([pZ.x - p0.x, pZ.y - p0.y]);
        return;
      }
    }
    this.playerMarker.setOffset([0, 0]);
  }

  private syncPlayerMarkerRotation(): void {
    const t = this.livePlayer.telemetry();
    if (!this.playerMarkerImg || !t || !this.map) return;
    const screenHeading = t.heading - this.map.getBearing();
    this.playerMarkerImg.style.transform = `rotate(${screenHeading}deg)`;
  }

  private setupMapLayers(): void {
    if (!this.map) return;

    // 0. Region Boundaries & Hover Highlighting (Levels 1: Counties, 2: Areas/Cities, 3: Districts/Subdistricts)
    this.map.addSource('region-boundaries-source', {
      type: 'geojson',
      data: this.getTransformedBoundaries(),
      generateId: true,
    });

    const boundaryTiers: Array<{ level: number; minzoom: number; maxzoom?: number }> = [
      { level: 1, minzoom: 8, maxzoom: 11.9 },
      { level: 2, minzoom: 10.35, maxzoom: 13.15 },
      { level: 3, minzoom: 12.35 },
    ];

    for (const tier of boundaryTiers) {
      const fillSpec: maplibregl.LayerSpecification = {
        id: `region-boundaries-fill-${tier.level}`,
        type: 'fill',
        source: 'region-boundaries-source',
        minzoom: tier.minzoom,
        ...(tier.maxzoom !== undefined ? { maxzoom: tier.maxzoom } : {}),
        filter: ['==', ['get', 'level'], tier.level],
        paint: {
          'fill-color': '#000000',
          'fill-opacity': 0,
        },
      };
      const lineSpec: maplibregl.LayerSpecification = {
        id: `region-boundaries-line-${tier.level}`,
        type: 'line',
        source: 'region-boundaries-source',
        minzoom: tier.minzoom,
        ...(tier.maxzoom !== undefined ? { maxzoom: tier.maxzoom } : {}),
        filter: ['==', ['get', 'level'], tier.level],
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 2,
          'line-opacity': [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            ['coalesce', ['feature-state', 'hoverOpacity'], 0.9],
            0,
          ],
        },
      };
      this.map.addLayer(fillSpec);
      this.map.addLayer(lineSpec);
    }

    if (!this.hoverWall3dLayer) {
      this.hoverWall3dLayer = this.native3d.createHoverWallLayer((lngLat, alt) =>
        maplibregl.MercatorCoordinate.fromLngLat(lngLat, alt)
      );
    }
    this.hoverWall3dLayer.setEnabled(this.tracking.is3DMode());
    if (!this.map.getLayer(this.hoverWall3dLayer.id)) {
      this.map.addLayer(this.hoverWall3dLayer);
    }

    const regionFillLayers = [
      'region-boundaries-fill-3',
      'region-boundaries-fill-2',
      'region-boundaries-fill-1',
    ];

    let hoverRegionTouchTimer: ReturnType<typeof setTimeout> | null = null;
    let hoverRegionFadeRaf: number | null = null;
    const clearRegionTimer = () => {
      if (hoverRegionTouchTimer) {
        clearTimeout(hoverRegionTouchTimer);
        hoverRegionTouchTimer = null;
      }
      if (hoverRegionFadeRaf !== null) {
        cancelAnimationFrame(hoverRegionFadeRaf);
        hoverRegionFadeRaf = null;
      }
      this.hoverWall3dLayer?.setOpacity(1);
      if (this.map && this.hoveredRegionId !== null) {
        this.map.setFeatureState(
          { source: 'region-boundaries-source', id: this.hoveredRegionId },
          { hoverOpacity: 0.9 }
        );
      }
    };

    const clearHoveredRegion = () => {
      clearRegionTimer();
      if (!this.map || this.hoveredRegionId === null) return;
      this.map.setFeatureState(
        { source: 'region-boundaries-source', id: this.hoveredRegionId },
        { hover: false, hoverOpacity: 0.9 }
      );
      this.hoveredRegionId = null;
      this.hoverWall3dLayer?.setGeometry(null);
    };

    const scheduleRegionClear = () => {
      clearRegionTimer();
      if (!this.tracking.regionBoundsTimeout() || this.hoveredRegionId === null) return;
      hoverRegionTouchTimer = setTimeout(() => {
        hoverRegionTouchTimer = null;
        if (!this.tracking.regionBoundsTimeout()) return;
        const fadeDurationMs = 600;
        const start = performance.now();
        const step = (now: number) => {
          if (!this.map || this.hoveredRegionId === null || !this.tracking.regionBoundsTimeout()) {
            hoverRegionFadeRaf = null;
            return;
          }
          const t = Math.min(1, (now - start) / fadeDurationMs);
          const alpha = 1 - t;
          this.hoverWall3dLayer?.setOpacity(alpha);
          this.map.setFeatureState(
            { source: 'region-boundaries-source', id: this.hoveredRegionId },
            { hoverOpacity: 0.9 * alpha }
          );
          if (t < 1) {
            hoverRegionFadeRaf = requestAnimationFrame(step);
          } else {
            hoverRegionFadeRaf = null;
            clearHoveredRegion();
          }
        };
        hoverRegionFadeRaf = requestAnimationFrame(step);
      }, 2400);
    };

    const updateHoveredRegionAtPoint = (point: maplibregl.PointLike) => {
      if (!this.map) return;
      const activeLayers = regionFillLayers.filter((id) => this.map!.getLayer(id));
      if (activeLayers.length === 0) {
        clearHoveredRegion();
        return;
      }
      const hits = this.map.queryRenderedFeatures(point, { layers: activeLayers });
      // Pick the most specific visible region under the pointer (Level 3 > Level 2 > Level 1)
      let bestHit: maplibregl.MapGeoJSONFeature | undefined;
      for (const layerId of regionFillLayers) {
        bestHit = hits.find((f) => f.layer?.id === layerId && f.id !== undefined);
        if (bestHit) break;
      }
      const nextId = bestHit?.id ?? null;
      if (nextId === this.hoveredRegionId) return;
      clearHoveredRegion();
      if (nextId !== null && bestHit) {
        this.hoveredRegionId = nextId;
        this.map.setFeatureState(
          { source: 'region-boundaries-source', id: nextId },
          { hover: true }
        );
        if (this.tracking.is3DMode()) {
          const regionId = bestHit.properties?.['id'];
          const fullFeat =
            regionId !== undefined
              ? this.getTransformedBoundaries().features.find((f) => f.properties?.['id'] === regionId)
              : undefined;
          const geom = (fullFeat?.geometry ?? bestHit.geometry) as
            | GeoJSON.Polygon
            | GeoJSON.MultiPolygon
            | undefined;
          if (geom && (geom.type === 'Polygon' || geom.type === 'MultiPolygon')) {
            this.hoverWall3dLayer?.setGeometry(geom);
          }
        }
      }
    };

    this.map.on('mousemove', (e) => {
      clearRegionTimer();
      updateHoveredRegionAtPoint(e.point);
      scheduleRegionClear();
    });
    this.map.on('touchstart', (e) => {
      if (!e.points || e.points.length <= 1) {
        clearRegionTimer();
        updateHoveredRegionAtPoint(e.point);
      }
    });
    this.map.on('touchmove', (e) => {
      if (!e.points || e.points.length <= 1) {
        clearRegionTimer();
        updateHoveredRegionAtPoint(e.point);
      }
    });
    this.map.on('touchend', scheduleRegionClear);

    this.map.on('mouseout', clearHoveredRegion);
    this.map.on('touchcancel', clearHoveredRegion);

    // 1. Regions labels (canvas-rendered Art Deco labels so no external glyphs PBF needed)
    this.map.addSource('regions-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'region-labels',
      type: 'symbol',
      source: 'regions-source',
      filter: ['all', ['>=', ['zoom'], ['get', 'minZoom']], ['<', ['zoom'], ['get', 'maxZoom']]],
      layout: {
        'icon-image': ['get', 'imageId'],
        'icon-size': [
          'interpolate',
          ['exponential', 2],
          ['zoom'],
          8,
          ['get', 'baseScale'],
          14.5,
          ['*', ['get', 'baseScale'], 90.509668],
        ],
        'icon-pitch-alignment': 'viewport',
        'icon-rotation-alignment': 'viewport',
        'icon-allow-overlap': false,
      },
    });

    // 2. Game Markers
    this.map.addSource('markers-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    const initialMarkerVis = this.shouldUseMarkerOverlay() ? 'none' : 'visible';

    this.map.addLayer({
      id: 'markers-circle-fallback',
      type: 'circle',
      source: 'markers-source',
      minzoom: 10.8,
      filter: ['!', ['get', 'hasIcon']],
      layout: {
        visibility: initialMarkerVis,
      },
      paint: {
        'circle-radius': ['*', 6, ['get', 'sizeMult']],
        'circle-color': ['case', ['get', 'collected'], '#4ade80', '#ff4fa3'],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#18121e',
        'circle-opacity': ['case', ['get', 'collected'], 0.45, 0.95],
      },
    });

    this.map.addLayer({
      id: 'markers-symbol',
      type: 'symbol',
      source: 'markers-source',
      minzoom: 10.8,
      filter: ['get', 'hasIcon'],
      layout: {
        visibility: initialMarkerVis,
        'icon-image': ['get', 'icon'],
        'icon-size': ['*', 0.6, ['*', ['get', 'scale'], ['get', 'sizeMult']]],
        'icon-pitch-alignment': 'viewport',
        'icon-rotation-alignment': 'viewport',
        'icon-padding': 0,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: {
        'icon-opacity': ['case', ['get', 'collected'], 0.35, 1],
      },
    });

    // 3. Wildlife Layer
    this.map.addSource('wildlife-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'wildlife-heatmap',
      type: 'heatmap',
      source: 'wildlife-source',
      paint: {
        'heatmap-weight': 1,
        'heatmap-intensity': 1.2,
        'heatmap-radius': 18,
        'heatmap-opacity': 0.72,
      },
    });
    this.map.addLayer({
      id: 'wildlife-points',
      type: 'circle',
      source: 'wildlife-source',
      minzoom: 9.2,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9.2, 3.5, 13.5, 5.5],
        'circle-color': '#38bdf8',
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#0f172a',
      },
    });

    // 4. Measurement & Radius Tools
    this.map.addSource('tools-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'tools-line',
      type: 'line',
      source: 'tools-source',
      filter: ['==', '$type', 'LineString'],
      paint: {
        'line-color': '#ff4fa3',
        'line-width': 2.5,
        'line-dasharray': [2, 2],
      },
    });
    this.map.addLayer({
      id: 'tools-point',
      type: 'circle',
      source: 'tools-source',
      filter: ['==', '$type', 'Point'],
      paint: {
        'circle-radius': 5,
        'circle-color': '#38bdf8',
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#ffffff',
      },
    });

    // 5. GPS Route (Blueish path with near-character transparency fade)
    this.map.addSource('gps-debug-roads-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'gps-debug-roads-line',
      type: 'line',
      source: 'gps-debug-roads-source',
      paint: {
        'line-color': ['match', ['get', 'roadType'], 2, '#f97316', '#facc15'],
        'line-opacity': 0.8,
        'line-width': 1.5,
      },
    });
    this.map.addSource('gps-offroad-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'gps-offroad-line',
      type: 'line',
      source: 'gps-offroad-source',
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
      },
      paint: {
        'line-color': '#7dd3fc',
        'line-opacity': 0.72,
        'line-width': 1.6,
        'line-dasharray': [3, 3],
      },
    });
    this.map.addSource('gps-route-source', {
      type: 'geojson',
      lineMetrics: true,
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'gps-route-glow',
      type: 'line',
      source: 'gps-route-source',
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
      },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 6, 12, 10, 16, 16],
        'line-blur': 4,
        'line-gradient': [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0, 'rgba(56, 189, 248, 0.0)',
          0.12, 'rgba(56, 189, 248, 0.26)',
          1, 'rgba(14, 165, 233, 0.28)',
        ],
      },
    });
    this.map.addLayer({
      id: 'gps-route-line',
      type: 'line',
      source: 'gps-route-source',
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
      },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 3.5, 12, 6, 16, 9],
        'line-gradient': [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0, 'rgba(56, 189, 248, 0.0)',
          0.08, 'rgba(56, 189, 248, 0.88)',
          1, 'rgba(14, 165, 233, 0.92)',
        ],
      },
    });

    // 5b. Bounds Debug Free-Transform Bounding Box
    this.map.addSource('bounds-debug-box-source', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'bounds-debug-box-line',
      type: 'line',
      source: 'bounds-debug-box-source',
      paint: {
        'line-color': '#38bdf8',
        'line-width': 1.8,
        'line-dasharray': [3, 2],
      },
    });

    // Click & Hover interactions on markers
    const handleMarkerClick = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
      const feat = e.features?.[0];
      if (!feat?.properties) return;
      const key = feat.properties['key'];
      const found = this.mapData.allMarkers().find((m) => m.key === key);
      if (found) {
        this.ngZone.run(() => {
          this.selectedMarker.set(found);
          this.copiedLink.set(false);
        });
      }
    };

    const handleMarkerEnter = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
      if (!this.map) return;
      this.map.getCanvas().style.cursor = 'pointer';
      const feat = e.features?.[0];
      if (!feat?.properties) return;
      this.ngZone.run(() => {
        this.hoveredMarker.set({
          title: feat.properties['title'] || '',
          category: feat.properties['categoryLabel'] || '',
          collected: !!feat.properties['collected'],
        });
        this.tooltipPos.set({ x: e.point.x + 14, y: e.point.y + 14 });
      });
    };

    const handleMarkerLeave = () => {
      if (!this.map) return;
      this.map.getCanvas().style.cursor = '';
      this.ngZone.run(() => {
        this.hoveredMarker.set(null);
      });
    };

    for (const layerId of ['markers-symbol', 'markers-circle-fallback']) {
      this.map.on('click', layerId, handleMarkerClick);
      this.map.on('mouseenter', layerId, handleMarkerEnter);
      this.map.on('mouseleave', layerId, handleMarkerLeave);
    }
  }

  private readonly warnedIconAnomalies = new Set<string>();

  private canWarnIconAnomaly(tag: string, key: string): boolean {
    const id = `${tag}:${key}`;
    return !this.warnedIconAnomalies.has(id) && this.warnedIconAnomalies.size < 200;
  }

  private warnIconAnomaly(tag: string, key: string, details: Record<string, unknown>): void {
    const id = `${tag}:${key}`;
    if (this.warnedIconAnomalies.has(id) || this.warnedIconAnomalies.size >= 200) return;
    this.warnedIconAnomalies.add(id);
    console.error(`[IconError:${tag}]`, details);
  }

  private loadSingleIcon(name: string): Promise<void> {
    if (!this.map || !name || this.loadedIconSet.has(name)) {
      return Promise.resolve();
    }
    const inFlight = this.loadingIcons.get(name);
    if (inFlight) return inFlight;

    const prom = this.blipIcons
      .renderIconImageData(name)
      .then((imgData) => {
        if (imgData) {
          if (imgData instanceof HTMLImageElement) {
            this.iconCanvasCache.set(name, imgData);
          } else {
            const c = document.createElement('canvas');
            c.width = imgData.width;
            c.height = imgData.height;
            c.getContext('2d')?.putImageData(imgData, 0, 0);
            this.iconCanvasCache.set(name, c);
          }
          const w = imgData instanceof HTMLImageElement ? imgData.naturalWidth : imgData.width;
          const h = imgData instanceof HTMLImageElement ? imgData.naturalHeight : imgData.height;
          if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || w > 512 || h > 512) {
            this.warnIconAnomaly('icon-dimensions', name, { icon: name, width: w, height: h });
          }
          if (this.map) {
            if (this.map.hasImage(name)) {
              this.map.removeImage(name);
            }
            this.map.addImage(name, imgData, { pixelRatio: 1 });
            this.map.triggerRepaint();
          }
        } else {
          this.warnIconAnomaly('icon-empty', name, { icon: name });
        }
        this.loadedIconSet.add(name);
        this.loadingIcons.delete(name);
        this.overlayMarkersVersion++;
        if (this.map && this.shouldUseMarkerOverlay()) {
          this.render3dMarkerOverlay();
        }
      })
      .catch((err) => {
        this.warnIconAnomaly('icon-load-failed', name, { icon: name, error: String(err) });
        this.loadingIcons.delete(name);
      });

    this.loadingIcons.set(name, prom);
    return prom;
  }

  private async ensureIconsLoaded(iconNames: string[]): Promise<void> {
    if (!this.map) return;
    const missing = iconNames.filter((name) => name && !this.loadedIconSet.has(name));
    if (missing.length === 0) return;
    await Promise.all(missing.map((name) => this.loadSingleIcon(name)));
  }

  private async syncMarkersToMap(awaitAllVisibleIcons = false): Promise<void> {
    if (!this.map) return;
    const src = this.map.getSource('markers-source') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const visibleCats = this.tracking.visibleCategoriesSet();
    const collected = this.tracking.collectedMarkersMap();
    const hideCollected = this.tracking.hideCollected();
    const sizeMult = this.tracking.markerSize();
    const searchQ = this.tracking.searchQuery().trim().toLowerCase();
    const spiderfyActive = this.tracking.spiderfyEnabled() && this.map.getZoom() >= 15;
    this.lastSpiderfyActive = spiderfyActive;
    const zoom = this.map.getZoom();
    const bounds = this.map.getBounds();

    const cats = this.mapData.categories();
    const catLabelMap = new Map(cats.map((c) => [c.key, c.label]));
    const activeMarkers: MapMarker[] = [];
    const viewportIcons = new Set<string>();
    const allActiveIcons = new Set<string>();

    const layerMinZoom = searchQ ? GTAVI_MAP_CONFIG.minZoom : 10.8;
    if (this.map.getLayer('markers-symbol')) {
      this.map.setLayerZoomRange('markers-symbol', layerMinZoom, 24);
    }
    if (this.map.getLayer('markers-circle-fallback')) {
      this.map.setLayerZoomRange('markers-circle-fallback', layerMinZoom, 24);
    }

    for (const cat of cats) {
      const catMatches = searchQ ? cat.label.toLowerCase().includes(searchQ) : false;
      if (!searchQ && !visibleCats.has(cat.key)) continue;
      for (const m of cat.markers) {
        const isCollected = cat.groupKey !== 'robberies' && !!collected[m.key];
        if (hideCollected && isCollected) continue;
        if (
          searchQ &&
          !catMatches &&
          !m.title.toLowerCase().includes(searchQ) &&
          !m.description.toLowerCase().includes(searchQ)
        ) {
          continue;
        }
        activeMarkers.push(m);
        if (m.icon && !this.loadedIconSet.has(m.icon)) {
          allActiveIcons.add(m.icon);
          if (bounds.contains([m.lng, m.lat])) {
            viewportIcons.add(m.icon);
          }
        }
      }
    }

    // On initial splash load, await every visible category's icons so no pink fallback circles appear
    if (awaitAllVisibleIcons && allActiveIcons.size > 0) {
      await this.ensureIconsLoaded([...allActiveIcons]);
    } else if (viewportIcons.size > 0) {
      void this.ensureIconsLoaded([...viewportIcons]);
    }

    // Optional spiderfy offset for overlapping markers when zoomed in (>= 15)
    const coordGroups = new Map<string, MapMarker[]>();
    if (spiderfyActive) {
      for (const m of activeMarkers) {
        const bucket = `${m.lng.toFixed(5)}:${m.lat.toFixed(5)}`;
        const arr = coordGroups.get(bucket) ?? [];
        arr.push(m);
        coordGroups.set(bucket, arr);
      }
    }

    const offsetRadius = 0.00018 * Math.pow(2, 14 - Math.min(zoom, 17));
    if (!Number.isFinite(offsetRadius) || offsetRadius > 0.05) {
      this.warnIconAnomaly('spiderfy-radius', String(zoom), { zoom, offsetRadius });
    }
    const features: any[] = [];
    const renderItems: typeof this.activeRenderMarkers = [];

    if (spiderfyActive) {
      for (const group of coordGroups.values()) {
        group.forEach((m, idx) => {
          let lng = m.lng;
          let lat = m.lat;
          if (group.length > 1) {
            const angle = (2 * Math.PI * idx) / group.length;
            lng += Math.cos(angle) * offsetRadius;
            lat += Math.sin(angle) * offsetRadius;
          }
          const categoryLabel = catLabelMap.get(m.categoryKey) ?? '';
          const isCollected = m.groupKey !== 'robberies' && !!collected[m.key];
          const merc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
          renderItems.push({ marker: m, lng, lat, mercX: merc.x, mercY: merc.y, categoryLabel, collected: isCollected });
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lng, lat] },
            properties: {
              key: m.key,
              title: m.title,
              categoryLabel,
              icon: m.icon,
              hasIcon: !!m.icon,
              scale: m.scale || 0.45,
              sizeMult,
              collected: isCollected,
            },
          });
        });
      }
    } else {
      for (const m of activeMarkers) {
        const categoryLabel = catLabelMap.get(m.categoryKey) ?? '';
        const isCollected = m.groupKey !== 'robberies' && !!collected[m.key];
        const merc = maplibregl.MercatorCoordinate.fromLngLat([m.lng, m.lat]);
        renderItems.push({
          marker: m,
          lng: m.lng,
          lat: m.lat,
          mercX: merc.x,
          mercY: merc.y,
          categoryLabel,
          collected: isCollected,
        });
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [m.lng, m.lat] },
          properties: {
            key: m.key,
            title: m.title,
            categoryLabel,
            icon: m.icon,
            hasIcon: !!m.icon,
            scale: m.scale || 0.45,
            sizeMult,
            collected: isCollected,
          },
        });
      }
    }

    this.activeRenderMarkers = renderItems;
    const grid = new Map<number, typeof this.activeRenderMarkers>();
    const invCell = 1 / this.markerGridCellDeg;
    for (let i = 0; i < renderItems.length; i++) {
      const item = renderItems[i];
      if (!Number.isFinite(item.lng) || !Number.isFinite(item.lat)) continue;
      const gx = Math.floor(item.lng * invCell);
      const gy = Math.floor(item.lat * invCell);
      const key = ((gx + 10000) << 15) | (gy + 10000);
      let cell = grid.get(key);
      if (!cell) {
        cell = [];
        grid.set(key, cell);
      }
      cell.push(item);
    }
    this.markerSpatialGrid = grid;
    this.overlayMarkersVersion++;
    src.setData({ type: 'FeatureCollection', features });
    if (this.shouldUseMarkerOverlay()) {
      this.render3dMarkerOverlay();
    }
  }

  private shouldUseMarkerOverlay(): boolean {
    return (
      this.tracking.is3DMode() ||
      (this.map?.getPitch() ?? 0) > 0.01 ||
      this.tracking.foveatedEffect() !== 'off'
    );
  }

  private hitTest3dMarker(x: number, y: number) {
    for (let i = this.last3dHitTargets.length - 1; i >= 0; i--) {
      const t = this.last3dHitTargets[i];
      const dx = x - t.x;
      const dy = y - t.y;
      if (dx * dx + dy * dy <= t.r * t.r) {
        return t;
      }
    }
    return null;
  }

  private render3dMarkerOverlay(): void {
    const canvas = this.marker3dCanvas?.nativeElement;
    if (!this.map || !canvas) return;

    const useOverlay = this.shouldUseMarkerOverlay();
    if (!useOverlay) {
      this.native3dLayer?.setMarkerBillboards([], 0, 0);
      if (this.is3dOverlayVisible) {
        if (this.map.getLayer('markers-symbol')) {
          this.map.setLayoutProperty('markers-symbol', 'visibility', 'visible');
        }
        if (this.map.getLayer('markers-circle-fallback')) {
          this.map.setLayoutProperty('markers-circle-fallback', 'visibility', 'visible');
        }
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        this.last3dHitTargets = [];
        this.is3dOverlayVisible = false;
        this.overlayRenderKey = '';
      }
      return;
    }

    const symLayer = this.map.getLayer('markers-symbol');
    const symVis = symLayer ? this.map.getLayoutProperty('markers-symbol', 'visibility') : undefined;
    if (!this.is3dOverlayVisible || (symLayer && symVis !== 'none')) {
      if (symLayer) {
        this.map.setLayoutProperty('markers-symbol', 'visibility', 'none');
      }
      if (this.map.getLayer('markers-circle-fallback')) {
        this.map.setLayoutProperty('markers-circle-fallback', 'visibility', 'none');
      }
      if (symLayer) {
        this.is3dOverlayVisible = true;
      }
      this.overlayRenderKey = '';
    }

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0 || height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const sizeMult = this.tracking.markerSize();
    const pitch = this.map.getPitch();
    const zoom = this.map.getZoom();
    const bearing = this.map.getBearing();
    const center = this.map.getCenter();
    const foveaEffect = this.tracking.foveatedEffect();
    const foveaShape = this.tracking.foveatedShape();
    const foveaSize = this.tracking.foveatedSize();
    const regionLabelsOn = this.tracking.regionLabelsEnabled();
    const hasSearch = this.tracking.searchQuery().trim().length > 0;
    const renderKey = `${center.lng.toFixed(6)},${center.lat.toFixed(6)},${zoom.toFixed(4)},${pitch.toFixed(3)},${bearing.toFixed(3)},${width}x${height},${dpr},${sizeMult},${foveaEffect},${foveaShape},${foveaSize},${regionLabelsOn},${hasSearch},${this.overlayMarkersVersion}`;
    if (renderKey === this.overlayRenderKey) return;
    this.overlayRenderKey = renderKey;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (zoom < 10.8 && !hasSearch) {
      this.native3dLayer?.setMarkerBillboards([], width, height);
      this.last3dHitTargets = [];
      return;
    }

    const labelBoxes: { minX: number; maxX: number; minY: number; maxY: number }[] = [];
    if (regionLabelsOn && this.map.getLayer('region-labels')) {
      const clampedZ = Math.max(8, Math.min(14.5, zoom));
      const zoomScale = Math.pow(2, clampedZ - 8);
      const renderedLabels = this.map.queryRenderedFeatures({ layers: ['region-labels'] });
      const seenLabels = new Set<string>();
      for (let i = 0; i < renderedLabels.length; i++) {
        const feat = renderedLabels[i];
        const imageId = feat.properties?.['imageId'] as string | undefined;
        if (!imageId || seenLabels.has(imageId)) continue;
        seenLabels.add(imageId);
        const sz = this.regionLabelSizes.get(imageId);
        const coords = (feat.geometry as GeoJSON.Point | undefined)?.coordinates;
        if (!sz || !coords || coords.length < 2) continue;
        const baseScale = Number(feat.properties?.['baseScale']) || 0.05;
        const iconSize = baseScale * zoomScale;
        const halfW = sz.w * iconSize * 0.25 + 4;
        const halfH = sz.h * iconSize * 0.25 + 4;
        const lpt = this.map.project([coords[0], coords[1]]);
        if (!Number.isFinite(lpt.x) || !Number.isFinite(lpt.y)) continue;
        labelBoxes.push({
          minX: lpt.x - halfW,
          maxX: lpt.x + halfW,
          minY: lpt.y - halfH,
          maxY: lpt.y + halfH,
        });
      }
    }

    const hits: typeof this.last3dHitTargets = [];
    const pad = 32;

    const camPos = (this.map as any).getFreeCameraOptions?.()?.position;
    const centerMerc = camPos ? maplibregl.MercatorCoordinate.fromLngLat(center) : null;
    const fx = camPos && centerMerc ? centerMerc.x - camPos.x : 0;
    const fy = camPos && centerMerc ? centerMerc.y - camPos.y : 0;
    const fz = camPos ? -camPos.z : 0;
    const fLenSq = fx * fx + fy * fy + fz * fz;

    type QueueDrawItem = {
      img: HTMLCanvasElement | HTMLImageElement;
      icon: string;
      mercX: number;
      mercY: number;
      dx: number;
      dy: number;
      w: number;
      h: number;
    };
    const drawQueueUncollected: QueueDrawItem[] = [];
    const drawQueueCollected: QueueDrawItem[] = [];
    const drawQueueFaded: QueueDrawItem[] = [];
    const fallbackQueue: { x: number; y: number; r: number; collected: boolean }[] = [];

    const bounds = this.map.getBounds();
    const lngSpan = Math.max(0.05, bounds.getEast() - bounds.getWest());
    const latSpan = Math.max(0.05, bounds.getNorth() - bounds.getSouth());
    const padLng = Math.max(0.025, lngSpan * 0.25);
    const padLat = Math.max(0.025, latSpan * 0.25);
    const invCell = 1 / this.markerGridCellDeg;
    const minGx = Math.floor((bounds.getWest() - padLng) * invCell);
    const maxGx = Math.floor((bounds.getEast() + padLng) * invCell);
    const minGy = Math.floor((bounds.getSouth() - padLat) * invCell);
    const maxGy = Math.floor((bounds.getNorth() + padLat) * invCell);

    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const foveaR = Math.min(width, height) * foveaSize;
    const foveaR2 = foveaR * foveaR;
    const halfW = Math.max(width * 0.5 * foveaSize * 1.15, 70);
    const halfH = Math.max(height * 0.5 * foveaSize * 1.15, 70);
    const cornerR = Math.min(halfW, halfH) * 0.28;
    const innerHalfW = halfW - cornerR;
    const innerHalfH = halfH - cornerR;
    const cornerR2 = cornerR * cornerR;

    const stableBit = (key: string): number => {
      let h = 2166136261;
      for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h & 1;
    };

    const processMarkerItem = (item: (typeof this.activeRenderMarkers)[number]) => {
      const m = item.marker;
      if (
        !Number.isFinite(item.lng) ||
        !Number.isFinite(item.lat) ||
        Math.abs(item.lng) > 180 ||
        Math.abs(item.lat) > 90
      ) {
        if (this.canWarnIconAnomaly('3d-invalid-coords', m.key)) {
          this.warnIconAnomaly('3d-invalid-coords', m.key, {
            key: m.key,
            title: m.title,
            category: m.categoryKey,
            icon: m.icon,
            lng: item.lng,
            lat: item.lat,
            pitch,
            zoom,
          });
        }
        return;
      }

      if (camPos && fLenSq > 0) {
        const dot = (item.mercX - camPos.x) * fx + (item.mercY - camPos.y) * fy + (-camPos.z) * fz;
        if (dot <= fLenSq * 0.02) {
          return;
        }
      }

      if (!this.map) return;
      const pt = this.map.project([item.lng, item.lat]);
      if (
        !Number.isFinite(pt.x) ||
        !Number.isFinite(pt.y) ||
        Math.abs(pt.x) > 1e7 ||
        Math.abs(pt.y) > 1e7
      ) {
        return;
      }
      if (pt.x < -pad || pt.x > width + pad || pt.y < -pad || pt.y > height + pad) {
        return;
      }

      // Foveated culling & periphery effects
      const dxC = pt.x - centerX;
      const dyC = pt.y - centerY;
      let outsideFovea = false;
      if (foveaEffect !== 'off') {
        if (foveaShape === 'rounded-square') {
          const qx = Math.max(Math.abs(dxC) - innerHalfW, 0);
          const qy = Math.max(Math.abs(dyC) - innerHalfH, 0);
          outsideFovea = qx * qx + qy * qy > cornerR2;
        } else {
          outsideFovea = dxC * dxC + dyC * dyC > foveaR2;
        }
      }
      if (outsideFovea && stableBit(m.key) !== 0) {
        return;
      }

      if (m.icon) {
        if (!this.loadedIconSet.has(m.icon)) {
          void this.loadSingleIcon(m.icon);
        }
        const cached = this.iconCanvasCache.get(m.icon);
        if (cached) {
          const rawScale = Number.isFinite(m.scale) && m.scale > 0 && m.scale <= 2 ? m.scale : 0.45;
          const imgW = cached instanceof HTMLImageElement ? cached.naturalWidth || cached.width : cached.width;
          const imgH = cached instanceof HTMLImageElement ? cached.naturalHeight || cached.height : cached.height;
          const peripheryScale = outsideFovea && foveaEffect === 'shrink' ? 0.62 : 1;
          let drawW = Math.round(imgW * 0.6 * rawScale * sizeMult * peripheryScale);
          let drawH = Math.round(imgH * 0.6 * rawScale * sizeMult * peripheryScale);
          if (
            !Number.isFinite(drawW) ||
            !Number.isFinite(drawH) ||
            drawW <= 0 ||
            drawH <= 0 ||
            drawW > 128 ||
            drawH > 128
          ) {
            drawW = Math.round(imgW * 0.6 * 0.45 * peripheryScale);
            drawH = Math.round(imgH * 0.6 * 0.45 * peripheryScale);
          }
          const drawSize = Math.max(drawW, drawH);
          const dx = Math.round(pt.x - drawW * 0.5);
          const dy = Math.round(pt.y - drawH * 0.5);
          let overlapsLabel = false;
          for (let li = 0; li < labelBoxes.length; li++) {
            const lb = labelBoxes[li];
            if (dx + drawW > lb.minX && dx < lb.maxX && dy + drawH > lb.minY && dy < lb.maxY) {
              overlapsLabel = true;
              break;
            }
          }
          const queueEntry: QueueDrawItem = {
            img: cached,
            icon: m.icon,
            mercX: item.mercX,
            mercY: item.mercY,
            dx,
            dy,
            w: drawW,
            h: drawH,
          };
          if (overlapsLabel || (outsideFovea && foveaEffect === 'fade')) {
            drawQueueFaded.push(queueEntry);
          } else if (item.collected) {
            drawQueueCollected.push(queueEntry);
          } else {
            drawQueueUncollected.push(queueEntry);
          }
          hits.push({
            marker: m,
            categoryLabel: item.categoryLabel,
            collected: item.collected,
            x: pt.x,
            y: pt.y,
            r: Math.max(10, drawSize * 0.6),
          });
          return;
        }
      }

      const r = 6 * sizeMult;
      fallbackQueue.push({ x: pt.x, y: pt.y, r, collected: item.collected });
      hits.push({
        marker: m,
        categoryLabel: item.categoryLabel,
        collected: item.collected,
        x: pt.x,
        y: pt.y,
        r: Math.max(10, r + 3),
      });
    };

    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const cell = this.markerSpatialGrid.get(((gx + 10000) << 15) | (gy + 10000));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          processMarkerItem(cell[i]);
        }
      }
    }

    const use3dBillboards =
      (this.tracking.is3DMode() || pitch > 0.01) &&
      !!this.native3dLayer &&
      !!this.map.getLayer(this.native3dLayer.id);

    if (use3dBillboards) {
      const billboards: MarkerBillboardItem[] = [];
      for (let i = 0; i < drawQueueFaded.length; i++) {
        const d = drawQueueFaded[i];
        billboards.push({ mercX: d.mercX, mercY: d.mercY, w: d.w, h: d.h, alpha: 0.25, icon: d.icon, img: d.img });
      }
      for (let i = 0; i < drawQueueCollected.length; i++) {
        const d = drawQueueCollected[i];
        billboards.push({ mercX: d.mercX, mercY: d.mercY, w: d.w, h: d.h, alpha: 0.35, icon: d.icon, img: d.img });
      }
      for (let i = 0; i < drawQueueUncollected.length; i++) {
        const d = drawQueueUncollected[i];
        billboards.push({ mercX: d.mercX, mercY: d.mercY, w: d.w, h: d.h, alpha: 1, icon: d.icon, img: d.img });
      }
      this.native3dLayer!.setMarkerBillboards(billboards, width, height);
      this.map.triggerRepaint();
    } else {
      this.native3dLayer?.setMarkerBillboards([], width, height);
      if (drawQueueUncollected.length > 0) {
        ctx.globalAlpha = 1;
        for (let i = 0; i < drawQueueUncollected.length; i++) {
          const d = drawQueueUncollected[i];
          ctx.drawImage(d.img, d.dx, d.dy, d.w, d.h);
        }
      }
      if (drawQueueCollected.length > 0) {
        ctx.globalAlpha = 0.35;
        for (let i = 0; i < drawQueueCollected.length; i++) {
          const d = drawQueueCollected[i];
          ctx.drawImage(d.img, d.dx, d.dy, d.w, d.h);
        }
      }
      if (drawQueueFaded.length > 0) {
        ctx.globalAlpha = 0.25;
        for (let i = 0; i < drawQueueFaded.length; i++) {
          const d = drawQueueFaded[i];
          ctx.drawImage(d.img, d.dx, d.dy, d.w, d.h);
        }
      }
    }
    if (fallbackQueue.length > 0) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#18121e';
      for (let i = 0; i < fallbackQueue.length; i++) {
        const f = fallbackQueue[i];
        ctx.globalAlpha = f.collected ? 0.45 : 0.95;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = f.collected ? '#4ade80' : '#ff4fa3';
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
    this.last3dHitTargets = hits;
  }

  private ensureRegionLabelImage(
    imageId: string,
    text: string,
    opts: {
      uppercase?: boolean;
      letterSpacingEm?: number;
      fillColor: string;
      haloColor: string;
      haloWidth?: number;
      opacity?: number;
    }
  ): void {
    if (!this.map || this.map.hasImage(imageId)) return;
    const fontPx = 64;
    const font = `700 ${fontPx}px "GtaArtDeco", "ChaletComprime", sans-serif`;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const displayText = opts.uppercase ? text.toUpperCase() : text;
    const trackingPx = (opts.letterSpacingEm ?? 0) * fontPx;
    ctx.font = font;

    const lines = displayText.split(/\s+/).reduce<string[]>((acc, word) => {
      const last = acc.length - 1;
      if (last >= 0 && acc[last].length + word.length < 22) {
        acc[last] += ` ${word}`;
      } else {
        acc.push(word);
      }
      return acc;
    }, []);

    const measureLine = (line: string): number => {
      if (!trackingPx || line.length <= 1) return ctx.measureText(line).width;
      let total = 0;
      for (let i = 0; i < line.length; i++) {
        total += ctx.measureText(line[i]).width;
        if (i < line.length - 1) total += trackingPx;
      }
      return total;
    };

    const lineHeight = 76;
    const maxW = Math.max(16, ...lines.map(measureLine));
    canvas.width = Math.ceil(maxW) + 28;
    canvas.height = lines.length * lineHeight + 16;

    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = opts.opacity ?? 1;
    ctx.strokeStyle = opts.haloColor;
    ctx.lineWidth = opts.haloWidth ?? 6;
    ctx.fillStyle = opts.fillColor;

    lines.forEach((line, idx) => {
      const y = 8 + idx * lineHeight + lineHeight / 2;
      if (!trackingPx || line.length <= 1) {
        ctx.textAlign = 'center';
        ctx.strokeText(line, canvas.width / 2, y);
        ctx.fillText(line, canvas.width / 2, y);
      } else {
        ctx.textAlign = 'left';
        const lineW = measureLine(line);
        let x = (canvas.width - lineW) / 2;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          ctx.strokeText(ch, x, y);
          ctx.fillText(ch, x, y);
          x += ctx.measureText(ch).width + trackingPx;
        }
      }
    });

    this.regionLabelSizes.set(imageId, { w: canvas.width, h: canvas.height });
    this.map.addImage(imageId, ctx.getImageData(0, 0, canvas.width, canvas.height), {
      pixelRatio: 2,
    });
  }

  private async syncRegionLabelsToMap(): Promise<void> {
    if (!this.map) return;

    const boundarySrc = this.map.getSource('region-boundaries-source') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (boundarySrc) {
      boundarySrc.setData(this.getTransformedBoundaries());
    }

    const src = this.map.getSource('regions-source') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (!this.tracking.regionLabelsEnabled()) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }

    if (typeof document !== 'undefined' && document.fonts?.load) {
      try {
        await document.fonts.load('700 64px "GtaArtDeco"');
      } catch {
        // Ignore font load errors and proceed with fallback
      }
    }

    const lang = this.i18n.currentLang();
    // Base B sizes matching MapGenie (0.0548 * B * 2^(z-8)), normalized by 32px (64px canvas @ pixelRatio 2)
    const tierStyles: Record<
      string,
      {
        B: number;
        uppercase?: boolean;
        letterSpacingEm?: number;
        fillColor: string;
        haloColor: string;
        haloWidth: number;
        opacity?: number;
      }
    > = {
      state: {
        B: 176,
        uppercase: true,
        letterSpacingEm: 0.38,
        fillColor: '#E6E6E6',
        haloColor: '#000000',
        haloWidth: 4,
        opacity: 0.5,
      },
      county: {
        B: 112,
        uppercase: true,
        fillColor: '#FFFFFF',
        haloColor: '#20202C',
        haloWidth: 6,
      },
      area: {
        B: 48,
        fillColor: '#FFFFFF',
        haloColor: '#20202C',
        haloWidth: 6,
      },
      nature: {
        B: 48,
        fillColor: '#7ADD95',
        haloColor: '#006C4D',
        haloWidth: 6,
      },
      water: {
        B: 40,
        fillColor: '#4080FF',
        haloColor: '#000000',
        haloWidth: 3,
      },
      district: {
        B: 24,
        fillColor: '#E6E6E6',
        haloColor: '#20202C',
        haloWidth: 3,
      },
      place: {
        B: 16,
        fillColor: '#E6E6E6',
        haloColor: '#000000',
        haloWidth: 2,
      },
      lake: {
        B: 12,
        fillColor: '#AEDBF2',
        haloColor: '#2F5C73',
        haloWidth: 3,
      },
      river: {
        B: 8,
        fillColor: '#AEDBF2',
        haloColor: '#2F5C73',
        haloWidth: 2,
      },
    };

    const features: any[] = this.mapData.regions().map((r) => {
      const fallback = lang === 'pt' && r.titlePt ? r.titlePt : (r.title || r.key);
      const label = this.i18n.t(`regions.${r.key}`, undefined, fallback);
      const tier = r.tier ?? (r.level === 0 ? 'state' : r.level === 1 ? 'county' : r.level === 3 ? 'district' : 'area');
      const style = tierStyles[tier] ?? tierStyles['area'];
      const imageId = `region-label-${r.key}-${lang}-${tier}`;
      this.ensureRegionLabelImage(imageId, label, style);
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
        properties: {
          imageId,
          baseScale: (0.0548 * style.B) / 32,
          minZoom: r.minZoom ?? 8,
          maxZoom: r.maxZoom ?? 18,
        },
      };
    });
    src.setData({ type: 'FeatureCollection', features });
  }

  private syncCustomMarkersToMap(): void {
    if (!this.map) return;
    const list = this.tracking.customMarkers();
    const activeKeys = new Set(list.map((m) => m.key));

    for (const [k, mk] of this.customDomMarkers) {
      if (!activeKeys.has(k)) {
        mk.remove();
        this.customDomMarkers.delete(k);
      }
    }

    for (const cm of list) {
      let existing = this.customDomMarkers.get(cm.key);
      if (existing) {
        existing.setLngLat([cm.lng, cm.lat]);
        continue;
      }
      const el = document.createElement('div');
      el.className = 'custom-user-pin';
      el.style.width = `${Math.round(32 * cm.scale * 2)}px`;
      el.style.height = `${Math.round(32 * cm.scale * 2)}px`;
      el.style.backgroundColor = cm.color;
      el.style.borderRadius = cm.background === 'square' ? '6px' : '9999px';
      el.style.border = '2px solid #ffffff';
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
      el.style.cursor = 'pointer';
      el.style.boxShadow = '0 4px 12px rgba(0,0,0,0.55)';
      el.title = cm.title;

      const img = document.createElement('img');
      img.src = `assets/images/icons/${cm.icon}.png`;
      img.style.width = '70%';
      img.style.height = '70%';
      img.style.objectFit = 'contain';
      el.appendChild(img);

      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.openEditCustomMarker(cm);
      });

      const mk = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([cm.lng, cm.lat])
        .addTo(this.map);

      mk.on('dragend', () => {
        const pos = mk.getLngLat();
        this.tracking.updateCustomMarker({ ...cm, lng: pos.lng, lat: pos.lat });
      });

      this.customDomMarkers.set(cm.key, mk);
    }
  }

  private syncGpsToMap(): void {
    if (!this.map) return;

    const is3d = this.tracking.is3DMode() && !!this.native3dLayer;
    const totalDist = Math.max(30, this.gps.routeDistanceMeters());
    const fadeStop = Math.min(0.18, Math.max(0.005, 28 / totalDist));

    if (this.map.getLayer('gps-route-glow')) {
      this.map.setLayoutProperty('gps-route-glow', 'visibility', is3d ? 'none' : 'visible');
      if (!is3d) {
        this.map.setPaintProperty('gps-route-glow', 'line-gradient', [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0, 'rgba(56, 189, 248, 0.0)',
          fadeStop, 'rgba(56, 189, 248, 0.26)',
          1, 'rgba(14, 165, 233, 0.28)',
        ]);
      }
    }
    if (this.map.getLayer('gps-route-line')) {
      this.map.setLayoutProperty('gps-route-line', 'visibility', is3d ? 'none' : 'visible');
      if (!is3d) {
        this.map.setPaintProperty('gps-route-line', 'line-gradient', [
          'interpolate',
          ['linear'],
          ['line-progress'],
          0, 'rgba(56, 189, 248, 0.0)',
          fadeStop, 'rgba(56, 189, 248, 0.88)',
          1, 'rgba(14, 165, 233, 0.92)',
        ]);
      }
    }
    if (this.map.getLayer('gps-offroad-line')) {
      this.map.setLayoutProperty('gps-offroad-line', 'visibility', is3d ? 'none' : 'visible');
    }
    if (this.native3dLayer) {
      this.native3dLayer.setGpsRoute(
        is3d ? this.gps.routeWorldPoints3d() : [],
        is3d ? this.gps.offRoadSegmentsWorld3d() : []
      );
    }

    const src = this.map.getSource('gps-route-source') as maplibregl.GeoJSONSource | undefined;
    const coords = this.gps.routeCoords();
    if (src) {
      src.setData({
        type: 'FeatureCollection',
        features:
          !is3d && coords.length >= 2
            ? [
                {
                  type: 'Feature',
                  geometry: { type: 'LineString', coordinates: coords },
                  properties: {},
                },
              ]
            : [],
      });
    }

    const offSrc = this.map.getSource('gps-offroad-source') as maplibregl.GeoJSONSource | undefined;
    const offSegs = this.gps.offRoadSegments2d();
    if (offSrc) {
      offSrc.setData({
        type: 'FeatureCollection',
        features:
          !is3d && offSegs.length > 0
            ? offSegs.map((seg) => ({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: seg },
                properties: {},
              }))
            : [],
      });
    }

    const manualStart = this.gps.manualStart();
    if (manualStart) {
      if (!this.gpsStartMarker) {
        const el = document.createElement('div');
        el.className = 'w-5 h-5 rounded-full bg-[#38bdf8] border-2 border-white shadow-[0_0_10px_rgba(56,189,248,0.85)] cursor-grab active:cursor-grabbing select-none';
        el.title = 'GPS Start (Drag to move · Right-click to remove)';
        el.style.zIndex = '9';
        el.addEventListener('click', (ev) => ev.stopPropagation());
        el.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this.ngZone.run(() => this.gps.manualStart.set(null));
        });
        this.gpsStartMarker = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
          .setLngLat(manualStart)
          .addTo(this.map);
        this.gpsStartMarker.on('dragend', () => {
          const ll = this.gpsStartMarker?.getLngLat();
          if (ll) {
            this.ngZone.run(() => this.gps.setStart([ll.lng, ll.lat]));
          }
        });
      } else {
        this.gpsStartMarker.setLngLat(manualStart);
      }
    } else if (this.gpsStartMarker) {
      this.gpsStartMarker.remove();
      this.gpsStartMarker = null;
    }

    const dest = this.gps.destination();
    if (dest) {
      if (!this.gpsDestMarker) {
        const el = document.createElement('div');
        el.className = 'cursor-grab active:cursor-grabbing select-none';
        el.style.width = '30px';
        el.style.height = '30px';
        el.style.zIndex = '9';
        el.title = 'GPS Waypoint (Drag to move · Right-click to remove)';
        const img = document.createElement('img');
        img.src = 'assets/images/hud/destination.png';
        img.alt = 'GPS Waypoint';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'contain';
        img.style.filter = 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.9))';
        el.appendChild(img);
        el.addEventListener('click', (ev) => ev.stopPropagation());
        el.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this.ngZone.run(() => this.gps.destination.set(null));
        });
        this.gpsDestMarker = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
          .setLngLat(dest)
          .addTo(this.map);
        this.gpsDestMarker.on('dragend', () => {
          const ll = this.gpsDestMarker?.getLngLat();
          if (ll) {
            this.ngZone.run(() => this.gps.setDestination([ll.lng, ll.lat]));
          }
        });
      } else {
        this.gpsDestMarker.setLngLat(dest);
      }
    } else if (this.gpsDestMarker) {
      this.gpsDestMarker.remove();
      this.gpsDestMarker = null;
    }

    this.syncGpsMarker3dHeights();

    if (this.gpsDebugLogs() && this.gps.hasActiveRoute()) {
      const b = this.map.getBounds();
      this.gps.logDiagnostics(b.getWest(), b.getSouth(), b.getEast(), b.getNorth(), is3d);
    }
  }

  logGpsDebugInView(): void {
    if (!this.map) return;
    const b = this.map.getBounds();
    const is3d = this.tracking.is3DMode() && !!this.native3dLayer;
    this.gps.logDiagnostics(b.getWest(), b.getSouth(), b.getEast(), b.getNorth(), is3d);
  }

  private syncGpsDebugRoads(): void {
    if (!this.map) return;
    const is3d = this.tracking.is3DMode() && !!this.native3dLayer;
    if (this.map.getLayer('gps-debug-roads-line')) {
      this.map.setLayoutProperty('gps-debug-roads-line', 'visibility', is3d ? 'none' : 'visible');
    }

    const src = this.map.getSource('gps-debug-roads-source') as maplibregl.GeoJSONSource | undefined;
    if (!this.gpsDebugRoads()) {
      src?.setData({ type: 'FeatureCollection', features: [] });
      this.native3dLayer?.setDebugRoads([]);
      return;
    }

    const b = this.map.getBounds();
    if (is3d && this.native3dLayer) {
      src?.setData({ type: 'FeatureCollection', features: [] });
      const segs3d = this.gps.getVisibleRoadSegmentsWorld3d(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
      this.native3dLayer.setDebugRoads(segs3d.slice(0, 40000));
    } else if (src) {
      this.native3dLayer?.setDebugRoads([]);
      const segs = this.gps.getVisibleRoadSegments(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
      src.setData({
        type: 'FeatureCollection',
        features: segs.slice(0, 40000).map((item) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: item.seg },
          properties: { roadType: item.type },
        })),
      });
    }
  }

  private syncGpsMarker3dHeights(): void {
    if (!this.map) return;
    const is3d = this.tracking.is3DMode() && !!this.native3dLayer;
    const container = this.map.getContainer();
    const w = container.clientWidth;
    const h = container.clientHeight;

    if (this.gpsStartMarker) {
      const sp = this.gps.manualStartWorld3d();
      if (is3d && sp && this.native3dLayer) {
        const p0 = this.native3dLayer.projectGameWorldToScreen(sp[0], sp[1], 0, w, h);
        const pZ = this.native3dLayer.projectGameWorldToScreen(sp[0], sp[1], sp[2], w, h);
        this.gpsStartMarker.setOffset(p0 && pZ ? [pZ.x - p0.x, pZ.y - p0.y] : [0, 0]);
      } else {
        this.gpsStartMarker.setOffset([0, 0]);
      }
    }

    if (this.gpsDestMarker) {
      const dp = this.gps.destinationWorld3d();
      if (is3d && dp && this.native3dLayer) {
        const p0 = this.native3dLayer.projectGameWorldToScreen(dp[0], dp[1], 0, w, h);
        const pZ = this.native3dLayer.projectGameWorldToScreen(dp[0], dp[1], dp[2], w, h);
        this.gpsDestMarker.setOffset(p0 && pZ ? [pZ.x - p0.x, pZ.y - p0.y] : [0, 0]);
      } else {
        this.gpsDestMarker.setOffset([0, 0]);
      }
    }
  }

  private syncToolsToMap(): void {
    if (!this.map) return;
    const src = this.map.getSource('tools-source') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const features: any[] = [];
    const pts = this.distancePoints();
    if (pts.length >= 2) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: pts },
        properties: {},
      });
    }
    for (const p of pts) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: p },
        properties: {},
      });
    }

    // Sync draggable handles for distance points
    for (const hm of this.distanceHandleMarkers) hm.remove();
    this.distanceHandleMarkers = pts.map((pt, idx) => {
      const el = document.createElement('div');
      el.className =
        'w-5 h-5 rounded-full bg-[#141820] border-2 border-[#f4a6ce] text-[#fff3fa] text-[10px] font-bold flex items-center justify-center shadow-lg cursor-grab active:cursor-grabbing select-none';
      el.textContent = String(idx + 1);
      el.title = 'Drag to move point · Right-click to remove';
      el.addEventListener('click', (ev) => ev.stopPropagation());
      el.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.ngZone.run(() => {
          this.distancePoints.update((arr) => arr.filter((_, i) => i !== idx));
        });
      });

      const handle = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat(pt)
        .addTo(this.map!);

      const updateCoord = () => {
        const ll = handle.getLngLat();
        this.ngZone.run(() => {
          this.distancePoints.update((arr) =>
            arr.map((p, i) => (i === idx ? [ll.lng, ll.lat] : p))
          );
        });
      };
      handle.on('drag', updateCoord);
      handle.on('dragend', updateCoord);
      return handle;
    });

    const rc = this.radiusCenter();
    if (rc) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: rc },
        properties: {},
      });
      const [wx, wy] = lngLatToGameWorld(rc[0], rc[1]);
      for (const meters of this.radiusMeters()) {
        const ring: [number, number][] = [];
        for (let a = 0; a <= 64; a++) {
          const theta = (a / 64) * Math.PI * 2;
          ring.push(
            gameWorldToLngLat(wx + Math.cos(theta) * meters, wy + Math.sin(theta) * meters)
          );
        }
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: ring },
          properties: {},
        });
      }

      if (!this.radiusHandleMarker) {
        const el = document.createElement('div');
        el.className =
          'w-6 h-6 rounded-full bg-[#141820]/90 border-2 border-[#38bdf8] flex items-center justify-center shadow-lg cursor-grab active:cursor-grabbing';
        const dot = document.createElement('div');
        dot.className = 'w-2 h-2 rounded-full bg-[#38bdf8]';
        el.appendChild(dot);
        el.title = 'Drag to move radius center';
        el.addEventListener('click', (ev) => ev.stopPropagation());

        const handle = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(rc)
          .addTo(this.map);
        const onDrag = () => {
          const ll = handle.getLngLat();
          this.ngZone.run(() => {
            this.radiusCenter.set([ll.lng, ll.lat]);
          });
        };
        handle.on('drag', onDrag);
        handle.on('dragend', onDrag);
        this.radiusHandleMarker = handle;
      } else {
        this.radiusHandleMarker.setLngLat(rc);
      }
    } else if (this.radiusHandleMarker) {
      this.radiusHandleMarker.remove();
      this.radiusHandleMarker = null;
    }

    src.setData({ type: 'FeatureCollection', features });
  }

  // Day / Night Layer Switching
  switchTileset(style: 'game' | 'night'): void {
    this.tracking.selectedTileset.set(style);
    this.tracking.saveToStorage();
    this.layersMenuOpen.set(false);
    if (!this.map) return;

    const bg = style === 'night' ? GTAVI_MAP_CONFIG.nightBackground : GTAVI_MAP_CONFIG.dayBackground;
    const url =
      style === 'night'
        ? `pmtiles://${new URL('assets/tiles/night_v3.pmtiles', document.baseURI).href}`
        : `pmtiles://${new URL('assets/tiles/day_v3.pmtiles', document.baseURI).href}`;

    if (this.map.getLayer('background')) {
      this.map.setPaintProperty('background', 'background-color', bg);
    }

    const src = this.map.getSource('gtavi-tiles') as any;
    if (src && typeof src.setUrl === 'function') {
      src.setUrl(url);
    }

    if (this.native3dLayer && this.map.getLayer(this.native3dLayer.id)) {
      void this.native3dLayer.setTheme(style === 'night' ? 'night' : 'day').then(() => {
        if (this.map && this.native3dLayer && this.map.getLayer('background')) {
          this.map.setPaintProperty('background', 'background-color', this.native3dLayer.backgroundColor);
        }
      });
    }
  }

  // 3D Map Toggle
  async toggle3DMode(): Promise<void> {
    const next = !this.tracking.is3DMode();
    await this.apply3DMode(next, true);
    this.tracking.saveToStorage();
  }

  private async apply3DMode(next: boolean, animate: boolean): Promise<void> {
    if (!this.map) return;
    this.ngZone.run(() => {
      this.tracking.is3DMode.set(next);
      this.error3D.set(null);
    });

    this.native3dAbort?.abort();
    this.native3dAbort = null;

    if (!next) {
      this.hoverWall3dLayer?.setEnabled(false);
      if (this.native3dLayer && this.map.getLayer(this.native3dLayer.id)) {
        this.map.removeLayer(this.native3dLayer.id);
      }
      if (this.map.getLayer('tiles-layer')) {
        this.map.setLayoutProperty('tiles-layer', 'visibility', 'visible');
      }
      const bg =
        this.tracking.selectedTileset() === 'night'
          ? GTAVI_MAP_CONFIG.nightBackground
          : GTAVI_MAP_CONFIG.dayBackground;
      if (this.map.getLayer('background')) {
        this.map.setPaintProperty('background', 'background-color', bg);
      }
      if (animate) {
        this.map.easeTo({ pitch: 0, bearing: 0, duration: 400 });
      } else {
        this.map.jumpTo({ pitch: 0, bearing: 0 });
      }
      this.map.dragRotate.disable();
      return;
    }

    try {
      const theme = this.tracking.selectedTileset() === 'night' ? 'night' : 'day';
      this.ngZone.run(() => this.loading3D.set(true));
      if (!this.native3dLayer) {
        const abort = new AbortController();
        this.native3dAbort = abort;
        this.native3dLayer = await this.native3d.createLayer(abort.signal, theme);
        this.native3dAbort = null;
      } else {
        await this.native3dLayer.setTheme(theme);
      }
      this.native3dLayer.setSsaoMode(this.effectiveSsaoMode());
      this.native3dLayer.setSsaoStrength(this.tracking.ssaoStrength());
      this.native3dLayer.setSsaoHeight(this.tracking.ssaoHeight());
      this.syncGpsToMap();
      this.syncGpsDebugRoads();

      const beforeId = this.map.getLayer('region-boundaries-fill-1')
        ? 'region-boundaries-fill-1'
        : this.map.getLayer('region-labels')
          ? 'region-labels'
          : this.map.getLayer('markers-circle-fallback')
            ? 'markers-circle-fallback'
            : undefined;

      if (!this.map.getLayer(this.native3dLayer.id)) {
        this.map.addLayer(this.native3dLayer, beforeId);
      }
      this.render3dMarkerOverlay();
      if (this.map.getLayer('tiles-layer')) {
        this.map.setLayoutProperty('tiles-layer', 'visibility', 'none');
      }
      if (this.map.getLayer('background')) {
        this.map.setPaintProperty('background', 'background-color', this.native3dLayer.backgroundColor);
      }
      this.map.dragRotate.enable();
      this.hoverWall3dLayer?.setEnabled(true);
      if (animate && this.map.getPitch() < 10) {
        this.map.easeTo({ pitch: 50, duration: 500 });
      } else if (!animate && this.map.getPitch() < 10) {
        this.map.jumpTo({ pitch: 50 });
      }
      this.map.resize();
      this.map.triggerRepaint();
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        this.ngZone.run(() => {
          this.tracking.is3DMode.set(false);
          this.error3D.set('Failed to load 3D map assets.');
        });
        console.error(err);
      }
    } finally {
      this.ngZone.run(() => this.loading3D.set(false));
    }
  }

  setTimeFormat24h(enabled: boolean): void {
    this.tracking.timeFormat24h.set(enabled);
    this.currentTimeLabel.set(this.formatPauseTime());
    this.tracking.saveToStorage();
  }

  private lastAutoTileset: 'game' | 'night' = this.getAutoTilesetForTime();

  private getAutoTilesetForTime(now = new Date()): 'game' | 'night' {
    const hour = now.getHours();
    return hour >= 19 || hour < 7 ? 'night' : 'game';
  }

  private syncAutoDayNightTileset(force = false): void {
    if (!this.tracking.autoDayNight()) return;
    const desired = this.getAutoTilesetForTime();
    if (!force && desired === this.lastAutoTileset) return;
    this.lastAutoTileset = desired;
    if (this.tracking.selectedTileset() !== desired) {
      this.switchTileset(desired);
    }
  }

  setAutoDayNight(enabled: boolean): void {
    this.tracking.autoDayNight.set(enabled);
    this.tracking.saveToStorage();
    if (enabled) {
      this.syncAutoDayNightTileset(true);
    }
  }

  private progressImagesPreloaded = false;

  preloadProgressImages(): void {
    if (this.progressImagesPreloaded) return;
    this.progressImagesPreloaded = true;
    for (const card of PROGRESS_CARDS) {
      if (card.image) {
        const img = new Image();
        img.src = card.image;
      }
    }
  }

  readonly foveatedPreviewActive = signal<boolean>(false);
  private foveatedPreviewTimer: ReturnType<typeof setTimeout> | null = null;

  readonly foveatedPreviewBox = computed<{ w: number; h: number; r: number }>(() => {
    const size = this.tracking.foveatedSize();
    const shape = this.tracking.foveatedShape();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    if (shape === 'circle') {
      const d = Math.round(Math.min(vw, vh) * size * 2);
      return { w: d, h: d, r: Math.round(d * 0.5) };
    }
    const w = Math.round(Math.max(vw * size * 1.15, 140));
    const h = Math.round(Math.max(vh * size * 1.15, 140));
    const r = Math.round(Math.min(w, h) * 0.14);
    return { w, h, r };
  });

  triggerFoveatedPreview(): void {
    this.foveatedPreviewActive.set(true);
    if (this.foveatedPreviewTimer) clearTimeout(this.foveatedPreviewTimer);
    this.foveatedPreviewTimer = setTimeout(() => {
      this.foveatedPreviewActive.set(false);
    }, 1200);
  }

  setFoveatedEffect(effect: 'thin' | 'fade' | 'shrink' | 'off'): void {
    this.tracking.updateFoveatedSetting({ effect });
    this.triggerFoveatedPreview();
  }

  setFoveatedShape(shape: 'rounded-square' | 'circle'): void {
    this.tracking.updateFoveatedSetting({ shape });
    this.triggerFoveatedPreview();
  }

  setFoveatedSize(size: number): void {
    const clamped = Math.min(0.85, Math.max(0.2, Number(size) || 0.5));
    this.tracking.updateFoveatedSetting({ size: clamped });
    this.triggerFoveatedPreview();
  }

  setUnitSystem(unit: 'metric' | 'imperial'): void {
    this.tracking.unitSystem.set(unit);
    this.tracking.saveToStorage();
  }

  formatDistance(meters: number): string {
    if (this.tracking.unitSystem() === 'imperial') {
      const feet = meters * 3.28084;
      return feet >= 5280 ? `${(feet / 5280).toFixed(2)} mi` : `${Math.round(feet)} ft`;
    }
    return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
  }

  effectiveSsaoMode(): 'on' | 'debug' | 'off' {
    if (this.tracking.ssaoMode() === 'off') return 'off';
    return this.tracking.ssaoDebug() ? 'debug' : 'on';
  }

  setSsaoEnabled(enabled: boolean): void {
    this.tracking.ssaoMode.set(enabled ? 'on' : 'off');
    this.native3dLayer?.setSsaoMode(this.effectiveSsaoMode());
    this.tracking.saveToStorage();
  }

  setSsaoDebug(enabled: boolean): void {
    this.tracking.ssaoDebug.set(enabled);
    this.native3dLayer?.setSsaoMode(this.effectiveSsaoMode());
    this.tracking.saveToStorage();
  }

  setSsaoStrength(value: number): void {
    const num = Number(value);
    const clamped = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.175;
    this.tracking.ssaoStrength.set(clamped);
    this.native3dLayer?.setSsaoStrength(clamped);
    this.tracking.saveToStorage();
  }

  setSsaoHeight(value: number): void {
    const num = Number(value);
    const clamped = Number.isFinite(num) ? Math.max(0, num) : 24;
    this.tracking.ssaoHeight.set(clamped);
    this.native3dLayer?.setSsaoHeight(clamped);
    this.tracking.saveToStorage();
  }

  onSsaoWheel(event: WheelEvent, kind: 'strength' | 'height'): void {
    event.preventDefault();
    const up = event.deltaY < 0;
    if (kind === 'strength') {
      const step = event.shiftKey ? 0.01 : 0.005;
      const next = Math.round((this.tracking.ssaoStrength() + (up ? step : -step)) * 1000) / 1000;
      this.setSsaoStrength(Math.max(0, Math.min(1, next)));
    } else {
      const step = event.shiftKey ? 1 : 5;
      const next = Math.round(this.tracking.ssaoHeight() + (up ? step : -step));
      this.setSsaoHeight(Math.max(0, Math.min(1000, next)));
    }
  }

  private getTransformedBoundaries(): GeoJSON.FeatureCollection {
    const raw = this.mapData.regionBoundaries();
    const ox = this.boundsOffsetLng();
    const oy = this.boundsOffsetLat();
    const sx = this.boundsScaleLng();
    const sy = this.boundsScaleLat();
    const rot = this.boundsRotateDeg();
    const hasGlobal = ox !== 0 || oy !== 0 || sx !== 1 || sy !== 1 || rot !== 0;
    const hasPerRegion = this.perRegionTransforms.size > 0;
    if (!hasGlobal && !hasPerRegion) {
      return raw;
    }

    const scanBounds = (coords: any) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const scan = (c: any) => {
        if (typeof c[0] === 'number') {
          if (c[0] < minX) minX = c[0];
          if (c[0] > maxX) maxX = c[0];
          if (c[1] < minY) minY = c[1];
          if (c[1] > maxY) maxY = c[1];
        } else {
          for (const child of c) scan(child);
        }
      };
      scan(coords);
      return {
        cx: Number.isFinite(minX) ? (minX + maxX) / 2 : -0.68,
        cy: Number.isFinite(minY) ? (minY + maxY) / 2 : 0.72,
      };
    };

    let gCx = -0.68;
    let gCy = 0.72;
    if (hasGlobal) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const scanAll = (c: any) => {
        if (typeof c[0] === 'number') {
          if (c[0] < minX) minX = c[0];
          if (c[0] > maxX) maxX = c[0];
          if (c[1] < minY) minY = c[1];
          if (c[1] > maxY) maxY = c[1];
        } else {
          for (const child of c) scanAll(child);
        }
      };
      for (const f of raw.features) {
        if (f.geometry && 'coordinates' in f.geometry) {
          scanAll((f.geometry as any).coordinates);
        }
      }
      gCx = Number.isFinite(minX) ? (minX + maxX) / 2 : -0.68;
      gCy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0.72;
    }

    return {
      type: 'FeatureCollection',
      features: raw.features.map((f) => {
        if (!f.geometry || !('coordinates' in f.geometry)) return f;
        const regId = Number(f.properties?.['id']);
        const regTx = Number.isFinite(regId) ? this.perRegionTransforms.get(regId) : undefined;
        if (!hasGlobal && !regTx) return f;

        let coords = (f.geometry as any).coordinates;
        if (hasGlobal) {
          const gRad = (rot * Math.PI) / 180;
          const gCos = Math.cos(gRad);
          const gSin = Math.sin(gRad);
          const txGlobal = (c: any): any => {
            if (typeof c[0] !== 'number') return c.map(txGlobal);
            const dx = (c[0] - gCx) * sx;
            const dy = (c[1] - gCy) * sy;
            return [gCx + dx * gCos - dy * gSin + ox, gCy + dx * gSin + dy * gCos + oy];
          };
          coords = txGlobal(coords);
        }
        if (
          regTx &&
          (regTx.ox !== 0 || regTx.oy !== 0 || regTx.sx !== 1 || regTx.sy !== 1 || regTx.rot !== 0)
        ) {
          const { cx, cy } = scanBounds(coords);
          const rRad = (regTx.rot * Math.PI) / 180;
          const rCos = Math.cos(rRad);
          const rSin = Math.sin(rRad);
          const txReg = (c: any): any => {
            if (typeof c[0] !== 'number') return c.map(txReg);
            const dx = (c[0] - cx) * regTx.sx;
            const dy = (c[1] - cy) * regTx.sy;
            return [cx + dx * rCos - dy * rSin + regTx.ox, cy + dx * rSin + dy * rCos + regTx.oy];
          };
          coords = txReg(coords);
        }

        return {
          ...f,
          geometry: {
            ...f.geometry,
            coordinates: coords,
          } as GeoJSON.Geometry,
        };
      }),
    };
  }

  private syncBoundsDebugToMap(): void {
    if (!this.map) return;
    const data = this.getTransformedBoundaries();
    const src = this.map.getSource('region-boundaries-source') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (src) {
      src.setData(data);
    }
    const showAll = this.boundsDebugShowAll();
    const targetId = this.boundsDebugTargetId();
    const opacityExpr: any =
      targetId !== null
        ? [
            'case',
            ['==', ['get', 'id'], targetId],
            0.95,
            ['boolean', ['feature-state', 'hover'], false],
            0.9,
            showAll ? 0.35 : 0,
          ]
        : [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            0.9,
            showAll ? 0.45 : 0,
          ];
    const colorPairs: any[] = [];
    for (const [regId, hex] of this.perRegionDebugColors.entries()) {
      colorPairs.push(regId, hex);
    }
    if (targetId !== null && !this.perRegionDebugColors.has(targetId)) {
      colorPairs.push(targetId, '#ff4fa3');
    }
    const colorExpr: any =
      colorPairs.length > 0 ? ['match', ['get', 'id'], ...colorPairs, '#FFFFFF'] : '#FFFFFF';
    for (const id of [
      'region-boundaries-line-1',
      'region-boundaries-line-2',
      'region-boundaries-line-3',
    ]) {
      if (this.map.getLayer(id)) {
        this.map.setPaintProperty(id, 'line-opacity', opacityExpr);
        this.map.setPaintProperty(id, 'line-color', colorExpr);
      }
    }
    this.syncBoundsTransformBox();
    this.map.triggerRepaint();
  }

  private ensureUniqueDebugColor(regionId: number): void {
    if (this.perRegionDebugColors.has(regionId)) return;
    // Golden-angle hue distribution so every edited region gets a distinct, never-reused color
    const hue = (this.debugColorCounter++ * 137.508) % 360;
    const h = hue / 60;
    const c = 0.78;
    const x = c * (1 - Math.abs((h % 2) - 1));
    const m = 0.2;
    let r = 0, g = 0, b = 0;
    if (h < 1) { r = c; g = x; }
    else if (h < 2) { r = x; g = c; }
    else if (h < 3) { g = c; b = x; }
    else if (h < 4) { g = x; b = c; }
    else if (h < 5) { r = x; b = c; }
    else { r = c; b = x; }
    const toHex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
    this.perRegionDebugColors.set(regionId, `#${toHex(r)}${toHex(g)}${toHex(b)}`);
  }

  private clearBoundsTransformHandles(): void {
    for (const mk of this.boundsTransformMarkers) mk.remove();
    this.boundsTransformMarkers = [];
  }

  private getFeatureBBox(feat: GeoJSON.Feature): [number, number, number, number] | null {
    if (!feat.geometry || !('coordinates' in feat.geometry)) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const scan = (c: any) => {
      if (typeof c[0] === 'number') {
        if (c[0] < minX) minX = c[0];
        if (c[0] > maxX) maxX = c[0];
        if (c[1] < minY) minY = c[1];
        if (c[1] > maxY) maxY = c[1];
      } else {
        for (const child of c) scan(child);
      }
    };
    scan((feat.geometry as any).coordinates);
    return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
  }

  private syncBoundsTransformBox(rebuildHandles = true): void {
    if (!this.map) return;
    const boxSrc = this.map.getSource('bounds-debug-box-source') as
      | maplibregl.GeoJSONSource
      | undefined;
    const targetId = this.boundsDebugTargetId();
    if (targetId === null) {
      boxSrc?.setData({ type: 'FeatureCollection', features: [] });
      this.clearBoundsTransformHandles();
      return;
    }

    const data = this.getTransformedBoundaries();
    const feat = data.features.find((f) => Number(f.properties?.['id']) === targetId);
    const bbox = feat ? this.getFeatureBBox(feat) : null;
    if (!bbox) {
      boxSrc?.setData({ type: 'FeatureCollection', features: [] });
      this.clearBoundsTransformHandles();
      return;
    }

    const [minX, minY, maxX, maxY] = bbox;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    boxSrc?.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [minX, minY],
                [maxX, minY],
                [maxX, maxY],
                [minX, maxY],
                [minX, minY],
              ],
            ],
          },
          properties: {},
        },
      ],
    });

    if (!rebuildHandles) return;
    this.clearBoundsTransformHandles();

    const baseFeat = this.mapData
      .regionBoundaries()
      .features.find((f) => Number(f.properties?.['id']) === targetId);
    const baseBBox = baseFeat ? this.getFeatureBBox(baseFeat) : null;
    if (!baseBBox) return;
    const baseW = Math.max(1e-5, baseBBox[2] - baseBBox[0]);
    const baseH = Math.max(1e-5, baseBBox[3] - baseBBox[1]);
    const baseCx = (baseBBox[0] + baseBBox[2]) / 2;
    const baseCy = (baseBBox[1] + baseBBox[3]) / 2;

    // 1. Center Move Handle
    const moveEl = document.createElement('div');
    moveEl.className = 'bounds-move-handle';
    moveEl.title = 'Drag to move region';
    const moveMarker = new maplibregl.Marker({ element: moveEl, draggable: true, anchor: 'center' })
      .setLngLat([cx, cy])
      .addTo(this.map);

    let dragStartCur = { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
    let dragStartLngLat = { lng: cx, lat: cy };
    moveMarker.on('dragstart', () => {
      dragStartCur = this.perRegionTransforms.get(targetId) ?? { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
      dragStartLngLat = moveMarker.getLngLat();
    });
    moveMarker.on('drag', () => {
      const ll = moveMarker.getLngLat();
      const dx = ll.lng - dragStartLngLat.lng;
      const dy = ll.lat - dragStartLngLat.lat;
      this.ensureUniqueDebugColor(targetId);
      this.perRegionTransforms.set(targetId, {
        ...dragStartCur,
        ox: Math.round((dragStartCur.ox + dx) * 10000) / 10000,
        oy: Math.round((dragStartCur.oy + dy) * 10000) / 10000,
      });
      this.syncBoundsDebugOnlyData();
    });
    moveMarker.on('dragend', () => {
      this.syncBoundsTransformBox(true);
    });
    this.boundsTransformMarkers.push(moveMarker);

    // 2. 8 Resize Handles (Photoshop Free Transform style)
    type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
    const handleDefs: Array<{ kind: HandleKind; lng: number; lat: number; xSign: -1 | 0 | 1; ySign: -1 | 0 | 1 }> = [
      { kind: 'nw', lng: minX, lat: maxY, xSign: -1, ySign: 1 },
      { kind: 'n', lng: cx, lat: maxY, xSign: 0, ySign: 1 },
      { kind: 'ne', lng: maxX, lat: maxY, xSign: 1, ySign: 1 },
      { kind: 'e', lng: maxX, lat: cy, xSign: 1, ySign: 0 },
      { kind: 'se', lng: maxX, lat: minY, xSign: 1, ySign: -1 },
      { kind: 's', lng: cx, lat: minY, xSign: 0, ySign: -1 },
      { kind: 'sw', lng: minX, lat: minY, xSign: -1, ySign: -1 },
      { kind: 'w', lng: minX, lat: cy, xSign: -1, ySign: 0 },
    ];

    for (const h of handleDefs) {
      const el = document.createElement('div');
      el.className = 'bounds-transform-handle';
      el.title = `Drag to resize (${h.kind.toUpperCase()})`;
      const mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
        .setLngLat([h.lng, h.lat])
        .addTo(this.map);

      let startBBox: [number, number, number, number] = [minX, minY, maxX, maxY];
      mk.on('dragstart', () => {
        const curData = this.getTransformedBoundaries();
        const curFeat = curData.features.find((f) => Number(f.properties?.['id']) === targetId);
        startBBox = (curFeat ? this.getFeatureBBox(curFeat) : null) ?? [minX, minY, maxX, maxY];
      });
      mk.on('drag', () => {
        const ll = mk.getLngLat();
        let nextMinX = startBBox[0];
        let nextMinY = startBBox[1];
        let nextMaxX = startBBox[2];
        let nextMaxY = startBBox[3];
        if (h.xSign === -1) nextMinX = Math.min(ll.lng, nextMaxX - 1e-4);
        if (h.xSign === 1) nextMaxX = Math.max(ll.lng, nextMinX + 1e-4);
        if (h.ySign === -1) nextMinY = Math.min(ll.lat, nextMaxY - 1e-4);
        if (h.ySign === 1) nextMaxY = Math.max(ll.lat, nextMinY + 1e-4);

        const nextSx = Math.round(((nextMaxX - nextMinX) / baseW) * 10000) / 10000;
        const nextSy = Math.round(((nextMaxY - nextMinY) / baseH) * 10000) / 10000;
        const nextOx = Math.round(((nextMinX + nextMaxX) / 2 - baseCx) * 10000) / 10000;
        const nextOy = Math.round(((nextMinY + nextMaxY) / 2 - baseCy) * 10000) / 10000;

        const curReg = this.perRegionTransforms.get(targetId);
        this.ensureUniqueDebugColor(targetId);
        this.perRegionTransforms.set(targetId, {
          ox: nextOx,
          oy: nextOy,
          sx: Math.max(0.1, nextSx),
          sy: Math.max(0.1, nextSy),
          rot: curReg?.rot ?? 0,
        });
        this.syncBoundsDebugOnlyData();
      });
      mk.on('dragend', () => {
        this.syncBoundsTransformBox(true);
      });
      this.boundsTransformMarkers.push(mk);
    }

    // 3. Top Rotation Handle (Photoshop Free Transform)
    const rotHandleLat = maxY + Math.max(0.008, (maxY - minY) * 0.16);
    const rotEl = document.createElement('div');
    rotEl.className = 'bounds-rotate-handle';
    rotEl.title = 'Drag to rotate region';
    const rotMk = new maplibregl.Marker({ element: rotEl, draggable: true, anchor: 'center' })
      .setLngLat([cx, rotHandleLat])
      .addTo(this.map);

    let rotStartAngle = 0;
    let rotStartBase = { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
    rotMk.on('dragstart', () => {
      rotStartBase = this.perRegionTransforms.get(targetId) ?? { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
      const ll = rotMk.getLngLat();
      rotStartAngle = Math.atan2(ll.lat - cy, ll.lng - cx);
    });
    rotMk.on('drag', () => {
      const ll = rotMk.getLngLat();
      const angle = Math.atan2(ll.lat - cy, ll.lng - cx);
      const deltaDeg = ((angle - rotStartAngle) * 180) / Math.PI;
      const nextRot = Math.round((rotStartBase.rot + deltaDeg) * 100) / 100;
      this.ensureUniqueDebugColor(targetId);
      this.perRegionTransforms.set(targetId, { ...rotStartBase, rot: nextRot });
      this.syncBoundsDebugOnlyData();
    });
    rotMk.on('dragend', () => {
      this.syncBoundsTransformBox(true);
    });
    this.boundsTransformMarkers.push(rotMk);
  }

  private syncBoundsDebugOnlyData(): void {
    if (!this.map) return;
    const data = this.getTransformedBoundaries();
    const src = this.map.getSource('region-boundaries-source') as
      | maplibregl.GeoJSONSource
      | undefined;
    src?.setData(data);
    this.syncBoundsDebugColors();
    this.syncBoundsTransformBox(false);
    this.map.triggerRepaint();
  }

  private syncBoundsDebugColors(): void {
    if (!this.map) return;
    const targetId = this.boundsDebugTargetId();
    const colorPairs: any[] = [];
    for (const [regId, hex] of this.perRegionDebugColors.entries()) {
      colorPairs.push(regId, hex);
    }
    if (targetId !== null && !this.perRegionDebugColors.has(targetId)) {
      colorPairs.push(targetId, '#ff4fa3');
    }
    const colorExpr: any =
      colorPairs.length > 0 ? ['match', ['get', 'id'], ...colorPairs, '#FFFFFF'] : '#FFFFFF';
    for (const id of [
      'region-boundaries-line-1',
      'region-boundaries-line-2',
      'region-boundaries-line-3',
    ]) {
      if (this.map.getLayer(id)) {
        this.map.setPaintProperty(id, 'line-color', colorExpr);
      }
    }
  }

  activeBoundsDebugParam(kind: 'ox' | 'oy' | 'sx' | 'sy' | 'rot'): number {
    const targetId = this.boundsDebugTargetId();
    if (targetId !== null) {
      const reg = this.perRegionTransforms.get(targetId) ?? { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
      return kind === 'ox'
        ? reg.ox
        : kind === 'oy'
          ? reg.oy
          : kind === 'sx'
            ? reg.sx
            : kind === 'sy'
              ? reg.sy
              : reg.rot;
    }
    return kind === 'ox'
      ? this.boundsOffsetLng()
      : kind === 'oy'
        ? this.boundsOffsetLat()
        : kind === 'sx'
          ? this.boundsScaleLng()
          : kind === 'sy'
            ? this.boundsScaleLat()
            : this.boundsRotateDeg();
  }

  selectBoundsDebugTarget(rawVal: string | number | null): void {
    const id = rawVal === null || rawVal === '' || rawVal === 'all' ? null : Number(rawVal);
    const validId = id !== null && Number.isFinite(id) ? id : null;
    this.boundsDebugTargetId.set(validId);
    if (validId !== null && this.map) {
      const reg = this.boundsDebugRegions().find((r) => r.id === validId);
      if (reg) {
        const zoom = reg.level <= 1 ? 10.2 : reg.level === 2 ? 11.8 : 13.4;
        this.map.flyTo({ center: [reg.centerX, reg.centerY], zoom, duration: 450 });
      }
    }
    this.syncBoundsDebugToMap();
  }

  setBoundsDebugParam(
    kind: 'ox' | 'oy' | 'sx' | 'sy' | 'rot',
    value: number
  ): void {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    const targetId = this.boundsDebugTargetId();
    if (targetId !== null) {
      this.ensureUniqueDebugColor(targetId);
      const cur = this.perRegionTransforms.get(targetId) ?? { ox: 0, oy: 0, sx: 1, sy: 1, rot: 0 };
      const next = { ...cur };
      if (kind === 'ox') next.ox = num;
      else if (kind === 'oy') next.oy = num;
      else if (kind === 'sx') next.sx = Math.max(0.1, num);
      else if (kind === 'sy') next.sy = Math.max(0.1, num);
      else next.rot = num;
      this.perRegionTransforms.set(targetId, next);
    } else {
      if (kind === 'ox') this.boundsOffsetLng.set(num);
      else if (kind === 'oy') this.boundsOffsetLat.set(num);
      else if (kind === 'sx') this.boundsScaleLng.set(Math.max(0.1, num));
      else if (kind === 'sy') this.boundsScaleLat.set(Math.max(0.1, num));
      else this.boundsRotateDeg.set(num);
    }
    this.syncBoundsDebugToMap();
  }

  onBoundsDebugWheel(
    event: WheelEvent,
    kind: 'ox' | 'oy' | 'sx' | 'sy' | 'rot'
  ): void {
    event.preventDefault();
    const up = event.deltaY < 0;
    const isOffset = kind === 'ox' || kind === 'oy';
    const step =
      kind === 'rot'
        ? event.shiftKey
          ? 0.1
          : 0.5
        : isOffset
          ? event.shiftKey
            ? 0.0002
            : 0.002
          : event.shiftKey
            ? 0.001
            : 0.01;
    const cur = this.activeBoundsDebugParam(kind);
    const next = Math.round((cur + (up ? step : -step)) * 10000) / 10000;
    this.setBoundsDebugParam(kind, next);
  }

  toggleBoundsDebugShowAll(): void {
    this.boundsDebugShowAll.set(!this.boundsDebugShowAll());
    this.syncBoundsDebugToMap();
  }

  resetBoundsDebug(): void {
    const targetId = this.boundsDebugTargetId();
    if (targetId !== null) {
      this.perRegionTransforms.delete(targetId);
    } else {
      this.boundsOffsetLng.set(0);
      this.boundsOffsetLat.set(0);
      this.boundsScaleLng.set(1);
      this.boundsScaleLat.set(1);
      this.boundsRotateDeg.set(0);
      this.perRegionTransforms.clear();
    }
    this.syncBoundsDebugToMap();
  }

  downloadTransformedBoundaries(): void {
    const json = JSON.stringify(this.getTransformedBoundaries(), null, 2) + '\n';
    const blob = new Blob([json], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'region-boundaries.geojson';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  jumpToBoundsDebugAnchor(anchor: 'nw' | 'ne' | 'center' | 'south'): void {
    if (!this.map) return;
    const targets: Record<'nw' | 'ne' | 'center' | 'south', { center: [number, number]; zoom: number }> = {
      nw: { center: [-0.855, 0.87], zoom: 13 },
      ne: { center: [-0.61, 1.145], zoom: 13.5 },
      center: { center: [-0.454, 0.674], zoom: 14 },
      south: { center: [-0.635, 0.315], zoom: 13 },
    };
    const t = targets[anchor];
    this.map.flyTo({ center: t.center, zoom: t.zoom, duration: 500 });
  }

  private syncMapDebugTransform(): void {
    this.native3dLayer?.setDebugTransform(
      this.mapOffsetLng(),
      this.mapOffsetLat(),
      this.mapScaleLng(),
      this.mapScaleLat()
    );
  }

  setMapDebugParam(kind: 'ox' | 'oy' | 'sx' | 'sy', value: number): void {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    if (kind === 'ox') this.mapOffsetLng.set(num);
    else if (kind === 'oy') this.mapOffsetLat.set(num);
    else if (kind === 'sx') this.mapScaleLng.set(Math.max(0.1, num));
    else this.mapScaleLat.set(Math.max(0.1, num));
    this.syncMapDebugTransform();
  }

  onMapDebugWheel(event: WheelEvent, kind: 'ox' | 'oy' | 'sx' | 'sy'): void {
    event.preventDefault();
    const up = event.deltaY < 0;
    const isOffset = kind === 'ox' || kind === 'oy';
    const step = isOffset ? (event.shiftKey ? 0.0002 : 0.002) : event.shiftKey ? 0.001 : 0.01;
    const cur =
      kind === 'ox'
        ? this.mapOffsetLng()
        : kind === 'oy'
          ? this.mapOffsetLat()
          : kind === 'sx'
            ? this.mapScaleLng()
            : this.mapScaleLat();
    const next = Math.round((cur + (up ? step : -step)) * 10000) / 10000;
    this.setMapDebugParam(kind, next);
  }

  resetMapDebug(): void {
    this.mapOffsetLng.set(0);
    this.mapOffsetLat.set(0);
    this.mapScaleLng.set(1);
    this.mapScaleLat.set(1);
    this.syncMapDebugTransform();
  }

  // Wildlife Selection
  clearSelectedWildlife(): void {
    this.selectedWildlifeKey.set(null);
    this.wildlifeCount.set(0);
    this.selectedWildlifeCoords = [];
    const src = this.map?.getSource('wildlife-source') as maplibregl.GeoJSONSource | undefined;
    src?.setData({ type: 'FeatureCollection', features: [] });
  }

  focusSelectedWildlife(): void {
    if (!this.map || this.selectedWildlifeCoords.length === 0) return;
    if (this.selectedWildlifeCoords.length === 1) {
      this.map.flyTo({
        center: this.selectedWildlifeCoords[0],
        zoom: Math.max(this.map.getZoom(), 12.8),
        duration: 650,
      });
      return;
    }
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    for (const [lng, lat] of this.selectedWildlifeCoords) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
    this.map.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: 90, maxZoom: 13.2, duration: 650 }
    );
  }

  async selectWildlife(speciesKey: string): Promise<void> {
    if (!this.map) return;
    const src = this.map.getSource('wildlife-source') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    if (this.selectedWildlifeKey() === speciesKey) {
      this.clearSelectedWildlife();
      return;
    }

    this.selectedWildlifeKey.set(speciesKey);
    const coords = await this.mapData.loadWildlifeSpecies(speciesKey);
    if (this.selectedWildlifeKey() !== speciesKey) return;
    this.selectedWildlifeCoords = coords;
    this.wildlifeCount.set(coords.length);
    src.setData({
      type: 'FeatureCollection',
      features: coords.map((c) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: c },
        properties: {},
      })),
    });
    this.focusSelectedWildlife();
  }

  // Sidebar Category Helpers
  categoriesForSection(sectionKey: string): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === sectionKey)
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  poiCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'locations' && c.groupKey === 'points_of_interest')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  shopLocationCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'locations' && c.groupKey === 'locations')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  styleLocationCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'locations' && c.groupKey === 'style')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  foodDrinkLocationCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'locations' && c.groupKey === 'food_drink')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  otherLocationCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter(
        (c) =>
          c.sectionKey === 'locations' &&
          !['points_of_interest', 'locations', 'style', 'food_drink'].includes(c.groupKey)
      )
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  robberyTargetCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'robberies' && c.groupKey === 'robberies')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  gangCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'robberies' && c.groupKey === 'illegal_operations')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  dropoffCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter(
        (c) =>
          c.sectionKey === 'robberies' &&
          (c.groupKey === 'goods_dropoffs' || c.groupKey === 'vehicle_dropoffs')
      )
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  cardCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === 'collections' && c.groupKey === 'collectible_cards')
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  categoriesByGroup(sectionKey: string, groupKey: string): MapCategory[] {
    return this.mapData
      .categories()
      .filter((c) => c.sectionKey === sectionKey && c.groupKey === groupKey)
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  transportCategories(): MapCategory[] {
    return this.categoriesByGroup('locations', 'vehicles');
  }

  wainkCategories(): MapCategory[] {
    return this.categoriesByGroup('collections', 'waink_locations');
  }

  explorationCategories(): MapCategory[] {
    return this.categoriesByGroup('collections', 'exploration');
  }

  nonCardCollectionCategories(): MapCategory[] {
    return this.mapData
      .categories()
      .filter(
        (c) =>
          c.sectionKey === 'collections' &&
          !['waink_locations', 'exploration', 'collectible_cards'].includes(c.groupKey)
      )
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  isGroupAllVisible(categories: MapCategory[]): boolean {
    const vis = this.tracking.visibleCategoriesSet();
    return categories.length > 0 && categories.every((c) => vis.has(c.key));
  }

  isGroupAnyVisible(categories: MapCategory[]): boolean {
    const vis = this.tracking.visibleCategoriesSet();
    return categories.some((c) => vis.has(c.key));
  }

  toggleCategoryGroup(categories: MapCategory[]): void {
    this.tracking.toggleGroupCategories(categories.map((c) => c.key));
  }

  toggleVehicleTypeExpanded(groupKey: string): void {
    this.expandedVehicleTypes.update((m) => ({ ...m, [groupKey]: !m[groupKey] }));
  }

  hideAllVehicleCategories(): void {
    const vehicleKeys = new Set(this.categoriesForSection('vehicles').map((c) => c.key));
    const current = this.tracking.activeProfile()?.visibleCategories ?? [];
    const remaining = current.filter((k) => !vehicleKeys.has(k));
    this.tracking.showAllCategories(remaining);
  }

  openCategoryChecklist(categoryKey: string): void {
    this.checklistCategory.set(categoryKey);
    this.checklistOpen.set(true);
  }

  checklistItemLabel(ck: string): string {
    const suffix = ck.split(':').pop() || ck;
    const i18nKey = `ui.popup.robbery_${suffix.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase())}`;
    if (this.i18n.has(i18nKey)) return this.i18n.t(i18nKey);
    return suffix
      .replace(/([A-Z])/g, ' $1')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
  }

  categoryLabel(categoryKey: string): string {
    return (
      this.mapData.categories().find((c) => c.key === categoryKey)?.label ||
      this.i18n.t(`base.${categoryKey}.name`, undefined, categoryKey)
    );
  }

  sectionLabel(sectionKey: string): string {
    const labels: Record<string, string> = {
      locations: 'Locations',
      robberies: 'Robberies',
      collections: 'Collections',
      activities: 'Activities',
      'easter-eggs': 'Easter Eggs',
      vehicles: 'Vehicles',
      wildlife: 'Wildlife',
    };
    return labels[sectionKey] || sectionKey;
  }

  subcategoryLabel(groupKey: string): string {
    const labels: Record<string, string> = {
      points_of_interest: 'Points of Interest',
      vehicles: 'Transport and services',
      locations: 'Shops',
      style: 'Style',
      food_drink: 'Food & Drink',
      robberies: 'Targets',
      illegal_operations: 'Gangs & Illegal Operations',
      goods_dropoffs: 'Drop-Offs',
      vehicle_dropoffs: 'Drop-Offs',
      waink_locations: 'WAiNK Locations',
      exploration: 'Exploration',
      collectible_cards: 'Collectible Cards',
      collectables: 'Collectables',
      missions: 'Missions',
      sports: 'Sports',
      activities: 'Side activities',
      stunts: 'Stunts',
      racing: 'Racing',
      random_encounters: 'Random Encounters',
      easter_eggs: 'Easter Eggs',
      wildlife: 'Wildlife',
    };
    if (labels[groupKey]) return labels[groupKey];
    if (groupKey.startsWith('native_vehicle_')) {
      return this.i18n.t(
        `base.${groupKey}.name`,
        undefined,
        groupKey.replace(/^native_vehicle_/, '').replace(/_/g, ' ')
      );
    }
    return this.i18n.t(`base.${groupKey}.name`, undefined, groupKey.replace(/_/g, ' '));
  }

  markerSectionLabel(m: MapMarker): string {
    const cat = this.mapData.categories().find((c) => c.key === m.categoryKey);
    if (cat?.sectionKey) return this.sectionLabel(cat.sectionKey);
    if (m.groupKey === 'wildlife') return this.sectionLabel('wildlife');
    if (m.groupKey.startsWith('native_vehicle')) return this.sectionLabel('vehicles');
    const sec = MAIN_SECTIONS.find((s) => s.groups.includes(m.groupKey));
    return sec ? this.sectionLabel(sec.key) : '';
  }

  markerCategoryHierarchy(m: MapMarker): string {
    const parts: string[] = [];
    const section = this.markerSectionLabel(m);
    const sub = this.subcategoryLabel(m.groupKey);
    const cat = this.categoryLabel(m.categoryKey);
    for (const part of [section, sub, cat]) {
      if (part && parts[parts.length - 1]?.toLowerCase() !== part.toLowerCase()) {
        parts.push(part);
      }
    }
    return parts.join(' › ');
  }

  wildlifeLabel(speciesKey: string): string {
    for (const g of this.mapData.wildlifeGroups()) {
      const sp = g.species.find((s) => s.key === speciesKey);
      if (sp) return sp.label;
    }
    return speciesKey;
  }

  toggleSection(key: string): void {
    this.expandedSections.update((s) => ({ ...s, [key]: !s[key] }));
  }

  toggleWildlifeGroup(key: string): void {
    this.expandedWildlifeGroups.update((s) => ({ ...s, [key]: !s[key] }));
  }

  showAllCategories(): void {
    this.tracking.showAllCategories(this.mapData.categories().map((c) => c.key));
  }

  flyToMarker(marker: MapMarker): void {
    this.selectedMarker.set(marker);
    this.quickJumpOpen.set(false);
    this.checklistOpen.set(false);
    this.map?.flyTo({ center: [marker.lng, marker.lat], zoom: 16 });
  }

  copyMarkerLink(marker: MapMarker): void {
    const url = `${window.location.origin}${window.location.pathname}?marker=${encodeURIComponent(marker.key)}`;
    void navigator.clipboard?.writeText(url);
    this.copiedLink.set(true);
    setTimeout(() => this.copiedLink.set(false), 1800);
  }

  private async preloadSidebarIcons(): Promise<void> {
    const uniqueIcons = [...new Set(this.mapData.categories().map((c) => c.icon).filter(Boolean))];
    const entries = await Promise.all(
      uniqueIcons.map(async (iconId) => [iconId, await this.blipIcons.getSidebarIconUrl(iconId)] as const)
    );
    this.sidebarIconUrls.set(Object.fromEntries(entries));
  }

  sidebarIconUrl(iconId: string): string {
    const cached = this.sidebarIconUrls()[iconId];
    if (cached) return cached;
    const base = iconId.split('--tint-')[0];
    return `assets/images/icons/${base}.png`;
  }

  getScreenshotUrl(screenshot: string): string {
    if (/^https?:\/\//.test(screenshot)) return screenshot;
    return `assets/${screenshot}`;
  }

  onScreenshotError(event: Event, screenshot: string): void {
    const img = event.target as HTMLImageElement;
    if (!img || img.dataset['fallbackTried']) return;
    img.dataset['fallbackTried'] = '1';
    if (screenshot.startsWith('media/gtavi/')) {
      img.src = `https://map-tiles.b-cdn.net/${screenshot}`;
    }
  }

  // Language Change
  async onLanguageChange(lang: string): Promise<void> {
    this.tracking.language.set(lang);
    this.tracking.saveToStorage();
    await this.i18n.setLanguage(lang);
    this.mapData.rebuildLocalizedData();
  }

  // Custom Marker Editor
  openAddMarkerFromContext(): void {
    const ctx = this.contextMenuPos();
    if (!ctx) return;
    this.contextMenuPos.set(null);
    this.editingMarkerKey.set(null);
    this.markerFormTitle.set('');
    this.markerFormDesc.set('');
    this.markerFormIcon.set(this.mapData.markerIcons()[3] || 'radar_poi');
    this.markerFormBg.set('circle');
    this.markerFormColor.set('#ff4fa3');
    this.markerFormScale.set(0.45);
    this.markerFormLng.set(ctx.lng);
    this.markerFormLat.set(ctx.lat);
    this.markerEditorOpen.set(true);
  }

  openEditCustomMarker(cm: CustomMarker): void {
    this.editingMarkerKey.set(cm.key);
    this.markerFormTitle.set(cm.title);
    this.markerFormDesc.set(cm.description);
    this.markerFormIcon.set(cm.icon);
    this.markerFormBg.set(cm.background);
    this.markerFormColor.set(cm.color);
    this.markerFormScale.set(cm.scale);
    this.markerFormLng.set(cm.lng);
    this.markerFormLat.set(cm.lat);
    this.markerEditorOpen.set(true);
  }

  saveCustomMarkerForm(): void {
    const title = this.markerFormTitle().trim();
    if (!title) return;
    const editingKey = this.editingMarkerKey();
    if (editingKey) {
      const existing = this.tracking.customMarkers().find((m) => m.key === editingKey);
      if (existing) {
        this.tracking.updateCustomMarker({
          ...existing,
          title,
          description: this.markerFormDesc().trim(),
          icon: this.markerFormIcon(),
          background: this.markerFormBg(),
          color: this.markerFormColor(),
          scale: this.markerFormScale(),
        });
      }
    } else {
      this.tracking.addCustomMarker({
        title,
        description: this.markerFormDesc().trim(),
        icon: this.markerFormIcon(),
        background: this.markerFormBg(),
        color: this.markerFormColor(),
        scale: this.markerFormScale(),
        lng: this.markerFormLng(),
        lat: this.markerFormLat(),
      });
    }
    this.markerEditorOpen.set(false);
  }

  deleteEditingCustomMarker(): void {
    const k = this.editingMarkerKey();
    if (k) {
      this.tracking.deleteCustomMarker(k);
    }
    this.markerEditorOpen.set(false);
  }

  // PS5 Save File Import (SARC0000 - SARC0014)
  async handleSaveFile(file: File): Promise<void> {
    if (file.size > MAX_SAVE_BYTES) {
      this.showToast('Save file exceeds 32 MB limit.', true);
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await this.saveParser.parseSaveBytes(bytes, file.name);
      this.pendingSaveResult = res;

      let added = 0;
      let removed = 0;
      const col = this.tracking.collectedMarkersMap();
      const chk = this.tracking.checklistCompletedMap();
      for (const [k, v] of res.markers) {
        if (!!col[k] !== v) v ? added++ : removed++;
      }
      for (const [k, v] of res.checklist) {
        if (!!chk[k] !== v) v ? added++ : removed++;
      }

      this.saveFileName.set(file.name);
      this.saveAddedCount.set(added);
      this.saveRemovedCount.set(removed);
      this.saveSummaryRows.set(
        [...res.counts.entries()]
          .map(([cat, entry]) => ({
            label: this.i18n.t(`base.${cat}.name`, undefined, cat),
            value: `${entry.done} / ${entry.total}`,
          }))
          .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
      );
      this.saveDialogOpen.set(true);
    } catch (err: any) {
      const msg =
        err?.message && String(err.message).includes('ASAV')
          ? String(err.message)
          : this.i18n.t('ui.save_import.invalid_sarc', undefined, 'Invalid or unsupported GTA VI save file.');
      this.showToast(msg, true);
    }
  }

  applyPendingSave(): void {
    if (this.pendingSaveResult) {
      this.tracking.applySaveProgress(this.pendingSaveResult);
      this.tracking.setSaveDetails(this.pendingSaveResult.details ?? null);
      this.pendingSaveResult = null;
      this.saveDialogOpen.set(false);
      this.showToast('GTA VI save progress applied!', false);
    }
  }

  clearLoadedSave(): void {
    this.pendingSaveResult = null;
    this.tracking.setSaveDetails(null);
    this.showToast('Save data removed.', false);
  }

  onSaveFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.handleSaveFile(file);
  }

  onStorageFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    void file.text().then((txt) => {
      this.pendingImportJson = txt;
      this.confirmDialog.set('import-storage');
    });
  }

  confirmModalAction(): void {
    const dlg = this.confirmDialog();
    this.confirmDialog.set(null);
    if (dlg === 'reset-progress') {
      this.tracking.resetProgressKeepingCustomMarkers();
      this.showToast('Progress reset (custom markers kept).', false);
    } else if (dlg === 'clear-markers') {
      this.tracking.clearCustomMarkers();
      this.showToast('All custom markers removed.', false);
    } else if (dlg === 'import-storage' && this.pendingImportJson) {
      const res = this.tracking.importFromJsonString(this.pendingImportJson, 'replace');
      this.pendingImportJson = null;
      this.showToast(res.message, !res.success);
    }
  }

  private showToast(text: string, isError: boolean): void {
    this.statusToast.set({ text, isError });
    setTimeout(() => this.statusToast.set(null), 3500);
  }

  // Drag & Drop Save File
  @HostListener('window:dragover', ['$event'])
  onWindowDragOver(e: DragEvent): void {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      this.saveDragOver.set(true);
    }
  }

  @HostListener('window:dragleave', ['$event'])
  onWindowDragLeave(e: DragEvent): void {
    if (e.relatedTarget === null) {
      this.saveDragOver.set(false);
    }
  }

  @HostListener('window:drop', ['$event'])
  onWindowDrop(e: DragEvent): void {
    e.preventDefault();
    this.saveDragOver.set(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json')) {
      void file.text().then((txt) => {
        this.pendingImportJson = txt;
        this.confirmDialog.set('import-storage');
      });
    } else {
      void this.handleSaveFile(file);
    }
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      this.quickJumpOpen.update((v) => !v);
      return;
    }
    if (e.key === 'Escape') {
      this.quickJumpOpen.set(false);
      this.aboutOpen.set(false);
      this.checklistOpen.set(false);
      this.lightboxUrl.set(null);
      this.contextMenuPos.set(null);
      this.markerEditorOpen.set(false);
      this.confirmDialog.set(null);
      this.saveDialogOpen.set(false);
    }
    if (e.altKey && e.key >= '1' && e.key <= '9') {
      const idx = Number(e.key) - 1;
      const preset = this.tracking.presets()[idx];
      if (preset) {
        e.preventDefault();
        this.tracking.applyPreset(preset);
      }
    }
  }
}
