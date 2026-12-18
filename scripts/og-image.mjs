// Share-card generator: captures a clean 1200×630 title shot for Open Graph /
// Twitter link previews. The title actions, control legend and footer are
// hidden so the card reads as key art rather than a menu screenshot.
//
// Usage:
//   npm run preview            # serve dist on http://127.0.0.1:4173
//   node scripts/og-image.mjs [url] [out]
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const out = process.argv[3] ?? 'public/og.jpg';

function findChromium() {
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

mkdirSync(dirname(out), { recursive: true });
const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  args: [
    '--use-angle=metal',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
  ],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__HD__?.snapshot().mode === 'title', null, {
  timeout: 20000,
});
await page.addStyleTag({
  content: `
    .hd-actions, .hd-legend, .hd-title-meta, .hd-title-footer { display: none !important; }
  `,
});
// Let the boot overlay clear and the title reveal finish, then catch the
// orbit camera on a clean three-quarter view.
await page.waitForTimeout(3400);
await page.screenshot({ path: out, type: 'jpeg', quality: 90 });
await browser.close();
console.log(`wrote ${out}`);
