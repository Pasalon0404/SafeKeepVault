/**
 * test-psbt-nonce-check.mjs — the PSBT Signer checks every signature and its
 * nonce (NONCE_CHECK_DESIGN.md), in the BUILT app.
 *
 * Transactions are made here. Signatures with a REUSED nonce are made by
 * hand (r, s computed from a fixed k), and the test then recovers the
 * private key from the two signatures, to show the danger is real.
 *
 *   1. The checker:
 *      - normal signatures (P2WPKH, two inputs from one key): all valid, no reuse;
 *      - one key, one nonce, two inputs: ECDSA (P2WPKH, P2WSH 2-of-3) and
 *        Schnorr (P2TR): reuse found, naming the key's fingerprint;
 *      - a signature with a byte changed: invalid;
 *      - a finalized input carrying a reused nonce: still found.
 *   2. The screens:
 *      - all fine: one quiet line under Details;
 *      - a reused nonce: a red warning on Review; on Send back the QR code is
 *        held back until "Show it anyway";
 *      - an invalid signature: an amber warning, and the transaction isn't
 *        finalized with it.
 *   3. The history across transactions:
 *      - the same nonce in a later transaction is found;
 *      - loading the same transaction again is not a reuse;
 *      - 20 or more signatures by one key: a quiet note about address reuse;
 *      - stored as hashes only (no key, nonce or message in the clear).
 *
 * SHOTS=dir saves screenshots there. Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-nonce-check.mjs
 */
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as btc from '@scure/btc-signer';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';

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

