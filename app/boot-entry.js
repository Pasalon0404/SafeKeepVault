/**
 * SafeKeepBitcoin — Boot Entry Point (Vite-bundled)
 *
 * This is the JS entry point for boot.html. Vite bundles the shared
 * modules (seed-session, boot) into this file so the boot page works
 * as a single self-contained HTML file on the USB drive.
 */

// Buffer polyfill — vite-plugin-node-polyfills doesn't auto-inject into global scope
import { Buffer } from 'buffer';
window.Buffer = Buffer;

// Crypto libraries — Vite bundles these from node_modules
import * as bip39 from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import * as btcSigner from '@scure/btc-signer';
// Raw curve primitives — needed by auth_verify for BIP-322 ECDSA/Schnorr
// signature checks. Without these, the Message Signer can only inspect the
// witness *shape* and cannot prove the signature actually binds to the
// supplied plaintext message.
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
// Encrypted descriptor backups (BIP-138, DESCRIPTOR_BACKUP_DESIGN.md).
import * as bip138 from './shared/bip138.js';

// QR code generation and scanning
import QRCode from 'qrcode';
import jsQR from 'jsqr';
// UR (Blockchain Commons Uniform Resources): URDecoder is consumed by the
// PSBT and descriptor scanner code on the INPUT side; UR + UREncoder are
// used by the PSBT Signer's ur:crypto-psbt OUTPUT path (new 4th format).
import { UR, UREncoder, URDecoder } from '@ngraveio/bc-ur';

// CBOR decoder — transitive dependency of @ngraveio/bc-ur, used to decode
// crypto-output payloads from UR QR codes into output descriptor strings.
import CBOR from 'cbor-sync';

// SLIP-39: Shamir's Secret Sharing for mnemonic backup
import { generateMnemonics, combineMnemonics, Share as Slip39Share } from 'shamir-mnemonic-ts';

// The demo file (inactive unless the file sets window.SKV_DEMO = 'file' and is
// opened from disk): the warning screen, the network banner and a notice helper.
import { isDemoActive, installDemoUi, notice as demoNotice, demoOpenedFromWeb, stopWrongPlace } from './shared/demo-mode.js';

// Miniscript: policy compilation for advanced custody (wsh(miniscript(...)))
// @bitcoinerlab/miniscript compiles policies → witness scripts
// Uses WASM internally — Vite must be configured to inline the .wasm asset.
// If the WASM build fails, Miniscript features gracefully degrade (see boot.html).
let Miniscript = null;
try {
  const ms = await import('@bitcoinerlab/miniscript');
  Miniscript = { compilePolicy: ms.compilePolicy, compileMiniscript: ms.compileMiniscript };
} catch (e) {
  console.warn('Miniscript library not available — advanced policy features disabled.', e.message);
}

// ---- Typography: embedded fonts (offline, inlined into the single-file build) ----
// The kiosk OS ships no modern UI fonts, so the app used to fall back to the
// generic Linux default (DejaVu). Inter (UI) and JetBrains Mono (keys, words,
// addresses) are bundled from npm (@fontsource-variable/*, OFL-licensed) and
// registered at runtime via the FontFace API. If FontFace is unavailable the
// CSS stack falls back to system fonts. Latin subset only (small).
import _skbInterUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import _skbMonoUrl from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url';
for (const [family, url] of [['SKB Inter', _skbInterUrl], ['SKB JetBrains Mono', _skbMonoUrl]]) {
  try {
    const face = new FontFace(family, `url(${url}) format('woff2')`,
        { weight: '100 900', style: 'normal', display: 'swap' });
    document.fonts.add(face);
    face.load().catch(() => {});
  } catch (_) { /* no FontFace support — system fonts remain */ }
}

