export type DeviceClass = 'mobile' | 'desktop';
export type FoveatedEffect = 'thin' | 'fade' | 'shrink' | 'off';
export type FoveatedShape = 'rounded-square' | 'circle';

export interface FoveatedDeviceSettings {
  effect: FoveatedEffect;
  shape: FoveatedShape;
  size: number;
}

export const DEFAULT_TIME_FORMAT_24H = true;
export const DEFAULT_AUTO_DAY_NIGHT = true;
export const DEFAULT_REGION_BOUNDS_TIMEOUT = true;
export const DEFAULT_UNIT_SYSTEM: 'metric' | 'imperial' = 'metric';
export const DEFAULT_FOVEATED_EFFECT: FoveatedEffect = 'fade';

export function getDeviceClass(): DeviceClass {
  return typeof window !== 'undefined' && window.innerWidth < 640 ? 'mobile' : 'desktop';
}

/** Сенсорний телефон (у будь-якій орієнтації). Йому бракує пам'яті для 3D. */
export function isPhone(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.screen.width, window.screen.height) < 600
  );
}

export function getDefaultFoveatedSettings(
  device: DeviceClass = getDeviceClass()
): FoveatedDeviceSettings {
  return device === 'mobile'
    ? { effect: 'fade', shape: 'rounded-square', size: 0.74 }
    : { effect: 'fade', shape: 'circle', size: 0.5 };
}

export function getDefaultFoveatedShape(device: DeviceClass = getDeviceClass()): FoveatedShape {
  return getDefaultFoveatedSettings(device).shape;
}

export function getDefaultFoveatedSize(device: DeviceClass = getDeviceClass()): number {
  return getDefaultFoveatedSettings(device).size;
}

export const DEFAULT_MAP_VIEW = {
  center: [-0.5392021481544589, 0.7157276660026213] as [number, number],
  zoom: 11.891094041782663,
  pitch: 50,
  bearing: 0,
};

export const DEFAULT_SSAO_SETTINGS = {
  mode: 'on' as 'on' | 'debug' | 'off',
  debug: false,
  strength: 0.175,
  height: 300,
};

export const DEFAULT_SIDEBAR_STATE = {
  expandedSections: {
    locations: true,
    robberies: true,
    collections: false,
    activities: true,
    'easter-eggs': false,
    vehicles: false,
    wildlife: false,
  } as { [key: string]: boolean },
  expandedSubsections: {
    poi: false,
    transport: false,
    shops: true,
    style: false,
    foodDrink: false,
    robberyTargets: true,
    gangs: true,
    dropoffs: true,
    waink: true,
    exploration: true,
    cards: true,
    missions: false,
    sports: true,
    sideActivities: true,
    stunts: true,
    racing: true,
    randomEncounters: true,
  } as { [key: string]: boolean },
  expandedWildlifeGroups: {
    unique: true,
    hunting: true,
  } as { [key: string]: boolean },
  expandedVehicleTypes: {} as { [key: string]: boolean },
};

export const DEFAULT_VISIBLE_CATEGORY_KEYS: readonly string[] = [
  'native_gun_stores',
  'native_shops',
  'native_hair_beauty',
  'native_tattoos',
  'native_classified_sportswear',
  'native_classified_casual_street',
  'native_classified_footwear',
  'native_classified_souvenir_swimwear',
  'native_region_thrift',
  'keypad_doors',
  'native_vehicle_spawns',
  'native_keypad_safes',
  'standout_vehicles',
  'rental_vehicles',
  'train_stations',
  'ferry_terminals',
  'purchasable_garages',
  'garages',
  'contacts',
  'randy_dropoff',
  'moses_dropoff',
  'dunk_dropoff',
  'yasmani_dropoff',
  'tyrone_dropoff',
  'brian_dropoff',
  'donnie_dropoff',
  'gas_stations',
  'native_mod_shops',
  'native_pay_n_spray',
  'native_region_gyms',
  'native_region_bars',
  'native_region_street_food',
  'native_region_banks',
  'big_banks',
  'native_region_clubs',
  'native_region_liquor_stores',
  'native_region_car_washes',
  'native_region_shooting_ranges',
  'native_region_pawn_shops',
  'native_region_juice_bars',
  'native_region_payday_loans',
  'native_region_food_kiosks',
  'native_region_fast_food',
  'native_region_souvenir_swimwear',
  'native_region_electronics',
  'native_region_formal',
  'native_base_jumps',
  'native_stunt_jumps',
  'native_region_cafes_takeout',
  'native_region_convenience_stores',
  'native_world_atms',
  'atm_towables',
  'native_world_basketball_hoops',
  'native_world_arcade_machines',
  'native_vice_city_portal',
  'native_ufo_abduction',
  'native_presidential_bunkers',
  'native_crab_research_station',
  'native_skunk_ape_mystery',
  'native_moreau_mysteries',
  'grayson_ghost_cat',
  'easter_eggs_dexter',
  'easter_eggs_misc',
  'easter_eggs_ghost_ship',
  'easter_eggs_circles_of_hell',
  'native_low_end_jewelry_stores',
  'native_high_end_jewelry_stores',
  'native_jewelry_stores_unclassified',
  'native_world_fuel_pumps',
  'native_operation_the_guardia_brothers',
  'native_operation_final_chapter',
  'native_operation_kingfishers',
  'native_operation_kolt_associates',
  'native_operation_la_polilla_negra',
  'native_operation_m7',
  'native_operation_ptt_youngin',
  'native_operation_san4san',
  'native_racing_venue_thrillbilly_mud_club',
  'native_racing_venue_ambrosia_raceway',
  'native_racing_venue_gellhorn_raceway',
  'native_racing_venue_hamlet_boone_speedway',
  'racing_challenges',
  'racing_introductions',
  'animal_crackers',
  'hit_n_run_vc',
  'top_fun_drones',
  'native_minigolf_venues',
  'native_golf_courses',
  'native_knife_flights',
  'native_under_bridges',
  'native_fishing_hotspots',
  'criminals',
  'native_world_pool_tables',
  'kitty_litter_labs',
];
