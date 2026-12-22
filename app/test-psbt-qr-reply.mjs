/**
 * test-psbt-qr-reply.mjs — a QR hardware wallet's signed reply, in the BUILT app.
 *
 * SeedSigner sends back only its signatures; Krux sends a shortened
 * transaction that also carries SafeKeep's own signature. SafeKeep adds the
 * valid signatures to the transaction it is co-signing and finishes it.
 *   1. The signed screen offers it, with the animated UR code.
 *   2. Both kinds of reply (and one with finished inputs) complete the
 *      transaction, and the finished transaction's signatures are valid.
 *   3. Nothing else is taken from a reply: another transaction, a bad
 *      signature, a different SIGHASH, a stranger's key, no signature, or
 *      one already here change nothing.
 *   4. 3-of-3: one reply is not enough, and the next one finishes it.
 *   5. "Load Different" and coming back still works; signatures alone, with
 *      no transaction to add them to, are explained.
 *   6. An already fully signed transaction is finished, not called an error.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-qr-reply.mjs
 */
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as btc from '@scure/btc-signer';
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
const leaf = (k, ch, i) => k.derive("m/48'/0'/0'/2'/" + ch + '/' + i);
const sortPk = (a) => a.slice().sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q)));
function msOut(m, ch, i, amount) {
    const ms = btc.p2ms(m, sortPk(W.map((k) => leaf(k, ch, i).publicKey)));
    const w = btc.p2wsh(ms);
    return { script: w.script, amount, witnessScript: ms.script,
             bip32Derivation: W.map((k) => [leaf(k, ch, i).publicKey, { fingerprint: k.fingerprint, path: [...acct, ch, i] }]) };
}
const PAY = btc.p2wpkh(HDKey.fromMasterSeed(randomBytes(32)).publicKey).script;
/** A two-input transaction; `full` leaves out nothing, else only the unsigned transaction. */
function plan(m) { return { m, txids: [randomBytes(32), randomBytes(32)] }; }
function build(p, full, pay = 10_000_000n) {
    const t = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    p.txids.forEach((txid, i) => {
        const x = msOut(p.m, 0, i, 50_000_000n);
        t.addInput(full ? { txid, index: i, witnessUtxo: { script: x.script, amount: x.amount }, witnessScript: x.witnessScript, bip32Derivation: x.bip32Derivation } : { txid, index: i });
    });
    t.addOutput({ script: PAY, amount: pay });
    const c = msOut(p.m, 1, 0, 89_990_000n);
    t.addOutput(full ? c : { script: c.script, amount: c.amount });
    return t;
}
const sign = (t, k, only) => { [0, 1].forEach((i) => { if (only === undefined || only === i) t.signIdx(leaf(k, 0, i).privateKey, i); }); return t; };
/** Only signatures, as SeedSigner sends them. */
function sigsOnly(p, k, change) {
    const s = sign(build(p, true), k), t = build(p, false);
    [0, 1].forEach((i) => t.updateInput(i, { partialSig: s.getInput(i).partialSig.map(([pk, sig]) => change ? change([pk, sig], i) : [pk, sig]) }, true));
    return Array.from(t.toPSBT());
}
/** No derivations, but everything else, and every signature, as Krux sends it. */
function shortened(p, keys) {
    const s = build(p, true); keys.forEach((k) => sign(s, k));
    const t = build(p, false);
    [0, 1].forEach((i) => { const x = s.getInput(i); t.updateInput(i, { witnessUtxo: x.witnessUtxo, witnessScript: x.witnessScript, partialSig: x.partialSig }, true); });
    return Array.from(t.toPSBT());
}
const bytesOf = (t) => Array.from(t.toPSBT());
const P = plan(2);
const UNSIGNED = bytesOf(build(P, true));

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.psbtReplyOpen === 'function', null, { timeout: 30000 });
await page.evaluate(() => {
    const os = window.SafeKeepOS;
    os.seedVaultAvailable = () => false;
    os.coldcardGetPairing = async () => null;
    os.trezorGetPairing = async () => null;
    showState('state-psbt-signer');
});

