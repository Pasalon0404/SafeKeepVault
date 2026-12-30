// ======================================================
// PSBT VERIFICATION GATE — per-destination mandatory check
// ======================================================
//
// Friction is the point. Each non-change destination must be
// independently verified (against a phone / HW wallet / second
// computer) and the user must manually tick its checkbox before
// the Sign PSBT button is enabled. The hijack guardrail is still
// the first and most important check; this gate is the second
// layer for the user's own due diligence.

var _psbtVerifyState = {
    total: 0,          // number of non-change destinations
    verified: 0,       // number of checkboxes currently ticked
    checked: [],       // boolean array aligned with the destination order
    destinations: []   // snapshot of destinations for QR rendering
};

function _psbtVerifyReset() {
    _psbtVerifyState.total = 0;
    _psbtVerifyState.verified = 0;
    _psbtVerifyState.checked = [];
    _psbtVerifyState.destinations = [];
}

function _psbtVerifyInit(destinations) {
    _psbtVerifyReset();
    _psbtVerifyState.total = destinations.length;
    _psbtVerifyState.checked = new Array(destinations.length).fill(false);
    _psbtVerifyState.destinations = destinations.slice();
}

/**
 * Render QR codes into the per-destination canvases inside the
 * verification cards. Called right after outputsHtml is injected
 * into the DOM.
 */
function _psbtRenderVerifyQRs() {
    if (!window.QRCode) return;
    var dests = _psbtVerifyState.destinations || [];
    for (var i = 0; i < dests.length; i++) {
        var canvas = document.getElementById('psbt-verify-qr-' + i);
        if (!canvas) continue;
        var addr = dests[i] && dests[i].address ? String(dests[i].address) : '';
        if (!addr) continue;
        try {
            // Bitcoin addresses are case-sensitive — DO NOT uppercase, or
            // bech32/taproot scans will break on some wallets.
            QRCode.toCanvas(canvas, addr, {
                width: 160, margin: 1, color: { dark: '#000000', light: '#ffffff' },
                errorCorrectionLevel: 'M'
            });
        } catch (e) {
            console.error('[PSBT-VERIFY] QR render failed for destination', i, e);
        }
    }
}

/**
 * Checkbox change handler. Recomputes verified count and re-evaluates
 * the Sign button lock.
 */
function _psbtOnVerifyToggle(index) {
    var cb = document.getElementById('psbt-verify-check-' + index);
    if (!cb) return;
    _psbtVerifyState.checked[index] = !!cb.checked;

    // Toggle visual state on the card
    var card = document.getElementById('psbt-verify-card-' + index);
    if (card) card.classList.toggle('checked', !!cb.checked);

    // Recompute verified count from scratch — single source of truth.
    var verified = 0;
    for (var i = 0; i < _psbtVerifyState.checked.length; i++) {
        if (_psbtVerifyState.checked[i]) verified++;
    }
    _psbtVerifyState.verified = verified;

    // Hide the trust-boundary warning once every destination has been
    // confirmed. If the user unchecks any box, the banner reappears so
    // the caution message is always visible while work remains.
    var trustBanner = document.getElementById('psbt-trust-banner');
    if (trustBanner) {
        var allChecked = (_psbtVerifyState.total > 0) &&
                         (_psbtVerifyState.verified >= _psbtVerifyState.total);
        trustBanner.classList.toggle('hidden', allChecked);
    }

    _psbtUpdateSignGate();
}

// ---- Compare a destination with the address the recipient gave ----
// Exact, character by character: the classic swap is a lookalike address
// with the same first and last characters. The result never ticks the
// "I have independently verified" box; the user still confirms it.
var _psbtCompareScanner = null;

/* { same: true } or { same: false, expected, given } with differing characters in <mark>. */
function _psbtCompareAddresses(expected, given) {
    const a = String(expected), b = String(given);
    if (a === b) return { same: true };
    const mark = (x, y) => Array.from(x).map((c, i) => c === y[i] ? _psbtEscape(c) : '<mark>' + _psbtEscape(c) + '</mark>').join('');
    return { same: false, expected: mark(a, b), given: mark(b, a) };
}

