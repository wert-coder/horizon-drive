/**
 * Horizon Drive Cloudflare Worker entry.
 *
 * Routes same-origin WebSocket multiplayer requests (/ws?room=CODE or
 * /ws?quick=1) to Durable Object race rooms, serves /api/health, and lets
 * Cloudflare static assets serve the built game for everything else.
 */

import {
  PROTOCOL_VERSION,
  isRecord,
  normalizeRoomCode,
} from '../src/shared/protocol';

export { RaceRoom } from './race-room';
export { Matchmaker } from './matchmaker';

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const merged: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  };
  return new Response(JSON.stringify(data), { status, headers: merged });
}

async function resolveQuickRoom(env: Env): Promise<string | null> {
  try {
    const stub = env.MATCHMAKER.get(env.MATCHMAKER.idFromName('matchmaker'));
    const response = await stub.fetch('https://matchmaker.internal/quick', { method: 'POST' });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!isRecord(data)) return null;
    return normalizeRoomCode(data.code);
  } catch {
    return null;
  }
}

async function handleSocket(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ t: 'error', code: 'method_not_allowed', message: 'Use GET for /ws' }, 405, {
      allow: 'GET',
    });
  }
  const quickParam = url.searchParams.get('quick');
  const wantsQuick = quickParam === '1' || quickParam === 'true';
  const roomParam = url.searchParams.get('room');
  let code: string | null = null;

  if (wantsQuick && roomParam !== null) {
    return jsonResponse(
      { t: 'error', code: 'invalid_target', message: 'Use either room or quick, not both' },
      400,
    );
  }
  if (roomParam !== null || !wantsQuick) {
    code = normalizeRoomCode(roomParam);
    if (!code) {
      return jsonResponse(
        { t: 'error', code: 'invalid_room', message: 'Room code must be 5 valid characters' },
        400,
      );
    }
  }

  const upgrade = request.headers.get('upgrade');
  if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
    return jsonResponse(
      { t: 'error', code: 'upgrade_required', message: 'Expected WebSocket upgrade' },
      426,
      { upgrade: 'websocket' },
    );
  }

  if (wantsQuick) {
    code = await resolveQuickRoom(env);
    if (!code) {
      return jsonResponse(
        { t: 'error', code: 'matchmaker_unavailable', message: 'Could not allocate a room' },
        503,
      );
    }
  }
  if (!code) {
    return jsonResponse(
      { t: 'error', code: 'invalid_room', message: 'Room code must be 5 valid characters' },
      400,
    );
  }

  const roomUrl = new URL(request.url);
  roomUrl.pathname = '/ws';
  roomUrl.search = `?room=${code}`;
  const stub = env.RACE_ROOM.get(env.RACE_ROOM.idFromName('room:' + code));
  return stub.fetch(new Request(roomUrl.toString(), request));
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      if (request.method !== 'GET') {
        return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
      }
      return jsonResponse({
        ok: true,
        service: 'horizon-drive',
        protocol: PROTOCOL_VERSION,
        time: Date.now(),
      });
    }

    if (url.pathname === '/ws') {
      return handleSocket(request, url, env);
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
