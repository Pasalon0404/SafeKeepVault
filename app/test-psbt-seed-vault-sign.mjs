/**
 * test-psbt-seed-vault-sign.mjs — co-signing a multisig transaction with a
 * Seed Vault seed, on the signed screen, in the BUILT app.
 *
 * A real 2-of-3 P2WSH transaction {A, B, C} is made here and signed by A.
 * B's seed is in the Seed Vault; C is kept elsewhere. Then:
 *   1. The co-signing card names B as the Seed Vault seed and offers
 *      "Sign with Mom (B's fingerprint)", and nothing for C.
 *   2. Clicking it adds B's signature through the signer's own psbtDoSign:
 *      2 of 2 present, the seed in use is unchanged, and B's words are
 *      never on screen.
 *   3. The "keys in one place" reminder shows when this vault holds enough
 *      keys to spend (A in use + B in the Seed Vault), not otherwise.
 *   4. A Seed Vault entry whose words don't match the fingerprint signs
 *      nothing and says so.
 *   6. The transaction comes back already signed by the vault seed (A),
 *      e.g. from Sparrow for the next signature: Sign goes to the signed
 *      screen with "Sign with Mom", not to a "no new signatures" dead end.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-seed-vault-sign.mjs
 */
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as btc from '@scure/btc-signer';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

// ---- A real 2-of-3 transaction, signed by A ----
const WORDS = {
    A: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    B: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    C: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    D: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
};
const key = {};
for (const k of Object.keys(WORDS)) key[k] = HDKey.fromMasterSeed(await bip39.mnemonicToSeed(WORDS[k], ''));
const fpHex = (k) => (k.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
const H = 0x80000000, acct = [48 + H, 0 + H, 0 + H, 2 + H];
const W = [key.A, key.B, key.C];
const b58c = createBase58check(sha256);
const leaf = (k, ch, i) => k.derive("m/48'/0'/0'/2'/" + ch + '/' + i);
const sortPk = (a) => a.slice().sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q)));
function msOut(ch, i, amount) {
    const ms = btc.p2ms(2, sortPk(W.map((k) => leaf(k, ch, i).publicKey)));
    const w = btc.p2wsh(ms);
    return { script: w.script, amount, witnessScript: ms.script,
             bip32Derivation: W.map((k) => [leaf(k, ch, i).publicKey, { fingerprint: k.fingerprint, path: [...acct, ch, i] }]) };
}
const t = new btc.Transaction();
const inp = msOut(0, 0, 50_000_000n);
t.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: inp.script, amount: inp.amount }, witnessScript: inp.witnessScript, bip32Derivation: inp.bip32Derivation });
t.addOutput({ script: btc.p2wpkh(HDKey.fromMasterSeed(randomBytes(32)).publicKey).script, amount: 10_000_000n });
t.addOutput(msOut(1, 0, 39_990_000n));
t.global.xpub = W.map((k) => [b58c.decode(k.derive("m/48'/0'/0'/2'").publicExtendedKey), { fingerprint: k.fingerprint, path: acct }]);
t.signIdx(leaf(key.A, 0, 0).privateKey, 0);
const HALF = Array.from(t.toPSBT());

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.psbtCosignSeedVault === 'function' && typeof window._psbtUpdateCosignCard === 'function', null, { timeout: 30000 });

// The OS stand-ins: a Seed Vault with B (as "Mom"), no Coldcard or Trezor paired.
const setup = (o) => page.evaluate(async (o) => {
    const os = window.SafeKeepOS;
    os.seedVaultAvailable = () => true;
    os.loadSeedVault = async () => o.vault;
    os.coldcardGetPairing = async () => null;
    os.trezorGetPairing = async () => null;
    window._psbtVaultFingerprint = () => o.inUse;
    showState('state-psbt-signer');
    document.getElementById('psbt-phase-ingest').style.display = 'none';
    document.getElementById('psbt-phase-export').style.display = 'block';
    _psbtLoadedFilename = 'send-to-mom.psbt';
    _psbtIngestVia = 'flash';
    _psbtSignedBytes = new Uint8Array(o.half);
    _psbtLoadedBytes = new Uint8Array(o.half);
    _psbtCosignMessage = null;
    await _psbtUpdateCosignCard();
    const card = document.getElementById('psbt-cosign-card');
    return { text: card.textContent.replace(/\s+/g, ' '), buttons: [...card.querySelectorAll('.psbt-cosign-sv-btn')].map((b) => b.textContent), custody: !!document.getElementById('psbt-cosign-custody') };
}, o);
const FP = { A: fpHex(key.A), B: fpHex(key.B), C: fpHex(key.C) };

