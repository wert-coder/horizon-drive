// Deterministic regression test for the RaceRoom alarm loop.
//
// Reproduces the W23-QA-02 freeze without relying on wall-clock timing: a
// guest reconnects while the next 30 Hz tick alarm is already overdue but has
// not fired yet. `scheduleAlarm()` used to push that pending alarm back by
// ~33 ms; the late tick then computed a past `nextTickAt` and called
// `setAlarm()` with the same millisecond as the alarm run in flight. On a
// SQLite Durable Object (workerd issue #7915) that stores the alarm without
// scheduling it, so snapshots stop for everyone in the room.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { build } = await import('esbuild');
const bundle = await build({
  entryPoints: [join(root, 'worker', 'race-room.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  write: false,
  logLevel: 'error',
});
const { RaceRoom } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

let now = 1_800_000_000_000;
const realDateNow = Date.now;

class FakeSocket {
  constructor(name) {
    this.name = name;
    this.readyState = 1;
    this.attachment = {};
    this.sent = [];
    this.closed = null;
  }

  send(data) {
    if (this.readyState !== 1) throw new Error(`${this.name} socket is not open`);
    this.sent.push({ at: now, data: JSON.parse(String(data)) });
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 1 || this.readyState === 0) {
      this.readyState = 3;
      this.closed = { code, reason };
    }
  }

  serializeAttachment(value) {
    this.attachment = value == null ? {} : structuredClone(value);
  }

  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}

/**
 * Models the SQLite-backed Durable Object alarm behavior relevant here:
 * - `setAlarm(past)` clamps to Date.now();
 * - during an alarm run the current scheduled time stays visible through
 *   `getAlarm()` as a deferred delete;
 * - `setAlarm(t)` with t equal to the run's scheduled time clears that
 *   deferred delete but never schedules a new run (workerd#7915), leaving a
 *   stored alarm that `getAlarm()` reports forever.
 */
class FakeStorage {
  constructor() {
    this.data = new Map();
    this.alarmStored = null;
    this.alarmScheduled = null;
    this.running = null;
    this.touchedDuringRun = false;
    this.setAlarmCalls = [];
  }

  async get(key) {
    const value = this.data.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }

  async put(key, value) {
    this.data.set(key, structuredClone(value));
  }

  async delete(key) {
    return this.data.delete(key);
  }

  async getAlarm() {
    return this.alarmStored;
  }

  async setAlarm(value) {
    const requested = typeof value === 'number' ? value : value.getTime();
    const clamped = Math.max(requested, now);
    const call = {
      requested,
      clamped,
      now,
      running: this.running,
      insideAlarm: this.running !== null,
    };
    this.setAlarmCalls.push(call);
    if (this.running !== null) {
      this.touchedDuringRun = true;
      this.alarmStored = clamped;
      this.alarmScheduled = clamped === this.running ? null : clamped;
      return;
    }
    this.alarmStored = clamped;
    this.alarmScheduled = clamped;
  }

  async deleteAlarm() {
    this.alarmStored = null;
    this.alarmScheduled = null;
    if (this.running !== null) this.touchedDuringRun = true;
  }

  async fireNextAlarm(room) {
    assert.notEqual(
      this.alarmScheduled,
      null,
      `alarm loop stalled: stored alarm=${this.alarmStored} is not scheduled`,
    );
    const scheduledTime = this.alarmScheduled;
    if (now < scheduledTime) now = scheduledTime;
    this.alarmScheduled = null;
    this.alarmStored = scheduledTime;
    this.running = scheduledTime;
    this.touchedDuringRun = false;
    try {
      await room.alarm({ scheduledTime, retryCount: 0, isRetry: false });
    } finally {
      if (!this.touchedDuringRun && this.alarmStored === scheduledTime) {
        this.alarmStored = null;
      }
      this.running = null;
      this.touchedDuringRun = false;
    }
    return scheduledTime;
  }
}

class FakeState {
  constructor(storage) {
    this.storage = storage;
    this.sockets = [];
    this.id = { toString: () => 'fake-room' };
  }

  blockConcurrencyWhile(callback) {
    return Promise.resolve().then(callback);
  }

  acceptWebSocket(ws) {
    this.sockets.push(ws);
  }

  getWebSockets() {
    return this.sockets.filter((ws) => ws.readyState === 1);
  }
}

const hello = (name, vehicle, paint, extra = {}) => ({
  t: 'hello',
  v: 1,
  name,
  vehicle,
  paint,
  ...extra,
});

async function sendMessage(room, ws, message) {
  await room.webSocketMessage(ws, JSON.stringify(message));
}

async function createRace() {
  const storage = new FakeStorage();
  const state = new FakeState(storage);
  const room = new RaceRoom(state, {});

  const host = new FakeSocket('W22-H');
  state.acceptWebSocket(host);
  await sendMessage(room, host, hello('Hank', 'gt', 0xc4121f));
  const hostWelcome = host.sent.find((e) => e.data.t === 'welcome').data;

  const guest = new FakeSocket('W22-G');
  state.acceptWebSocket(guest);
  await sendMessage(room, guest, hello('Gina', 'hatch', 0xd9dde2));
  const guestWelcome = guest.sent.find((e) => e.data.t === 'welcome').data;

  await sendMessage(room, host, { t: 'start', laps: 2 });

  // Run countdown ticks until GO, then a few race ticks to reach steady state.
  for (let i = 0; i < 260 && !host.sent.some((e) => e.data.t === 'go'); i++) {
    await storage.fireNextAlarm(room);
  }
  assert.ok(host.sent.some((e) => e.data.t === 'go'), 'race never reached GO');
  for (let i = 0; i < 40; i++) await storage.fireNextAlarm(room);

  return { storage, state, room, host, guest, hostWelcome, guestWelcome };
}

function withFakeClock(fn) {
  now = 1_800_000_000_000;
  Date.now = () => now;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      Date.now = realDateNow;
    });
}

