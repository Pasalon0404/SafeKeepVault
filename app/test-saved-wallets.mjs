/**
 * test-saved-wallets.mjs — saved wallets (Output Descriptor tool → vault → PSBT Signer).
 *  1. _psbtSavedWalletCheck on real PSBTs built with @scure/btc-signer: inputs are matched to the
 *     saved wallet by deriving its address at the PSBT's claimed path (never by trusting the PSBT),
 *     a "diet" multisig change output (no witnessScript) that is the saved wallet's change becomes
 *     verified-change and clears the acknowledgment gate, while an attacker's output with the same
 *     claimed path stays unverified, a hijack stays blocked, and a payment to your own saved wallet
 *     still needs its destination checkbox.
 *  2. The review banner (spends from / partly from / not from a saved wallet), names escaped.
 *  3. Output Descriptor: what can be saved (no private keys, no Silent Payments, needs …/<0;1>/*),
 *     duplicate descriptor / duplicate name, checksum added, open and remove.
 *  3b. Opening a saved wallet sets the form to it. Multisig: M, N, address type, and Keys 2..N
 *     from the wallet's other keys when this seed's key is one of its keys, so Generate rebuilds
 *     the same wallet; otherwise (another seed or account, a passphrase it didn't use, multi(),
 *     no seed) Keys 2..N are left empty and the reason shown. Single-sig: Single-Sig mode and its
 *     address type, with no cosigner keys left from a multisig opened before.
 *  4. Storage end to end: SafeKeepOS.saveSavedWallets' download → the File Router's patterns never
 *     claim it (even for a wallet named "passphrase") → the Wallets Watcher's Python in
 *     safekeep-boot.sh → loadSavedWallets reads it back. The watcher refuses private keys, oversize
 *     files, too many wallets and bad names.
 * Needs python3. Run: node test-saved-wallets.mjs
 */
import { readApp } from './shared/assemble.mjs';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { randomBytes } from 'node:crypto';
import * as btc from '@scure/btc-signer';
import * as bip39 from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readApp();
const BOOTJS = readFileSync(join(HERE, 'shared', 'boot.js'), 'utf8');
const BOOTSH = readFileSync(join(HERE, '..', 'usbbootdrive', 'safekeep-boot.sh'), 'utf8');

function extractBlock(src, start) {
  let i = src.indexOf('{', start), j = i, depth = 0, str = null;
  for (; j < src.length; j++) {
    const c = src[j], n = src[j + 1];
    if (str) { if (c === '\\') { j++; continue; } if (c === str) str = null; continue; }
    if (c === '/' && n === '/') { j = src.indexOf('\n', j); continue; }
    if (c === '/' && n === '*') { j = src.indexOf('*/', j) + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { str = c; continue; }
    if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) break; }
  }
  return j + 1;
}
function extract(name, src = SRC) {
  const m = new RegExp('(^|\\n)[ \\t]*(async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) throw new Error('not found: ' + name);
  let p = src.indexOf('(', m.index + m[0].length - 1), depth = 0;
  for (; p < src.length; p++) { if (src[p] === '(') depth++; else if (src[p] === ')') { depth--; if (depth === 0) break; } }
  return src.slice(m.index, extractBlock(src, p));
}
// boot.js functions sit inside the SafeKeepOS closure, two spaces in; their regex literals
// hold quotes, so take everything up to the closing brace at that same indent.
function extractBootJs(name) {
  const m = new RegExp('\\n  (async\\s+)?function\\s+' + name + '\\s*\\(').exec(BOOTJS);
  if (!m) throw new Error('not found in boot.js: ' + name);
  return BOOTJS.slice(m.index, BOOTJS.indexOf('\n  }\n', m.index) + 4);
}
function extractVar(name) {
  const m = new RegExp('\\nvar ' + name + '\\s*=').exec(SRC);
  if (!m) throw new Error('var not found: ' + name);
  const after = SRC.slice(m.index + m[0].length).trimStart();
  if (after[0] === '{') { const s = m.index + m[0].length + SRC.slice(m.index + m[0].length).indexOf('{'); return SRC.slice(m.index, extractBlock(SRC, s)) + ';'; }
  return SRC.slice(m.index, SRC.indexOf(';', m.index) + 1);
}

let pass = 0, fail = 0;
const ck = (n, c, x) => { c ? pass++ : fail++; if (!c || process.env.V) console.log((c ? '  PASS ' : '  FAIL ') + n + (c || x === undefined ? '' : '  -> ' + x)); };

// ---- A VM holding the real audit, descriptor parser, saved-wallet and Output Descriptor code ----
const els = {};
const el = (id) => (els[id] ||= { id, value: '', textContent: '', innerHTML: '', className: '', disabled: false, style: { display: '' }, focus() {}, scrollIntoView() {} });
const statuses = [];
const memStore = { list: [] };
const ctx = vm.createContext({
  window: {
    BtcMath: { btcSigner: btc, HDKey, bip39, wordlist },
    SafeKeepOS: {
      loadSavedWallets: async () => memStore.list.map((w) => ({ ...w })),
      saveSavedWallets: async (list) => { memStore.list = list.map((w) => ({ ...w })); return { saved: true }; },
    },
  },
  document: { getElementById: el, createElement: () => { let t = ''; return { set textContent(v) { t = v; }, get innerHTML() { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); } }; } },
  console: { log() {}, warn() {}, error() {} }, Uint8Array, Uint32Array, DataView, BigInt, Number, String, Array, Object, Map, Set, Math, Error, ArrayBuffer, parseInt, isNaN, Date,
  showStatus: (m, t) => statuses.push(t + ':' + m), confirm: () => true,
  PSBT_NETWORK: btc.NETWORK, PSBT_WILDCARD_FP: '00000000', PSBT_CHANGE_INDEX_LIMIT: 100000, _psbtLoadedBytes: null, _psbtHwMode: false,
  _psbtSnapshotSpOutputs: () => [], _psbtVerifySilentPayments: () => null,
  _descLoadWatchOnly: (d, p, msg, note) => statuses.push('open:' + msg + d + (note || '')),
});
vm.runInContext([
  ...['DESC_BIP32_PUBLIC_MAINNET', 'DESC_BIP32_PUBLIC_TESTNET', '_DESC_MAINNET_VERS', '_DESC_TESTNET_VERS', '_WREC_SCRIPTS', '_sha256K', '_B58_ALPHABET'].map(extractVar),
  'var _savedWallets = [], _savedWalletsLoading = null; var desc_state = { currentDescriptor: "" };',
  ...['_psbtAuditOutputs', '_psbtPrevOut', '_psbtNonWitnessTxidOk', '_psbtPrevTxMismatches', '_psbtExpectedScript', '_psbtScriptsEqual', '_psbtGetDerivEntries', '_psbtNormalizeFp', '_psbtPurposeToType', '_psbtFormatPath',
      '_psbtDetectMultisig', '_psbtVerifyMultisigChange', '_psbtMultisigWalletBinding', '_psbtChangeStepsProblem', '_psbtChangePathProblem', '_psbtSavedWalletCheck', '_psbtSavedWalletList', '_psbtAuditWithSavedWallets',
      '_psbtSavedWalletBannerHtml', '_psbtEscape',
      'desc_checksum', 'desc_parseKeyOrigin', '_base58decode', '_base58checkDecode', '_base58check', '_base58encode', '_sha256sync', '_sha256impl', '_rr',
      '_descNormalizeXpub', '_wrecEscape', '_wrecSplitArgs', '_wrecCall', '_wrecParseDescriptor', '_wrecPathWarning', '_wrecIndexZeroPubkey', '_wrecCompareBytes',
      '_wrecFirstAddress', '_wrecAddressFromPubkeys', '_descChainNodes', '_descImportPrivateCheck',
      '_savedWalletBody', '_savedWalletParse', '_savedWalletSummary', 'savedWallets_load', '_savedWalletsStore', '_descRenderSavedWallets', '_descSaveResult',
      'desc_saveWallet', '_descSaveAs', 'desc_saveImported', 'desc_openSavedWallet', 'desc_removeSavedWallet', '_savedWalletNameError', 'desc_renameSavedWallet', '_descFillMultisigForm', '_descSetSingleForm', '_descClearCosigners', '_descKeyFp', 'desc_onCosignerKey', 'desc_arraysEqual'].map((n) => extract(n)),
  'var _descCosignerXpubs = {}; function desc_inputsChanged() {}',   // the real one: test-screen-state.mjs
].join('\n'), ctx);
const cs = (body) => body + '#' + ctx.desc_checksum(body);