console.log('1. The co-signing card');
let r = await setup({ half: HALF, inUse: null, vault: [{ name: 'Mom', mnemonic: WORDS.B, fingerprint: FP.B, added: '' }] });
ck('B is named as the Seed Vault seed', r.text.includes(FP.B + ' · Seed Vault: Mom'), r.text);
ck('one button, "Sign with Mom (' + FP.B + ')", and none for C', r.buttons.length === 1 && r.buttons[0] === 'Sign with Mom (' + FP.B + ')', JSON.stringify(r.buttons));
ck('1 of 2 signatures before', /Signatures: 1 of 2/.test(r.text), r.text);
ck('the vault alone can\'t spend (only B here): no reminder', !r.custody);

console.log('2. Signing with it');
const res = await page.evaluate(async (o) => {
    const sourceBefore = _psbtKeySource;
    await psbtCosignSeedVault(o.fp);
    // With the last signature the signer finalizes the transaction.
    const tx = window.BtcMath.btcSigner.Transaction.fromPSBT(_psbtSignedBytes);
    const card = document.getElementById('psbt-cosign-card');
    return { finalized: tx.isFinal, rawTx: !!_psbtRawTxHex, msg: (document.getElementById('psbt-export-status').textContent + ' ' + card.textContent).replace(/\s+/g, ' '),
             sourceAfter: _psbtKeySource, sourceBefore, held: _psbtCosignVaultSeed,
             tempInput: document.getElementById('psbt-temp-seed-input').value, body: document.body.innerText,
             exportShown: document.getElementById('psbt-phase-export').style.display !== 'none' };
}, { fp: FP.B });
ck('2 of 2: the signer finalized the transaction, ready to broadcast', res.finalized === true && res.rawTx === true, JSON.stringify({ f: res.finalized, r: res.rawTx }));
ck('the screen says Mom\'s seed signed and all signatures are present', /Mom’s seed signed: all required signatures are present\./.test(res.msg) && /Transaction finalized!/.test(res.msg), res.msg);
ck('still on the signed screen', res.exportShown);
ck('the seed in use is unchanged, and the Seed Vault seed is dropped', res.sourceAfter === res.sourceBefore && res.held === null);
ck('B\'s words were never on screen or in the Temporary Seed field', !res.body.includes('legal winner thank year') && res.tempInput === '');

const FPD = fpHex(key.D);
r = await setup({ half: HALF, inUse: null, vault: [{ name: 'Dad', mnemonic: WORDS.D, fingerprint: FPD, added: '' }] });
ck('a Seed Vault seed that isn\'t one of the keys: no button, and the card says why, with fingerprints', r.buttons.length === 0 && r.text.includes('None of your Seed Vault seeds (Dad ' + FPD + ') is a key of this transaction that still has to sign (') && /passphrase has a different fingerprint/.test(r.text), r.text);
r = await page.evaluate(async (half) => {
    window.SafeKeepOS.seedVaultAvailable = () => false;
    _psbtSignedBytes = new Uint8Array(half); _psbtCosignMessage = null;
    await _psbtUpdateCosignCard();
    window.SafeKeepOS.seedVaultAvailable = () => true;
    return document.getElementById('psbt-cosign-card').textContent;
}, HALF);
ck('no Seed Vault in this session: the card says so', /The Seed Vault isn’t available in this session/.test(r), r);
r = await setup({ half: HALF, inUse: null, vault: [] });
ck('an empty Seed Vault: the card says so, and where to add a seed', r.buttons.length === 0 && /No seed in your Seed Vault is one of this wallet’s keys: it’s empty\. To sign here with another cosigner’s seed, add it in the Seed Vault \(Dashboard → Seed Vault\)\./.test(r.text), r.text);

console.log('3. Keys in one place');
r = await setup({ half: HALF, inUse: FP.A, vault: [{ name: 'Mom', mnemonic: WORDS.B, fingerprint: FP.B, added: '' }] });
ck('A in use + B in the Seed Vault = 2 of 3, enough to spend: reminder shown', r.custody && /holds 2 of this wallet’s 3 keys, and 2 are enough to spend/.test(r.text), r.text);

console.log('4. A Seed Vault entry that isn\'t the key it claims');
r = await setup({ half: HALF, inUse: null, vault: [{ name: 'Wrong', mnemonic: WORDS.D, fingerprint: FP.C, added: '' }] });
const bad = await page.evaluate(async (o) => {
    await psbtCosignSeedVault(o.fp);
    const st = _psbtSigningStatus(_psbtSignedBytes || _psbtLoadedBytes);
    const card = document.getElementById('psbt-cosign-card');
    return { signed: st && st.signed, msg: (card.textContent + ' ' + (document.getElementById('psbt-status') || {}).textContent).replace(/\s+/g, ' ') };
}, { fp: FP.C });
ck('nothing signed: still 1 of 2', bad.signed === 1, JSON.stringify(bad));