test('reconnect while a tick alarm is pending never freezes snapshots or moves the alarm back', () =>
  withFakeClock(async () => {
    const { storage, state, room, host, guest, guestWelcome } = await createRace();

    const pendingTick = await storage.getAlarm();
    assert.notEqual(pendingTick, null);
    assert.equal(pendingTick, room.nextTickAt);

    // A guest close + token reconnect happens 4 ms after the pending tick
    // alarm became due but before the runtime invokes the alarm handler.
    now = pendingTick + 4;
    guest.readyState = 3;
    await room.webSocketClose(guest, 1001, 'qa offline', true);

    const reconnect = new FakeSocket('W22-G2');
    state.acceptWebSocket(reconnect);
    await sendMessage(room, reconnect, hello('Gina', 'hatch', 0xd9dde2, { token: guestWelcome.token }));

    const alarmAfterReconnect = await storage.getAlarm();
    const storedNextTickAt = room.nextTickAt;

    // Let the room run for ~1 s of fake time.
    const windowStart = now;
    const tickStart = room.room.tick;
    const hostMark = host.sent.length;
    const g2Mark = reconnect.sent.length;
    let fired = 0;
    while (fired < 30 && storage.alarmScheduled !== null) {
      await storage.fireNextAlarm(room);
      fired++;
    }
    const elapsed = now - windowStart;
    const ticks = room.room.tick - tickStart;
    const tickRate = ticks / (elapsed / 1000);
    const hostSnaps = host.sent.slice(hostMark).filter((e) => e.data.t === 'snapshot');
    const g2Snaps = reconnect.sent.slice(g2Mark).filter((e) => e.data.t === 'snapshot');
    const maxGap = (entries) => {
      let max = 0;
      for (let i = 1; i < entries.length; i++) max = Math.max(max, entries[i].at - entries[i - 1].at);
      return max;
    };

    assert.ok(
      fired >= 28,
      `alarm loop stalled after ${fired} alarm(s): stored alarm=${alarmAfterReconnect}, snapshots host=${hostSnaps.length} g2=${g2Snaps.length}`,
    );
    assert.equal(
      alarmAfterReconnect,
      pendingTick,
      'scheduleAlarm() pushed back an already pending tick alarm',
    );
    assert.equal(
      storedNextTickAt,
      pendingTick,
      'nextTickAt no longer matches the pending tick alarm',
    );
    assert.equal(
      storage.setAlarmCalls.filter(
        (call) => call.insideAlarm && (call.requested <= call.now || call.requested <= call.running),
      ).length,
      0,
      'alarm() scheduled an alarm that was not strictly later than Date.now() and its scheduled time',
    );
    assert.ok(hostSnaps.length >= 14, `host stopped receiving snapshots (${hostSnaps.length} in ~1 s)`);
    assert.ok(g2Snaps.length >= 14, `G2 stopped receiving snapshots (${g2Snaps.length} in ~1 s)`);
    assert.ok(
      maxGap(hostSnaps) <= 70 && maxGap(g2Snaps) <= 70,
      `snapshot cadence froze: host max gap ${maxGap(hostSnaps)} ms, G2 max gap ${maxGap(g2Snaps)} ms`,
    );
    assert.ok(
      tickRate >= 28 && tickRate <= 32,
      `tick rate left the 30 Hz band: ${tickRate.toFixed(2)}/s (${ticks} ticks in ${elapsed} ms)`,
    );
    assert.equal(storage.alarmScheduled, room.nextTickAt, 'nextTickAt drifted from the scheduled alarm');
  }));

