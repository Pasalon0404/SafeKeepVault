/**
 * test-tool-errors.mjs — what the tools show when something goes wrong, in the built app:
 *  1. Signer, flash drive: an error or warning about the file isn't replaced by "Read … you can unplug it".
 *  2. Signer, camera: after a damaged animated QR code the camera goes on reading.
 *  3. Signer, hardware wallets only (no seed): unverified change asks for the acknowledgment, with the right reason.
 *  4. Signer, Temporary Seed: typing the whole seed checks the outputs again with that seed.
 *  5. Signer: signatures that can't go back into the PSBT v2 stop at the message, with nothing to export.
 *  6. Signer: export names fit the Transfer Drive, however long the name or often it was signed.
 *  7. Passphrase list: a nickname with quotes loads. 8. QR Transfer: text too long for a code shows no code.
 *  9. Dice box: Tab leaves it. 10. A printed note's QR parts never cut an emoji in half.
 * 11. Power Options mentions pulling out the drive, on the flash drive only.
 * Run: npm run build, then node test-tool-errors.mjs
 */
import { existsSync } from 'node:fs';
import * as btc from '@scure/btc-signer';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';

let pass = 0, fail = 0;
const ck = (n, c, x) => { c ? pass++ : fail++; if (!c || process.env.V) console.log((c ? '  PASS ' : '  FAIL ') + n + (c ? '' : '  -> ' + JSON.stringify(x))); };
const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