// ---- Keys ----
const H = 0x80000000;
const seedKey = async (m) => HDKey.fromMasterSeed(await bip39.mnemonicToSeed(m, ''));
const me = await seedKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
const co1 = await seedKey('legal winner thank year wave sausage worth useful legal winner thank yellow');
const co2 = await seedKey('letter advice cage absurd amount doctor acoustic avoid letter advice cage above');
const att = HDKey.fromMasterSeed(randomBytes(32));
const myFp = (me.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
const fpHex = (k) => (k.fingerprint >>> 0).toString(16).padStart(8, '0');
const acct = (k, path) => `[${fpHex(k)}/${path.replace(/'/g, 'h')}]${k.derive('m/' + path).publicExtendedKey}`;
const audit = (t, wallets, key = me, fp = myFp) => {
  const tx = btc.Transaction.fromPSBT(t.toPSBT());
  vm.runInContext('_savedWallets = ' + JSON.stringify(wallets.map((w) => ({ name: w[0], descriptor: w[1], added: '' }))), ctx);
  return ctx._psbtAuditWithSavedWallets(tx, key, fp);
};
const outCat = (r, i) => r.outputs.find((o) => o.index === i);

// ======== 1a. Single-sig (BIP-84) ========
console.log('Single-sig wallet:');
const SS = cs(`wpkh(${acct(me, "84'/0'/0'")}/<0;1>/*)`);
const ssKey = (c, i) => me.derive(`m/84'/0'/0'/${c}/${i}`);
const ssPath = (c, i) => [84 + H, H, H, c, i];
function ssTx({ inputs = [[0, 0]], change = [1, 3], changeKey } = {}) {
  const t = new btc.Transaction();
  for (const [c, i] of inputs) {
    const k = ssKey(c, i);
    t.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: btc.p2wpkh(k.publicKey).script, amount: 50_000_000n },
      bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: ssPath(c, i) }]] });
  }
  t.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 10_000_000n });
  const ck2 = changeKey || ssKey(...change);
  t.addOutput({ script: btc.p2wpkh(ck2.publicKey).script, amount: BigInt(inputs.length) * 50_000_000n - 10_010_000n,
    bip32Derivation: [[ck2.publicKey, { fingerprint: me.fingerprint, path: ssPath(...change) }]] });
  return t;
}
{
  const r = audit(ssTx({ inputs: [[0, 0], [0, 7], [1, 2]] }), [['Daily', SS]]);
  ck('every input matched to the saved wallet', r.savedWallets.inputs.every((x) => x.wallet === 'Daily') && r.savedWallets.unmatchedInputs.length === 0, JSON.stringify(r.savedWallets));
  ck('input paths reported (0/0, 0/7, 1/2)', r.savedWallets.inputs.map((x) => x.chain + '/' + x.child).join(' ') === '0/0 0/7 1/2');
  ck('change stays verified-change and names the saved wallet (change #3)', outCat(r, 1).category === 'verified-change' && outCat(r, 1).savedWallet?.name === 'Daily' && outCat(r, 1).savedWallet.child === 3);
  ck('the payment is still a destination, not marked as yours', outCat(r, 0).category === 'destination' && !outCat(r, 0).savedWallet);
  const b = ctx._psbtSavedWalletBannerHtml(r);
  ck('banner: spends from your saved wallet (all 3 inputs)', /success/.test(b) && /Spends from your saved wallet<\/strong> <strong>“Daily”<\/strong> \(all 3 inputs\)/.test(b), b);
}
{
  const r = audit(ssTx(), []);
  ck('no saved wallets: nothing matched, nothing changed', r.savedWallets.count === 0 && r.savedWallets.inputs.length === 0 && outCat(r, 1).category === 'verified-change' && !outCat(r, 1).savedWallet);
  ck('no saved wallets: a quiet tip points to the Output Descriptor tool', /psbt-quiet-note/.test(ctx._psbtSavedWalletBannerHtml(r)) && /Output Descriptor/.test(ctx._psbtSavedWalletBannerHtml(r)));
}
{
  const r = audit(ssTx({ changeKey: att, change: [1, 0] }), [['Daily', SS]]);
  ck('hijack (my fingerprint, attacker script) stays a blocked hijack', outCat(r, 1).category === 'hijack' && r.hijackDetected && !outCat(r, 1).savedWallet);
}
{
  // An input from another wallet of mine that isn't saved (BIP-86 Taproot).
  const t = ssTx();
  const tk = me.derive("m/86'/0'/0'/0/0");
  t.addInput({ txid: randomBytes(32), index: 1, witnessUtxo: { script: btc.p2tr(tk.publicKey.slice(1)).script, amount: 1_000_000n },
    tapBip32Derivation: [[tk.publicKey.slice(1), { hashes: [], der: { fingerprint: me.fingerprint, path: [86 + H, H, H, 0, 0] } }]] });
  const r = audit(t, [['Daily', SS]]);
  ck('input from an unsaved wallet is reported as unmatched (input 1)', r.savedWallets.unmatchedInputs.join() === '1');
  const b = ctx._psbtSavedWalletBannerHtml(r);
  ck('banner: partly from a saved wallet, names input 1', /warning/.test(b) && /Partly from a saved wallet/.test(b) && /but input 1 doesn&rsquo;t match any saved wallet/.test(b), b);
  const r2 = audit(t, [['Daily', SS], ['Taproot', cs(`tr(${acct(me, "86'/0'/0'")}/<0;1>/*)`)]]);
  ck('… and matched once its Taproot wallet is saved too', r2.savedWallets.unmatchedInputs.length === 0 && r2.savedWallets.inputs[1].wallet === 'Taproot');
  const b2 = ctx._psbtSavedWalletBannerHtml(r2);
  ck('banner: spends from two saved wallets, with input counts', /“Daily”<\/strong> \(1 input\) and <strong>“Taproot”<\/strong> \(1 input\)/.test(b2), b2);
}
{
  const r = audit(ssTx(), [['Other', cs(`wpkh(${acct(co1, "84'/0'/0'")}/<0;1>/*)`)]]);
  const b = ctx._psbtSavedWalletBannerHtml(r);
  ck('banner: not from a saved wallet when no input matches', /Not from a saved wallet/.test(b) && /the input doesn&rsquo;t match any of your saved wallets/.test(b), b);
}
{
  // The PSBT lies about the path: input really at 0/0 but claims 0/5 → no match (we derive, never trust).
  const t = new btc.Transaction(); const k = ssKey(0, 0);
  t.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: btc.p2wpkh(k.publicKey).script, amount: 1_000_000n },
    bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: ssPath(0, 5) }]] });
  t.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 900_000n });
  ck('wrong claimed path: no match', audit(t, [['Daily', SS]]).savedWallets.unmatchedInputs.join() === '0');
  const t2 = new btc.Transaction();
  t2.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: btc.p2wpkh(k.publicKey).script, amount: 1_000_000n },
    bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: [84 + H, H, H, 0 + H, 0] }]] });
  t2.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 900_000n });
  ck('hardened chain step is never used as a claim', audit(t2, [['Daily', SS]]).savedWallets.unmatchedInputs.join() === '0');
}
{
  // Legacy input with only nonWitnessUtxo.
  const PKH = cs(`pkh(${acct(me, "44'/0'/0'")}/<0;1>/*)`);
  const k = me.derive("m/44'/0'/0'/0/4");
  const prev = new btc.Transaction(); prev.addInput({ txid: randomBytes(32), index: 0 });
  prev.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 1n });
  prev.addOutput({ script: btc.p2pkh(k.publicKey).script, amount: 2_000_000n });
  const t = new btc.Transaction();
  t.addInput({ txid: prev.id, index: 1, nonWitnessUtxo: prev.toBytes(true, false),
    bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: [44 + H, H, H, 0, 4] }]] });
  t.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 1_900_000n });
  const r = audit(t, [['Old', PKH]]);
  ck('legacy input read from nonWitnessUtxo matches (receive #4)', r.savedWallets.inputs[0].wallet === 'Old' && r.savedWallets.inputs[0].child === 4, JSON.stringify(r.savedWallets));
  // A forged previous transaction (paying the saved wallet) under another txid must not match.
  const other = new btc.Transaction(); other.addInput({ txid: randomBytes(32), index: 0 }); other.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 1n }); other.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 9n });
  const tf = new btc.Transaction();
  tf.addInput({ txid: other.id, index: 1, nonWitnessUtxo: prev.toBytes(true, false), bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: [44 + H, H, H, 0, 4] }]] });
  tf.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 1n });
  const rf = audit(tf, [['Old', PKH]]);
  ck('a forged previous transaction never makes an input "yours"', rf.savedWallets.inputs[0].wallet === null && rf.savedWallets.unmatchedInputs.join() === '0', JSON.stringify(rf.savedWallets));
}

