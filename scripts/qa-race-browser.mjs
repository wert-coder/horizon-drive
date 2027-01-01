// Browser-client checks for `qa:race`: drives real Chromium multiplayer
// clients through the lobby, countdown, race sync, reconciliation, leave
// confirmation and mobile layouts. Imported by scripts/qa-race.mjs.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const roots = [
    join(homedir(), 'Library/Caches/ms-playwright'),
    join(homedir(), '.cache/ms-playwright'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      const candidates = [
        join(root, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-linux/chrome'),
      ];
      for (const candidate of candidates) if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

const QUICK_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/;

export async function runBrowserQa({ baseUrl, check, fmt, sleep }) {
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--mute-audio'],
  });
  try {
    await runDesktop(browser, { baseUrl, check, fmt, sleep });
    await runW22Browser(browser, { baseUrl, check, fmt, sleep });
    await runHighwayBrowser(browser, { baseUrl, check, fmt, sleep });
    await runCarCarBrowser(browser, { baseUrl, check, fmt, sleep });
    await runSmoothnessBrowser(browser, { baseUrl, check, fmt, sleep });
    await runMobile(browser, { baseUrl, check, fmt, sleep });
  } finally {
    await browser.close().catch(() => {});
  }
}

async function openBrowser(browser, baseUrl, label, opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport ?? { width: 1280, height: 800 },
    ...(opts.mobile ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}),
  });
  const page = await context.newPage();
  const issues = [];
  const warnings = [];
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(`[console.error] ${m.text()}`);
    else if (m.type() === 'warning') warnings.push(m.text());
  });
  page.on('pageerror', (e) => issues.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => {
    const failure = r.failure()?.errorText ?? 'failed';
    if (failure !== 'net::ERR_ABORTED') issues.push(`[requestfailed] ${r.url()} ${failure}`);
  });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 30000 });
  if (opts.throttle) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: opts.throttle,
      downloadThroughput: 3_000_000,
      uploadThroughput: 1_500_000,
      connectionType: 'cellular3g',
    });
  }
  return { label, context, page, issues, warnings };
}

const mpState = (c) => c.page.evaluate(() => window.__HD__?.multiplayer() ?? null);
const physState = (c) => c.page.evaluate(() => window.__HD__?.physics() ?? null);
const snapState = (c) => c.page.evaluate(() => window.__HD__?.snapshot() ?? null);
const hudState = (c) => c.page.evaluate(() => window.__HD__?.multiplayerHud() ?? null);

async function openMpView(c, name, vehicle, paintIdx) {
  await c.page.locator('.hd-title button[data-action="multiplayer"]:visible').first().click();
  await c.page.waitForSelector('[data-view="multiplayer"].hd-active', { timeout: 6000 });
  await c.page.fill('[data-mp="name"]', name);
  await c.page.locator(`.hd-mp-car[data-vehicle="${vehicle}"]`).click();
  await c.page.locator('[data-view="multiplayer"] [data-action="mp-paint"]').nth(paintIdx).click();
  await c.page.waitForFunction(
    (v) => document.querySelector('.hd-mp-car.hd-selected')?.dataset.vehicle === v,
    vehicle,
    { timeout: 3000 },
  );
}

function waitLobby(c, count, timeout = 15000) {
  return c.page.waitForFunction(
    (n) => {
      const s = window.__HD__?.multiplayer();
      return !!s && s.phase === 'lobby' && s.connected === true && s.roster.length === n && !!s.roomCode;
    },
    count,
    { timeout },
  );
}

function lobbyDom(c) {
  return c.page.evaluate(() => {
    const view = document.querySelector('[data-view="multiplayer"]');
    const q = (sel) => view.querySelector(sel);
    const rows = [...view.querySelectorAll('.hd-mp-player')].map((row) => ({
      name: row.querySelector('.hd-mp-player-name')?.textContent ?? '',
      meta: row.querySelector('.hd-mp-player-meta')?.textContent ?? '',
      host: !!row.querySelector('.hd-badge-host'),
      you: !!row.querySelector('.hd-badge-you'),
      away: !!row.querySelector('.hd-badge-away'),
      ready: !!row.querySelector('.hd-badge-ready.hd-on'),
      readyText: row.querySelector('.hd-badge-ready')?.textContent ?? '',
      local: row.classList.contains('hd-local'),
      swatch: row.querySelector('.hd-mp-player-swatch')?.style.getPropertyValue('--swatch') ?? '',
    }));
    const startBtn = q('[data-action="mp-start"]');
    const readyBtn = q('[data-action="mp-ready"]');
    const leaveBtn = q('[data-action="mp-leave"]');
    const shown = (el) => !!el && !el.hidden && el.offsetParent !== null;
    const errorEl = q('[data-mp="error"]');
    return {
      conn: q('[data-mp="conn"]')?.dataset.state ?? '',
      setupHidden: q('[data-mp="setup-actions"]')?.hidden ?? null,
      lobbyHidden: q('[data-mp="lobby"]')?.hidden ?? null,
      room: (q('[data-mp="room"]')?.textContent ?? '').trim(),
      count: (q('[data-mp="count"]')?.textContent ?? '').trim(),
      lapsNote: (q('[data-mp="laps-note"]')?.textContent ?? '').trim(),
      startSub: (q('[data-mp="start-sub"]')?.textContent ?? '').trim(),
      status: (q('[data-mp="status"]')?.textContent ?? '').trim(),
      error: errorEl && !errorEl.hidden ? (errorEl.textContent ?? '') : '',
      rows,
      startVisible: shown(startBtn),
      readyVisible: shown(readyBtn),
      leaveVisible: shown(leaveBtn),
    };
  });
}

function measureLayout(page, rootSelector) {
  return page.evaluate((sel) => {
    const vw = innerWidth;
    const vh = innerHeight;
    const root = sel ? document.querySelector(sel) : document;
    const items = [...root.querySelectorAll('button, input')]
      .filter((n) => n.offsetParent !== null && getComputedStyle(n).visibility !== 'hidden')
      .map((n) => {
        const r = n.getBoundingClientRect();
        return {
          key: n.dataset.action || n.dataset.mp || String(n.className).split(' ')[0] || n.tagName.toLowerCase(),
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          r: r.right,
          b: r.bottom,
        };
      });
    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        if (a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5) {
          overlaps.push(`${a.key}/${b.key}`);
        }
      }
    }
    return {
      vw,
      vh,
      count: items.length,
      small: items
        .filter((it) => it.w < 38 || it.h < 38)
        .map((it) => `${it.key}:${Math.round(it.w)}x${Math.round(it.h)}`),
      off: items
        .filter((it) => it.x < -0.5 || it.y < -0.5 || it.r > vw + 0.5 || it.b > vh + 0.5)
        .map((it) => `${it.key}@${Math.round(it.x)},${Math.round(it.y)} ${Math.round(it.w)}x${Math.round(it.h)}`),
      overlaps,
      docW: document.documentElement.scrollWidth,
    };
  }, rootSelector);
}

