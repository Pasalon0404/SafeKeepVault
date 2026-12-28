// ---- Base43 (Electrum's native QR encoding for PSBTs/txns) ----
// Electrum uses base43 (NOT base64) for its QR transport layer.
// Charset: 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$*+-./:
const _PSBT_BASE43_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$*+-./:';

// ---- QR format change handler ----

// A single Base64 QR stops scanning reliably on a webcam above roughly this
// size (a ~1.1 kB PSBT scanned fine; ~1.4 kB with previous transactions did not).
const _PSBT_UR_AUTO_BYTES = 1200;
let _psbtQrFormatUserChosen = false;   // the user picked a format in the dropdown
let _psbtQrAutoUr = false;             // UR was picked automatically (shown in the hint)

// Which QR format each wallet reads, checked against each wallet's own code
// (Dec 2026): Sparrow, Specter Desktop, BlueWallet and Nunchuk all read
// animated UR (ur:crypto-psbt) of any size; it is also the easiest to scan,
// since every frame is small. Electrum reads only one static QR code (a
// finalized transaction's hex, or a PSBT), so a large transaction goes as a
// file. Specter's own "p1of3" parts are read by Specter only, and Nunchuk
// reads a single QR only as hex, not Base64. QR hardware wallets (SeedSigner
// 0.8.8 and Krux 26.11.0 checked) read UR; their cameras are low-resolution,
// so one dense Base64 QR code is unreliable or unreadable for them.
var _PSBT_WALLETS = {
    sparrow:    { name: 'Sparrow',    steps: 'In Sparrow, open the transaction and click <b>Scan QR</b> under Signatures, then hold this screen up to the computer\u2019s camera.' },
    specter:    { name: 'Specter',    steps: 'In Specter, open the transaction and choose to scan the signed transaction, then hold this screen up to the camera.' },
    bluewallet: { name: 'BlueWallet', steps: 'In BlueWallet, on the transaction waiting for a signature, tap to scan, then point the phone at this screen until every frame is read.' },
    nunchuk:    { name: 'Nunchuk',    steps: 'In Nunchuk, open the pending transaction, choose to import the signature by QR, then point the phone at this screen until every frame is read.' },
    electrum:   { name: 'Electrum',   steps: 'In Electrum, choose <b>Tools \u2192 Load transaction \u2192 From QR code</b> and hold this screen up to the camera.' },
    hardware:   { name: 'a QR hardware wallet', steps: 'On the device (SeedSigner, Krux or another hardware wallet with a camera), choose to scan, then point it at this screen until every frame is read.' },
    other:      { name: 'another wallet', steps: 'Most wallets read UR (ur:crypto-psbt). If yours doesn\u2019t, try the other formats in the Format list.' }
};
var _PSBT_WALLET_KEY = 'safekeepPsbtWallet';
function _psbtWallet() {
    try { var w = localStorage.getItem(_PSBT_WALLET_KEY); return _PSBT_WALLETS[w] ? w : ''; } catch (_) { return ''; }
}

/** The format for this transaction: what the chosen wallet reads, or, with no wallet chosen, the way the PSBT arrived. */
function _psbtFormatFor(wallet) {
    const n = _psbtSignedBytes ? _psbtSignedBytes.length : 0;
    if (_psbtIngestVia === 'courier' && (!wallet || wallet === 'other')) return 'courier-file';
    if (wallet === 'electrum') {
        // One static QR or nothing: a finalized transaction's hex first
        // (Electrum can broadcast it straight away), then the PSBT in Base64.
        if (_psbtRawTxHex && _psbtRawTxHex.length <= PSBT_QR_ANIM_THRESHOLD) return 'electrum-hex';
        if (n && Math.ceil(n / 3) * 4 <= PSBT_QR_ANIM_THRESHOLD && n <= _PSBT_UR_AUTO_BYTES) return 'standard';
        return 'courier-file';
    }
    if (wallet) return 'ur';
    // No wallet chosen yet: answer the way the PSBT came. One small static
    // QR came from a wallet that reads one back; anything else gets UR.
    if (_psbtIngestVia === 'qr' && n && n <= _PSBT_UR_AUTO_BYTES) return 'standard';
    return 'ur';
}

/** Show the wallet buttons and steps for the chosen wallet. */
function _psbtRenderWalletRow() {
    var w = _psbtWallet();
    document.querySelectorAll('.psbt-wallet-btn').forEach(function (b) {
        var on = b.getAttribute('data-wallet') === w;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.classList.toggle('skb-btn--primary', on);
    });
    var steps = document.getElementById('psbt-wallet-steps');
    if (!steps) return;
    if (!w) { steps.textContent = 'Pick it once: SafeKeep then shows the QR code in the format that wallet reads, and remembers your choice.'; return; }
    var extra = '';
    if (w === 'electrum' && _psbtQrFormat === 'courier-file') {
        extra = ' This transaction is too large for one QR code, and Electrum reads only one: it\u2019s shown as a file instead. Receive it with the Courier on the computer, or save it to the Transfer Drive, then open it in Electrum (File \u2192 Load transaction).';
    }
    steps.innerHTML = _PSBT_WALLETS[w].steps + _psbtEscape(extra);
}

// ---- The flash drive (SIGNING_DRIVE_DESIGN.md) ----
// Any FAT32/exFAT flash drive plugged in while SafeKeep runs: pick a
// transaction on it here, and/or save the signed one back to it. The two
// directions are independent of each other and of QR codes.
var _psbtFlash = { present: false, files: [] };
var _psbtFlashBusy = false;
var _psbtFlashSaved = null;   // { name } after a save this session, until the next PSBT

function _psbtFlashAvailable() {
    // Normal boots and Temporary Sessions alike (the flash drive never touches the vault).
    return window.location.protocol === 'file:' && !window.SKV_DEMO
        && !!(window.SafeKeepOS && typeof window.SafeKeepOS.getFlashDrive === 'function');
}
// After the last signature: where to take it, by QR code and, with a flash drive in, by file.
function _psbtTakeItBack() {
    return _psbtFlash && _psbtFlash.present
        ? 'scan the QR code below with your wallet, or save it to the flash drive, to broadcast.'
        : 'scan the QR code below with Sparrow to broadcast.';
}
function _psbtFlashSize(n) { return n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' bytes'; }

/* Set el's HTML only when it changed: the flash drive is looked at every
   2 s, and a redraw takes the keyboard focus and a click in progress. */
function _psbtFlashHtml(el, html) {
    if (el._psbtHtml === html && el.childNodes.length) return;
    el.innerHTML = html;
    el._psbtHtml = html;
}

