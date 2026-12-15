import { Injectable, effect, inject, signal } from '@angular/core';
import { SaveParserService } from './save-parser.service';
import { TrackingService } from './tracking.service';

const LAST_WATCHED_SAVE_HASH_KEY = 'gtavi_last_watched_save_hash';

export interface SaveAutoUpdateEvent {
  displayName: string;
  added: number;
  removed: number;
  at: number;
}

interface SaveWatchSocketMessage {
  type?: string;
  enabled?: boolean;
  displayName?: string;
  hash?: string;
  updatedAt?: string;
}

@Injectable({
  providedIn: 'root',
})
export class SaveWatchService {
  private readonly tracking = inject(TrackingService);
  private readonly saveParser = inject(SaveParserService);

  readonly watchEnabled = signal<boolean>(false);
  readonly watchedSaveName = signal<string | null>(null);
  readonly lastAutoUpdate = signal<SaveAutoUpdateEvent | null>(null);
  readonly lastError = signal<string | null>(null);

  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private applying = false;
  private pendingMessage: SaveWatchSocketMessage | null = null;
  private lastAppliedHash = this.readLastHash();

  constructor() {
    effect(() => {
      const exeMode = this.tracking.isExecutableMode();
      if (typeof window === 'undefined') return;

      if (!exeMode) {
        this.disconnect();
        return;
      }

      if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
        this.reconnectAttempt = 0;
        this.connect();
      }
    });

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onWake = () => {
        if (document.visibilityState === 'visible' && this.tracking.isExecutableMode()) {
          void this.checkStatusAndSync();
        }
      };
      document.addEventListener('visibilitychange', onWake);
      window.addEventListener('focus', onWake);
    }
  }

  private async checkStatusAndSync(): Promise<void> {
    try {
      const resp = await fetch('/api/save-watch/status', { cache: 'no-store' });
      if (!resp.ok) return;
      const st = (await resp.json()) as {
        enabled?: boolean;
        displayName?: string;
        hasSave?: boolean;
        hash?: string;
        updatedAt?: string;
      };
      this.watchEnabled.set(!!st.enabled);
      this.watchedSaveName.set(st.displayName || null);

      if (st.enabled && st.hasSave && st.hash && st.hash !== this.lastAppliedHash) {
        this.handleSocketMessage({
          type: 'save-updated',
          enabled: true,
          displayName: st.displayName,
          hash: st.hash,
          updatedAt: st.updatedAt,
        });
      }
    } catch {
      // Ignore transient status fetch errors
    }
  }

  private readLastHash(): string | null {
    try {
      return localStorage.getItem(LAST_WATCHED_SAVE_HASH_KEY);
    } catch {
      return null;
    }
  }

  private writeLastHash(hash: string): void {
    this.lastAppliedHash = hash;
    try {
      localStorage.setItem(LAST_WATCHED_SAVE_HASH_KEY, hash);
    } catch {
      // Ignore storage quota errors
    }
  }

  private connect(): void {
    this.clearReconnectTimer();
    this.closeSocket();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/save-watch/stream`;

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.reconnectAttempt = 0;
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket) return;
        try {
          const msg = JSON.parse(String(event.data)) as SaveWatchSocketMessage;
          this.handleSocketMessage(msg);
        } catch {
          // Ignore malformed message
        }
      };

      socket.onerror = () => {
        // Reconnect handled by onclose
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        if (this.tracking.isExecutableMode()) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private handleSocketMessage(msg: SaveWatchSocketMessage): void {
    this.watchEnabled.set(!!msg.enabled);
    this.watchedSaveName.set(msg.displayName || null);

    if (msg.type !== 'save-updated' || !msg.enabled || !msg.hash) {
      return;
    }

    if (msg.hash === this.lastAppliedHash) {
      return;
    }

    if (this.applying) {
      this.pendingMessage = msg;
      return;
    }

    void this.fetchAndApplySave(msg);
  }

  private async fetchAndApplySave(msg: SaveWatchSocketMessage): Promise<void> {
    this.applying = true;
    try {
      const resp = await fetch('/api/save-watch/latest', { cache: 'no-store' });
      if (!resp.ok) return;

      const buffer = await resp.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const displayName = msg.displayName || resp.headers.get('X-Save-Name') || 'save';
      const serverHash = resp.headers.get('X-Save-Hash') || msg.hash || '';

      const res = await this.saveParser.parseSaveBytes(bytes, displayName);

      let added = 0;
      let removed = 0;
      const col = this.tracking.collectedMarkersMap();
      const chk = this.tracking.checklistCompletedMap();
      for (const [k, v] of res.markers) {
        if (!!col[k] !== v) v ? added++ : removed++;
      }
      for (const [k, v] of res.checklist) {
        if (!!chk[k] !== v) v ? added++ : removed++;
      }

      this.tracking.applySaveProgress(res);
      this.tracking.setSaveDetails(res.details ?? null);

      if (serverHash) {
        this.writeLastHash(serverHash);
      }

      this.lastError.set(null);
      this.lastAutoUpdate.set({
        displayName,
        added,
        removed,
        at: Date.now(),
      });
    } catch (err: any) {
      this.lastError.set(err?.message ? String(err.message) : 'Failed to auto-update save.');
    } finally {
      this.applying = false;
      const next = this.pendingMessage;
      this.pendingMessage = null;
      if (next && next.hash && next.hash !== this.lastAppliedHash) {
        void this.fetchAndApplySave(next);
      }
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delayMs = Math.min(10000, 1000 * Math.pow(1.5, Math.min(this.reconnectAttempt, 6)));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      if (this.tracking.isExecutableMode()) {
        this.connect();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }

  private disconnect(): void {
    this.clearReconnectTimer();
    this.closeSocket();
  }
}
