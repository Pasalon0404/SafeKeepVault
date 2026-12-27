/**
 * test-demo-file.mjs — the downloadable demo file, SafeKeep-Demo-vX.YY.html.
 *
 * The same demo as the online page, built as one file to download, check
 * and open from disk (file://). This builds it (`npm run build:demo-file`)
 * and checks:
 *   1. The marker: window.SKV_DEMO = 'file' turns demo mode on only on
 *      file://; the online flag (true) never does on file://; any marker
 *      turns the flash drive path (isBootDrive) off.
 *   2. The release build refuses either marker (true or 'file').
 *   3. The file: one self-contained file, CSP with connect-src 'none', the
 *      marker and in-memory storage first in <head>.
 *   4. Opened from file:// with no network at all: demo mode on, not the
 *      flash drive path; the warning screen names the demo file; nothing
 *      tries file:// reads (vault, Transfer Drive daemon, signals).
 *   5. With no network, it signs a transaction with the test seed
 *      "legal winner … yellow", and the signature checks out.
 *   6. After the tab closes, nothing is left in localStorage or IndexedDB.
 *   7. Opened from a web address, it stops and says to open it from the
 *      computer (the <head> script, and boot-entry.js if a browser kept going).
 *
 * Needs a Chromium-family browser (CHROMIUM_BINARY). Firefox and Safari
 * aren't covered here.
 * Run:  node test-demo-file.mjs
 */
import { readApp } from './shared/assemble.mjs';
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WRONG_PLACE_GUARD } from './shared/demo-mode.js';
import * as btc from '@scure/btc-signer';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { isDemoActive, demoKind } from './shared/demo-mode.js';
import { DEMO_FLAG_RE } from './build-offline.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };
const read = (p) => readFileSync(new URL('./' + p, import.meta.url), 'utf8');
const REAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const VERSION = read('VERSION').trim();

console.log('1. The marker');
const win = (flag, protocol) => ({ SKV_DEMO: flag, location: { protocol } });
check('the demo file: \'file\' on file:// is on', isDemoActive(win('file', 'file:')) && demoKind(win('file', 'file:')) === 'file');
check('\'file\' served over http(s) is off', !isDemoActive(win('file', 'https:')) && !isDemoActive(win('file', 'http:')));
check('the online flag (true) on file:// is off', !isDemoActive(win(true, 'file:')));
check('the old online marker (true over https) turns nothing on', demoKind(win(true, 'https:')) === '');
check('no marker on file:// (the flash drive) is off', !isDemoActive(win(undefined, 'file:')));
const bootJs = read('shared/boot.js');
const fn = bootJs.slice(bootJs.indexOf('function isBootDrive()'), bootJs.indexOf('}', bootJs.indexOf('function isBootDrive()')) + 1);
const isBootDrive = new Function('window', fn + '\nreturn isBootDrive();');
check('isBootDrive: the flash drive (file://, no marker) is the boot drive', isBootDrive(win(undefined, 'file:')) === true);
check('isBootDrive: false with either marker', isBootDrive(win('file', 'file:')) === false && isBootDrive(win(true, 'file:')) === false);
const boot = readApp();
const fileChecks = boot.split('\n').filter((l) => /location\.protocol [!=]== 'file:'/.test(l));
const unguarded = fileChecks.filter((l) => !/SKV_DEMO/.test(l));
check('every file:// check in boot.html that means "the flash drive" also rules out a demo marker', unguarded.length === 0, unguarded.join('\n'));

console.log('2. The release build refuses either marker');
for (const [label, s] of [['the online flag', '<script>window.SKV_DEMO = true;</script>'], ['the demo file marker', "<script>window.SKV_DEMO = 'file';</script>"],
    ['no spaces', "window.SKV_DEMO='file'"], ['double quotes', 'window.SKV_DEMO = "file"']]) {
    check(`refused: ${label}`, DEMO_FLAG_RE.test(s));
}
check('allowed: reading it (===, ==) and other names', !DEMO_FLAG_RE.test("if (window.SKV_DEMO === 'file') {} if (window.SKV_DEMO == 1) {} window.SKV_DEMO_MEMORY_STORAGE = true;"));
const build = read('build-offline.mjs');
check('the release path runs that check and exits', /if \(DEMO_FLAG_RE\.test\(stripped\)\) \{[^}]*process\.exit\(1\)/.test(build));
if (existsSync(new URL('./dist/boot.html', import.meta.url))) check('the built release (dist/boot.html) carries no marker', !DEMO_FLAG_RE.test(read('dist/boot.html')));