console.log('5. Where the signed screen opens');
// A fully signed copy: A's and C's signatures.
const full = btc.Transaction.fromPSBT(new Uint8Array(HALF));
full.signIdx(leaf(key.C, 0, 0).privateKey, 0);
const FULL = Array.from(full.toPSBT());
const opened = (bytes) => page.evaluate(async (bytes) => {
    // Hide the signed screen first, so its QR code "appears" again, as after
    // pressing Sign; then scroll the Signer's panel far down, where Sign is.
    document.getElementById('psbt-phase-export').style.display = 'none';
    await new Promise((r) => setTimeout(r, 100));
    _psbtSignedBytes = new Uint8Array(bytes);
    const top = document.getElementById('state-psbt-signer');
    const first = top.firstElementChild;
    top.scrollTop = top.scrollHeight;
    await new Promise((r) => setTimeout(r, 100));
    const before = first.getBoundingClientRect().top;
    _psbtShowExport(1, false);
    await new Promise((r) => setTimeout(r, 2000));   // the QR code is drawn, and any scrolling ends
    const qr = document.getElementById('psbt-qr-canvas').getBoundingClientRect();
    return { before, title: Math.round(first.getBoundingClientRect().top), qrTop: Math.round(qr.top), qrBottom: Math.round(qr.bottom), vh: window.innerHeight };
}, bytes);
let sc = await opened(HALF);
ck('more signatures needed: at the top of the Signer (the next signer\'s buttons), and the QR code doesn\'t pull it down',
    sc.before < -200 && Math.abs(sc.title) < 5, JSON.stringify(sc));
sc = await opened(FULL);
ck('fully signed: the QR code is brought into view instead, ready to scan',
    sc.qrTop >= 0 && sc.qrBottom <= sc.vh, JSON.stringify(sc));

console.log('6. Back from the wallet, already signed by the vault seed');
const back = await page.evaluate(async (o) => {
    window.SafeKeepOS.loadSeedVault = async () => [{ name: 'Mom', mnemonic: o.wordsB, fingerprint: o.fpB, added: '' }];
    window._psbtVaultFingerprint = () => o.fpA;
    window.SeedSession.set({ mnemonic: o.wordsA, fingerprint: o.fpA, wordCount: 12 });
    showState('state-psbt-signer');
    document.getElementById('psbt-phase-export').style.display = 'none';
    if (_psbtKeySource !== 'vault') psbtSetKeySource('vault');
    await _psbtIngestComplete(new Uint8Array(o.half), 'from-sparrow.psbt', 'qr');
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 4; i++) { const c = document.getElementById('psbt-verify-check-' + i); if (c && !c.checked) c.click(); }
    await psbtDoSign();
    await new Promise((r) => setTimeout(r, 1500));
    const card = document.getElementById('psbt-cosign-card');
    return { exportShown: document.getElementById('psbt-phase-export').style.display !== 'none',
             status: document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' '),
             err: (document.getElementById('psbt-status') || { textContent: '' }).textContent,
             buttons: [...card.querySelectorAll('.psbt-cosign-sv-btn')].map((b) => b.textContent) };
}, { half: HALF, wordsA: WORDS.A, wordsB: WORDS.B, fpA: FP.A, fpB: FP.B });
ck('Sign goes to the signed screen, not "No new signatures added"', back.exportShown && !/No new signatures added/.test(back.err), JSON.stringify(back));
ck('it says this seed already signed (1 of 2), and what to do next', /This seed has already signed this transaction \(1 of 2 signatures\)\. Add the next signature below, with a Seed Vault seed/.test(back.status), back.status);
ck('…and offers "Sign with Mom"', back.buttons.length === 1 && back.buttons[0] === 'Sign with Mom (' + FP.B + ')', JSON.stringify(back.buttons));
const done = await page.evaluate(async (fpB) => { await psbtCosignSeedVault(fpB); return { raw: !!_psbtRawTxHex, status: document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' ') }; }, FP.B);
ck('Sign with Mom: 2 of 2, finalized', done.raw && /Transaction finalized/.test(done.status), JSON.stringify(done));
const line = await page.evaluate(() => document.getElementById('psbt-sigcheck-export').textContent);
ck('under the status: "✓ Signatures checked: 2 of 2 valid, no reused nonces."', line === '✓ Signatures checked: 2 of 2 valid, no reused nonces.', line);

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-psbt-seed-vault-sign: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