// ---- Hand-made signatures with a chosen nonce ----
const N = secp256k1.Point.CURVE ? secp256k1.Point.CURVE().n : 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = secp256k1.Point.BASE;
const mod = (a) => ((a % N) + N) % N;
const inv = (a) => { let [r0, r1, s0, s1] = [mod(a), N, 1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return mod(s0); };
const big = (b) => BigInt('0x' + Buffer.from(b).toString('hex'));
const b32 = (x) => Uint8Array.from(Buffer.from(x.toString(16).padStart(64, '0'), 'hex'));
function ecdsaWithK(hash, priv, k) {
    const r = mod(G.multiply(k).toAffine().x), z = big(hash), d = big(priv);
    let s = mod(inv(k) * (z + r * d));
    if (s > N / 2n) s = N - s;
    return { der: new secp256k1.Signature(r, s).toBytes('der'), r, s, z };
}
const tagged = (tag, ...m) => schnorr.utils.taggedHash(tag, ...m);
function schnorrWithK(msg, priv, k) {
    let d = big(priv); const P = G.multiply(d); if (P.toAffine().y & 1n) d = N - d;
    const R = G.multiply(k); if (R.toAffine().y & 1n) k = N - k;
    const rx = b32(R.toAffine().x), px = b32(P.toAffine().x);
    const e = mod(big(tagged('BIP0340/challenge', rx, px, msg)));
    const s = mod(k + e * d);
    return { sig: Uint8Array.from([...rx, ...b32(s)]), e, s, dEven: d };
}

// ---- Keys ----
const seedKey = (words) => HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(words, ''));
const A = seedKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
const B = seedKey('legal winner thank year wave sausage worth useful legal winner thank yellow');
const C = seedKey('letter advice cage absurd amount doctor acoustic avoid letter advice cage above');
const fpHex = (k) => (k.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
const H = 0x80000000;
const dest = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

// P2WPKH, two inputs from the same address (A's m/84'/0'/0'/0/0).
function wpkhTx() {
    const k = A.derive("m/84'/0'/0'/0/0");
    const t = new btc.Transaction();
    const out = btc.p2wpkh(k.publicKey);
    for (const n of [0, 1]) t.addInput({ txid: randomBytes(32), index: n, witnessUtxo: { script: out.script, amount: 50_000n },
        bip32Derivation: [[k.publicKey, { fingerprint: A.fingerprint, path: [84 + H, H, H, 0, 0] }]] });
    t.addOutputAddress(dest, 90_000n, btc.NETWORK);
    return { t, k, out };
}
function wpkhSighash(t, i, out) { return t.preimageWitnessV0(i, btc.OutScript.encode({ type: 'pkh', hash: out.hash }), 1, 50_000n); }

const cases = {};
{ // normal signatures
    const { t, k } = wpkhTx(); t.signIdx(k.privateKey, 0); t.signIdx(k.privateKey, 1);
    cases.normal = Array.from(t.toPSBT());
}
let recoveredEcdsa = false;
{ // ECDSA: the same k on both inputs
    const { t, k, out } = wpkhTx(); const kk = big(randomBytes(32)) % N;
    const s0 = ecdsaWithK(wpkhSighash(t, 0, out), k.privateKey, kk), s1 = ecdsaWithK(wpkhSighash(t, 1, out), k.privateKey, kk);
    t.updateInput(0, { partialSig: [[k.publicKey, Uint8Array.from([...s0.der, 1])]] }, true);
    t.updateInput(1, { partialSig: [[k.publicKey, Uint8Array.from([...s1.der, 1])]] }, true);
    cases.ecdsaReuse = Array.from(t.toPSBT());
    // Anyone holding both signatures can do this:
    for (const [a, b] of [[s0.s, s1.s], [s0.s, N - s1.s], [N - s0.s, s1.s], [N - s0.s, N - s1.s]]) {
        const kGuess = mod((s0.z - s1.z) * inv(a - b));
        const d = mod((a * kGuess - s0.z) * inv(s0.r));
        if (Buffer.from(b32(d)).equals(Buffer.from(k.privateKey))) recoveredEcdsa = true;
    }
    // A byte changed in one signature.
    const bad = Uint8Array.from([...s0.der, 1]); bad[bad.length - 3] ^= 1;
    const t2 = wpkhTx();
    const signed = btc.Transaction.fromPSBT(t2.t.toPSBT()); signed.signIdx(t2.k.privateKey, 1);
    const sig1 = signed.getInput(1).partialSig[0][1].slice(); sig1[10] ^= 1;
    t2.t.signIdx(t2.k.privateKey, 0);
    t2.t.updateInput(1, { partialSig: [[t2.k.publicKey, sig1]] }, true);
    cases.invalid = Array.from(t2.t.toPSBT());
    // The reused pair, finalized.
    const tf = btc.Transaction.fromPSBT(t.toPSBT()); tf.finalize();
    cases.finalizedReuse = Array.from(tf.toPSBT());
}
let recoveredSchnorr = false;
{ // Schnorr: a key-path Taproot output, the same k on two inputs
    const k = A.derive("m/86'/0'/0'/0/0");
    const xonly = schnorr.getPublicKey(k.privateKey);
    const script = Uint8Array.from([0x51, 0x20, ...xonly]);
    const t = new btc.Transaction();
    for (const n of [0, 1]) t.addInput({ txid: randomBytes(32), index: n, witnessUtxo: { script, amount: 50_000n },
        tapBip32Derivation: [[xonly, { hashes: [], der: { fingerprint: A.fingerprint, path: [86 + H, H, H, 0, 0] } }]] });
    t.addOutputAddress(dest, 90_000n, btc.NETWORK);
    const sh = (i) => t.preimageWitnessV1(i, [script, script], 0, [50_000n, 50_000n]);
    const kk = big(randomBytes(32)) % N;
    const s0 = schnorrWithK(sh(0), k.privateKey, kk), s1 = schnorrWithK(sh(1), k.privateKey, kk);
    t.updateInput(0, { tapKeySig: s0.sig }, true);
    t.updateInput(1, { tapKeySig: s1.sig }, true);
    cases.schnorrReuse = Array.from(t.toPSBT());
    const d = mod((s0.s - s1.s) * inv(s0.e - s1.e));
    recoveredSchnorr = d === s0.dEven;
}
{ // P2WSH 2-of-3 {A, B, C}: A uses one k on both inputs, B signs normally
    const leaf = (x, i) => x.derive("m/48'/0'/0'/2'/0/" + i);
    const ms = (i) => btc.p2ms(2, [A, B, C].map((x) => leaf(x, i).publicKey).sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q))));
    const t = new btc.Transaction();
    const m0 = ms(0), w0 = btc.p2wsh(m0);
    for (const n of [0, 1]) t.addInput({ txid: randomBytes(32), index: n, witnessUtxo: { script: w0.script, amount: 50_000n }, witnessScript: m0.script,
        bip32Derivation: [A, B, C].map((x) => [leaf(x, 0).publicKey, { fingerprint: x.fingerprint, path: [48 + H, H, H, 2 + H, 0, 0] }]) });
    t.addOutputAddress(dest, 90_000n, btc.NETWORK);
    const kk = big(randomBytes(32)) % N;
    for (const n of [0, 1]) {
        const h = t.preimageWitnessV0(n, m0.script, 1, 50_000n);
        const s = ecdsaWithK(h, leaf(A, 0).privateKey, kk);
        t.updateInput(n, { partialSig: [[leaf(A, 0).publicKey, Uint8Array.from([...s.der, 1])]] }, true);
        t.signIdx(leaf(B, 0).privateKey, n);
    }
    cases.multisigReuse = Array.from(t.toPSBT());
}