// ======== 1b. Multisig 2-of-3, including a "diet" PSBT ========
console.log('Multisig 2-of-3 wallet:');
const MS_PATH = "48'/0'/0'/2'";
const cosigners = [me, co1, co2];
const MS = cs(`wsh(sortedmulti(2,${cosigners.map((k) => acct(k, MS_PATH) + '/<0;1>/*').join(',')}))`);
const msKeys = (c, i) => cosigners.map((k) => k.derive(`m/${MS_PATH}/${c}/${i}`));
const msPay = (keys) => btc.p2wsh(btc.p2ms(2, keys.map((k) => k.publicKey).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))));
const msDer = (keys, c, i, who = [0, 1, 2]) => who.map((j) => [keys[j].publicKey, { fingerprint: cosigners[j].fingerprint, path: [48 + H, H, H, 2 + H, c, i] }]);
function msTx({ diet = false, changeScriptKeys } = {}) {
  const t = new btc.Transaction();
  const ik = msKeys(0, 2), ip = msPay(ik);
  t.addInput({ txid: randomBytes(32), index: 0, witnessUtxo: { script: ip.script, amount: 30_000_000n }, witnessScript: ip.witnessScript, bip32Derivation: msDer(ik, 0, 2) });
  t.addOutput({ script: btc.p2wpkh(att.publicKey).script, amount: 5_000_000n });
  const ck2 = msKeys(1, 0), cp = msPay(changeScriptKeys || ck2);
  const out = { script: cp.script, amount: 24_990_000n, bip32Derivation: msDer(ck2, 1, 0, diet ? [0] : [0, 1, 2]) };
  if (!diet) out.witnessScript = cp.witnessScript;
  t.addOutput(out);
  return t;
}
{
  const r = audit(msTx({ diet: true }), []);
  ck('diet PSBT without saved wallets: change is unverified and gated', outCat(r, 1).category === 'unverified-change' && r.unverifiedChangeDetected);
  const r2 = audit(msTx({ diet: true }), [['Family Vault', MS]]);
  ck('diet PSBT with the saved wallet: change becomes verified-change', outCat(r2, 1).category === 'verified-change' && /saved wallet “Family Vault”/.test(outCat(r2, 1).auditDetail), outCat(r2, 1).auditDetail);
  ck('… and the acknowledgment gate is cleared', !r2.unverifiedChangeDetected && r2.unverifiedChangeOutputs.length === 0);
  ck('… and the multisig input is matched', r2.savedWallets.inputs[0].wallet === 'Family Vault');
  ck('banner names the multisig wallet', /“Family Vault”/.test(ctx._psbtSavedWalletBannerHtml(r2)));
}
{
  // ATTACK: diet change output to a 2-of-3 {me, attacker, attacker} at the claimed path 1/0.
  const evil = [msKeys(1, 0)[0], att.derive('m/0'), att.derive('m/1')];
  const r = audit(msTx({ diet: true, changeScriptKeys: evil }), [['Family Vault', MS]]);
  ck('ATTACK diet change to a foreign quorum stays unverified and gated', outCat(r, 1).category === 'unverified-change' && r.unverifiedChangeDetected && !outCat(r, 1).savedWallet);
}
{
  const r = audit(msTx(), [['Family Vault', MS]]);
  ck('full PSBT without global xpubs: change bound to the wallet via the saved descriptor', outCat(r, 1).category === 'verified-change' && outCat(r, 1).savedWallet?.name === 'Family Vault');
}
{
  // Paying into another saved wallet (my single-sig receive #5): still a destination with a note.
  const t = msTx(); const k = ssKey(0, 5);
  t.addOutput({ script: btc.p2wpkh(k.publicKey).script, amount: 1n, bip32Derivation: [[k.publicKey, { fingerprint: me.fingerprint, path: ssPath(0, 5) }]] });
  const r = audit(t, [['Family Vault', MS], ['Daily', SS]]);
  ck('payment to your own saved wallet stays a destination (checkbox kept)', outCat(r, 2).category === 'destination' && outCat(r, 2).savedWallet?.name === 'Daily' && outCat(r, 2).savedWallet.chain === 0);
}
{
  const r = audit(msTx(), [['<img src=x onerror=alert(1)>', MS]]);
  const b = ctx._psbtSavedWalletBannerHtml(r);
  ck('wallet names are HTML-escaped in the banner', !b.includes('<img') && b.includes('&lt;img'), b);
}

