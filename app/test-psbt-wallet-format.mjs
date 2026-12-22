/**
 * test-psbt-wallet-format.mjs — PSBT Signer: "Which wallet will you scan
 * this with?" picks the QR format that wallet reads. In the BUILT app.
 *
 * What each wallet reads, from its own code (Dec 2026):
 *   Sparrow, Specter Desktop, BlueWallet, Nunchuk: animated UR
 *     (ur:crypto-psbt) at any size;
 *   Electrum: one static QR only (a finalized transaction's hex, or a PSBT).
 *
 *   1. With no wallet chosen, the format follows how the PSBT arrived:
 *      UR, BBQr or a file → UR; one small static QR → one static QR back;
 *      a Courier file → a Courier file.
 *   2. Sparrow, Specter, BlueWallet, Nunchuk → UR, whatever the size.
 *   3. Electrum → one QR: the transaction's hex, else the PSBT in Base64;
 *      too large for one QR → a file, and the steps say why.
 *   4. The choice is remembered (Device Options' saved settings) and shown.
 *   5. A format picked in the Format list stays until a wallet is picked.
 *   6. The hex formats never split into "p1of3" parts (Nunchuk and
 *      Electrum can't read them).
 *   7. The saved-settings key is allowed in all three places.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-wallet-format.mjs
 */
import { existsSync, readFileSync } from 'node:fs';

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
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.psbtSetWallet === 'function' && typeof window._psbtApplyAutoQrFormat === 'function', null, { timeout: 30000 });

// Set up a signed PSBT of `bytes` bytes that arrived `via`, with or without
// a finalized transaction; then let the format be chosen.
const fmt = (o) => page.evaluate((o) => {
    if (o.clearWallet) localStorage.removeItem('safekeepPsbtWallet');
    _psbtSignedBytes = new Uint8Array(o.bytes).fill(7);
    _psbtRawTxHex = o.rawHex ? 'ab'.repeat(o.rawHex) : null;
    _psbtIngestVia = o.via || '';
    _psbtQrFormatUserChosen = false;
    if (o.wallet) psbtSetWallet(o.wallet); else _psbtApplyAutoQrFormat();
    return {
        fmt: _psbtQrFormat,
        select: document.getElementById('psbt-qr-format').value,
        steps: document.getElementById('psbt-wallet-steps').textContent,
        checked: [...document.querySelectorAll('.psbt-wallet-btn[aria-checked="true"]')].map((b) => b.getAttribute('data-wallet')),
        saved: localStorage.getItem('safekeepPsbtWallet'),
    };
}, o);

console.log('1. No wallet chosen: answer the way the PSBT came');
let r = await fmt({ clearWallet: true, bytes: 800, via: 'ur' });
ck('arrived as UR → UR', r.fmt === 'ur' && r.select === 'ur', r.fmt);
ck('nothing selected yet, and a line asking to pick it once', r.checked.length === 0 && /Pick it once/.test(r.steps), r.steps);
ck('arrived as BBQr → UR (every wallet that shows BBQr reads UR)', (await fmt({ bytes: 800, via: 'bbqr' })).fmt === 'ur');
ck('arrived as a file → UR', (await fmt({ bytes: 800, via: 'file' })).fmt === 'ur');
ck('arrived as one small static QR → one static QR back', (await fmt({ bytes: 800, via: 'qr' })).fmt === 'standard');
ck('arrived as one static QR but now too large for one → UR', (await fmt({ bytes: 2000, via: 'qr' })).fmt === 'ur');
ck('arrived as a Courier file → a Courier file', (await fmt({ bytes: 800, via: 'courier' })).fmt === 'courier-file');

console.log('2. Sparrow, Specter, BlueWallet, Nunchuk, QR hardware wallets → UR at any size');
for (const w of ['sparrow', 'specter', 'bluewallet', 'nunchuk', 'hardware']) {
    const small = await fmt({ wallet: w, bytes: 600, via: 'qr' });
    const big = await fmt({ wallet: w, bytes: 5000, via: 'courier' });
    ck(`${w}: UR (small, and large)`, small.fmt === 'ur' && big.fmt === 'ur' && small.select === 'ur', small.fmt + '/' + big.fmt);
}
r = await fmt({ wallet: 'sparrow', bytes: 900, via: 'ur' });
ck('Sparrow\'s steps say where to scan', /Scan QR/.test(r.steps) && /Signatures/.test(r.steps), r.steps);

