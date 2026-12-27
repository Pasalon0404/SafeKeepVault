/**
 * test-demo-mode.mjs — the demo file (SafeKeep-Demo-vX.YY.html), in use.
 *
 * The demo is the real app, fully working with your own seeds, behind a
 * warning screen, with nothing kept after the tab closes. There is no
 * online demo any more. This builds the demo file (`npm run
 * build:demo-file`), opens it from disk (file://) and checks, in Chromium:
 *   1. The switch: on only with window.SKV_DEMO === 'file' from file:; the
 *      old online marker (true over http(s)) turns nothing on; the release
 *      build never carries a marker; no online demo build is left.
 *   2. The file: CSP with connect-src 'none', no third-party scripts, one
 *      self-contained file; the print watermark; no online-demo text.
 *   3. The warning screen gates the app every time (not remembered),
 *      Continue only after the box is checked.
 *   4. The network banner: red while online, green when offline; no close.
 *   5. Nothing persists: localStorage/sessionStorage are in memory and gone
 *      after a reload; no IndexedDB.
 *   6. Real seeds work (a non-demo test seed); Generate makes a real new
 *      seed (never the public test seeds), and ?devMode=seeded is ignored;
 *      Documents, 2FA and the COLDCARD backup screens are there.
 *   7. Transfer Drive: in memory; every write is downloaded too, with a
 *      notice; Add files brings files in (not downloaded back); file inputs
 *      list the Transfer Drive's files (Load PSBT from Transfer Drive offers
 *      a file brought in with Add files), with From This Computer too.
 *   8. Encrypted Backup: made, downloaded, and restored after a reload
 *      (wrong password refused).
 *
 * test-demo-file.mjs covers the build side (markers, flash drive checks,
 * reproducible bytes, release workflow).
 *
 * Needs a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-demo-mode.mjs
 */
import { readApp } from './shared/assemble.mjs';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isDemoActive } from './shared/demo-mode.js';

let pass = 0, fail = 0;
const check = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };
const read = (p) => readFileSync(new URL('./' + p, import.meta.url), 'utf8');
const REAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

console.log('1. The demo switch');
const win = (flag, protocol) => ({ SKV_DEMO: flag, location: { protocol } });
check('on: the demo file\'s marker, opened from disk', isDemoActive(win('file', 'file:')));
check('off: the old online marker (true) over http(s), or anywhere', !isDemoActive(win(true, 'https:')) && !isDemoActive(win(true, 'http:')) && !isDemoActive(win(true, 'file:')));
check('off: the file marker over http(s) (a copy put on a website)', !isDemoActive(win('file', 'https:')) && !isDemoActive(win('file', 'http:')));
check('off: no marker (the flash drive)', !isDemoActive(win(undefined, 'file:')) && !isDemoActive(win('true', 'file:')) && !isDemoActive(win(1, 'file:')));
const boot = readApp(), build = read('build-offline.mjs'), entry = read('boot-entry.js'), demoSrc = read('shared/demo-mode.js'), session = read('shared/seed-session.js');
check('boot.html never sets a demo marker itself', !/window\.SKV_DEMO\s*=(?!=)/.test(boot));
check('the release build refuses a file carrying the demo flag', /if \(DEMO_FLAG_RE\.test\(stripped\)\)/.test(build));
if (existsSync(new URL('./dist/boot.html', import.meta.url))) check('the built release (dist/boot.html) has no demo marker', !/window\.SKV_DEMO\s*=(?!=)/.test(read('dist/boot.html')));
check('no demo-seed rules left (wrapBip39, isDemoSeed, replaceGenerated, _skvDemoGenerated)',
    !/wrapBip39|isDemoSeed|replaceGenerated|_skvDemoGenerated|DEMO_SEEDS/.test(boot + entry + demoSrc + session));