const state = () => page.evaluate(() => {
    const vis = (id) => { const e = document.getElementById(id); return !!e && e.offsetParent !== null; };
    const txt = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
    const chk = _psbtSignedBytes ? _psbtCheckSignatures(_psbtSignedBytes) : null;
    return { exportShown: vis('psbt-phase-export'), reviewShown: vis('psbt-phase-review'), ingestShown: vis('psbt-phase-ingest'),
             replyShown: vis('psbt-reply-card'), offer: vis('psbt-cosign-qr-btn'), sendback: vis('psbt-sendback-card'),
             raw: _psbtRawTxHex, rawShown: vis('psbt-rawtx-card'), status: txt('psbt-export-status'), card: txt('psbt-cosign-card'),
             reply: txt('psbt-reply-status'), top: txt('psbt-status'), fmt: _psbtQrFormat,
             valid: chk && chk.valid, invalid: chk && chk.invalid.length, bytes: _psbtSignedBytes ? Array.from(_psbtSignedBytes) : null };
});
const load = (bytes) => page.evaluate(async (b) => { await _psbtIngestComplete(new Uint8Array(b), 'send.psbt', 'file'); }, bytes);
/** Load, and sign with A through the signer itself. */
async function start(bytes = UNSIGNED, words = WORDS.A) {
    await page.evaluate(() => { _psbtPending = null; psbtResetToIngest(); });
    await load(bytes);
    await page.evaluate(async (w) => {
        psbtSetKeySource('temp');
        document.getElementById('psbt-temp-seed-input').value = w;
        await psbtDoSign();
    }, words);
    await page.waitForTimeout(150);
    return state();
}
/** The reply, through the scan path (the camera itself is not started). */
async function reply(bytes) {
    await page.evaluate((b) => {
        _psbtCameraTarget = 'reply'; _psbtScanProcessing = false;
        _psbtOnQrScanned(window.Buffer.from(b).toString('base64'));
    }, bytes);
    await page.waitForTimeout(150);
    return state();
}
/** The finished transaction spends the same coins to the same places, with 2 (or m) signatures an input. */
function finished(hex, p) {
    const got = btc.Transaction.fromRaw(Buffer.from(hex, 'hex'), { allowUnknownInputs: true, allowUnknownOutputs: true });
    const want = build(p, true);
    return got.id === want.id && [0, 1].every((i) => {
        const w = got.getInput(i).finalScriptWitness;
        return w.length === p.m + 2 && w[0].length === 0 && Buffer.compare(Buffer.from(w[p.m + 1]), Buffer.from(want.getInput(i).witnessScript)) === 0;
    });
}

console.log('1. The signed screen offers it');
let s = await start();
ck('A signed: 1 of 2, and the offer is there', s.exportShown && /Signatures: 1 of 2/.test(s.card) && s.offer, s.card);
await page.click('#psbt-cosign-qr-btn');
s = await state();
ck('it opens the steps, and the QR code is animated UR', s.replyShown && s.fmt === 'ur', JSON.stringify([s.replyShown, s.fmt]));
await page.evaluate(() => { const c = document.getElementById('psbt-reply-camera'); c.appendChild(document.getElementById('psbt-camera-wrap')); });
await page.evaluate(async () => { SKScanner.create = () => ({ start: async () => {}, stop() {} }); await psbtReplyScan(); });
ck('the camera view opens inside the steps', await page.evaluate(() => document.getElementById('psbt-reply-camera').contains(document.getElementById('psbt-camera-wrap')) && document.getElementById('psbt-camera-wrap').offsetParent !== null));
await page.click('#psbt-camera-wrap button');
ck('Cancel Scan ends it', await page.evaluate(() => _psbtCameraTarget === 'psbt' && document.getElementById('psbt-camera-wrap').offsetParent === null));

console.log('2. Replies that finish the transaction');
for (const [name, bytes] of [
    ['only signatures (SeedSigner)', sigsOnly(P, key.B)],
    ['a shortened transaction with both signatures (Krux)', shortened(P, [key.A, key.B])],
    ['finished inputs', (() => { const t = build(P, true); sign(t, key.A); sign(t, key.B); t.finalize(); return bytesOf(t); })()],
]) {
    s = await start();
    s = await reply(bytes);
    ck(name + ': complete, all four signatures valid', s.exportShown && !s.reviewShown && s.valid === 4 && s.invalid === 0 && /Signatures: 2 of 2/.test(s.card), JSON.stringify([s.valid, s.invalid, s.card, s.reply]));
    ck(name + ': the finished transaction is right, and shown', !!s.raw && s.rawShown && finished(s.raw, P), String(s.raw).slice(0, 60));
    ck(name + ': says whose signature was added', s.card.includes('Signature added (' + fpHex(key.B) + ')'), s.card);
}

