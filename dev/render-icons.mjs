// Renders the SVG logo to PNG app icons (PWA / apple-touch-icon / Tauri source icon).
// Usage: node dev/render-icons.mjs   (uses the locally installed Chrome via playwright-core)
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const svg = fs.readFileSync('apps/web/public/favicon.svg', 'utf8');
const exe = process.env.CHROMIUM_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage();
for (const size of [1024, 512, 192]) {
  await page.setViewportSize({ width: size, height: size });
  // Full-bleed square for app stores (the OS applies its own corner mask).
  const fullBleed = svg.replace('rx="14"', 'rx="0"');
  await page.setContent(`<html><body style="margin:0;background:transparent">${size === 1024 ? fullBleed : svg}</body></html>`);
  await page.locator('svg').evaluate((el, s) => {
    el.setAttribute('width', String(s));
    el.setAttribute('height', String(s));
  }, size);
  await page.locator('svg').screenshot({ path: `apps/web/public/icon-${size}.png`, omitBackground: true });
  console.log(`icon-${size}.png`);
}
await browser.close();