async function runDesktop(browser, { baseUrl, check, fmt, sleep }) {
  const A = await openBrowser(browser, baseUrl, 'A');
  const B = await openBrowser(browser, baseUrl, 'B', { throttle: 80 });
  const C = await openBrowser(browser, baseUrl, 'C');
  let D = null;
  try {
    // ---- CREATE ROOM ------------------------------------------------------
    await openMpView(A, 'HostAce', 'muscle', 1);
    await A.page.locator('[data-action="mp-create"]:visible').click();
    await waitLobby(A, 1);
    const roomCode = ((await A.page.locator('[data-mp="room"]').textContent()) ?? '').trim();
    const aLobby = await lobbyDom(A);
    check(
      'browser: CREATE ROOM opens a private host lobby (muscle, midnight blue)',
      QUICK_CODE_RE.test(roomCode) &&
        aLobby.room === roomCode &&
        aLobby.count === '1/8' &&
        aLobby.conn === 'connected' &&
        aLobby.rows.length === 1 &&
        aLobby.rows[0].name === 'HostAce' &&
        aLobby.rows[0].meta === 'RIDGEBACK GT' &&
        aLobby.rows[0].host === true &&
        aLobby.rows[0].you === true &&
        aLobby.rows[0].local === true &&
        aLobby.rows[0].swatch === '#0f2a4a' &&
        aLobby.setupHidden === true &&
        aLobby.lobbyHidden === false &&
        aLobby.startVisible === true &&
        aLobby.readyVisible === true &&
        aLobby.leaveVisible === true &&
        aLobby.lapsNote === 'YOU CHOOSE 2–5 LAPS' &&
        aLobby.error === '',
      fmt({ roomCode, count: aLobby.count, rows: aLobby.rows, start: aLobby.startVisible, note: aLobby.lapsNote }),
    );

    await A.page.locator('[data-action="mp-laps"][data-laps="4"]:visible').click();
    await A.page.waitForFunction(
      () => (document.querySelector('[data-mp="start-sub"]')?.textContent ?? '').includes('4 LAPS'),
      null,
      { timeout: 4000 },
    );
    const aLaps = await A.page.evaluate(() => ({
      sub: (document.querySelector('[data-mp="start-sub"]')?.textContent ?? '').trim(),
      selected: document.querySelector('[data-action="mp-laps"].hd-selected')?.dataset.laps ?? '',
    }));
    check(
      'browser: host lap selector switches the room to 4 laps',
      aLaps.sub.includes('LAUNCH COUNTDOWN') && aLaps.sub.includes('4 LAPS') && aLaps.selected === '4',
      fmt(aLaps),
    );

    // ---- JOIN ROOM (throttled client) ------------------------------------
    await openMpView(B, 'ThrottleBee', 'hatch', 2);
    await B.page.fill('[data-mp="code"]', roomCode);
    await B.page.locator('[data-action="mp-join"]:visible').click();
    await waitLobby(B, 2, 20000);
    await waitLobby(A, 2, 10000);
    const bLobby = await lobbyDom(B);
    const aLobby2 = await lobbyDom(A);
    const bMp0 = await mpState(B);
    const bLapDisabled = await B.page
      .locator('[data-action="mp-laps"]:visible')
      .evaluateAll((nodes) => nodes.map((n) => n.disabled));
    const bHostRow = bLobby.rows.find((r) => r.name === 'HostAce');
    const bSelfRow = bLobby.rows.find((r) => r.name === 'ThrottleBee');
    check(
      'browser: JOIN ROOM syncs 2-driver roster with vehicles, paints and host badge',
      bLobby.room === roomCode &&
        bLobby.count === '2/8' &&
        bLobby.rows.length === 2 &&
        !!bHostRow &&
        bHostRow.meta === 'RIDGEBACK GT' &&
        bHostRow.host === true &&
        bHostRow.you === false &&
        bHostRow.local === false &&
        bHostRow.swatch === '#0f2a4a' &&
        !!bSelfRow &&
        bSelfRow.meta === 'PULSE HATCH' &&
        bSelfRow.host === false &&
        bSelfRow.you === true &&
        bSelfRow.local === true &&
        bSelfRow.swatch === '#d9dde2' &&
        bLobby.lapsNote === 'HOST SETS LAPS · 4' &&
        bLobby.startVisible === false &&
        bLobby.readyVisible === true &&
        bLobby.leaveVisible === true &&
        bLapDisabled.length === 4 &&
        bLapDisabled.every(Boolean) &&
        aLobby2.rows.length === 2 &&
        aLobby2.count === '2/8' &&
        aLobby2.rows.find((r) => r.name === 'ThrottleBee')?.swatch === '#d9dde2' &&
        aLobby2.lapsNote === 'YOU CHOOSE 2–5 LAPS' &&
        aLobby2.startSub.includes('4 LAPS') &&
        bMp0.roster.find((p) => p.name === 'ThrottleBee')?.vehicle === 'hatch' &&
        bMp0.roster.find((p) => p.name === 'ThrottleBee')?.paint === 0xd9dde2 &&
        bMp0.roster.find((p) => p.name === 'HostAce')?.paint === 0x0f2a4a,
      fmt({
        count: bLobby.count,
        rows: bLobby.rows,
        note: bLobby.lapsNote,
        start: bLobby.startVisible,
        aSub: aLobby2.startSub,
      }),
    );

    // ---- QUICK RACE matchmaking (C + D) ----------------------------------
    await openMpView(C, 'QuickCat', 'trail', 1);
    await C.page.locator('[data-action="mp-quick"]:visible').click();
    await waitLobby(C, 1, 15000);
    const quickCode = ((await C.page.locator('[data-mp="room"]').textContent()) ?? '').trim();
    const cQuickMp = await mpState(C);
    D = await openBrowser(browser, baseUrl, 'D');
    await openMpView(D, 'QuickDog', 'gt', 0);
    await D.page.locator('[data-action="mp-quick"]:visible').click();
    await waitLobby(D, 2, 15000);
    await waitLobby(C, 2, 10000);
    const dQuickMp = await mpState(D);
    const cQuickLobby = await lobbyDom(C);
    check(
      'browser: QUICK RACE pairs two searching clients in one auto-matched room',
      QUICK_CODE_RE.test(quickCode) &&
        quickCode !== roomCode &&
        cQuickMp.roomCode === quickCode &&
        dQuickMp.roomCode === quickCode &&
        dQuickMp.roster.length === 2 &&
        cQuickLobby.count === '2/8' &&
        cQuickLobby.rows.length === 2 &&
        cQuickLobby.rows.some((r) => r.name === 'QuickCat' && r.meta === 'TRAILHAWK 4X4' && r.host === true && r.you === true) &&
        cQuickLobby.rows.some((r) => r.name === 'QuickDog' && r.meta === 'HORIZON GT' && r.host === false && r.you === false) &&
        cQuickLobby.startVisible === true,
      fmt({
        quickCode,
        hostRoom: roomCode,
        cQuick: cQuickMp.roomCode,
        dQuick: dQuickMp.roomCode,
        rows: cQuickLobby.rows.map((r) => `${r.name}:${r.meta}:${r.host ? 'H' : ''}`),
      }),
    );

    await D.page.locator('[data-action="mp-leave"]:visible').click();
    await D.page.waitForFunction(
      () => {
        const snap = window.__HD__?.snapshot();
        const s = snap?.multiplayer;
        return snap?.mode === 'title' && s?.phase === 'idle' && s?.roomCode === null && s?.inWorld === false;
      },
      null,
      { timeout: 8000 },
    );
    await D.page.waitForFunction(
      () => document.querySelector('[data-view="title"]')?.classList.contains('hd-active') ?? false,
      null,
      { timeout: 5000 },
    );
    await waitLobby(C, 1, 8000);
    const dLeft = await D.page.evaluate(() => ({
      title: document.querySelector('[data-view="title"]')?.classList.contains('hd-active') ?? false,
      mp: document.querySelector('[data-view="multiplayer"]')?.classList.contains('hd-active') ?? false,
      raceHud: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
    }));
    const dIssues = [...D.issues];
    const dWarnings = [...D.warnings];
    await D.context.close();
    D = null;
    check(
      'browser: LEAVE ROOM in the lobby returns to title and shrinks the remaining roster',
      dLeft.title === true &&
        dLeft.mp === false &&
        dLeft.raceHud === false &&
        dIssues.length === 0 &&
        (await mpState(C)).roster.length === 1,
      fmt({ dLeft, dIssues, dWarnings }),
    );

    // ---- C leaves the quick room, then joins A by code -------------------
    await C.page.locator('[data-action="mp-leave"]:visible').click();
    await C.page.waitForFunction(
      () => {
        const snap = window.__HD__?.snapshot();
        return (
          snap?.mode === 'title' &&
          snap.multiplayer.phase === 'idle' &&
          snap.multiplayer.roomCode === null &&
          (document.querySelector('[data-view="title"]')?.classList.contains('hd-active') ?? false)
        );
      },
      null,
      { timeout: 8000 },
    );
    await sleep(350);
    await openMpView(C, 'QuickCat', 'trail', 1);
    await C.page.fill('[data-mp="code"]', roomCode);
    await C.page.locator('[data-action="mp-join"]:visible').click();
    await waitLobby(C, 3, 15000);
    await waitLobby(A, 3, 10000);
    await waitLobby(B, 3, 10000);
    const lobbyA3 = await lobbyDom(A);
    const [aMp3, bMp3, cMp3] = await Promise.all([mpState(A), mpState(B), mpState(C)]);
    check(
      'browser: third driver joins by code; all clients converge on the 3-driver roster',
      lobbyA3.count === '3/8' &&
        lobbyA3.rows.length === 3 &&
        lobbyA3.rows.filter((r) => r.host).length === 1 &&
        lobbyA3.rows.find((r) => r.host)?.name === 'HostAce' &&
        lobbyA3.rows.find((r) => r.name === 'ThrottleBee')?.meta === 'PULSE HATCH' &&
        lobbyA3.rows.find((r) => r.name === 'ThrottleBee')?.swatch === '#d9dde2' &&
        lobbyA3.rows.find((r) => r.name === 'QuickCat')?.meta === 'TRAILHAWK 4X4' &&
        lobbyA3.rows.find((r) => r.name === 'QuickCat')?.swatch === '#0f2a4a' &&
        lobbyA3.rows.find((r) => r.name === 'QuickCat')?.you === false &&
        aMp3.roomCode === roomCode &&
        bMp3.roomCode === roomCode &&
        cMp3.roomCode === roomCode &&
        [aMp3, bMp3, cMp3].every((m) => m.phase === 'lobby' && m.roster.length === 3) &&
        aMp3.roster.find((p) => p.name === 'QuickCat')?.vehicle === 'trail' &&
        bMp3.roster.find((p) => p.name === 'QuickCat')?.paint === 0x0f2a4a &&
        cMp3.roster.find((p) => p.name === 'ThrottleBee')?.vehicle === 'hatch',
      fmt({
        count: lobbyA3.count,
        rows: lobbyA3.rows.map((r) => `${r.name}:${r.meta}:${r.host ? 'H' : '-'}:${r.swatch}`),
        rooms: [aMp3.roomCode, bMp3.roomCode, cMp3.roomCode],
      }),
    );

    // ---- READY toggles ----------------------------------------------------
    await B.page.locator('[data-action="mp-ready"]:visible').click();
    await C.page.locator('[data-action="mp-ready"]:visible').click();
    await A.page.waitForFunction(
      () => (window.__HD__?.multiplayer().roster.filter((p) => p.ready).length ?? 0) === 2,
      null,
      { timeout: 8000 },
    );
    const readyA = await lobbyDom(A);
    await B.page.locator('[data-action="mp-ready"]:visible').click();
    await A.page.waitForFunction(
      () => (window.__HD__?.multiplayer().roster.filter((p) => p.ready).length ?? 0) === 1,
      null,
      { timeout: 8000 },
    );
    const unreadyA = await lobbyDom(A);
    await B.page.locator('[data-action="mp-ready"]:visible').click();
    await A.page.waitForFunction(
      () => (window.__HD__?.multiplayer().roster.filter((p) => p.ready).length ?? 0) === 2,
      null,
      { timeout: 8000 },
    );
    const readyA2 = await lobbyDom(A);
    const bReadyLabel = ((await B.page.locator('[data-mp="ready-label"]').textContent()) ?? '').trim();
    check(
      'browser: READY toggles broadcast to the host',
      readyA.rows.filter((r) => r.ready).length === 2 &&
        readyA.rows.find((r) => r.name === 'HostAce')?.ready === false &&
        readyA.rows.find((r) => r.name === 'ThrottleBee')?.ready === true &&
        readyA.rows.find((r) => r.name === 'QuickCat')?.ready === true &&
        unreadyA.rows.filter((r) => r.ready).length === 1 &&
        unreadyA.rows.find((r) => r.name === 'ThrottleBee')?.ready === false &&
        readyA2.rows.filter((r) => r.ready).length === 2 &&
        bReadyLabel === 'CANCEL READY',
      fmt({
        ready: readyA.rows.map((r) => `${r.name}:${r.readyText}`),
        cancelled: unreadyA.rows.map((r) => `${r.name}:${r.readyText}`),
        bReadyLabel,
      }),
    );

    // ---- START -> countdown lock -----------------------------------------
    const startAt = Date.now();
    await A.page.locator('[data-action="mp-start"]:visible').click();
    for (const c of [A, B, C]) {
      await c.page.waitForFunction(() => window.__HD__?.multiplayer().phase === 'countdown', null, {
        timeout: 8000,
      });
    }
    const countdownSyncMs = Date.now() - startAt;
    for (const c of [A, B, C]) {
      await c.page.waitForFunction(
        () =>
          window.__HD__?.snapshot().mode === 'playing' &&
          (window.__HD__?.multiplayerHud()?.phase ?? '') === 'countdown',
        null,
        { timeout: 6000 },
      );
    }
    const cd = await Promise.all(
      [A, B, C].map((c) =>
        c.page.evaluate(() => {
          const snap = window.__HD__.snapshot();
          const hud = window.__HD__.multiplayerHud();
          const raceEl = document.querySelector('.hd-race');
          const rc = raceEl.getBoundingClientRect();
          return {
            mode: snap.mode,
            locked: snap.controlsLocked,
            hudPhase: hud?.phase ?? null,
            totalLaps: hud?.totalLaps ?? null,
            totalRacers: hud?.totalRacers ?? null,
            position: hud?.position ?? null,
            raceActive: raceEl?.classList.contains('hd-active') ?? false,
            raceOnline: raceEl?.classList.contains('hd-race-online') ?? false,
            raceDisplay: raceEl ? getComputedStyle(raceEl).display : '',
            raceBox: { x: Math.round(rc.x), y: Math.round(rc.y), w: Math.round(rc.width), h: Math.round(rc.height) },
            menuOpen: document.querySelector('.hd-menu')?.classList.contains('hd-open') ?? false,
            net: (document.querySelector('.hd-race [data-mp-race="net"]')?.textContent ?? '').trim(),
            pos: (document.querySelector('.hd-race [data-mp-race="pos"]')?.textContent ?? '').trim(),
            standings: [...document.querySelectorAll('.hd-race-standing')].filter(
              (r) => !r.hidden && r.offsetParent !== null,
            ).length,
            localRow: (document.querySelector('.hd-race-standing.hd-local')?.textContent ?? '')
              .replace(/\s+/g, ' ')
              .trim(),
            modeLabel: (document.querySelector('.hd-race-mode')?.textContent ?? '').trim(),
          };
        }),
      ),
    );
    const netRe = new RegExp(`^ROOM ${roomCode} · \\d+ MS$`);
    check(
      'browser: START drops all 3 clients into a locked countdown with MP race HUD',
      countdownSyncMs < 4000 &&
        cd.every(
          (s) =>
            s.mode === 'playing' &&
            s.locked === true &&
            s.hudPhase === 'countdown' &&
            s.totalLaps === 4 &&
            s.totalRacers === 3 &&
            s.position >= 1 &&
            s.position <= 3 &&
            s.raceActive === true &&
            s.raceOnline === true &&
            s.raceDisplay !== 'none' &&
            s.raceBox.w > 100 &&
            s.raceBox.h > 40 &&
            s.raceBox.x >= 0 &&
            s.raceBox.y >= 0 &&
            s.menuOpen === false &&
            netRe.test(s.net) &&
            /^\d\/3$/.test(s.pos) &&
            s.standings === 3 &&
            s.localRow.length > 0 &&
            s.modeLabel === 'MULTIPLAYER',
        ),
      fmt({ countdownSyncMs, hud: cd }),
    );

    const p0 = await physState(A);
    await A.page.keyboard.down('KeyW');
    await sleep(700);
    const p1 = await physState(A);
    const aDuring = await mpState(A);
    const movedLocked = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    check(
      'browser: car stays parked on the grid while W is held in countdown',
      aDuring.phase === 'countdown' && movedLocked < 0.05,
      fmt({
        phase: aDuring.phase,
        moved: +movedLocked.toFixed(3),
        inputSeq: aDuring.inputSeq,
        ackSeq: aDuring.ackSeq,
      }),
    );

    for (const c of [A, B, C]) {
      await c.page.waitForFunction(
        () => window.__HD__?.multiplayer().phase === 'racing' && window.__HD__.snapshot().controlsLocked === false,
        null,
        { timeout: 12000 },
      );
    }
    const goMs = Date.now() - startAt;
    check(
      'browser: ~4 s countdown releases every client at GO',
      goMs >= 3300 && goMs <= 9000,
      `${goMs} ms from START (countdown sync ${countdownSyncMs} ms)`,
    );

    // ---- replicated driving (A holds W from countdown) -------------------
    await sleep(1500);
    const p2 = await physState(A);
    const snapA = await snapState(A);
    const mpAfterGo = await mpState(A);
    const aDriveDist = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    check(
      'browser: held throttle moves the local car after GO and inputs stream',
      aDriveDist > 0.5 &&
        snapA.speedKph > 1 &&
        mpAfterGo.phase === 'racing' &&
        mpAfterGo.ackSeq > 0 &&
        mpAfterGo.inputSeq >= mpAfterGo.ackSeq &&
        snapA.sessionFlags.raceActive === true,
      fmt({
        dist: +aDriveDist.toFixed(2),
        speedKph: snapA.speedKph,
        inputSeq: mpAfterGo.inputSeq,
        ackSeq: mpAfterGo.ackSeq,
        fps: snapA.fps,
      }),
    );

    const b1 = await mpState(B);
    const remoteA1 = b1.remotes.find((r) => r.name === 'HostAce');
    check(
      'browser: peers render remote cars exterior-only with matching vehicle/paint',
      b1.remotes.length === 2 &&
        !!remoteA1 &&
        remoteA1.hasModel === true &&
        remoteA1.visible === true &&
        remoteA1.interiorVisible === false &&
        remoteA1.glassVisible === true &&
        remoteA1.vehicle === 'muscle' &&
        remoteA1.paint === mpAfterGo.self.paint &&
        remoteA1.steerPivots === 2 &&
        Math.abs(remoteA1.y - 0.06) < 0.25,
      fmt({
        latencyMs: b1.latencyMs,
        aPaint: mpAfterGo.self.paint,
        remotes: b1.remotes.map((r) => ({
          name: r.name,
          vehicle: r.vehicle,
          paint: r.paint,
          model: r.hasModel,
          visible: r.visible,
          interior: r.interiorVisible,
          y: r.y,
        })),
      }),
    );
    await sleep(900);
    const b2 = await mpState(B);
    const remoteA2 = b2.remotes.find((r) => r.name === 'HostAce');
    const remoteADist = Math.hypot(remoteA2.x - remoteA1.x, remoteA2.z - remoteA1.z);
    await A.page.keyboard.up('KeyW');
    check(
      'browser: throttled client interpolates moving remote cars and advancing snapshots',
      remoteADist > 0.2 &&
        remoteA2.wheelSpin !== remoteA1.wheelSpin &&
        b2.snapshots.count > 0 &&
        b2.snapshots.latestTick > b1.snapshots.latestTick &&
        b2.latencyMs >= 0,
      fmt({
        dist: +remoteADist.toFixed(2),
        spin: [remoteA1.wheelSpin, remoteA2.wheelSpin],
        snapshots: [b1.snapshots.count, b2.snapshots.count],
        ticks: [b1.snapshots.latestTick, b2.snapshots.latestTick],
        latencyMs: b2.latencyMs,
      }),
    );

    const a1 = await mpState(A);
    const remoteB1 = a1.remotes.find((r) => r.name === 'ThrottleBee');
    const remoteC1 = a1.remotes.find((r) => r.name === 'QuickCat');
    check(
      'browser: host renders both remote cars with correct body styles',
      a1.remotes.length === 2 &&
        !!remoteB1 &&
        remoteB1.vehicle === 'hatch' &&
        remoteB1.hasModel === true &&
        remoteB1.visible === true &&
        remoteB1.interiorVisible === false &&
        !!remoteC1 &&
        remoteC1.vehicle === 'trail' &&
        remoteC1.hasModel === true &&
        remoteC1.visible === true &&
        remoteC1.interiorVisible === false,
      fmt(a1.remotes.map((r) => `${r.name}:${r.vehicle}:${r.hasModel ? 'M' : '-'}:${r.visible ? 'V' : '-'}:${r.interiorVisible ? 'I' : 'ext'}`)),
    );

    await B.page.keyboard.down('KeyW');
    await sleep(1300);
    const a2 = await mpState(A);
    const remoteB2 = a2.remotes.find((r) => r.name === 'ThrottleBee');
    const bPhys = await physState(B);
    const bSnap = await snapState(B);
    const bMp = await mpState(B);
    await B.page.keyboard.up('KeyW');
    const remoteBDist = remoteB2 ? Math.hypot(remoteB2.x - remoteB1.x, remoteB2.z - remoteB1.z) : 0;
    check(
      'browser: throttled client drives itself and its remote moves for the host',
      remoteBDist > 0.2 &&
        remoteB2.wheelSpin !== remoteB1.wheelSpin &&
        bSnap.speedKph > 1 &&
        bSnap.sessionFlags.raceActive === true &&
        bMp.ackSeq > 0 &&
        Math.abs(remoteB2.y - 0.06) < 0.25,
      fmt({
        dist: +remoteBDist.toFixed(2),
        bSpeed: bSnap.speedKph,
        spin: [remoteB1.wheelSpin, remoteB2.wheelSpin],
        bAck: bMp.ackSeq,
        bPhys: { x: +bPhys.x.toFixed(2), y: +bPhys.y.toFixed(2), z: +bPhys.z.toFixed(2) },
        remote: remoteB2 && { x: remoteB2.x, y: remoteB2.y, z: remoteB2.z },
      }),
    );

    const raceHud = await A.page.evaluate(() => {
      const raceEl = document.querySelector('.hd-race');
      const rc = raceEl.getBoundingClientRect();
      const rows = [...document.querySelectorAll('.hd-race-standing')].filter(
        (r) => !r.hidden && r.offsetParent !== null,
      );
      return {
        display: getComputedStyle(raceEl).display,
        online: raceEl.classList.contains('hd-race-online'),
        box: {
          x: Math.round(rc.x),
          y: Math.round(rc.y),
          w: Math.round(rc.width),
          h: Math.round(rc.height),
          vw: innerWidth,
          vh: innerHeight,
        },
        net: (document.querySelector('.hd-race [data-mp-race="net"]')?.textContent ?? '').trim(),
        pos: (document.querySelector('.hd-race [data-mp-race="pos"]')?.textContent ?? '').trim(),
        mode: (document.querySelector('.hd-race-mode')?.textContent ?? '').trim(),
        lap: (document.querySelector('.hd-race [data-race="lap"]')?.textContent ?? '').trim(),
        rows: rows.map((r) => ({
          text: (r.textContent ?? '').replace(/\s+/g, ' ').trim(),
          local: r.classList.contains('hd-local'),
          pos: (r.querySelector('.hd-race-standing-pos')?.textContent ?? '').trim(),
          name: (r.querySelector('.hd-race-standing-name')?.textContent ?? '').trim(),
          meta: (r.querySelector('.hd-race-standing-meta')?.textContent ?? '').trim(),
        })),
      };
    });
    check(
      'browser: racing HUD shows room/latency chip, live position and 3-driver standings',
      raceHud.display !== 'none' &&
        raceHud.online === true &&
        raceHud.box.w > 100 &&
        raceHud.box.h > 40 &&
        raceHud.box.x >= 0 &&
        raceHud.box.y >= 0 &&
        raceHud.box.x + raceHud.box.w <= raceHud.box.vw &&
        raceHud.box.y + raceHud.box.h <= raceHud.box.vh &&
        netRe.test(raceHud.net) &&
        /^\d\/3$/.test(raceHud.pos) &&
        raceHud.mode === 'MULTIPLAYER' &&
        /^\d\/4$/.test(raceHud.lap) &&
        raceHud.rows.length === 3 &&
        raceHud.rows.filter((r) => r.local).length === 1 &&
        raceHud.rows.some((r) => r.local && r.name === 'HostAce') &&
        raceHud.rows.every((r, i) => r.pos === String(i + 1)),
      fmt(raceHud),
    );

    // ---- reconciliation snap ---------------------------------------------
    const beforeSnap = await mpState(A);
    await A.page.evaluate(() => window.__HD__.multiplayerSnapError(25, 0));
    await A.page.waitForFunction(
      (before) => (window.__HD__?.multiplayer().snapShakeCount ?? 0) > before,
      beforeSnap.snapShakeCount,
      { timeout: 4000 },
    );
    const afterSnap = await mpState(A);
    let afterAck = afterSnap;
    let ackAdvanced = false;
    try {
      await A.page.waitForFunction(
        (ack) => (window.__HD__?.multiplayer().ackSeq ?? 0) > ack,
        beforeSnap.ackSeq,
        { timeout: 2000 },
      );
      afterAck = await mpState(A);
      ackAdvanced = (afterAck?.ackSeq ?? 0) > beforeSnap.ackSeq;
    } catch {
      afterAck = await mpState(A).catch(() => afterSnap);
      ackAdvanced = false;
    }
    check(
      'browser: predicted-position error beyond 3 m triggers reconciliation snap',
      afterSnap.snapShakeCount > beforeSnap.snapShakeCount &&
        Number.isFinite(afterSnap.reconcile.dist) &&
        afterSnap.reconcile.dist >= 0 &&
        afterSnap.phase === 'racing' &&
        ackAdvanced,
      fmt({
        snapShake: [beforeSnap.snapShakeCount, afterSnap.snapShakeCount],
        reconcile: afterSnap.reconcile,
        phase: afterSnap.phase,
        ack: [beforeSnap.ackSeq, afterAck?.ackSeq ?? null],
      }),
    );

    // ---- Esc leave confirmation ------------------------------------------
    const tBefore = (await hudState(A))?.raceTime ?? 0;
    await A.page.keyboard.press('Escape');
    await A.page.waitForFunction(
      () =>
        (document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false) &&
        window.__HD__?.snapshot().multiplayer.leavePrompt === true,
      null,
      { timeout: 3000 },
    );
    await sleep(400);
    const tAfter = (await hudState(A))?.raceTime ?? 0;
    const leavePrompt = await A.page.evaluate(() => {
      const snap = window.__HD__.snapshot();
      return {
        mode: snap.mode,
        paused: snap.sessionFlags.paused,
        phase: snap.multiplayer.phase,
        leavePrompt: snap.multiplayer.leavePrompt,
        locked: snap.controlsLocked,
        leaveActive: document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false,
        raceHud: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
        net: (document.querySelector('.hd-race [data-mp-race="net"]')?.textContent ?? '').trim(),
      };
    });
    check(
      'browser: Esc opens leave-race confirmation without pausing the race',
      leavePrompt.mode === 'playing' &&
        leavePrompt.paused === false &&
        leavePrompt.phase === 'racing' &&
        leavePrompt.leavePrompt === true &&
        leavePrompt.locked === false &&
        leavePrompt.leaveActive === true &&
        leavePrompt.raceHud === true &&
        netRe.test(leavePrompt.net) &&
        tAfter - tBefore > 0.15,
      fmt({ ...leavePrompt, clock: [tBefore, tAfter] }),
    );

    await A.page.keyboard.press('Escape');
    await A.page.waitForFunction(
      () =>
        window.__HD__?.snapshot().multiplayer.leavePrompt === false &&
        !(document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false),
      null,
      { timeout: 3000 },
    );
    const resumed = await A.page.evaluate(() => {
      const snap = window.__HD__.snapshot();
      return {
        mode: snap.mode,
        phase: snap.multiplayer.phase,
        paused: snap.sessionFlags.paused,
        leavePrompt: snap.multiplayer.leavePrompt,
        locked: snap.controlsLocked,
        menuOpen: document.querySelector('.hd-menu')?.classList.contains('hd-open') ?? false,
      };
    });
    check(
      'browser: Esc again dismisses leave prompt and keeps racing',
      resumed.mode === 'playing' &&
        resumed.phase === 'racing' &&
        resumed.paused === false &&
        resumed.leavePrompt === false &&
        resumed.locked === false &&
        resumed.menuOpen === false,
      fmt(resumed),
    );

    await C.page.keyboard.press('Escape');
    await C.page.waitForFunction(
      () =>
        (document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false) &&
        window.__HD__?.snapshot().multiplayer.leavePrompt === true,
      null,
      { timeout: 3000 },
    );
    await C.page.locator('[data-action="leave-cancel"]:visible').click();
    await C.page.waitForFunction(
      () =>
        window.__HD__?.snapshot().multiplayer.leavePrompt === false &&
        !(document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false),
      null,
      { timeout: 3000 },
    );
    const cCancelled = await C.page.evaluate(() => {
      const snap = window.__HD__.snapshot();
      return {
        mode: snap.mode,
        phase: snap.multiplayer.phase,
        leavePrompt: snap.multiplayer.leavePrompt,
        locked: snap.controlsLocked,
      };
    });
    check(
      'browser: KEEP RACING button dismisses the leave confirmation',
      cCancelled.mode === 'playing' &&
        cCancelled.phase === 'racing' &&
        cCancelled.leavePrompt === false &&
        cCancelled.locked === false,
      fmt(cCancelled),
    );

    await C.page.keyboard.press('Escape');
    await C.page.waitForFunction(
      () =>
        (document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false) &&
        window.__HD__?.snapshot().multiplayer.leavePrompt === true,
      null,
      { timeout: 3000 },
    );
    await C.page.locator('[data-action="leave-confirm"]:visible').click();
    await C.page.waitForFunction(
      () => {
        const snap = window.__HD__?.snapshot();
        return (
          snap?.mode === 'title' &&
          snap.multiplayer.phase === 'idle' &&
          snap.multiplayer.roomCode === null &&
          (document.querySelector('[data-view="title"]')?.classList.contains('hd-active') ?? false)
        );
      },
      null,
      { timeout: 8000 },
    );
    const cLeft = await C.page.evaluate(() => {
      const snap = window.__HD__.snapshot();
      return {
        mode: snap.mode,
        paused: snap.sessionFlags.paused,
        world: snap.world,
        phase: snap.multiplayer.phase,
        roomCode: snap.multiplayer.roomCode,
        inWorld: snap.multiplayer.inWorld,
        leavePrompt: snap.multiplayer.leavePrompt,
        raceActive: snap.sessionFlags.raceActive,
        circuit: snap.circuit?.active ?? null,
        title: document.querySelector('[data-view="title"]')?.classList.contains('hd-active') ?? false,
        raceHud: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
        leaveView: document.querySelector('[data-view="leave"]')?.classList.contains('hd-active') ?? false,
      };
    });
    check(
      'browser: LEAVE RACE returns the leaver to a clean title state',
      cLeft.mode === 'title' &&
        cLeft.paused === false &&
        cLeft.world === 'static' &&
        cLeft.phase === 'idle' &&
        cLeft.roomCode === null &&
        cLeft.inWorld === false &&
        cLeft.leavePrompt === false &&
        cLeft.raceActive === false &&
        cLeft.circuit === false &&
        cLeft.title === true &&
        cLeft.raceHud === false &&
        cLeft.leaveView === false,
      fmt(cLeft),
    );

    await A.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return !!s && s.roster.length === 2 && !s.remotes.some((r) => r.name === 'QuickCat');
      },
      null,
      { timeout: 6000 },
    );
    await B.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return !!s && s.roster.length === 2 && !s.remotes.some((r) => r.name === 'QuickCat');
      },
      null,
      { timeout: 6000 },
    );
    const aAfter = await mpState(A);
    const bAfter = await mpState(B);
    await sleep(300);
    const aAfter2 = await mpState(A);
    check(
      'browser: remaining peers drop the leaver, keep racing and keep receiving snapshots',
      aAfter.roster.length === 2 &&
        bAfter.roster.length === 2 &&
        aAfter.phase === 'racing' &&
        bAfter.phase === 'racing' &&
        aAfter.remotes.length === 1 &&
        bAfter.remotes.length === 1 &&
        aAfter.remotes[0]?.name === 'ThrottleBee' &&
        bAfter.remotes[0]?.name === 'HostAce' &&
        aAfter2.snapshots.latestTick > aAfter.snapshots.latestTick,
      fmt({
        aRoster: aAfter.roster.map((p) => p.name),
        bRoster: bAfter.roster.map((p) => p.name),
        aPhase: aAfter.phase,
        bPhase: bAfter.phase,
        aRemotes: aAfter.remotes.map((r) => r.name),
        bRemotes: bAfter.remotes.map((r) => r.name),
        ticks: [aAfter.snapshots.latestTick, aAfter2.snapshots.latestTick],
      }),
    );

    const browserIssues = [A, B, C].flatMap((c) => c.issues.map((i) => `${c.label}: ${i}`));
    const browserWarnings = [A, B, C].flatMap((c) => c.warnings.map((i) => `${c.label}: ${i}`));
    check(
      'browser: no console errors or page errors across multiplayer clients',
      browserIssues.length === 0,
      browserIssues.length === 0
        ? browserWarnings.length
          ? `warnings: ${browserWarnings.slice(0, 3).join(' | ')}`
          : 'clean'
        : browserIssues.slice(0, 5).join(' | '),
    );
    console.log(
      `browser metrics: room=${roomCode} countdownSync=${countdownSyncMs}ms go=${goMs}ms ` +
        `aSpeed=${(await snapState(A)).speedKph}kph bSpeed=${bSnap.speedKph}kph bLatency=${b2.latencyMs}ms ` +
        `snapshots=${b2.snapshots.count} fps=${(await snapState(A)).fps} warnings=${browserWarnings.length}`,
    );
  } finally {
    for (const c of [A, B, C]) {
      if (c) await c.context.close().catch(() => {});
    }
    if (D) await D.context.close().catch(() => {});
  }
}

