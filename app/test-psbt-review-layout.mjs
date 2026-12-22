/**
 * test-psbt-review-layout.mjs — the PSBT Signer's Review step layout
 * (Dec 2026), in the BUILT app: routine detail folds into one line, and
 * anything that needs attention opens by itself.
 *
 * A real 2-of-3 P2WSH transaction {A, B, C} with verified change; A is the
 * vault seed.
 *   1. Routine (A matches): the fee once, in the summary with its rate; no
 *      "always cross-reference" banner; the destination's amount on one
 *      line and its QR code folded; the verified change on one folded line;
 *      fee rate / lock time / replace-by-fee folded; the Signing Key card
 *      shows the match, with "another seed" and "Advanced" folded; the Sign
 *      bar stays in view at the bottom of the Signer.
 *   2. A lock time in the future opens the Details line.
 *   3. A seed that doesn't match opens "another seed" and "Advanced" (Force
 *      Sign).
 *   4. Choosing Temporary Seed opens "another seed" (its word boxes).
 *   5. After the first signature: "Your signature is added. One more
 *      signature is needed" (not "2 signature(s) added" for 2 inputs), said
 *      once (not again in the co-signing card).
 *   6. The Send back step: one "Send it back to your wallet" card; QR code
 *      settings (format, density, speed) folded below the QR code; files in
 *      one row ("Or save it as a file"), no "Fallback Export" card; once
 *      fully signed, the raw transaction folded, and a .txt file in the row.
 *
 * SHOTS=dir saves screenshots there. Needs `npm run build` first and a
 * Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-psbt-review-layout.mjs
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
const SHOTS = process.env.SHOTS || '';

const WORDS = {
    A: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    B: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    C: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    D: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
};
const key = {};
for (const k of Object.keys(WORDS)) key[k] = HDKey.fromMasterSeed(await bip39.mnemonicToSeed(WORDS[k], ''));
const fpHex = (k) => (k.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
const H = 0x80000000, acct = [48 + H, 0 + H, 0 + H, 2 + H], W = [key.A, key.B, key.C];
const b58c = createBase58check(sha256);
const leaf = (k, ch, i) => k.derive("m/48'/0'/0'/2'/" + ch + '/' + i);
const sortPk = (a) => a.slice().sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q)));
function msOut(ch, i, amount) {
    const ms = btc.p2ms(2, sortPk(W.map((k) => leaf(k, ch, i).publicKey)));
    const w = btc.p2wsh(ms);
    return { script: w.script, amount, witnessScript: ms.script,
             bip32Derivation: W.map((k) => [leaf(k, ch, i).publicKey, { fingerprint: k.fingerprint, path: [...acct, ch, i] }]) };
}
function makePsbt(lockTime) {
    const t = new btc.Transaction(lockTime ? { lockTime } : {});
    for (const n of [0, 1]) {
        const inp = msOut(0, n, 30_000_000n);
        t.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: inp.script, amount: inp.amount }, witnessScript: inp.witnessScript, bip32Derivation: inp.bip32Derivation,
                     sequence: lockTime ? 0xfffffffd : 0xffffffff });
    }
    t.addOutputAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 25_000_000n, btc.NETWORK);
    t.addOutput(msOut(1, 0, 34_985_000n));
    t.global.xpub = W.map((k) => [b58c.decode(k.derive("m/48'/0'/0'/2'").publicExtendedKey), { fingerprint: k.fingerprint, path: acct }]);
    return Array.from(t.toPSBT());
}

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window._psbtIngestComplete === 'function' && window.SeedSession, null, { timeout: 30000 });

const load = (o) => page.evaluate(async (o) => {
    window.SafeKeepOS.coldcardGetPairing = async () => null; window.SafeKeepOS.trezorGetPairing = async () => null;
    window.SeedSession.set({ mnemonic: o.seed, fingerprint: o.fp, wordCount: 12 });
    showState('state-psbt-signer');
    if (_psbtKeySource !== 'vault') psbtSetKeySource('vault');
    document.getElementById('psbt-passphrase').value = '';
    await _psbtIngestComplete(new Uint8Array(o.psbt), 'send-to-mom.psbt', 'flash');
    await new Promise((r) => setTimeout(r, 1500));
    const st = document.getElementById('state-psbt-signer');
    st.scrollTop = 0;
    const q = (sel) => document.querySelector(sel);
    const open = (id) => !!(document.getElementById(id) && document.getElementById(id).open);
    const outs = document.getElementById('psbt-review-outputs');
    const fee = document.getElementById('psbt-review-fee');
    return {
        outsText: outs.textContent.replace(/\s+/g, ' '),
        feeText: fee.textContent.replace(/\s+/g, ' '),
        trustBanner: !!q('#psbt-trust-banner'),
        qrFolded: !!q('.psbt-verify-card__qrbox') && !q('.psbt-verify-card__qrbox').open && !!q('.psbt-verify-card__qrbox canvas'),
        changeLine: !!q('details.psbt-change-card--line') && !q('details.psbt-change-card--line').open,
        detailsOpen: !!(q('#psbt-review-fee details.psbt-details') && q('#psbt-review-fee details.psbt-details').open),
        detailsPresent: !!q('#psbt-review-fee details.psbt-details'),
        keyMore: open('psbt-key-more'), advanced: open('psbt-advanced'),
        match: document.getElementById('psbt-fp-match-area').textContent.replace(/\s+/g, ' '),
        barSticky: getComputedStyle(document.getElementById('psbt-sign-bar')).position === 'sticky',
        height: st.scrollHeight,
    };
}, o);

console.log('1. The routine case: your vault seed matches');
const PSBT = makePsbt(0);
let r = await load({ psbt: PSBT, seed: WORDS.A, fp: fpHex(key.A) });
if (SHOTS) await page.screenshot({ path: SHOTS + '/review-top.png' });
ck('the fee is in the summary, with its rate', /Mining fee · about [\d.]+ sat\/vB/.test(r.outsText), r.outsText.slice(0, 300));
ck('verified change is marked in the summary', /Coming back to your wallet \(change, verified\)/.test(r.outsText));
ck('no "always cross-reference" banner (each destination\'s checkbox says it)', !r.trustBanner);
ck('the destination\'s amount on one line', /Amount 0\.25000000 BTC · 25,000,000 sats/.test(r.outsText), r.outsText);
ck('the destination\'s QR code is folded ("Show this address as a QR code"), and still drawn', r.qrFolded && /Show this address as a QR code/.test(r.outsText));
ck('the verified change is one folded line', r.changeLine && /Change: 0\.34985000 BTC back to your wallet/.test(r.outsText));
ck('the "Audit Summary" counts line is gone when all is routine', !/Audit Summary/.test(r.outsText));
ck('fee rate, lock time and replace-by-fee are folded under Details', r.detailsPresent && !r.detailsOpen && /Details: fee rate, lock time, replace-by-fee/.test(r.feeText));
ck('the Signing Key card: the match shown, another seed and Advanced folded', /matches this PSBT/.test(r.match) && !r.keyMore && !r.advanced, JSON.stringify({ m: r.match, k: r.keyMore, a: r.advanced }));
ck('the Sign bar stays in view (sticky)', r.barSticky);
ck('the Review step is much shorter (under 2,000 px; it was about 2,800)', r.height < 2000, r.height);
if (SHOTS) { await page.evaluate(() => { document.getElementById('state-psbt-signer').scrollTop = 800; }); await page.waitForTimeout(300); await page.screenshot({ path: SHOTS + '/review-lower.png' }); }

console.log('2. Something unusual opens its fold');
r = await load({ psbt: makePsbt(990000), seed: WORDS.A, fp: fpHex(key.A) });
ck('a lock time in the future opens the Details line', r.detailsOpen && /Not before block 990,000/.test(r.feeText), r.feeText);

console.log('3. A seed that doesn\'t match');
r = await load({ psbt: PSBT, seed: WORDS.D, fp: fpHex(key.D) });
ck('"another seed" and "Advanced" (Force Sign) open by themselves', r.keyMore && r.advanced, JSON.stringify({ k: r.keyMore, a: r.advanced, m: r.match }));

console.log('4. Temporary Seed');
r = await load({ psbt: PSBT, seed: WORDS.A, fp: fpHex(key.A) });
const temp = await page.evaluate(() => { psbtSetKeySource('temp'); return document.getElementById('psbt-key-more').open; });
ck('choosing Temporary Seed opens its word boxes', temp === true);
await page.evaluate(() => psbtSetKeySource('vault'));

console.log('5. After the first signature');
r = await load({ psbt: PSBT, seed: WORDS.A, fp: fpHex(key.A) });
const st = await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) { const c = document.getElementById('psbt-verify-check-' + i); if (c && !c.checked) c.click(); }
    await psbtDoSign();
    await new Promise((r) => setTimeout(r, 1200));
    return document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' ').trim();
});
const sb = await page.evaluate(() => {
    const ph = document.getElementById('psbt-phase-export');
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const qs = document.getElementById('psbt-qr-settings');
    const row = document.getElementById('psbt-file-row');
    const canvas = document.getElementById('psbt-qr-canvas');
    return {
        text: ph.textContent.replace(/\s+/g, ' '),
        cosign: document.getElementById('psbt-cosign-card').textContent.replace(/\s+/g, ' '),
        settingsFolded: !!qs && !qs.open && qs.contains(document.getElementById('psbt-qr-format')) && qs.contains(document.getElementById('psbt-qr-density')) && qs.contains(document.getElementById('psbt-qr-speed')),
        settingsBelowQr: !!qs && !!(canvas.compareDocumentPosition(qs) & Node.DOCUMENT_POSITION_FOLLOWING),
        rowText: row ? row.textContent.replace(/\s+/g, ' ').trim() : '',
        transferVisible: vis(document.getElementById('psbt-save-transfer-btn')),
        rawTxHidden: !vis(document.getElementById('psbt-rawtx-card')) && !vis(document.getElementById('psbt-save-rawtx-transfer-btn')),
        cards: ph.querySelectorAll('.psbt-card').length,
    };
});
if (SHOTS) await page.screenshot({ path: SHOTS + '/signed.png' });
ck('"Your signature is added. One more signature is needed" (two inputs, one signer)', /Your signature is added\. One more signature is needed before it can be broadcast\./.test(st) && !/2 signature/.test(st), st);
ck('…said once: the co-signing card doesn\'t repeat it', !/more signature/.test(sb.cosign) && /Signatures: 1 of 2/.test(sb.cosign), sb.cosign);

console.log('6. The Send back step');
ck('one "Send it back to your wallet" card', /Send it back to your wallet/.test(sb.text));
ck('format, density and speed folded under "QR code settings", below the QR code', sb.settingsFolded && sb.settingsBelowQr && /QR code settings/.test(sb.text), JSON.stringify(sb));
ck('files in one row: "Or save it as a file: Transfer Drive"', /^Or save it as a file: Transfer Drive/.test(sb.rowText) && sb.transferVisible, sb.rowText);
ck('no "Fallback Export" card, no "/media/transfer" or "sneakernet"', !/Fallback Export|\/media\/transfer|sneakernet/i.test(sb.text));
ck('not finalized yet: no raw transaction', sb.rawTxHidden);
const half = btc.Transaction.fromPSBT(new Uint8Array(PSBT));
for (const n of [0, 1]) half.signIdx(leaf(key.B, 0, n).privateKey, n);
// As in a new session: otherwise B's signatures join the copy A just signed (test-psbt-qr-reply.mjs).
await page.evaluate(() => { _psbtPending = null; });
await load({ psbt: Array.from(half.toPSBT()), seed: WORDS.A, fp: fpHex(key.A) });
const fin = await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) { const c = document.getElementById('psbt-verify-check-' + i); if (c && !c.checked) c.click(); }
    await psbtDoSign();
    await new Promise((r) => setTimeout(r, 1200));
    const card = document.getElementById('psbt-rawtx-card');
    const row = document.getElementById('psbt-file-row');
    return { status: document.getElementById('psbt-export-status').textContent.replace(/\s+/g, ' '),
             foldShown: card.style.display !== 'none' && card.tagName === 'DETAILS' && !card.open,
             hex: document.getElementById('psbt-rawtx-hex').value.length,
             rowText: row.textContent.replace(/\s+/g, ' ').trim() };
});
if (SHOTS) await page.screenshot({ path: SHOTS + '/finalized.png' });
if (SHOTS) { await page.evaluate(() => { const st = document.getElementById('state-psbt-signer'); st.scrollTop = st.scrollHeight; }); await page.waitForTimeout(400); await page.screenshot({ path: SHOTS + '/finalized-lower.png' }); }
ck('fully signed: the raw transaction is there, folded', /Transaction finalized/.test(fin.status) && fin.foldShown && fin.hex > 100, JSON.stringify(fin));
ck('…and "Raw transaction (.txt)" joins the file row', /Transfer Drive Raw transaction \(\.txt\)/.test(fin.rowText), fin.rowText);

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-psbt-review-layout: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
