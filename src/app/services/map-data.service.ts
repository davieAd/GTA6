import { Injectable, inject, signal } from '@angular/core';
import type * as GeoJSON from 'geojson';
import {
  DatasetManifest,
  MapCategory,
  MapMarker,
  MapSection,
  RawCategory,
  RegionItem,
  WildlifeGroup,
  WildlifeHuntingSet,
  WildlifeSpecies,
} from '../models/gtavi-map.model';
import { gameWorldToLngLat } from '../utils/coordinates';
import { BlipIconService } from './blip-icon.service';
import { I18nService } from './i18n.service';

export const BRET_HUNTING_SETS: { id: string; badge: string; title: string; species: string[] }[] = [
  {
    id: 'hunting-1',
    badge: 'Hunting 1',
    title: 'Adrenal Glands and Venison',
    species: ['deer_whitetailed'],
  },
  {
    id: 'hunting-2',
    badge: 'Hunting 2',
    title: 'Hog Endocrine Glands',
    species: ['turkey_wild_male_rare_white', 'skunk_easternspotted', 'boar_wild'],
  },
  {
    id: 'hunting-3',
    badge: 'Hunting 3',
    title: 'Cane Toad Venom Glands',
    species: ['toad_cane', 'nutria', 'monitor_nile'],
  },
  {
    id: 'hunting-4',
    badge: 'Hunting 4',
    title: 'Rattlesnake Venom and an Armadillo Shell',
    species: ['fox_americanred_rare_golden', 'snake_easterndiamondbackrattle', 'armadillo_ninebanded'],
  },
  {
    id: 'hunting-5',
    badge: 'Hunting 5',
    title: 'Black Fur and Predator Glands',
    species: ['coyote_rare_black', 'fox_gray_rare_black', 'panther_florida_rare_black'],
  },
  {
    id: 'hunting-6',
    badge: 'Hunting 6',
    title: 'Crocodile Meat and Cottonmouth Glands',
    species: ['crocodile_american', 'snake_cottonmouth', 'rabbit_marsh'],
  },
  {
    id: 'hunting-7',
    badge: 'Hunting 7',
    title: 'White Fur and Feathers',
    species: ['raccoon_northern_rare_albino', 'goose_canada', 'otter_river_rare_white'],
  },
  {
    id: 'hunting-8',
    badge: 'Hunting 8',
    title: 'Boar Meat and Bear Meat',
    species: ['opossum_virginia', 'boar_rare_spotted', 'bear_americanblack'],
  },
  {
    id: 'hunting-9',
    badge: 'Hunting 9',
    title: 'Turtle Shells and Iguana Genes',
    species: ['turtle_rare_gulfcoast', 'iguana_green_rare_blue', 'bobcat_florida_rare_black'],
  },
  {
    id: 'hunting-10',
    badge: 'Hunting 10',
    title: 'Musk Glands and Gator Skin',
    species: ['muskrat_roundtailed', 'alligator_rare_albino', 'duck_rare_colorful'],
  },
  {
    id: 'hunting-11',
    badge: 'Hunting 11',
    title: 'Iguana Glands and Turtle Meat',
    species: ['iguana_green_rare_red', 'turtle_softshell', 'deer_whitetailed_male_rare_piebald'],
  },
  {
    id: 'hunting-12',
    badge: 'Hunting 12',
    title: 'Rare Pelts and Rarer Glands',
    species: ['coyote_rare_northernsilver', 'rabbit_rare_whiteblack', 'caiman_spectacled_rare_albino'],
  },
  {
    id: 'hunting-13',
    badge: 'Hunting 13',
    title: 'Snapmatic Panther',
    species: ['panther_legendary'],
  },
  {
    id: 'hunting-14',
    badge: 'Hunting 14',
    title: 'Snapmatic Coyote',
    species: ['coyote_legendary'],
  },
  {
    id: 'hunting-15',
    badge: 'Hunting 15',
    title: 'Snapmatic White Fox',
    species: ['fox_legendary'],
  },
];

// shortcut: rare variants without separate game dump files reuse shared parent spawn pools, upgrade if dedicated variant coordinates are dumped
const SPECIES_FILE_FALLBACK: Record<string, string> = {
  duck_rare_colorful: 'duck_mottled',
  iguana_green_rare_red: 'iguana_green_rare_blue',
};