function mpConfigDom(c) {
  return c.page.evaluate(() => {
    const view = document.querySelector('[data-view="multiplayer"]');
    const q = (sel) => view.querySelector(sel);
    const shown = (el) => !!el && !el.hidden && el.offsetParent !== null;
    const trackBtn = q('[data-action="mp-track"]');
    const distanceBtn = q('[data-action="mp-distance"]');
    return {
      track: q('[data-action="mp-track"].hd-selected')?.dataset.track ?? '',
      distance: q('[data-action="mp-distance"].hd-selected')?.dataset.distance ?? '',
      lapsRowShown: shown(q('[data-mp="laps-row"]')),
      distanceRowShown: shown(q('[data-mp="distance-row"]')),
      lapsNote: (q('[data-mp="laps-note"]')?.textContent ?? '').trim(),
      distanceNote: (q('[data-mp="distance-note"]')?.textContent ?? '').trim(),
      startSub: (q('[data-mp="start-sub"]')?.textContent ?? '').trim(),
      trackDisabled: trackBtn ? trackBtn.disabled : null,
      distanceDisabled: distanceBtn ? distanceBtn.disabled : null,
    };
  });
}

/**
 * v0.9 browser checks: Endless Highway multiplayer sprint. Two real browser
 * clients sync the host's track + distance choice, launch a 5 km sprint on
 * the canonical endless highway (negative-s grid, traffic disabled, sprint
 * HUD) and leave back to a clean title.
 */
