import { SaveStoryDetails } from '../../models/gtavi-map.model';

export type StatsOwnerTab = 'general' | 'jason' | 'lucia';

export type StatsCategoryId =
  | 'completion'
  | 'partners'
  | 'earnings'
  | 'spending'
  | 'wanted'
  | 'combat'
  | 'losses'
  | 'favorites';

export interface StatsCategoryMeta {
  id: StatsCategoryId;
  label: string;
  locked?: boolean;
}

export interface StatsSectionGroup {
  title: string;
  categoryId: StatsCategoryId;
  rows: { label: string; value: string }[];
}

export const STATS_CATEGORIES: StatsCategoryMeta[] = [
  { id: 'completion', label: '100% Completion' },
  { id: 'partners', label: 'Jason & Lucia' },
  { id: 'earnings', label: 'Earnings' },
  { id: 'spending', label: 'Spending' },
  { id: 'wanted', label: 'Wanted & Heat' },
  { id: 'combat', label: 'Vehicle Theft & Combat' },
  { id: 'losses', label: 'Deaths & Losses' },
  { id: 'favorites', label: 'Favorites' },
];

function fmtStatValue(value: number | string | boolean): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString() : '—';
  return String(value);
}

function fmtDurationMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function classifyStat(upperLabel: string): { categoryId: StatsCategoryId; section: string } {
  if (
    upperLabel.includes('COMPLETION') ||
    upperLabel.includes('OPTIONAL TASKS') ||
    upperLabel.includes('100%')
  ) {
    return { categoryId: 'completion', section: 'COMPLETION' };
  }
  if (upperLabel.includes('FAVORITE') || upperLabel.includes('MOST USED')) {
    return { categoryId: 'favorites', section: 'FAVORITES' };
  }
  if (
    upperLabel.includes('LOST') ||
    upperLabel.includes('DEATH') ||
    upperLabel.includes('ARREST') ||
    upperLabel.includes('WASTED') ||
    upperLabel.includes('BUSTED')
  ) {
    return {
      categoryId: 'losses',
      section: upperLabel.includes('CASH') || upperLabel.includes('FUNDS') || upperLabel.includes('VALUE')
        ? 'FUNDS LOST'
        : 'DEATHS & ARRESTS',
    };
  }
  if (
    upperLabel.includes('WANTED') ||
    upperLabel.includes('HEAT') ||
    upperLabel.includes('RECOGNITION') ||
    upperLabel.includes('UNKNOWN SUSPECT') ||
    upperLabel.includes('CCTV') ||
    upperLabel.includes('MASKS EQUIPPED') ||
    upperLabel.includes('CLEAN ROBBER')
  ) {
    return {
      categoryId: 'wanted',
      section: upperLabel.includes('WANTED') ? 'WANTED LEVEL' : 'HEAT',
    };
  }
  if (
    upperLabel.includes('SPENT') ||
    upperLabel.includes('TIPS PAID') ||
    upperLabel.includes('PURCHASED')
  ) {
    if (
      upperLabel.includes('CLOTHING') ||
      upperLabel.includes('HAIR') ||
      upperLabel.includes('MAKEUP') ||
      upperLabel.includes('NAIL') ||
      upperLabel.includes('PIERCING') ||
      upperLabel.includes('GRILLZ') ||
      upperLabel.includes('TATTOO') ||
      upperLabel.includes('COSMETIC')
    ) {
      return { categoryId: 'spending', section: 'COSMETICS' };
    }
    return { categoryId: 'spending', section: 'SERVICES & PURCHASES' };
  }
  if (
    upperLabel.includes('EARN') ||
    upperLabel.includes('INCOME') ||
    upperLabel.includes('REWARD') ||
    upperLabel.includes('PROFIT') ||
    upperLabel.includes('RECOVERED') ||
    upperLabel.includes('ROBBED') ||
    upperLabel.includes('VAULTS HIT') ||
    upperLabel.includes('SAFE')
  ) {
    return { categoryId: 'earnings', section: 'EARNINGS & ROBBERIES' };
  }
  if (
    upperLabel.includes('STOLEN') ||
    upperLabel.includes('HOTWIRED') ||
    upperLabel.includes('SLIM JIM') ||
    upperLabel.includes('KEYS CLONED') ||
    upperLabel.includes('SHOTS') ||
    upperLabel.includes('KILL') ||
    upperLabel.includes('HEADSHOT') ||
    upperLabel.includes('EXPLOSIVE') ||
    upperLabel.includes('WEAPON') ||
    upperLabel.includes('MELEE') ||
    upperLabel.includes('COMBAT')
  ) {
    const isTheft =
      upperLabel.includes('STOLEN') ||
      upperLabel.includes('HOTWIRED') ||
      upperLabel.includes('SLIM JIM') ||
      upperLabel.includes('KEYS CLONED');
    return {
      categoryId: 'combat',
      section: isTheft ? 'VEHICLE THEFT' : 'COMBAT',
    };
  }
  if (
    upperLabel.includes('HEALTH') ||
    upperLabel.includes('STAMINA') ||
    upperLabel.includes('FOCUS') ||
    upperLabel.includes('MEDITATION') ||
    upperLabel.includes('GYM')
  ) {
    return { categoryId: 'partners', section: 'WELLBEING' };
  }
  if (
    upperLabel.includes('VEHICLE') ||
    upperLabel.includes('TAXI') ||
    upperLabel.includes('RYDEME') ||
    upperLabel.includes('PUBLIC TRANSPORT')
  ) {
    return { categoryId: 'partners', section: 'VEHICLES' };
  }
  if (upperLabel.includes('DISTANCE') || upperLabel.includes('WALKING') || upperLabel.includes('SWIMMING')) {
    return { categoryId: 'partners', section: 'DISTANCE TRAVELED' };
  }
  if (
    upperLabel.includes('ZOMBIX') ||
    upperLabel.includes('ADRENALINE') ||
    upperLabel.includes('ARMOR') ||
    upperLabel.includes('FOOD') ||
    upperLabel.includes('DRINK') ||
    upperLabel.includes('CIGAR') ||
    upperLabel.includes('WEED') ||
    upperLabel.includes('VAPE')
  ) {
    return { categoryId: 'partners', section: 'DRUGS, FOOD & AMMO' };
  }
  return { categoryId: 'partners', section: 'PARTNER PROGRESS' };
}