export const WILDLIFE_GROUP_DEFS: { key: string; species: string[] }[] = [
  {
    key: 'unique',
    species: [
      'alligator_golf_course_legendary',
      'alligator_legendary',
      'bear_black_legendary',
      'boar_legendary',
      'coyote_legendary',
      'crocodile_legendary',
      'deer_legendary',
      'fox_legendary',
      'panther_legendary',
    ],
  },
  {
    key: 'hunting',
    species: (
      'alligator_american.armadillo_ninebanded.boar_wild.bobcat_florida.caiman_spectacled.coyote.crocodile_american.deer_whitetailed.duck_mottled.fox_gray.goose_canada.iguana_green.monitor_nile.muskrat_roundtailed.nutria.opossum_virginia.panther_florida.rabbit_marsh.raccoon_northern.snake_kingflorida.bear_americanblack.turtle_floridabox.rabbit_easterncottontail.squirrel_easterngray.skunk_easternspotted.fox_americanred_rare_golden.fox_gray_rare_black.bobcat_florida_rare_black.panther_florida_rare_black.coyote_rare_black.raccoon_northern_rare_albino.caiman_spectacled_rare_albino.turkey_wild.otter_river.snakes_corn.turtle_snapping.turtle_softshell.turkey_wild_male_rare_white.otter_river_rare_white.toad_cane.snake_easterncoral.snake_easterndiamondbackrattle.deer_whitetailed_male_rare_piebald.turtle_rare_gulfcoast.coyote_rare_northernsilver.alligator_rare_albino.iguana_green_rare_blue.duck_rare_colorful.rabbit_rare_whiteblack.boar_rare_spotted.iguana_green_rare_red'
    ).split('.'),
  },
  {
    key: 'fishing',
    species: (
      'barracuda_great.bass_largemouth.chubsucker_lake.cobia.eel_american.grouper_black.grouper_tiger.grunt_bluestriped.hogfish.lionfish_red.parrotfish_stoplight.permit.porgy_littlehead.snapper_yellowtail.snook_common.spadefish_atlantic.sunfish_redbreast.tarpon_atlantic.eel_greenmoray.eel_spottedmoray.mackerel_atlanticspanish.dolphinfish_common.herring_atlanticthread.drum_black.bluegill_generic.sugarfish.catfish_channel.jack_greateramber.gar_florida.snapper_northern_red.pickerel_redfin.bass_rocksea.salt_fish.bass_striped.tuna_yellowfin'
    ).split('.'),
  },
  {
    key: 'mammals',
    species: [
      'cattle_holstein', 'chimpanzee_western', 'goat_alpine', 'mouse_house', 'rat_brown', 'tiger',
      'fox_americanred', 'bat_bigbrown', 'sheep_gulfcoast', 'orca', 'pig_americanyorkshire',
      'horse', 'monkey_capuchin', 'macaque_rhesus',
    ],
  },
  {
    key: 'cats_dogs',
    species: (
      'dog_boxer.dog_carolina.dog_catahoulacur.dog_chihuahua.dog_maltese.dog_rottweiler.cat_americanshorthair.dog_americanfoxhound.dog_australianshepherd.dog_belgianmalinois.dog_bordercollie.dog_dobermanpinscher.dog_frenchbulldog.dog_germanshepherd.dog_labradorretriever.dog_yorkshireterrier.dog_pitbullterrier.dog_poodle.cat_balinese.cat_bengal.cat_blotchedtabby.cat_bombay.cat_mainecoon.cat_calico.cat_chocolatelonghair.cat_creamlonghair.cat_gingerlonghair.cat_gingertabby.cat_mackereltabby.cat_persian.cat_ragdoll.cat_redtabby.cat_russianblue.cat_stripedtabby'
    ).split('.'),
  },
  {
    key: 'reptiles_amphibians',
    species: [
      'tortoise_gopher', 'toad_southern', 'snake_cottonmouth', 'frog_americanbull',
      'turtle_greensea', 'frog_southernleopard', 'frog_greentree',
    ],
  },
  {
    key: 'birds',
    species: (
      'cardinal_northern.chickadee_carolina.chicken_cubalaya.chicken_leghorn.cormorant_doublecrested.crane_whooping.crow_american.eagle_bald.eagle_golden.egret_great.finch_house.flamingo.frigatebird_magnificent.gannet_northern.heron_tricolored.ibis_glossy.killdeer.loon_common.mockingbird_northern.oriole_baltimore.oriole_orchard.osprey_western.parakeet_monk.parrot_amazonredcrowned.peafowl_indian.pigeon_rock.robin_american.sanderling.sandpiper_spotted.sparrow_house.spoonbill_roseate.stork_wood.swan_trumpeter.tern_caspian.vulture_black.vulture_turkey.woodpecker_redbellied.pelican_easternbrown.falcon_americanperegrine.pelican_americanwhite.jay_floridablue.parrot_blueyellowmacaw.caracara_crested.heron_greatblue.woodpecker_redcockaded.hawk_redshouldered.parrot_scarletmacaw.jay_scrub.oriole_spotbreasted.cockatoo_yellowcrested.seagull_americanherring.seagull_laughing.duck_pekin.gallinule_purple.owl_barn.owl_greathorned.finch_americangold.ibis_americanwhite.anhinga.hawk_redtailed'
    ).split('.'),
  },
  {
    key: 'aquatic',
    species: [
      'carp_koi', 'damselfish_yellowtail', 'dolphin', 'manatee', 'shark_blacktip', 'stingray_atlantic',
      'grouper_atlanticgoliath', 'ray_giantoceanicmanta', 'ray_spottedeagle', 'crab_stone',
      'shark_greathammerhead', 'crab_blueland', 'shark_tiger', 'dolphin_bottlenose', 'whale_humpback',
      'dolphin_shortbeakedcommon', 'whale_sperm', 'tuna_atlanticbluefin', 'sailfish_atlantic',
      'shark_bull', 'jellyfish_moon', 'swordfish_northatlantic', 'shark_nurse', 'jellyfish_manowar',
    ],
  },
  {
    key: 'other',
    species: [
      'snake_pythonburmese', 'duck_mottled_mutated', 'crocodile_american_mutated',
      'pelican_easternbrown_mutated', 'seagull_americanherring_mutated', 'dog_poi_discoufohp',
      'cat_poi_baby', 'dog_poi_badgroom', 'dog_poi_doodled', 'dog_poi_salon', 'dodo',
      'dog_poi_discohh', 'dog_poi_discodho', 'cat_poi_secrepc', 'crab_mutated',
      'cat_poi_discocp', 'polarbear', 'dog_poi_policedressup', 'pig_poi_dress',
      'dog_poi_rainbow', 'dog_poi_cowboy', 'raccoon_poi_leonida', 'raccoon_poi_patriotic',
    ],
  },
];

