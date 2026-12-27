/**
 * test-camera-off.mjs — the camera goes off when you leave, in the BUILT app.
 *
 * Every camera scanner is turned on (Chromium's fake camera), then left
 * without pressing Cancel:
 *   1. by going to the Dashboard (the sidebar link calls showState),
 *   2. by its panel being hidden, as when switching tabs inside a tool,
 *   3. while the camera is still opening,
 *   4. by locking.
 * Each time no camera may stay on, and the tool's camera panel is closed.
 * Also: the scanner can be started again, a steady scan isn't cut off, and
 * every SKScanner.create() in boot.html is covered here.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-camera-off.mjs
 */
import { existsSync, readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); if (!cond || process.env.V) console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

// [name, screen, start, the element SKScanner draws in, set-up]
const SCANNERS = [
    ['Sign a Transaction', 'state-psbt-signer', 'psbtStartCameraScan()', 'psbt-camera-reader'],
    ['Sign: QR wallet reply', 'state-psbt-signer', 'psbtStartCameraScan(true)', 'psbt-camera-reader'],
    ['Sign: seed', 'state-psbt-signer', 'psbtStartSeedScan()', 'psbt-seed-camera-reader'],
    ['Sign: compare address', 'state-psbt-signer', 'psbtCompareScan(0)', 'psbt-compare-reader-0',
        `document.getElementById('state-psbt-signer').insertAdjacentHTML('beforeend', '<div class="psbt-compare__reader" id="psbt-compare-reader-0" style="display:none"></div>')`],
    ['Verify backup', 'state-backup', 'backupVerifyScan()', 'backup-verify-qr-reader'],
    ['Restore seed', 'state-welcome', 'rst_scanQR()', 'rst-qr-reader'],
    ['Recover from XOR shares', 'state-welcome', 'xrr_scanQR(0)', 'xrr-qr-reader-0', 'xrr_reset()'],
    ['Lock screen: password', null, 'vaultUnlockScanQR()', 'vault-unlock-qr-reader'],
    ['Lock screen: temporary seed', null, 'vtmp_scanQR()', 'vtmp-qr-reader'],
    ['Seed Storage', 'state-dashboard', 'ssSettingsScan()', 'settings-seed-qr-reader'],
    ['Seed to Coldcard', 'state-dashboard', 'ccsd_startScan()', 'ccsd-qr-reader'],
    ['Descriptor: seed', 'state-descriptor', 'desc_scanSeedQR()', 'desc-input-qr-reader'],
    ['Descriptor: cosigner', 'state-descriptor', 'desc_scanCosignerQR(2)', 'desc-ms-qr-reader-2', 'desc_setMode("multi")'],
    ['Descriptor: receive check', 'state-descriptor', 'desc_recvScan()', 'desc-recv-qr-reader'],
    ['Descriptor: import', 'state-descriptor', 'descv_scanQR()', 'descv-qr-reader'],
    ['Descriptor: wallet backup', 'state-descriptor', 'dbk_scan()', 'dbk-qr-reader'],
    ['SeedQR: import', 'state-seedqr', 'sqr_startImportScan()', 'sqr-import-reader'],
    ['SeedQR: verify', 'state-seedqr', 'sqr_startVerify()', 'sqr-verify-reader', 'sqr_state.currentEntropyBytes = new Uint8Array(16)'],
    ['QR Transfer', 'state-transfer', 'xfr_startReceive()', 'xfr-recv-reader'],
    ['Backup password', 'state-reliquary', 'rlq_scanPassword("backup")', 'rlq-pw-qr-reader-backup'],
    ['Restore by QR loop', 'state-reliquary', 'rlq_courierStart()', 'rlq-courier-reader'],
    ['Wallet record', 'state-designer', 'wrec_scanQR()', 'wrec-qr-reader'],
    ['Coldcard backup', 'state-welcome', 'ccb_courierStart()', 'ccb-courier-reader'],
    ['Seed Vault', 'state-armory', 'sv_startScan()', 'sv-qr-reader'],
    ['2FA', 'state-2fa', 'tfa_startScan()', 'tfa-camera-reader'],
];
// The share checks scan through share-flow.js; these two stand for its readers.
const SHARES = [['Seed XOR share', '_xorScanShare', 'state-seedxor'], ['Shamir share', '_s39ScanShare', 'state-slip39']];