function _psbtRenderFlashIn() {
    var el = document.getElementById('psbt-flash-in');
    if (!el) return;
    if (!_psbtFlashAvailable()) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    var f = _psbtFlash;
    if (!f.present) {
        if (f.unusable) {
            var KIND = { apfs: 'APFS', hfsplus: 'Mac OS Extended', ntfs: 'NTFS', ext4: 'Linux (ext4)', ext3: 'Linux (ext3)', btrfs: 'Btrfs', unformatted: 'nothing SafeKeep recognizes' };
            _psbtFlashHtml(el, '<div style="font-size: 0.8125rem; color: var(--skb-warning, #f7931a);">A flash drive is plugged in, but SafeKeep can\u2019t read it: it\u2019s formatted as ' +
                _psbtEscape(KIND[f.unusable] || f.unusable) + '. SafeKeep reads ExFAT and MS-DOS (FAT) drives. On a Mac, Disk Utility can format it that way (formatting erases the drive).</div>');
            return;
        }
        _psbtFlashHtml(el, '<div style="font-size: 0.8125rem; color: var(--skb-text-muted);">Or plug in a flash drive with the transaction saved on it (a .psbt file from your wallet).' +
            (f.error ? ' ' + _psbtEscape(f.error) : '') + '</div>');
        return;
    }
    var html = '<div class="psbt-card-title" style="margin-bottom: 0.4rem;">Transactions on the flash drive' +
        (f.label ? ' <span style="font-weight: 400; color: var(--skb-text-muted);">(' + _psbtEscape(f.label) + ')</span>' : '') + '</div>';
    if (!f.files.length) {
        html += '<div style="font-size: 0.8125rem; color: var(--skb-text-muted);">No transactions at the top of this flash drive. In your wallet, save the transaction there as a .psbt file.</div>';
    } else {
        html += '<div style="display: flex; flex-direction: column; gap: 0.35rem;">';
        f.files.forEach(function (file, i) {
            var when = new Date(file.mtime * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            html += '<button type="button" class="skb-btn psbt-flash-file" style="text-align: left; display: flex; justify-content: space-between; gap: 1rem;" ' +
                (_psbtFlashBusy ? 'disabled ' : '') + 'onclick="psbtOpenFromFlash(' + i + ')"><span>' + _psbtEscape(file.name) + '</span>' +
                '<span style="color: var(--skb-text-muted); font-size: 0.8125rem;">' + _psbtFlashSize(file.size) + ' \u00b7 ' + _psbtEscape(when) + '</span></button>';
        });
        html += '</div>';
    }
    if (f.others > 0) html += '<div style="font-size: 0.8125rem; color: var(--skb-text-muted); margin-top: 0.4rem;">Another flash drive is plugged in too; SafeKeep uses one at a time.</div>';
    _psbtFlashHtml(el, html);
}

function _psbtFlashOutStatus(text, kind) {
    var st = document.getElementById('psbt-flash-out-status');
    if (!st) return;
    st.style.display = text ? 'block' : 'none';
    st.textContent = text || '';
    st.style.color = kind === 'ok' ? 'var(--skb-success, #4caf50)' : kind === 'error' ? 'var(--skb-danger)' : 'var(--skb-text)';
}

function _psbtFlashOutName() {
    var fromFile = _psbtIngestVia === 'flash' || _psbtIngestVia === 'file' || _psbtIngestVia === 'courier';
    return fromFile ? (_psbtLoadedFilename || '') : '';
}

function _psbtRenderFlashOut() {
    var box = document.getElementById('psbt-flash-out');
    if (!box) return;
    var show = _psbtFlashAvailable() && !!_psbtSignedBytes && (_psbtFlash.present || !!_psbtFlashSaved || _psbtFlashBusy);
    box.style.display = show ? 'block' : 'none';
    if (!show) return;
    var btn = document.getElementById('psbt-flash-save-btn');
    if (btn) { btn.disabled = _psbtFlashBusy || !_psbtFlash.present; btn.style.display = _psbtFlash.present || _psbtFlashBusy ? '' : 'none'; }
    var hint = document.getElementById('psbt-flash-out-hint');
    if (hint) {
        var stem = (_psbtStripExt(_psbtFlashOutName()) || 'transaction').replace(/-signed(-\d+)?$/, '');
        hint.textContent = _psbtFlash.present
            ? 'Saves ' + stem + '-signed.psbt on the flash drive, then ejects it. Or use the QR code below.'
            : '';
    }
}

/** Read the flash drive's list (from the OS) and redraw both flash drive areas. */
async function psbtFlashRefresh() {
    if (!_psbtFlashAvailable()) return;
    try {
        var d = await window.SafeKeepOS.getFlashDrive();
        _psbtFlash = d && d.present ? d : { present: false, files: [], error: d && d.error, unusable: d && d.unusable };
    } catch (_) { _psbtFlash = { present: false, files: [] }; }
    _psbtRenderFlashIn();
    _psbtRenderFlashOut();
}

/** Pick a transaction file on the flash drive: read it into memory and load it like a scanned one. */
async function psbtOpenFromFlash(i) {
    var file = _psbtFlash.files && _psbtFlash.files[i];
    if (!file || _psbtFlashBusy) return;
    _psbtFlashBusy = true;
    _psbtRenderFlashIn();
    psbtShowStatus('Reading ' + _psbtEscape(file.name) + ' from the flash drive\u2026', 'info');
    try {
        var r = await window.SafeKeepOS.readFromFlashDrive(file.name);
        if (!r.ok) { psbtShowStatus(r.error, 'error'); return; }
        var bytes = r.bytes;
        var magic = bytes.length > 5 && bytes[0] === 0x70 && bytes[1] === 0x73 && bytes[2] === 0x62 && bytes[3] === 0x74 && bytes[4] === 0xff;
        if (!magic) {
            // .txn / .txt files hold the PSBT as Base64 or hex text.
            bytes = _psbtDecodeStaticQr(new TextDecoder().decode(bytes).trim());
            if (!bytes) { psbtShowStatus(_psbtEscape(file.name) + ' doesn\u2019t hold a transaction SafeKeep can read.', 'error'); return; }
        }
        _psbtFlashSaved = null;
        _psbtFlashOutStatus('', '');
        await _psbtIngestComplete(bytes, file.name, 'flash');
        // Loading may have said something that matters more (it couldn't be
        // read, signing is blocked, the change isn't verified): leave that.
        var said = document.getElementById('psbt-status');
        if (!said || !said.textContent.trim() || said.textContent.indexOf('Reading ') === 0)
            psbtShowStatus('Read ' + _psbtEscape(file.name) + ' from the flash drive. You can unplug it now, or leave it in to save the signed transaction back to it.', 'info');
    } catch (e) {
        psbtShowStatus('Reading from the flash drive failed: ' + e.message, 'error');
    } finally {
        _psbtFlashBusy = false;
        _psbtRenderFlashIn();
    }
}

/** Save the signed PSBT to the flash drive (a new NAME-signed.psbt), which is then ejected. */
async function psbtSaveToFlash() {
    if (_psbtFlashBusy || !_psbtSignedBytes) return;
    _psbtFlashBusy = true;
    _psbtRenderFlashOut();
    _psbtFlashOutStatus('Saving to the flash drive \u2014 don\u2019t unplug it\u2026', '');
    try {
        var r = await window.SafeKeepOS.saveToFlashDrive(_psbtFlashOutName(), _psbtSignedBytes);
        if (r.ok) {
            _psbtFlashSaved = { name: r.name };
            _psbtFlashOutStatus('Saved as ' + r.name + '. ' + (r.ejected ? 'You can unplug the flash drive.' : 'Wait a moment before unplugging the flash drive.') +
                ' In your wallet, open that file to broadcast the transaction.', 'ok');
        } else {
            _psbtFlashOutStatus(r.error + ' The transaction is still signed here: save again, or use the QR code.', 'error');
        }
    } catch (e) {
        _psbtFlashOutStatus('Saving didn\u2019t finish: ' + e.message, 'error');
    } finally {
        _psbtFlashBusy = false;
        await psbtFlashRefresh();
    }
}

// While the PSBT Signer is on screen, follow the flash drive every 2 s.
setInterval(function () {
    var st = document.getElementById('state-psbt-signer');
    if (!st || st.offsetParent === null || document.hidden || _psbtFlashBusy) return;
    psbtFlashRefresh();
}, 2000);

/** The user picked their wallet: remember it, and show that wallet's format. */
function psbtSetWallet(w) {
    if (!_PSBT_WALLETS[w]) return;
    try { localStorage.setItem(_PSBT_WALLET_KEY, w); } catch (_) {}
    _psbtQrFormatUserChosen = false;
    _psbtApplyAutoQrFormat();
    _psbtRenderWalletRow();
    _psbtStopQrAnimation();
    _psbtRenderQr();
}

/** The format follows the wallet (or how the PSBT arrived), unless the user picked one in the Format list. */
function _psbtApplyAutoQrFormat() {
    _psbtRenderWalletRow();
    try { _psbtRenderFlashOut(); } catch (_) {}
    if (_psbtQrFormatUserChosen) return;
    const big = !!(_psbtSignedBytes && _psbtSignedBytes.length > _PSBT_UR_AUTO_BYTES);
    const fmt = _psbtFormatFor(_psbtWallet());
    _psbtQrAutoUr = big && fmt === 'ur' && !_psbtWallet();
    const formatSelect = document.getElementById('psbt-qr-format');
    if (_psbtQrFormat === fmt && (!formatSelect || formatSelect.value === fmt)) { _psbtRenderWalletRow(); return; }
    _psbtQrFormat = fmt;
    if (formatSelect) formatSelect.value = fmt;
    if (typeof _psbtReconfigureDensitySlider === 'function') {
        try { _psbtReconfigureDensitySlider(fmt); } catch (_) {}
    }
    _psbtRenderWalletRow();
}

function psbtQrFormatChange(fmt) {
    _psbtQrFormatUserChosen = true;
    _psbtQrAutoUr = false;
    _psbtQrFormat = fmt;
    _psbtStopQrAnimation();
    // Reconfigure the Density slider for the new format's natural unit
    // and sensible range. UR uses bytes-per-fragment (small, 50..400);
    // the legacy pNofM formats use characters-per-chunk (large, 400..1800).
    // Slider value snaps to the current per-format state so the user
    // sees the active size for the format they just picked.
    _psbtReconfigureDensitySlider(fmt);
    _psbtRenderQr();
}

// Per-format slider configuration. Keeps the two density semantics
// (UR bytes vs pNofM chars) cleanly separated even though they share
// the same physical slider control.
var _PSBT_DENSITY_CONFIGS = {
    'ur':           { min:  50, max:  400, step:  25, unit: ' bytes', stateName: '_psbtUrFragmentSize' },
    'standard':     { min: 400, max: 1800, step: 100, unit: ' chars',  stateName: 'PSBT_QR_CHUNK_SIZE' },
    'nunchuk-hex':  { min: 400, max: 1800, step: 100, unit: ' chars',  stateName: 'PSBT_QR_CHUNK_SIZE' },
    'electrum-hex': { min: 400, max: 1800, step: 100, unit: ' chars',  stateName: 'PSBT_QR_CHUNK_SIZE' },
    'courier-file': { min:  50, max:  800, step:  50, unit: ' bytes', stateName: '_psbtCourierChunkSize' }
};

function _psbtReconfigureDensitySlider(fmt) {
    var cfg = _PSBT_DENSITY_CONFIGS[fmt] || _PSBT_DENSITY_CONFIGS['standard'];
    var slider = document.getElementById('psbt-qr-density');
    var label  = document.getElementById('psbt-qr-density-value');
    if (!slider || !label) return;
    // Read the format-appropriate live state value (named indirection
    // so future formats just add an entry to _PSBT_DENSITY_CONFIGS).
    var currentValue = (cfg.stateName === '_psbtUrFragmentSize') ? _psbtUrFragmentSize
        : (cfg.stateName === '_psbtCourierChunkSize') ? _psbtCourierChunkSize
        : PSBT_QR_CHUNK_SIZE;
    slider.min   = String(cfg.min);
    slider.max   = String(cfg.max);
    slider.step  = String(cfg.step);
    slider.value = String(currentValue);
    label.textContent = currentValue + cfg.unit;
}

// ---- User-facing playback controls (Density + Speed) ----
//
// These four functions are wired to the two range sliders in the Signed
// PSBT export card (id="psbt-qr-playback"). Density adjusts the per-frame
// chunk size; Speed adjusts the inter-frame interval. Both knobs apply
// universally to whichever format is selected in the dropdown above —
// the painter (_psbtPaintQr) reads PSBT_QR_CHUNK_SIZE and PSBT_QR_FRAME_MS
// at render time, and ALL three format branches funnel through that
// painter, so a single pair of controls covers standard / nunchuk-hex /
// electrum-hex without per-format wiring.
//
// `oninput` handlers update only the numeric readout label — cheap, runs
// on every pixel of slider drag for snappy feedback. `onchange` handlers
// (slider release) commit the new value into the runtime state and call
// _psbtRenderQr() to tear down any in-flight animation and rebuild from
// scratch at the new size / cadence. The frame counter ("Frame N of M")
// updates automatically because paintFrame inside _psbtPaintQr always
// reads totalFrames from chunks.length each cycle — so when chunks are
// rebuilt at a new density, the counter reflects the new total on the
// very next paint.

function psbtPreviewQrDensity(v) {
    var n = parseInt(v, 10);
    if (!Number.isFinite(n)) return;
    var cfg = _PSBT_DENSITY_CONFIGS[_psbtQrFormat] || _PSBT_DENSITY_CONFIGS['standard'];
    var label = document.getElementById('psbt-qr-density-value');
    if (label) label.textContent = n + cfg.unit;
}

/* Density applies while the slider moves, once it pauses briefly (each new
   density re-encodes the QR codes). Receivers handle the new cut: UR
   decoders ignore parts of another size, and Courier receivers start over. */
var _psbtDensityTimer = null;
function psbtSetQrDensityLive(v) {
    clearTimeout(_psbtDensityTimer);
    _psbtDensityTimer = setTimeout(function () { psbtSetQrDensity(v); }, 200);
}

function psbtSetQrDensity(v) {
    clearTimeout(_psbtDensityTimer);
    var n = parseInt(v, 10);
    // Defensive clamp matching the widest supported range across all
    // formats; per-format min/max enforcement happens via the slider's
    // own HTML attributes (set by _psbtReconfigureDensitySlider).
    if (!Number.isFinite(n) || n < 50 || n > 5000) return;
    // Dispatch to the format-appropriate state variable. UR fragments
    // are sized in bytes (_psbtUrFragmentSize); pNofM chunks are sized
    // in characters (PSBT_QR_CHUNK_SIZE).
    if (_psbtQrFormat === 'ur') {
        _psbtUrFragmentSize = n;
    } else if (_psbtQrFormat === 'courier-file') {
        _psbtCourierChunkSize = n;
    } else {
        PSBT_QR_CHUNK_SIZE = n;
    }
    psbtPreviewQrDensity(v);
    _psbtRenderQr();
}

// Speed slider — inverted mapping for intuitive UX.
//
// The slider's underlying `value` attribute (range 100..500, step 25,
// default 300 — see the <input type="range" id="psbt-qr-speed"> markup)
// is mapped INVERSELY to milliseconds. Moving the thumb to the RIGHT
// (higher raw value) produces a SHORTER interval (faster animation),
// which is what users intuitively expect from a "Speed" control —
// before this inversion, dragging right slowed the animation down,
// since the raw value was passed through as ms directly.
//
// Math: actualMs = (slider.min + slider.max) - rawValue
//                = 600                       - rawValue
//
// Trace:
//   raw 100 (leftmost)  → 500 ms (slowest)
//   raw 300 (default)   → 300 ms (unchanged from pre-inversion default)
//   raw 500 (rightmost) → 100 ms (fastest)
//
// The pivot 600 = slider.min(100) + slider.max(500). Inlined as a
// constant rather than read from the DOM each call — the slider's
// HTML attributes are fixed at build time, so this can't drift.
var _PSBT_SPEED_INVERT_PIVOT = 600;

function psbtPreviewQrFrameMs(v) {
    var n = parseInt(v, 10);
    if (!Number.isFinite(n)) return;
    // Display the ACTUAL ms (post-inversion) so the readout matches
    // the real setInterval cadence the painter uses. Otherwise the
    // user would see "500 ms" while the animation ran at 100 ms.
    var actualMs = _PSBT_SPEED_INVERT_PIVOT - n;
    var label = document.getElementById('psbt-qr-speed-value');
    if (label) label.textContent = actualMs + ' ms';
}

function psbtSetQrFrameMs(v) {
    var n = parseInt(v, 10);
    if (!Number.isFinite(n)) return;
    // Bounds check operates on the COMPUTED actualMs, not the raw
    // slider value — the safe ms range (50..2000) is what's actually
    // meaningful for setInterval; the slider's raw range can vary.
    var actualMs = _PSBT_SPEED_INVERT_PIVOT - n;
    if (actualMs < 50 || actualMs > 2000) return;
    PSBT_QR_FRAME_MS = actualMs;
    psbtPreviewQrFrameMs(v);
    // Applied at once, keeping the frame position: re-time the running
    // animation instead of rendering it again from the first frame.
    if (_psbtQrAnimTimer && _psbtQrPaintFrame) {
        clearInterval(_psbtQrAnimTimer);
        _psbtQrAnimTimer = setInterval(_psbtQrPaintFrame, PSBT_QR_FRAME_MS);
    }
}

// Toggle the visual enabled-state of the Density + Speed sliders based
// on whether the painter just took the static or animated branch. Called
// from inside _psbtPaintQr at the end of each branch so the controls
// always reflect the actual mode of the QR the user is looking at. We
// don't *prevent* the user from dragging the sliders in static mode —
// the controls will still update PSBT_QR_CHUNK_SIZE / PSBT_QR_FRAME_MS
// and re-render — but the visual cue + note tell the user the changes
// don't currently have an observable effect.
function _psbtSetPlaybackControlsAnimated(animated) {
    var density = document.getElementById('psbt-qr-density');
    var speed   = document.getElementById('psbt-qr-speed');
    var note    = document.getElementById('psbt-qr-playback-static-note');
    if (density) density.disabled = !animated;
    if (speed)   speed.disabled   = !animated;
    if (note)    note.style.display = animated ? 'none' : 'block';
}

// ---- QR rendering engine (multi-format) ----

async function _psbtRenderQr() {
    if (!window.QRCode) return;

    const canvas = document.getElementById('psbt-qr-canvas');
    const counterEl = document.getElementById('psbt-qr-frame-counter');
    const titleEl = document.getElementById('psbt-qr-title');
    const hintEl = document.getElementById('psbt-qr-hint');
    const formatSelect = document.getElementById('psbt-qr-format');

    _psbtStopQrAnimation();

    // Task #92: start every render with the BlueWallet UR-encoding
    // advisory hidden. The shared painter (_psbtPaintQr) flips it back
    // to display:block on the static-vs-animated branch when the
    // payload crosses PSBT_QR_ANIM_THRESHOLD. Resetting here means
    // early-returns below ("No signed PSBT", "No finalized transaction",
    // encoding-failure bailouts) leave the advisory in its clean
    // hidden state instead of showing a stale warning from the
    // previous render.
    var _urWarnEl = document.getElementById('psbt-bluewallet-ur-warning');
    if (_urWarnEl) _urWarnEl.style.display = 'none';

    // Determine what payload to encode based on format
    let payload = null;
    let titleText = '';
    let hintText = '';

    // Availability policy (task #90): ALL three format options remain
    // visible and selectable at all times — no size-based or multisig-
    // based disabling. Rationale: a multisig PSBT that's still waiting
    // on co-signer signatures can't produce a finalized raw tx, but the
    // user still has a legitimate need to try the Standard (Base64)
    // format since BlueWallet rejects the Nunchuk Raw Hex path for
    // multisig imports. Each branch handler below owns its own
    // precondition check and shows a graceful "No finalized transaction
    // available" / "No signed PSBT available" message when its
    // prerequisite isn't met — no forced fallback to a sibling option,
    // which previously clobbered the user's deliberate choice.
    //
    // (Former disabling + forced-swap logic removed per task #90.)
    var _allFormatOpts = formatSelect ? formatSelect.querySelectorAll('option') : [];
    for (var _foi = 0; _foi < _allFormatOpts.length; _foi++) {
        _allFormatOpts[_foi].disabled = false;
    }

    if (_psbtQrFormat === 'ur') {
        // ---- UR (ur:crypto-psbt) — animated BC-UR ----
        //
        // The BlueWallet-compatible animated format. Encodes the raw PSBT
        // bytes as a CBOR byte string (inverse of the input scanner's
        // ur.decodeCBOR() call at the _psbtHandleUrFrame path), wraps it
        // in a UR with type 'crypto-psbt' per BCR-2020-006, and emits
        // exactly fragmentsLength deterministic frames. Decoders that
        // implement fountain mode collect mixtures for error-correction;
        // decoders that only understand pure frames work just as well
        // because we cycle the deterministic M frames — and that's all
        // they need to assemble the message.
        //
        // Unlike the legacy pNofM path, the static-vs-animated decision
        // here is made by the encoder itself: maxFragmentLength is the
        // input, fragmentsLength === 1 means "the PSBT fits in a single
        // UR fragment", which we render as a one-frame static QR. No
        // PSBT_QR_ANIM_THRESHOLD involved.
        if (!_psbtSignedBytes) {
            counterEl.textContent = 'No signed PSBT available';
            return;
        }
        if (!window.UR || !window.UREncoder || !window.CBOR || !window.Buffer) {
            counterEl.textContent = 'UR libraries not loaded (rebuild boot.html with Vite).';
            return;
        }
        titleEl.textContent = 'Signed PSBT — UR (ur:crypto-psbt)';
        hintEl.textContent  = 'Animated UR. Read by Sparrow, Specter, BlueWallet, Nunchuk, SeedSigner, Krux and Keystone.' +
            (_psbtQrAutoUr ? ' Chosen automatically: this transaction is too large to scan reliably as one Base64 QR.' : '');
        try {
            // 1. CBOR-wrap the raw PSBT bytes. The input scanner pulls
            //    bytes back out via ur.decodeCBOR(),
            //    so this is the symmetric encode step. CBOR
            //    encoding of a Buffer produces a major-type-2 byte
            //    string, which is exactly what crypto-psbt expects.
            var psbtBuf = window.Buffer.from(_psbtSignedBytes);
            var cborPayload = window.CBOR.encode(psbtBuf);

            // 2. Build the UR object. Type 'crypto-psbt' per BCR-2020-006.
            var urObj = new window.UR(cborPayload, 'crypto-psbt');

            // 3. Encoder at user-selected fragment size (bytes per
            //    fragment BEFORE bytewords; rendered string is roughly
            //    2× that plus the ur:type/seq/checksum prefix).
            var encoder = new window.UREncoder(urObj, _psbtUrFragmentSize);
            var totalFrames = encoder.fragmentsLength;

            // 4. Materialize the deterministic frame set.
            var urFrames = new Array(totalFrames);
            for (var ui = 0; ui < totalFrames; ui++) urFrames[ui] = encoder.nextPart();

            // QR options: chunky modules (errorCorrection L), generous
            // quiet zone (margin 4) — matches the hex branches' phone-
            // camera-friendly tuning.
            var urQrOpts = {
                width: 580,
                margin: 4,
                errorCorrectionLevel: 'L',
                color: { dark: '#000000', light: '#ffffff' }
            };

            // 5. Total rendered character count (for the counter label).
            var totalUrChars = 0;
            for (var uj = 0; uj < urFrames.length; uj++) totalUrChars += urFrames[uj].length;

            // Counter builder for UR — note the "fragments" wording
            // matches BC-UR vocabulary; not "chunks".
            var urCounterBuilder = function (s) {
                var sizeNote = _psbtUrFragmentSize + ' B/fragment';
                return s.animated
                    ? 'UR — Fragment ' + s.frame + ' of ' + s.total +
                      ' (' + sizeNote + ', ' + totalUrChars.toLocaleString() + ' total chars)'
                    : 'UR — single fragment (' + s.totalChars.toLocaleString() + ' chars)';
            };

            if (totalFrames <= 1) {
                // Whole PSBT fits in one UR fragment — render statically.
                await window.QRCode.toCanvas(canvas, urFrames[0], urQrOpts);
                _psbtStripCanvasInlineSize(canvas);
                counterEl.textContent = urCounterBuilder({
                    animated: false,
                    frame: 1,
                    total: 1,
                    totalChars: urFrames[0].length
                });
                _psbtSetPlaybackControlsAnimated(false);
                return;
            }

            _psbtSetPlaybackControlsAnimated(true);
            await _psbtAnimateFrames(canvas, urFrames, urQrOpts, counterEl, urCounterBuilder, totalUrChars);
        } catch (eUr) {
            counterEl.textContent = 'UR encoding failed: ' + eUr.message;
        }
        return;

    } else if (_psbtQrFormat === 'courier-file') {
        // ---- FILE (COURIER) — animated file loop ----
        // For wallets that only take files (e.g. Trezor Suite): The Courier
        // on the computer receives this loop and saves it as a .psbt file.
        if (!_psbtSignedBytes) {
            counterEl.textContent = 'No signed PSBT available';
            return;
        }
        const fileName = _psbtCourierExportName();
        const frames = _psbtCourierFrames(_psbtSignedBytes, fileName, _psbtCourierChunkSize);
        titleEl.textContent = 'Signed PSBT \u2014 File (Courier)';
        hintEl.textContent = 'Plays the signed PSBT as a file. On the computer, open The Courier \u2192 Receive and point it at this screen, ' +
            'then save the file (' + fileName + ') and open it in your wallet.';
        const opts = { width: 580, margin: 4, errorCorrectionLevel: 'L', color: { dark: '#000000', light: '#ffffff' } };
        const counter = function(st) {
            return 'Courier file \u2014 chunk ' + st.frame + ' of ' + st.total + ' (' + fileName + ', ' +
                _psbtSignedBytes.length.toLocaleString() + ' bytes, ' + _psbtCourierChunkSize + ' B/chunk)';
        };
        try {
            if (frames.length === 1) {
                await window.QRCode.toCanvas(canvas, frames[0], opts);
                _psbtStripCanvasInlineSize(canvas);
                counterEl.textContent = counter({ frame: 1, total: 1 });
                _psbtSetPlaybackControlsAnimated(false);
                return;
            }
            _psbtSetPlaybackControlsAnimated(true);
            await _psbtAnimateFrames(canvas, frames, opts, counterEl, counter, 0);
        } catch (eCf) {
            counterEl.textContent = 'Courier file encoding failed: ' + eCf.message;
        }
        return;

    } else if (_psbtQrFormat === 'electrum-hex') {
        // ---- ELECTRUM RAW HEX QR ----
        // Live-fire finding (Dave): Electrum's camera parser rejects
        // the `bitcoin:?tx=<hex>` URI scheme and the base43 PSBT
        // format entirely. What Electrum actually wants is the
        // SAME thing Nunchuk wants — the pure, prefix-free raw
        // transaction hex as an Alphanumeric-mode QR. Pasting the
        // raw hex into a dumb text-to-QR generator and scanning it
        // with Electrum worked instantly.
        //
        // So this branch mirrors the Nunchuk hex branch exactly,
        // just pointed at `_psbtRawTxHex` (the finalized tx) rather
        // than `_psbtSignedBytes` (the PSBT). Same optical levers:
        //   • width: 580 — big modules so the camera's autofocus
        //     can lock without sub-millimetre accuracy
        //   • margin: 4 — generous quiet zone
        //   • errorCorrectionLevel: 'L' — fewest modules → chunkiest
        //     version for a given payload
        // And the payload is upper-cased so the qrcode library
        // places it in Alphanumeric mode (A-Z + 0-9) for ~1.8×
        // density vs Byte mode. No prefixes, no URIs, no base43.
        if (!_psbtRawTxHex) {
            counterEl.textContent = 'No finalized transaction available';
            hintEl.textContent = 'Transaction must be fully signed to use Electrum raw hex format.';
            return;
        }
        var electrumHexPayload = _psbtRawTxHex.toUpperCase();
        if (electrumHexPayload.length > PSBT_QR_ANIM_THRESHOLD) {
            _psbtSetPlaybackControlsAnimated(false);
            titleEl.textContent = 'Raw Transaction — Raw Hex Type 2 (Electrum)';
            hintEl.textContent = 'Too large for one QR code, and Electrum reads only one. Choose File (Courier), or save the PSBT to the Transfer Drive.';
            counterEl.textContent = electrumHexPayload.length.toLocaleString() + ' hex chars: too large for one QR code';
            try { canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); } catch (_) {}
            return;
        }
        titleEl.textContent = 'Raw Transaction — Raw Hex Type 2 (Electrum)';
        hintEl.textContent  = "Scan with Electrum's camera to broadcast. Raw hex (alphanumeric mode).";
        // Route through the shared painter: below threshold → single
        // static frame (original behavior); above threshold → animated
        // multipart frames Electrum can reassemble. Optical levers
        // preserved: width 580, margin 4, error correction L for the
        // chunkiest modules Electrum's camera can handle.
        await _psbtPaintQr(canvas, electrumHexPayload, {
            width: 580,
            margin: 4,
            errorCorrectionLevel: 'L',
            color: { dark: '#000000', light: '#ffffff' }
        }, counterEl, function (s) {
            var chars = s.totalChars.toLocaleString() + ' hex chars';
            return s.animated
                ? 'Animated QR — Frame ' + s.frame + ' of ' + s.total + ' (' + chars + ' total)'
                : 'Static QR (1 of 1) — ' + chars;
        });
        return;

    } else if (_psbtQrFormat === 'nunchuk-hex') {
        // ---- NUNCHUK RAW HEX QR ----
        // Breakthrough from live-fire testing: Nunchuk's camera
        // rejected animated BC-UR and Base64, but scanned a raw-hex
        // QR of the signed PSBT instantly. This branch renders the
        // PSBT bytes as a single static QR containing the continuous
        // uppercase-hex representation — alphanumeric-mode-friendly
        // and the format Nunchuk actually accepts.
        //
        // Optical levers retained (scoped to THIS branch only —
        // Dave's containment rule):
        //   • errorCorrectionLevel: 'L' — fewest modules, chunky QR
        //   • margin: 4 — generous quiet zone for phone cameras
        // No UR wrapping. Below PSBT_QR_ANIM_THRESHOLD we still emit
        // a single static hex QR (the format Nunchuk live-fire-tested
        // clean). Above threshold we hand off to the animated multipart
        // painter — Nunchuk's firmware reliably reassembles pNofM frames
        // even though it rejects BC-UR.
        if (!_psbtSignedBytes) {
            counterEl.textContent = 'No signed PSBT available';
            return;
        }
        var hexPayload;
        try {
            hexPayload = Array.prototype.map.call(_psbtSignedBytes, function (b) {
                return (b & 0xff).toString(16).padStart(2, '0');
            }).join('').toUpperCase();
        } catch (eHex) {
            counterEl.textContent = 'Hex encoding failed: ' + eHex.message;
            return;
        }
        titleEl.textContent = 'Signed PSBT — Raw Hex Type 1 (Nunchuk)';
        if (hexPayload.length > PSBT_QR_ANIM_THRESHOLD) {
            _psbtSetPlaybackControlsAnimated(false);
            hintEl.textContent = 'Too large for one QR code, and Nunchuk reads hex only as one. Choose UR (ur:crypto-psbt): Nunchuk reads it at any size.';
            counterEl.textContent = hexPayload.length.toLocaleString() + ' hex chars: too large for one QR code';
            try { canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); } catch (_) {}
            return;
        }
        hintEl.textContent  = "Scan with Nunchuk's camera to broadcast. Raw hex (alphanumeric mode).";
        // Route through the shared painter so large multisig PSBTs —
        // which routinely exceed single-frame capacity in hex form —
        // switch automatically to animated multipart frames. Same
        // optical levers as the Electrum branch (width 580, margin 4,
        // error correction L) because Nunchuk's camera has the same
        // lock-on constraints as Electrum's.
        await _psbtPaintQr(canvas, hexPayload, {
            width: 580,
            margin: 4,
            errorCorrectionLevel: 'L',
            color: { dark: '#000000', light: '#ffffff' }
        }, counterEl, function (s) {
            var chars = s.totalChars.toLocaleString() + ' hex chars';
            return s.animated
                ? 'Animated QR — Frame ' + s.frame + ' of ' + s.total + ' (' + chars + ' total)'
                : 'Static QR (1 of 1) — ' + chars;
        });
        return;

    } else {
        // ---- STANDARD MODE (Sparrow / BlueWallet / generic) ----
        // Base64-encoded raw PSBT bytes — the universal format
        if (!_psbtSignedBytes) {
            counterEl.textContent = 'No signed PSBT available';
            return;
        }
        const base64 = btoa(String.fromCharCode(..._psbtSignedBytes));
        payload = base64;
        titleText = 'Signed PSBT — Standard (Base64)';
        hintText = 'Point your coordinator wallet\'s camera at this QR code to transfer the signed PSBT.';
    }

    titleEl.textContent = titleText;
    hintEl.textContent = hintText;

    if (!payload) {
        counterEl.textContent = 'No data to encode';
        return;
    }

    // Route through the shared painter. Historically this branch had
    // its own inline static/animated split with a threshold at 2953
    // chars (the alphanumeric capacity of QR version 40). The shared
    // painter now uses PSBT_QR_ANIM_THRESHOLD (2800) — a hair below
    // that ceiling. See the regression note at the constant's
    // declaration: BlueWallet CANNOT decode our legacy `pNofM`
    // multipart output for Base64 PSBTs, so we MUST keep typical
    // 1-in/2-out PSBTs (~1500 chars) inside the single-frame static
    // path. Only genuinely massive multisig payloads cross the
    // threshold and animate.
    //
    // Error-correction choice: default EC handles payloads up to the
    // threshold without throwing. Animated frames are ≤ 1800 chars
    // each (PSBT_QR_CHUNK_SIZE) which also fits at default EC.
    //
    // Chunk format (animated path only): plain `pNofM <chunk>` legacy
    // multipart — understood by Sparrow, Specter, Nunchuk, Electrum.
    // NOT understood by BlueWallet for Base64, which is exactly why
    // BlueWallet-compatible payloads must stay inside the static
    // threshold rather than crossing into animation.
    await _psbtPaintQr(canvas, payload, {
        width: 580,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' }
    }, counterEl, function (s) {
        var chars = s.totalChars.toLocaleString() + ' chars';
        return s.animated
            ? 'Animated QR — Frame ' + s.frame + ' of ' + s.total + ' (' + chars + ' total)'
            : 'Static QR — ' + chars;
    });
}

