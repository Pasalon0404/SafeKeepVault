// ============================================================
// THE RELIQUARY — Encrypted Vault Backup & Restore
// ============================================================

var _rlqSeedConfirmed = false; // whether the user passed the seed export gate
var _rlqLastManifest = null;   // manifest from inspectReliquary

/**
 * Called on any checkbox change (except seed).
 * No-op: colored warning styling on the cipher item was removed to keep
 * all four export rows visually uniform (cosmetic polish pass). The
 * functional selection state (cipherChk.checked) is still read by
 * rlq_export() below when building the selections array.
 */
function rlq_onCheck() {
    rlq_syncSelectAll();
}

// The items "Select all" covers: everything but the Master Seed, whose
// "Type Yes" confirmation (rlq_onSeedClick) stays its own step.
var RLQ_ALL_ITEMS = ['codex', 'documents', 'settings', 'cipher', 'twofa'];

/** "Select all" checked: tick every item; unchecked: clear them all, the seed too. */
function rlq_onSelectAll() {
    var all = document.getElementById('rlq-chk-all');
    var on = !!(all && all.checked);
    RLQ_ALL_ITEMS.forEach(function (k) {
        var c = document.getElementById('rlq-chk-' + k);
        if (c) c.checked = on;
    });
    if (!on) {
        var seed = document.getElementById('rlq-chk-seed');
        if (seed) seed.checked = false;
        _rlqSeedConfirmed = false;
        var modal = document.getElementById('rlq-seed-modal');
        if (modal) modal.style.display = 'none';
        _rlqSeedScopeHide();
    }
    rlq_syncSelectAll();
}

/** Keep "Select all" in step: checked when all are, a dash when some are. */
function rlq_syncSelectAll() {
    var all = document.getElementById('rlq-chk-all');
    if (!all) return;
    var n = 0, total = 0;
    RLQ_ALL_ITEMS.forEach(function (k) {
        var c = document.getElementById('rlq-chk-' + k);
        if (!c) return;
        total++;
        if (c.checked) n++;
    });
    all.checked = total > 0 && n === total;
    all.indeterminate = n > 0 && n < total;
}

/**
 * Cipher checkbox handler.
 * No-op: colored warning styling removed for uniform UI. The checkbox's
 * native checked state still drives whether /cipher/ is included in the
 * .7z backup (see rlq_export() selections assembly).
 */
function rlq_onCipherCheck() {
    rlq_syncSelectAll();
}

/**
 * Seed checkbox click — intercept and show confirmation modal.
 *
 * Task #22 — total interception model. The Master Seed input is now
 * structurally identical to the three siblings (no tabindex="-1", no
 * inline pointer-events:none, no custom CSS) so it inherits the same
 * native OS checkbox styling on every platform. The trade-off: the
 * input would otherwise toggle natively on every click and Space-press,
 * bypassing the "Type Yes" confirmation gate. We block that here.
 *
 * `event.preventDefault()` is the FIRST line — unconditional — so the
 * native toggle is always canceled before we branch on state. Every
 * state change to chk.checked from this point on is programmatic.
 *
 * Three states are possible when the user activates the Master Seed row:
 *   (A) Already confirmed (chk.checked=true, _rlqSeedConfirmed=true) —
 *       this is a deselect intent. Manually flip chk.checked = false
 *       and reset _rlqSeedConfirmed.
 *   (B) Modal currently visible (provisional warning, not yet confirmed) —
 *       treat the second click as a back-out: hide the modal, clear
 *       the input, leave the box unchecked.
 *   (C) Fresh click on an unchecked, unconfirmed box — show the modal,
 *       leave the box unchecked until rlq_confirmSeed() flips it.
 */