console.log('3. The file');
execFileSync('node', ['build-offline.mjs', '--demo-file'], { cwd: new URL('.', import.meta.url), stdio: 'ignore' });
const NAME = `SafeKeep-Demo-v${VERSION}.html`;
const outDir = new URL('./dist-demo-file/', import.meta.url);
const files = readdirSync(outDir);
check(`one file, ${NAME} (plus the favicon)`, files.includes(NAME) && files.every((f) => [NAME, 'favicon.svg'].includes(f)), files.join(', '));
const html = readFileSync(new URL(NAME, outDir), 'utf8');
const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
check('CSP: connect-src \'none\', default-src \'none\', no remote sources', /connect-src 'none'/.test(csp) && /default-src 'none'/.test(csp) && !/https?:/.test(csp), csp);
check('no <script src> and no stylesheet links: nothing to fetch', !/<script[^>]+\bsrc=/i.test(html) && !/<link[^>]+rel=["']?stylesheet/i.test(html));
check('the marker (\'file\') and the memory storage come first in <head>', /<head>\s*<meta http-equiv="Content-Security-Policy"[^>]*>\s*<meta name="description"[^>]*>\s*<script>window\.SKV_DEMO = 'file';if\(location\.protocol!=="file:"\)\{[^\n]*?throw new Error\("SafeKeep demo file: open it from your computer, not from a web address\."\);\}\(function\(\)\{function wipe/.test(html));
check('it is not the online page: no `window.SKV_DEMO = true`', !/window\.SKV_DEMO\s*=\s*true/.test(html));
check('stamped as the demo file', new RegExp(`v${VERSION.replace('.', '\\.')} · build \\d+ · [0-9a-f]{7} · \\d{4}-\\d{2}-\\d{2}[^<]* · demo file`).test(html));

// Opened from a folder of its own, as from Downloads: copy it there.
const dir = mkdtempSync(join(tmpdir(), 'skv-demo-file-'));
writeFileSync(join(dir, NAME), html);
writeFileSync(join(dir, 'other.html'), '<!doctype html><title>other</title>');
const FILE_URL = pathToFileURL(join(dir, NAME)).href;
const OTHER_URL = pathToFileURL(join(dir, 'other.html')).href;

const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, offline: true });
const requests = [];
await context.route('**/*', (route) => { const u = route.request().url(); if (!u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:')) { requests.push(u); return route.abort(); } return route.continue(); });
const page = await context.newPage();
const pageErrors = [], fileReads = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('request', (r) => { const u = r.url(); if (u.startsWith('file://') && u !== FILE_URL && !u.endsWith('/favicon.svg')) fileReads.push(u); });

console.log('4. Opened from disk, with no network');
await page.goto(FILE_URL);
await page.waitForFunction(() => window.SKVDemo && window.SafeKeepOS && document.getElementById('skv-demo-gate'), null, { timeout: 60000 });
let r = await page.evaluate(() => ({ online: navigator.onLine, proto: location.protocol, active: window.SKVDemo.active, marker: window.SKV_DEMO,
    mem: window.SKV_DEMO_MEMORY_STORAGE === true, mock: !!(window.SafeKeepOS && window.SafeKeepOS.__devMock !== undefined ? true : window.SafeKeepOS) }));
check('no network, file://, demo mode on with the \'file\' marker', !r.online && r.proto === 'file:' && r.active === true && r.marker === 'file', JSON.stringify(r));
check('storage is in memory', r.mem);
let g = await page.evaluate(() => document.getElementById('skv-demo-gate').textContent.replace(/\s+/g, ' '));
check('the warning: the demo file, running from this computer, not from a USB flash drive', /demo file/.test(g) && /running from this computer, not from a USB flash drive/.test(g), g);
check('…same advice: take the computer offline (Wi-Fi and any network cable), don\'t use it for real funds; the box to check', /Take this computer offline now: turn off Wi-Fi and unplug any network cable\./.test(g) && /real funds/.test(g) && /I understand this is not the offline vault and I won’t use it for real funds\./.test(g), g);
check('…and it doesn\'t send you to download the demo file (you have it)', !/download the demo file instead/i.test(g), g);
g = await page.evaluate(() => { const b = document.getElementById('skv-demo-net'); return { cls: b.className, text: b.textContent }; });
check('the banner: green "Offline", labeled DEMO FILE', g.cls === 'is-offline' && /Offline/.test(g.text) && /DEMO FILE/.test(g.text), JSON.stringify(g));
await page.evaluate(() => { document.getElementById('skv-gate-ok').click(); document.getElementById('skv-gate-continue').click(); });
r = await page.evaluate(async () => {
    await _transferAutoMount();
    const h = window.vaultTransferDriveHandle;
    return { label: h && h.label, memory: !!(h && h._backend && h._backend.add), inApp: typeof skfp_inApp === 'function' ? skfp_inApp() : null,
             welcome: (document.querySelector('.welcome-message p') || {}).textContent || '' };
});
check('the Transfer Drive is the in-memory one, not the daemon', /in this browser tab/.test(r.label) && r.memory, JSON.stringify(r));
check('file inputs list the in-memory Transfer Drive (as on the flash drive), not the browser\'s picker', r.inApp === true, JSON.stringify(r));
check('the welcome line says demo file', /demo file/.test(r.welcome), r.welcome);
await page.emulateMedia({ media: 'print' });
g = await page.evaluate(() => getComputedStyle(document.body, '::after').content);
await page.emulateMedia({ media: 'screen' });
check('printouts say "Printed from the demo file"', /Printed from the demo file/.test(g), g);
await page.waitForTimeout(1500);
check('it reads no other file:// path (vault, signals, Transfer Drive daemon)', fileReads.length === 0, fileReads.join(', '));
check('no network requests at all', requests.length === 0, requests.join(', '));

console.log('5. Signing a transaction, offline, with the test seed');
const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(REAL, ''));
const H = 0x80000000;
const key = root.derive("m/84'/0'/0'/0/0");
const out = btc.p2wpkh(key.publicKey);
const tx = new btc.Transaction();
tx.addInput({ txid: Buffer.alloc(32, 0x42), index: 0, witnessUtxo: { script: out.script, amount: 100_000n },
    bip32Derivation: [[key.publicKey, { fingerprint: root.fingerprint, path: [84 + H, H, H, 0, 0] }]] });
tx.addOutputAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 90_000n, btc.NETWORK);
const fp = (root.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
const signed = await page.evaluate(async (o) => {
    const res = await window.SafeKeepOS.restoreMasterSeed(o.words);
    window.SafeKeepOS.coldcardGetPairing = async () => null; window.SafeKeepOS.trezorGetPairing = async () => null;
    showState('state-psbt-signer');
    if (_psbtKeySource !== 'vault') psbtSetKeySource('vault');
    await _psbtIngestComplete(new Uint8Array(o.bytes), 'tx.psbt', 'file');
    await new Promise((r) => setTimeout(r, 1200));
    for (let i = 0; i < 4; i++) { const c = document.getElementById('psbt-verify-check-' + i); if (c && !c.checked) c.click(); }
    await psbtDoSign();
    await new Promise((r) => setTimeout(r, 1500));
    return { fp: res && res.fingerprint, bytes: _psbtSignedBytes ? Array.from(_psbtSignedBytes) : null, raw: _psbtRawTxHex,
             status: document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' ') };
}, { words: REAL, bytes: Array.from(tx.toPSBT()) });
check('the test seed is restored (fingerprint ' + fp + ')', String(signed.fp).toUpperCase() === fp, signed.fp);
let sigOk = false, detail = '';
try {
    const back = btc.Transaction.fromPSBT(Uint8Array.from(signed.bytes));
    const inp = back.getInput(0);
    let pub, sig;
    if (inp.partialSig && inp.partialSig.length) [pub, sig] = inp.partialSig[0];
    else if (inp.finalScriptWitness) [sig, pub] = inp.finalScriptWitness;
    const hash = tx.preimageWitnessV0(0, btc.OutScript.encode({ type: 'pkh', hash: out.hash }), 1, 100_000n);
    sigOk = Buffer.from(pub).equals(Buffer.from(key.publicKey)) && sig[sig.length - 1] === 1 &&
        secp256k1.verify(sig.slice(0, -1), hash, key.publicKey, { prehash: false, format: 'der', lowS: true });
} catch (e) { detail = e.message; }
check('signed: a valid signature by m/84\'/0\'/0\'/0/0 of that seed, SIGHASH_ALL', sigOk, detail || signed.status);
check('…and finalized into a raw transaction', typeof signed.raw === 'string' && signed.raw.length > 100, signed.status);
check('still no network requests', requests.length === 0, requests.join(', '));

console.log('6. Nothing left after the tab closes');
await page.evaluate(async () => {
    localStorage.setItem('safekeepTheme', 'light'); sessionStorage.setItem('probe', 'x');
    await window.SafeKeepOS.saveDocument('will.txt', new TextEncoder().encode('hello'));
});
await page.close();
const other = await context.newPage();
await other.goto(OTHER_URL);
r = await other.evaluate(async () => {
    let ls = -1, dbs = -1;
    try { ls = localStorage.length; } catch (_) { ls = 0; }
    try { dbs = indexedDB.databases ? (await indexedDB.databases()).length : 0; } catch (_) { dbs = 0; }
    return { ls, dbs };
});
check('another file:// page in the same browser finds nothing in localStorage or IndexedDB', r.ls === 0 && r.dbs === 0, JSON.stringify(r));
const again = await context.newPage();
await again.goto(FILE_URL);
await again.waitForFunction(() => window.SKVDemo && window.SafeKeepOS && document.getElementById('skv-demo-gate'), null, { timeout: 60000 });
r = await again.evaluate(async () => ({ seed: !!window.SeedSession.get(), theme: localStorage.getItem('safekeepTheme'), docs: (await window.SafeKeepOS.listDocuments()).documents.length }));
check('opening the demo file again: no seed, no settings, no documents; the warning again', !r.seed && r.theme === null && r.docs === 0, JSON.stringify(r));

check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));

console.log('7. Opened from a web address: it stops and says to open it from the computer');
{
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const served = { body: html };
    await ctx.route('**/*', (route) => route.request().url() === 'https://demo.invalid/SafeKeep-Demo.html'
        ? route.fulfill({ status: 200, contentType: 'text/html', body: served.body }) : route.abort());
    // early: stopped by the <head> script, before any other script ran.
    const open = async (label, early) => {
        const pg = await ctx.newPage();
        await pg.goto('https://demo.invalid/SafeKeep-Demo.html', { waitUntil: 'commit' });
        await pg.waitForFunction(() => document.getElementById('skv-demo-wrong-place'), null, { timeout: 30000 }).catch(() => {});
        await pg.waitForTimeout(1500);
        const s = await pg.evaluate(() => ({ text: (document.getElementById('skv-demo-wrong-place') || {}).textContent || '', title: document.title,
            demo: !!window.SKVDemo, math: !!window.BtcMath, os: !!window.SafeKeepOS, gate: !!document.getElementById('skv-demo-gate'),
            app: !!document.querySelector('.welcome-message') }));
        await pg.close();
        check(label + ': the stop screen, and nothing of the app (no libraries, no warning screen to click through)',
            /Save this file, then open it from your computer/.test(s.text) && /opened from a web address/.test(s.text)
            && !s.demo && !s.math && (!early || !s.os) && !s.gate && !s.app && s.title === 'Open the demo file from your computer', JSON.stringify(s));
    };
    await open('https://', true);
    // A browser that didn't stop at the <head> script: boot-entry.js stops it.
    served.body = html.replace(WRONG_PLACE_GUARD, '');
    check('(the copy without the <head> stop really lacks it)', html.includes("window.SKV_DEMO = 'file';if(location") && !served.body.includes("window.SKV_DEMO = 'file';if(location"));
    await open('https:// past the <head> stop (no libraries)', false);
    await ctx.close();
}
await browser.close();
console.log(`\nDEMO FILE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
