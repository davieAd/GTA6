import { CommonModule } from '@angular/common';
import { Component, input, output } from '@angular/core';

@Component({
  selector: 'app-pause-shell',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="pause-shell-backdrop fixed inset-x-0 top-11 bottom-0 z-25 flex flex-col justify-between overflow-hidden select-none text-white"
      [class.pause-shell-green]="theme() === 'green'"
    >
      <ng-content select="[pauseBackdrop]" />

      <div class="relative z-10 flex-1 overflow-y-auto flex justify-center px-3 sm:px-10 py-4 min-h-0">
        <div class="w-full my-auto flex justify-center">
          <ng-content />
        </div>
      </div>

      <div class="relative z-10 px-3 sm:px-6 pb-3 sm:pb-4 pt-2 flex items-center justify-between gap-2 min-h-[44px] shrink-0">
        <div class="flex items-center">
          <ng-content select="[pauseFooterLeft]" />
        </div>

        <div class="flex items-center justify-center">
          <ng-content select="[pauseFooterCenter]" />
        </div>

        <div class="flex items-center gap-4">
          <ng-content select="[pauseFooterRight]" />
          <button
            type="button"
            (click)="exit.emit()"
            class="px-4 py-1.5 rounded-[2px] bg-[#141820]/85 hover:bg-white/15 border border-white/15 font-artdeco text-[16px] tracking-[0.06em] uppercase text-white/85 hover:text-white transition cursor-pointer"
          >
            {{ exitLabel() }}
          </button>
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      .pause-shell-backdrop {
        background: radial-gradient(circle at 50% 42%, #68427d 0%, #3d2852 52%, #1d152b 100%);
      }
      .pause-shell-backdrop.pause-shell-green {
        background: radial-gradient(circle at 50% 42%, #2c5c3e 0%, #173723 54%, #0b1c12 100%);
      }
    `,
  ],
})
export class PauseShellComponent {
  readonly theme = input<'purple' | 'green'>('purple');
  readonly exitLabel = input<string>('EXIT');
  readonly exit = output<void>();
}