// Name of the signed file sent with The Courier: "<loaded name>-signed.psbt".
function _psbtCourierExportName() {
    const stem = _psbtStripExt(_psbtLoadedFilename).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[.\s]+/, '').slice(0, 60).trim();
    return (stem || 'transaction') + '-signed.psbt';
}

// The Courier's file frames: loop/index/total~name~ext~mime~base64~checksum
// (see shared/qr-parser.js). The loop number is 0 throughout: receivers
// collect chunks by index and ignore it.
function _psbtCourierFrames(bytes, fileName, chunkSize) {
    const dot = fileName.lastIndexOf('.');
    const base = dot > 0 ? fileName.substring(0, dot) : fileName;
    const ext = dot > 0 ? fileName.substring(dot + 1) : '';
    const size = Math.max(1, chunkSize | 0);
    const total = Math.max(1, Math.ceil(bytes.length / size));
    const frames = [];
    for (let i = 0; i < total; i++) {
        const chunk = bytes.subarray(i * size, (i + 1) * size);
        let bin = '', sum = 0;
        for (let j = 0; j < chunk.length; j++) { bin += String.fromCharCode(chunk[j]); sum += chunk[j]; }
        frames.push('0/' + i + '/' + total + '~' + encodeURIComponent(base) + '~' + encodeURIComponent(ext) +
            '~application/octet-stream~' + btoa(bin) + '~' + sum.toString(16).padStart(8, '0'));
    }
    return frames;
}

