/**
 * Multiplayer room client (W20 bootstrap). Thin WebSocket transport around
 * the shared protocol with token reconnect inside the 15 s grace window and
 * ping/latency tracking. Not wired into the game UI yet — the W20 feature flag
 * stays off until W21 adds the lobby/race screens.
 */

import {
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  type ClientMessage,
  type RoomConfig,
  type RosterPlayer,
  type ServerMessage,
  type TrackId,
  type VehicleId,
} from './protocol';
import { decodeServerMessage, encodeClientMessage } from './protocol';

/** Master switch for multiplayer UI/wiring (W21 onward). */
export const MULTIPLAYER_FEATURE_ENABLED = true;

/** Short retry window for pre-welcome failures (bad code, blocked WS). */
const PRE_WELCOME_RETRY_MS = 1800;

export type RoomConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed'
  | 'error';

export type RoomTarget = { room: string } | { quick: true };

export interface RoomClientHello {
  name: string;
  vehicle: VehicleId;
  paint: number;
  token?: string;
}

export interface RoomClientOptions {
  /** Page URL or ws(s) URL; defaults to the current page origin. */
  baseUrl?: string;
  onMessage?: (message: ServerMessage) => void;
  onStatus?: (status: RoomConnectionStatus) => void;
  /** Raw payload byte length per decoded server message (QA metrics). */
  onRawMessage?: (bytes: number, message: ServerMessage) => void;
}

export class RoomClient {
  private readonly options: RoomClientOptions;
  private socket: WebSocket | null = null;
  private status: RoomConnectionStatus = 'idle';
  private target: RoomTarget | null = null;
  private hello: RoomClientHello | null = null;
  private tokenValue: string | null = null;
  private playerIdValue: number | null = null;
  private roomValue: string | null = null;
  private rosterValue: RosterPlayer[] | null = null;
  private configValue: RoomConfig | null = null;
  private gridValue: number[] | null = null;
  private latencyMsValue = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectDeadline = 0;
  private reconnectAttempt = 0;
  private manualClose = false;
  private wanted = false;

  constructor(options: RoomClientOptions = {}) {
    this.options = options;
  }

  get playerId(): number | null {
    return this.playerIdValue;
  }

  get token(): string | null {
    return this.tokenValue;
  }

  get room(): string | null {
    return this.roomValue;
  }

  get latencyMs(): number {
    return this.latencyMsValue;
  }

  get roster(): readonly RosterPlayer[] | null {
    return this.rosterValue;
  }

  get config(): RoomConfig | null {
    return this.configValue;
  }

  get grid(): readonly number[] | null {
    return this.gridValue;
  }

  get connectionStatus(): RoomConnectionStatus {
    return this.status;
  }