function psbtCompareAddress(idx) {
    const dest = _psbtVerifyState.destinations[idx];
    const input = document.getElementById('psbt-compare-input-' + idx);
    const res = document.getElementById('psbt-compare-result-' + idx);
    if (!dest || !input || !res) return;
    const n = _descRecvNormalize(input.value);
    res.style.display = 'block';
    if (n.error) {
        res.className = 'psbt-compare__result is-bad';
        res.textContent = n.error;
        return;
    }
    let expected = String(dest.address || '');
    if (/^(bc1|sp1)/i.test(expected)) expected = expected.toLowerCase();   // bech32 ignores case
    const c = _psbtCompareAddresses(expected, n.address);
    if (c.same) {
        res.className = 'psbt-compare__result is-ok';
        res.innerHTML = '&#10004; <strong>Identical:</strong> every character matches this destination. Check the amount too, then check the box below.';
    } else {
        res.className = 'psbt-compare__result is-bad';
        res.innerHTML = '&#10008; <strong>Different address. Don&rsquo;t sign.</strong> The transaction would pay a different address from the one you were given. The differences are highlighted:' +
            '<div class="psbt-compare__diff"><span>In this transaction</span>' + c.expected + '</div>' +
            '<div class="psbt-compare__diff"><span>You were given</span>' + c.given + '</div>';
    }
}