function _psbtStopQrAnimation() {
    if (_psbtQrAnimTimer) {
        clearInterval(_psbtQrAnimTimer);
        _psbtQrAnimTimer = null;
    }
}

// ---- Animated multi-frame QR painter (shared across all formats) ----
//
// Large multisig PSBTs routinely exceed what a single QR frame can
// carry. More insidiously, even payloads that fit create such dense
// modules that commodity phone cameras can't lock focus. Rather than
// trying to cram everything into one frame and letting QRCode.toCanvas
// throw, we split above a conservative threshold and cycle chunks on a
// setInterval — the "animated QR" pattern BlueWallet, Sparrow, Nunchuk,
// Electrum, and Specter all natively consume.
//
// PSBT_QR_ANIM_THRESHOLD — character count above which we switch from
// a static single-frame render to an animated multi-frame render. Set
// to 2800 — just below the ~2953-char alphanumeric capacity of QR
// version 40 with error-correction L. This value is deliberately HIGH,
// not low, and is wedged in place for a live-fire-verified reason:
//
//   REGRESSION HISTORY — do not lower this without reading this note:
//   A previous iteration (task #87) set the threshold to 1000 with the
//   reasoning that smaller QRs are easier for phone cameras to scan.
//   This turned out to be actively harmful: BlueWallet — our single
//   biggest coordinator — CANNOT decode the legacy `pNofM` multipart
//   format for Base64 PSBTs. It expects either a raw un-chunked Base64
//   string in a single frame, or the modern `ur:crypto-psbt` fountain
//   format for animated input. Since we emit `pNofM` (widest
//   compatibility for Nunchuk/Electrum/Sparrow/Specter, who DO support
//   it) and we are NOT implementing BCR-2020-005 UR encoding, we must
//   keep typical 1-in/2-out PSBTs (which are ~1500 chars in Base64)
//   firmly inside the STATIC single-frame branch. 2800 swallows those
//   with headroom to spare while still triggering animation for the
//   genuinely large multisig payloads that truly cannot fit.
//
// PSBT_QR_CHUNK_SIZE — the per-frame data slice. Raised to 1800 to
// stay well under the threshold while producing reasonable-density
// frames that coordinator wallets can lock onto. Leaves generous
// headroom for the "pNofM " prefix so each frame's total rendered
// payload stays under the static-scan ceiling.
//
// PSBT_QR_FRAME_MS — cycle interval. 300ms is the sweet spot cited by
// BlueWallet and Sparrow — slow enough for a phone camera to lock and
// decode each frame, fast enough that a ~10-frame PSBT finishes in
// ~3 seconds of on-screen time.
//
// Runtime mutability: PSBT_QR_CHUNK_SIZE and PSBT_QR_FRAME_MS below are
// declared with `var` so the user-facing Density and Speed sliders in
// the Signed-PSBT export card (id="psbt-qr-playback") can reassign them
// at runtime — see psbtSetQrDensity / psbtSetQrFrameMs near the bottom
// of this script block. The values written here are the DEFAULTS used
// when the page first loads (and the values the sliders snap to in
// their HTML `value=` attributes). PSBT_QR_ANIM_THRESHOLD stays fixed
// because it's a static-vs-animated architectural boundary, not a
// per-scan tunable.
var PSBT_QR_ANIM_THRESHOLD = 2800;
var PSBT_QR_CHUNK_SIZE = 1800;   // user-tunable via Density slider (range 400..1800)
var PSBT_QR_FRAME_MS = 300;      // user-tunable via Speed slider   (range 100..500)