export function buildStatsSections(
  sd: SaveStoryDetails,
  owner: StatsOwnerTab
): StatsSectionGroup[] {
  const sectionMap = new Map<string, StatsSectionGroup>();
  const addRow = (categoryId: StatsCategoryId, title: string, label: string, value: string) => {
    const key = `${categoryId}::${title}`;
    let group = sectionMap.get(key);
    if (!group) {
      group = { title, categoryId, rows: [] };
      sectionMap.set(key, group);
    }
    group.rows.push({ label, value });
  };

  if (owner === 'general') {
    if (sd.storyCompletionPct !== undefined) {
      addRow('completion', 'COMPLETION', 'STORY COMPLETION', `${sd.storyCompletionPct.toFixed(1)} %`);
      addRow('partners', 'PARTNER PROGRESS', 'STORY COMPLETION', `${sd.storyCompletionPct.toFixed(1)} %`);
    }
    if (sd.overallCompletionPct !== undefined) {
      addRow('completion', 'COMPLETION', '100% COMPLETION', `${sd.overallCompletionPct.toFixed(1)} %`);
    }
    if (sd.timePlayedMs !== undefined) {
      addRow('partners', 'PARTNER PROGRESS', 'TIME PLAYED', fmtDurationMs(sd.timePlayedMs));
    }
    if (sd.timeTogetherMs !== undefined) {
      addRow('partners', 'PARTNER PROGRESS', 'TIME PLAYED TOGETHER', fmtDurationMs(sd.timeTogetherMs));
    }
    if (sd.robberiesTogether !== undefined) {
      addRow('partners', 'PARTNER PROGRESS', 'ROBBERIES TOGETHER', String(sd.robberiesTogether));
    }
    if (sd.gangOpsTogether !== undefined) {
      addRow('partners', 'PARTNER PROGRESS', 'GANG OPERATIONS HIT TOGETHER', String(sd.gangOpsTogether));
    }
  } else {
    const profile = owner === 'jason' ? sd.jason : sd.lucia;
    const cash = owner === 'jason' ? sd.money.jason : sd.money.lucia;
    if (cash !== undefined) {
      addRow('earnings', 'WALLET & CASH', 'CASH ON HAND', `$${Math.round(cash).toLocaleString()}`);
    }
    if (profile.strengthLevelUps !== undefined) {
      addRow('partners', 'WELLBEING', 'STRENGTH', `LVL ${Math.min(4, Math.max(1, profile.strengthLevelUps))}/4`);
    }
    if (profile.cardioLevelUps !== undefined) {
      addRow('partners', 'WELLBEING', 'CARDIO', `LVL ${Math.min(4, Math.max(1, profile.cardioLevelUps))}/4`);
    }
    if (profile.focusLevelUps !== undefined) {
      addRow('partners', 'WELLBEING', 'FOCUS', `LVL ${Math.min(4, Math.max(1, profile.focusLevelUps))}/4`);
    }
  }

  for (const stat of sd.stats) {
    const isJason = stat.label.endsWith(' (Jason)');
    const isLucia = stat.label.endsWith(' (Lucia)');
    if (owner === 'general' && (isJason || isLucia)) continue;
    if (owner === 'jason' && !isJason) continue;
    if (owner === 'lucia' && !isLucia) continue;

    const cleanLabel = stat.label.replace(/ \((Jason|Lucia)\)$/, '').toUpperCase();
    const { categoryId, section } = classifyStat(cleanLabel);
    addRow(categoryId, section, cleanLabel, fmtStatValue(stat.value));
  }

  return Array.from(sectionMap.values());
}
