import { CommonModule } from '@angular/common';
import { Component, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SaveStoryDetails } from '../../models/gtavi-map.model';
import { MapDataService } from '../../services/map-data.service';
import { TrackingService } from '../../services/tracking.service';
import { PauseShellComponent } from '../../shared/pause-shell/pause-shell.component';
import { PROGRESS_CARDS, ProgressCardConfig, ProgressCardId } from './progress-cards.config';
import { buildProgressDetail } from './progress-data.builder';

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

  readonly windowStart = computed<number>(() => {
    const idx = this.activeIndex();
    return Math.min(Math.max(0, idx - 1), Math.max(0, this.cards.length - 4));
  });

  readonly visibleCards = computed<ProgressCardConfig[]>(() => {
    const start = this.windowStart();
    return this.cards.slice(start, start + 4);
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

  moveSelection(delta: number): void {
    const next = (this.activeIndex() + delta + this.cards.length) % this.cards.length;
    this.activeIndex.set(next);
  }

  focusOrOpenCard(card: ProgressCardConfig, indexInDeck: number): void {
    if (this.activeIndex() === indexInDeck) {
      this.openCard(card.id);
    } else {
      this.activeIndex.set(indexInDeck);
    }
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