// UR-specific fragment size in BYTES (max bytes per UR fragment before
// bytewords encoding doubles the rendered character count). Default 200
// is the BlueWallet sweet spot: small enough that typical phone cameras
// can lock onto each frame without focus hunting, big enough that a
// typical 2-of-3 multisig PSBT (~1.5–2 KB) finishes in 10–15 frames.
// Range exposed to the user: 50..400 bytes via the Density slider when
// the UR format is the active selection. The slider is reconfigured by
// psbtQrFormatChange() each time the user picks a different format.
var _psbtUrFragmentSize = 200;
var _psbtCourierChunkSize = 500;   // bytes per Courier file chunk (the Courier's own default)

// Format chosen for animated frames: `pNofM <chunk>`. This is the
// legacy multipart format first popularized by Specter-Desktop and
// now understood by virtually every PSBT-capable wallet that accepts
// animated-QR input. We deliberately avoid BC-UR here because Nunchuk
// and Electrum have historically had flaky BC-UR decoders and the
// live-fire testing notes above document that
// both wallets reject BC-UR but accept plain prefix-free payloads.
// `pNofM` is the widest-compatibility denominator.
//
// Paints `payload` onto `canvas`. Below the threshold: single static
// QR. At or above: chunked + animated via setInterval. The timer
// handle is stashed in _psbtQrAnimTimer so _psbtStopQrAnimation() can
// tear it down from psbtBackToDashboard (tool close), psbtResetToIngest
// (new transaction), psbtQrFormatChange (format swap), and the top of
// _psbtRenderQr (defense-in-depth before each re-render).
//
// counterBuilder is a caller-supplied formatter so each branch can
// still customize its status-line wording ("hex chars" vs "chars",
// "Nunchuk Raw Hex" vs "Electrum Raw Hex", etc.).
// Strip the inline `style.width` / `style.height` that QRCode.toCanvas
// writes onto the canvas after every render. Those inline values match
// the bitmap dimension (e.g. 580px) and would otherwise outrank the
// stylesheet's `width: 100%` rule, locking the on-screen size and
// making a user-resized wrapper look like it's CROPPING the QR.
// We keep the HTML width/height ATTRIBUTES intact (those control the
// internal bitmap resolution and must stay at 580 to keep modules
// crisp at full zoom) — only the CSS inline display-size is removed.
function _psbtStripCanvasInlineSize(canvas) {
    if (!canvas || !canvas.style) return;
    try {
        canvas.style.removeProperty('width');
        canvas.style.removeProperty('height');
    } catch (e) { /* belt-and-braces — !important in CSS is the primary defense */ }
}