console.log('3. Replies that change nothing');
const flip = (sig) => { const x = Uint8Array.from(sig); x[x.length - 5] ^= 1; return x; };
const other = plan(2);
const strange = (() => { const t = build(P, false); const x = sign(build(P, true), key.B); const d = leaf(key.D, 0, 0).publicKey;
    [0, 1].forEach((i) => t.updateInput(i, { partialSig: [[d, x.getInput(i).partialSig[0][1]]] }, true)); return bytesOf(t); })();
for (const [name, bytes, want] of [
    ['another transaction', sigsOnly(other, key.B), /different transaction/],
    ['the same coins, another amount', bytesOf(sign(build(P, true, 9_000_000n), key.B)), /different transaction/],
    ['a bad signature on one input', sigsOnly(P, key.B, ([pk, sig], i) => [pk, i === 1 ? flip(sig) : sig]), /isn’t valid for this transaction/],
    ['another SIGHASH', sigsOnly(P, key.B, ([pk, sig]) => { const x = Uint8Array.from(sig); x[x.length - 1] = 0x83; return [pk, x]; }), /isn’t valid for this transaction/],
    ['a key that isn’t in the wallet', strange, /isn’t valid for this transaction/],
    ['SafeKeep’s own signature back', sigsOnly(P, key.A), /already has the signatures/],
    ['no signature', UNSIGNED, /no signature in it/],
]) {
    const before = await start();
    await page.click('#psbt-cosign-qr-btn');
    s = await reply(bytes);
    ck(name + ': said, and nothing changed', want.test(s.reply) && s.exportShown && !s.raw && JSON.stringify(s.bytes) === JSON.stringify(before.bytes), JSON.stringify([s.reply, s.raw, s.exportShown]));
}

console.log('4. Three signatures needed');
const P3 = plan(3);
s = await start(bytesOf(build(P3, true)));
s = await reply(sigsOnly(P3, key.B));
ck('2 of 3: one more is needed, not finished', /Signatures: 2 of 3/.test(s.card) && /One more signature is needed/.test(s.status) && !s.raw && !s.rawShown, s.status + ' | ' + s.card);
s = await reply(sigsOnly(P3, key.C));
ck('3 of 3: finished', !!s.raw && finished(s.raw, P3), s.card);

console.log('5. Coming back by the loading screen');
await start();
await page.evaluate(() => psbtResetToIngest());
await load(sigsOnly(P, key.B));
s = await state();
ck('after Load Different, the reply still finds its transaction', !!s.raw && finished(s.raw, P) && s.exportShown && !s.ingestShown, JSON.stringify([s.top, s.exportShown]));
await start();
await page.evaluate(() => psbtResetToIngest());
await load(bytesOf(sign(build(P, true), key.B)));
s = await state();
ck('a whole copy signed by B joins the one A signed: finished, no seed needed again', !!s.raw && finished(s.raw, P) && s.card.includes('Signature added (' + fpHex(key.B) + ')'), s.card);
await page.evaluate(() => { _psbtPending = null; psbtResetToIngest(); });
await load(sigsOnly(P, key.B));
s = await state();
ck('signatures alone, with nothing to add them to: explained, not reviewed', !s.reviewShown && !s.exportShown && /only signatures, not the transaction/.test(s.top), s.top);
await start();
await page.evaluate(() => psbtResetToIngest());
await load(bytesOf(build(other, true)));
s = await state();
ck('another transaction loads for review as before', s.reviewShown && !s.exportShown);

console.log('6. Already fully signed');
s = await start(shortened(P, [key.B, key.C]));
ck('finished without another signature, and says so', !!s.raw && finished(s.raw, P) && /already had every signature it needs/.test(s.status), s.status + ' | ' + s.top);
s = await start(shortened(P, [key.B]).slice());
ck('one of two, nothing naming this seed: still not finished', !s.raw, s.status);

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
