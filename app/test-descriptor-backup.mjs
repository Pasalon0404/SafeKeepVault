/**
 * test-descriptor-backup.mjs — encrypted backups of a saved wallet's
 * descriptor (BIP-138, DESCRIPTOR_BACKUP_DESIGN.md), in the BUILT app.
 * shared/bip138.js itself is tested against the official vectors in
 * test-bip138-vectors.mjs; this checks the screens.
 *
 * A 2-of-3 {A, B, C} saved as "Family". A is the seed in use.
 *   1. Making one: "Encrypted backup" only on multisig wallets; the keys
 *      that can open it named by fingerprint; a QR code; nothing in the
 *      clear; 5 secrets (decoys); "Not a seed backup"; draft label.
 *   2. Saving it to the Transfer Drive as NAME-date.bip138, and printing.
 *   3. Opening: with A (in use), with B (in use), with C from the Seed
 *      Vault; D can't, and is told what was tried; pasted text, a file,
 *      a damaged backup.
 *   4. Save as a wallet: saved under its name; already saved → said so.
 *   5. Keys that can't open it: a literal key is named; a wallet with no
 *      eligible key gets no backup; a key on an unusual path still opens
 *      it (the path is stored).
 *
 * SHOTS=dir saves screenshots. Needs `npm run build` first and a
 * Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-descriptor-backup.mjs
 */
import { existsSync } from 'node:fs';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const SHOTS = process.env.SHOTS || '';

const WORDS = {
    A: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    B: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    C: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    D: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
};
const root = {}, fp = {};
for (const k of Object.keys(WORDS)) { root[k] = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(WORDS[k], '')); fp[k] = (root[k].fingerprint >>> 0).toString(16).padStart(8, '0'); }
const keyExpr = (k, path) => `[${fp[k]}${path.replace(/^m/, '')}]${root[k].derive(path).publicExtendedKey}/<0;1>/*`;
const P48 = "m/48'/0'/0'/2'";
const DESC = `wsh(sortedmulti(2,${keyExpr('A', P48)},${keyExpr('B', P48)},${keyExpr('C', P48)}))`;
// B's key on an unusual path (BIP-45 style): only found if the backup stores it.
const DESC_ODD = `wsh(sortedmulti(2,${keyExpr('A', P48)},${keyExpr('B', "m/45'/0'/7'")}))`;
const LITERAL = '02' + Buffer.from(root.D.derive("m/84'/0'/0'/0/0").publicKey.subarray(1)).toString('hex');
const DESC_LIT = `wsh(multi(1,${keyExpr('A', P48)},${LITERAL}))`;
const DESC_NONE = `wsh(multi(1,${LITERAL},03${LITERAL.slice(2)}))`;
const SINGLE = `wpkh([${fp.A}/84'/0'/0']${root.A.derive("m/84'/0'/0'").publicExtendedKey}/<0;1>/*)`;

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.dbk_make === 'function' && window.BIP138 && window.SeedSession, null, { timeout: 30000 });

// Stand-ins: the vault's saved wallets, the Seed Vault, the Transfer Drive.
await page.evaluate(() => {
    const os = window.SafeKeepOS;
    window.__t = { written: null, vault: [], wallets: [] };
    os.saveSavedWallets = async (list) => { window.__t.wallets = list.map((w) => ({ ...w })); return { saved: true }; };
    os.loadSavedWallets = async () => window.__t.wallets.map((w) => ({ ...w }));
    os.seedVaultAvailable = () => true;
    os.loadSeedVault = async () => window.__t.vault;
    os.getPassphrase = () => '';
    window.vaultTransferDriveHandle = { getFileHandle: async (name) => ({ createWritable: async () => ({ write: async (b) => { window.__t.written = { name, bytes: Array.from(b) }; }, close: async () => {} }) }) };
});
const setSeed = (words) => page.evaluate((w) => window.SeedSession.set({ mnemonic: w, fingerprint: '', wordCount: 12 }), words);
const setWallets = (list) => page.evaluate(async (l) => {
    window.__t.wallets = l.map((x) => ({ name: x[0], descriptor: x[1], added: '' }));
    showState('state-descriptor'); desc_setMode('saved');
    await new Promise((res) => setTimeout(res, 300));
    _savedWallets = window.__t.wallets.map((w) => ({ ...w })); _descRenderSavedWallets();
}, list);