{ // 2-of-3 where B's signature on part 1 has a byte changed; A (SafeKeep) still to sign
    const leaf = (x, i) => x.derive("m/48'/0'/0'/2'/0/" + i);
    const m0 = btc.p2ms(2, [A, B, C].map((x) => leaf(x, 0).publicKey).sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q))));
    const w0 = btc.p2wsh(m0);
    const mk = () => { const t = new btc.Transaction();
        for (const n of [0, 1]) t.addInput({ txid: Buffer.alloc(32, 7 + n), index: n, witnessUtxo: { script: w0.script, amount: 50_000n }, witnessScript: m0.script,
            bip32Derivation: [A, B, C].map((x) => [leaf(x, 0).publicKey, { fingerprint: x.fingerprint, path: [48 + H, H, H, 2 + H, 0, 0] }]) });
        t.addOutputAddress(dest, 90_000n, btc.NETWORK); return t; };
    const good = mk(); good.signIdx(leaf(B, 0).privateKey, 0);
    const bsig = good.getInput(0).partialSig[0][1].slice(); bsig[12] ^= 1;
    const t = mk(); t.signIdx(leaf(B, 0).privateKey, 1);
    t.updateInput(0, { partialSig: [[leaf(B, 0).publicKey, bsig]] }, true);
    cases.badCosigner = Array.from(t.toPSBT());
}
{ // Two different transactions, one key, one nonce (reuse across transactions)
    const kk = big(randomBytes(32)) % N;
    for (const name of ['acrossA', 'acrossB']) {
        const { t, k, out } = wpkhTx();
        const s0 = ecdsaWithK(wpkhSighash(t, 0, out), k.privateKey, kk);
        t.updateInput(0, { partialSig: [[k.publicKey, Uint8Array.from([...s0.der, 1])]] }, true);
        cases[name] = Array.from(t.toPSBT());
    }
    cases.keyHex = Buffer.from(A.derive("m/84'/0'/0'/0/0").publicKey).toString('hex');
}

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window._psbtCheckSignatures === 'function' && window.BtcMath, null, { timeout: 30000 });

const check = (bytes) => page.evaluate((b) => {
    const r = _psbtCheckSignatures(new Uint8Array(b));
    return r && { checked: r.checked, valid: r.valid, invalid: r.invalid, reused: r.reused, unchecked: r.unchecked, records: r.records.length };
}, bytes);