// ======== 3. Output Descriptor: save / open / remove ========
console.log('Output Descriptor saved wallets:');
const save = async (name, desc) => { el('desc-save-name').value = name; vm.runInContext('desc_state.currentDescriptor = ' + JSON.stringify(desc), ctx); await ctx.desc_saveWallet(); return el('desc-save-result').textContent; };
{
  memStore.list = [];
  let m = await save('Family Vault', MS);
  ck('saves a multisig descriptor', /Saved as “Family Vault”/.test(m) && memStore.list.length === 1 && memStore.list[0].descriptor === MS, m);
  m = await save('Family Vault copy', MS);
  ck('the same descriptor twice is refused (already saved)', /Already saved as “Family Vault”/.test(m) && memStore.list.length === 1, m);
  m = await save('family vault', SS);
  ck('a name already used is refused (any case)', /already called/.test(m) && memStore.list.length === 1, m);
  const noCs = `wpkh(${acct(me, "84'/0'/0'")}/<0;1>/*)`;
  m = await save('Daily', noCs);
  ck('a descriptor without checksum is saved with one added', memStore.list.length === 2 && memStore.list[1].descriptor === cs(noCs), m);
  m = await save('Bad', cs(`wpkh(${me.derive("m/84'/0'/0'").privateExtendedKey}/<0;1>/*)`));
  ck('a descriptor with a private key (xprv) is refused', /private key/.test(m) && memStore.list.length === 2, m);
  m = await save('Unranged', cs(`wpkh(${acct(me, "84'/0'/0'")})`));
  ck('a descriptor without …/<0;1>/* is refused', /^Not saved/.test(m) && memStore.list.length === 2, m);
  m = await save('', SS);
  ck('a name is required', /name/.test(m) && memStore.list.length === 2, m);
  m = await save('x'.repeat(65), cs(`wpkh(${acct(co1, "84'/0'/0'")}/<0;1>/*)`));
  ck('names longer than 64 characters are refused', /64/.test(m) && memStore.list.length === 2, m);
  ck('saved list shown with type and first address', /Family Vault/.test(el('desc-saved-list').innerHTML) && /2-of-3 multisig/.test(el('desc-saved-list').innerHTML) && /bc1q/.test(el('desc-saved-list').innerHTML));
  // Import tab: save the checked descriptor straight from the result
  {
    const before = memStore.list.length;
    vm.runInContext('var _descVerified = null;', ctx);
    el('desc-import-save-name').value = 'Imported 2-of-3';
    await ctx.desc_saveImported();
    ck('Import: nothing checked yet -> asks to check first', /Check a wallet descriptor first/.test(el('desc-import-save-result').textContent) && memStore.list.length === before);
    const MS2 = cs(`wsh(sortedmulti(2,${acct(co1, "48'/0'/0'/2'")}/<0;1>/*,${acct(me, "48'/0'/0'/2'")}/<0;1>/*))`);
    vm.runInContext('_descVerified = ' + JSON.stringify({ descriptor: MS2, parsed: {} }), ctx);
    await ctx.desc_saveImported();
    ck('Import: the checked descriptor is saved under the typed name', /Saved as “Imported 2-of-3”/.test(el('desc-import-save-result').textContent) && memStore.list.length === before + 1 && memStore.list[memStore.list.length - 1].descriptor === MS2, el('desc-import-save-result').textContent);
    await ctx.desc_saveImported();
    ck('Import: saving it again says it is already saved', /Already saved/.test(el('desc-import-save-result').textContent) && memStore.list.length === before + 1);
    vm.runInContext('_descVerified = ' + JSON.stringify({ descriptor: MS2, parsed: { addressNote: 'x' } }), ctx);
    await ctx.desc_saveImported();
    ck('Import: a single address is not saved as a wallet', /Check a wallet descriptor first/.test(el('desc-import-save-result').textContent));
    await ctx.desc_removeSavedWallet(memStore.list.length - 1);
    ck("Import: test wallet removed again", memStore.list.length === before);
  }
  // Rename (in the row; the descriptor and date stay)
  {
    const msg = { textContent: '', style: {} };
    const daily = memStore.list.findIndex((w) => w.name === 'Daily');
    const before = { ...memStore.list[daily] };
    ck('the Saved Wallets tab shows the count', el('desc-saved-count').textContent === ' (2)', el('desc-saved-count').textContent);
    let ok = await ctx.desc_renameSavedWallet(daily, '  Spending  ', msg, null);
    ck('Rename: the new name is stored (trimmed), the descriptor and date unchanged',
      ok && memStore.list[daily].name === 'Spending' && memStore.list[daily].descriptor === before.descriptor && memStore.list[daily].added === before.added && memStore.list.length === 2, JSON.stringify(memStore.list[daily]));
    ck('Rename: the list shows the new name', /Spending/.test(el('desc-saved-list').innerHTML) && !/Daily/.test(el('desc-saved-list').innerHTML));
    ok = await ctx.desc_renameSavedWallet(daily, 'FAMILY VAULT', msg, null);
    ck('Rename: another wallet\'s name (any case) is refused', !ok && /already called “Family Vault”/.test(msg.textContent) && memStore.list[daily].name === 'Spending', msg.textContent);
    ok = await ctx.desc_renameSavedWallet(daily, 'x'.repeat(65), msg, null);
    ck('Rename: over 64 characters is refused', !ok && /64/.test(msg.textContent));
    ok = await ctx.desc_renameSavedWallet(daily, '   ', msg, null);
    ck('Rename: a blank name is refused', !ok && /name/.test(msg.textContent) && memStore.list[daily].name === 'Spending');
    ok = await ctx.desc_renameSavedWallet(daily, 'Tab\there', msg, null);
    ck('Rename: control characters are refused (as the vault\'s watcher does)', !ok && memStore.list[daily].name === 'Spending');
    ok = await ctx.desc_renameSavedWallet(daily, 'SPENDING', msg, null);
    ck('Rename: changing only its own name\'s case is fine', ok && memStore.list[daily].name === 'SPENDING');
    ok = await ctx.desc_renameSavedWallet(daily, '<img src=x onerror=alert(1)>', msg, null);
    ck('Rename: a name is escaped in the list', ok && !el('desc-saved-list').innerHTML.includes('<img') && el('desc-saved-list').innerHTML.includes('&lt;img'));
    await ctx.desc_renameSavedWallet(daily, 'Daily', msg, null);
  }
  ctx.desc_setMode = ctx.desc_setScript = () => {};
  await ctx.desc_openSavedWallet(1);
  ck('Open loads the saved descriptor as watch-only', statuses.some((s) => s.startsWith('open:Opened saved wallet “Daily”') && s.includes(cs(noCs))));
  await ctx.desc_removeSavedWallet(0);
  ck('Remove deletes only that wallet', memStore.list.length === 1 && memStore.list[0].name === 'Daily');
  ck('...and the tab count follows', el('desc-saved-count').textContent === ' (1)');
}