  /** Begin a room or quick-race session. Passing `hello.token` resumes a seat. */
  connect(target: RoomTarget, hello: RoomClientHello): void {
    this.stopTimers();
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onclose = null;
      try {
        this.socket.close(1000, 'reconnect');
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
    this.target = 'room' in target ? { room: target.room } : { quick: true };
    this.hello = { ...hello };
    this.tokenValue = hello.token ?? null;
    this.playerIdValue = null;
    this.roomValue = null;
    this.rosterValue = null;
    this.configValue = null;
    this.gridValue = null;
    this.manualClose = false;
    this.wanted = true;
    this.reconnectAttempt = 0;
    // Pre-welcome failures (invalid room, blocked WS) retry briefly only;
    // welcome upgrades the deadline to the 15 s seat grace window below.
    this.reconnectDeadline = Date.now() + PRE_WELCOME_RETRY_MS;
    this.openSocket();
  }

  /** Send any protocol client message; returns false when not connected. */
  send(message: ClientMessage): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(encodeClientMessage(message));
      return true;
    } catch {
      return false;
    }
  }

  sendLobby(
    ready: boolean,
    vehicle: VehicleId,
    paint: number,
    laps?: number,
    track?: TrackId,
    distanceM?: number,
  ): boolean {
    const msg: Extract<ClientMessage, { t: 'lobby' }> = { t: 'lobby', ready, vehicle, paint };
    if (typeof laps === 'number') msg.laps = laps;
    if (track !== undefined) msg.track = track;
    if (typeof distanceM === 'number') msg.distanceM = distanceM;
    return this.send(msg);
  }

  sendStart(laps: number, track?: TrackId, distanceM?: number): boolean {
    const msg: Extract<ClientMessage, { t: 'start' }> = { t: 'start', laps };
    if (track !== undefined) msg.track = track;
    if (typeof distanceM === 'number') msg.distanceM = distanceM;
    return this.send(msg);
  }

  sendReturnLobby(): boolean {
    return this.send({ t: 'returnLobby' });
  }

  sendPing(): boolean {
    return this.send({ t: 'ping', ts: Date.now() });
  }

  /** Leave the room explicitly and stop reconnecting. */
  close(): void {
    this.manualClose = true;
    this.wanted = false;
    this.stopTimers();
    if (this.socket && this.socket.readyState === 1) {
      this.send({ t: 'leave' });
    }
    if (this.socket) {
      this.socket.onclose = null;
      try {
        this.socket.close(1000, 'leave');
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
    this.setStatus('closed');
  }

  /** Tear down without sending leave (page unload / test cleanup). */
  dispose(): void {
    this.manualClose = true;
    this.wanted = false;
    this.stopTimers();
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onclose = null;
      try {
        this.socket.close(1000, 'dispose');
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
    this.setStatus('closed');
  }

  private buildSocketUrl(): string | null {
    if (!this.target) return null;
    const base =
      this.options.baseUrl ??
      (typeof location !== 'undefined' ? location.href : 'http://127.0.0.1:8787/');
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      return null;
    }
    if (url.protocol === 'http:') url.protocol = 'ws:';
    else if (url.protocol === 'https:') url.protocol = 'wss:';
    url.pathname = '/ws';
    url.search = '';
    if ('room' in this.target) url.searchParams.set('room', this.target.room);
    else url.searchParams.set('quick', '1');
    return url.toString();
  }

  private openSocket(): void {
    if (!this.wanted || !this.target || !this.hello) return;
    const url = this.buildSocketUrl();
    if (!url) {
      this.setStatus('error');
      return;
    }
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    let welcomed = false;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.setStatus('connected');
      const hello = this.hello;
      if (!hello) return;
      const message: ClientMessage = {
        t: 'hello',
        v: PROTOCOL_VERSION,
        name: hello.name,
        vehicle: hello.vehicle,
        paint: hello.paint,
      };
      if (this.tokenValue) message.token = this.tokenValue;
      if ('room' in (this.target ?? {})) message.room = (this.target as { room: string }).room;
      else if (this.target) message.quick = true;
      this.send(message);
      this.startPing();
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      if (typeof event.data !== 'string') return;
      const message = decodeServerMessage(event.data);
      if (!message) return;
      if (message.t === 'welcome') welcomed = true;
      this.handleMessage(message, event.data.length);
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      // Close always follows in browsers; reconnect is scheduled there.
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopPing();
      if (this.manualClose || !this.wanted) {
        this.setStatus('closed');
        return;
      }
      // A seated client gets a fresh 15 s server reconnect grace on drop;
      // pre-welcome failures (bad code, room full) only retry inside the
      // window opened by connect().
      if (welcomed) this.reconnectDeadline = Date.now() + RECONNECT_GRACE_MS;
      this.scheduleReconnect();
    };
  }

  private handleMessage(message: ServerMessage, rawBytes = 0): void {
    switch (message.t) {
      case 'welcome':
        this.playerIdValue = message.playerId;
        this.tokenValue = message.token;
        this.roomValue = message.room;
        this.configValue = message.config;
        this.rosterValue = message.roster;
        this.gridValue = message.grid;
        this.reconnectAttempt = 0;
        this.reconnectDeadline = Date.now() + RECONNECT_GRACE_MS;
        break;
      case 'lobby':
        this.rosterValue = message.roster;
        this.configValue = message.config;
        break;
      case 'pong':
        if (typeof message.ts === 'number') {
          this.latencyMsValue = Math.max(0, Date.now() - message.ts);
        }
        break;
      default:
        break;
    }
    if (rawBytes > 0) this.options.onRawMessage?.(rawBytes, message);
    this.options.onMessage?.(message);
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.wanted || !this.target || !this.hello) {
      this.setStatus('closed');
      return;
    }
    const now = Date.now();
    if (now >= this.reconnectDeadline) {
      this.wanted = false;
      this.setStatus('closed');
      return;
    }
    this.setStatus('reconnecting');
    this.reconnectAttempt += 1;
    const delay = Math.min(2000, 250 * 2 ** Math.min(3, this.reconnectAttempt - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ t: 'ping', ts: Date.now() });
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private stopTimers(): void {
    this.stopPing();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setStatus(status: RoomConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }
}