console.log('1. The checker');
ck('a hand-made reused ECDSA nonce really gives the private key away (test sanity)', recoveredEcdsa);
ck('a hand-made reused Schnorr nonce really gives the private key away (test sanity)', recoveredSchnorr);
let r = await check(cases.normal);
ck('normal signatures, two inputs from one key: 2 of 2 valid, no reuse', r && r.checked === 2 && r.valid === 2 && !r.reused.length && !r.invalid.length, JSON.stringify(r));
r = await check(cases.ecdsaReuse);
ck('ECDSA (P2WPKH): one nonce on two inputs is found, with the key\'s fingerprint', r && r.reused.length === 1 && r.reused[0].fp === fpHex(A) && r.reused[0].inputs.length === 2, JSON.stringify(r));
r = await check(cases.multisigReuse);
ck('ECDSA (P2WSH 2-of-3): A\'s reused nonce found; B\'s signatures fine', r && r.valid === 4 && r.reused.length === 1 && r.reused[0].fp === fpHex(A), JSON.stringify(r));
r = await check(cases.schnorrReuse);
ck('Schnorr (P2TR key path): one nonce on two inputs is found', r && r.valid === 2 && r.reused.length === 1 && r.reused[0].fp === fpHex(A), JSON.stringify(r));
r = await check(cases.invalid);
ck('a signature with a byte changed: 1 invalid, on input 1', r && r.invalid.length === 1 && r.invalid[0].input === 1 && r.valid === 1, JSON.stringify(r));
r = await check(cases.finalizedReuse);
ck('a finalized transaction carrying the reused nonce: still found', r && r.reused.length === 1 && r.valid === 2, JSON.stringify(r));

// ---- On screen ----
const load = (bytes, words, fp) => page.evaluate(async (o) => {
    window.SafeKeepOS.coldcardGetPairing = async () => null; window.SafeKeepOS.trezorGetPairing = async () => null;
    window.SeedSession.set({ mnemonic: o.words, fingerprint: o.fp, wordCount: 12 });
    showState('state-psbt-signer');
    if (_psbtKeySource !== 'vault') psbtSetKeySource('vault');
    await _psbtIngestComplete(new Uint8Array(o.bytes), 'tx.psbt', 'flash');
    await new Promise((r) => setTimeout(r, 1200));
    const t = (id) => (document.getElementById(id) || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim();
    return { warn: t('psbt-sigcheck-review'), details: t('psbt-review-fee'),
             red: document.querySelectorAll('#psbt-sigcheck-review .psbt-sigcheck-reused').length,
             amber: document.querySelectorAll('#psbt-sigcheck-review .psbt-sigcheck-invalid').length };
}, { bytes, words, fp });
const WA = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const reset = () => page.evaluate(() => { _psbtSigHistory = []; window.SafeKeepOS.saveSignatureHistory([]); });

console.log('2. On screen');
await reset();
r = await load(cases.normal, WA, fpHex(A));
ck('all fine: one quiet line under Details, no warning', /Signatures checked\s*✓ 2 of 2 valid, no reused nonces/.test(r.details) && r.red === 0 && r.amber === 0 && r.warn === '', JSON.stringify(r));
await reset();
r = await load(cases.ecdsaReuse, WA, fpHex(A));
if (SHOTS) { await page.evaluate(() => { document.getElementById('state-psbt-signer').scrollTop = 0; }); await page.screenshot({ path: SHOTS + '/nonce-review.png' }); }
ck('a reused nonce: a red "Don\'t send this transaction" on Review, naming the key and parts', r.red === 1 && /Don’t send this transaction\. Key 73C5DA0A \(the seed in use here\) signed parts 1 and 2 of it with the same secret number/.test(r.warn), r.warn);
const held = await page.evaluate(async (b) => {
    document.getElementById('psbt-phase-review').style.display = 'none';
    document.getElementById('psbt-phase-export').style.display = 'block';
    _psbtSignedBytes = new Uint8Array(b);
    await _psbtShowSigCheck('export', _psbtSignedBytes);
    const card = document.getElementById('psbt-sendback-card');
    const before = { hidden: card.style.display === 'none', text: document.getElementById('psbt-sigcheck-export').textContent };
    psbtNonceShowAnyway();
    await new Promise((r) => setTimeout(r, 300));
    return { before, after: card.style.display !== 'none', note: document.getElementById('psbt-sigcheck-export').textContent };
}, cases.ecdsaReuse);
ck('a reused nonce: no green check on the line', !/✓/.test(held.before.text), held.before.text);
ck('Send back: the QR code and files are held back, with "Show it anyway" under Advanced', held.before.hidden && /Show it anyway/.test(held.before.text), JSON.stringify(held.before));
ck('…and only the one warning: this transaction\'s own signatures, seen on Review, aren\'t "an earlier transaction"', !/earlier transaction/.test(held.before.text), held.before.text);
ck('"Show it anyway" shows them, still saying not to broadcast', held.after && /Don’t broadcast it/.test(held.note), held.note);
if (SHOTS) { await page.evaluate(async () => { _psbtNonceShowAnyway = false; await _psbtShowSigCheck('export', _psbtSignedBytes); document.getElementById('state-psbt-signer').scrollTop = 0; }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + '/nonce-sendback.png' }); }