// ======== 3a. The page: tabs and the wallet's makeup ========
console.log('The Output Descriptor page:');
{
  const fn = (name) => { const i = SRC.indexOf('function ' + name + '('); return i < 0 ? '' : SRC.slice(i, SRC.indexOf('\n}\n', i)); };
  ck('Saved Wallets is a tab of its own', /id="desc-mode-saved" class="tool-tab-btn"[^>]*onclick="desc_setMode\('saved'\)">Saved Wallets<span id="desc-saved-count">/.test(SRC));
  ck('the tab row is a plain .tool-tabs row (no boxed, clipped row)', /<div id="desc-mode-tabs" class="tool-tabs" style="display: flex;">/.test(SRC));
  ck('tabs are exempt from the app-wide rounded corners (no curved underline ends)', /:not\(canvas\):not\(\.tool-tab-btn\):not\(\.tool-tabs\) \{\s*border-radius: var\(--skb-ui-radius, 8px\) !important;/.test(SRC));
  ck('"How this wallet is built" is drawn wherever the card is filled (generate x2, Silent Payments, opened or imported)', (SRC.match(/try \{ _descRenderComposition\((?:finalDescriptor|spDescriptor|descriptor)\); \}/g) || []).length === 4);
  const comp = fn('_descRenderComposition');
  ck('...from the descriptor alone, with textContent only (no innerHTML)', /_wrecParseDescriptor\(descriptor\)/.test(comp) && !/innerHTML/.test(comp));
  ck('...naming M of N and whether key order matters', /keys must sign/.test(comp) && /sortedmulti/.test(comp) && /fixed order \(multi\)/.test(comp));
  ck('the card has Close', /id="desc-close-btn" onclick="desc_closeOutput\(\)"/.test(SRC) && /desc_state\.currentDescriptor = '';/.test(fn('desc_closeOutput')));
}

// ======== 3b. Open fills the Multisig form (so Generate rebuilds the wallet) ========
console.log('Open a saved multisig wallet: the form:');
{
  const ME = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const calls = [];
  ctx.window.SeedSession = { get: () => ({ mnemonic: ME }) };
  ctx.desc_setMode = (m) => { calls.push('mode:' + m); vm.runInContext('desc_state.mode = ' + JSON.stringify(m), ctx); };
  ctx.desc_updateMsAddrType = () => calls.push('type:' + el('desc-ms-addr-type').value);
  ctx.desc_updateMultisigUI = () => calls.push('ui:' + el('desc-ms-m').value + '-of-' + el('desc-ms-n').value);
  ctx.desc_setScript = (b) => calls.push('script:' + b);
  const keysEmpty = () => [2, 3, 4, 5, 6, 7].every((i) => el('desc-ms-xpub-' + i).value === '' && el('desc-ms-fp-' + i).value === '') && Object.keys(ctx._descCosignerXpubs).length === 0;
  const reset = () => { calls.length = 0; statuses.length = 0; for (let i = 2; i <= 7; i++) { el('desc-ms-xpub-' + i).value = ''; el('desc-ms-fp-' + i).value = ''; } el('desc-ms-passphrase').value = ''; el('desc-passphrase').value = ''; vm.runInContext('desc_state.mode = "verify"; _descCosignerXpubs = {7: {xpub: "old", fp: ""}};', ctx); };
  const open = async (desc) => { vm.runInContext('_savedWallets = ' + JSON.stringify([{ name: 'W', descriptor: desc, added: '' }]), ctx); await ctx.desc_openSavedWallet(0); return statuses.join(' | '); };
  const k = (key, path) => acct(key, path) + '/<0;1>/*';
  const P2 = "48'/0'/0'/2'", P1 = "48'/0'/0'/1'";
  const formKey = (key, path) => '[' + fpHex(key) + '/' + path + ']' + key.derive('m/' + path).publicExtendedKey;

  // This seed listed second, as another wallet app may export it
  reset();
  let st = await open(cs(`wsh(sortedmulti(2,${k(co1, P2)},${k(me, P2)},${k(co2, P2)}))`));
  ck('fills the Multisig form (2-of-3, Native SegWit), then comes back to the Saved Wallets tab', calls.join(',') === 'mode:multi,type:84,ui:2-of-3,mode:saved', calls.join(','));
  ck('Keys 2 and 3 are the other two keys, in the wallet\'s order', el('desc-ms-xpub-2').value === formKey(co1, P2) && el('desc-ms-xpub-3').value === formKey(co2, P2), el('desc-ms-xpub-2').value);
  ck('their fingerprints are filled in', el('desc-ms-fp-2').value === fpHex(co1) && el('desc-ms-fp-3').value === fpHex(co2), el('desc-ms-fp-2').value);
  ck('keys left from another wallet are dropped', ctx._descCosignerXpubs[7] === undefined && ctx._descCosignerXpubs[2].fp === fpHex(co1), JSON.stringify(ctx._descCosignerXpubs));
  ck('the message says the form is filled', /On Build Multi, Keys 2–3 are filled in from it/.test(st), st);

  // Nested SegWit 2-of-2
  reset();
  st = await open(cs(`sh(wsh(sortedmulti(2,${k(me, P1)},${k(co2, P1)})))`));
  ck('Nested SegWit 2-of-2: type 49, Key 2 filled', calls.join(',') === 'mode:multi,type:49,ui:2-of-2,mode:saved' && el('desc-ms-xpub-2').value === formKey(co2, P1), calls.join(','));
  ck('2-of-2 message: "Key 2 is filled in"', /On Build Multi, Key 2 is filled in from it/.test(st), st);

  // Not this seed's wallet
  reset();
  st = await open(cs(`wsh(sortedmulti(2,${k(co1, P2)},${k(co2, P2)},${k(att, P2)}))`));
  ck('a wallet without this seed\'s key: its 2-of-3 shape, Keys 2–3 empty, reason given', calls.join(',') === 'mode:multi,type:84,ui:2-of-3,mode:saved' && keysEmpty() && /Keys 2–3 weren’t filled in: none of its keys is this seed’s key/.test(st) && /73c5da0a/.test(st), st);
  // This seed at another account: Generate would build a different wallet
  reset();
  st = await open(cs(`wsh(sortedmulti(2,${k(me, "48'/0'/1'/2'")},${k(co2, P2)}))`));
  ck('this seed at another account path: not filled', keysEmpty() && /none of its keys/.test(st), st);
  // A passphrase entered under Key 1 changes this seed's key
  reset();
  el('desc-ms-passphrase').value = 'TREZOR';
  st = await open(cs(`wsh(sortedmulti(2,${k(me, P2)},${k(co2, P2)}))`));
  ck('with a Key 1 passphrase that the wallet didn\'t use: not filled, passphrase mentioned', keysEmpty() && /with the Key 1 passphrase/.test(st), st);
  // multi(): the form only builds sortedmulti
  reset();
  st = await open(cs(`wsh(multi(2,${k(me, P2)},${k(co2, P2)}))`));
  ck('multi() (fixed key order): its shape, keys empty, reason given', calls.join(',') === 'mode:multi,type:84,ui:2-of-2,mode:saved' && keysEmpty() && /multi\(\) with a fixed key order/.test(st), st);
  // Single-sig after a multisig: Single-Sig form, its address type, no keys left from the multisig
  reset();
  await open(cs(`wsh(sortedmulti(2,${k(co1, P2)},${k(me, P2)},${k(co2, P2)}))`));
  calls.length = 0; statuses.length = 0;
  st = await open(SS);
  ck('single-sig after a multisig: Single-Sig form, Native SegWit', calls.join(',') === 'mode:single,script:84,mode:saved', calls.join(','));
  ck('single-sig after a multisig: the multisig\'s Keys 2–3 are cleared', keysEmpty(), JSON.stringify(ctx._descCosignerXpubs));
  ck('single-sig of this seed: the message says Generate rebuilds it', /Build Single is set to it/.test(st), st);
  reset();
  st = await open(cs(`tr(${acct(me, "86'/0'/0'")}/<0;1>/*)`));
  ck('Taproot single-sig: script 86', calls.join(',') === 'mode:single,script:86,mode:saved' && /set to it/.test(st), calls.join(',') + ' ' + st);
  reset();
  st = await open(cs(`wpkh(${acct(co1, "84'/0'/0'")}/<0;1>/*)`));
  ck('single-sig of another seed: set to its type, says Generate would build a different wallet', calls.join(',') === 'mode:single,script:84,mode:saved' && /isn’t this seed’s key at m\/84’\/0’\/0’ \(fingerprint 73c5da0a\)/.test(st), st);
  reset();
  el('desc-passphrase').value = 'TREZOR';
  st = await open(SS);
  ck('single-sig with a passphrase it didn\'t use: says so', /with the passphrase entered/.test(st), st);
  // No seed loaded
  reset();
  ctx.window.SeedSession = { get: () => null };
  st = await open(cs(`wsh(sortedmulti(2,${k(me, P2)},${k(co2, P2)}))`));
  ck('no seed loaded (2-of-2): Key 2 empty, reason given', keysEmpty() && /Key 2 wasn’t filled in: no seed is loaded for Key 1/.test(st), st);
}

// ======== 4. Storage: boot.js → File Router → Wallets Watcher → boot.js ========
console.log('Vault storage:');
const py = BOOTSH.slice(BOOTSH.indexOf("<<'SWPYEOF'\n") + 12, BOOTSH.indexOf('\nSWPYEOF', BOOTSH.indexOf("<<'SWPYEOF'\n")));
const dir = mkdtempSync(join(tmpdir(), 'skw-'));
const watcher = (content) => {
  const src = join(dir, 'SAVED_WALLETS.json'), dst = join(dir, 'saved-wallets.json.tmp');
  writeFileSync(src, content); rmSync(dst, { force: true });
  const r = spawnSync('python3', ['-I', '-', src, dst], { input: py, encoding: 'utf8' });
  return { ok: r.status === 0, err: r.stderr, out: existsSync(dst) ? JSON.parse(readFileSync(dst, 'utf8')) : null };
};
const stored = { file: null };
const downloads = [];
const osCtx = vm.createContext({
  JSON, Array, Object, String, Date, Promise, Math, console: { log() {}, warn() {}, error() {} },
  isBootDrive: () => true, _ccTemporarySession: () => osCtx.__temp === true, _isVaultMounted: async () => true, _sleep: async () => {},
  _silentDownload: (name, content) => {
    downloads.push({ name, content });
    // The File Router claims any JSON in seeds/ containing these exact strings.
    if (/"passphrase"/.test(content) || /"safekeep-2fa-backup"/.test(content)) return true;   // stolen → never stored
    const r = watcher(content);
    if (r.ok) stored.file = JSON.stringify(r.out);
    return true;
  },
  // VAULT_FILES.json says which files exist (_skb_vault_files); 'unreadable' = the wallets file's read fails.
  fetch: async (url) => (/VAULT_FILES/.test(url) ? { ok: true, json: async () => ({ files: stored.file ? ['settings/saved-wallets.json'] : [] }) }
    : stored.file && !stored.unreadable ? { ok: true, json: async () => JSON.parse(stored.file) } : { ok: false }),
  VAULT_ROOT: '/media/.safekeep-vault',
});
vm.runInContext([
  "const SAVED_WALLETS_FILE = 'SAVED_WALLETS.json'; const SAVED_WALLETS_MAX = 50; let _savedWalletsMem = []; const _vaultUnreadable = new Set();",
  ...[...BOOTJS.matchAll(/^  const (?:VAULT_FILES_URL|VAULT_LISTS) = [^;]*;/gm)].map((m) => m[0]),
  ...['_readVaultList', 'vaultListUnreadable', '_unreadableError', '_cleanWalletList', 'loadSavedWallets', 'saveSavedWallets'].map(extractBootJs),
].join('\n'), osCtx);
{
  const list = [{ name: 'Family Vault', descriptor: MS, added: '2026-10-17T00:00:00Z' }, { name: 'passphrase', descriptor: SS, added: '' }, { name: 'safekeep-2fa-backup', descriptor: cs(`wpkh(${acct(co1, "84'/0'/0'")}/<0;1>/*)`), added: '' }];
  const r = await osCtx.saveSavedWallets(list);
  ck('save reaches the vault and is confirmed by reading it back', r.saved === true, JSON.stringify(r));
  ck('the download is SAVED_WALLETS.json', downloads.at(-1).name === 'SAVED_WALLETS.json');
  ck('wallets named "passphrase" / the 2FA marker don’t trip the File Router', !/"passphrase"/.test(downloads.at(-1).content) && !/"safekeep-2fa-backup"/.test(downloads.at(-1).content));
  const back = await osCtx.loadSavedWallets();
  ck('load returns the same wallets, names intact', back.length === 3 && back[1].name === 'passphrase' && back[2].name === 'safekeep-2fa-backup' && back[0].descriptor === MS, JSON.stringify(back));
  ck('stored file has only name, descriptor, added', Object.keys(JSON.parse(stored.file).wallets[0]).join() === 'name,descriptor,added');
  osCtx.__temp = true;
  const t = await osCtx.saveSavedWallets(list);
  ck('a Temporary Session refuses to save and loads nothing', t.saved === false && /Temporary Session/.test(t.error) && (await osCtx.loadSavedWallets()).length === 0);
  osCtx.__temp = false;
  // A failed read is not an empty list.
  stored.unreadable = true; const kept = stored.file, sent = downloads.length;
  await osCtx.loadSavedWallets();
  ck('a failed read is reported, not taken for "none saved"', osCtx.vaultListUnreadable('wallets') === true);
  const u = await osCtx.saveSavedWallets([{ name: 'New', descriptor: SS }], []);
  ck('…and nothing is saved over the wallets that couldn’t be read', u.saved === false && /read/.test(u.error) && stored.file === kept && downloads.length === sent, JSON.stringify(u));
  stored.unreadable = false;
  const c = await osCtx.saveSavedWallets([{ name: 'New', descriptor: SS }], []);
  ck('a save made from an out-of-date list is refused', c.saved === false && c.changed === true && stored.file === kept, JSON.stringify(c));
  ck('a save made from the current list works', (await osCtx.saveSavedWallets(back.slice(0, 2), back)).saved === true && osCtx.vaultListUnreadable('wallets') === false);
  ck('client refuses more than 50 wallets', (await osCtx.saveSavedWallets(Array.from({ length: 51 }, (_, i) => ({ name: 'w' + i, descriptor: SS })))).saved === false);
}
{
  const ok = (wallets) => watcher(JSON.stringify({ version: 1, wallets }));
  ck('watcher stores a valid list', ok([{ name: '  Spaced  ', descriptor: SS }]).out?.wallets[0].name === 'Spaced');
  ck('watcher refuses an xprv', !ok([{ name: 'x', descriptor: `wpkh(${me.derive("m/84'/0'/0'").privateExtendedKey}/<0;1>/*)` }]).ok);
  const wif = createBase58check(sha256).encode(Uint8Array.from([0x80, ...me.derive("m/84'/0'/0'/0/0").privateKey, 1]));
  ck('watcher refuses a WIF private key', !ok([{ name: 'x', descriptor: `wpkh(${wif})` }]).ok);
  ck('watcher allows a public key that merely looks long', ok([{ name: 'x', descriptor: SS }]).ok);
  ck('watcher refuses 51 wallets', !ok(Array.from({ length: 51 }, (_, i) => ({ name: 'w' + i, descriptor: SS }))).ok);
  ck('watcher refuses a control character in a name', !ok([{ name: 'a\nb', descriptor: SS }]).ok);
  ck('watcher refuses an empty name', !ok([{ name: '   ', descriptor: SS }]).ok);
  ck('watcher refuses a 65-character name', !ok([{ name: 'x'.repeat(65), descriptor: SS }]).ok);
  ck('watcher refuses a descriptor with a quote', !ok([{ name: 'x', descriptor: SS + '"' }]).ok);
  ck('watcher refuses a 4 KB+ descriptor', !ok([{ name: 'x', descriptor: 'a'.repeat(4097) }]).ok);
  ck('watcher refuses a file over 256 KB', !watcher(JSON.stringify({ wallets: [], pad: 'x'.repeat(262144) })).ok);
  ck('watcher refuses a file without a wallet list', !watcher('{"settings":{}}').ok && !watcher('not json').ok);
  ck('watcher stores an empty list (all wallets removed)', ok([]).out?.wallets.length === 0);
}
{
  ck('watcher only runs in normal boots', /SAVED_WALLETS\*\.json[\s\S]{0,200}EPHEMERAL_MODE" != "1"/.test(BOOTSH));
  ck('watcher writes into settings/ (backed up, restored, wiped with it)', /SAVED_WALLETS_STORED="\$VAULT_MOUNT\/settings\/saved-wallets\.json"/.test(BOOTSH));
  ck('the PSBT Signer reads the list when it opens and waits for it', /_savedWalletsLoading = savedWallets_load\(\);/.test(SRC) && /await _savedWalletsLoading/.test(SRC));
  ck('both audit paths include the saved-wallet check', (SRC.match(/= _psbtAuditWithSavedWallets\(tx, masterKey, my/g) || []).length === 2 && (SRC.match(/= _psbtAuditOutputs\(tx/g) || []).length === 1);
}
rmSync(dir, { recursive: true, force: true });

console.log(`\nSAVED WALLETS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