console.log('3. Electrum → one QR, or a file');
r = await fmt({ wallet: 'electrum', bytes: 700, rawHex: 400, via: 'qr' });
ck('fully signed and small: the transaction\'s hex', r.fmt === 'electrum-hex', r.fmt);
r = await fmt({ wallet: 'electrum', bytes: 700, via: 'qr' });
ck('not finalized, small: the PSBT in one Base64 QR', r.fmt === 'standard', r.fmt);
r = await fmt({ wallet: 'electrum', bytes: 4000, rawHex: 3000, via: 'ur' });
ck('too large for one QR: a file, and the steps say why', r.fmt === 'courier-file' && /too large for one QR code/.test(r.steps) && /Load transaction/.test(r.steps), r.fmt + ' | ' + r.steps);

console.log('4. Remembered and shown');
r = await fmt({ wallet: 'nunchuk', bytes: 800, via: 'qr' });
ck('saved for Device Options\' settings, and the button shows as chosen', r.saved === 'nunchuk' && r.checked.length === 1 && r.checked[0] === 'nunchuk');
r = await fmt({ bytes: 800, via: 'qr' });
ck('the next transaction uses it without asking', r.fmt === 'ur' && r.checked[0] === 'nunchuk', JSON.stringify(r));

console.log('5. A format picked by hand stays until a wallet is picked');
const manual = await page.evaluate(() => {
    psbtQrFormatChange('standard');
    _psbtApplyAutoQrFormat();
    const kept = _psbtQrFormat;
    psbtSetWallet('sparrow');
    return { kept, after: _psbtQrFormat };
});
ck('kept, then back to the wallet\'s format', manual.kept === 'standard' && manual.after === 'ur', JSON.stringify(manual));

console.log('6. Hex formats: one QR only');
const hex = await page.evaluate(async () => {
    const out = {};
    _psbtSignedBytes = new Uint8Array(2000).fill(9);
    _psbtRawTxHex = 'cd'.repeat(2000);
    for (const f of ['nunchuk-hex', 'electrum-hex']) {
        psbtQrFormatChange(f);
        await new Promise((r) => setTimeout(r, 200));
        out[f] = { counter: document.getElementById('psbt-qr-frame-counter').textContent, hint: document.getElementById('psbt-qr-hint').textContent };
    }
    _psbtSignedBytes = new Uint8Array(300).fill(9);
    _psbtRawTxHex = 'cd'.repeat(300);
    psbtQrFormatChange('nunchuk-hex');
    await new Promise((r) => setTimeout(r, 200));
    out.small = document.getElementById('psbt-qr-frame-counter').textContent;
    _psbtStopQrAnimation();
    return out;
});
ck('large Nunchuk hex: not split; points to UR', /too large for one QR code/.test(hex['nunchuk-hex'].counter) && /UR/.test(hex['nunchuk-hex'].hint), JSON.stringify(hex['nunchuk-hex']));
ck('large Electrum hex: not split; points to a file', /too large for one QR code/.test(hex['electrum-hex'].counter) && /File \(Courier\)/.test(hex['electrum-hex'].hint), JSON.stringify(hex['electrum-hex']));
ck('small hex: one static QR', /Static QR \(1 of 1\)/.test(hex.small), hex.small);

console.log('7. The saved-settings key is allowed everywhere it must be');
const html = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
const boot = readFileSync(new URL('../usbbootdrive/safekeep-boot.sh', import.meta.url), 'utf8');
ck('in the app\'s save list, its boot-time loader, and the OS\'s allowlist',
    /'safekeepPsbtWallet',?\s+\/\/ PSBT Signer/.test(html) && /_skbDsKeys = \[[^\]]*'safekeepPsbtWallet'[^\]]*\]/.test(html) && /ALLOWED = \([^)]*'safekeepPsbtWallet'[^)]*\)/.test(boot));

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-psbt-wallet-format: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