// Expose to window so boot.js and inline scripts can use them.
// The demo file uses the same libraries, with your own seeds
// (shared/demo-mode.js).
// The demo file opened from a web address: its <head> already stopped the
// page; if a browser kept going, stop here before any library is exposed.
if (demoOpenedFromWeb()) {
  stopWrongPlace();
  throw new Error('SafeKeep demo file: open it from your computer, not from a web address.');
}
const realBtcMath = { bip39, wordlist, HDKey, btcSigner, secp256k1, schnorr };
const demoActive = isDemoActive();
window.BtcMath = realBtcMath;
window.SKVDemo = Object.freeze({ active: demoActive, notice: demoNotice });
if (demoActive) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installDemoUi);
  else installDemoUi();
}
// shareInfo: decode one share (throws on a bad checksum) and say which set
// it belongs to and how many shares that set needs. No secret is returned.
const slip39ShareInfo = (mnemonic) => {
    const x = Slip39Share.fromMnemonic(mnemonic);
    return { identifier: x.identifier, groupIndex: x.groupIndex, groupThreshold: x.groupThreshold,
             groupCount: x.groupCount, index: x.index, memberThreshold: x.memberThreshold };
};
window.SLIP39 = { generateMnemonics, combineMnemonics, shareInfo: slip39ShareInfo };
window.BIP138 = Object.freeze({ ...bip138 });
window.Miniscript = Miniscript;
// Every QR code drawn on screen asks the page to bring it into view
// (skui_onQrDrawn in boot.html), for both the promise and callback styles.
const qrDrawn = (canvas) => { if (typeof window.skui_onQrDrawn === 'function') window.skui_onQrDrawn(canvas); };
window.QRCode = Object.assign({}, QRCode, {
    toCanvas(...args) {
        const cb = args[args.length - 1];
        if (typeof cb === 'function') {
            args[args.length - 1] = (err, ...rest) => { if (!err) qrDrawn(args[0]); return cb(err, ...rest); };
            return QRCode.toCanvas(...args);
        }
        const done = QRCode.toCanvas(...args);
        if (done && typeof done.then === 'function') done.then(() => qrDrawn(args[0]), () => {});
        return done;
    },
});
window.jsQR = jsQR;
window.UR = UR;
window.UREncoder = UREncoder;
window.URDecoder = URDecoder;
window.CBOR = CBOR;
// Dense QR codes can be played as animated BC-UR (skqr_render in boot.html).
window.AnimatedQR = {
    isDense: (text, ecc) => isDense(QRCode, text, ecc),
    frames: (text) => urBytesFrames({ UR, UREncoder, Buffer }, text),
    frameMs: QR_FRAME_MS,
};

// Import shared modules — Vite will bundle these.
// qr-parser.js must load BEFORE boot.js so the inline scripts in
// boot.html see window.QRParser at the moment they wire up scanners.
import './shared/qr-parser.js';
// silentpayments.js exposes window.SilentPayments for the PSBT Signer's
// BIP-352 / BIP-375 output verification gate. Must load before boot.js so
// the inline audit code sees it.
import './shared/silentpayments.js';
// twofa-parser.js exposes window.TwoFA for the 2FA Backup tool (Tool 16) —
// otpauth:// and otpauth-migration:// (base64 protobuf) decoding. Pure,
// dependency-free; must load before boot.js so inline scanner code sees it.
import './shared/twofa-parser.js';
// entropy-harden.js exposes window.generateHardenedEntropy (+ a passive pointer
// tracker) for the inline amnesia/ephemeral seed paths in boot.html. Imported
// before boot.js so the global is present when those paths run.
import './shared/entropy-harden.js';
// transfer-drive.js exposes window.SKTransfer — the permission-prompt-free
// Transfer Drive bridge (daemon-backed stand-in for showDirectoryPicker).
import './shared/transfer-drive.js';
// dice-fairness.js exposes window.DiceFairness — the chi-squared check behind
// the Entropy Forge's Manual Dice fairness panel.
import './shared/dice-fairness.js';
// entropy-sources.js exposes window.EntropySources — the Entropy Generator's
// entropy credits, Verifiable dice (SeedSigner/COLDCARD method) and camera
// noise-bit sampling.
import './shared/entropy-sources.js';
// entropy-preview.js exposes window.EntropyPreview: the seed words so far,
// shown a share at a time as the Entropy Generator's meter fills.
import './shared/entropy-preview.js';
// coldcard-backup.js exposes window.ColdcardBackup: reads a COLDCARD
// backup.7z (welcome screen → I already have a backup → COLDCARD backup).
import './shared/coldcard-backup.js';
// qr-draw.js exposes window.QrDraw: the SeedQR tool's Draw my SeedQR
// (light box at the template's real size, square by square).
import './shared/qr-draw.js';
// usb-sheet.js exposes window.UsbSheet: lays out a printed sheet (text, boxes,
// QR codes in millimetres) for Print on a USB Printer, and draws its preview.
import './shared/usb-sheet.js';
// Documents in the vault (DOCUMENTS_DESIGN.md): the sealed viewer, and
// pdf.js as text for it. pdf.js never runs in the app's own page: the
// viewer hands its code to an opaque-origin sandboxed frame.
import { openViewer, detectKind, kindLabel, extOf, VIEWABLE } from './shared/document-viewer.js';
import pdfjsLibSource from 'pdfjs-dist/build/pdf.min.mjs?raw';
import pdfjsWorkerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';
window.SKDocViewer = Object.freeze({
  openViewer, detectKind, kindLabel, extOf, VIEWABLE,
  pdfjs: Object.freeze({ lib: pdfjsLibSource, worker: pdfjsWorkerSource }),
});
// core-import.js exposes window.CoreImport — the Descriptor tool's Bitcoin Core
// importdescriptors (watch-only) export.
import './shared/core-import.js';
// pwcheck.js rates the Encrypted Backup password (window.PwCheck); its word
// lists are the ones usbbootdrive/safekeep-pwcheck.py uses on the stick.
import pwcheckLists from '../usbbootdrive/pwcheck-lists.json';
import { buildDictionary, ratePassword, describeRating } from './shared/pwcheck.js';
// The share tools' guided flow (SHARE_TOOLS_DESIGN.md): word boxes with
// autocomplete for BIP-39 and SLIP-39, and the write / check / done screens.
import { mountShareFlow, mountShareChecker } from './shared/share-flow-ui.js';
import { createWordBoxes } from './shared/word-boxes.js';
import { compareShare, splitWords } from './shared/share-flow.js';
import { SLIP39_WORDLIST } from './shared/slip39-wordlist.js';
import { isDense, urBytesFrames, FRAME_MS as QR_FRAME_MS } from './shared/animated-qr.js';
window.ShareFlow = Object.freeze({
    mount: mountShareFlow,
    check: mountShareChecker,
    createWordBoxes,
    compareShare,
    splitWords,
    wordlists: Object.freeze({ bip39: wordlist, slip39: SLIP39_WORDLIST }),
});
let _pwcheckDict = null;
window.PwCheck = {
    rate(password, context) {
        if (!_pwcheckDict) _pwcheckDict = buildDictionary(pwcheckLists.lists);
        return ratePassword(password, context, _pwcheckDict);
    },
    describe: describeRating,
};
// lifehash-icons.js draws a LifeHash beside every [data-lifehash] fingerprint
// (dashboard badge, sidebar, PSBT signer) — the same picture Sparrow shows.
import './shared/lifehash-icons.js';
import './shared/seed-session.js';
import './shared/boot.js';
// Start-up self-check: published test vectors through the bundled crypto
// libraries. A failure stops boot before any tool can be used.
import { buildSelfTests, selfTestGate } from './shared/self-test.js';
import { selfTestDleqOfficialVector } from './shared/silentpayments.js';

