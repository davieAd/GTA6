import { CommonModule } from '@angular/common';
import { Component, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SaveStoryDetails } from '../../models/gtavi-map.model';
import { MapDataService } from '../../services/map-data.service';
import { TrackingService } from '../../services/tracking.service';
import { PauseShellComponent } from '../../shared/pause-shell/pause-shell.component';
import { PROGRESS_CARDS, ProgressCardConfig, ProgressCardId } from './progress-cards.config';
import { buildProgressDetail } from './progress-data.builder';
import {
  STATS_CATEGORIES,
  StatsCategoryId,
  StatsOwnerTab,
  StatsSectionGroup,
  buildStatsSections,
} from './stats-view.builder';

@Component({
  selector: 'app-progress',
  standalone: true,
  imports: [CommonModule, FormsModule, PauseShellComponent],
  templateUrl: './progress.component.html',
})
export class ProgressComponent {
  private readonly mapData = inject(MapDataService);
  private readonly tracking = inject(TrackingService);

  readonly saveDetails = input<SaveStoryDetails | null>(null);
  readonly exit = output<void>();
  readonly importSave = output<void>();

  readonly cards = PROGRESS_CARDS;
  readonly activeIndex = signal<number>(0);
  readonly selectedCardId = signal<ProgressCardId | null>(null);
  readonly detailQuery = signal<string>('');
  readonly statsOwnerTab = signal<StatsOwnerTab>('general');
  readonly statsCategory = signal<StatsCategoryId>('partners');
  readonly statsCategories = STATS_CATEGORIES;
  readonly statsOwnerTabs: { id: StatsOwnerTab; label: string }[] = [
    { id: 'general', label: 'GENERAL' },
    { id: 'jason', label: 'JASON' },
    { id: 'lucia', label: 'LUCIA' },
  ];
  readonly visibleCount = signal<number>(this.computeVisibleCount());

  private computeVisibleCount(): number {
    if (typeof window === 'undefined') return 4;
    if (window.innerWidth >= 1800) return 6;
    if (window.innerWidth >= 1024) return 4;
    if (window.innerWidth >= 640) return 2;
    return 1;
  }

  @HostListener('window:resize')
  onResize(): void {
    this.visibleCount.set(this.computeVisibleCount());
  }

  readonly windowStart = computed<number>(() => {
    const count = this.visibleCount();
    const page = Math.floor(this.activeIndex() / count);
    return Math.min(page * count, Math.max(0, this.cards.length - count));
  });

  readonly visibleCards = computed<ProgressCardConfig[]>(() => {
    const start = this.windowStart();
    return this.cards.slice(start, start + this.visibleCount());
  });

  readonly selectedCard = computed<ProgressCardConfig | null>(() => {
    const id = this.selectedCardId();
    return id ? this.cards.find((c) => c.id === id) ?? null : null;
  });

  readonly detail = computed(() => {
    const cardId = this.selectedCardId();
    if (!cardId) return null;
    return buildProgressDetail({
      cardId,
      saveDetails: this.saveDetails(),
      categories: this.mapData.categories(),
      wildlifeGroups: this.mapData.wildlifeGroups(),
      collected: this.tracking.collectedMarkersMap(),
    });
  });

  readonly filteredRows = computed(() => {
    const d = this.detail();
    if (!d) return [];
    const q = this.detailQuery().trim().toLowerCase();
    if (!q) return d.rows;
    return d.rows.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.value.toLowerCase().includes(q) ||
        (r.tag && r.tag.toLowerCase().includes(q))
    );
  });

  readonly statsSections = computed<StatsSectionGroup[]>(() => {
    const sd = this.saveDetails();
    if (!sd || this.selectedCardId() !== 'stats') return [];
    return buildStatsSections(sd, this.statsOwnerTab());
  });

  readonly visibleStatsSections = computed<StatsSectionGroup[]>(() => {
    const all = this.statsSections();
    const q = this.detailQuery().trim().toLowerCase();
    if (q) {
      return all
        .map((sec) => ({
          ...sec,
          rows: sec.rows.filter(
            (r) =>
              r.label.toLowerCase().includes(q) ||
              r.value.toLowerCase().includes(q) ||
              sec.title.toLowerCase().includes(q)
          ),
        }))
        .filter((sec) => sec.rows.length > 0);
    }
    const cat = this.statsCategory();
    return all.filter((sec) => sec.categoryId === cat);
  });

  statsCategoryCount(id: StatsCategoryId): number {
    return this.statsSections()
      .filter((s) => s.categoryId === id)
      .reduce((acc, s) => acc + s.rows.length, 0);
  }

  selectStatsCategory(id: StatsCategoryId): void {
    this.detailQuery.set('');
    this.statsCategory.set(id);
  }

  cycleStatsOwner(delta: number): void {
    const idx = this.statsOwnerTabs.findIndex((t) => t.id === this.statsOwnerTab());
    const next = (idx + delta + this.statsOwnerTabs.length) % this.statsOwnerTabs.length;
    this.statsOwnerTab.set(this.statsOwnerTabs[next].id);
  }

  moveSelection(delta: number): void {
    const next = (this.activeIndex() + delta + this.cards.length) % this.cards.length;
    this.activeIndex.set(next);
  }

  movePage(delta: number): void {
    const count = this.visibleCount();
    const totalPages = Math.max(1, Math.ceil(this.cards.length / count));
    const currentPage = Math.floor(this.activeIndex() / count);
    const nextPage = (currentPage + delta + totalPages) % totalPages;
    this.activeIndex.set(nextPage * count);
  }

  openCard(id: ProgressCardId): void {
    this.detailQuery.set('');
    this.selectedCardId.set(id);
  }

  closeDetail(): void {
    this.detailQuery.set('');
    this.selectedCardId.set(null);
  }

  @HostListener('window:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
      if (event.key === 'Escape') {
        this.closeDetail();
      }
      return;
    }

    if (this.selectedCardId()) {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        this.closeDetail();
      } else if (this.selectedCardId() === 'stats') {
        if (event.key === 'q' || event.key === 'Q') {
          event.preventDefault();
          this.cycleStatsOwner(-1);
        } else if (event.key === 'e' || event.key === 'E') {
          event.preventDefault();
          this.cycleStatsOwner(1);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const idx = this.statsCategories.findIndex((c) => c.id === this.statsCategory());
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          const next = (idx + delta + this.statsCategories.length) % this.statsCategories.length;
          this.selectStatsCategory(this.statsCategories[next].id);
        }
      }
      return;
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.moveSelection(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.moveSelection(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const card = this.cards[this.activeIndex()];
      if (card) this.openCard(card.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.exit.emit();
    }
  }
}
