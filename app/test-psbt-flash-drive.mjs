/**
 * test-psbt-flash-drive.mjs — the PSBT Signer and a second flash drive
 * (SIGNING_DRIVE_DESIGN.md), in the BUILT app.
 *
 * The OS side (safekeep-flash-drive.py) is tested in
 * usbbootdrive/tests/test-flash-drive.py; here SafeKeepOS's flash drive
 * calls are stood in for, and the screens are checked:
 *
 *   1. No flash drive: a one-line hint, nothing else.
 *   2. A drive: "Transactions on the flash drive", each file's name, size
 *      and date; names can't inject markup; "another drive" note.
 *   3. Picking a file loads it like a scanned PSBT ('flash'); a Base64
 *      .txn is decoded; an unreadable file is refused.
 *   4. Signed screen: "Save to the flash drive" whenever a drive is in,
 *      whatever way the PSBT came; named after the file it came from, or
 *      transaction-signed.psbt; the result says when to unplug; a failure
 *      says the transaction is still signed.
 *   5. Mixing directions: the QR code is still there with a drive in.
 *   6. It works in a Temporary Session too.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-flash-drive.mjs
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
await page.waitForFunction(() => typeof window.psbtFlashRefresh === 'function' && window.SafeKeepOS, null, { timeout: 30000 });

// Stand-ins for the OS: the drive's state, reads and saves; and a record of
// what the signer was asked to load.
await page.evaluate(() => {
    window.__flash = { state: { present: false }, read: null, save: { ok: true, name: 'x-signed.psbt', ejected: true }, saves: [], ingested: [] };
    window.SafeKeepOS.getFlashDrive = async () => window.__flash.state;
    window.SafeKeepOS.readFromFlashDrive = async (name) => window.__flash.read(name);
    window.SafeKeepOS.saveToFlashDrive = async (name, bytes) => { window.__flash.saves.push({ name, bytes: Array.from(bytes) }); return window.__flash.save; };
    window._psbtIngestComplete = async (bytes, filename, via) => { window.__flash.ingested.push({ bytes: Array.from(bytes), filename, via }); _psbtIngestVia = via; _psbtLoadedFilename = filename; };
    showState('state-psbt-signer');
});
const flashIn = () => page.evaluate(async () => { await psbtFlashRefresh(); const el = document.getElementById('psbt-flash-in'); return { shown: el.style.display !== 'none', text: el.textContent.replace(/\s+/g, ' ').trim(), html: el.innerHTML, buttons: el.querySelectorAll('button').length }; });

console.log('1. No flash drive');
let r = await flashIn();
ck('a one-line hint to plug one in', r.shown && /Or plug in a flash drive/.test(r.text) && r.buttons === 0, r.text);

await page.evaluate(() => { window.__flash.state = { present: false, unusable: 'apfs' }; });
r = await flashIn();
ck('a drive SafeKeep can\'t read: says it\'s APFS and how to format it', /formatted as APFS/.test(r.text) && /ExFAT and MS-DOS \(FAT\)/.test(r.text) && /Disk Utility/.test(r.text), r.text);

console.log('2. A flash drive with transactions');
await page.evaluate(() => { window.__flash.state = { present: true, label: 'MYDRIVE', fs: 'exfat', others: 1, files: [
    { name: 'send-to-mom.psbt', size: 1840, mtime: 1764600000 },
    { name: '<img src=x onerror=alert(1)>.psbt', size: 900, mtime: 1764500000 }] }; });
r = await flashIn();
ck('"Transactions on the flash drive", with the drive\'s name', /Transactions on the flash drive \(MYDRIVE\)/.test(r.text), r.text);
ck('one button per file, with name and size', r.buttons === 2 && /send-to-mom\.psbt/.test(r.text) && /2 KB/.test(r.text), r.text);
ck('file names can\'t inject markup', !/<img/.test(r.html) && /&lt;img/.test(r.html));
ck('another drive plugged in: one at a time', /SafeKeep uses one at a time/.test(r.text));
await page.evaluate(() => { window.__flash.state = { present: true, label: '', fs: 'vfat', others: 0, files: [] }; });
r = await flashIn();
ck('no transactions on it: says where to save one', /No transactions at the top of this flash drive/.test(r.text), r.text);

console.log('3. Picking a file');
const PSBT = [0x70, 0x73, 0x62, 0x74, 0xff, 1, 2, 3, 4, 5];
r = await page.evaluate(async (PSBT) => {
    window.__flash.state = { present: true, label: 'MYDRIVE', fs: 'exfat', others: 0, files: [{ name: 'send-to-mom.psbt', size: 10, mtime: 1764600000 }, { name: 'cc.txn', size: 20, mtime: 1764600000 }, { name: 'bad.txt', size: 5, mtime: 1764600000 }] };
    await psbtFlashRefresh();
    window.__flash.read = async (name) => name === 'send-to-mom.psbt' ? { ok: true, name, bytes: new Uint8Array(PSBT) }
        : name === 'cc.txn' ? { ok: true, name, bytes: new TextEncoder().encode(btoa(String.fromCharCode(...PSBT)) + '\n') }
        : { ok: true, name, bytes: new TextEncoder().encode('hello') };
    await psbtOpenFromFlash(0);
    await psbtOpenFromFlash(1);
    await psbtOpenFromFlash(2);
    return { ingested: window.__flash.ingested, status: document.getElementById('psbt-status') ? document.getElementById('psbt-status').textContent : '' };
}, PSBT);
ck('a .psbt file is loaded as it is, marked as from the flash drive', r.ingested[0] && JSON.stringify(r.ingested[0].bytes) === JSON.stringify(PSBT) && r.ingested[0].via === 'flash' && r.ingested[0].filename === 'send-to-mom.psbt', JSON.stringify(r.ingested[0]));
ck('a Base64 .txn is decoded to the same transaction', r.ingested[1] && JSON.stringify(r.ingested[1].bytes) === JSON.stringify(PSBT), JSON.stringify(r.ingested[1]));
ck('a file that isn\'t a transaction is refused', r.ingested.length === 2, r.ingested.length);

console.log('4. Saving the signed transaction');
const out = (setup) => page.evaluate(async (setup) => {
    _psbtSignedBytes = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 9, 9]);
    _psbtIngestVia = setup.via; _psbtLoadedFilename = setup.file || 'scanned-psbt.psbt';
    window.__flash.state = setup.present ? { present: true, label: 'MYDRIVE', fs: 'exfat', others: 0, files: [] } : { present: false };
    window.__flash.save = setup.save || { ok: true, name: 'x', ejected: true };
    _psbtFlashSaved = null; _psbtFlashOutStatus('', '');
    document.getElementById('psbt-phase-export').style.display = 'block';
    await psbtFlashRefresh();
    const box = document.getElementById('psbt-flash-out');
    const res = { shown: box.style.display !== 'none', hint: document.getElementById('psbt-flash-out-hint').textContent };
    if (setup.click) {
        window.__flash.saves = [];
        await psbtSaveToFlash();
        res.status = document.getElementById('psbt-flash-out-status').textContent;
        res.saves = window.__flash.saves;
    }
    return res;
}, setup);
r = await out({ via: 'ur', present: false });
ck('no drive: no save button', !r.shown);
r = await out({ via: 'ur', present: true });
ck('came by QR code, drive in: offered, as transaction-signed.psbt', r.shown && /Saves transaction-signed\.psbt on the flash drive, then ejects it/.test(r.hint), r.hint);
r = await out({ via: 'flash', file: 'send-to-mom.psbt', present: true });
ck('came on the flash drive: named after its file', /Saves send-to-mom-signed\.psbt/.test(r.hint), r.hint);
r = await out({ via: 'flash', file: 'send-to-mom.psbt', present: true, click: true, save: { ok: true, name: 'send-to-mom-signed.psbt', ejected: true } });
ck('the signed bytes and the original name are sent to the OS', r.saves.length === 1 && r.saves[0].name === 'send-to-mom.psbt' && r.saves[0].bytes.length === 7, JSON.stringify(r.saves));
ck('saved: says the name and that it can be unplugged', /Saved as send-to-mom-signed\.psbt\. You can unplug the flash drive\./.test(r.status), r.status);
r = await out({ via: 'qr', present: true, click: true, save: { ok: false, error: 'Saving didn’t finish (I/O error).' } });
ck('a failed save says the transaction is still signed', /still signed here: save again, or use the QR code/.test(r.status), r.status);

console.log('5. Mixing directions');
r = await page.evaluate(async () => {
    localStorage.setItem('safekeepPsbtWallet', 'sparrow');
    _psbtIngestVia = 'flash'; _psbtQrFormatUserChosen = false; _psbtApplyAutoQrFormat();
    return { fmt: _psbtQrFormat, qrCard: !!document.getElementById('psbt-qr-canvas'), flashOut: document.getElementById('psbt-flash-out').style.display !== 'none' };
});
ck('came on the flash drive: the QR code for the wallet is still offered, next to the save button', r.fmt === 'ur' && r.qrCard && r.flashOut, JSON.stringify(r));

console.log('6. A Temporary Session');
const temp = await browser.newPage({ viewport: { width: 1440, height: 900 } });
temp.on('pageerror', (e) => pageErrors.push(e.message));
await temp.goto(app.href + '#ephemeral=true');
await temp.waitForFunction(() => typeof window.psbtFlashRefresh === 'function' && window.SafeKeepOS, null, { timeout: 30000 });
r = await temp.evaluate(async () => {
    window.SafeKeepOS.getFlashDrive = async () => ({ present: true, label: 'SNEAKER', fs: 'exfat', others: 0, files: [{ name: 'tx.psbt', size: 900, mtime: 1764600000 }] });
    showState('state-psbt-signer');
    await psbtFlashRefresh();
    const el = document.getElementById('psbt-flash-in');
    return { shown: el.style.display !== 'none', text: el.textContent.replace(/\s+/g, ' ').trim() };
});
ck('the flash drive works in a Temporary Session too', r.shown && /Transactions on the flash drive \(SNEAKER\)/.test(r.text) && /tx\.psbt/.test(r.text), r.text);
await temp.close();

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-psbt-flash-drive: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