// A P2WPKH spend with one payment and change, for a seed.
const A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
function spend(words) {
  const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(words)), H = 0x80000000;
  const key = (c, i) => { const path = [84 + H, H, H, c, i]; return { pub: root.derive(`m/84'/0'/0'/${c}/${i}`).publicKey, der: { fingerprint: root.fingerprint, path } }; };
  const from = key(0, 0), to = key(1, 0), script = btc.p2wpkh(from.pub).script;
  const tx = new btc.Transaction();
  tx.addInput({ txid: '11'.repeat(32), index: 0, witnessUtxo: { script, amount: 100000n }, bip32Derivation: [[from.pub, from.der]] });
  tx.addOutput({ script: btc.p2wpkh(HDKey.fromMasterSeed(new Uint8Array(32).fill(9)).publicKey).script, amount: 40000n });
  tx.addOutput({ script: btc.p2wpkh(to.pub).script, amount: 59000n, bip32Derivation: [[to.pub, to.der]] });
  return Array.from(tx.toPSBT());
}

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.on('dialog', (d) => d.accept());
  await page.goto(app.href);
  await page.waitForFunction(() => window.jsQR && window.BtcMath && window.SafeKeepOS && typeof SKScanner !== 'undefined');
  await page.evaluate(() => {
    window.__status = () => document.getElementById('psbt-status').textContent.trim();
    window.__cats = () => _psbtLastAuditResult.outputs.map((o) => o.category).join();
    window.__banner = () => document.getElementById('psbt-sign-lock-banner').textContent;
    window.__btn = () => document.getElementById('psbt-sign-btn');
    showState('state-psbt-signer');
  });

  const flash = (bytes) => page.evaluate(async (bytes) => {
    SafeKeepOS.readFromFlashDrive = async () => ({ ok: true, bytes: new Uint8Array(bytes) });
    _psbtFlash.files = [{ name: 'a.psbt' }];
    await psbtOpenFromFlash(0);
    return __status();
  }, bytes);
  let r = await flash([0x70, 0x73, 0x62, 0x74, 0xff, 9, 9, 9]);
  ck('a file that can\'t be read: the error stays', /Failed to parse/.test(r), r);
  await page.evaluate((w) => { window.SeedSession.set({ mnemonic: w }); }, A);
  r = await flash(spend(A));
  ck('a good file: says it can be unplugged', /^Read a\.psbt.*unplug/.test(r), r);
  ck('(set-up) its change is recognized', await page.evaluate(() => __cats()) === 'destination,verified-change', await page.evaluate(() => __cats()));

  r = await page.evaluate(async () => {
    const log = console.error; console.error = () => {};
    await _psbtHandleBbqrFrame('B$ZP0100MZXW6YTBOI');
    console.error = log;
    const bbqr = _psbtScanProcessing;
    _psbtUrDecoder = { receivePart() {}, getProgress: () => 1, isComplete: () => true, isSuccess: () => true, resultUR: () => ({ decodeCBOR() { throw new Error('bad'); } }) };
    _psbtHandleUrFrame('UR:CRYPTO-PSBT/AAAA');
    const out = [bbqr, _psbtScanProcessing];
    psbtStopCameraScan();
    return out;
  });
  ck('after a damaged BBQr or UR code the camera goes on reading', r.join() === 'false,false', r);

  // Temporary Seed: loaded with seed A in use, then seed B typed.
  r = await page.evaluate(async ([bytes, words]) => {
    await _psbtIngestComplete(new Uint8Array(bytes), 'b.psbt', 'file');
    const before = __cats();
    psbtSetKeySource('temp');
    await new Promise((r) => setTimeout(r, 600));
    ptmp_setWordCount(12);
    ptmp_populateFromWords(words.split(' '));
    for (let i = 0; i < 40 && !/verified-change/.test(__cats().replace('unverified', '')); i++) await new Promise((r) => setTimeout(r, 100));
    return [before, __cats(), Array.isArray(_psbtLastAuditResult.unsafeSighashInputs)];
  }, [spend(B), B]);
  ck('a Temporary Seed\'s own change is recognized once it is typed', !/,verified/.test(r[0]) && r[1] === 'destination,verified-change' && r[2], r);

  // Signed, but the v2 merge fails.
  r = await page.evaluate(async (bytes) => {
    psbtSetKeySource('vault');
    await _psbtIngestComplete(new Uint8Array(bytes), 'c.psbt', 'file');
    _psbtOriginalV2Bytes = new Uint8Array([1, 2, 3]);
    document.querySelectorAll('[id^="psbt-verify-check-"]').forEach((c) => { c.checked = true; _psbtOnVerifyToggle(Number(c.id.split('-').pop())); });
    await psbtDoSign();
    const out = { status: __status(), exportShown: getComputedStyle(document.getElementById('psbt-phase-export')).display !== 'none', bytes: _psbtSignedBytes };
    _psbtOriginalV2Bytes = null;
    await psbtDoSign();
    out.then = getComputedStyle(document.getElementById('psbt-phase-export')).display !== 'none' && !!_psbtSignedBytes;
    return out;
  }, spend(A));
  ck('a failed repackaging stops at EXPORT BLOCKED, with nothing to export', /EXPORT BLOCKED/.test(r.status) && !r.exportShown && r.bytes === null, r);
  ck('(a normal signature still reaches the export screen)', r.then === true, r);

  r = await page.evaluate(() => {
    const name = (loaded) => { _psbtLoadedFilename = loaded; return _psbtExportName('signed', '.psbt'); };
    return { long: name('x'.repeat(200) + '.psbt'), emoji: name('💰'.repeat(60) + '.psbt'), again: name(name(name('tx.psbt'))), none: name(''), n: ['x'.repeat(200) + '.psbt', '💰'.repeat(60) + '.psbt'].map((x) => new TextEncoder().encode(name(x)).length) };
  });
  ck('export names fit in 100 bytes and keep whole characters', r.n.every((n) => n <= 100 && n > 90) && /-signed-\d{8}-\d{6}\.psbt$/.test(r.long) && !/\uFFFD/.test(r.emoji), r);
  ck('signing again doesn\'t pile up "-signed-…"', /^tx-signed-\d{8}-\d{6}\.psbt$/.test(r.again) && /^scanned-psbt-signed-/.test(r.none), r);

  // Hardware wallets only: no seed.
  r = await page.evaluate(async (bytes) => {
    window.SeedSession.clear(); _psbtHwMode = true;
    await _psbtIngestComplete(new Uint8Array(bytes), 'd.psbt', 'file');
    document.querySelectorAll('[id^="psbt-verify-check-"]').forEach((c) => { c.checked = true; _psbtOnVerifyToggle(Number(c.id.split('-').pop())); });
    const out = { status: __status(), banner: __banner(), card: document.getElementById('psbt-review-outputs').textContent, off: __btn().disabled };
    _psbtAcknowledgeDietPsbt();
    out.on = !__btn().disabled; out.label = __btn().textContent;
    _psbtHwMode = false;
    return out;
  }, spend(A));
  ck('no seed: unverified change must be acknowledged before going on', r.off && r.on && /Continue to Hardware Signing/.test(r.label), r);
  ck('… and the reason is the missing seed, not the PSBT', [r.status, r.banner, r.card].every((t) => /No seed is loaded/.test(t) && !/BlueWallet BBQR/i.test(t)), r);

  r = await page.evaluate(async () => {
    const got = [];
    SafeKeepOS.listPassphrases = async () => [{ slug: 'a', nickname: 'The "big" one\'s <b>', masked: 'x' }];
    SafeKeepOS.loadPassphrase = async (s) => { got.push(s); return { found: true, passphrase: 'P', nickname: 'The "big" one\'s <b>' }; };
    document.getElementById('psbt-cipher-dropdown').style.display = 'none';
    await psbt_showCipherDropdown();
    document.querySelector('#psbt-cipher-list button').click();
    await new Promise((r) => setTimeout(r, 50));
    return [got.join(), document.getElementById('psbt-passphrase').value, document.getElementById('psbt-cipher-loaded-label').textContent];
  });
  ck('a passphrase whose nickname has quotes loads', r[0] === 'a' && r[1] === 'P' && r[2].includes('The "big" one\'s <b>'), r);

  r = await page.evaluate(async () => {
    const box = document.getElementById('xfr-text-input'), canvas = document.getElementById('xfr-qr-canvas'), info = document.getElementById('xfr-qr-info');
    const put = async (t) => { box.value = t; xfr_generateStaticQR(); await new Promise((r) => setTimeout(r, 100)); return [canvas.parentNode.style.display, info.textContent]; };
    return [await put('hello'), await put('x'.repeat(3500)), await put('hello again')];
  });
  ck('text too long for a QR code: no code is shown, and why', r[0][0] !== 'none' && r[1][0] === 'none' && /too long for one QR code \(3500/.test(r[1][1]) && r[2][0] !== 'none' && /11 characters/.test(r[2][1]), r);

  r = await page.evaluate(() => {
    const line = document.getElementById('power-opts-pull'), out = [];
    for (const demo of [undefined, 'file']) { window.SKV_DEMO = demo; skui_openPowerOptions(); out.push(line.offsetHeight > 0); skui_closePowerOptions(); }
    window.SKV_DEMO = undefined;
    return [...out, line.textContent.trim()];
  });
  ck('Power Options says that pulling out the drive turns the computer off, but not in the demo', r[0] && !r[1] && /pull out the SafeKeep USB flash drive\. The computer turns off at once, without saving/.test(r[2]), r);

  r = await page.evaluate(() => ['Tab', 'x'].map((key) => { const e = new KeyboardEvent('keydown', { key, cancelable: true }); eob_handleDiceKey(e); return e.defaultPrevented; }));
  ck('Tab leaves the dice box; letters are still refused', r.join() === 'false,true', r);

  r = await page.evaluate(async () => {
    const sent = [], real = window.QRCode.toCanvas, open = window.open;
    window.QRCode.toCanvas = async (c, t) => { sent.push(t); };
    const text = 'x'.repeat(299) + '😀' + 'y'.repeat(400);
    document.getElementById('codex-title').value = 'T';
    const ed = document.getElementById('codex-editor') || document.querySelector('[contenteditable]');
    ed.textContent = text;
    window.print = () => {}; window.open = () => null;
    try { await Promise.race([codex_print(), new Promise((r) => setTimeout(r, 2000))]); } catch (e) { sent.push('ERR ' + e.message); }
    window.QRCode.toCanvas = real; window.open = open;
    return { n: sent.length, whole: sent.join('').includes(text), cut: sent.some((t) => !t.isWellFormed()) };
  });
  ck('a note\'s QR parts hold whole emoji and all of the text', r.n === 3 && r.whole && !r.cut, r);
} finally { await browser.close(); }
console.log(`\ntest-tool-errors: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
