// Multiplayer race QA (W20 bootstrap): starts `wrangler dev --local` unless a
// URL is supplied, then drives raw WebSocket protocol clients against the
// worker + Durable Objects.
//
// Usage:
//   npm run build && npm run qa:race
//   node scripts/qa-race.mjs http://127.0.0.1:8787/
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrowserQa } from './qa-race-browser.mjs';
import { runW22RawQa } from './qa-race-w22-raw.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argUrl = process.argv[2];
const external = typeof argUrl === 'string' && /^https?:\/\//.test(argUrl);
const port = Number(process.env.QA_RACE_PORT ?? 8787);
const baseUrl = external ? argUrl.replace(/\/?$/, '/') : `http://127.0.0.1:${port}/`;
const wsBase = baseUrl.replace(/^http/, 'ws');

let server = null;
let serverLog = '';
let tempDir = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (value) => JSON.stringify(value);

let passed = 0;
let failed = 0;
let total = 0;
const failures = [];

function check(name, ok, detail) {
  total += 1;
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function startServer() {
  if (external) return;
  if (!existsSync(join(root, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first');
  }
  tempDir = mkdtempSync(join(tmpdir(), 'hd-qa-race-'));
  serverLog = join(tempDir, 'wrangler.log');
  const logFd = openSync(serverLog, 'a');
  server = spawn(
    'npx',
    [
      '--yes',
      'wrangler@4',
      'dev',
      '--local',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--config',
      'wrangler.jsonc',
      '--persist-to',
      join(tempDir, 'state'),
      '--show-interactive-dev-session=false',
    ],
    {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
      stdio: ['ignore', logFd, logFd],
      detached: process.platform !== 'win32',
    },
  );
  const start = Date.now();
  let lastError = '';
  while (Date.now() - start < 90_000) {
    if (server.exitCode !== null) {
      throw new Error(`wrangler dev exited early with code ${server.exitCode}`);
    }
    try {
      const res = await fetch(new URL('api/health', baseUrl));
      await res.arrayBuffer();
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = String(err?.message ?? err);
    }
    await sleep(250);
  }
  throw new Error(`worker health timeout (${lastError})`);
}

async function stopServer() {
  if (server) {
    const proc = server;
    server = null;
    if (proc.exitCode === null) {
      try {
        if (process.platform !== 'win32' && proc.pid) process.kill(-proc.pid, 'SIGTERM');
        else proc.kill('SIGTERM');
      } catch {
        /* already gone */
      }
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          try {
            if (process.platform !== 'win32' && proc.pid) process.kill(-proc.pid, 'SIGKILL');
            else proc.kill('SIGKILL');
          } catch {
            /* already gone */
          }
          resolveExit();
        }, 4000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
  }
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    tempDir = null;
  }
}

class RawClient {
  constructor(label) {
    this.label = label;
    this.ws = null;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.closeInfo = null;
    this.closeWaiters = [];
  }

  connect(url) {
    return new Promise((resolveConnect, rejectConnect) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        rejectConnect(new Error(`connect timeout ${this.label}`));
      }, 10_000);
      ws.addEventListener('open', () => {
        clearTimeout(timeout);
        if (settled) return;
        settled = true;
        resolveConnect(this);
      });
      ws.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        } catch {
          return;
        }
        this.messages.push(message);
        this.flushWaiters();
      });
      ws.addEventListener('error', () => {
        if (settled) return;
        clearTimeout(timeout);
        settled = true;
        rejectConnect(new Error(`connect error ${this.label}`));
      });
      ws.addEventListener('close', (event) => {
        this.closed = true;
        this.closeInfo = { code: event.code, reason: event.reason, wasClean: event.wasClean };
        clearTimeout(timeout);
        if (!settled) {
          settled = true;
          rejectConnect(new Error(`connect closed ${this.label} code=${event.code}`));
        }
        for (const waiter of this.closeWaiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.resolve(this.closeInfo);
        }
        for (const waiter of this.waiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(`closed while waiting for ${waiter.label} (${this.label})`));
        }
      });
    });
  }

  flushWaiters() {
    for (const waiter of this.waiters.slice()) {
      const found = this.messages.find(waiter.pred);
      if (!found) continue;
      this.waiters = this.waiters.filter((w) => w !== waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(found);
    }
  }

  waitFor(pred, label, timeoutMs = 8000) {
    const existing = this.messages.find(pred);
    if (existing) return Promise.resolve(existing);
    if (this.closed) return Promise.reject(new Error(`closed before ${label} (${this.label})`));
    return new Promise((resolveWait, rejectWait) => {
      const waiter = {
        pred,
        label,
        resolve: resolveWait,
        reject: rejectWait,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          rejectWait(new Error(`timeout waiting for ${label} (${this.label})`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  waitClose(timeoutMs = 5000) {
    if (this.closed) return Promise.resolve(this.closeInfo);
    return new Promise((resolveClose, rejectClose) => {
      const waiter = {
        resolve: resolveClose,
        timer: setTimeout(() => {
          this.closeWaiters = this.closeWaiters.filter((w) => w !== waiter);
          rejectClose(new Error(`timeout waiting for close (${this.label})`));
        }, timeoutMs),
      };
      this.closeWaiters.push(waiter);
    });
  }

  sendRaw(text) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error(`socket not open (${this.label})`);
    this.ws.send(text);
  }

  send(message) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error(`socket not open (${this.label})`);
    this.ws.send(JSON.stringify(message));
  }

  close() {
    try {
      if (this.ws && this.ws.readyState <= 1) this.ws.close(1000, 'qa');
    } catch {
      /* ignore */
    }
  }
}

const clients = [];
function client(label) {
  const c = new RawClient(label);
  clients.push(c);
  return c;
}

function hello(name, vehicle, paint, extra = {}) {
  return { t: 'hello', v: 1, name, vehicle, paint, ...extra };
}

async function connectClient(label, target, helloMessage) {
  const c = client(label);
  await c.connect(`${wsBase}${target}`);
  c.send(helloMessage);
  return c;
}

async function run() {
  await startServer();

  // ---------------------------------------------------------------- health/static
  const healthRes = await fetch(new URL('api/health', baseUrl));
  const health = await healthRes.json();
  check(
    'GET /api/health returns service metadata with no-store',
    healthRes.status === 200 &&
      health?.ok === true &&
      health?.service === 'horizon-drive' &&
      health?.protocol === 1 &&
      typeof health?.time === 'number' &&
      (healthRes.headers.get('cache-control') ?? '').includes('no-store'),
    fmt({ status: healthRes.status, ok: health?.ok, protocol: health?.protocol }),
  );

  const indexRes = await fetch(new URL('', baseUrl));
  const indexHtml = await indexRes.text();
  const indexHasBundle = /assets\/index-[^"]+\.js/.test(indexHtml);
  check(
    'static index routes through Worker/assets unchanged',
    indexRes.status === 200 &&
      (indexRes.headers.get('content-type') ?? '').includes('text/html') &&
      indexHtml.includes('HORIZON') &&
      indexHasBundle,
    fmt({ status: indexRes.status, hasBundle: indexHasBundle }),
  );

  const ogRes = await fetch(new URL('og.jpg', baseUrl));
  await ogRes.arrayBuffer();
  check(
    'static /og.jpg still served',
    ogRes.status === 200 && (ogRes.headers.get('content-type') ?? '').startsWith('image/'),
    fmt({ status: ogRes.status, type: ogRes.headers.get('content-type') }),
  );

  const api404Res = await fetch(new URL('api/unknown', baseUrl));
  const api404 = await api404Res.json();
  check(
    'unknown /api/* returns JSON 404',
    api404Res.status === 404 && api404?.ok === false && api404?.error === 'not_found',
    fmt({ status: api404Res.status, body: api404 }),
  );

  // ------------------------------------------------------------- ws route guards
  for (const code of ['BAD', '0O1I2', 'ABCDE1', '12345']) {
    const res = await fetch(new URL(`ws?room=${code}`, baseUrl));
    const body = await res.json();
    check(
      `invalid room code ${code} rejected with 400`,
      res.status === 400 && body?.code === 'invalid_room',
      fmt({ status: res.status, code: body?.code }),
    );
  }

  const noUpgrade = await fetch(new URL('ws?room=ABCDE', baseUrl));
  const noUpgradeBody = await noUpgrade.json();
  check(
    'non-upgrade /ws request returns 426 upgrade_required',
    noUpgrade.status === 426 && noUpgradeBody?.code === 'upgrade_required',
    fmt({ status: noUpgrade.status, code: noUpgradeBody?.code }),
  );

  // ------------------------------------------------------------ room join / hello
  const ROOM = 'ABCDE';
  const a = client('A');
  await a.connect(`${wsBase}ws?room=${ROOM}`);
  a.send(hello('Ace', 'gt', 0xc4121f));
  const aWelcome = await a.waitFor((m) => m.t === 'welcome', 'welcome');
  check(
    'first client joins room code and receives welcome',
    aWelcome.room === ROOM &&
      typeof aWelcome.playerId === 'number' &&
      typeof aWelcome.token === 'string' &&
      aWelcome.token.length >= 16 &&
      aWelcome.config?.laps === 3 &&
      aWelcome.roster?.length === 1 &&
      aWelcome.grid?.length === 1 &&
      aWelcome.grid[0] === aWelcome.playerId &&
      aWelcome.roster[0]?.host === true &&
      typeof aWelcome.serverTime === 'number',
    fmt({
      room: aWelcome.room,
      playerId: aWelcome.playerId,
      roster: aWelcome.roster?.length,
      grid: aWelcome.grid,
    }),
  );

  const aLobby = await a.waitFor((m) => m.t === 'lobby' && m.roster?.length === 1, 'lobby roster');
  check(
    'roster broadcast carries host/status/ready fields',
    aLobby.roster[0]?.host === true &&
      aLobby.roster[0]?.ready === false &&
      aLobby.roster[0]?.connected === true &&
      aLobby.roster[0]?.status === 'lobby' &&
      aLobby.config?.laps === 3,
    fmt(aLobby.roster[0]),
  );

  const aSnap0 = await a.waitFor(
    (m) => m.t === 'snapshot' && m.cars?.length === 1,
    'initial snapshot',
  );
  check(
    'snapshot carries fixed 14-number car tuples with grid pose',
    Array.isArray(aSnap0.cars[0]) &&
      aSnap0.cars[0].length === 14 &&
      aSnap0.cars[0][0] === aWelcome.playerId &&
      Number.isFinite(aSnap0.cars[0][2]) &&
      Number.isFinite(aSnap0.cars[0][4]) &&
      typeof aSnap0.tick === 'number' &&
      typeof aSnap0.serverTime === 'number' &&
      typeof aSnap0.ackSeq === 'number',
    fmt({ tick: aSnap0.tick, tuple: aSnap0.cars[0] }),
  );

  a.send({ t: 'ping', ts: 424242 });
  const pong = await a.waitFor((m) => m.t === 'pong' && m.ts === 424242, 'pong');
  check(
    'ping receives pong with echoed ts and serverTime',
    pong.ts === 424242 && Number.isFinite(pong.serverTime),
    fmt({ ts: pong.ts, serverTime: pong.serverTime }),
  );

  a.send(hello('AceAgain', 'muscle', 0xd8a018));
  const dupErr = await a.waitFor(
    (m) => m.t === 'error' && m.code === 'already_joined',
    'duplicate hello error',
  );
  a.send({ t: 'ping', ts: 424243 });
  const pongAfterDup = await a.waitFor((m) => m.t === 'pong' && m.ts === 424243, 'pong after duplicate hello');
  check(
    'duplicate hello is rejected without creating a seat',
    dupErr.code === 'already_joined' && pongAfterDup.ts === 424243,
    fmt({ code: dupErr.code, ping: pongAfterDup.ts }),
  );

  a.sendRaw('{not valid json');
  const malformedErr = await a.waitFor(
    (m) => m.t === 'error' && m.code === 'bad_message',
    'malformed message error',
  );
  a.send({ t: 'ping', ts: 424244 });
  const pongAfterMalformed = await a.waitFor(
    (m) => m.t === 'pong' && m.ts === 424244,
    'pong after malformed message',
  );
  check(
    'malformed JSON gets bad_message and the socket stays usable',
    malformedErr.code === 'bad_message' && pongAfterMalformed.ts === 424244,
    fmt({ code: malformedErr.code, ping: pongAfterMalformed.ts }),
  );

  // ---------------------------------------------------------- second player / lobby
  const b = await connectClient('B', `ws?room=${ROOM}`, hello('Bee', 'hatch', 0xd9dde2));
  const bWelcome = await b.waitFor((m) => m.t === 'welcome', 'B welcome');
  check(
    'second client joins same code; roster/grid update',
    bWelcome.room === ROOM &&
      bWelcome.roster?.length === 2 &&
      bWelcome.roster.filter((p) => p.host).length === 1 &&
      bWelcome.grid?.length === 2 &&
      bWelcome.roster.find((p) => p.id === bWelcome.playerId)?.host === false,
    fmt({ playerId: bWelcome.playerId, roster: bWelcome.roster?.map((p) => p.id), grid: bWelcome.grid }),
  );
  const aLobby2 = await a.waitFor(
    (m) => m.t === 'lobby' && m.roster?.length === 2,
    'A lobby roster 2',
  );
  check(
    'existing client receives roster update on new join',
    aLobby2.roster.length === 2 && aLobby2.roster.some((p) => p.id === aWelcome.playerId && p.host),
    fmt(aLobby2.roster.map((p) => ({ id: p.id, host: p.host }))),
  );

  b.send({ t: 'lobby', ready: true, vehicle: 'muscle', paint: 0xd8a018 });
  const bLobby = await b.waitFor(
    (m) =>
      m.t === 'lobby' &&
      m.roster?.some((p) => p.id === bWelcome.playerId && p.ready === true && p.vehicle === 'muscle' && p.paint === 0xd8a018),
    'B lobby update',
  );
  const aLobby3 = await a.waitFor(
    (m) =>
      m.t === 'lobby' &&
      m.roster?.some((p) => p.id === bWelcome.playerId && p.ready === true && p.vehicle === 'muscle'),
    'A sees B lobby update',
  );
  check(
    'lobby ready/vehicle/paint update broadcasts to both clients',
    bLobby.roster.length === 2 && aLobby3.roster.length === 2,
    fmt(bLobby.roster.find((p) => p.id === bWelcome.playerId)),
  );

  const bSnap1 = await b.waitFor(
    (m) => m.t === 'snapshot' && m.cars?.length === 2,
    'B snapshot 2 cars',
  );
  await sleep(180);
  const bSnap2 = await b.waitFor(
    (m) => m.t === 'snapshot' && m.tick > bSnap1.tick && m.cars?.length === 2,
    'next tick snapshot',
  );
  check(
    '20 Hz snapshot ticks advance with both cars',
    bSnap2.tick > bSnap1.tick && bSnap2.cars.length === 2 && new Set(bSnap2.cars.map((c) => c[0])).size === 2,
    fmt({ tick1: bSnap1.tick, tick2: bSnap2.tick, cars: bSnap2.cars.map((c) => c[0]) }),
  );

  // ------------------------------------------------------------ tick/snapshot rate
  const cadenceFrom = b.messages.length;
  const cadenceStarted = Date.now();
  await sleep(1200);
  const cadenceMs = Date.now() - cadenceStarted;
  const cadenceSnaps = b.messages.slice(cadenceFrom).filter((m) => m.t === 'snapshot');
  const cadenceTicks = [];
  for (const snap of cadenceSnaps) {
    if (!cadenceTicks.includes(snap.tick)) cadenceTicks.push(snap.tick);
  }
  const cadenceGaps = [];
  for (let i = 1; i < cadenceTicks.length; i++) cadenceGaps.push(cadenceTicks[i] - cadenceTicks[i - 1]);
  const tickSpan = cadenceTicks.length > 1 ? cadenceTicks[cadenceTicks.length - 1] - cadenceTicks[0] : 0;
  const avgGap = cadenceGaps.length > 0 ? tickSpan / cadenceGaps.length : 0;
  const tickRate = cadenceMs > 0 ? tickSpan / (cadenceMs / 1000) : 0;
  const snapshotRate = cadenceMs > 0 ? cadenceTicks.length / (cadenceMs / 1000) : 0;
  const cadenceOk =
    cadenceTicks.length >= 10 &&
    cadenceGaps.every((gap) => gap === 1 || gap === 2) &&
    avgGap >= 1.35 &&
    avgGap <= 1.65 &&
    tickRate >= 18 &&
    tickRate <= 45;
  check(
    '30 Hz tick drives 20 Hz snapshots (1/2 alternating tick gaps)',
    cadenceOk,
    fmt({
      ticks: cadenceTicks.length,
      tickSpan,
      avgGap: Number(avgGap.toFixed(3)),
      tickRate: Number(tickRate.toFixed(1)),
      snapshotRate: Number(snapshotRate.toFixed(1)),
      maxGap: cadenceGaps.length ? Math.max(...cadenceGaps) : 0,
    }),
  );

  // -------------------------------------------------------------- reconnect grace
  a.close();
  const bHostLobby = await b.waitFor(
    (m) =>
      m.t === 'lobby' &&
      m.roster?.some((p) => p.id === aWelcome.playerId && p.connected === false) &&
      m.roster?.some((p) => p.id === bWelcome.playerId && p.host === true),
    'disconnect host migration',
  );
  check(
    'disconnect marks seat offline and migrates host',
    bHostLobby.roster.find((p) => p.id === aWelcome.playerId)?.connected === false &&
      bHostLobby.roster.find((p) => p.id === bWelcome.playerId)?.host === true,
    fmt(bHostLobby.roster.map((p) => ({ id: p.id, connected: p.connected, host: p.host }))),
  );

  const a2 = await connectClient(
    'A2',
    `ws?room=${ROOM}`,
    hello('Ace', 'gt', 0xc4121f, { token: aWelcome.token }),
  );
  const a2Welcome = await a2.waitFor((m) => m.t === 'welcome', 'A2 welcome');
  check(
    'reconnect token resumes same seat inside grace window',
    a2Welcome.playerId === aWelcome.playerId &&
      a2Welcome.token === aWelcome.token &&
      a2Welcome.roster?.length === 2 &&
      a2Welcome.roster.find((p) => p.id === aWelcome.playerId)?.connected === true &&
      a2Welcome.roster.find((p) => p.id === bWelcome.playerId)?.host === true,
    fmt({
      playerId: a2Welcome.playerId,
      sameToken: a2Welcome.token === aWelcome.token,
      roster: a2Welcome.roster?.map((p) => ({ id: p.id, connected: p.connected, host: p.host })),
    }),
  );
  await b.waitFor(
    (m) =>
      m.t === 'lobby' &&
      m.roster?.length === 2 &&
      m.roster.find((p) => p.id === aWelcome.playerId)?.connected === true,
    'B sees A reconnected',
  );

  // -------------------------------------------------------- protocol error guards
  const old = client('Old');
  await old.connect(`${wsBase}ws?room=${ROOM}`);
  old.send({ t: 'hello', v: 99, name: 'Old', vehicle: 'gt', paint: 0xc4121f });
  const oldErr = await old.waitFor((m) => m.t === 'error', 'bad_version error');
  const oldClose = await old.waitClose();
  check(
    'mismatched protocol version gets bad_version error and close',
    oldErr.code === 'bad_version' && oldClose.code === 1008,
    fmt({ code: oldErr.code, close: oldClose.code }),
  );

  const bad = client('Bad');
  await bad.connect(`${wsBase}ws?room=${ROOM}`);
  bad.send({ t: 'ping', ts: 1, pad: 'x'.repeat(5000) });
  const badErr = await bad.waitFor((m) => m.t === 'error', 'message too large error');
  const badClose = await bad.waitClose();
  check(
    'oversize message (>4096 bytes) rejected and closed',
    badErr.code === 'bad_message' && badClose.code === 1009,
    fmt({ code: badErr.code, close: badClose.code }),
  );

  // ---------------------------------------------------------------- room full (8)
  const fillers = [];
  for (const [i, name] of ['C', 'D', 'E', 'F', 'G', 'H'].entries()) {
    const c = await connectClient(`F${i}`, `ws?room=${ROOM}`, hello(`Racer${name}`, 'gt', 0xc4121f));
    const welcome = await c.waitFor((m) => m.t === 'welcome', `${name} welcome`);
    fillers.push({ client: c, welcome });
  }
  const fullRoster = fillers[fillers.length - 1].welcome.roster;
  check(
    'room fills to 8 players with unique ids/slots',
    fullRoster.length === 8 &&
      new Set(fullRoster.map((p) => p.id)).size === 8 &&
      fillers[fillers.length - 1].welcome.grid.length === 8,
    fmt({ players: fullRoster.length, ids: fullRoster.map((p) => p.id) }),
  );

  const ninth = client('Ninth');
  await ninth.connect(`${wsBase}ws?room=${ROOM}`);
  ninth.send(hello('Ninth', 'trail', 0x14493c));
  const ninthErr = await ninth.waitFor((m) => m.t === 'error', 'room_full error');
  const ninthClose = await ninth.waitClose();
  check(
    'ninth client gets room_full error',
    ninthErr.code === 'room_full' && ninthClose.code === 4003,
    fmt({ code: ninthErr.code, close: ninthClose.code }),
  );

  const fullSnap = await b.waitFor(
    (m) => m.t === 'snapshot' && m.cars?.length === 8,
    '8-car snapshot',
  );
  const snapshotBytes = Buffer.byteLength(JSON.stringify(fullSnap));
  check(
    '8-car snapshot stays compact',
    snapshotBytes < 1500 && fullSnap.cars.every((c) => c.length === 14),
    fmt({ bytes: snapshotBytes, cars: fullSnap.cars.length }),
  );

  // -------------------------------------------------------------- quick matchmaking
  const q1 = await connectClient('Q1', 'ws?quick=1', hello('QuickOne', 'gt', 0xc4121f, { quick: true }));
  const q1Welcome = await q1.waitFor((m) => m.t === 'welcome', 'Q1 welcome');
  const quickRe = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/;
  check(
    'quick race allocates a valid 5-char room code',
    quickRe.test(q1Welcome.room) && q1Welcome.roster?.length === 1,
    fmt({ room: q1Welcome.room, players: q1Welcome.roster?.length }),
  );
  const q2 = await connectClient('Q2', 'ws?quick=1', hello('QuickTwo', 'hatch', 0xd9dde2, { quick: true }));
  const q2Welcome = await q2.waitFor((m) => m.t === 'welcome', 'Q2 welcome');
  check(
    'second quick client lands in the same open room',
    q2Welcome.room === q1Welcome.room && q2Welcome.roster?.length === 2,
    fmt({ room: q2Welcome.room, q1Room: q1Welcome.room, players: q2Welcome.roster?.length }),
  );

  const iso = await connectClient('Iso', 'ws?room=ZZZZZ', hello('Zed', 'trail', 0x14493c));
  const isoWelcome = await iso.waitFor((m) => m.t === 'welcome', 'Iso welcome');
  check(
    'distinct room codes isolate rosters',
    isoWelcome.room === 'ZZZZZ' && isoWelcome.roster?.length === 1 && isoWelcome.room !== q1Welcome.room,
    fmt({ room: isoWelcome.room, players: isoWelcome.roster?.length }),
  );

  // ------------------------------------------------------------- leave/seat cleanup
  const beforeLeaveIds = new Set(fullRoster.map((p) => p.id));
  fillers[0].client.send({ t: 'leave' });
  await fillers[0].client.waitClose();
  const afterLeave = await b.waitFor(
    (m) => m.t === 'lobby' && m.roster?.length === 7 && !m.roster.some((p) => p.id === fillers[0].welcome.playerId),
    'roster after leave',
  );
  check(
    'explicit leave frees the seat immediately',
    afterLeave.roster.length === 7 &&
      beforeLeaveIds.has(fillers[0].welcome.playerId) &&
      afterLeave.roster.filter((p) => p.host).length === 1,
    fmt({ remaining: afterLeave.roster.length, host: afterLeave.roster.find((p) => p.host)?.id }),
  );

  console.log(
    `metrics: snapshot8=${snapshotBytes} bytes, welcome=${Buffer.byteLength(JSON.stringify(aWelcome))} bytes, ` +
      `tickRate=${tickRate.toFixed(1)}/s, snapshotRate=${snapshotRate.toFixed(1)}/s, avgTickGap=${avgGap.toFixed(2)}`,
  );

  // ------------------------------------------------------------- W22 raw checks
  // W22: contact-damage arbitration, wreck/respawn/invulnerability, state
  // validation, wrong-way events, reconnect resync, return-to-lobby. Runs in
  // its own rooms before the shared raw clients are released below.
  await runW22RawQa({ wsBase, root, createClient: client, check, fmt, sleep });

  // ------------------------------------------------------------- browser clients
  // Free every raw seat and clear quick rooms so browser clients start from a
  // quiet worker (same shape as a real deployment after players leave).
  for (const c of clients) {
    if (c.closed || !c.ws || c.ws.readyState !== 1) continue;
    try {
      c.send({ t: 'leave' });
    } catch {
      /* already gone */
    }
  }
  await Promise.all(
    clients
      .filter((c) => !c.closed && c.ws && c.ws.readyState <= 1)
      .map((c) => c.waitClose(3000).catch(() => {})),
  );
  await sleep(250);

  await runBrowserQa({ baseUrl, check, fmt, sleep });
}

try {
  await run();
} catch (err) {
  failed += 1;
  total += 1;
  failures.push('exception');
  console.log(`FAIL exception — ${String(err?.message ?? err)}`);
  if (serverLog && existsSync(serverLog)) {
    const tail = readFileSync(serverLog, 'utf8')
      .split('\n')
      .slice(-20)
      .join('\n');
    console.log('--- wrangler dev log tail ---');
    console.log(tail);
  }
} finally {
  for (const c of clients) c.close();
  await sleep(80);
  await stopServer();
}

if (failed === 0) {
  console.log(`RACE QA PASS — ${passed}/${total} checks`);
} else {
  console.log(`RACE QA FAIL — ${failed} check(s) of ${total}`);
  if (failures.length) console.log(`failing: ${failures.join('; ')}`);
  process.exitCode = 1;
}