function rlq_onSeedClick(evt) {
    // Block the native toggle for ALL paths. The input is fully
    // interactable (matches its siblings' DOM shape), so without this
    // line, every click and every Space-press on a focused checkbox
    // would flip chk.checked before our state machine ran. Centralizing
    // the preventDefault here also covers clicks that hit the label
    // text or the description div — they bubble up to the wrapping
    // <label>'s onclick, which is this function.
    if (evt && typeof evt.preventDefault === 'function') {
        evt.preventDefault();
    }

    var chk   = document.getElementById('rlq-chk-seed');
    var modal = document.getElementById('rlq-seed-modal');
    var input = document.getElementById('rlq-seed-confirm-input');

    // (B) Modal is open and seed is not yet confirmed → user clicked the
    // row again to back out. Hide the warning, clear the input. The
    // checkbox stays unchecked because we already preventDefault'd.
    if (modal && modal.style.display !== 'none' && !_rlqSeedConfirmed) {
        modal.style.display = 'none';
        if (input) input.value = '';
        return;
    }

    // (A) Already confirmed — interpret as a deselect. We must flip
    // chk.checked to false MANUALLY: the native toggle was prevented
    // above, so without this line the box would stay checked even
    // though the user clearly intended to uncheck it.
    if (chk && chk.checked && _rlqSeedConfirmed) {
        chk.checked = false;
        _rlqSeedConfirmed = false;
        if (modal) modal.style.display = 'none';
        // Symmetric feedback: a transient banner confirmed inclusion when
        // the user typed "Yes"; emit the mirror message on deselection so
        // they get explicit acknowledgment that the change took effect.
        _rlqSeedScopeHide();
        showStatus('Master Seed will not be included in backup.', 'info');
        return;
    }

    // (C) Fresh request to arm the seed → show the modal. The native
    // toggle was already canceled at the top of the function, so the
    // checkbox stays visually unchecked while the user types "Yes".
    if (modal) modal.style.display = 'block';
    if (input) { input.value = ''; input.focus(); }
}

/**
 * User typed confirmation in the seed modal.
 */
function rlq_confirmSeed() {
    var input = document.getElementById('rlq-seed-confirm-input');
    // Sprint 22: confirmation phrase changed to "Yes" — accept case-insensitively.
    var entered = (input && input.value) ? input.value.trim().toLowerCase() : '';
    if (entered !== 'yes') {
        showStatus('You must type "Yes" to confirm you have a strong password.', 'error');
        return;
    }
    _rlqSeedConfirmed = true;
    var chk = document.getElementById('rlq-chk-seed');
    // Note: we no longer toggle `chk.disabled` — the input is permanently
    // non-disabled so its color matches the three sibling checkboxes. See
    // the HTML comment near #rlq-chk-seed for the full rationale.
    if (chk) { chk.checked = true; }
    // Colored warning styling removed — uniform unboxed look (cosmetic polish).
    // The checkbox's native checked state still signals seed is armed for export,
    // and _rlqSeedConfirmed gates whether 'seed' enters the selections array.
    document.getElementById('rlq-seed-modal').style.display = 'none';
    showStatus('Seed export confirmed. The Master Seed will be included in the archive.', 'info');
    _rlqSeedScopeShow();
}

// ---- A backup that holds enough keys to spend from a multisig wallet ----
// The Master Seed item is the master seed plus the Seed Vault's seeds. If,
// together, they are enough keys of a saved multisig wallet (by fingerprint),
// one stolen backup and its password could spend from it. Offer "Master seed
// only", and ask for a typed confirmation to go ahead anyway.
var _rlqSv = [];                  // Seed Vault entries: [{ name, fingerprint }]
var _rlqSpendConfirmed = false;
var _RLQ_SPEND_PHRASE = 'this backup can spend';

function _rlqIncludeSv() {
    var all = document.getElementById('rlq-scope-all');
    return _rlqSv.length ? !!(all && all.checked) : true;
}

