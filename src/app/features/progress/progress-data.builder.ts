import {
  MapCategory,
  SaveStoryDetails,
  WildlifeGroup,
} from '../../models/gtavi-map.model';
import { ProgressCardId } from './progress-cards.config';

export interface ProgressSummaryMetric {
  label: string;
  value: string;
}

export interface ProgressDetailRow {
  label: string;
  value: string;
  done?: number;
  total?: number;
  pct?: number;
  tag?: string;
}

export interface ProgressDetailView {
  summary: ProgressSummaryMetric[];
  rows: ProgressDetailRow[];
  emptyMessage?: string;
  needsSave?: boolean;
}

export interface ProgressBuildInput {
  cardId: ProgressCardId;
  saveDetails: SaveStoryDetails | null;
  categories: MapCategory[];
  wildlifeGroups: WildlifeGroup[];
  collected: Record<string, boolean>;
}

const CATEGORY_GROUPS: Record<string, string[]> = {
  collections: ['collections', 'collectibles', 'cards', 'treasures'],
  activities: ['activities', 'side_activities', 'hobbies'],
  contacts: ['contacts', 'encounters', 'random_encounters', 'characters'],
  gangs: ['gangs', 'operations'],
  robberies: ['robberies', 'heists'],
  challenges: ['stunts', 'racing', 'challenges', 'drones'],
  vehicles: ['vehicles'],
};

function fmtMoney(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  return '$' + Math.round(val).toLocaleString();
}

function fmtDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  const mins = Math.floor(ms / 60000);
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function buildCategoryRows(
  categories: MapCategory[],
  collected: Record<string, boolean>,
  predicate: (cat: MapCategory) => boolean
): { rows: ProgressDetailRow[]; done: number; total: number } {
  const matched = categories.filter(predicate);
  let totalDone = 0;
  let totalAll = 0;

  const rows: ProgressDetailRow[] = matched
    .map((cat) => {
      const total = cat.collectionSize || cat.markers.length;
      const done = Math.min(cat.markers.filter((m) => !!collected[m.key]).length, total);
      totalDone += done;
      totalAll += total;
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      return {
        label: cat.label,
        value: `${done} / ${total}`,
        done,
        total,
        pct,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

  return { rows, done: totalDone, total: totalAll };
}

function matchesSection(cat: MapCategory, keywords: string[]): boolean {
  const sec = (cat.sectionKey || '').toLowerCase();
  const grp = (cat.groupKey || '').toLowerCase();
  const key = cat.key.toLowerCase();
  return keywords.some(
    (kw) => sec === kw || sec.includes(kw) || grp.includes(kw) || key.includes(kw)
  );
}

export function buildProgressDetail(input: ProgressBuildInput): ProgressDetailView {
  const { cardId, saveDetails: sd, categories, wildlifeGroups, collected } = input;

  switch (cardId) {
    case 'stats': {
      if (!sd) {
        return { summary: [], rows: [], needsSave: true, emptyMessage: 'Import a GTA VI story save (file "0") to view career stats.' };
      }
      const rows: ProgressDetailRow[] = sd.stats.map((s) => ({
        label: s.label,
        value: typeof s.value === 'number' ? s.value.toLocaleString() : String(s.value),
      }));
      return {
        summary: [
          { label: 'Story', value: sd.storyCompletionPct !== undefined ? `${sd.storyCompletionPct.toFixed(1)}%` : '—' },
          { label: '100% Completion', value: sd.overallCompletionPct !== undefined ? `${sd.overallCompletionPct.toFixed(1)}%` : '—' },
          { label: 'Time Played', value: fmtDuration(sd.timePlayedMs) },
          { label: 'Tracked Stats', value: String(rows.length) },
        ],
        rows,
      };
    }

    case 'vehicles': {
      const catStats = buildCategoryRows(categories, collected, (c) =>
        matchesSection(c, CATEGORY_GROUPS['vehicles'])
      );
      const savedRows: ProgressDetailRow[] = (sd?.vehicles ?? []).map((v) => ({
        label: v.model,
        value: v.plate || '—',
        tag: 'GARAGE',
      }));
      const rows = [...savedRows, ...catStats.rows];
      return {
        summary: [
          { label: 'Saved Vehicles', value: String(savedRows.length) },
          { label: 'Map Spawns', value: `${catStats.done} / ${catStats.total}` },
        ],
        rows,
        emptyMessage: 'No saved or map vehicle data available.',
      };
    }

    case 'weapons': {
      if (!sd) {
        return { summary: [], rows: [], needsSave: true, emptyMessage: 'Import a GTA VI story save (file "0") to inspect owned weapons.' };
      }
      const rows: ProgressDetailRow[] = sd.guns.map((g) => ({
        label: g.name,
        value: g.status,
        tag: g.owner.toUpperCase(),
      }));
      const owned = sd.guns.filter((g) => g.status === 'Owned').length;
      return {
        summary: [
          { label: 'Owned', value: String(owned) },
          { label: 'Total Tracked', value: String(sd.guns.length) },
        ],
        rows,
        emptyMessage: 'No weapon records found in this save.',
      };
    }

    case 'animals': {
      const rows: ProgressDetailRow[] = wildlifeGroups
        .map((g) => {
          const total = g.species.length;
          const done = g.species.filter((sp) => !!collected[`wildlife:${sp.key}`] || !!collected[sp.key]).length;
          return {
            label: g.label,
            value: `${done} / ${total}`,
            done,
            total,
            pct: total > 0 ? Math.round((done / total) * 100) : 0,
          };
        })
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

      const totalSpecies = wildlifeGroups.reduce((sum, g) => sum + g.species.length, 0);
      const doneSpecies = rows.reduce((sum, r) => sum + (r.done ?? 0), 0);
      return {
        summary: [
          { label: 'Wildlife Groups', value: String(rows.length) },
          { label: 'Species Tracked', value: `${doneSpecies} / ${totalSpecies}` },
        ],
        rows,
      };
    }

    case 'equipment': {
      if (!sd) {
        return { summary: [], rows: [], needsSave: true, emptyMessage: 'Import a GTA VI story save (file "0") to view collected books & equipment.' };
      }
      const rows: ProgressDetailRow[] = sd.books.map((b) => ({
        label: b.name,
        value: b.status,
        tag: 'BOOK',
      }));
      const found = sd.books.filter((b) => b.status === 'Found').length;
      return {
        summary: [
          { label: 'Found', value: String(found) },
          { label: 'Total Entries', value: String(sd.books.length) },
        ],
        rows,
        emptyMessage: 'No equipment or book entries found in this save.',
      };
    }

    case 'collections':
    case 'activities':
    case 'contacts':
    case 'gangs':
    case 'robberies':
    case 'challenges': {
      const keywords = CATEGORY_GROUPS[cardId] ?? [cardId];
      const res = buildCategoryRows(categories, collected, (c) => matchesSection(c, keywords));
      const pct = res.total > 0 ? `${Math.round((res.done / res.total) * 100)}%` : '0%';
      return {
        summary: [
          { label: 'Completed', value: `${res.done} / ${res.total}` },
          { label: 'Progress', value: pct },
          { label: 'Categories', value: String(res.rows.length) },
        ],
        rows: res.rows,
        emptyMessage: 'No map categories matched for this section yet.',
      };
    }

    case 'story-recap': {
      if (!sd) {
        return { summary: [], rows: [], needsSave: true, emptyMessage: 'Import a GTA VI story save (file "0") to view your story recap.' };
      }
      const rows: ProgressDetailRow[] = [
        { label: 'Save Title', value: sd.title },
        { label: 'Story Completion', value: sd.storyCompletionPct !== undefined ? `${sd.storyCompletionPct.toFixed(1)}%` : '—' },
        { label: '100% Completion', value: sd.overallCompletionPct !== undefined ? `${sd.overallCompletionPct.toFixed(1)}%` : '—' },
        { label: 'Time Played', value: fmtDuration(sd.timePlayedMs) },
        { label: 'Time Played Together', value: fmtDuration(sd.timeTogetherMs) },
        { label: 'Robberies Together', value: sd.robberiesTogether !== undefined ? String(sd.robberiesTogether) : '—' },
        { label: 'Gang Ops Together', value: sd.gangOpsTogether !== undefined ? `${sd.gangOpsTogether} / 4` : '—' },
        { label: 'Checking (BuckMe)', value: fmtMoney(sd.money.checking) },
        { label: 'Savings', value: fmtMoney(sd.money.savings) },
        { label: 'Jason Pocket Cash', value: fmtMoney(sd.jason.pocketCash) },
        { label: 'Lucia Pocket Cash', value: fmtMoney(sd.lucia.pocketCash) },
        { label: 'Save Blocks Parsed', value: String(sd.blocks) },
      ];
      return {
        summary: [
          { label: 'Story', value: sd.storyCompletionPct !== undefined ? `${sd.storyCompletionPct.toFixed(1)}%` : '—' },
          { label: '100% Progress', value: sd.overallCompletionPct !== undefined ? `${sd.overallCompletionPct.toFixed(1)}%` : '—' },
          { label: 'Played', value: fmtDuration(sd.timePlayedMs) },
        ],
        rows,
      };
    }
  }
}