async function runHighwayBrowser(browser, { baseUrl, check, fmt, sleep }) {
  const A = await openBrowser(browser, baseUrl, 'HWA');
  const B = await openBrowser(browser, baseUrl, 'HWB');
  try {
    await openMpView(A, 'ApexSprint', 'muscle', 1);
    await openMpView(B, 'BoltSprint', 'hatch', 0);
    await A.page.locator('[data-action="mp-create"]:visible').click();
    await waitLobby(A, 1);
    const roomCode = (await mpState(A)).roomCode;
    await B.page.locator('[data-mp="code"]').fill(roomCode);
    await B.page.locator('[data-action="mp-join"]:visible').click();
    await waitLobby(B, 2);
    await waitLobby(A, 2);

    // Host picks Endless Highway and the 5 km sprint distance.
    await A.page.locator('[data-action="mp-track"][data-track="highway"]').click();
    await A.page.waitForFunction(
      () => window.__HD__?.multiplayer().track === 'highway',
      null,
      { timeout: 5000 },
    );
    await A.page.locator('[data-action="mp-distance"][data-distance="5000"]').click();
    await A.page.waitForFunction(
      () => window.__HD__?.multiplayer().distanceM === 5000,
      null,
      { timeout: 5000 },
    );
    await B.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return !!s && s.track === 'highway' && s.distanceM === 5000 && s.laps === 1;
      },
      null,
      { timeout: 5000 },
    );
    await sleep(120);
    const aCfg = await mpConfigDom(A);
    const bCfg = await mpConfigDom(B);
    const aState = await mpState(A);
    const bState = await mpState(B);
    check(
      'highway browser: host track + distance selector syncs a 5 km sprint lobby to both clients',
      aState.track === 'highway' &&
        aState.distanceM === 5000 &&
        aState.laps === 1 &&
        bState.track === 'highway' &&
        bState.distanceM === 5000 &&
        bState.laps === 1 &&
        aCfg.track === 'highway' &&
        aCfg.distance === '5000' &&
        aCfg.lapsRowShown === false &&
        aCfg.distanceRowShown === true &&
        aCfg.distanceNote === 'YOU CHOOSE 3 OR 5 KM' &&
        aCfg.startSub === 'LAUNCH COUNTDOWN · 5 KM SPRINT' &&
        aCfg.trackDisabled === false &&
        aCfg.distanceDisabled === false &&
        bCfg.track === 'highway' &&
        bCfg.distance === '5000' &&
        bCfg.lapsRowShown === false &&
        bCfg.distanceRowShown === true &&
        bCfg.lapsNote === 'HOST SETS LAPS · 1' &&
        bCfg.distanceNote === 'HOST SETS DISTANCE · 5 KM' &&
        bCfg.startSub === 'LAUNCH COUNTDOWN · 5 KM SPRINT' &&
        bCfg.trackDisabled === true &&
        bCfg.distanceDisabled === true,
      fmt({ a: aCfg, b: bCfg, aMp: `${aState.track}/${aState.distanceM}/${aState.laps}`, bMp: `${bState.track}/${bState.distanceM}/${bState.laps}` }),
    );

    await A.page.locator('[data-action="mp-start"]:visible').click();
    const racingReady = () => {
      const s = window.__HD__?.multiplayer();
      const hud = window.__HD__?.multiplayerHud();
      const snap = window.__HD__.snapshot();
      return (
        !!s &&
        s.phase === 'racing' &&
        s.track === 'highway' &&
        s.local !== null &&
        s.local.wrecked === false &&
        s.remotes.length === 1 &&
        hud?.track === 'highway' &&
        hud?.distanceM === 5000 &&
        hud?.progressM === 0 &&
        snap.controlsLocked === false &&
        snap.world === 'endless' &&
        snap.endless?.active === true &&
        snap.endless?.visibleCars === 0 &&
        document.querySelector('.hd-race-track')?.textContent === 'ENDLESS HIGHWAY' &&
        document.querySelector('.hd-race-mode')?.textContent === 'MULTIPLAYER SPRINT' &&
        document.querySelector('[data-race="lap"]')?.textContent === '0.0/5.0 KM'
      );
    };
    await Promise.all([
      A.page.waitForFunction(racingReady, null, { timeout: 15000 }),
      B.page.waitForFunction(racingReady, null, { timeout: 15000 }),
    ]);
    const raceInfo = async (c) =>
      c.page.evaluate(() => {
        const st = window.__HD__.multiplayer();
        const snap = window.__HD__.snapshot();
        const hud = window.__HD__.multiplayerHud();
        const label = (k) => document.querySelector(`[data-race-label="${k}"]`)?.textContent ?? '';
        return {
          track: st.track,
          distanceM: st.distanceM,
          laps: st.laps,
          gridSlot: st.localGridSlot,
          s: +st.local.s.toFixed(2),
          hp: st.local.hp,
          world: snap.world,
          endlessActive: snap.endless?.active === true,
          visibleCars: snap.endless?.visibleCars ?? null,
          verticalFeatures: snap.endless?.verticalFeatures ?? null,
          featureLift: snap.endless?.featureLift ?? null,
          deckHash: snap.endless?.deckHash ?? null,
          traffic: window.__HD__.trafficCars(true).filter((t) => t.visible).length,
          raceActive: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
          sprintClass: document.querySelector('.hd-race')?.classList.contains('hd-race-sprint') ?? false,
          subHidden: document.querySelector('[data-race="sub"]')?.hidden ?? false,
          hudTrack: document.querySelector('.hd-race-track')?.textContent ?? '',
          mode: document.querySelector('.hd-race-mode')?.textContent ?? '',
          labels: [label('lap'), label('laptime'), label('total')],
          lapText: document.querySelector('[data-race="lap"]')?.textContent ?? '',
          totalText: document.querySelector('[data-race="total"]')?.textContent ?? '',
          hud: hud ? { track: hud.track, distanceM: hud.distanceM, progressM: hud.progressM, lap: hud.lap, totalLaps: hud.totalLaps } : null,
          roster: st.standings.map((p) => `${p.name}:${p.position}`),
        };
      });
    const aRace = await raceInfo(A);
    const bRace = await raceInfo(B);
    const gridOk = (r, slot, s) =>
      r.track === 'highway' &&
      r.distanceM === 5000 &&
      r.laps === 1 &&
      r.gridSlot === slot &&
      Math.abs(r.s - s) <= 0.2 &&
      r.world === 'endless' &&
      r.endlessActive === true &&
      r.visibleCars === 0 &&
      r.traffic === 0 &&
      r.verticalFeatures === false &&
      r.featureLift === 0 &&
      r.deckHash === 'b8bd7faadfba3244' &&
      r.raceActive === true &&
      r.sprintClass === true &&
      r.subHidden === true &&
      r.hudTrack === 'ENDLESS HIGHWAY' &&
      r.mode === 'MULTIPLAYER SPRINT' &&
      r.labels.join('|') === 'DISTANCE|TIME|TO GO' &&
      r.lapText === '0.0/5.0 KM' &&
      r.totalText === '5.0 KM' &&
      r.hud?.track === 'highway' &&
      r.hud?.distanceM === 5000 &&
      r.hud?.progressM === 0 &&
      r.hud?.lap === 1 &&
      r.roster.length === 2;
    check(
      'highway browser: both clients start a traffic-free 5 km sprint on the negative-s highway grid with sprint HUD',
      gridOk(aRace, 0, -8) && gridOk(bRace, 1, -10.5),
      fmt({ a: aRace, b: bRace }),
    );

    // Host accelerates with real keyboard input; progress + standings sync.
    await A.page.keyboard.down('KeyW');
    await A.page.waitForFunction(
      () => {
        const hud = window.__HD__?.multiplayerHud();
        const snap = window.__HD__?.snapshot();
        return !!hud && hud.progressM > 3 && snap.speedKph > 12;
      },
      null,
      { timeout: 6000 },
    );
    await A.page.keyboard.up('KeyW');
    await B.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        const local = s?.standings.find((p) => p.isLocal);
        const leader = s?.standings.find((p) => p.position === 1);
        return !!s && !!local && !!leader && local.position === 2 && local.gap > 0.5 && leader.name === 'ApexSprint';
      },
      null,
      { timeout: 5000 },
    );
    const aDrive = await A.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const hud = window.__HD__.multiplayerHud();
      const snap = window.__HD__.snapshot();
      return {
        s: +st.local.s.toFixed(2),
        // Raw metres: the wait above resolves on raw > 3 m, and 0.1 m
        // rounding turned 3.03 m into 3 and tripped the > 3 check below.
        progressM: hud?.progressM ?? 0,
        lapText: document.querySelector('[data-race="lap"]')?.textContent ?? '',
        toGoText: document.querySelector('[data-race="total"]')?.textContent ?? '',
        speed: snap.speedKph,
        timeText: document.querySelector('[data-race="laptime"]')?.textContent ?? '',
      };
    });
    const bDrive = await B.page.evaluate(() => {
      const s = window.__HD__.multiplayer();
      return {
        standings: s.standings.map((p) => `${p.name}:P${p.position}:${p.gap}`),
        localPos: s.local.position,
        remoteX: +s.remotes[0].x.toFixed(2),
        remoteZ: +s.remotes[0].z.toFixed(2),
      };
    });
    check(
      'highway browser: host drive advances sprint progress and HUD while the peer sees the standings gap',
      aDrive.s > -4.5 &&
        aDrive.progressM > 3 &&
        aDrive.lapText === `${(aDrive.progressM / 1000).toFixed(1)}/5.0 KM` &&
        aDrive.toGoText === `${((5000 - aDrive.progressM) / 1000).toFixed(1)} KM` &&
        aDrive.speed > 12 &&
        /^\d+:\d{2}\.\d{3}$/.test(aDrive.timeText) &&
        bDrive.localPos === 2 &&
        bDrive.standings.length === 2,
      fmt({ a: aDrive, b: bDrive }),
    );

    // Leave both clients: clean title + endless world torn down.
    await A.page.evaluate(() => window.__HD__.multiplayerLeave());
    await B.page.evaluate(() => window.__HD__.multiplayerLeave());
    await Promise.all([
      A.page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title' && window.__HD__.snapshot().world === 'static', null, { timeout: 8000 }),
      B.page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title' && window.__HD__.snapshot().world === 'static', null, { timeout: 8000 }),
    ]);
    const left = await A.page.evaluate(() => {
      const snap = window.__HD__.snapshot();
      return {
        mode: snap.mode,
        world: snap.world,
        endless: snap.endless?.active === true,
        phase: snap.multiplayer.phase,
        inWorld: snap.multiplayer.inWorld,
        raceHud: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
      };
    });
    check(
      'highway browser: leaving the sprint tears down the endless world and restores the title',
      left.mode === 'title' &&
        left.world === 'static' &&
        left.endless === false &&
        left.phase === 'idle' &&
        left.inWorld === false &&
        left.raceHud === false,
      fmt(left),
    );
    // RC-03: the MP highway sprint gates the vertical deck off; after the
    // sprint tears down, a solo Endless start gets the full RC-03 deck back.
    const soloAfterMp = await A.page.evaluate(() => {
      const HD = window.__HD__;
      HD.endlessStart(0, 5);
      const sn = HD.snapshot();
      const d = HD.airtimeDebug();
      return {
        world: sn.world,
        active: sn.endless?.active === true,
        verticalFeatures: sn.endless?.verticalFeatures ?? null,
        deckHash: sn.endless?.deckHash ?? null,
        debugVertical: d.verticalEnabled ?? null,
      };
    });
    check(
      'highway browser: leaving the MP sprint restores the solo RC-03 vertical deck',
      soloAfterMp.world === 'endless' &&
        soloAfterMp.active === true &&
        soloAfterMp.verticalFeatures === true &&
        soloAfterMp.debugVertical === true &&
        soloAfterMp.deckHash === 'b8bd7faadfba3244',
      fmt(soloAfterMp),
    );
    const issues = [...A.issues.map((i) => `A: ${i}`), ...B.issues.map((i) => `B: ${i}`)];
    check(
      'highway browser: no console errors or page errors during the sprint',
      issues.length === 0,
      issues.length === 0 ? 'clean' : issues.slice(0, 5).join(' | '),
    );
  } finally {
    await A.context.close().catch(() => {});
    await B.context.close().catch(() => {});
  }
}