/** Saved multisig wallets this backup could spend from: [{ name, have, need, n, held: [label] }]. */
function _rlqSpendRisk(includeSv) {
    var seeds = {};
    try {
        var m = window.SafeKeepOS && typeof window.SafeKeepOS.getFingerprint === 'function' ? window.SafeKeepOS.getFingerprint() : null;
        if (m) seeds[String(m).toUpperCase()] = 'the master seed';
    } catch (_) {}
    if (includeSv) _rlqSv.forEach(function (e) {
        var f = String(e.fingerprint || '').toUpperCase();
        if (f && !seeds[f]) seeds[f] = 'Seed Vault: ' + e.name;
    });
    var out = [];
    (typeof _savedWallets !== 'undefined' ? _savedWallets : []).forEach(function (w) {
        var r = _savedWalletParse(w.descriptor);
        if (!r.parsed || !r.parsed.isMulti) return;
        var held = [];
        r.parsed.keys.forEach(function (k) {
            var f = String(k.fingerprint || '').toUpperCase();
            if (f && seeds[f] && held.indexOf(f) < 0) held.push(f);
        });
        if (held.length >= r.parsed.msM) out.push({ name: w.name, have: held.length, need: r.parsed.msM, n: r.parsed.msN,
            held: held.map(function (f) { return f + ', ' + seeds[f]; }) });
    });
    return out;
}

/** After the seed is confirmed: load the Seed Vault and saved wallets, pick the default, show the choice. */
async function _rlqSeedScopeShow() {
    _rlqSv = [];
    try {
        var os = window.SafeKeepOS;
        if (os && typeof os.seedVaultAvailable === 'function' && os.seedVaultAvailable() && typeof os.loadSeedVault === 'function') {
            _rlqSv = (await os.loadSeedVault() || []).map(function (e) { return { name: e.name, fingerprint: e.fingerprint }; });
        }
    } catch (_) { _rlqSv = []; }
    try { if (typeof savedWallets_load === 'function') await savedWallets_load(); } catch (_) {}
    _rlqSpendConfirmed = false;
    var master = document.getElementById('rlq-scope-master'), all = document.getElementById('rlq-scope-all');
    // Default: the Seed Vault goes along, unless that would let the backup spend.
    var risky = _rlqSpendRisk(true).length > 0 && _rlqSpendRisk(false).length === 0;
    if (master && all) { master.checked = risky; all.checked = !risky; }
    rlq_renderSeedScope();
}

function rlq_renderSeedScope() {
    var scope = document.getElementById('rlq-seed-scope'), warn = document.getElementById('rlq-spend-warning');
    var chk = document.getElementById('rlq-chk-seed');
    var on = !!(chk && chk.checked && _rlqSeedConfirmed);
    if (scope) scope.style.display = on && _rlqSv.length ? 'block' : 'none';
    var cnt = document.getElementById('rlq-sv-count');
    if (cnt) cnt.textContent = '(' + _rlqSv.length + (_rlqSv.length === 1 ? ' seed)' : ' seeds)');
    if (!warn) return;
    var risk = on ? _rlqSpendRisk(_rlqIncludeSv()) : [];
    if (!risk.length) { warn.style.display = 'none'; warn.innerHTML = ''; return; }
    var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var html = risk.map(function (r) {
        return '<p><strong>&#9888; This backup could spend from &ldquo;' + esc(r.name) + '&rdquo; on its own.</strong> It would hold ' + r.have + ' of that wallet&rsquo;s ' + r.n +
            ' keys (' + esc(r.held.join('; ')) + '), and ' + r.need + (r.need === 1 ? ' is' : ' are') + ' enough to spend. Anyone who gets this file and its password could take those coins. ' +
            'Keep the keys of a multisig wallet in different places.</p>';
    }).join('');
    var masterOnlyHelps = _rlqIncludeSv() && _rlqSpendRisk(false).length === 0;
    if (_rlqSpendConfirmed) {
        html += '<p class="rlq-spend-ok">Confirmed: this backup will be able to spend on its own. Keep it, and its password, accordingly.</p>';
    } else {
        if (masterOnlyHelps) html += '<button type="button" class="skb-btn" onclick="rlq_backupMasterOnly()">Back up the master seed only</button>';
        html += '<div class="rlq-spend-confirm"><label for="rlq-spend-input">To make it anyway, type &ldquo;' + _RLQ_SPEND_PHRASE + '&rdquo;:</label>' +
            '<input type="text" id="rlq-spend-input" autocomplete="off" spellcheck="false">' +
            '<button type="button" class="skb-btn" style="color: var(--skb-danger, #ff3c3c); border-color: var(--skb-danger, #ff3c3c);" onclick="rlq_spendConfirm()">Confirm</button></div>';
    }
    warn.innerHTML = html;
    warn.style.display = 'block';
}