await reset();
r = await load(cases.badCosigner, WA, fpHex(A));
ck('a cosigner\'s bad signature: an amber warning on Review, naming the part and key', r.amber === 1 && new RegExp('part 1, key ' + fpHex(B)).test(r.warn), r.warn);
const signed = await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) { const c = document.getElementById('psbt-verify-check-' + i); if (c && !c.checked) c.click(); }
    await psbtDoSign();
    await new Promise((r) => setTimeout(r, 1500));
    const tx = window.BtcMath.btcSigner.Transaction.fromPSBT(_psbtSignedBytes);
    return { raw: !!_psbtRawTxHex, fin0: !!tx.getInput(0).finalScriptWitness, fin1: !!tx.getInput(1).finalScriptWitness,
             status: document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' '),
             amber: document.querySelectorAll('#psbt-sigcheck-export .psbt-sigcheck-invalid').length };
});
ck('after SafeKeep signs: the part with the bad signature isn\'t finalized; the other is', !signed.raw && !signed.fin0 && signed.fin1 && !/Transaction finalized/.test(signed.status), JSON.stringify(signed));
ck('…and the signed screen still shows the amber warning', signed.amber === 1, JSON.stringify(signed));

console.log('3. Across transactions');
await reset();
r = await load(cases.acrossA, WA, fpHex(A));
ck('the first transaction alone: no warning', r.red === 0, r.warn);
r = await load(cases.acrossA, WA, fpHex(A));
ck('the same transaction loaded again: not a reuse', r.red === 0, r.warn);
r = await load(cases.acrossB, WA, fpHex(A));
ck('a later transaction with the same key and nonce: "in an earlier transaction SafeKeep saw", naming the key', r.red === 1 && /Key 73C5DA0A \(the seed in use here\) used the same secret number \(nonce\) in an earlier transaction SafeKeep saw/.test(r.warn), r.warn);
const stored = await page.evaluate(async () => {
    // What would be saved to the vault (the test page has no vault mounted).
    let sent = null; const os = window.SafeKeepOS, orig = os.saveSignatureHistory;
    os.saveSignatureHistory = async (l) => { sent = l; return { saved: true }; };
    _psbtRememberSigs([['0'.repeat(32), '1'.repeat(32), '2'.repeat(32)]]);
    os.saveSignatureHistory = orig;
    return JSON.stringify(sent.slice(0, -1));
});
const rHex = (() => { const t = btc.Transaction.fromPSBT(new Uint8Array(cases.acrossA)); const der = t.getInput(0).partialSig[0][1]; return Buffer.from(der.subarray(5, 5 + der[3])).toString('hex'); })();
ck('stored as 16-byte tags only: no public key or nonce in the clear', JSON.parse(stored).length === 2 && !stored.includes(cases.keyHex) && !stored.includes(rHex.slice(-40)) && /^\[\["[0-9a-f]{32}","[0-9a-f]{32}","[0-9a-f]{32}"\]/.test(stored), stored.slice(0, 200));
await reset();
await page.evaluate((key) => { const k = _psbtSigTag('sig-key', key); for (let i = 0; i < 19; i++) _psbtSigHistory.push([k, 'a'.repeat(31) + (i % 10), i.toString(16).padStart(32, '0')]); }, cases.keyHex);
r = await load(cases.normal, WA, fpHex(A));
ck('20 or more signatures by one key: a quiet note about using a new address', /has made 21 signatures in transactions SafeKeep has seen/.test(r.warn) && r.red === 0, r.warn);

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-psbt-nonce-check: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