async function _psbtPaintQr(canvas, payload, qrOpts, counterEl, counterBuilder) {
    // Defense-in-depth: stop any prior animation before we decide what
    // to do. Callers already invoke this, but the belt-and-braces call
    // here means a direct call to _psbtPaintQr (hypothetical future
    // reuse) can never leak a stale interval.
    _psbtStopQrAnimation();

    // Task #92: BlueWallet UR-encoding advisory toggle. Single control
    // point for all three format branches (standard/nunchuk-hex/
    // electrum-hex) — each branch computes its own final payload
    // (Base64-encoded, uppercase hex, etc.) with a slightly different
    // character count, and the shared painter sees the exact string
    // that's about to get rendered. When we're on the animated path
    // (payload.length > PSBT_QR_ANIM_THRESHOLD) BlueWallet's legacy
    // `pNofM` multipart decoder rejects our frames with "Invalid Magic
    // Number" — its only supported animated input is ur:crypto-psbt,
    // which we intentionally don't ship. So we surface the muted
    // advisory pointing the user at the plaintext Transfer Drive as
    // the correct path. On the static branch we keep it hidden —
    // single-frame Base64 works in BlueWallet, so no warning needed.
    var _urWarnEl = document.getElementById('psbt-bluewallet-ur-warning');
    if (_urWarnEl) {
        _urWarnEl.style.display =
            (payload && payload.length > PSBT_QR_ANIM_THRESHOLD) ? 'block' : 'none';
    }

    if (payload.length <= PSBT_QR_ANIM_THRESHOLD) {
        // ---- Static single-frame path ----
        try {
            await window.QRCode.toCanvas(canvas, payload, qrOpts);
            // QRCode.toCanvas writes inline `style.width`/`style.height`
            // on the canvas matching the bitmap dimension (e.g. 580px).
            // For the signed-PSBT canvas living inside the .psbt-qr-resizer
            // wrapper this would lock the on-screen size to 580px and make
            // the user-drag of the wrapper LOOK like a crop. Strip the
            // inline values so the stylesheet's `width: 100%` wins.
            _psbtStripCanvasInlineSize(canvas);
            counterEl.textContent = counterBuilder({
                animated: false,
                frame: 1,
                total: 1,
                totalChars: payload.length
            });
            // Static frame — density / speed sliders have no observable
            // effect, so visually gray them out and surface the small
            // "applies to animated only" note. See _psbtSetPlaybackControlsAnimated.
            _psbtSetPlaybackControlsAnimated(false);
        } catch (eStatic) {
            counterEl.textContent = 'QR generation failed: ' + eStatic.message;
        }
        return;
    }

    // ---- Animated multi-frame path ----
    // Density + Speed sliders are meaningful here — enable them and hide
    // the static-only note. _psbtRenderQr will be re-invoked on any
    // slider commit (onchange) to rebuild chunks at the new size and
    // restart setInterval at the new cadence.
    _psbtSetPlaybackControlsAnimated(true);
    var chunks = [];
    for (var i = 0; i < payload.length; i += PSBT_QR_CHUNK_SIZE) {
        chunks.push(payload.slice(i, i + PSBT_QR_CHUNK_SIZE));
    }
    var totalFrames = chunks.length;
    // Build the final frame payloads up front: each pNofM frame is the
    // chunk prefixed with its "p<idx>of<total> " sequence header.
    var frames = new Array(totalFrames);
    for (var k = 0; k < totalFrames; k++) {
        frames[k] = 'p' + (k + 1) + 'of' + totalFrames + ' ' + chunks[k];
    }
    // Hand off to the shared animator. payload.length is the raw chunk
    // total (used by counterBuilder for "N total chars" — still semantic
    // for the legacy formats); the animator handles cycling + counter
    // updates identically for pNofM and UR.
    await _psbtAnimateFrames(canvas, frames, qrOpts, counterEl, counterBuilder, payload.length);
}