console.log('1. Making a backup');
await setSeed(WORDS.A);
await setWallets([['Family', DESC], ['Spending', SINGLE]]);
let r = await page.evaluate(async () => {
    const rows = [...document.querySelectorAll('#desc-saved-list .desc-saved-row')];
    const buttons = rows.map((row) => [...row.querySelectorAll('button')].map((b) => b.textContent));
    await dbk_make(0);
    await new Promise((res) => setTimeout(res, 300));
    const panel = document.getElementById('desc-bk-panel');
    const c = document.getElementById('dbk-qr-canvas');
    return { buttons, text: panel.textContent.replace(/\s+/g, ' '), qr: !!c && c.width > 100, b64: _dbk && _dbk.b64, bytes: _dbk && Array.from(_dbk.bytes) };
});
if (SHOTS) await page.screenshot({ path: SHOTS + '/dbk-make.png', fullPage: false });
ck('"Encrypted backup" on the multisig wallet, not on the single-sig one', r.buttons[0].includes('Encrypted backup') && !r.buttons[1].includes('Encrypted backup'), JSON.stringify(r.buttons));
ck('names the keys that can open it, by fingerprint', new RegExp(`Any of these keys can open it: ${[fp.A, fp.B, fp.C].map((x) => x.toUpperCase()).sort().join('|')}`).test(r.text) && [fp.A, fp.B, fp.C].every((x) => r.text.includes(x.toUpperCase())), r.text.slice(0, 300));
ck('a QR code of it is drawn', r.qr);
ck('labeled as a draft, and "Not a seed backup"', /BIP-138 \(draft\)/.test(r.text) && /Not a seed backup/.test(r.text));
ck('warns about xpubs a wallet company\'s server may hold', /Ledger Live and Trezor Suite/.test(r.text));
const raw = Buffer.from(r.bytes);
ck('nothing in the clear: no xpub, fingerprint or name', !raw.toString('latin1').includes('xpub') && ![fp.A, fp.B, fp.C].some((x) => raw.toString('hex').includes(x)) && !raw.toString('latin1').includes('Family'));
ck('starts with BIP138 and holds 5 secrets (3 real + 2 decoys)', raw.subarray(0, 6).toString() === 'BIP138' && raw[8] === 5, raw.subarray(0, 10).toString('hex'));

console.log('2. Saving and printing');
r = await page.evaluate(async () => {
    await dbk_saveTransfer();
    const res = document.getElementById('dbk-save-result').textContent;
    let printed = null;
    const origPrint = window.print;
    window.print = () => { printed = { cls: document.body.classList.contains('printing-dbackup'), name: document.getElementById('dbk-print-name').textContent, fps: document.getElementById('dbk-print-fps').textContent, text: document.getElementById('dbk-print-text').textContent }; };
    await dbk_print();
    await new Promise((res) => setTimeout(res, 400));
    window.print = origPrint;
    return { res, written: window.__t.written, printed, b64: _dbk.b64 };
});
ck('saved to the Transfer Drive as Family-<date>.bip138, the same bytes', /^Family-\d{4}-\d{2}-\d{2}\.bip138$/.test(r.written.name) && Buffer.from(r.written.bytes).equals(raw) && /Saved to the Transfer Drive as Family-/.test(r.res), JSON.stringify(r.written && r.written.name));
ck('print: the page has the name, the fingerprints and the text, and only it prints', r.printed && r.printed.cls && r.printed.name === 'Family' && r.printed.fps.includes(fp.B.toUpperCase()) && r.printed.text === r.b64, JSON.stringify(r.printed));
const B64 = r.b64;

