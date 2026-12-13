import { CommonModule } from '@angular/common';
import { Component, computed, effect, input, output, signal } from '@angular/core';
import { SaveStoryDetails, CharacterSaveProfile } from '../../models/gtavi-map.model';
import { PauseShellComponent } from '../../shared/pause-shell/pause-shell.component';

export interface CharacterStatRow {
  label: string;
  value: string;
  badge?: 'cash' | 'strength' | 'cardio' | 'focus';
}

@Component({
  selector: 'app-jason-lucia',
  standalone: true,
  imports: [CommonModule, PauseShellComponent],
  templateUrl: './jason-lucia.component.html',
  styleUrl: './jason-lucia.component.css',
})
export class JasonLuciaComponent {
  readonly saveDetails = input<SaveStoryDetails | null>(null);
  readonly exit = output<void>();
  readonly importSave = output<void>();

  readonly viewMode = signal<'duo' | 'jason' | 'lucia'>('duo');

  constructor() {
    effect(() => {
      if (!this.saveDetails() && this.viewMode() !== 'duo') {
        this.viewMode.set('duo');
      }
    });
  }

  private readonly numFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

  readonly jasonRows = computed<CharacterStatRow[]>(() =>
    this.buildCharacterRows(this.saveDetails()?.jason)
  );

  readonly luciaRows = computed<CharacterStatRow[]>(() =>
    this.buildCharacterRows(this.saveDetails()?.lucia)
  );

  formatMoney(val?: number): string {
    if (val === undefined || !Number.isFinite(val)) return '—';
    return '$' + Math.round(val).toLocaleString();
  }

  formatDuration(ms?: number): string {
    if (ms === undefined || !Number.isFinite(ms)) return '—';
    const mins = Math.floor(ms / 60000);
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }

  relationshipInfo(together?: number): { icon: string; label: string; count: number } {
    const count = together ?? 0;
    if (count >= 4) {
      return { icon: 'assets/images/hud/rel-hot-together.png', label: 'HOT TOGETHER', count };
    }
    if (count === 3) {
      return { icon: 'assets/images/hud/rel-crazy-in-love.png', label: 'CRAZY IN LOVE', count };
    }
    if (count === 2) {
      return { icon: 'assets/images/hud/rel-not-so-hot.png', label: 'NOT SO HOT', count };
    }
    return {
      icon: count === 0 ? 'assets/images/hud/rel-hot-together.png' : 'assets/images/hud/rel-running-on-empty.png',
      label: count === 0 ? 'HOT TOGETHER' : 'RUNNING ON EMPTY',
      count,
    };
  }

  private buildCharacterRows(char?: CharacterSaveProfile): CharacterStatRow[] {
    if (!char) return [];
    const lvl = (n?: number) => (n !== undefined ? `LVL ${Math.min(4, Math.max(1, n))}/4` : '—');
    const num = (n?: number) => (n !== undefined && Number.isFinite(n) ? this.numFmt.format(n) : '—');

    return [
      { label: 'POCKET CASH', value: this.formatMoney(char.pocketCash), badge: 'cash' },
      { label: 'MONEY EARNED', value: this.formatMoney(char.moneyEarned) },
      { label: 'TIME PLAYED', value: this.formatDuration(char.timePlayedMs) },
      { label: 'STRENGTH', value: lvl(char.strengthLevelUps), badge: 'strength' },
      { label: 'CARDIO', value: lvl(char.cardioLevelUps), badge: 'cardio' },
      { label: 'FOCUS', value: lvl(char.focusLevelUps), badge: 'focus' },
      { label: 'GYM EXERCISES', value: num(char.gymExercises) },
      { label: 'ROBBERIES COMMITTED', value: num(char.robberiesCommitted) },
      { label: 'CLEAN ROBBERIES', value: num(char.cleanRobberies) },
      {
        label: 'TOTAL ACCURACY',
        value: char.totalAccuracyPct !== undefined ? `${char.totalAccuracyPct.toFixed(1)}%` : '—',
      },
      { label: 'STEALTH TAKEDOWNS', value: num(char.stealthTakedowns) },
      { label: 'VEHICLES STOLEN', value: num(char.vehiclesStolen) },
      { label: 'TIMES WANTED', value: num(char.timesWanted) },
      { label: 'CRIMES REPORTED', value: num(char.crimesReported) },
      { label: 'TIME IN COMBAT', value: this.formatDuration(char.timeInCombatMs) },
      { label: 'FAVORITE VEHICLE', value: (char.favoriteVehicle || '—').toUpperCase() },
      { label: 'FAVORITE WEAPON', value: (char.favoriteWeapon || '—').toUpperCase() },
    ];
  }
}