async function psbtCompareScan(idx) {
    if (!window.jsQR || typeof SKScanner === 'undefined') { showStatus('QR scanner not available.', 'error'); return; }
    psbtCompareStopScan();
    const area = document.getElementById('psbt-compare-reader-' + idx);
    if (!area) return;
    area.style.display = 'block';
    try {
        _psbtCompareScanner = SKScanner.create(area.id, psbtCompareStopScan);
        await _psbtCompareScanner.start({ fps: 10 }, function(text, binaryData) {
            psbtCompareStopScan();
            const parsed = window.QRParser ? window.QRParser.parseQRScan(text, binaryData) : text;
            const input = document.getElementById('psbt-compare-input-' + idx);
            if (input) input.value = String(parsed || '').trim();
            psbtCompareAddress(idx);
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        psbtCompareStopScan();
    }
}

function psbtCompareStopScan() {
    if (_psbtCompareScanner) {
        try { _psbtCompareScanner.stop(); } catch (_) {}
        _psbtCompareScanner = null;
    }
    document.querySelectorAll('.psbt-compare__reader').forEach(el => { el.style.display = 'none'; });
}

/**
 * Single source of truth for whether the Sign PSBT button is enabled.
 *
 * The button is enabled ONLY IF:
 *   1. A PSBT is loaded and parsed
 *   2. The audit engine did not detect a hijack
 *   3. Every non-change destination has its "I have verified" box ticked
 *
 * Called after initial parse, after every checkbox toggle, and after
 * any state change that might affect any of the above conditions.
 */
function _psbtUpdateSignGate() {
    var signBtn = document.getElementById('psbt-sign-btn');
    if (!signBtn) return;

    var hijack = !!(_psbtLastAuditResult && _psbtLastAuditResult.hijackDetected);
    var unverifiedChange = !!(_psbtLastAuditResult && _psbtLastAuditResult.unverifiedChangeDetected);
    var allVerified = (_psbtVerifyState.total === 0) ||
                      (_psbtVerifyState.verified >= _psbtVerifyState.total);
    var dietAcked = !!_psbtDietAcknowledged;
    // Force Sign override — an explicit user opt-out of the OPSEC gates.
    // When checked, the user is asserting "I know this PSBT's metadata
    // looks wrong from my key's perspective, but I want to attempt
    // signing anyway." This is the lever that unlocks multisig PSBTs
    // where the audit raised a hijack flag because our local fingerprint
    // wasn't found in the change-output quorum. Without
    // this override the multisig sign path is unreachable — the click
    // does nothing because the button is disabled. Single-sig works
    // because single-sig outputs almost never trip the hijack branch.
    var forceSign = !!(document.getElementById('psbt-force-sign') &&
                       document.getElementById('psbt-force-sign').checked);

    // Lock-banner above the Sign button — tells the user exactly why
    // signing is blocked when it is blocked.
    var banner = document.getElementById('psbt-sign-lock-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'psbt-sign-lock-banner';
        banner.className = 'psbt-sign-lock-banner';
        var actions = document.querySelector('#psbt-phase-review .psbt-actions');
        if (actions && actions.parentNode) actions.parentNode.insertBefore(banner, actions);
    }
    // Reset banner inline styles on every pass so the previous gate
    // state's colors don't leak into the current one.
    banner.style.borderColor = '';
    banner.style.color = '';
    banner.style.background = '';

    // Unsafe sighash: blocked outright. Force Sign does not override this —
    // such a signature lets its holder change the transaction afterwards.
    var unsafeSighash = (_psbtLastAuditResult && _psbtLastAuditResult.unsafeSighashInputs) || [];
    // A legacy input whose previous transaction isn't the one its txid
    // names: its amount is unproven, so the real fee is unknown. No override.
    var prevMismatch = (_psbtLastAuditResult && _psbtLastAuditResult.prevTxMismatchInputs) || [];

    if (unsafeSighash.length) {
        signBtn.disabled = true;
        signBtn.textContent = 'SIGNING BLOCKED — Unsafe Signature Type';
        signBtn.style.background = 'var(--skb-danger)';
        signBtn.style.borderColor = 'var(--skb-danger)';
        signBtn.style.opacity = '0.9';
        signBtn.style.cursor = 'not-allowed';
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--skb-danger)';
        banner.style.color = 'var(--skb-danger)';
        banner.style.background = 'rgba(220, 38, 38, 0.10)';
        banner.innerHTML = 'SIGNING BLOCKED &mdash; ' +
            (unsafeSighash.length === 1 ? 'an input asks' : unsafeSighash.length + ' inputs ask') +
            ' for a signature type other than SIGHASH_ALL (' +
            unsafeSighash.map(function (u) { return 'input ' + u.index + ': ' + _psbtSighashName(u.sighash); }).join(', ') +
            '). Such a signature does not cover the whole transaction, so it could be reused to send the funds elsewhere. ' +
            'Create the transaction again in your wallet with the default signature type.';
    } else if (prevMismatch.length) {
        signBtn.disabled = true;
        signBtn.textContent = 'SIGNING BLOCKED — Input Data Doesn’t Match';
        signBtn.style.background = 'var(--skb-danger)';
        signBtn.style.borderColor = 'var(--skb-danger)';
        signBtn.style.opacity = '0.9';
        signBtn.style.cursor = 'not-allowed';
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--skb-danger)';
        banner.style.color = 'var(--skb-danger)';
        banner.style.background = 'rgba(220, 38, 38, 0.10)';
        banner.innerHTML = 'SIGNING BLOCKED &mdash; the previous transaction included for ' +
            (prevMismatch.length === 1 ? 'input ' + prevMismatch[0] + ' is' : 'inputs ' + prevMismatch.join(', ') + ' is') +
            ' not the one ' + (prevMismatch.length === 1 ? 'it spends' : 'they spend') + '. The PSBT is broken or has been tampered with: ' +
            'the amount it claims can&rsquo;t be trusted, so the real fee could be much higher than it looks. ' +
            'Create the transaction again in your wallet.';
    } else if (hijack && !forceSign) {
        signBtn.disabled = true;
        signBtn.textContent = 'SIGNING BLOCKED — Hijack Detected';
        signBtn.style.background = 'var(--skb-danger)';
        signBtn.style.borderColor = 'var(--skb-danger)';
        signBtn.style.opacity = '0.9';
        signBtn.style.cursor = 'not-allowed';
        banner.style.display = 'block';
        banner.innerHTML = 'SIGNING BLOCKED &mdash; change address hijack detected. ' +
            'Check <strong>Force Sign by Pubkey Match</strong> above to override at your own risk ' +
            '(use only if you have manually verified every destination on your coordinator).';
    } else if (hijack && forceSign) {
        // Force-sign override of a hijack: do NOT silently allow.
        // Render a hard-red override banner so the user keeps seeing the
        // risk. Button is enabled but visually marked. Destination
        // verification is still required — force-sign is an OPSEC
        // override, not a "skip everything" lever.
        if (!allVerified) {
            signBtn.disabled = true;
            signBtn.textContent = 'Verify All Destinations to Unlock (Force Sign)';
            signBtn.style.background = '';
            signBtn.style.borderColor = 'var(--skb-danger)';
            signBtn.style.opacity = '0.65';
            signBtn.style.cursor = 'not-allowed';
        } else {
            signBtn.disabled = false;
            signBtn.textContent = 'Sign Transaction (FORCE — Hijack Override)';
            signBtn.style.background = 'var(--skb-danger)';
            signBtn.style.borderColor = 'var(--skb-danger)';
            signBtn.style.opacity = '';
            signBtn.style.cursor = '';
        }
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--skb-danger)';
        banner.style.color = 'var(--skb-danger)';
        banner.style.background = 'rgba(220, 38, 38, 0.10)';
        banner.innerHTML = '<strong>&#9888; HIJACK OVERRIDE ACTIVE.</strong> ' +
            'The audit engine flagged a change-address quorum mismatch &mdash; your master ' +
            'fingerprint was not found in the multisig change output. ' +
            '<strong>Force Sign</strong> is allowing you to proceed anyway. ' +
            'This is correct behavior ONLY when (a) the PSBT was generated by a watch-only ' +
            'wallet that does not know your fingerprint, AND (b) you have manually verified ' +
            'every destination on your coordinator. If you are unsure, uncheck Force Sign.';
    } else if (unverifiedChange && !dietAcked && !forceSign) {
        // Diet-PSBT soft gate. Render a prominent warning with an
        // Acknowledge & Proceed button. Clicking it flips
        // _psbtDietAcknowledged and re-runs this gate, which then
        // falls through to the normal destination-verification path.
        signBtn.disabled = true;
        signBtn.textContent = 'Acknowledge the Change Warning to Unlock';
        signBtn.style.background = '';
        signBtn.style.borderColor = '';
        signBtn.style.opacity = '0.55';
        signBtn.style.cursor = 'not-allowed';
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--skb-warning, #f59e0b)';
        banner.style.color = 'var(--skb-warning, #f59e0b)';
        banner.style.background = 'rgba(245, 158, 11, 0.08)';
        // Number of affected outputs for the banner copy
        var n = (_psbtLastAuditResult && _psbtLastAuditResult.unverifiedChangeOutputs)
            ? _psbtLastAuditResult.unverifiedChangeOutputs.length : 0;
        var noSeed = _psbtNoSeedChange(_psbtLastAuditResult);
        banner.innerHTML = _psbtUnusualChange(_psbtLastAuditResult)
            ? '<div style="display: flex; flex-direction: column; gap: 0.65rem; text-align: left;">' +
              '<div><strong>&#9888; UNUSUAL CHANGE ADDRESS</strong> &mdash; change goes to your own key, but at an address your wallet app may never find. ' +
                'A tampered wallet app could do this to hide your money. Unless you set this up yourself, <strong>don&rsquo;t sign</strong>: create the transaction again, in another wallet app if you can.</div>' +
              '<div style="font-size: 0.8125rem; opacity: 0.9;">If you do sign, first write down the path shown with the change output above. You would need it to find the money. Check every other highlighted output too.</div>' +
              '<button type="button" id="psbt-diet-ack-btn" class="skb-btn" ' +
                'style="align-self: flex-start; background: var(--skb-warning, #f59e0b); border-color: var(--skb-warning, #f59e0b); color: #000;" ' +
                'onclick="_psbtAcknowledgeDietPsbt()">I Expected This &mdash; Proceed</button>' +
            '</div>'
            :
            '<div style="display: flex; flex-direction: column; gap: 0.65rem; text-align: left;">' +
              '<div><strong>&#9888; UNVERIFIED CHANGE</strong> &mdash; ' +
                (noSeed ? 'No seed is loaded, so SafeKeep can&rsquo;t verify ' : 'PSBT lacks metadata to auto-verify ') + (n === 1 ? 'the change address' : n + ' change addresses') + '. ' +
                'You <strong>MUST</strong> manually verify ' + (n === 1 ? 'it' : 'them') +
                ' on your coordinator before signing.</div>' +
              '<div style="font-size: 0.8125rem; opacity: 0.9;">' + (noSeed ? '' : 'This is common for BlueWallet BBQR multisig exports, which omit cosigner pubkeys and witnessScripts to shrink the QR payload. ') + 'Check the highlighted output(s) below against the exact address your coordinator expects, then acknowledge below.</div>' +
              '<button type="button" id="psbt-diet-ack-btn" class="skb-btn" ' +
                'style="align-self: flex-start; background: var(--skb-warning, #f59e0b); border-color: var(--skb-warning, #f59e0b); color: #000;" ' +
                'onclick="_psbtAcknowledgeDietPsbt()">Acknowledge &amp; Proceed</button>' +
            '</div>';
    } else if (!allVerified) {
        signBtn.disabled = true;
        signBtn.textContent = 'Verify All Destinations to Unlock';
        signBtn.style.background = '';
        signBtn.style.borderColor = '';
        signBtn.style.opacity = '0.55';
        signBtn.style.cursor = 'not-allowed';
        banner.style.display = 'block';
        var remaining = Math.max(0, _psbtVerifyState.total - _psbtVerifyState.verified);
        banner.innerHTML = '&#128274; ' + _psbtVerifyState.verified + ' of ' + _psbtVerifyState.total +
            ' destinations verified &mdash; check every box to unlock signing' +
            (remaining > 0 ? ' (' + remaining + ' remaining)' : '');
    } else {
        signBtn.disabled = false;
        signBtn.textContent = _psbtHwMode ? 'Continue to Hardware Signing' : 'Sign Transaction';
        signBtn.style.background = '';
        signBtn.style.borderColor = '';
        signBtn.style.opacity = '';
        signBtn.style.cursor = '';
        if (_psbtVerifyState.total > 0 || unverifiedChange) {
            banner.style.display = 'block';
            banner.style.borderColor = 'var(--skb-success, #22c55e)';
            banner.style.color = 'var(--skb-success, #22c55e)';
            banner.style.background = 'rgba(34, 197, 94, 0.06)';
            if (unverifiedChange) {
                // Reminder after ack that the user took on the risk
                banner.innerHTML = _psbtUnusualChange(_psbtLastAuditResult)
                    ? '&#10003; Change warning acknowledged &mdash; you confirmed you expected change at an unusual address. Signing is unlocked.'
                    : '&#10003; Change warning acknowledged &mdash; you confirmed the change address was manually verified on your coordinator. Signing is unlocked.';
            } else {
                banner.innerHTML = '&#10003; All ' + _psbtVerifyState.total + ' destinations independently verified &mdash; signing is unlocked';
            }
        } else {
            banner.style.display = 'none';
        }
    }
}

/**
 * Flip the diet-PSBT acknowledgment flag. Called by the "Acknowledge &
 * Proceed" button in the sign-lock banner. Re-evaluates the sign gate.
 * Destination verification checkboxes still apply after this ack — the
 * user must also tick those before the Sign button unlocks.
 */
function _psbtAcknowledgeDietPsbt() {
    _psbtDietAcknowledged = true;
    console.warn('[PSBT-AUDIT] Diet-PSBT warning acknowledged by user. Change address was NOT auto-verified.');
    _psbtUpdateSignGate();
}


