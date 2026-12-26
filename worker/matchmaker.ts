/**
 * Matchmaker Durable Object — QUICK RACE allocator.
 *
 * Tracks public room codes returned for quick races, checks each candidate's
 * RaceRoom status for an open lobby, prunes stale/full entries and creates a
 * fresh 5-character room code when no open room exists.
 */

import {
  MAX_PLAYERS,
  generateRoomCode,
  isRecord,
  normalizeRoomCode,
} from '../src/shared/protocol';

const ENTRY_TTL_MS = 2 * 60_000;
const MAX_ENTRIES = 32;
const MAX_CREATE_ATTEMPTS = 8;

interface QuickEntry {
  code: string;
  updatedAt: number;
}

interface RoomStatus {
  ok?: boolean;
  room?: string;
  phase?: string;
  players?: number;
  connected?: number;
  open?: boolean;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export class Matchmaker implements DurableObject {
  private readonly state: DurableObjectState;
  private readonly env: Env;
  private readonly ready: Promise<void>;
  private entries: QuickEntry[] = [];
  private quickQueue: Promise<unknown> = Promise.resolve();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    this.ready = state.blockConcurrencyWhile(async () => {
      const saved = await state.storage.get<QuickEntry[]>('open');
      if (Array.isArray(saved)) {
        this.entries = saved.filter(
          (e): e is QuickEntry =>
            isRecord(e) && typeof e.code === 'string' && typeof e.updatedAt === 'number',
        );
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname !== '/quick' || request.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }
    // Serialize allocations so concurrent quick-race requests do not mint
    // separate rooms while an await to a RaceRoom status check is in flight.
    const run = this.quickQueue.then(() => this.allocateQuickRoom());
    this.quickQueue = run.catch(() => undefined);
    return run;
  }

  private async allocateQuickRoom(): Promise<Response> {
    const now = Date.now();
    this.entries = this.entries.filter((e) => now - e.updatedAt <= ENTRY_TTL_MS);

    const candidates = this.entries.slice().sort((a, b) => b.updatedAt - a.updatedAt);
    const remaining: QuickEntry[] = [];
    let chosen: string | null = null;
    for (const entry of candidates) {
      if (chosen) {
        remaining.push(entry);
        continue;
      }
      const status = await this.roomStatus(entry.code);
      if (status && status.open === true) {
        chosen = entry.code;
        remaining.push({ code: entry.code, updatedAt: now });
      }
    }
    this.entries = remaining;

    if (!chosen) {
      for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt++) {
        const code = generateRoomCode();
        if (!normalizeRoomCode(code)) continue;
        const existing = this.entries.find((e) => e.code === code);
        if (existing) continue;
        const status = await this.roomStatus(code);
        const open = status ? status.open === true && (status.players ?? 0) === 0 : true;
        if (!open) continue;
        chosen = code;
        this.entries.unshift({ code, updatedAt: now });
        if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
        break;
      }
    }

    if (!chosen) return jsonResponse({ ok: false, error: 'no_room' }, 503);
    await this.persist();
    return jsonResponse({ ok: true, code: chosen });
  }

  private async roomStatus(code: string): Promise<RoomStatus | null> {
    const stub = this.env.RACE_ROOM.get(this.env.RACE_ROOM.idFromName('room:' + code));
    try {
      const response = await stub.fetch(`https://room.internal/internal/status?room=${code}`);
      if (!response.ok) return null;
      const data: unknown = await response.json();
      if (!isRecord(data)) return null;
      const status: RoomStatus = {
        open: data.open === true,
        players: typeof data.players === 'number' ? data.players : 0,
        connected: typeof data.connected === 'number' ? data.connected : 0,
      };
      return status.players !== undefined && status.connected !== undefined ? status : null;
    } catch {
      return null;
    }
  }

  private async persist(): Promise<void> {
    await this.state.storage.put('open', this.entries);
  }
}