/**
 * v0.9 browser checks: car-car collision. A real browser host drives into a
 * raw rival parked directly ahead on the grid straight; the remote car must
 * block the local car physically (no phasing through) and the contact must
 * reach the server as a car hit that damages both cars.
 */
async function runCarCarBrowser(browser, { baseUrl, check, fmt, sleep }) {
  const wsBase = baseUrl.replace(/^http/, 'ws');
  const H = await openBrowser(browser, baseUrl, 'CC');
  let R = null;
  let streamer = null;
  try {
    await openMpView(H, 'Bumper', 'muscle', 1);
    await H.page.locator('[data-action="mp-create"]:visible').click();
    await waitLobby(H, 1);
    const roomCode = (await mpState(H)).roomCode;

    R = await new RawSocket('CC-Rex').connect(`${wsBase}ws?room=${roomCode}`);
    R.send({ t: 'hello', v: 1, name: 'Rex', vehicle: 'muscle', paint: 0xd9dde2 });
    const welcome = await R.waitFor((m) => m.t === 'welcome', 'Rex welcome');
    const rId = welcome.playerId;
    R.send({ t: 'lobby', ready: true, vehicle: 'muscle', paint: 0xd9dde2 });
    await H.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return !!s && s.roster.length === 2 && s.roster.some((p) => p.name === 'Rex' && p.ready === true);
      },
      null,
      { timeout: 8000 },
    );

    await H.page.locator('[data-action="mp-start"]:visible').click();
    await R.waitFor((m) => m.t === 'go', 'Rex go', 10000);
    await H.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return (
          !!s &&
          s.phase === 'racing' &&
          s.local !== null &&
          s.local.wrecked === false &&
          window.__HD__.snapshot().controlsLocked === false
        );
      },
      null,
      { timeout: 10000 },
    );
    await sleep(450);

    const pre = await H.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const phys = window.__HD__.physics();
      return {
        wId: st.playerId,
        hp: st.local.hp,
        x: phys.x,
        z: phys.z,
        yaw: phys.yaw,
        s: st.local.s,
        remotes: st.remotes.length,
        track: st.track,
      };
    });
    // Park the rival 7.5 m directly ahead of the browser car along its yaw.
    const fx = Math.sin(pre.yaw);
    const fz = Math.cos(pre.yaw);
    const rx = +(pre.x + fx * 7.5).toFixed(3);
    const rz = +(pre.z + fz * 7.5).toFixed(3);
    let rexSeq = 0;
    const sendRexPose = () => {
      const seq = ++rexSeq;
      R.send({
        t: 'state',
        seq,
        x: rx,
        y: 0.06,
        z: rz,
        yaw: pre.yaw,
        vx: 0,
        vz: 0,
        steer: 0,
        flags: 0,
      });
      return seq;
    };
    const firstSeq = sendRexPose();
    await R.waitFor(
      (m) => m.t === 'snapshot' && m.ackSeq >= firstSeq && m.cars?.some((c) => c[0] === rId && c[1] === firstSeq),
      'Rex parked pose ack',
      6000,
    );
    await H.page.waitForFunction(
      ([id, x, z]) => {
        const r = window.__HD__?.multiplayer().remotes.find((q) => q.id === id);
        return !!r && Math.hypot(r.x - x, r.z - z) < 0.6;
      },
      [rId, rx, rz],
      { timeout: 6000 },
    );
    streamer = setInterval(() => {
      try {
        sendRexPose();
      } catch {
        /* socket closed */
      }
    }, 80);
    await H.page.evaluate(() => window.__HD__.clearImpactLog());

    // Hold throttle and watch the car run into the parked rival.
    await H.page.keyboard.down('KeyW');
    await H.page.waitForFunction(
      () => window.__HD__.impactLog().some((e) => String(e.colliderId ?? '').startsWith('mp-remote-')),
      null,
      { timeout: 8000 },
    );
    await H.page.waitForFunction(
      (id) => {
        const st = window.__HD__?.multiplayer();
        return !!st && st.local.hp < 119 && st.remotes.some((r) => r.id === id && r.hp < 119);
      },
      rId,
      { timeout: 6000 },
    );
    await sleep(700);
    const mid = await H.page.evaluate((id) => {
      const p = window.__HD__.physics();
      const st = window.__HD__.multiplayer();
      const snap = window.__HD__.snapshot();
      return {
        x: p.x,
        z: p.z,
        speedKph: snap.speedKph,
        hp: st.local.hp,
        remoteHp: st.remotes.find((r) => r.id === id)?.hp ?? null,
        remoteWrecked: st.remotes.find((r) => r.id === id)?.wrecked ?? null,
      };
    }, rId);
    await H.page.keyboard.up('KeyW');
    clearInterval(streamer);
    streamer = null;

    const impacts = await H.page.evaluate(() => {
      const log = window.__HD__.impactLog();
      const remote = log.filter((e) => String(e.colliderId ?? '').startsWith('mp-remote-'));
      return {
        total: log.length,
        remoteCount: remote.length,
        ids: [...new Set(remote.map((e) => e.colliderId))],
        maxClosing: remote.reduce((m, e) => Math.max(m, e.closingSpeed), 0),
        kinds: [...new Set(remote.map((e) => e.kind))],
      };
    });
    const srvHit = await R.waitFor(
      (m) =>
        m.t === 'event' &&
        m.type === 'hit' &&
        m.kind === 'car' &&
        m.attacker === pre.wId &&
        m.target === rId,
      'server car hit event',
      4000,
    );
    const srvDamage = R.messages.filter(
      (m) => m.t === 'event' && m.type === 'damage' && (m.id === pre.wId || m.id === rId),
    );
    const gapStart = Math.hypot(pre.x - rx, pre.z - rz);
    const movedForward = Math.hypot(mid.x - pre.x, mid.z - pre.z);
    const gapEnd = Math.hypot(rx - mid.x, rz - mid.z);
    check(
      'car-car collision: driving into a remote car is physically blocked instead of phasing through',
      pre.remotes === 1 &&
        movedForward > 1.5 &&
        gapEnd >= 3.7 &&
        mid.speedKph < 2.5 &&
        impacts.remoteCount > 0 &&
        impacts.ids.includes(`mp-remote-${rId}`) &&
        impacts.kinds.join(',') === 'traffic' &&
        impacts.maxClosing > 1,
      fmt({
        startGap: +gapStart.toFixed(2),
        movedForward: +movedForward.toFixed(2),
        endGap: +gapEnd.toFixed(2),
        endSpeed: +mid.speedKph.toFixed(1),
        impacts,
      }),
    );
    check(
      'car-car collision: contact report reaches the server as a car hit and damages both cars',
      srvHit.attacker === pre.wId &&
        srvHit.target === rId &&
        srvHit.closingSpeed > 1 &&
        srvDamage.some((m) => m.id === pre.wId && m.by === rId && m.kind === 'car') &&
        srvDamage.some((m) => m.id === rId && m.by === pre.wId && m.kind === 'car') &&
        mid.hp < pre.hp &&
        mid.remoteHp !== null &&
        mid.remoteHp < 119 &&
        mid.remoteWrecked === false,
      fmt({
        hp: `${pre.hp}->${+mid.hp.toFixed(2)}`,
        remoteHp: mid.remoteHp,
        serverHit: { attacker: srvHit.attacker, target: srvHit.target, closing: srvHit.closingSpeed },
        damage: srvDamage.map((m) => `${m.id}<-${m.by}:${+m.amount.toFixed(2)}`),
      }),
    );

    await H.page.evaluate(() => window.__HD__.multiplayerLeave());
    await H.page.waitForFunction(
      () => window.__HD__?.snapshot().mode === 'title' && window.__HD__.snapshot().world === 'static',
      null,
      { timeout: 8000 },
    );
    check(
      'car-car collision: no console errors or page errors during contact flow',
      H.issues.length === 0,
      H.issues.length === 0 ? 'clean' : H.issues.slice(0, 5).join(' | '),
    );
  } finally {
    if (streamer) clearInterval(streamer);
    if (R) {
      try {
        R.send({ t: 'leave' });
      } catch {
        /* already closed */
      }
      R.close();
    }
    await H.context.close().catch(() => {});
  }
}

async function settle(page) {
  await page
    .waitForFunction(
      () => document.getAnimations().every((a) => a.playState !== 'running'),
      null,
      { timeout: 3000 },
    )
    .catch(() => {});
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
  );
}

async function runMobile(browser, { baseUrl, check, fmt, sleep }) {
  const titleActions = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('.hd-title button[data-action]')]
        .filter((n) => n.offsetParent !== null)
        .map((n) => {
          const r = n.getBoundingClientRect();
          return {
            a: n.dataset.action,
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            in: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
          };
        }),
    );

  // ---- landscape phone (844x390) -----------------------------------------
  {
    const m = await openBrowser(browser, baseUrl, 'M-land', {
      viewport: { width: 844, height: 390 },
      mobile: true,
    });
    try {
      const title = await titleActions(m.page);
      check(
        'mobile landscape: fresh title actions fit above the fold',
        title.length === 7 && title.every((b) => b.in),
        fmt(title.filter((b) => !b.in)),
      );

      await m.page.locator('.hd-title button[data-action="multiplayer"]:visible').first().tap();
      await m.page.waitForSelector('[data-view="multiplayer"].hd-active', { timeout: 6000 });
      await sleep(150);
      await settle(m.page);
      const setup = await measureLayout(m.page, '[data-view="multiplayer"]');
      check(
        'mobile landscape: multiplayer setup controls are >=38px, in view, no overlap',
        setup.count >= 12 &&
          setup.small.length === 0 &&
          setup.off.length === 0 &&
          setup.overlaps.length === 0 &&
          setup.docW <= setup.vw,
        fmt({ count: setup.count, vw: setup.vw, small: setup.small, off: setup.off, overlaps: setup.overlaps, docW: setup.docW }),
      );

      await m.page.fill('[data-mp="name"]', 'MobRacer');
      await m.page.locator('[data-action="mp-create"]:visible').tap();
      await waitLobby(m, 1, 12000);
      await sleep(150);
      await settle(m.page);
      const lobby = await measureLayout(m.page, '[data-view="multiplayer"]');
      const lobbyState = await lobbyDom(m);
      check(
        'mobile landscape: lobby fits with >=38px touch targets and no overlap',
        lobby.count >= 8 &&
          lobby.small.length === 0 &&
          lobby.off.length === 0 &&
          lobby.overlaps.length === 0 &&
          lobbyState.rows.length === 1 &&
          lobbyState.startVisible === true,
        fmt({
          count: lobby.count,
          vw: lobby.vw,
          vh: lobby.vh,
          small: lobby.small,
          off: lobby.off,
          overlaps: lobby.overlaps,
          docW: lobby.docW,
        }),
      );

      await m.page.locator('[data-action="mp-track"][data-track="highway"]:visible').tap();
      await m.page.waitForFunction(
        () => window.__HD__?.multiplayer().track === 'highway',
        null,
        { timeout: 5000 },
      );
      await sleep(120);
      await settle(m.page);
      const lobbyHw = await measureLayout(m.page, '[data-view="multiplayer"]');
      const hwCfg = await mpConfigDom(m);
      check(
        'mobile landscape: highway sprint lobby fits with >=38px touch targets and no overlap',
        lobbyHw.count >= 8 &&
          lobbyHw.small.length === 0 &&
          lobbyHw.off.length === 0 &&
          lobbyHw.overlaps.length === 0 &&
          lobbyHw.docW <= lobbyHw.vw &&
          hwCfg.track === 'highway' &&
          hwCfg.lapsRowShown === false &&
          hwCfg.distanceRowShown === true &&
          hwCfg.startSub === 'LAUNCH COUNTDOWN · 3 KM SPRINT',
        fmt({
          count: lobbyHw.count,
          small: lobbyHw.small,
          off: lobbyHw.off,
          overlaps: lobbyHw.overlaps,
          docW: lobbyHw.docW,
          cfg: { track: hwCfg.track, startSub: hwCfg.startSub },
        }),
      );

      await m.page.locator('[data-action="mp-leave"]:visible').tap();
      await m.page.waitForFunction(
        () => window.__HD__?.snapshot().mode === 'title' && window.__HD__.multiplayer().phase === 'idle',
        null,
        { timeout: 8000 },
      );
      await m.page.evaluate(() => window.__HD__.saveNow());
      await m.page.reload({ waitUntil: 'load' });
      await m.page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 30000 });
      await sleep(500);
      const title8 = await titleActions(m.page);
      check(
        'mobile landscape: saved title with 8 actions still fits above the fold',
        title8.length === 8 && title8.some((b) => b.a === 'continue') && title8.every((b) => b.in),
        fmt(title8),
      );
      check('mobile landscape: no console errors', m.issues.length === 0, m.issues.slice(0, 3).join(' | ') || 'clean');
    } finally {
      await m.context.close().catch(() => {});
    }
  }

  // ---- portrait phone (390x844) ------------------------------------------
  {
    const m = await openBrowser(browser, baseUrl, 'M-port', {
      viewport: { width: 390, height: 844 },
      mobile: true,
    });
    try {
      const title = await titleActions(m.page);
      check(
        'mobile portrait: title actions fit above the fold',
        title.length === 7 && title.every((b) => b.in),
        fmt(title.filter((b) => !b.in)),
      );

      await m.page.locator('.hd-title button[data-action="multiplayer"]:visible').first().tap();
      await m.page.waitForSelector('[data-view="multiplayer"].hd-active', { timeout: 6000 });
      await sleep(150);
      await settle(m.page);
      const setup = await measureLayout(m.page, '[data-view="multiplayer"]');
      check(
        'mobile portrait: multiplayer setup controls are >=38px, in view, no overlap',
        setup.count >= 12 &&
          setup.small.length === 0 &&
          setup.off.length === 0 &&
          setup.overlaps.length === 0 &&
          setup.docW <= setup.vw,
        fmt({ count: setup.count, vw: setup.vw, small: setup.small, off: setup.off, overlaps: setup.overlaps, docW: setup.docW }),
      );

      await m.page.fill('[data-mp="name"]', 'MobPort');
      await m.page.locator('[data-action="mp-create"]:visible').tap();
      await waitLobby(m, 1, 12000);
      await sleep(150);
      await settle(m.page);
      const lobby = await measureLayout(m.page, '[data-view="multiplayer"]');
      check(
        'mobile portrait: lobby fits with >=38px touch targets and no overlap',
        lobby.count >= 8 &&
          lobby.small.length === 0 &&
          lobby.off.length === 0 &&
          lobby.overlaps.length === 0 &&
          lobby.docW <= lobby.vw,
        fmt({
          count: lobby.count,
          vw: lobby.vw,
          vh: lobby.vh,
          small: lobby.small,
          off: lobby.off,
          overlaps: lobby.overlaps,
          docW: lobby.docW,
        }),
      );

      await m.page.locator('[data-action="mp-leave"]:visible').tap();
      await m.page.waitForFunction(
        () => window.__HD__?.snapshot().mode === 'title' && window.__HD__.multiplayer().phase === 'idle',
        null,
        { timeout: 8000 },
      );
      check('mobile portrait: no console errors', m.issues.length === 0, m.issues.slice(0, 3).join(' | ') || 'clean');
    } finally {
      await m.context.close().catch(() => {});
    }
  }
}

