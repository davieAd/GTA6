export type ProgressCardId =
  | 'stats'
  | 'vehicles'
  | 'weapons'
  | 'animals'
  | 'equipment'
  | 'collections'
  | 'activities'
  | 'contacts'
  | 'gangs'
  | 'robberies'
  | 'challenges'
  | 'story-recap';

export interface ProgressCardConfig {
  id: ProgressCardId;
  title: string;
  subtitle: string;
  gradient: string;
  accent: string;
  image?: string;
  requiresSave?: boolean;
}

export const PROGRESS_CARDS: ProgressCardConfig[] = [
  {
    id: 'stats',
    title: 'STATS',
    subtitle: 'Overall story, time & career metrics',
    gradient: 'linear-gradient(160deg, #162447 0%, #1f4068 45%, #3b1c4a 100%)',
    accent: '#38bdf8',
    image: 'assets/images/progress/stats.png',
    requiresSave: true,
  },
  {
    id: 'vehicles',
    title: 'VEHICLES',
    subtitle: 'Saved garage, plates & fleet',
    gradient: 'linear-gradient(160deg, #69141c 0%, #991b1b 45%, #2b131d 100%)',
    accent: '#f87171',
    image: 'assets/images/progress/vehicles.png',
  },
  {
    id: 'weapons',
    title: 'WEAPONS',
    subtitle: 'Owned & unlocked firearms',
    gradient: 'linear-gradient(160deg, #1e232a 0%, #374151 50%, #111827 100%)',
    accent: '#cbd5e1',
    image: 'assets/images/progress/weapons.png',
    requiresSave: true,
  },
  {
    id: 'animals',
    title: 'ANIMALS',
    subtitle: 'Leonida wildlife & legendary species',
    gradient: 'linear-gradient(160deg, #1d3b22 0%, #3f6212 48%, #142617 100%)',
    accent: '#a3e635',
    image: 'assets/images/progress/animals.png',
  },
  {
    id: 'equipment',
    title: 'EQUIPMENT',
    subtitle: 'Books, gear & collected items',
    gradient: 'linear-gradient(160deg, #2e3b25 0%, #4d4329 50%, #1d1b18 100%)',
    accent: '#facc15',
    image: 'assets/images/progress/equipment.png',
  },
  {
    id: 'collections',
    title: 'COLLECTIONS',
    subtitle: 'Cards, murals, relics & secrets',
    gradient: 'linear-gradient(160deg, #523b12 0%, #854d0e 45%, #241b0f 100%)',
    accent: '#fbbf24',
    image: 'assets/images/progress/collections.png',
  },
  {
    id: 'activities',
    title: 'ACTIVITIES',
    subtitle: 'Hoops, pool, golf, fishing & more',
    gradient: 'linear-gradient(160deg, #7c3b15 0%, #c2410c 48%, #291811 100%)',
    accent: '#fb923c',
    image: 'assets/images/progress/activities.png',
  },
  {
    id: 'contacts',
    title: 'CONTACTS',
    subtitle: 'Characters, quests & encounters',
    gradient: 'linear-gradient(160deg, #163a2f 0%, #115e59 48%, #111f1c 100%)',
    accent: '#2dd4bf',
    image: 'assets/images/progress/contacts.png',
  },
  {
    id: 'gangs',
    title: 'GANGS',
    subtitle: 'Operations & key valuables',
    gradient: 'linear-gradient(160deg, #4b2b18 0%, #78350f 48%, #1f1612 100%)',
    accent: '#f59e0b',
    image: 'assets/images/progress/gangs.png',
  },
  {
    id: 'robberies',
    title: 'ROBBERIES',
    subtitle: 'Banks, stores, safes & vaults',
    gradient: 'linear-gradient(160deg, #1f2a37 0%, #334155 48%, #111827 100%)',
    accent: '#34d399',
    image: 'assets/images/progress/roberies.png',
  },
  {
    id: 'challenges',
    title: 'CHALLENGES',
    subtitle: 'Stunts, drones, races & time trials',
    gradient: 'linear-gradient(160deg, #143a2e 0%, #166534 48%, #111d18 100%)',
    accent: '#4ade80',
    image: 'assets/images/progress/challenges.png',
  },
  {
    id: 'story-recap',
    title: 'STORY RECAP',
    subtitle: 'Save snapshot, finances & summary',
    gradient: 'linear-gradient(160deg, #272742 0%, #4c1d95 48%, #181326 100%)',
    accent: '#f4a6ce',
    image: 'assets/images/progress/story-recap.png',
    requiresSave: true,
  },
];
