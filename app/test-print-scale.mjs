/**
 * test-print-scale.mjs — printouts fit the paper at every Display Scaling
 * setting, in the BUILT app.
 *
 * Display Scaling (Device Options) zooms <body>, and the screen layout
 * pins .boot-content to the window (width: 100vw). Printing kept both, so
 * at 125% the Seed Management backup sheet ran off the right edge of the
 * page and its QR code was cut off. While a printing-* class is on <body>,
 * the print rules now reset the zoom and the window-sized layout.
 *
 * Reported on the Seed Management sheet and the BIP-85 child seed sheet;
 * every printing-* class shares the rules, so all are checked for the zoom.
 *
 * For each scale (50%, 100%, 125%), with the page laid out at Letter width
 * in print mode, the Seed Management sheet, its QR code and its footer must
 * lie inside the page, and the "Seed Management" heading must not print.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-print-scale.mjs
 */
import { existsSync } from 'node:fs';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => window.BtcMath && window.SeedSession && typeof arm_print === 'function' && typeof skui_setUiScale === 'function', null, { timeout: 60000 });

// Build the sheet the way Print does, without opening the print dialog.
await page.evaluate(async () => {
    window.SeedSession.set({ mnemonic: 'legal winner thank year wave sausage worth useful legal winner thank yellow', fingerprint: '', wordCount: 12 });
    showState('state-armory');
    await new Promise((r) => setTimeout(r, 1200));
    try { await arm_deriveWallet(); } catch (_) {}
    await new Promise((r) => setTimeout(r, 1200));
    await _armBuildPrintDoc('B8688DF1');
});
const PAGE_W = 816;   // US Letter at 96 px per inch; A4 (794) is checked too
for (const scale of [0.5, 1, 1.25]) {
    for (const width of [PAGE_W, 794]) {
        await page.emulateMedia({ media: 'screen' });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate((s) => { skui_setUiScale(s); document.body.classList.add('printing-armory'); }, scale);
        await page.emulateMedia({ media: 'print' });
        await page.setViewportSize({ width, height: 1056 });
        await page.waitForTimeout(150);
        const r = await page.evaluate(() => {
            const box = (id) => { const el = document.getElementById(id); const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, w: b.width }; };
            const hero = document.querySelector('#state-armory > .tool-hero');
            return { zoom: getComputedStyle(document.body).zoom, doc: box('arm-print-doc'), qr: box('arm-pd-qr-frame'),
                     footer: box('arm-pd-date'), hero: hero ? getComputedStyle(hero).display : 'none', scrollW: document.documentElement.scrollWidth };
        });
        const inside = (b) => b.w > 0 && b.left >= 0 && b.right <= width + 0.5;
        ck(`${Math.round(scale * 100)}% scale, ${width}px page: the sheet, its QR code and its footer fit the page`,
            inside(r.doc) && inside(r.qr) && inside(r.footer) && r.scrollW <= width + 1, JSON.stringify(r));
        ck(`${Math.round(scale * 100)}% scale, ${width}px page: no zoom while printing; no "Seed Management" heading`, String(r.zoom) === '1' && r.hero === 'none', JSON.stringify(r));
        await page.evaluate(() => document.body.classList.remove('printing-armory'));
    }
}
// Every printout shares the same wrapper rules: none may keep the zoom.
for (const cls of ['printing-armory', 'printing-bip85', 'printing-descriptor', 'printing-dbackup', 'printing-seedqr', 'printing-passphrase', 'printing-wrec', 'printing-twofa']) {
    await page.emulateMedia({ media: 'screen' });
    const z = await page.evaluate((c) => { skui_setUiScale(1.25); document.body.classList.add(c); return 1; }, cls);
    await page.emulateMedia({ media: 'print' });
    const r = await page.evaluate((c) => { const o = { zoom: getComputedStyle(document.body).zoom, w: getComputedStyle(document.querySelector('.boot-content')).maxWidth }; document.body.classList.remove(c); return o; }, cls);
    ck(`${cls} at 125%: printed without the zoom or the window-sized layout`, String(r.zoom) === '1' && r.w === 'none', JSON.stringify(r));
}
await page.emulateMedia({ media: 'screen' });
const back = await page.evaluate(() => { skui_setUiScale(1.25); return getComputedStyle(document.body).zoom; });
ck('on screen, Display Scaling still applies (125%)', String(back) === '1.25', back);
ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\nPRINT SCALE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