console.log('1. Every scanner has a stop function to call when it is left');
const SRC = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
const creates = SRC.split('\n').filter((l) => /SKScanner\.create\(/.test(l) && !/^\s*\/\//.test(l)).map((l) => l.trim());
ck('scanners found', creates.length === 25, String(creates.length));
for (const l of creates) ck(l.slice(0, 90), /SKScanner\.create\([^,]+, (function\(\) \{.+\}|\w+)\);$/.test(l));

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
try {
    // Several pages at once, each taking its share of the scanners.
    const jobs = SCANNERS.concat(SHARES.map(([name, fn, screen]) => [name, screen,
        `(window.__stop = ${fn}(document.getElementById('t-reader'), function () {}, function (e) { throw e; }), 0)`, 't-reader',
        `document.getElementById('${screen}').insertAdjacentHTML('beforeend', '<div id="t-reader"></div>')`]));
    const open = async () => {
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
        page.on('dialog', (d) => d.accept());
        await page.addInitScript(() => {
            window.__streams = []; window.__delay = 0;
            const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async (c) => {
                if (window.__delay) await new Promise((r) => setTimeout(r, window.__delay));
                const s = await real(c); window.__streams.push(s); return s;
            };
            window.__live = () => window.__streams.filter((s) => s.getTracks().some((t) => t.readyState === 'live')).length;
            window.__shown = (id) => { const e = document.getElementById(id); return !!(e && e.getClientRects().length); };
            // Show everything around the reader, as the tool would have by then.
            window.__reveal = (id) => { for (let e = document.getElementById(id); e && e !== document.body; e = e.parentElement) {
                e.hidden = false; if (e.tagName === 'DETAILS') e.open = true;
                if (getComputedStyle(e).display === 'none') e.style.display = 'block'; } };
        });
        await page.goto(app.href);
        await page.waitForFunction(() => window.jsQR && window.BtcMath && typeof SKScanner !== 'undefined');
        return page;
    };
    const off = (page) => page.waitForFunction(() => window.__live() === 0, null, { timeout: 2000, polling: 50 }).then(() => true, () => false);

    async function check(page, [name, screen, start, reader, setup]) {
        const begin = async (delay) => {
            await page.evaluate(([scr, su, id]) => { if (scr) showState(scr); document.getElementById('t-reader')?.remove(); document.getElementById('psbt-compare-reader-0')?.remove(); if (su) (0, eval)(su); window.__delay = 0; window.__reveal(id); }, [screen, setup, reader]);
            await page.evaluate(([st, d]) => { window.__delay = d; window.__n = window.__streams.length; window.__started = Promise.resolve((0, eval)(st)).catch(() => {}); }, [start, delay]);
            await page.evaluate((id) => window.__reveal(id), reader);
        };
        const on = async () => { const ok = await page.waitForFunction((id) => window.__live() === 1 && document.querySelector('#' + id + ' video')?.videoWidth > 0, reader, { timeout: 5000, polling: 50 }).then(() => true, () => false); return ok; };

        await begin(0);
        ck(`${name}: the camera is on`, await on(), String(await page.evaluate(() => window.__live())));
        await page.waitForTimeout(300);
        ck(`${name}: and stays on while in use`, await page.evaluate(() => window.__live()) === 1);
        await page.evaluate(() => showState('state-dashboard'));
        ck(`${name}: off after going to the Dashboard`, await off(page));
        ck(`${name}: no picture left behind`, await page.evaluate((id) => !document.querySelector('#' + id + ' video'), reader));

        await begin(0);
        ck(`${name}: on again`, await on());
        if (reader !== 't-reader') {
            await page.evaluate((id) => { const p = document.getElementById(id).parentElement; p.style.display = 'none'; }, reader);
        } else await page.evaluate(() => { document.getElementById('t-reader').style.display = 'none'; });
        ck(`${name}: off when its panel is hidden`, await off(page));

        await begin(400);
        await page.waitForTimeout(80);
        await page.evaluate(() => showState('state-dashboard'));
        await page.waitForFunction(() => window.__streams.length > window.__n, null, { timeout: 5000 }).catch(() => {});
        ck(`${name}: left while opening, off`, await page.evaluate(() => window.__streams.length > window.__n) && await off(page));

        await begin(0);
        await on();
        await page.evaluate(() => { SKScanner.stopAll(); });
        ck(`${name}: off when everything is told to stop (lock)`, await off(page));
    }
    const queue = jobs.slice();
    await Promise.all([1, 2, 3, 4].map(async () => { const page = await open(); for (let j; (j = queue.shift());) { try { await check(page, j); } catch (e) { ck(`${j[0]}: ran`, false, e.message.split('\n')[0]); } } await page.close(); }));

    console.log('2. The reported case, with real clicks');
    const page = await open();
    await page.evaluate(() => showState('state-psbt-signer'));
    await page.click('.psbt-ingest-btn >> text=Scan Unsigned PSBT');
    await page.waitForFunction(() => window.__live() === 1);
    ck('camera panel open', await page.evaluate(() => window.__shown('psbt-camera-wrap')));
    await page.evaluate(() => { window._sidebarHasSeed = () => true; });
    await page.locator('[onclick*="sidebar_goHome"]').first().evaluate((e) => e.click());
    ck('the sidebar link went to the Dashboard', await page.evaluate(() => !document.body.classList.contains('tool-active') && window.__shown('state-dashboard')));
    ck('camera off on the Dashboard', await off(page));
    await page.evaluate(() => showState('state-psbt-signer'));
    ck('back in Sign a Transaction: panel closed, camera still off', await page.evaluate(() => !window.__shown('psbt-camera-wrap') && window.__live() === 0));
    await page.click('.psbt-ingest-btn >> text=Scan Unsigned PSBT');
    ck('and scanning starts again', await page.waitForFunction(() => window.__live() === 1, null, { timeout: 5000 }).then(() => true, () => false));
    await page.evaluate(() => vaultLock(true));
    ck('locking turns it off', await off(page));
} finally { await browser.close(); }

console.log(`\nCAMERA OFF: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