function rlq_onSeedScope() { _rlqSpendConfirmed = false; rlq_renderSeedScope(); }

function rlq_backupMasterOnly() {
    var master = document.getElementById('rlq-scope-master');
    if (master) master.checked = true;
    rlq_onSeedScope();
    showStatus('The Seed Vault’s seeds will be left out of this backup.', 'info');
}

function rlq_spendConfirm() {
    var input = document.getElementById('rlq-spend-input');
    var v = input ? input.value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
    if (v !== _RLQ_SPEND_PHRASE) { showStatus('Type “' + _RLQ_SPEND_PHRASE + '” to make this backup anyway.', 'error'); return; }
    _rlqSpendConfirmed = true;
    rlq_renderSeedScope();
}

function _rlqSeedScopeHide() {
    _rlqSpendConfirmed = false;
    var scope = document.getElementById('rlq-seed-scope'), warn = document.getElementById('rlq-spend-warning');
    if (scope) scope.style.display = 'none';
    if (warn) { warn.style.display = 'none'; warn.innerHTML = ''; }
}

/**
 * Cancel the seed confirmation modal.
 */
function rlq_cancelSeed() {
    document.getElementById('rlq-seed-modal').style.display = 'none';
    document.getElementById('rlq-seed-confirm-input').value = '';
}

/**
 * Reliquary QR Password Scanner — uses SKScanner (jsQR) to scan a QR code
 * and auto-populate the password field for backup or restore.
 */
var _rlqPwScanner = null;
var _rlqPwScanTarget = null;

async function rlq_scanPassword(target) {
    // Map target name → input field ID
    var fieldMap = { backup: 'rlq-backup-password', confirm: 'rlq-confirm-password', restore: 'rlq-restore-password', check: 'rlq-check-password' };
    var fieldId = fieldMap[target] || 'rlq-backup-password';
    var wrapperId = 'rlq-pw-qr-' + target;
    var readerId = 'rlq-pw-qr-reader-' + target;

    if (!window.jsQR) { showStatus('QR scanner library (jsQR) not available.', 'error'); return; }

    // Stop any previous scan (and the Courier receiver: one camera at a time)
    if (_rlqPwScanner) { _rlqPwScanner.stop(); _rlqPwScanner = null; }
    if (typeof rlq_courierStop === 'function') rlq_courierStop();

    // Hide all other scanners
    ['backup', 'confirm', 'restore', 'check'].forEach(function(t) {
        if (t !== target) {
            var el = document.getElementById('rlq-pw-qr-' + t);
            if (el) el.style.display = 'none';
        }
    });

    _rlqPwScanTarget = target;
    document.getElementById(wrapperId).style.display = 'block';

    try {
        _rlqPwScanner = SKScanner.create(readerId, function() { rlq_stopPasswordScan(target); });
        await _rlqPwScanner.start({ fps: 10 }, function(text, binaryData) {
            // On successful scan: populate the password field and stop
            rlq_stopPasswordScan(target);
            // Route through universal QR parser (passthrough for plaintext
            // passwords — they don't match SeedQR signatures).
            var parsed = window.QRParser
                ? window.QRParser.parseQRScan(text, binaryData)
                : text;
            var scanned = (parsed || '').trim();
            document.getElementById(fieldId).value = scanned;
            if (target === 'backup') {
                // A scanned password can't have a typo, so don't make the
                // user scan the same code again into Confirm Password.
                document.getElementById('rlq-confirm-password').value = scanned;
                _rlqSetBackupFromQr(true);
                rlq_renderStrength();
                showStatus('Password scanned via QR — no need to confirm it.', 'success');
            } else {
                showStatus('Password scanned via QR — field populated.', 'success');
            }
        });
    } catch (err) {
        document.getElementById(wrapperId).style.display = 'none';
        showStatus('Camera access denied or unavailable: ' + err.message, 'error');
    }
}