test('every scheduleAlarm caller keeps an earlier pending alarm and grace expiry re-arms', () =>
  withFakeClock(async () => {
    const storage = new FakeStorage();
    const state = new FakeState(storage);
    const room = new RaceRoom(state, {});

    const host = new FakeSocket('H');
    state.acceptWebSocket(host);
    await sendMessage(room, host, hello('Hank', 'gt', 0xc4121f));
    const hostWelcome = host.sent.find((e) => e.data.t === 'welcome').data;

    const guest = new FakeSocket('G');
    state.acceptWebSocket(guest);
    await sendMessage(room, guest, hello('Gina', 'hatch', 0xd9dde2));

    const pendingTick = await storage.getAlarm();
    assert.notEqual(pendingTick, null);
    assert.equal(room.nextTickAt, pendingTick);

    // Move a few ms ahead: each caller now asks for a later alarm (now + 33 ms)
    // while the existing tick alarm is still pending.
    now += 5;

    await sendMessage(room, host, { t: 'start', laps: 2 });
    assert.equal(await storage.getAlarm(), pendingTick, 'handleStart pushed back pending alarm');
    assert.equal(room.nextTickAt, pendingTick, 'handleStart drifted nextTickAt');

    await sendMessage(room, host, { t: 'returnLobby' });
    assert.equal(await storage.getAlarm(), pendingTick, 'handleReturnLobby pushed back pending alarm');
    assert.equal(room.nextTickAt, pendingTick, 'handleReturnLobby drifted nextTickAt');

    await sendMessage(room, guest, { t: 'leave' });
    assert.equal(await storage.getAlarm(), pendingTick, 'handleLeave pushed back pending alarm');
    assert.equal(room.nextTickAt, pendingTick, 'handleLeave drifted nextTickAt');

    // Last connected player disconnects: keep the earlier pending tick alarm
    // (don't push it back), then re-arm the grace expiry when it fires.
    const closeAt = now;
    host.readyState = 3;
    await room.webSocketClose(host, 1001, 'offline', true);
    assert.equal(await storage.getAlarm(), pendingTick, 'webSocketClose pushed back pending alarm');
    assert.equal(room.nextTickAt, 0);

    await storage.fireNextAlarm(room);
    const expiry = closeAt + 15_000;
    assert.equal(await storage.getAlarm(), expiry, 'all-disconnected alarm did not re-arm grace expiry');
    assert.equal(storage.alarmScheduled, expiry, 'grace expiry alarm was not scheduled');
    assert.equal(room.nextTickAt, 0);

    // Reconnect inside the grace window pulls the future expiry forward to a
    // tick alarm and keeps nextTickAt in step.
    now = expiry - 1000;
    const host2 = new FakeSocket('H2');
    state.acceptWebSocket(host2);
    await sendMessage(room, host2, hello('Hank', 'gt', 0xc4121f, { token: hostWelcome.token }));
    const resumedTick = await storage.getAlarm();
    assert.equal(resumedTick, now + 33, 'reconnect did not pull the grace expiry forward');
    assert.equal(room.nextTickAt, resumedTick, 'reconnect drifted nextTickAt');

    const mark = host2.sent.length;
    for (let i = 0; i < 3; i++) await storage.fireNextAlarm(room);
    assert.ok(
      host2.sent.slice(mark).some((e) => e.data.t === 'snapshot'),
      'reconnected room did not broadcast snapshots on its resumed ticks',
    );
    assert.equal(storage.alarmScheduled, room.nextTickAt);
    assert.ok(storage.alarmScheduled > now);

    // Leaving the final seat clears the room and its alarm.
    await sendMessage(room, host2, { t: 'leave' });
    assert.equal(await storage.getAlarm(), null);
    assert.equal(room.nextTickAt, 0);
  }));