// Replace the loading spinner with a plain failure notice. Test names are
// inserted with textContent, never as markup.
function showSelfTestFailure(failed) {
  const spinner = document.querySelector('.boot-spinner');
  if (spinner) spinner.style.display = 'none';
  const text = document.querySelector('.boot-spinner-text');
  if (!text) return;
  text.textContent = '';
  text.style.color = 'var(--skb-danger)';
  text.style.textAlign = 'left';
  const title = document.createElement('strong');
  title.textContent = 'SafeKeep stopped: start-up self-check failed.';
  const why = document.createElement('p');
  why.textContent = 'This computer produced wrong answers for known Bitcoin test vectors, so any seed, ' +
    'key or address it computed could be wrong. Do not use this session. Power off, and boot again ' +
    'from a freshly verified SafeKeep drive or on different hardware.';
  const list = document.createElement('ul');
  list.style.paddingLeft = '1.25rem';
  for (const name of failed) {
    const item = document.createElement('li');
    item.textContent = name;
    list.appendChild(item);
  }
  text.append(title, why, list);
}

// Run the boot sequence once the DOM is ready
document.addEventListener('DOMContentLoaded', async () => {
  const failed = await selfTestGate(document.documentElement, buildSelfTests(realBtcMath, {
    subtle: window.crypto && window.crypto.subtle,
    getRandomValues: (u8) => window.crypto.getRandomValues(u8),
    sp: { selfTestDleqOfficialVector },
    bip138,
  }));
  if (failed.length) {
    console.error('[SELF-TEST] Start-up self-check failed; boot halted:', failed);
    showSelfTestFailure(failed);
    return;
  }
  console.log('[SELF-TEST] Start-up self-check passed.');
  try {
    const result = await window.SafeKeepOS.boot();
    // Hand off to the inline script in boot.html
    if (typeof window.onBootComplete === 'function') {
      window.onBootComplete(result);
    }
  } catch (err) {
    console.error('SafeKeepOS boot failed:', err);
    // Show loading screen error
    const spinner = document.querySelector('.boot-spinner');
    if (spinner) spinner.style.display = 'none';
    const text = document.querySelector('.boot-spinner-text');
    if (text) {
      text.textContent = `Boot error: ${err.message}`;
      text.style.color = 'var(--skb-danger)';
    }
  }
});
