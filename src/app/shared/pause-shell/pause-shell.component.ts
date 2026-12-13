import { CommonModule } from '@angular/common';
import { Component, input, output } from '@angular/core';

@Component({
  selector: 'app-pause-shell',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="pause-shell-backdrop fixed inset-x-0 top-11 bottom-0 z-25 flex flex-col justify-between overflow-hidden select-none text-white"
    >
      <div class="flex-1 flex items-center justify-center px-4 sm:px-10 min-h-0">
        <ng-content />
      </div>

      <div class="relative px-6 pb-4 flex items-center justify-between min-h-[44px]">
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
    `,
  ],
})
export class PauseShellComponent {
  readonly exitLabel = input<string>('EXIT');
  readonly exit = output<void>();
}
