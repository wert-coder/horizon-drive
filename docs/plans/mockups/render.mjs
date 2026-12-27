import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });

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
      for (const c of candidates) if (existsSync(c)) return c;
    }
  }
  return bundled;
}

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 1500, height: 960 }, deviceScaleFactor: 1 });
await page.goto('file://' + join(here, 'index.html'), { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
const ids = await page.$$eval('section.art', (els) => els.map((e) => e.id));
for (const id of ids) {
  const loc = page.locator('#' + id);
  const name = id.replace(/^art-/, '');
  await loc.scrollIntoViewIfNeeded();
  await loc.screenshot({ path: join(outDir, name + '.png') });
  console.log('rendered', name);
}
await browser.close();