export const MAIN_SECTIONS: Omit<MapSection, 'label'>[] = [
  {
    key: 'locations',
    groups: ['points_of_interest', 'vehicles', 'locations', 'style', 'food_drink'],
  },
  {
    key: 'robberies',
    groups: ['robberies', 'illegal_operations', 'goods_dropoffs', 'vehicle_dropoffs'],
  },
  {
    key: 'collections',
    groups: ['waink_locations', 'exploration', 'collectible_cards', 'collectables'],
  },
  {
    key: 'activities',
    groups: ['missions', 'sports', 'activities', 'stunts', 'racing', 'random_encounters'],
  },
  {
    key: 'easter-eggs',
    groups: ['easter_eggs'],
    collapsedByDefault: true,
  },
];

const DEFAULT_HIDDEN_GROUPS = new Set([
  'easter_eggs',
  'missions',
  'vehicles',
]);

@Injectable({
  providedIn: 'root',
})
export class MapDataService {
  private readonly i18n = inject(I18nService);
  private readonly blipIcons = inject(BlipIconService);

  readonly markerIcons = signal<string[]>([]);
  readonly categories = signal<MapCategory[]>([]);
  readonly regions = signal<RegionItem[]>([]);
  readonly regionBoundaries = signal<GeoJSON.FeatureCollection>({
    type: 'FeatureCollection',
    features: [],
  });
  readonly wildlifeGroups = signal<WildlifeGroup[]>([]);
  readonly allMarkers = signal<MapMarker[]>([]);
  readonly loaded = signal<boolean>(false);

  private rawCategories: RawCategory[] = [];