check('the start-up self-check still tests the same libraries', /buildSelfTests\(realBtcMath,/.test(entry) && /window\.BtcMath = realBtcMath;/.test(entry));
check('wording: "USB flash drive", never "stick"; "check", never "tick"', /USB flash drive/.test(demoSrc) && !/\bstick\b/i.test(demoSrc) && !/\btick(ed|ing)?\b/i.test(demoSrc));
const pkg = JSON.parse(read('package.json'));
check('no online demo build: no build:demo script, no deploy script; build:demo-file is there', !pkg.scripts['build:demo'] && pkg.scripts['build:demo-file'] === 'node build-offline.mjs --demo-file' && !pkg.scripts.deploy && !/gh-pages/.test(JSON.stringify(pkg.scripts)));
let refused = false;
try { execFileSync('node', ['build-offline.mjs', '--demo'], { cwd: new URL('.', import.meta.url), stdio: 'pipe' }); } catch (e) { refused = /no online demo any more/.test(String(e.stderr)); }
check('build-offline.mjs --demo refuses, pointing to build:demo-file', refused);
check('no online-demo code left (http(s) switch, dist-demo/, CNAME)', !/SKV_DEMO === true/.test(boot + demoSrc) && !/'dist-demo'|demo\.safekeepbitcoin\.com/.test(build) && !/finishDemo\(/.test(build));

console.log('2. The demo file');
execFileSync('node', ['build-offline.mjs', '--demo-file'], { cwd: new URL('.', import.meta.url), stdio: 'ignore' });
const DEMO_NAME = 'SafeKeep-Demo-v' + read('VERSION').trim() + '.html';
const html = read('dist-demo-file/' + DEMO_NAME);
const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
check('CSP: connect-src \'none\', default-src \'none\', no remote script sources', /connect-src 'none'/.test(csp) && /default-src 'none'/.test(csp) && /script-src 'unsafe-inline' 'wasm-unsafe-eval'/.test(csp) && !/https?:/.test(csp), csp);
check('no third-party scripts: no <script src>, no stylesheet links', !/<script[^>]+\bsrc=/i.test(html) && !/<link[^>]+rel=["']?stylesheet/i.test(html));
check('one self-contained file (plus the favicon), no boot.html or CNAME beside it', readdirSync(new URL('./dist-demo-file/', import.meta.url)).every((f) => [DEMO_NAME, 'favicon.svg'].includes(f)));
check('the marker and the memory storage come first in <head>', /<head>\s*<meta http-equiv="Content-Security-Policy"[^>]*>\s*<meta name="description"[^>]*>\s*<script>window\.SKV_DEMO = 'file';if\(location\.protocol!=="file:"\)\{[^\n]*?throw new Error\("SafeKeep demo file: open it from your computer, not from a web address\."\);\}\(function\(\)\{function wipe/.test(html));
check('print watermark: "Printed from the demo file"', /Printed from the demo file/.test(html) && !/NOT A REAL BACKUP/.test(html));
check('no online-demo text: "online demo", "fetched fresh", "ONLINE DEMO"', !/online demo|fetched fresh|ONLINE DEMO/i.test(html), (html.match(/.{60}(online demo|fetched fresh).{60}/i) || [''])[0]);

const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const URL_DEMO = pathToFileURL(new URL('./dist-demo-file/' + DEMO_NAME, import.meta.url).pathname).href;
const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
const open = async (query = '') => { await page.goto(URL_DEMO + query); await page.waitForFunction(() => window.SKVDemo && window.SafeKeepOS && document.getElementById('skv-demo-gate'), null, { timeout: 60000 }); };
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
check('it\'s the demo file\'s screen: running from this computer, not a USB flash drive; no online-demo text', /this is the demo file/.test(g.text) && /running from this computer, not from a USB flash drive/.test(g.text) && !/online demo|fetched fresh|quick look/i.test(g.text), g.text);
check('links to the offline vault on a USB flash drive', await page.evaluate(() => !!document.querySelector('#skv-demo-gate a[href="https://safekeepbitcoin.com/download.html"]')));
check('Continue is disabled until the box is checked', g.disabled);
g = await page.evaluate(() => { document.getElementById('skv-gate-ok').click(); return document.getElementById('skv-gate-continue').disabled; });
check('checking the box enables Continue', g === false);
g = await page.evaluate(() => { document.getElementById('skv-gate-continue').click(); return { gone: !document.getElementById('skv-demo-gate'), inert: Array.from(document.body.children).some((n) => n.inert) }; });
check('Continue removes the screen and frees the app', g.gone && !g.inert, JSON.stringify(g));
g = await page.evaluate(() => document.querySelector('.welcome-message p').textContent);
check('the welcome line doesn\'t claim keys stay offline on a flash drive', /demo file: everything stays in this browser tab/.test(g) && !/never touch the internet/.test(g), g);
await open();
check('shown again on the next visit (not remembered)', await page.evaluate(() => !!document.getElementById('skv-demo-gate')));
await pass_gate();

console.log('4. The network banner');
const net = () => page.evaluate(() => { const b = document.getElementById('skv-demo-net'); return { cls: b.className, text: b.textContent, buttons: b.querySelectorAll('button').length }; });
let n = await net();
check('online: red, "DEMO FILE", "This computer is online, so don\'t use real funds", Wi-Fi off and any network cable unplugged', n.cls === 'is-online' && /^DEMO FILE/.test(n.text) && /This computer is online, so don’t use real funds\. Turn off Wi-Fi and unplug any network cable: this page keeps working offline\./.test(n.text), JSON.stringify(n));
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
await open('?devMode=seeded');
const dm = await page.evaluate(() => ({ gate: !!document.getElementById('skv-demo-gate'), seed: !!(window.SeedSession && window.SeedSession.get()) }));
check('?devMode=seeded is ignored: the demo still starts empty, behind the warning', dm.gate && !dm.seed, JSON.stringify(dm));
await pass_gate();
let r = await page.evaluate(async (real) => {
    const res = await window.SafeKeepOS.restoreMasterSeed(real);
    let derived = false;
    try { derived = window.BtcMath.bip39.mnemonicToSeedSync(real).length === 64; } catch (_) {}
    return { fp: res && res.fingerprint, session: window.SeedSession.get() && window.SeedSession.get().mnemonic === real, derived };
}, REAL);
check('a non-demo test seed works: restored, active, and keys derive from it', r.fp && r.session && r.derived, JSON.stringify(r));
r = await page.evaluate(async () => {
    const m = window.BtcMath.bip39.generateMnemonic(window.BtcMath.wordlist, 128);
    const a = await window.SafeKeepOS.generateMasterSeed(128), b = await window.SafeKeepOS.generateMasterSeed(256);
    const ok = (x) => x && window.BtcMath.bip39.validateMnemonic(x.mnemonic, window.BtcMath.wordlist);
    // An extra argument (the old typed-entropy bytes) changes nothing: still the checked draw.
    const dice = new Uint8Array(32).fill(7), c = await window.SafeKeepOS.generateMasterSeed(256, dice);
    const out = { lib: !/^(abandon )+/.test(m), a: a.wordCount, b: b.wordCount, valid: ok(a) && ok(b) && ok(c),
        abandon: [a, b, c].some((x) => /^(abandon )+/.test(x.mnemonic)), differ: a.mnemonic !== b.mnemonic && b.mnemonic !== c.mnemonic };
    return out;
});
check('generated seeds are real (not swapped for a demo seed)', r.lib);
check('Generate (SafeKeepOS.generateMasterSeed) makes a real new seed, never the public test seeds',
    r.a === 12 && r.b === 24 && r.valid && !r.abandon && r.differ, JSON.stringify(r));
await page.evaluate((real) => window.SafeKeepOS.restoreMasterSeed(real), REAL);
check('the public test seeds are only in the dev server\'s tools', !/DUMMY_MN_12/.test(boot) && /generateMasterSeed: async function \(strength\) \{/.test(boot));
r = await page.evaluate(async () => {
    // Without the checked random source, new seeds refuse: no raw draw.
    const keep = window.generateHardenedEntropy, before = window.SeedSession.get() && window.SeedSession.get().mnemonic;
    let gen = '', easy = '';
    window.generateHardenedEntropy = undefined;
    try { await window.SafeKeepOS.generateMasterSeed(256); gen = 'made a seed'; } catch (e) { gen = e.message; }
    try { await eob_generateSecureSeed(); } catch (e) { easy = 'threw ' + e.message; }
    const status = (document.getElementById('boot-status') || document.body).textContent;
    window.generateHardenedEntropy = keep;
    const after = window.SeedSession.get() && window.SeedSession.get().mnemonic;
    return { gen, easy, refused: /Seed generation stopped: the checked random number source/.test(status), same: before === after };
});
check('without the checked random source, Generate and the one-click button refuse (no raw getRandomValues seed)',
    /Seed generation stopped: the checked random number source/.test(r.gen) && r.refused && r.same, JSON.stringify(r));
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
r = await page.evaluate(async () => {
    showState('state-psbt-signer');
    document.getElementById('psbt-file-input').click();   // what Load PSBT from Transfer Drive does
    await new Promise((res) => setTimeout(res, 400));
    const ov = document.getElementById('skfp-overlay');
    return { open: !!ov, title: ov && ov.querySelector('.skfp-title').textContent, names: ov ? [...ov.querySelectorAll('.skfp-name')].map((n) => n.textContent) : [],
             native: !!(ov && document.getElementById('skfp-native')) };
});
check('Load PSBT from Transfer Drive lists the Transfer Drive\'s .psbt files, including one brought in with Add files', r.open && r.names.includes('from-sparrow.psbt') && r.names.every((n) => n.endsWith('.psbt')) && !r.names.includes('notes.txt'), JSON.stringify(r));
check('…with "From This Computer…" for a file not on the Transfer Drive', r.native && /From This Computer/.test(await page.evaluate(() => document.getElementById('skfp-native').textContent)));
r = await page.evaluate(async () => {
    window.__psbtLoaded = null;
    const inp = document.getElementById('psbt-file-input');
    // Capture on the document: runs before the signer's own handler clears the input.
    document.addEventListener('change', (e) => { if (e.target === inp) window.__psbtLoaded = inp.files[0] && inp.files[0].name; }, { capture: true, once: true });
    [...document.querySelectorAll('#skfp-overlay .skfp-item')].find((b) => b.querySelector('.skfp-name').textContent === 'from-sparrow.psbt').click();
    await new Promise((res) => setTimeout(res, 400));
    return { loaded: window.__psbtLoaded, closed: !document.getElementById('skfp-overlay') };
});
check('choosing it hands the file to the PSBT Signer', r.loaded === 'from-sparrow.psbt' && r.closed, JSON.stringify(r));
const [nativeChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.evaluate(async () => {
    document.getElementById('psbt-file-input').click();
    await new Promise((res) => setTimeout(res, 300));
    document.getElementById('skfp-native').click();
})]);
check('"From This Computer…" opens the browser\'s own picker for the same input', !!nativeChooser && await page.evaluate(() => !document.getElementById('skfp-overlay')));
const [addChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.evaluate(() => { showState('state-archive'); document.getElementById('archive-add-btn').click(); })]);
check('Add files and Choose a backup file keep the browser\'s picker (they bring files in)', !!addChooser && await page.evaluate(() => !document.getElementById('skfp-overlay')) &&
    await page.evaluate(() => document.getElementById('archive-add-input').hasAttribute('data-skfp-native') && document.getElementById('rlq-demo-file-input').hasAttribute('data-skfp-native')));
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
console.log(`\nDEMO MODE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
