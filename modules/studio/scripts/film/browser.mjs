// Opens the game on a phone-sized page, with any localStorage the shot needs already in place.
import { chromium } from 'playwright-core';

// Full size at scale 1: the screencast films CSS pixels, so a scaled-down page films small.
export const PHONE = { width: 1080, height: 1920, scale: 1 };

export async function openGame({ url, storage = {}, headless = true }) {
  const browser = await chromium.launch({ channel: 'chrome', headless, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({
    viewport: { width: PHONE.width, height: PHONE.height },
    deviceScaleFactor: PHONE.scale,
    hasTouch: true,
  });
  await context.addInitScript((items) => {
    if (!sessionStorage.getItem('promo-seeded')) {
      for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
      sessionStorage.setItem('promo-seeded', '1');
    }
  }, storage);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(url);
  return { browser, page };
}
