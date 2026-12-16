export interface DatasetManifestEntry {
  id: string;
  path: string;
  mode: string;
  type: 'generic' | 'native_locations' | 'native_points';
  defaultDescriptionI18nKey?: string;
}

export interface DatasetManifest {
  version: string;
  datasets: DatasetManifestEntry[];
}

export interface RawMarker {
  key: string;
  x: number;
  y: number;
  z?: number;
  i18nKey?: string;
  i18nNamespace?: string;
  icon?: string;
  icons?: string[];
  color?: string | number;
  scale?: number;
  screenshot?: string;
  collectible?: boolean;
  defaultDescriptionI18nKey?: string;
  mapRegion?: string;
  checklist?: string[];
  [extra: string]: unknown;
}

export interface RawCategory {
  key: string;
  group?: string;
  icon?: string;
  icons?: string[];
  color?: string | number;
  scale?: number;
  collectible?: boolean;
  collectionSize?: number;
  mapRegion?: string;
  i18nKey?: string;
  i18nNamespace?: string;
  markerNameI18nKey?: string;
  defaultDescriptionI18nKey?: string;
  modes?: string[];
  markers: RawMarker[];
}

export interface MapMarker {
  key: string;
  categoryKey: string;
  groupKey: string;
  title: string;
  description: string;
  icon: string;
  color?: string | number;
  scale: number;
  x: number;
  y: number;
  z?: number;
  lng: number;
  lat: number;
  collectible: boolean;
  screenshot?: string;
  checklistKeys?: string[];
  userCreated?: boolean;
}

export interface MapCategory {
  key: string;
  groupKey: string;
  sectionKey: string;
  label: string;
  icon: string;
  collectible: boolean;
  collectionSize?: number;
  markers: MapMarker[];
  defaultVisible: boolean;
}

export interface MapSection {
  key: string;
  label: string;
  groups: string[];
  collapsedByDefault?: boolean;
}

export interface RegionItem {
  key: string;
  title?: string;
  titlePt?: string;
  x: number;
  y: number;
  lng: number;
  lat: number;
  minZoom?: number;
  maxZoom?: number;
  importance?: string;
  tier?: string;
  level?: 0 | 1 | 2 | 3;
}

export interface WildlifeSpecies {
  key: string;
  groupKey: string;
  label: string;
  count: number;
  note?: string;
}

export interface WildlifeHuntingSet {
  id: string;
  badge: string;
  title: string;
  species: WildlifeSpecies[];
}

export interface WildlifeGroup {
  key: string;
  label: string;
  species: WildlifeSpecies[];
  sets?: WildlifeHuntingSet[];
}

export interface CustomMarker {
  key: string;
  title: string;
  description: string;
  icon: string;
  background: string;
  color: string;
  scale: number;
  lng: number;
  lat: number;
  createdAt: string;
}

export interface FilterPreset {
  id: string;
  title: string;
  isDefault?: boolean;
  hotkey?: string;
  categories: string[];
}

export interface UserProfile {
  id: string;
  name: string;
  createdAt: string;
  collectedMarkers: { [key: string]: boolean };
  checklistCompleted: { [key: string]: boolean };
  trackedCategories: string[];
  visibleCategories: string[];
  customMarkers: CustomMarker[];
  presets: FilterPreset[];
  hideCollected: boolean;
}

export interface TrackingExportBundle {
  version: number;
  exportedAt: string;
  app: 'gtavi-map-offline';
  activeProfileId: string;
  profiles: UserProfile[];
  settings?: {
    language: string;
    timeFormat24h?: boolean;
    autoDayNight?: boolean;
    unitSystem?: 'metric' | 'imperial';
    foveatedEffect?: 'thin' | 'fade' | 'shrink' | 'off';
    foveatedShape?: 'rounded-square' | 'circle';
    foveatedSize?: number;
    foveatedByDevice?: {
      desktop?: {
        effect?: 'thin' | 'fade' | 'shrink' | 'off';
        shape?: 'rounded-square' | 'circle';
        size?: number;
      };
      mobile?: {
        effect?: 'thin' | 'fade' | 'shrink' | 'off';
        shape?: 'rounded-square' | 'circle';
        size?: number;
      };
    };
    tileset: 'game' | 'night';
    always3DMode?: boolean;
    is3DMode?: boolean;
    ssaoMode?: 'on' | 'debug' | 'off';
    ssaoDebug?: boolean;
    markerSize: number;
    regionLabelsEnabled: boolean;
    regionBoundsTimeout?: boolean;
    spiderfyEnabled: boolean;
    showCustomization?: boolean;
    showImportExport?: boolean;
    mapCenter?: [number, number];
    mapZoom?: number;
    mapPitch?: number;
    mapBearing?: number;
    ssaoStrength?: number;
    ssaoHeight?: number;
    expandedSections?: { [key: string]: boolean };
    expandedSubsections?: { [key: string]: boolean };
    expandedWildlifeGroups?: { [key: string]: boolean };
    expandedVehicleTypes?: { [key: string]: boolean };
  };
}

export interface SaveCountEntry {
  done: number;
  total: number;
  linked?: number;
  locations?: string[];
}

export interface CharacterSaveProfile {
  name: string;
  fullName: string;
  pocketCash?: number;
  moneyEarned?: number;
  timePlayedMs?: number;
  timeInCombatMs?: number;
  strengthLevelUps?: number;
  cardioLevelUps?: number;
  focusLevelUps?: number;
  gymExercises?: number;
  robberiesCommitted?: number;
  cleanRobberies?: number;
  vehiclesStolen?: number;
  stealthTakedowns?: number;
  timesWanted?: number;
  crimesReported?: number;
  totalAccuracyPct?: number;
  favoriteVehicle?: string;
  favoriteWeapon?: string;
}

export interface SaveStoryDetails {
  title: string;
  savedAt: number;
  verified: boolean;
  blocks: number;
  storyCompletionPct?: number;
  overallCompletionPct?: number;
  timePlayedMs?: number;
  timeTogetherMs?: number;
  robberiesTogether?: number;
  gangOpsTogether?: number;
  money: {
    jason?: number;
    lucia?: number;
    checking?: number;
    savings?: number;
  };
  activity: {
    wanted?: number;
    deaths?: number;
    shots?: number;
    fish?: number;
  };
  jason: CharacterSaveProfile;
  lucia: CharacterSaveProfile;
  vehicles: { model: string; plate: string }[];
  books: { name: string; status: string }[];
  guns: { owner: string; name: string; status: string }[];
  stats: { label: string; value: number | string | boolean }[];
}

export interface SaveProgressResult {
  markers: Map<string, boolean>;
  checklist: Map<string, boolean>;
  counts: Map<string, SaveCountEntry>;
  details?: SaveStoryDetails;
}