// Generic frame animator. Cycles a pre-built array of complete QR
// payload strings at PSBT_QR_FRAME_MS, updating the frame counter via
// counterBuilder on every tick. Used by:
//   • the pNofM legacy path (frames already wrapped with "p<i>of<N> "
//     prefix by _psbtPaintQr's animated branch);
//   • the UR path (frames are complete `ur:crypto-psbt/...` strings
//     produced by UREncoder.nextPart()).
// Defense-in-depth: stops any prior animation before starting, so the
// caller is free to invoke us straight after a state change without
// having to call _psbtStopQrAnimation() themselves.
async function _psbtAnimateFrames(canvas, frames, qrOpts, counterEl, counterBuilder, totalChars) {
    _psbtStopQrAnimation();
    var totalFrames = frames.length;
    var frameIdx = 0;

    async function paintFrame() {
        try {
            await window.QRCode.toCanvas(canvas, frames[frameIdx], qrOpts);
            // Strip inline width/height so the resizable wrapper's
            // stylesheet width:100% rule wins on every animated frame —
            // without this the QR bitmap appears to "snap back" to 580px
            // on each refresh whenever the user has dragged the wrapper.
            _psbtStripCanvasInlineSize(canvas);
            counterEl.textContent = counterBuilder({
                animated: true,
                frame: frameIdx + 1,
                total: totalFrames,
                totalChars: totalChars
            });
        } catch (eFrame) {
            // Don't stop the animation on a transient render error —
            // the next frame might succeed. Surface the error in the
            // counter line and keep cycling.
            counterEl.textContent = 'QR frame render failed: ' + eFrame.message;
        }
        frameIdx = (frameIdx + 1) % totalFrames;
    }

    // Paint the first frame synchronously so the canvas is never
    // blank between old content and the first animated tick, THEN
    // hand off to setInterval for the remaining cycles.
    await paintFrame();
    _psbtQrAnimTimer = setInterval(paintFrame, PSBT_QR_FRAME_MS);
    _psbtQrPaintFrame = paintFrame;
}

// The running animation's painter, so a Speed change can re-time it without
// restarting from the first frame (psbtSetQrFrameMs).
var _psbtQrPaintFrame = null;