const CIRCUIT_LENGTH_M = 2738.0805621712248;
const CAR_FLAG_WRECKED = 16;
const CAR_FLAG_INVULN = 32;

/** Minimal raw WS peer used to feed server-authoritative hits to a browser client. */
class RawSocket {
  constructor(label) {
    this.label = label;
    this.ws = null;
    this.messages = [];
    this.closed = false;
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`connect timeout ${this.label}`)), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`connect error ${this.label}`));
      });
      ws.addEventListener('message', (event) => {
        try {
          const text = typeof event.data === 'string' ? event.data : String(event.data);
          const parsed = JSON.parse(text);
          this.messages.push(parsed);
          // Acknowledge reliable respawn notices so the room stops resending.
          if (parsed?.t === 'respawn' && ws.readyState === 1) {
            ws.send(JSON.stringify({ t: 'respawnAck' }));
          }
        } catch {
          /* ignore non-JSON frames */
        }
      });
      ws.addEventListener('close', () => {
        this.closed = true;
      });
    });
  }

  send(message) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error(`socket not open (${this.label})`);
    this.ws.send(JSON.stringify(message));
  }

  async waitFor(pred, label, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find(pred);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${label} (${this.label})`);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  close() {
    try {
      if (this.ws && this.ws.readyState <= 1) this.ws.close(1000, 'qa');
    } catch {
      /* ignore */
    }
  }
}

/**
 * W22 browser checks: a real browser host (hatch, grid slot 0) is hit by a raw
 * WS guest (muscle, adjacent grid slot 1) so server-authoritative damage,
 * wreck hold, auto-respawn (60% HP, upstream, invulnerability) and the HUD
 * overlays are exercised end-to-end without waiting for a full 2-lap race.
 */
async function runW22Browser(browser, { baseUrl, check, fmt, sleep }) {
  const wsBase = baseUrl.replace(/^http/, 'ws');
  const W = await openBrowser(browser, baseUrl, 'W22');
  let R = null;
  try {
    await openMpView(W, 'Wren', 'hatch', 2);
    await W.page.locator('[data-action="mp-create"]:visible').click();
    await waitLobby(W, 1);
    const roomCode = (await mpState(W)).roomCode;

    R = await new RawSocket('W22-Rex').connect(`${wsBase}ws?room=${roomCode}`);
    R.send({ t: 'hello', v: 1, name: 'Rex', vehicle: 'muscle', paint: 0xd9dde2 });
    const welcome = await R.waitFor((m) => m.t === 'welcome', 'Rex welcome');
    const rId = welcome.playerId;
    R.send({ t: 'lobby', ready: true, vehicle: 'muscle', paint: 0xd9dde2 });
    await W.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return !!s && s.roster.length === 2 && s.roster.some((p) => p.name === 'Rex' && p.ready === true);
      },
      null,
      { timeout: 8000 },
    );

    await W.page.locator('[data-action="mp-start"]:visible').click();
    await R.waitFor((m) => m.t === 'go', 'Rex go', 10000);
    await W.page.waitForFunction(
      () => {
        const s = window.__HD__?.multiplayer();
        return (
          !!s &&
          s.phase === 'racing' &&
          s.local !== null &&
          s.local.wrecked === false &&
          window.__HD__.snapshot().controlsLocked === false
        );
      },
      null,
      { timeout: 10000 },
    );
    await sleep(450);

    const pre = await W.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const phys = window.__HD__.physics();
      return {
        wId: st.playerId,
        hp: st.local.hp,
        maxHp: st.local.maxHp,
        s: st.local.s,
        x: phys.x,
        z: phys.z,
        yaw: phys.yaw,
        phase: st.phase,
        remotes: st.remotes.length,
      };
    });
    const carHit = (target, closingSpeed) => ({
      t: 'hit',
      kind: 'car',
      target,
      closingSpeed,
      nx: 0,
      nz: 0,
      pointX: 0,
      pointZ: 0,
    });
    const rexTuple = (snap, id) => {
      const car = Array.isArray(snap?.cars) ? snap.cars.find((c) => c[0] === id) : null;
      return car
        ? { id: car[0], seq: car[1], x: car[2], y: car[3], z: car[4], yaw: car[5], flags: car[9], hp: car[10] }
        : null;
    };
    let rexSeq = 0;
    // Place the raw rival beside the browser host (3 m to its right in its
    // local frame): the two-circle body gap is ~1.0 m, inside the 2.5 m
    // side-contact tolerance, and side impacts use the side damage factor.
    const moveRexBesideHost = async (x, z, yaw) => {
      const seq = ++rexSeq;
      const pose = {
        x: x + Math.cos(yaw) * 3.0,
        z: z - Math.sin(yaw) * 3.0,
        yaw,
      };
      R.send({
        t: 'state',
        seq,
        x: +pose.x.toFixed(2),
        y: 0.06,
        z: +pose.z.toFixed(2),
        yaw,
        vx: 0,
        vz: 0,
        steer: 0,
        flags: 0,
      });
      await R.waitFor(
        (m) => m.t === 'snapshot' && m.ackSeq >= seq && rexTuple(m, rId)?.seq === seq,
        `Rex contact pose seq ${seq}`,
        5000,
      );
      return { seq, pose };
    };

    const contact = await moveRexBesideHost(pre.x, pre.z, pre.yaw);
    const contactState = await W.page.evaluate((id) => {
      const st = window.__HD__.multiplayer();
      const car = st.snapshotCars.find((c) => c.id === id) ?? null;
      return {
        phase: st.phase,
        localHp: st.local.hp,
        localWrecked: st.local.wrecked,
        rex: car ? { seq: car.seq, x: car.x, z: car.z, hp: car.hp, flags: car.flags } : null,
      };
    }, rId);
    check(
      'w22 browser: raw rival drives into side-contact range beside the browser car',
      contactState.phase === 'racing' &&
        contactState.localHp === 90 &&
        contactState.localWrecked === false &&
        contactState.rex?.seq === contact.seq &&
        Math.abs((contactState.rex?.x ?? 0) - contact.pose.x) <= 0.05 &&
        Math.abs((contactState.rex?.z ?? 0) - contact.pose.z) <= 0.05 &&
        contactState.rex?.hp === 120,
      fmt({ seq: contact.seq, pose: contact.pose, rex: contactState.rex }),
    );

    // ---- lethal car hit (muscle beside hatch, 70 m/s) ----------------------
    R.send(carHit(pre.wId, 70));
    await W.page.waitForFunction(
      () => {
        const st = window.__HD__?.multiplayer();
        return (
          !!st &&
          st.local?.wrecked === true &&
          st.local?.hp === 0 &&
          st.remotes.some((r) => r.wrecked === true) &&
          (document.querySelector('.hd-damage')?.classList.contains('hd-wrecked') ?? false) &&
          (document.querySelector('.hd-damage-value')?.textContent ?? '').trim() === '100%'
        );
      },
      null,
      { timeout: 5000 },
    );
    const wreck = await W.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const hud = window.__HD__.multiplayerHud();
      const phys = window.__HD__.physics();
      const snap = window.__HD__.snapshot();
      const remote = st.remotes[0];
      const ev = st.lastEvent;
      return {
        hp: st.local.hp,
        wrecked: st.local.wrecked,
        status: st.local.status,
        controlsLocked: st.local.controlsLocked,
        wreckedAt: st.local.wreckedAt,
        respawnAt: st.local.respawnAt,
        respawnInSeconds: st.local.respawnInSeconds,
        wreckCause: st.local.wreckCause,
        s: st.local.s,
        x: phys.x,
        z: phys.z,
        speedKph: snap.speedKph,
        respawning: hud?.respawning === true,
        wreckShown: document.querySelector('.hd-race-wreck')?.classList.contains('hd-show') ?? false,
        damageWrecked: document.querySelector('.hd-damage')?.classList.contains('hd-wrecked') ?? false,
        damageText: (document.querySelector('.hd-damage-value')?.textContent ?? '').trim(),
        raceActive: document.querySelector('.hd-race')?.classList.contains('hd-active') ?? false,
        remoteWrecked: remote ? remote.wrecked : null,
        remoteName: remote ? remote.name : null,
        lastEvent: ev
          ? { type: ev.type, id: ev.id ?? null, cause: ev.cause ?? null, hp: ev.hp ?? null }
          : null,
      };
    });
    check(
      'w22 browser: server wreck applies to the local car (HP 0, locked, 1.6 s beat, wreck banner, remote wrecked)',
      wreck.hp === 0 &&
        wreck.wrecked === true &&
        wreck.status === 'racing' &&
        wreck.controlsLocked === true &&
        wreck.wreckCause === 'car' &&
        wreck.raceActive === true &&
        wreck.respawning === true &&
        wreck.wreckShown === true &&
        wreck.damageWrecked === true &&
        wreck.damageText === '100%' &&
        wreck.remoteWrecked === true &&
        wreck.remoteName === 'Rex' &&
        wreck.lastEvent?.type === 'wreck' &&
        wreck.lastEvent?.id === pre.wId &&
        wreck.lastEvent?.cause === 'car' &&
        wreck.wreckedAt > 0 &&
        wreck.respawnAt - wreck.wreckedAt >= 1500 &&
        wreck.respawnAt - wreck.wreckedAt <= 1700,
      fmt({ ...wreck, beatMs: wreck.respawnAt - wreck.wreckedAt }),
    );

    // Wreck hold freezes the car for the beat.
    await sleep(550);
    const held = await W.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const phys = window.__HD__.physics();
      return {
        wrecked: st.local.wrecked,
        hp: st.local.hp,
        x: phys.x,
        z: phys.z,
        wreckShown: document.querySelector('.hd-race-wreck')?.classList.contains('hd-show') ?? false,
        respawnInSeconds: st.local.respawnInSeconds,
      };
    });
    const heldMoved = Math.hypot(held.x - wreck.x, held.z - wreck.z);
    check(
      'w22 browser: wreck hold keeps the car frozen with the WRECKED banner until the respawn beat',
      held.wrecked === true &&
        held.hp === 0 &&
        held.wreckShown === true &&
        held.respawnInSeconds > 0 &&
        heldMoved < 0.05,
      fmt({ moved: +heldMoved.toFixed(4), respawnIn: held.respawnInSeconds }),
    );

    // ---- auto-respawn after 1.6 s: 60% HP, ~14 m upstream, invulnerable ----
    await W.page.waitForFunction(
      (wId) => {
        const st = window.__HD__?.multiplayer();
        const hud = window.__HD__.multiplayerHud();
        const tuple = st?.snapshotCars?.find((c) => c.id === wId);
        const value = (document.querySelector('.hd-damage-value')?.textContent ?? '').trim();
        return (
          !!st &&
          !!st.local &&
          st.local.wrecked === false &&
          st.local.hp > 1 &&
          st.local.invulnSeconds > 0.3 &&
          st.local.controlsLocked === false &&
          st.remotes.length === 1 &&
          st.remotes[0].wrecked === false &&
          st.remotes[0].invulnerable === true &&
          hud?.respawning === false &&
          hud?.invulnSeconds > 0.3 &&
          value === '40%' &&
          !!tuple &&
          (tuple.flags & 32) !== 0 &&
          (tuple.flags & 16) === 0 &&
          (document.querySelector('.hd-race-invuln')?.classList.contains('hd-show') ?? false)
        );
      },
      pre.wId,
      { timeout: 5000 },
    );
    const respawn = await W.page.evaluate((wId) => {
      const st = window.__HD__.multiplayer();
      const hud = window.__HD__.multiplayerHud();
      const phys = window.__HD__.physics();
      const invulnEl = document.querySelector('.hd-race-invuln');
      const tuple = st.snapshotCars.find((c) => c.id === wId) ?? null;
      const remote = st.remotes[0];
      return {
        hp: st.local.hp,
        maxHp: st.local.maxHp,
        wrecked: st.local.wrecked,
        status: st.local.status,
        controlsLocked: st.local.controlsLocked,
        invulnSeconds: st.local.invulnSeconds,
        s: st.local.s,
        x: phys.x,
        z: phys.z,
        tuple: tuple
          ? { hp: tuple.hp, flags: tuple.flags, x: tuple.x, z: tuple.z }
          : null,
        respawning: hud?.respawning === false,
        hudInvuln: hud?.invulnSeconds ?? null,
        wreckShown: document.querySelector('.hd-race-wreck')?.classList.contains('hd-show') ?? false,
        damageWrecked: document.querySelector('.hd-damage')?.classList.contains('hd-wrecked') ?? false,
        damageText: (document.querySelector('.hd-damage-value')?.textContent ?? '').trim(),
        healthText: (document.querySelector('.hd-health-value')?.textContent ?? '').trim(),
        invulnShown: invulnEl?.classList.contains('hd-show') ?? false,
        invulnText: (invulnEl?.textContent ?? '').trim(),
        events: st.events.map((e) => `${e.type}:${e.id ?? ''}`),
        remote: remote
          ? { wrecked: remote.wrecked, invulnerable: remote.invulnerable, hp: remote.hp }
          : null,
      };
    }, pre.wId);
    const respawnUpstream = (((wreck.s - respawn.s) % CIRCUIT_LENGTH_M) + CIRCUIT_LENGTH_M) % CIRCUIT_LENGTH_M;
    const respawnTuple = respawn.tuple;
    check(
      'w22 browser: auto-respawn restores 60% HP ~14 m upstream with invulnerability chip and cleared wreck banner',
      respawn.wrecked === false &&
        respawn.status === 'racing' &&
        respawn.controlsLocked === false &&
        respawn.maxHp === 90 &&
        Math.abs(respawn.hp - 54) <= 0.2 &&
        respawn.invulnSeconds > 0.2 &&
        respawn.invulnSeconds <= 1.5 &&
        respawn.respawning === true &&
        respawn.hudInvuln > 0.2 &&
        respawn.wreckShown === false &&
        respawn.damageWrecked === false &&
        respawn.damageText === '40%' &&
        respawn.healthText === '54 / 90 HP' &&
        respawn.invulnShown === true &&
        /^INVULNERABLE · \d\.\dS$/.test(respawn.invulnText) &&
        respawn.events.includes(`wreck:${pre.wId}`) &&
        respawn.events.includes(`damage:${pre.wId}`) &&
        Math.abs(respawnUpstream - 14) <= 0.8 &&
        respawnTuple !== null &&
        Math.abs(respawnTuple.hp - 54) <= 0.15 &&
        (respawnTuple.flags & CAR_FLAG_INVULN) !== 0 &&
        (respawnTuple.flags & CAR_FLAG_WRECKED) === 0 &&
        Math.abs(respawnTuple.x - respawn.x) <= 0.4 &&
        Math.abs(respawnTuple.z - respawn.z) <= 0.4 &&
        respawn.remote?.wrecked === false &&
        respawn.remote?.invulnerable === true &&
        Math.abs((respawn.remote?.hp ?? 0) - 72) <= 0.2,
      fmt({
        hp: respawn.hp,
        upstream: +respawnUpstream.toFixed(2),
        invuln: +respawn.invulnSeconds.toFixed(2),
        invulnText: respawn.invulnText,
        health: respawn.healthText,
        damage: respawn.damageText,
        tuple: respawnTuple,
        remote: respawn.remote,
      }),
    );

    // ---- hit report during invulnerability is ignored ----------------------
    const markInv = R.messages.length;
    R.send(carHit(pre.wId, 10));
    await sleep(350);
    const invulnHit = await W.page.evaluate((wId) => {
      const st = window.__HD__.multiplayer();
      return {
        hp: st.local.hp,
        wrecked: st.local.wrecked,
        invulnSeconds: st.local.invulnSeconds,
        damageEvents: st.events.filter((e) => e.type === 'damage' && e.id === wId).length,
      };
    }, pre.wId);
    const invulnServer = R.messages
      .slice(markInv)
      .filter((m) => m.t === 'event' && (m.type === 'hit' || m.type === 'damage'));
    check(
      'w22 browser: hit report during respawn invulnerability is rejected (no damage, HP unchanged)',
      invulnHit.hp === respawn.hp &&
        invulnHit.wrecked === false &&
        invulnHit.damageEvents === 1 &&
        invulnServer.length === 0,
      fmt({
        hp: invulnHit.hp,
        expected: respawn.hp,
        invulnLeft: +invulnHit.invulnSeconds.toFixed(2),
        server: invulnServer.map((m) => m.type),
      }),
    );

    // ---- invulnerability expires (chip hides, flags clear) -----------------
    await W.page.waitForFunction(
      () => {
        const st = window.__HD__?.multiplayer();
        const hud = window.__HD__.multiplayerHud();
        const el = document.querySelector('.hd-race-invuln');
        return (
          !!st &&
          !!st.local &&
          st.local.invulnSeconds <= 0 &&
          !(hud?.invulnSeconds > 0) &&
          !(el?.classList.contains('hd-show') ?? false) &&
          st.remotes.length === 1 &&
          st.remotes[0].invulnerable === false
        );
      },
      null,
      { timeout: 4000 },
    );
    await sleep(300);
    const cleared = await W.page.evaluate(() => {
      const st = window.__HD__.multiplayer();
      const el = document.querySelector('.hd-race-invuln');
      return {
        invulnSeconds: st.local.invulnSeconds,
        hudInvuln: window.__HD__.multiplayerHud()?.invulnSeconds ?? null,
        invulnShown: el?.classList.contains('hd-show') ?? false,
        remoteInvulnerable: st.remotes[0]?.invulnerable ?? null,
        remoteHp: st.remotes[0]?.hp ?? null,
      };
    });
    check(
      'w22 browser: invulnerability chip hides and remote INVULN flag clears after 1.5 s',
      cleared.invulnSeconds === 0 &&
        cleared.hudInvuln === 0 &&
        cleared.invulnShown === false &&
        cleared.remoteInvulnerable === false &&
        Math.abs((cleared.remoteHp ?? 0) - 72) <= 0.2,
      fmt(cleared),
    );

    // ---- non-lethal hit after invulnerability chips HP + updates HUD -------
    // The host respawned ~14 m upstream, so walk the rival beside its new pose
    // before reporting the 10 m/s side contact.
    const postRespawnPose = await W.page.evaluate(() => {
      const p = window.__HD__.physics();
      return { x: p.x, z: p.z, yaw: p.yaw };
    });
    await moveRexBesideHost(postRespawnPose.x, postRespawnPose.z, postRespawnPose.yaw);
    R.send(carHit(pre.wId, 10));
    await W.page.waitForFunction(
      (wId) => {
        const st = window.__HD__?.multiplayer();
        const value = (document.querySelector('.hd-damage-value')?.textContent ?? '').trim();
        return (
          !!st &&
          !!st.local &&
          st.local.wrecked === false &&
          st.local.hp < 42 &&
          st.lastEvent?.type === 'damage' &&
          st.lastEvent?.id === wId &&
          value === '57%' &&
          st.remotes.length === 1 &&
          st.remotes[0].hp < 67
        );
      },
      pre.wId,
      { timeout: 4000 },
    );
    const chipped = await W.page.evaluate((wId) => {
      const st = window.__HD__.multiplayer();
      const remote = st.remotes[0];
      const ev = st.lastEvent;
      return {
        hp: st.local.hp,
        wrecked: st.local.wrecked,
        controlsLocked: st.local.controlsLocked,
        damageText: (document.querySelector('.hd-damage-value')?.textContent ?? '').trim(),
        healthText: (document.querySelector('.hd-health-value')?.textContent ?? '').trim(),
        damageWrecked: document.querySelector('.hd-damage')?.classList.contains('hd-wrecked') ?? false,
        damageWarn: document.querySelector('.hd-damage')?.classList.contains('hd-hp-warn') ?? false,
        lastEvent: ev
          ? {
              type: ev.type,
              id: ev.id ?? null,
              amount: ev.amount ?? null,
              hp: ev.hp ?? null,
              by: ev.by ?? null,
              kind: ev.kind ?? null,
              closingSpeed: ev.closingSpeed ?? null,
            }
          : null,
        remote: remote ? { hp: remote.hp, wrecked: remote.wrecked, invulnerable: remote.invulnerable } : null,
      };
    }, pre.wId);
    check(
      'w22 browser: non-lethal side hit after invulnerability chips local HP (54 -> ~38.6) with HUD damage feedback',
      chipped.wrecked === false &&
        chipped.controlsLocked === false &&
        Math.abs(chipped.hp - 38.62) <= 0.25 &&
        chipped.lastEvent?.type === 'damage' &&
        chipped.lastEvent?.id === pre.wId &&
        chipped.lastEvent?.by === rId &&
        chipped.lastEvent?.kind === 'car' &&
        chipped.lastEvent?.closingSpeed === 10 &&
        Math.abs((chipped.lastEvent?.amount ?? 0) - 15.38) <= 0.25 &&
        Math.abs((chipped.lastEvent?.hp ?? 0) - 38.62) <= 0.25 &&
        chipped.damageText === '57%' &&
        chipped.healthText === '39 / 90 HP' &&
        chipped.damageWrecked === false &&
        chipped.damageWarn === true &&
        chipped.remote?.wrecked === false &&
        chipped.remote?.invulnerable === false &&
        Math.abs((chipped.remote?.hp ?? 0) - 64.35) <= 0.3,
      fmt(chipped),
    );

    check(
      'w22 browser: no console errors or page errors during damage/wreck/respawn flow',
      W.issues.length === 0,
      W.issues.length === 0
        ? W.warnings.length
          ? `warnings: ${W.warnings.slice(0, 3).join(' | ')}`
          : 'clean'
        : W.issues.slice(0, 5).join(' | '),
    );
  } finally {
    if (R) {
      try {
        R.send({ t: 'leave' });
      } catch {
        /* already closed */
      }
      R.close();
    }
    await W.context.close().catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* Player-car render smoothness (frame pacing, prediction, impaired net) */
/* ------------------------------------------------------------------ */

async function startRenderSampler(page, withMultiplayer) {
  await page.evaluate((withMp) => {
    const hd = window.__HD__;
    const rows = [];
    window.__rows = rows;
    const tick = (now) => {
      const s = hd.snapshot();
      const cp = hd.carPhysics();
      const rp = cp.renderPosition ?? [s.pos[0], s.pos[1], s.pos[2]];
      const m = withMp ? hd.multiplayer() : null;
      rows.push({
        t: now,
        rx: rp[0],
        ry: rp[1],
        rz: rp[2],
        spos: [s.pos[0], s.pos[2]],
        speedKph: s.speedKph,
        acc: cp.accumulator,
        fixed: cp.fixedSteps,
        exact: !!cp.renderPosition,
        impacts: hd.impactLog().length,
        snaps: m ? m.snapShakeCount : 0,
        ack: m ? m.ackSeq : 0,
        inputSeq: m ? m.inputSeq : 0,
        recSeq: m ? m.reconcile.seq : 0,
        recDist: m ? m.reconcile.dist : 0,
        snapTick: m ? m.snapshots.latestTick : 0,
      });
      if (rows.length < 1200) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, withMultiplayer);
}

function analyzeRenderRows(rows) {
  const H = 1 / 120;
  const out = {
    frames: rows.length,
    exact: rows.length > 0 && rows.every((r) => r.exact),
    seg: 0,
    d2vMean: Infinity,
    d2vMax: Infinity,
    maxDtDiffMs: Infinity,
    telemetryErrMax: 0,
    snapsDelta: 0,
    snapEvents: [],
    jumps: [],
  };
  if (rows.length < 2) return out;
  out.snapsDelta = rows[rows.length - 1].snaps - rows[0].snaps;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].snaps !== rows[i - 1].snaps) {
      out.snapEvents.push({
        i,
        t: +((rows[i].t - rows[0].t) / 1000).toFixed(2),
        speedKph: +rows[i].speedKph.toFixed(1),
      });
    }
  }
  const vs = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    out.telemetryErrMax = Math.max(
      out.telemetryErrMax,
      Math.hypot(r.rx - r.spos[0], r.rz - r.spos[1]),
    );
    if (i === 0) continue;
    const a = rows[i - 1];
    const dt = (r.t - a.t) / 1000;
    if (!(dt > 1e-6)) continue;
    const engdt = r.acc - a.acc + r.fixed * H;
    const expected = Math.min(Math.max(dt, 0), 0.05);
    const diffMs = Math.abs(engdt - expected) * 1000;
    vs.push({
      i,
      t: (r.t - rows[0].t) / 1000,
      // Displacement over the frame's simulated time: the engine clamps dt at
      // 50 ms, so an OS/GC hitch (> 50 ms frame) intentionally moves the car
      // 50 ms worth. Dividing by raw wall dt would flag that hitch as a
      // smoothness failure on any loaded machine; the old scheduling-jitter
      // bug moves the car by a different clock than the clamped rAF dt and
      // still shows up here (and in maxDtDiffMs).
      v: Math.hypot(r.rx - a.rx, r.rz - a.rz) / expected,
      speedKph: r.speedKph,
      diffMs,
      impacts: r.impacts,
      snaps: r.snaps,
    });
    const d = Math.hypot(r.rx - a.rx, r.rz - a.rz);
    const allowed = Math.max(r.speedKph, a.speedKph) / 3.6 * dt * 1.35 + 0.35;
    if (d > allowed) {
      out.jumps.push({
        i,
        t: +((r.t - rows[0].t) / 1000).toFixed(2),
        d: +d.toFixed(3),
        allowed: +allowed.toFixed(3),
        dtMs: +(dt * 1000).toFixed(1),
        speedKph: +r.speedKph.toFixed(1),
      });
    }
  }
  // Engine dt vs rAF cadence over the whole drive (clamped rAF delta).
  let maxDiff = 0;
  for (const x of vs) if (x.diffMs > maxDiff) maxDiff = x.diffMs;
  out.maxDtDiffMs = vs.length ? maxDiff : Infinity;

  const start = vs.findIndex((x) => x.speedKph > 25);
  if (start < 0) return out;
  const baseImpacts = vs[start].impacts;
  const baseSnaps = vs[start].snaps;
  let end = vs.length - 1;
  for (let i = start + 1; i < vs.length; i++) {
    if (vs[i].impacts > baseImpacts || vs[i].speedKph < vs[i - 1].speedKph - 4 || vs[i].snaps !== baseSnaps) {
      end = i - 2;
      break;
    }
  }
  const seg = vs.slice(start + 1, end - 1);
  out.seg = seg.length;
  if (seg.length < 3) {
    out.d2vMean = Infinity;
    out.d2vMax = Infinity;
    return out;
  }
  let sum = 0;
  let max = 0;
  for (let i = 1; i < seg.length - 1; i++) {
    const d = Math.abs(seg[i].v - (seg[i - 1].v + seg[i + 1].v) / 2);
    sum += d;
    if (d > max) max = d;
  }
  out.d2vMean = +(sum / (seg.length - 2)).toFixed(4);
  out.d2vMax = +max.toFixed(4);
  out.speedRange = [+seg[0].speedKph.toFixed(1), +seg[seg.length - 1].speedKph.toFixed(1)];
  return out;
}

/**
 * Regression for the player-car render glitch: the frame loop must derive dt
 * from the rAF presentation timestamp (not performance.now() at callback
 * entry) so fixed-step interpolation renders the predicted local car evenly,
 * and the client-predicted local car must stay smooth with no snaps or
 * teleports under a degraded WebSocket link (latency/jitter/loss + burst).
 */
async function runSmoothnessBrowser(browser, { baseUrl, check, fmt, sleep }) {
  const allIssues = [];
  const allWarnings = [];
  const watch = (page, label) => {
    const issues = [];
    const warnings = [];
    page.on('console', (m) => {
      if (m.type() === 'error') issues.push(`${label}: [console.error] ${m.text()}`);
      else if (m.type() === 'warning') warnings.push(`${label}: ${m.text()}`);
    });
    page.on('pageerror', (e) => issues.push(`${label}: [pageerror] ${e.message}`));
    page.on('requestfailed', (r) => {
      const failure = r.failure()?.errorText ?? 'failed';
      if (failure !== 'net::ERR_ABORTED') issues.push(`${label}: [requestfailed] ${r.url()} ${failure}`);
    });
    return { issues, warnings };
  };

  // ---- solo: normal 60 Hz drive, exact interpolated render pose ----------
  let solo = null;
  let soloWatcher = { issues: [], warnings: [] };
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      const page = await context.newPage();
      soloWatcher = watch(page, 'Solo');
      await page.goto(baseUrl, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 30000 });
      await page.evaluate(() => window.__HD__.setTrafficEnabled(false));
      await page.locator('[data-view="title"] button[data-action="new"]').first().click();
      await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'playing', null, { timeout: 12000 });
      await sleep(300);
      await startRenderSampler(page, false);
      await page.keyboard.down('KeyW');
      await sleep(4200);
      await page.keyboard.up('KeyW');
      await sleep(120);
      const rows = await page.evaluate(() => window.__rows);
      solo = analyzeRenderRows(rows);
    } finally {
      allIssues.push(...soloWatcher.issues);
      allWarnings.push(...soloWatcher.warnings);
      await context.close().catch(() => {});
    }
  }
  check(
    'smooth solo: engine frame dt follows the rAF presentation cadence without scheduling jitter',
    solo.frames >= 120 && solo.maxDtDiffMs <= 0.25,
    fmt({ frames: solo.frames, maxDtDiffMs: +solo.maxDtDiffMs.toFixed(4), seg: solo.seg }),
  );
  check(
    'smooth solo: predicted car render motion is smooth and telemetry/camera pose matches the mesh pose',
    solo.exact &&
      solo.seg >= 80 &&
      solo.d2vMean <= 0.2 &&
      solo.d2vMax <= 2.0 &&
      solo.telemetryErrMax <= 0.02,
    fmt({
      exact: solo.exact,
      seg: solo.seg,
      speed: solo.speedRange,
      d2vMean: solo.d2vMean,
      d2vMax: solo.d2vMax,
      telemetryErrMax: +solo.telemetryErrMax.toFixed(4),
    }),
  );

  // ---- multiplayer: host on a degraded link, peer on a normal link -------
  const net = { active: false, hold: false, held: [], flushed: 0, dropped: 0, stateSent: 0 };
  let flushHeld = () => {};
  let releaseLink = () => {};
  let A = null;
  let B = null;
  let mpA = null;
  let mpB = null;
  let endA = null;
  let endB = null;
  async function openSmoothClient(label, impair) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    if (impair) {
      await context.routeWebSocket(/.*/, (ws) => {
        const server = ws.connectToServer();
        // Two ordered, lossy/jittery pipes. Each direction keeps a FIFO queue
        // with one timer so delayed frames can never arrive out of order when
        // the impairment is lifted (a real WebSocket is ordered; an
        // independent setTimeout per message is not).
        const dirs = [
          { toServer: true, queue: [], timer: null, lastDue: 0 },
          { toServer: false, queue: [], timer: null, lastDue: 0 },
        ];
        const sendOne = (d, message) => {
          try {
            if (d.toServer) server.send(message);
            else ws.send(message);
          } catch { /* socket closed */ }
        };
        const drain = (d, upTo) => {
          if (d.timer !== null) {
            clearTimeout(d.timer);
            d.timer = null;
          }
          while (d.queue.length && (upTo === undefined || d.queue[0].due <= upTo)) {
            sendOne(d, d.queue.shift().message);
          }
          if (d.queue.length) {
            const wait = Math.max(0, d.queue[0].due - performance.now());
            d.timer = setTimeout(() => {
              d.timer = null;
              drain(d);
            }, wait);
          }
        };
        const schedule = (d, message) => {
          const now = performance.now();
          const delay = net.active ? 70 + Math.random() * 90 : 0;
          const due = Math.max(now + delay, d.lastDue + 2);
          d.lastDue = due;
          d.queue.push({ due, message });
          if (d.timer === null) {
            const wait = Math.max(0, d.queue[0].due - performance.now());
            d.timer = setTimeout(() => {
              d.timer = null;
              drain(d);
            }, wait);
          }
        };
        const pipe = (d, message) => {
          if (!net.active && d.queue.length === 0) {
            sendOne(d, message);
            return;
          }
          schedule(d, message);
        };
        ws.onMessage((message) => {
          if (net.active) {
            const s = typeof message === 'string' ? message : Buffer.from(message).toString('utf8');
            if (s.includes('"t":"state"')) {
              net.stateSent++;
              if (net.hold) {
                net.held.push(message);
                return;
              }
              if (Math.random() < 0.12) {
                net.dropped++;
                return;
              }
            }
          }
          pipe(dirs[0], message);
        });
        server.onMessage((message) => {
          pipe(dirs[1], message);
        });
        flushHeld = () => {
          while (net.held.length) sendOne(dirs[0], net.held.shift());
        };
        releaseLink = () => {
          net.active = false;
          for (const d of dirs) drain(d, Infinity);
        };
      });
    }
    const page = await context.newPage();
    const watcher = watch(page, label);
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, { timeout: 30000 });
    await page.locator('.hd-title button[data-action="multiplayer"]:visible').first().click();
    await page.waitForSelector('[data-view="multiplayer"].hd-active', { timeout: 6000 });
    await page.fill('[data-mp="name"]', label);
    return { label, context, page, watcher };
  }
  try {
    A = await openSmoothClient('SmoothAce', true);
    B = await openSmoothClient('SmoothBee', false);
    await A.page.locator('[data-action="mp-create"]:visible').click();
    await A.page.waitForFunction(
      () => window.__HD__?.multiplayer().phase === 'lobby' && window.__HD__.multiplayer().roster.length === 1,
      null,
      { timeout: 15000 },
    );
    const code = await A.page.evaluate(() => window.__HD__.multiplayer().roomCode);
    await B.page.fill('[data-mp="code"]', code);
    await B.page.locator('[data-action="mp-join"]:visible').click();
    await B.page.waitForFunction(
      () => window.__HD__?.multiplayer().phase === 'lobby' && window.__HD__.multiplayer().roster.length === 2,
      null,
      { timeout: 10000 },
    );
    await A.page.waitForFunction(() => window.__HD__?.multiplayer().roster.length === 2, null, { timeout: 10000 });
    await A.page.locator('[data-action="mp-track"][data-track="highway"]').click();
    await A.page.waitForFunction(() => window.__HD__?.multiplayer().track === 'highway', null, { timeout: 5000 });
    await A.page.locator('[data-action="mp-distance"][data-distance="5000"]').click();
    await A.page.waitForFunction(() => window.__HD__?.multiplayer().distanceM === 5000, null, { timeout: 5000 });
    await A.page.locator('[data-action="mp-ready"]:visible').click();
    await B.page.locator('[data-action="mp-ready"]:visible').click();
    await A.page.waitForFunction(
      () => window.__HD__.multiplayer().roster.filter((p) => p.ready).length === 2,
      null,
      { timeout: 8000 },
    );
    await A.page.locator('[data-action="mp-start"]:visible').click();
    for (const c of [A, B]) {
      await c.page.waitForFunction(
        () => window.__HD__.multiplayer().phase === 'racing' && window.__HD__.snapshot().controlsLocked === false,
        null,
        { timeout: 12000 },
      );
    }
    await startRenderSampler(A.page, true);
    await startRenderSampler(B.page, true);
    net.active = true;
    await A.page.keyboard.down('KeyW');
    await B.page.keyboard.down('KeyW');
    await sleep(2000);
    net.hold = true;
    await sleep(600);
    net.hold = false;
    net.flushed = net.held.length;
    flushHeld();
    await sleep(1700);
    await A.page.keyboard.up('KeyW');
    await B.page.keyboard.up('KeyW');
    await sleep(250);
    // Healthy, ordered link again: pending delayed frames flush in order.
    releaseLink();
    // Wait (bounded) for server acks and reconciliation to converge instead of
    // assuming a fixed 700 ms is always enough on a busy host; capture the
    // first state that satisfies convergence atomically. The assertions below
    // still require the gaps to be closed.
    endA = await A.page.evaluate(async () => {
      const hd = window.__HD__;
      const t0 = performance.now();
      for (;;) {
        const m = hd.multiplayer();
        if (
          m &&
          m.connected === true &&
          m.phase === 'racing' &&
          m.inputSeq - m.ackSeq <= 2 &&
          m.reconcile.seq >= m.ackSeq - 2
        ) {
          return m;
        }
        if (performance.now() - t0 >= 4000) return m;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    });
    endB = await mpState(B);
    const rowsA = await A.page.evaluate(() => window.__rows);
    const rowsB = await B.page.evaluate(() => window.__rows);
    mpA = analyzeRenderRows(rowsA);
    mpB = analyzeRenderRows(rowsB);
  } finally {
    if (A) {
      allIssues.push(...A.watcher.issues);
      allWarnings.push(...A.watcher.warnings);
      await A.context.close().catch(() => {});
    }
    if (B) {
      allIssues.push(...B.watcher.issues);
      allWarnings.push(...B.watcher.warnings);
      await B.context.close().catch(() => {});
    }
  }
  const ACK_GAP_MAX = 2;
  check(
    'smooth mp: degraded link exercised latency/jitter, state loss and a 600 ms burst, then server pose caught up',
    !!endA &&
      !!mpA &&
      net.stateSent >= 40 &&
      net.dropped >= 1 &&
      net.flushed >= 4 &&
      endA.phase === 'racing' &&
      endA.ackSeq > 20 &&
      endA.inputSeq - endA.ackSeq <= ACK_GAP_MAX &&
      endA.reconcile.seq >= endA.ackSeq - 2 &&
      endA.reconcile.seq > 20 &&
      Number.isFinite(endA.reconcile.dist) &&
      endA.reconcile.dist < 0.5,
    fmt({
      net: { stateSent: net.stateSent, dropped: net.dropped, flushed: net.flushed },
      ack: endA?.ackSeq,
      inputSeq: endA?.inputSeq,
      rec: endA && { seq: endA.reconcile.seq, dist: endA.reconcile.dist },
    }),
  );
  check(
    'smooth mp: degraded-network local car stays predicted with no snaps/teleports and renders smoothly',
    !!mpA &&
      mpA.exact &&
      mpA.frames >= 120 &&
      mpA.seg >= 80 &&
      mpA.snapsDelta === 0 &&
      mpA.jumps.length === 0 &&
      mpA.d2vMean <= 0.2 &&
      mpA.d2vMax <= 2.0 &&
      mpA.maxDtDiffMs <= 0.25 &&
      endA?.snapShakeCount === 0,
    fmt({
      exact: mpA?.exact,
      frames: mpA?.frames,
      seg: mpA?.seg,
      speed: mpA?.speedRange,
      d2vMean: mpA?.d2vMean,
      d2vMax: mpA?.d2vMax,
      maxDtDiffMs: mpA && +mpA.maxDtDiffMs.toFixed(4),
      snaps: mpA?.snapsDelta,
      jumps: mpA?.jumps.slice(0, 3),
      snapShake: endA?.snapShakeCount,
    }),
  );
  check(
    'smooth mp: normal-network peer stays predicted with no snaps/teleports and renders smoothly',
    !!mpB &&
      mpB.exact &&
      mpB.frames >= 120 &&
      mpB.seg >= 80 &&
      mpB.snapsDelta === 0 &&
      mpB.jumps.length === 0 &&
      mpB.d2vMean <= 0.2 &&
      mpB.d2vMax <= 2.0 &&
      mpB.maxDtDiffMs <= 0.25 &&
      endB?.snapShakeCount === 0,
    fmt({
      exact: mpB?.exact,
      frames: mpB?.frames,
      seg: mpB?.seg,
      speed: mpB?.speedRange,
      d2vMean: mpB?.d2vMean,
      d2vMax: mpB?.d2vMax,
      maxDtDiffMs: mpB && +mpB.maxDtDiffMs.toFixed(4),
      snaps: mpB?.snapsDelta,
      jumps: mpB?.jumps.slice(0, 3),
      snapShake: endB?.snapShakeCount,
    }),
  );
  check(
    'smooth solo/mp: no console errors or page errors during frame-pacing and degraded-network checks',
    allIssues.length === 0,
    allIssues.length === 0
      ? allWarnings.length
        ? `warnings: ${allWarnings.slice(0, 3).join(' | ')}`
        : 'clean'
      : allIssues.slice(0, 5).join(' | '),
  );
}
