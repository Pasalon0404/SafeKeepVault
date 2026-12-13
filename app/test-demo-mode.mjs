/**
 * test-demo-mode.mjs — the public online demo (demo.safekeepbitcoin.com).
 *
 * The demo is the real app, fully working with your own seeds, behind a
 * warning screen, with nothing kept after the tab closes. This builds it
 * (`npm run build:demo`), serves dist-demo/index.html over HTTP and checks,
 * in Chromium:
 *   1. The switch: on only with window.SKV_DEMO === true over http(s);
 *      never from the flash drive; the release build never carries it.
 *   2. The page: CSP with connect-src 'none', no third-party scripts, one
 *      self-contained file; a smaller print watermark.
 *   3. The warning screen gates the app on every visit (not remembered),
 *      Continue only after the box is checked.
 *   4. The network banner: red while online, green when offline; no close.
 *   5. Nothing persists: localStorage/sessionStorage are in memory and gone
 *      after a reload; no IndexedDB.
 *   6. Real seeds work (a non-demo test seed), generated seeds are shown as
 *      generated; Documents, 2FA and the COLDCARD backup screens are back.
 *   7. Transfer Drive: in memory; every write is downloaded too, with a
 *      notice; Add files brings files in (not downloaded back); no folder
 *      picker.
 *   8. Encrypted Backup: made, downloaded, and restored after a reload
 *      (wrong password refused).
 *
 * Needs a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-demo-mode.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { isDemoActive } from './shared/demo-mode.js';

let pass = 0, fail = 0;
const check = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };
const read = (p) => readFileSync(new URL('./' + p, import.meta.url), 'utf8');
const REAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

console.log('1. The demo switch');
const win = (flag, protocol) => ({ SKV_DEMO: flag, location: { protocol } });
check('on: flag set, https', isDemoActive(win(true, 'https:')));
check('on: flag set, http', isDemoActive(win(true, 'http:')));
check('off: from the flash drive (file:), even with the flag', !isDemoActive(win(true, 'file:')));
check('off: no flag, or not exactly true', !isDemoActive(win(undefined, 'https:')) && !isDemoActive(win('true', 'https:')) && !isDemoActive(win(1, 'https:')));
const boot = read('boot.html'), build = read('build-offline.mjs'), entry = read('boot-entry.js'), demoSrc = read('shared/demo-mode.js'), session = read('shared/seed-session.js');
check('boot.html never sets the demo flag itself', !/window\.SKV_DEMO\s*=\s*true/.test(boot));
check('the release build refuses a file carrying the demo flag', /if \(DEMO_FLAG_RE\.test\(stripped\)\)/.test(build));
if (existsSync(new URL('./dist/boot.html', import.meta.url))) check('the built release (dist/boot.html) has no demo flag', !/window\.SKV_DEMO\s*=\s*true/.test(read('dist/boot.html')));
check('no demo-seed rules left (wrapBip39, isDemoSeed, replaceGenerated, _skvDemoGenerated)',
    !/wrapBip39|isDemoSeed|replaceGenerated|_skvDemoGenerated|DEMO_SEEDS/.test(boot + entry + demoSrc + session));
check('the start-up self-check still tests the same libraries', /buildSelfTests\(realBtcMath,/.test(entry) && /window\.BtcMath = realBtcMath;/.test(entry));
check('wording: "USB flash drive", never "stick"; "check", never "tick"', /USB flash drive/.test(demoSrc) && !/\bstick\b/i.test(demoSrc) && !/\btick(ed|ing)?\b/i.test(demoSrc));
const pkg = JSON.parse(read('package.json'));
check('npm run build:demo exists; no gh-pages deploy script', pkg.scripts['build:demo'] === 'node build-offline.mjs --demo' && !pkg.scripts.deploy && !/gh-pages/.test(JSON.stringify(pkg.scripts)));

console.log('2. The demo page');
execFileSync('node', ['build-offline.mjs', '--demo'], { cwd: new URL('.', import.meta.url), stdio: 'ignore' });
const html = read('dist-demo/index.html');
const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
check('CSP: connect-src \'none\', default-src \'none\', no remote script sources', /connect-src 'none'/.test(csp) && /default-src 'none'/.test(csp) && /script-src 'unsafe-inline' 'wasm-unsafe-eval'/.test(csp) && !/https?:/.test(csp), csp);
check('no third-party scripts: no <script src>, no stylesheet links', !/<script[^>]+\bsrc=/i.test(html) && !/<link[^>]+rel=["']?stylesheet/i.test(html));
check('one self-contained file (index.html, plus the favicon and CNAME)', readdirSync(new URL('./dist-demo/', import.meta.url)).every((f) => ['index.html', 'favicon.svg', 'CNAME'].includes(f)) && !existsSync(new URL('./dist-demo/boot.html', import.meta.url)));
check('the flag and the memory storage come first in <head>', /<head>\s*<meta http-equiv="Content-Security-Policy"[^>]*>\s*<meta name="description"[^>]*>\s*<script>window\.SKV_DEMO = true;\(function\(\)\{function wipe/.test(html));
check('print watermark: "Printed from the online demo"', /Printed from the online demo/.test(html) && !/NOT A REAL BACKUP/.test(html));

const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_DEMO = `http://127.0.0.1:${server.address().port}/`;
const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
const open = async () => { await page.goto(URL_DEMO); await page.waitForFunction(() => window.SKVDemo && window.SafeKeepOS && document.getElementById('skv-demo-gate'), null, { timeout: 60000 }); };
const pass_gate = () => page.evaluate(() => { document.getElementById('skv-gate-ok').click(); document.getElementById('skv-gate-continue').click(); });

console.log('3. The warning screen');
await open();
let g = await page.evaluate(() => {
    const gate = document.getElementById('skv-demo-gate'), btn = document.getElementById('skv-gate-continue');
    const others = Array.from(document.body.children).filter((n) => n !== gate && n.id !== 'skv-demo-net');
    return { text: gate.textContent.replace(/\s+/g, ' '), disabled: btn.disabled, inert: others.length > 0 && others.every((n) => n.inert),
             top: getComputedStyle(gate).position === 'fixed' && +getComputedStyle(gate).zIndex >= 2147483647 };
});
check('covers the app, which can\'t be reached until Continue', g.top && g.inert, JSON.stringify(g));
check('says: fully working; meant for a USB flash drive with the network off; may be online; not for real funds; your responsibility',
    /fully working/.test(g.text) && /USB flash drive, on a computer with the network turned off/.test(g.text) && /may be online/.test(g.text) && /don’t use it for real funds/.test(g.text) && /your responsibility/.test(g.text), g.text);
check('asks to take the computer offline now (Wi-Fi and any network cable), and says the page keeps working offline', /Take this computer offline now: turn off Wi-Fi and unplug any network cable\./.test(g.text) && /keeps working offline/.test(g.text) && !/Turn Wi-Fi off/.test(g.text));
check('the box: "I understand this is not the offline vault and I won\'t use it for real funds"', /I understand this is not the offline vault and I won’t use it for real funds\./.test(g.text));
check('recommends the demo file for anything beyond a quick look, linking to the download page', /For anything beyond a quick look, download the demo file instead/.test(g.text) && /can’t be checked/.test(g.text) &&
    await page.evaluate(() => !!document.querySelector('#skv-demo-gate a[href="https://safekeepbitcoin.com/download.html"]')), g.text);
check('Continue is disabled until the box is checked', g.disabled);
g = await page.evaluate(() => { document.getElementById('skv-gate-ok').click(); return document.getElementById('skv-gate-continue').disabled; });
check('checking the box enables Continue', g === false);
g = await page.evaluate(() => { document.getElementById('skv-gate-continue').click(); return { gone: !document.getElementById('skv-demo-gate'), inert: Array.from(document.body.children).some((n) => n.inert) }; });
check('Continue removes the screen and frees the app', g.gone && !g.inert, JSON.stringify(g));
g = await page.evaluate(() => document.querySelector('.welcome-message p').textContent);
check('the welcome line doesn\'t claim keys stay offline on a flash drive', /online demo: everything stays in this browser tab/.test(g) && !/never touch the internet/.test(g), g);
await open();
check('shown again on the next visit (not remembered)', await page.evaluate(() => !!document.getElementById('skv-demo-gate')));
await pass_gate();

console.log('4. The network banner');
const net = () => page.evaluate(() => { const b = document.getElementById('skv-demo-net'); return { cls: b.className, text: b.textContent, buttons: b.querySelectorAll('button').length }; });
let n = await net();
check('online: red, "This computer is online, so don\'t use real funds", Wi-Fi off and any network cable unplugged', n.cls === 'is-online' && /This computer is online, so don’t use real funds\. Turn off Wi-Fi and unplug any network cable: this page keeps working offline\./.test(n.text), JSON.stringify(n));
await context.setOffline(true); await page.waitForTimeout(300);
n = await net();
check('offline: green, "Offline"', n.cls === 'is-offline' && /Offline/.test(n.text) && !/online, so/.test(n.text), JSON.stringify(n));
await context.setOffline(false); await page.waitForTimeout(300);
n = await net();
check('back online: red again; no way to close it', n.cls === 'is-online' && n.buttons === 0, JSON.stringify(n));

console.log('5. Nothing persists');
let st = await page.evaluate(async () => {
    localStorage.setItem('safekeepTheme', 'light'); sessionStorage.setItem('probe', 'x');
    return { mem: window.SKV_DEMO_MEMORY_STORAGE === true, dbs: indexedDB.databases ? (await indexedDB.databases()).length : 0 };
});
check('localStorage and sessionStorage are in memory', st.mem);
await open();
st = await page.evaluate(async () => ({ theme: localStorage.getItem('safekeepTheme'), probe: sessionStorage.getItem('probe'), dbs: indexedDB.databases ? (await indexedDB.databases()).length : 0 }));
check('after a reload, nothing is left (storage empty, no IndexedDB)', st.theme === null && st.probe === null && st.dbs === 0, JSON.stringify(st));
await pass_gate();

console.log('6. Your own seeds, and the tools that were off');
let r = await page.evaluate(async (real) => {
    const res = await window.SafeKeepOS.restoreMasterSeed(real);
    let derived = false;
    try { derived = window.BtcMath.bip39.mnemonicToSeedSync(real).length === 64; } catch (_) {}
    return { fp: res && res.fingerprint, session: window.SeedSession.get() && window.SeedSession.get().mnemonic === real, derived };
}, REAL);
check('a non-demo test seed works: restored, active, and keys derive from it', r.fp && r.session && r.derived, JSON.stringify(r));
r = await page.evaluate(async () => {
    const m = window.BtcMath.bip39.generateMnemonic(window.BtcMath.wordlist, 128);
    return { notAbandon: !/^(abandon )+/.test(m), unwrapped: window.BtcMath.bip39.mnemonicToSeedSync === window.BtcMath.bip39.mnemonicToSeedSync };
});
check('generated seeds are real (not swapped for a demo seed)', r.notAbandon);
r = await page.evaluate(async () => {
    const reason = typeof _docsUnavailableReason === 'function' ? _docsUnavailableReason() : 'missing';
    const saved = await window.SafeKeepOS.saveDocument('will.txt', new TextEncoder().encode('hello'));
    const list = await window.SafeKeepOS.listDocuments();
    const tfa = await window.SafeKeepOS.save2fa([{ issuer: 'Example', account: 'me', secret: 'JBSWY3DPEHPK3PXP' }]);
    const back = await window.SafeKeepOS.load2fa();
    return { reason, saved: saved.saved, docs: list.documents.map((d) => d.name), tfa: tfa.saved, tfaBack: back.accounts.length,
             ccWelcome: !document.getElementById('welcome-opt-coldcard').hidden, ccSettings: !document.getElementById('settings-ccb-section').hidden };
});
check('Documents work, in memory', r.reason === '' && r.saved && JSON.stringify(r.docs) === '["will.txt"]', JSON.stringify(r));
check('2FA accounts save and load, in memory', r.tfa && r.tfaBack === 1, JSON.stringify(r));
check('the COLDCARD backup screens are offered again', r.ccWelcome && r.ccSettings, JSON.stringify(r));

console.log('7. The Transfer Drive');
r = await page.evaluate(async () => { await _transferAutoMount(); const h = window.vaultTransferDriveHandle; return { label: h && h.label, demo: !!(h && h._backend && h._backend.add) }; });
check('mounted in memory, labeled as living in this tab', /in this browser tab/.test(r.label) && r.demo, JSON.stringify(r));
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.evaluate(async () => {
    const w = await (await window.vaultTransferDriveHandle.getFileHandle('signed.psbt', { create: true })).createWritable();
    await w.write(new Blob(['psbt'])); await w.close();
})]);
const toast = await page.evaluate(() => (document.getElementById('skv-demo-toast') || {}).textContent || '');
check('a file written to it is downloaded too, with "Saved to the Transfer Drive and to your Downloads folder"', dl.suggestedFilename() === 'signed.psbt' && /Saved to the Transfer Drive and to your Downloads folder/.test(toast), toast);
let downloads = 0; page.on('download', () => downloads++);
await page.setInputFiles('#archive-add-input', [{ name: 'from-sparrow.psbt', mimeType: 'application/octet-stream', buffer: Buffer.from('cHNidP8=') }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
await page.waitForTimeout(600);
r = await page.evaluate(async () => ({ names: (await window.vaultTransferDriveHandle._list()).map((f) => f.name).sort(), btn: !document.getElementById('archive-add-btn').hidden }));
check('"Add files" (several at once) brings files in, without downloading them back', r.btn && r.names.includes('from-sparrow.psbt') && r.names.includes('notes.txt') && downloads === 0, JSON.stringify(r) + ' downloads=' + downloads);
r = await page.evaluate(async () => {
    const dt = new DataTransfer(); dt.items.add(new File(['x'], 'dropped.txt'));
    const target = document.getElementById('state-archive') || document.body;
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise((res) => setTimeout(res, 400));
    return (await window.vaultTransferDriveHandle._list()).some((f) => f.name === 'dropped.txt');
});
check('drag and drop onto the Transfer Drive view brings a file in', r);
check('the folder picker is never used in the demo', /if \(_skvDemoActive\(\)\) \{\s*showStatus\('The Transfer Drive isn\\u2019t ready yet/.test(boot));

console.log('8. Encrypted Backup, to continue later');
const PW = 'correct horse battery staple orbit lantern velvet 9431';
const [bk] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.evaluate(async (pw) => {
    await window.SafeKeepOS.saveNote('groceries', { title: 'Groceries', content: 'milk', updatedAt: new Date().toISOString() });
    window.__made = await window.SafeKeepOS.createReliquary(['codex', 'seed', 'documents', 'twofa'], pw, null, { seedVault: true });
}, PW)]);
const made = await page.evaluate(() => window.__made);
const bytes = readFileSync(await bk.path());
check('made and downloaded as Safekeep_backup_DATE.skdemo', made.created && /^Safekeep_backup_\d{4}-\d{2}-\d{2}\.skdemo$/.test(bk.suggestedFilename()), JSON.stringify(made));
check('encrypted: no seed words, note or document text in the file', bytes.subarray(0, 9).toString() === 'SKDEMOBK1' && !bytes.toString('latin1').includes('legal winner') && !bytes.toString('latin1').includes('milk') && !bytes.toString('latin1').includes('hello'));
await open(); await pass_gate();
r = await page.evaluate(() => ({ seed: !!(window.SeedSession.get()), notes: Object.keys(window.SafeKeepOS.listNotes ? {} : {}).length }));
check('after a reload, the vault is empty again', !r.seed);
r = await page.evaluate(async (b) => {
    showState('state-reliquary');
    await rlq_demoAddBackup([new File([new Uint8Array(b)], 'Safekeep_backup_2026-12-12.skdemo')]);
    const name = document.getElementById('rlq-restore-filename').value;
    const bad = await window.SafeKeepOS.inspectReliquary(name, 'wrong password');
    return { name, bad };
}, Array.from(bytes));
check('"Choose a backup file" puts it on the Transfer Drive and selects it', /\.skdemo$/.test(r.name), JSON.stringify(r));
check('a wrong password opens nothing', r.bad.unlocked === false && /Incorrect password/.test(r.bad.error), JSON.stringify(r.bad));
r = await page.evaluate(async (pw) => {
    document.getElementById('rlq-restore-password').value = pw;
    await rlq_unlock();
    window.confirm = () => true;
    await rlq_commit();
    await new Promise((res) => setTimeout(res, 800));
    const notes = await window.SafeKeepOS.listNotes();
    const docs = await window.SafeKeepOS.listDocuments();
    const tfa = await window.SafeKeepOS.load2fa();
    return { seed: window.SeedSession.get() && window.SeedSession.get().mnemonic, notes: JSON.stringify(notes), docs: docs.documents.map((d) => d.name), tfa: tfa.accounts.length,
             manifest: document.getElementById('rlq-manifest-display').textContent.replace(/\s+/g, ' ') };
}, PW);
check('restored in place, no reload: the seed, the note, the document and 2FA are back',
    r.seed === REAL && /groceries|Groceries/.test(r.notes) && JSON.stringify(r.docs) === '["will.txt"]' && r.tfa === 1, JSON.stringify(r));

check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
server.close();
console.log(`\nDEMO MODE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