console.log('3. Opening it');
const openWith = (words, vault, text) => page.evaluate(async (o) => {
    window.SeedSession.set({ mnemonic: o.words, fingerprint: '', wordCount: 12 });
    window.__t.vault = o.vault;
    document.getElementById('desc-bk-open-panel').style.display = 'block';
    const res = await dbk_openText(o.text);
    const el = document.getElementById('dbk-open-result');
    return { ok: !!res, desc: res && res.descriptor, name: res && res.name, text: el.textContent.replace(/\s+/g, ' ') };
}, { words, vault, text });
r = await openWith(WORDS.A, [], B64);
ck('A (the seed in use) opens it: the descriptor and name come back', r.ok && r.desc === DESC && r.name === 'Family' && new RegExp('Opened with the seed in use \\(' + fp.A.toUpperCase() + '\\)').test(r.text), r.text.slice(0, 200));
r = await openWith(WORDS.B, [], B64);
ck('B opens it', r.ok && r.desc === DESC);
r = await openWith(WORDS.D, [{ name: 'Mom', mnemonic: WORDS.C, fingerprint: fp.C.toUpperCase(), added: '' }], B64);
ck('C, kept in the Seed Vault, opens it (D in use can\'t)', r.ok && /Opened with Seed Vault: Mom/.test(r.text), r.text.slice(0, 200));
r = await openWith(WORDS.D, [], B64);
ck('D alone can\'t, and is told what was tried', !r.ok && /None of the seeds here is one of this wallet’s keys\. Tried the seed in use \(/.test(r.text) && /140 account paths/.test(r.text), r.text);
const bad = Buffer.from(B64, 'base64'); bad[bad.length - 4] ^= 1;
r = await openWith(WORDS.A, [], bad.toString('base64'));
ck('a damaged backup opens with nothing (its check fails)', !r.ok, r.text);
r = await openWith(WORDS.A, [], 'hello');
ck('text that isn\'t a backup is refused plainly', !r.ok && /isn’t an encrypted backup/.test(r.text), r.text);
r = await page.evaluate(async (bytes) => {
    window.SeedSession.set({ mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', fingerprint: '', wordCount: 12 });
    const input = document.getElementById('dbk-file-input');
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'Family.bip138'));
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
    await new Promise((res) => setTimeout(res, 2500));
    return document.getElementById('dbk-open-result').textContent.replace(/\s+/g, ' ');
}, Array.from(raw));
ck('a .bip138 file opens', /Opened with the seed in use/.test(r), r.slice(0, 200));

console.log('4. Save as a wallet');
r = await page.evaluate(async () => {
    _savedWallets = [];
    await dbk_saveOpened();
    const first = { list: _savedWallets.map((w) => w.name), text: document.getElementById('dbk-open-result').textContent };
    await dbk_saveOpened();
    return { first, again: document.getElementById('dbk-open-result').textContent };
});
ck('saved under its name, "Family"', JSON.stringify(r.first.list) === '["Family"]' && /Saved as “Family”/.test(r.first.text), JSON.stringify(r.first));
ck('saving it again: already saved, said so', /already saved, as “Family”/.test(r.again), r.again);

console.log('5. Keys that can\'t open it');
await setSeed(WORDS.A);
await setWallets([['Lit', DESC_LIT], ['None', DESC_NONE], ['Odd', DESC_ODD]]);
r = await page.evaluate(async () => {
    const out = {};
    await dbk_make(0); out.lit = document.getElementById('desc-bk-panel').textContent.replace(/\s+/g, ' ');
    await dbk_make(1); out.none = document.getElementById('desc-bk-panel').textContent.replace(/\s+/g, ' '); out.noneMade = !!_dbk;
    await dbk_make(2); out.odd = _dbk && _dbk.b64;
    return out;
});
ck('a plain public key is named as one that can\'t open it', /1 key of this wallet can’t open it: a plain public key/.test(r.lit), r.lit.slice(0, 300));
ck('a wallet with no key that can open it gets no backup, and is told why', !r.noneMade && /Can’t make an encrypted backup of “None”: none of this wallet’s keys can open a backup of it/.test(r.none), r.none);
r = await openWith(WORDS.B, [], r.odd);
ck('B\'s key on an unusual path (m/45\'/0\'/7\') still opens it: the path was stored', r.ok && r.desc === DESC_ODD, r.text.slice(0, 200));

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-descriptor-backup: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