/**
 * Backup password filled from a QR scan: hide Confirm Password (it was
 * filled with the same value) and show a note instead. Turning it off
 * clears and shows Confirm Password again, so a typed password still
 * has to be entered twice.
 */
var _rlqBackupFromQr = false;

function _rlqSetBackupFromQr(on) {
    _rlqBackupFromQr = on;
    var block = document.getElementById('rlq-confirm-block');
    var note = document.getElementById('rlq-pw-qr-note');
    var mismatchEl = document.getElementById('rlq-pw-mismatch');
    if (block) block.style.display = on ? 'none' : '';
    if (note) note.style.display = on ? 'block' : 'none';
    if (mismatchEl) mismatchEl.style.display = 'none';
    if (!on) document.getElementById('rlq-confirm-password').value = '';
}

function rlq_onBackupPasswordInput() {
    if (_rlqBackupFromQr) _rlqSetBackupFromQr(false);
    rlq_renderStrength();
}

/**
 * Strength bar under the backup password (shared/pwcheck.js). A 7z backup
 * can be copied to a computer and guessed far faster than the vault, so it
 * uses the stricter backup bands: Weak is refused by rlq_export (and by the
 * backup watcher on the OS side), Fair is allowed with this warning.
 */
var RLQ_STRENGTH = {
    weak: { label: 'Weak', color: 'var(--skb-danger)', pct: 20,
        advice: 'Too easy to guess for a backup, which can be copied to a computer and guessed quickly. Use a long random password from a password manager, or 6 or more random words.' },
    fair: { label: 'Fair', color: 'var(--skb-warning, #f59e0b)', pct: 60,
        advice: 'Allowed, but a long random password from a password manager, or 6 or more random words, would be safer.' },
    strong: { label: 'Strong', color: 'var(--skb-primary)', pct: 100, advice: '' },
};

function rlq_rateBackupPassword(password) {
    return window.PwCheck ? window.PwCheck.rate(password, 'backup') : null;
}

function rlq_renderStrength() {
    var box = document.getElementById('rlq-pw-strength');
    if (!box) return;
    var password = document.getElementById('rlq-backup-password').value;
    var rating = password ? rlq_rateBackupPassword(password) : null;
    if (!rating) { box.style.display = 'none'; return; }
    var look = RLQ_STRENGTH[rating.band];
    var fill = document.getElementById('rlq-pw-strength-fill');
    var label = document.getElementById('rlq-pw-strength-label');
    box.style.display = 'block';
    fill.style.width = look.pct + '%';
    fill.style.background = look.color;
    label.textContent = look.label + ' · about ' + Math.floor(rating.bits) + ' bits';
    label.style.color = look.color;
    document.getElementById('rlq-pw-strength-text').textContent =
        [window.PwCheck.describe(rating), look.advice].filter(Boolean).join(' ');
}

function rlq_stopPasswordScan(target) {
    if (_rlqPwScanner) { _rlqPwScanner.stop(); _rlqPwScanner = null; }
    var wrapperId = 'rlq-pw-qr-' + (target || _rlqPwScanTarget || 'backup');
    document.getElementById(wrapperId).style.display = 'none';
    _rlqPwScanTarget = null;
}

/**
 * Application Settings registry — the canonical list of localStorage keys
 * the "Application Settings" checkbox bundles into the encrypted backup.
 *
 * The SafeKeepOS bridge scrapes localStorage when 'settings' is among the
 * selections, but we ALSO assemble an explicit payload below so that:
 *   1. The export contract is auditable from the JS layer alone.
 *   2. New settings (e.g. the Sound mute/volume preferences added in the
 *      Web Audio engine) can't silently regress out of the backup.
 *   3. The on-disk archive carries a self-describing `settings.json` blob
 *      keyed exactly by these names.
 *
 * RESTORE re-application: rlq_commit() ends with a full window.location.reload()
 * (~1.5s after commit). On reboot the audio engine IIFE rehydrates from
 * `safekeepUiAudio`, theme/scale read from their respective keys, etc., so
 * Sound mute state and volume level are reapplied automatically — both to
 * the Web Audio master GainNode AND to the Device Options UI controls
 * (#settings-audio-toggle / #settings-audio-volume).
 */
