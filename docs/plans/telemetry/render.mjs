// Renders every Telemetry mockup at the four required sizes and audits
// typography, clipping, touch targets, HUD overlaps and worst-case contrast.
//
//   node docs/plans/telemetry/render.mjs [--only=title,hud] [--ext=jpg|png] [--quality=86]
//
// Needs playwright-core (repo devDependency; symlink node_modules in the worktree).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const outDir = join(here, 'review');
mkdirSync(outDir, { recursive: true });

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)=?(.*)$/);
    return m ? [m[1], m[2] || 'true'] : [a, 'true'];
  })
);
const ext = args.ext || 'jpg';
const quality = Number(args.quality || 86);
const only = args.only ? new Set(args.only.split(',')) : null;

const VIEWPORTS = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '2560x1440', width: 2560, height: 1440 },
  { name: '844x390', width: 844, height: 390 }
];
const SCREENS = ['title', 'modeselect', 'garage', 'lobby', 'settings', 'hud', 'pause', 'results', 'gameover'];
const EXTRAS = [
  ['components', '1920x1080'],
  ['hud-free', '1280x720'], ['hud-free', '1920x1080'], ['hud-free', '2560x1440'], ['hud-free', '844x390'],
  ['hud-endless', '1920x1080'], ['hud-endless', '844x390'],
  ['hud-danger', '1920x1080'], ['hud-danger', '844x390'],
  ['hud-countdown', '1920x1080'], ['hud-countdown', '844x390'],
  ['confirm', '1920x1080'], ['confirm', '844x390'],
  ['confirm-clear', '1920x1080'], ['confirm-clear', '844x390']
];

function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const roots = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const c of [
        join(root, dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
        join(root, dir, 'chrome-linux/chrome')
      ]) if (existsSync(c)) return c;
    }
  }
  return bundled;
}