  async loadAll(): Promise<void> {
    const [manifestResp, iconsResp, regionsResp, boundariesResp] = await Promise.all([
      fetch('assets/data/datasets.json'),
      fetch('assets/data/marker-icons.json'),
      fetch('assets/data/gtavi/regions.json'),
      fetch('assets/data/gtavi/region-boundaries.geojson').catch(() => null),
    ]);

    const manifest = (await manifestResp.json()) as DatasetManifest;
    const icons = (await iconsResp.json()) as string[];
    this.markerIcons.set(icons);

    const boundaryMetaByTitle = new Map<string, { label: string; level: 0 | 1 | 2 | 3 }>();
    if (boundariesResp?.ok) {
      try {
        const boundaries = (await boundariesResp.json()) as GeoJSON.FeatureCollection;
        if (boundaries?.type === 'FeatureCollection' && Array.isArray(boundaries.features)) {
          this.regionBoundaries.set(boundaries);
          for (const feat of boundaries.features) {
            const props = feat.properties as { title?: string; label?: string; level?: number } | null;
            if (!props?.title || !props.label) continue;
            const norm = props.title.toLowerCase().replace(/[-–—]/g, ' ').replace(/\s+/g, ' ').trim();
            const lvl = (props.level ?? 2) as 0 | 1 | 2 | 3;
            boundaryMetaByTitle.set(norm, { label: props.label, level: lvl });
          }
        }
      } catch {
        // Ignore malformed region-boundaries.geojson
      }
    }

    const labelOverrides: Record<string, { label: string; level: 0 | 1 | 2 | 3 }> = {
      'mount kalaga national park': { label: 'nature', level: 2 },
      'leonida keys': { label: 'nature', level: 2 },
      'south vice dale county': { label: 'area', level: 2 },
      'port vice city': { label: 'district', level: 3 },
      'lake leonida': { label: 'lake', level: 2 },
      'lake tallaloko': { label: 'lake', level: 2 },
      'kalaga reservoir': { label: 'lake', level: 3 },
      'manifest reservoir': { label: 'lake', level: 3 },
      'gulf of leonida': { label: 'water', level: 2 },
      'leonida bay': { label: 'water', level: 2 },
    };

    const rawRegions = await regionsResp.json();
    const districtMarkers = Array.isArray(rawRegions)
      ? rawRegions.find((g: any) => g.key === 'districts')?.markers ?? []
      : [];
    const regionItems: RegionItem[] = districtMarkers.map((r: any) => {
      const [lng, lat] = gameWorldToLngLat(r.x, r.y);
      const rawMinZoom = r.minZoom ?? 10;
      const normTitle = String(r.title || '')
        .toLowerCase()
        .replace(/[-–—]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const matched = labelOverrides[normTitle] ?? boundaryMetaByTitle.get(normTitle);

      let level: 0 | 1 | 2 | 3;
      let tier: string;

      if (matched) {
        level = matched.level;
        tier = matched.label;
      } else {
        const isState = r.key === 'f060edf5' || r.title === 'Leonida';
        const isCounty = !isState && r.importance === 'regional' && r.maxZoom === 11;
        const isDistrictOrPlace = !isState && !isCounty && rawMinZoom >= 12;
        if (isState) {
          level = 0;
          tier = 'state';
        } else if (isCounty) {
          level = 1;
          tier = 'county';
        } else if (isDistrictOrPlace) {
          level = 3;
          tier = rawMinZoom >= 13 ? 'place' : 'district';
        } else {
          level = 2;
          tier = 'area';
        }
      }

      let minZoom: number;
      let maxZoom: number;
      if (level === 0) {
        minZoom = 8;
        maxZoom = 11.6;
      } else if (level === 1) {
        minZoom = 8;
        maxZoom = 11.9;
      } else if (level === 2) {
        minZoom = 10.35;
        maxZoom = 13.15;
      } else {
        minZoom = 12.35;
        maxZoom = 18;
      }

      return {
        key: r.key ?? '',
        title: r.title,
        titlePt: r.titlePt,
        x: r.x,
        y: r.y,
        lng,
        lat,
        minZoom,
        maxZoom,
        importance: r.importance,
        tier: r.tier ?? tier,
        level,
      };
    });
    this.regions.set(regionItems);

    const fetched = await Promise.all(
      manifest.datasets.map(async (ds) => {
        try {
          const resp = await fetch(`assets/${ds.path}`);
          if (!resp.ok) return [];
          const list = (await resp.json()) as RawCategory[];
          return list.map((cat) => ({
            ...cat,
            defaultDescriptionI18nKey: cat.defaultDescriptionI18nKey ?? ds.defaultDescriptionI18nKey,
          }));
        } catch {
          return [];
        }
      })
    );

    this.rawCategories = fetched.flat();
    this.rebuildLocalizedData();
    this.loaded.set(true);
  }

  rebuildLocalizedData(): void {
    const catsByKey = new Map<string, MapCategory>();
    const seenMarkersByCat = new Map<string, Set<string>>();

    for (const rawCat of this.rawCategories) {
      if (!rawCat.markers || rawCat.markers.length === 0) continue;
      const groupKey = rawCat.group ?? 'locations';
      const section =
        MAIN_SECTIONS.find((s) => s.groups.includes(groupKey))?.key ??
        (groupKey.startsWith('native_vehicle') ? 'vehicles' : 'locations');

      const i18nKey = rawCat.i18nKey ?? rawCat.key;
      const catLabel = this.i18n.t(`base.${i18nKey}.name`);
      const isNormalVehicle =
        groupKey.startsWith('native_vehicle') || rawCat.key.startsWith('native_vehicle_');
      const isHelicopter = groupKey === 'native_vehicle_helicopters';
      const isMotorbike = groupKey === 'native_vehicle_motorbikes';
      const isPlane = groupKey === 'native_vehicle_planes';
      const isBoat = groupKey === 'native_vehicle_boats';
      const resolveVehicleIcon = (icon: string): string => {
        if (!isNormalVehicle || icon !== 'standout_vehicles_blip') return icon;
        if (isHelicopter) return 'blip_helicopter';
        if (isMotorbike) return 'blip_motorcycle';
        if (isPlane) return 'blip_plane';
        if (isBoat) return 'blip_boat';
        return 'blip_car';
      };
      const rawCatIcon = rawCat.icon ?? i18nKey;
      const catIconRaw = resolveVehicleIcon(rawCatIcon);
      const catColor = groupKey === 'native_vehicle_unique' && !rawCat.color ? '#77d777' : rawCat.color;
      const catIcon = this.blipIcons.buildIconId(catIconRaw, catColor);
      const defaultVisible = !DEFAULT_HIDDEN_GROUPS.has(groupKey) && !isNormalVehicle;

      let seen = seenMarkersByCat.get(rawCat.key);
      if (!seen) {
        seen = new Set<string>();
        seenMarkersByCat.set(rawCat.key, seen);
      }

      const isRepeatableRobbery = groupKey === 'robberies';
      const mappedMarkers: MapMarker[] = [];
      for (const m of rawCat.markers) {
        if (m['hidden'] || seen.has(m.key)) continue;
        seen.add(m.key);

        const [lng, lat] = gameWorldToLngLat(m.x, m.y);
        const mI18nKey = m.i18nKey ?? rawCat.markerNameI18nKey ?? m.key;
        const title = this.i18n.t(`base.${mI18nKey}.name`, undefined, (m['title'] as string) || catLabel);
        const descKey = m.defaultDescriptionI18nKey ?? rawCat.defaultDescriptionI18nKey;
        let desc = '';
        if (this.i18n.has(`base.${mI18nKey}.description`)) {
          desc = this.i18n.t(`base.${mI18nKey}.description`);
        } else if (descKey && this.i18n.has(`base.${descKey}`)) {
          desc = this.i18n.t(`base.${descKey}`);
        } else if (this.i18n.has(`base.${i18nKey}.description`)) {
          desc = this.i18n.t(`base.${i18nKey}.description`);
        } else if (typeof m['description'] === 'string' && m['description']) {
          desc = m['description'];
        }

        const rawIcon = resolveVehicleIcon((m.icon ?? catIconRaw) as string);
        const markerColor = (m['color'] ?? catColor) as string | number | undefined;
        const composedIcon = this.blipIcons.buildIconId(rawIcon, markerColor);

        mappedMarkers.push({
          key: m.key,
          categoryKey: rawCat.key,
          groupKey,
          title,
          description: desc,
          icon: composedIcon,
          color: markerColor,
          scale: m.scale ?? rawCat.scale ?? 0.45,
          x: m.x,
          y: m.y,
          z: m.z,
          lng,
          lat,
          collectible: isRepeatableRobbery ? false : (m.collectible ?? rawCat.collectible ?? false),
          screenshot: m.screenshot,
          checklistKeys: Array.isArray(m.checklist) ? m.checklist : undefined,
        });
      }

      const existing = catsByKey.get(rawCat.key);
      if (existing) {
        existing.markers.push(...mappedMarkers);
        if (!existing.collectionSize && rawCat.collectionSize) {
          existing.collectionSize = rawCat.collectionSize;
        }
        if (!isRepeatableRobbery && rawCat.collectible) existing.collectible = true;
      } else if (mappedMarkers.length > 0) {
        catsByKey.set(rawCat.key, {
          key: rawCat.key,
          groupKey,
          sectionKey: section,
          label: catLabel,
          icon: catIcon,
          collectible: isRepeatableRobbery ? false : (rawCat.collectible ?? false),
          collectionSize: rawCat.collectionSize,
          markers: mappedMarkers,
          defaultVisible,
        });
      }
    }

    const cats = [...catsByKey.values()];
    const markersList = cats.flatMap((c) => c.markers);
    this.categories.set(cats);
    this.allMarkers.set(markersList);
    this.buildWildlifeGroups();
  }

  private resolveSpeciesLabel(sp: string): string {
    if (this.i18n.has(`ui.wildlife.${sp}`)) return this.i18n.t(`ui.wildlife.${sp}`);
    if (this.i18n.has(`wildlife.${sp}.name`)) return this.i18n.t(`wildlife.${sp}.name`);
    return this.i18n.t(`base.${sp}.name`);
  }

  private toWildlifeSpecies(sp: string, groupKey: string, note?: string): WildlifeSpecies {
    return {
      key: sp,
      groupKey,
      label: this.resolveSpeciesLabel(sp),
      count: 0,
      ...(note ? { note } : {}),
    };
  }

  private buildWildlifeGroups(): void {
    const groups: WildlifeGroup[] = WILDLIFE_GROUP_DEFS.map((def) => {
      const species = def.species.map((sp) => this.toWildlifeSpecies(sp, def.key));
      if (def.key !== 'hunting') {
        return {
          key: def.key,
          label: this.i18n.t(`ui.wildlife.groups.${def.key}`, undefined, def.key),
          species,
        };
      }

      const assigned = new Set<string>();
      const sets: WildlifeHuntingSet[] = BRET_HUNTING_SETS.map((s) => {
        for (const sp of s.species) assigned.add(sp);
        return {
          id: s.id,
          badge: s.badge,
          title: s.title,
          species: s.species.map((sp) =>
            this.toWildlifeSpecies(sp, 'hunting', sp === 'deer_whitetailed' ? 'Buck & Doe' : undefined)
          ),
        };
      });

      const general = def.species.filter((sp) => !assigned.has(sp));
      if (general.length > 0) {
        sets.push({
          id: 'hunting-general',
          badge: 'General',
          title: 'Other Hunting Animals',
          species: general.map((sp) => this.toWildlifeSpecies(sp, 'hunting')),
        });
      }

      // Ensure every species referenced across Bret's sets is also searchable in group.species
      const allKeys = new Set(def.species);
      const mergedSpecies = [...species];
      for (const s of BRET_HUNTING_SETS) {
        for (const sp of s.species) {
          if (!allKeys.has(sp)) {
            allKeys.add(sp);
            mergedSpecies.push(this.toWildlifeSpecies(sp, 'hunting'));
          }
        }
      }

      return {
        key: def.key,
        label: this.i18n.t(`ui.wildlife.groups.${def.key}`, undefined, def.key),
        species: mergedSpecies,
        sets,
      };
    });
    this.wildlifeGroups.set(groups);
  }

  async loadWildlifeSpecies(speciesKey: string): Promise<[number, number][]> {
    const fileKey = SPECIES_FILE_FALLBACK[speciesKey] ?? speciesKey;
    try {
      const resp = await fetch(`assets/data/gtavi/wildlife/${fileKey}.json`);
      if (!resp.ok) return [];
      const data = await resp.json();
      const positions: number[][] = Array.isArray(data?.positions) ? data.positions : [];
      return positions.map((pos) => gameWorldToLngLat(pos[0], pos[1]));
    } catch {
      return [];
    }
  }
}
