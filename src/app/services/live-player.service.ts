import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { TrackingService } from './tracking.service';

export interface PlayerTelemetry {
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  locationVisible: boolean;
  inVehicle: boolean;
  character: string;
  timestampMs: number;
}

export type LiveConnectionState = 'disconnected' | 'connecting' | 'connected';

const LIVE_ENABLED_KEY = 'gtavi_live_player_enabled';
const LIVE_FOLLOW_KEY = 'gtavi_live_player_follow';
const LIVE_ROTATE_KEY = 'gtavi_live_player_rotate';
const LIVE_WS_PORT_KEY = 'gtavi_live_ws_port';

@Injectable({
  providedIn: 'root',
})
export class LivePlayerService {
  private readonly tracking = inject(TrackingService);

  readonly liveEnabled = signal<boolean>(this.readBool(LIVE_ENABLED_KEY, true));
  readonly followPlayer = signal<boolean>(this.readBool(LIVE_FOLLOW_KEY, false));
  readonly rotateWithPlayer = signal<boolean>(this.readBool(LIVE_ROTATE_KEY, false));
  readonly wsPort = signal<number>(this.readPort(LIVE_WS_PORT_KEY, 8765));

  readonly connectionState = signal<LiveConnectionState>('disconnected');
  readonly telemetry = signal<PlayerTelemetry | null>(null);
  readonly isStale = signal<boolean>(false);

  readonly transportMode = computed<'tray' | 'direct'>(() =>
    this.tracking.isExecutableMode() ? 'tray' : 'direct'
  );

  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  private lastPacketAt = 0;
  private reconnectAttempt = 0;
  private activeUrl = '';

  constructor() {
    if (typeof window !== 'undefined') {
      this.staleTimer = setInterval(() => {
        if (this.lastPacketAt > 0 && Date.now() - this.lastPacketAt > 4000) {
          this.isStale.set(true);
        }
      }, 1000);
    }

    effect(() => {
      const enabled = this.liveEnabled();
      const mode = this.transportMode();
      const port = this.wsPort();

      if (typeof window === 'undefined') return;

      if (!enabled) {
        this.disconnect();
        return;
      }

      const targetUrl = this.buildWsUrl(mode, port);
      if (targetUrl !== this.activeUrl || this.connectionState() === 'disconnected') {
        this.reconnectAttempt = 0;
        this.connect(targetUrl);
      }
    });
  }

  toggleLiveEnabled(): void {
    const next = !this.liveEnabled();
    this.liveEnabled.set(next);
    this.writeStorage(LIVE_ENABLED_KEY, String(next));
  }

  toggleFollowPlayer(): void {
    const next = !this.followPlayer();
    this.followPlayer.set(next);
    this.writeStorage(LIVE_FOLLOW_KEY, String(next));
  }

  toggleRotateWithPlayer(): void {
    const next = !this.rotateWithPlayer();
    this.rotateWithPlayer.set(next);
    this.writeStorage(LIVE_ROTATE_KEY, String(next));
  }

  setWsPort(port: number): void {
    if (!Number.isFinite(port) || port < 1 || port > 65535) return;
    const clean = Math.floor(port);
    this.wsPort.set(clean);
    this.writeStorage(LIVE_WS_PORT_KEY, String(clean));
  }

  private buildWsUrl(mode: 'tray' | 'direct', port: number): string {
    if (mode === 'tray') {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/api/player/stream`;
    }
    return `ws://127.0.0.1:${port}/ws`;
  }

  private connect(url: string): void {
    this.clearReconnectTimer();
    this.closeSocket();

    this.activeUrl = url;
    this.connectionState.set('connecting');

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.reconnectAttempt = 0;
        this.connectionState.set('connected');
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as Partial<PlayerTelemetry>;
          if (
            typeof parsed.x === 'number' &&
            Number.isFinite(parsed.x) &&
            typeof parsed.y === 'number' &&
            Number.isFinite(parsed.y)
          ) {
            this.lastPacketAt = Date.now();
            this.isStale.set(false);
            this.telemetry.set({
              x: parsed.x,
              y: parsed.y,
              z: typeof parsed.z === 'number' ? parsed.z : 0,
              heading: typeof parsed.heading === 'number' ? parsed.heading : 0,
              speed: typeof parsed.speed === 'number' ? parsed.speed : 0,
              locationVisible: parsed.locationVisible !== false,
              inVehicle: parsed.inVehicle === true,
              character: typeof parsed.character === 'string' ? parsed.character : 'jason',
              timestampMs: typeof parsed.timestampMs === 'number' ? parsed.timestampMs : Date.now(),
            });
          }
        } catch {
          // Ignore malformed telemetry frames
        }
      };

      socket.onerror = () => {
        // onclose will handle reconnect scheduling
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.connectionState.set('disconnected');
        if (this.liveEnabled()) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.connectionState.set('disconnected');
      if (this.liveEnabled()) {
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delayMs = Math.min(5000, 1000 * Math.pow(1.5, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 6);
    this.reconnectTimer = setTimeout(() => {
      if (!this.liveEnabled()) return;
      const targetUrl = this.buildWsUrl(this.transportMode(), this.wsPort());
      this.connect(targetUrl);
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  disconnect(): void {
    this.clearReconnectTimer();
    this.closeSocket();
    this.activeUrl = '';
    this.connectionState.set('disconnected');
    this.telemetry.set(null);
    this.isStale.set(false);
  }

  private readBool(key: string, fallback: boolean): boolean {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return fallback;
      return raw === 'true';
    } catch {
      return fallback;
    }
  }

  private readPort(key: string, fallback: number): number {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.floor(n) : fallback;
    } catch {
      return fallback;
    }
  }

  private writeStorage(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage errors
    }
  }
}