/* ── Worst-case contrast math ─────────────────────────────────────────── */
function srgb(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
function luminance(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return 0.2126 * srgb((n >> 16) & 255) + 0.7152 * srgb((n >> 8) & 255) + 0.0722 * srgb(n & 255);
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function blend(fg, alpha, bg) {
  const f = parseInt(fg.replace('#', ''), 16), b = parseInt(bg.replace('#', ''), 16);
  const ch = (s) => Math.round(((f >> s) & 255) * alpha + ((b >> s) & 255) * (1 - alpha));
  return '#' + [ch(16), ch(8), ch(0)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// Worst case = glass panels over pure white (brightest possible backdrop frame).
const P = blend('#0a0b0d', 0.92, '#ffffff');           // panel .92
const PS = blend('#090a0c', 0.96, '#ffffff');          // panel-strong .96
const accentSoft = blend('#ff6a3d', 0.16, P);          // toggle-on / chip-accent / player-slot.is-you
const accentTint = blend('#ff6a3d', 0.22, P);          // focus row left edge / toggle hover / phone primary
const selectedRow = blend('#ff6a3d', 0.2, blend('#090a0c', 0.94, '#ffffff'));
const dangerTint = blend('#cf2f37', 0.18, P);
const warnTint = blend('#ffc56b', 0.14, P);
const gainTint = blend('#55e39a', 0.12, P);
const whiteTint = blend('#ffffff', 0.15, P);
const modalWarn = blend('#cf2f37', 0.18, PS);
const toastDanger = blend('#1a0a0b', 0.93, '#ffffff');

const TOKENS = {
  'text on panel': ['#f3f3f0', P],
  'text-2 on panel': ['#c9ccd0', P],
  'text-3 on panel': ['#a8adb5', P],
  'accent on panel': ['#ff6a3d', P],
  'accent-bright on panel': ['#ff835c', P],
  'danger on panel': ['#ff8a8a', P],
  'warning on panel': ['#ffc56b', P],
  'gain on panel': ['#55e39a', P],
  'accent on accent-soft .16': ['#ff6a3d', accentSoft],
  'accent-bright on accent-soft .16': ['#ff835c', accentSoft],
  'accent-bright on accent-tint .22': ['#ff835c', accentTint],
  'accent-bright on selected row': ['#ff835c', selectedRow],
  'danger on danger-tint .18': ['#ff8a8a', dangerTint],
  'warning on warning-tint .14': ['#ffc56b', warnTint],
  'gain on gain-tint .12': ['#55e39a', gainTint],
  'text on white-tint .15': ['#f3f3f0', whiteTint],
  'text-3 on white-tint .15': ['#a8adb5', whiteTint],
  'accent-ink on accent': ['#160805', '#ff6a3d'],
  'accent-ink on accent-bright': ['#160805', '#ff835c'],
  'white on danger-solid': ['#ffffff', '#cf2f37'],
  'white on danger hover': ['#ffffff', '#d2333a'],
  'text on modal-warn': ['#f3f3f0', modalWarn],
  'danger on modal-warn': ['#ff8a8a', modalWarn],
  'text on toast-danger': ['#f3f3f0', toastDanger],
  'danger on toast-danger': ['#ff8a8a', toastDanger],
  'text-3 on toast-danger': ['#a8adb5', toastDanger],
  'text / accent-bright on strong': ['#ff835c', PS],
  'gain on panel-strong': ['#55e39a', PS]
};
const contrastReport = Object.fromEntries(
  Object.entries(TOKENS).map(([k, [a, b]]) => [k, +contrast(a, b).toFixed(2)])
);

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('requestfailed', (r) => consoleErrors.push('request failed: ' + r.url().split('/').slice(-2).join('/')));

const jobs = [];
for (const screen of SCREENS) {
  for (const vp of VIEWPORTS) {
    if (only && !only.has(screen) && !only.has(screen + '-' + vp.name)) continue;
    jobs.push({ screen, vp });
  }
}
for (const [screen, vpName] of EXTRAS) {
  if (only && !only.has(screen)) continue;
  jobs.push({ screen, vp: VIEWPORTS.find((v) => v.name === vpName) });
}

if (!only && ext === 'jpg') {
  for (const f of readdirSync(outDir)) if (/\.(jpg|png)$/.test(f)) unlinkSync(join(outDir, f));
}

const audit = [];
for (const { screen, vp } of jobs) {
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await page.goto('file://' + join(here, 'frame.html') + `?screen=${screen}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => window.__SCREEN_READY__ === true);
  await page.waitForTimeout(120);

  const name = `${screen}-${vp.name}`;
  const file = join(outDir, `${name}.${ext}`);
  if (ext === 'jpg') await page.screenshot({ path: file, type: 'jpeg', quality });
  else await page.screenshot({ path: file, type: 'png' });

  const res = await page.evaluate(() => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const layout = document.documentElement.dataset.layout;
    const stage = document.getElementById('stage');
    const smallText = [];
    const outOfView = [];
    const tinyTargets = [];
    const clipped = [];
    const overlaps = [];
    const inBackdrop = (el) => el.closest('.backdrop');
    const isVisible = (el) => {
      if (el.closest('[aria-hidden="true"]') && el.closest('svg')) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const label = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');

    // text below 12px
    const walker = document.createTreeWalker(stage, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.textContent.trim()) continue;
      const el = n.parentElement;
      if (!el || inBackdrop(el) || !isVisible(el)) continue;
      if (el.closest('svg')) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      const rect = el.getBoundingClientRect();
      if (rect.width < 1) continue;
      if (fs < 11.95) smallText.push(`${label(el)} "${n.textContent.trim().slice(0, 24)}" ${fs.toFixed(1)}px`);
    }

    // out-of-viewport / scroll overflow
    if (stage.scrollWidth > vw + 1 || stage.scrollHeight > vh + 1) {
      outOfView.push(`stage scroll ${stage.scrollWidth}x${stage.scrollHeight} > ${vw}x${vh}`);
    }
    for (const el of stage.querySelectorAll('*')) {
      if (inBackdrop(el) || el.closest('svg') || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      // ignore decorative elements that intentionally bleed off-canvas
      if (el.closest('.backdrop')) continue;
      if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
        outOfView.push(`${label(el)} rect ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)}x${Math.round(r.bottom)}`);
      }
      if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis' && getComputedStyle(el).overflowX === 'hidden') {
        clipped.push(`${label(el)} "${el.textContent.trim().slice(0, 24)}" ${el.scrollWidth}>${el.clientWidth}`);
      }
    }
    // clipped by overflow hidden parents (text cut vertically / horizontally)
    for (const el of stage.querySelectorAll('*')) {
      if (inBackdrop(el) || !isVisible(el) || el.closest('svg')) continue;
      const cs = getComputedStyle(el);
      if (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden') {
        if (el.scrollHeight > el.clientHeight + 2 && el.textContent.trim() && !el.matches('.truncate, .truncate *, .hud-map')) {
          clipped.push(`${label(el)} overflow-y ${el.scrollHeight}>${el.clientHeight}`);
        }
      }
    }

    // HUD clusters must stay inside the viewport and never overlap each other
    const groups = ['.hud-tl', '.hud-tc', '.hud-tr', '.hud-br', '.hud-bc', '.hud-center']
      .map((s) => [s, [...stage.querySelectorAll(s)].filter(isVisible)])
      .filter(([, els]) => els.length);
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i][1][0].getBoundingClientRect(), b = groups[j][1][0].getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 1 && oy > 1) overlaps.push(`${groups[i][0]} overlaps ${groups[j][0]} by ${Math.round(ox)}x${Math.round(oy)}`);
      }
    }

    // phone touch targets ≥ 48x48 and 8px spacing
    if (layout === 'phone') {
      for (const el of stage.querySelectorAll('button, [role="switch"]')) {
        if (inBackdrop(el) || !isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 47.5 || r.height < 47.5) tinyTargets.push(`${label(el)} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 18)}"`);
      }
      const checkGap = (sel) => {
        const items = [...stage.querySelectorAll(sel)].filter(isVisible);
        for (let i = 0; i < items.length - 1; i++) {
          if (items[i].parentElement !== items[i + 1].parentElement) continue;
          const a = items[i].getBoundingClientRect(), b = items[i + 1].getBoundingClientRect();
          const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
          const dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
          const gap = Math.max(dx, dy);
          if (gap < 7.5) outOfView.push(`${sel} gap ${gap.toFixed(1)}px`);
        }
      };
      checkGap('.touch-steer .tbtn');
      checkGap('.touch-pedals .tbtn');
      checkGap('.touch-aux .tbtn');
      // HUD clusters other than the touch layer stay out of the bottom thumb zones
      for (const el of stage.querySelectorAll('.hud-tl > *, .hud-tr > *, .hud-tc > *, .hud-bc > *, .hud-br > *, .hud-center')) {
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        const inLeft = r.left < 200 && r.bottom > vh - 120;
        const inRight = r.right > vw - 200 && r.bottom > vh - 120;
        if (inLeft || inRight) overlaps.push(`thumb-zone intrusion: ${label(el)} ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`);
      }
      // touch clusters must not collide with HUD clusters
      const touch = [...stage.querySelectorAll('.touch-steer, .touch-aux, .touch-pedals')].filter(isVisible);
      for (const t of touch) {
        const a = t.getBoundingClientRect();
        for (const [sel, els] of groups) {
          if (!['.hud-tl', '.hud-tr', '.hud-tc', '.hud-br', '.hud-bc'].includes(sel)) continue;
          const b = els[0].getBoundingClientRect();
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 1 && oy > 1) overlaps.push(`${label(t)} overlaps ${sel} by ${Math.round(ox)}x${Math.round(oy)}`);
        }
      }
    }
    return {
      layout, u: getComputedStyle(document.documentElement).getPropertyValue('--u').trim(),
      smallText: [...new Set(smallText)].slice(0, 12),
      outOfView: [...new Set(outOfView)].slice(0, 12),
      tinyTargets: [...new Set(tinyTargets)].slice(0, 16),
      clipped: [...new Set(clipped)].slice(0, 12),
      overlaps: [...new Set(overlaps)].slice(0, 12)
    };
  });
  const issues = res.smallText.length + res.outOfView.length + res.tinyTargets.length + res.clipped.length + res.overlaps.length;
  audit.push({ name, screen, viewport: vp.name, ...res, issues, bytes: statSync(file).size });
  console.log(`${issues ? 'WARN' : 'ok  '} ${name.padEnd(30)} u=${res.u.padEnd(6)} ${res.layout.padEnd(7)} small=${res.smallText.length} out=${res.outOfView.length} tiny=${res.tinyTargets.length} clip=${res.clipped.length} ovl=${res.overlaps.length}`);
  if (args.verbose && issues) {
    for (const k of ['smallText', 'outOfView', 'tinyTargets', 'clipped', 'overlaps']) for (const m of res[k]) console.log(`       ${k}: ${m}`);
  }
}
await browser.close();

if (!only) {
  writeFileSync(join(here, 'audit.json'), JSON.stringify({
    renderedAt: new Date().toISOString(),
    worstCaseBackgrounds: { panel: P, panelStrong: PS, accentSoft, accentTint, selectedRow, dangerTint, warnTint, gainTint, whiteTint, modalWarn, toastDanger },
    contrast: contrastReport,
    consoleErrors,
    results: audit
  }, null, 2));
}

console.log('\nContrast (worst case: panels over pure white = ' + P + '):');
let fails = 0;
for (const [k, v] of Object.entries(contrastReport)) {
  const pass = v >= 4.5;
  if (!pass) fails++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${k.padEnd(34)} ${v}:1`);
}
console.log(fails ? `\n${fails} contrast FAILURES` : '\nAll contrast pairs ≥ 4.5:1');
if (consoleErrors.length) console.log('\nConsole errors:\n  ' + [...new Set(consoleErrors)].join('\n  '));
const totalIssues = audit.reduce((s, a) => s + a.issues, 0);
console.log(`\nJobs: ${audit.length} · jobs with issues: ${audit.filter((a) => a.issues).length} · total issues: ${totalIssues}`);
console.log('Total bytes:', audit.reduce((s, a) => s + a.bytes, 0));
