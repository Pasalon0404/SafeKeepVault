// ============================================================
// MEMORY HYGIENE — DOM Wiping & Clipboard Clearing
// ============================================================

/**
 * Sensitive CSS selectors whose content should be zeroed on tool exit.
 * Covers word grids, seed textareas, xpub displays, passphrase inputs.
 */
var _sensitiveSelectors = [
    '.bip85-out-word',         // Word cells in grids (BIP-85, XOR, Shamir, SeedQR, etc.)
    '.bip85-out-grid',         // Entire word grids
    '.rst-grid input',         // Restore/merge input grids
    '#psbt-temp-seed-input',   // PSBT temporary seed textarea
    '#settings-seed-words',    // Seed storage: backup check words (Device Options)
    '#psbt-passphrase',        // PSBT passphrase input
    '#bip85-passphrase',       // BIP-85 passphrase input
    '#cipher-passphrase',      // Cipher workspace input
    '#cipher-confirm',         // Cipher workspace confirm
    '#pp-output',              // Generated passphrase output
    '#desc-xpub-output',      // Descriptor xpub output
    '.arm-xpub-val',          // Armory xpub values
    '.arm-addr-cell',         // Armory address cells
    '#eob-result-words',      // Entropy result words
    '#s39-flow',              // Shamir share screens
    '#xor-flow',              // XOR share screens
    '#codex-editor',           // Codex note body
    '#codex-title',            // Codex note title
    '#cipher-nickname',        // Cipher passphrase nickname
    '#cipher-passphrase',      // Cipher raw passphrase input
    '#cipher-confirm',         // Cipher confirmation input
    '#cipher-verify-input',    // Cipher written-copy check input
    '#dash-pp-confirm-input',  // Dashboard passphrase confirmation
    '.wrec-key-pp',            // Wallet Record key passphrases
    '#wrec-print-area'         // Wallet Record print copy
];

/**
 * State-persistent tools: these 4 tools preserve their DOM and JS state
 * across navigation. They are only wiped via manual "Reset Tool" buttons.
 */
var _persistentToolStates = ['state-seedxor', 'state-slip39', 'state-entropy', 'state-bip85', 'state-securenote'];

/**
 * Wipe sensitive DOM content from tool states, EXCLUDING any containers
 * listed in preserveStateIds. This allows persistent tools to keep their
 * inputs and results across navigation while still scrubbing everything else.
 *
 * @param {string[]} [preserveStateIds] - state container IDs to skip
 */
function _wipeSensitiveDOM(preserveStateIds) {
    var skip = preserveStateIds || [];
    _sensitiveSelectors.forEach(function(sel) {
        try {
            document.querySelectorAll(sel).forEach(function(el) {
                // If this element lives inside a preserved state container, skip it
                if (skip.length > 0) {
                    var dominated = false;
                    for (var si = 0; si < skip.length; si++) {
                        var container = document.getElementById(skip[si]);
                        if (container && container.contains(el)) { dominated = true; break; }
                    }
                    if (dominated) return;
                }
                if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
                    el.value = '';
                } else if (el.isContentEditable) {
                    el.innerHTML = '';
                } else {
                    el.textContent = '';
                }
            });
        } catch (e) {}
    });

    // Also wipe any QR canvases that might contain seed data (skip if inside preserved state)
    ['bip85-qr', 'bip85-print-qr'].forEach(function(id) {
        try {
            var canvas = document.getElementById(id);
            if (canvas) {
                var dominated = false;
                for (var si = 0; si < skip.length; si++) {
                    var container = document.getElementById(skip[si]);
                    if (container && container.contains(canvas)) { dominated = true; break; }
                }
                if (dominated) return;
                var ctx = canvas.getContext('2d');
                if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
        } catch (e) {}
    });

    // Wipe XOR share QR canvases (dynamic IDs) — skip if inside preserved state
    for (var i = 0; i < 10; i++) {
        try {
            var c = document.getElementById('xor-share-qr-canvas-' + i);
            if (c) {
                var dominated = false;
                for (var si = 0; si < skip.length; si++) {
                    var container = document.getElementById(skip[si]);
                    if (container && container.contains(c)) { dominated = true; break; }
                }
                if (dominated) continue;
                var cx = c.getContext('2d'); if (cx) cx.clearRect(0, 0, c.width, c.height);
            }
        } catch (e) {}
    }
}

/**
 * Clear the system clipboard. Called on session end / vault lock
 * and from every manual Clear/Reset button in the individual tools.
 *
 * Note: we write a single space (not an empty string) because some
 * browsers refuse writeText('') and silently leave the clipboard
 * intact — exactly the failure mode we must defend against.
 */
function _wipeClipboard() {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(' ').catch(function() {});
        }
    } catch (e) {}
}

/**
 * Full session teardown: wipe DOM, clipboard, and in-memory state.
 * Called on Power Off / Factory Reset / browser unload.
 */
function _fullSessionWipe() {
    // Full wipe: no exclusions — nuke everything including persistent tools
    _wipeSensitiveDOM();
    _wipeClipboard();

    // Reset persistent tool flags so init functions do a hard reset next time
    _xorHasWork = false;
    _s39HasWork = false;
    _eobHasWork = false;
    _bip85HasWork = false;
    _codexHasWork = false;

    // Zero any JS-level seed caches
    if (typeof xor_state !== 'undefined') {
        xor_state.loadedSeed = null;
        xor_state.generatedShares = [];
        xor_state.targetBip32FP = '';
    }
    if (typeof _xorFlow !== 'undefined' && _xorFlow) { try { _xorFlow.destroy(); } catch (_) {} _xorFlow = null; }
    if (typeof _xorChecker !== 'undefined' && _xorChecker) { try { _xorChecker.destroy(); } catch (_) {} _xorChecker = null; }
    try { var _xs = document.getElementById('xor-setup'); if (_xs) _xs.style.display = ''; } catch (_) {}
    if (typeof s39_state !== 'undefined') {
        (s39_state.generatedShares || []).fill('');
        s39_state.generatedShares = [];
        s39_state.seedMnemonic = '';
        s39_state.fingerprint = '';
        s39_state.locked = false;
    }
    if (typeof _s39Flow !== 'undefined' && _s39Flow) { try { _s39Flow.destroy(); } catch (_) {} _s39Flow = null; }
    if (typeof _s39Checker !== 'undefined' && _s39Checker) { try { _s39Checker.destroy(); } catch (_) {} _s39Checker = null; }
    try { var _ss = document.getElementById('s39-setup'); if (_ss) _ss.style.display = ''; } catch (_) {}
    if (typeof _psbtTempSeed !== 'undefined') _psbtTempSeed = null;
    if (typeof _bip85LastResult !== 'undefined') {
        _bip85LastResult.childMnemonic = '';
        _bip85LastResult.childFP = '';
        _bip85LastResult.parentFP = '';
    }
    if (typeof pp_config !== 'undefined') {
        pp_config.lastPassphrase = '';
        pp_config._liveFP = '';
        pp_config._lastAppliedFP = '';
    }
    if (typeof _eobForgedMnemonic !== 'undefined') _eobForgedMnemonic = '';
    if (typeof _activeEntropyPool !== 'undefined') _activeEntropyPool = '';
}

// Wire full session wipe to page unload (belt-and-suspenders)
if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', function() {
        _fullSessionWipe();
    });
}

/**
 * Reset per-tool seed-derived caches so the next `*_autoFillMasterSeed()`
 * call re-reads the currently active seed from SeedSession.
 *
 * Why this exists: each tool keeps a "preserve user work" early-return guard
 * (e.g. BIP-85's `if (_bip85HasWork) return;` at the top of
 * bip85_autoFillMasterSeed). That guard is correct WITHIN a single seed
 * session — it stops the user's derivation results from being clobbered
 * when they navigate back into the tool. But it becomes a stale-state bug
 * when the active seed CHANGES (vault unlock → temp seed load, or vice
 * versa): the tool keeps showing the old seed's words and old derived
 * fingerprints because the early-return prevents the autoFill from
 * running at all.
 *
 * This helper clears every tool-scoped *HasWork flag and every cached
 * seed pointer / derived-fingerprint blob so the next focus into any
 * tool does a hard re-read. It deliberately does NOT touch:
 *   • SeedSession (the new seed is *already* installed there)
 *   • SafeKeepOS.passphrase (callers manage that explicitly)
 *   • _passphraseStore / library data (decoupled from seed identity)
 *   • Clipboard / DOM (only seed-load transitions trigger this; full
 *     wipes go through _wipeAllVolatileSeedState / _fullSessionWipe)
 *
 * Idempotent and safe to call when no caches exist yet (every assignment
 * is wrapped in a `typeof !== 'undefined'` guard).
 */
function _resetToolSeedCaches() {
    // ── Per-tool "preserve user work" flags ──
    try { if (typeof _xorHasWork   !== 'undefined') _xorHasWork   = false; } catch (_) {}
    try { if (typeof _s39HasWork   !== 'undefined') _s39HasWork   = false; } catch (_) {}
    try { if (typeof _eobHasWork   !== 'undefined') _eobHasWork   = false; } catch (_) {}
    try { if (typeof _bip85HasWork !== 'undefined') _bip85HasWork = false; } catch (_) {}

    // Shares and child seeds already made from the old seed: off the screen too.
    try { _xorForget(); } catch (_) {}
    try { _s39Forget(); } catch (_) {}
    try { _bip85Forget(); } catch (_) {}

    // ── Cached "loaded seed" pointers inside per-tool state objects ──
    // These bypass SeedSession.get() entirely once populated — clearing them
    // forces the next autoFill to read the *current* mnemonic.
    try {
        if (typeof xor_state !== 'undefined') {
            xor_state.loadedSeed         = null;
            xor_state.generatedShares    = [];
            xor_state.targetBip32FP      = '';
            xor_state.locked             = false;
        }
    } catch (_) {}
    try {
        if (typeof desc_state !== 'undefined') {
            desc_state.loadedSeed = null;
        }
    } catch (_) {}

    // ── Derived-result blobs that drive on-screen fingerprint badges ──
    try {
        if (typeof _bip85LastResult !== 'undefined') {
            _bip85LastResult.childMnemonic = '';
            _bip85LastResult.childFP       = '';
            _bip85LastResult.parentFP      = '';
            _bip85LastResult.derivPath     = '';
            _bip85LastResult.childLength   = 0;
            _bip85LastResult.childIndex    = 0;
            _bip85LastResult.checksum      = '';
        }
    } catch (_) {}

    // ── Tool-scoped seed-derived material that must not bleed across seeds ──
    try { if (typeof _xrrRecoveredMnemonic !== 'undefined') _xrrRecoveredMnemonic = null; } catch (_) {}
    try { if (typeof _armOverrideMnemonic  !== 'undefined') _armOverrideMnemonic  = null; } catch (_) {}
    try { if (typeof _descCosignerXpubs    !== 'undefined') _descCosignerXpubs    = {};  } catch (_) {}
    try { if (typeof _eobForgedMnemonic    !== 'undefined') _eobForgedMnemonic    = '';  } catch (_) {}
    try { if (typeof _psbtTempSeed         !== 'undefined') _psbtTempSeed         = null; } catch (_) {}
}


// ============================================================
// Manual Clear Functions for Persistent Tools
// These are triggered by the "Reset Tool" buttons in each tool's UI.
// They perform a full wipe of DOM + JS state and reset the tool to
// its initial empty state, as if freshly opened.
// ============================================================

/**
 * Seed XOR — forget the shares and go back to step 1 (choose).
 */
function xor_clearAll() {
    // Shares not all checked: warn first. "Leave anyway" calls us back
    // with _shardWarningBypass set.
    if (typeof isShardLocked === 'function' && isShardLocked() &&
        typeof _shardSoftIntercept === 'function' &&
        _shardSoftIntercept({ kind: 'clear' })) {
        return;
    }
    _wipeClipboard();
    _xorForget();
    xor_autoFillMasterSeed();
}

/* Forget the shares and show step 1. */
function _xorForget() {
    if (_xorFlow) { try { _xorFlow.destroy(); } catch (_) {} _xorFlow = null; }
    if (_xorChecker) { try { _xorChecker.destroy(); } catch (_) {} _xorChecker = null; }
    (xor_state.generatedShares || []).fill('');
    xor_state.generatedShares = [];
    xor_state.loadedSeed = null;
    xor_state.targetBip32FP = '';
    xor_state.locked = false;
    _xorHasWork = false;

    var flow = document.getElementById('xor-flow');
    if (flow) flow.innerHTML = '';
    var setup = document.getElementById('xor-setup');
    if (setup) setup.style.display = '';
}

/**
 * Shamir Backup — forget the shares and passphrase, back to step 1.
 */
function s39_clearAll() {
    _wipeClipboard();
    _s39Forget();
    s39_init();
}

/* Forget the shares and passphrase and show step 1. */
function _s39Forget() {
    if (_s39Flow) { try { _s39Flow.destroy(); } catch (_) {} _s39Flow = null; }
    if (_s39Checker) { try { _s39Checker.destroy(); } catch (_) {} _s39Checker = null; }
    (s39_state.generatedShares || []).fill('');
    s39_state.generatedShares = [];
    s39_state.seedMnemonic = '';
    s39_state.fingerprint = '';
    s39_state.hasPassphrase = false;
    s39_state.locked = false;
    _s39HasWork = false;

    _s39ResetPassphraseFields();

    var flow = document.getElementById('s39-flow');
    if (flow) flow.innerHTML = '';
    var setup = document.getElementById('s39-setup');
    if (setup) setup.style.display = '';
}

/**
 * The Forge — clear entropy pool, forged result, and all counters.
 */
function eob_clearAll() {
    // Absolute Amnesia: overwrite the system clipboard in case the user
    // copied entropy digits or a forged mnemonic during this session.
    _wipeClipboard();

    // Stop camera if running
    eob_cleanup();

    // Wipe JS state
    _eobPreviewWipe();
    _eobPreviewDoneKey = null;
    _activeEntropyPool = '';
    _eobEstimatedBits = 0;
    _eobDiceCount = 0;
    _eobDiceRolls = [];
    _eobWiggleCount = 0;
    _eobMouseBits = 0;
    _eobCamCount = 0;
    _eobWiggleLastX = -1;
    _eobWiggleLastY = -1;
    _eobCamStream = null;
    _eobCamPrevLsbs = null;
    _eobDeckCards = [];
    _eobCardRank = null;
    _eobForgedMnemonic = '';
    _eobHasWork = false;
    _eobClearWords();   // Draw Your Own Words: the drawn words and flips

    // Reset UI
    document.getElementById('eob-btn-12').classList.remove('active');
    document.getElementById('eob-btn-24').classList.add('active');
    document.getElementById('eob-dice-display').textContent = '';
    document.getElementById('eob-dice-input').value = '';
    document.getElementById('eob-dice-count').textContent = '0';
    eob_renderDiceFairness();
    _eobRenderCards();
    document.getElementById('eob-wiggle-count').textContent = '0';
    var _eobZoneReset = document.getElementById('eob-wiggle-zone');
    if (_eobZoneReset) _eobZoneReset.textContent = 'Move cursor here';
    document.getElementById('eob-cam-count').textContent = '0';
    document.getElementById('eob-pool-raw').textContent = '\u2014';
    document.getElementById('eob-cam-preview').style.display = 'none';
    document.getElementById('eob-hash-display').textContent = '0000000000000000000000000000000000000000000000000000000000000000';
    document.getElementById('eob-hash-dot').classList.remove('pulse');
    document.getElementById('eob-forge-result').style.display = 'none';
    document.getElementById('eob-result-hex').textContent = '';
    document.getElementById('eob-result-bin').textContent = '';
    var _eobTech = document.getElementById('eob-result-tech');
    if (_eobTech) _eobTech.open = false;
    document.getElementById('eob-result-words').innerHTML = '';
    // Reset to the 12-word default and re-sync the toggle UI (eob_setWordCount
    // sets both _targetEntropyBits and the button active-classes).
    eob_setWordCount(12);

    // Restore the Forge button label and clear the in-flight "Forging..."
    // state. Without this, a successful forge leaves the button stuck on
    // "Forging..." (the happy path in eob_forgeSeed never resets it; only
    // the catch branch does). We use the same context-aware label that
    // eob_init() applies on entry, so the user sees the correct verb for
    // whichever context (onboarding vs dashboard) the tool is running in.
    // The disabled flag is left to eob_updateMeter() below, which will
    // set it correctly based on the (now-empty) entropy pool.
    var _eobForgeBtnReset = document.getElementById('eob-forge-btn');
    if (_eobForgeBtnReset) {
        _eobForgeBtnReset.textContent = (typeof eob_context !== 'undefined' && eob_context === 'onboarding')
            ? 'Generate Master Seed'
            : 'Generate Seed';
        _eobForgeBtnReset.disabled = false;
    }
    // Defensive: if the user somehow hit clear mid-forge, drop the lock
    // so the button is callable again once entropy is re-collected.
    _eobForging = false;

    eob_updateMeter();

    // Re-attach wiggle listener
    var wiggleZone = document.getElementById('eob-wiggle-zone');
    if (wiggleZone) {
        wiggleZone.onmousemove = eob_handleWiggle;
        wiggleZone.ontouchmove = function(e) {
            e.preventDefault();
            var t = e.touches[0];
            eob_handleWiggle({ clientX: t.clientX, clientY: t.clientY, timeStamp: e.timeStamp });
        };
    }

    showStatus('The Entropy Generator has been reset. All entropy data cleared.', 'info');
}

/**
 * The Lineage — clear child seed results, passphrase, and index.
 */
function bip85_clearAll() {
    // Absolute Amnesia: overwrite the system clipboard in case the user
    // copied a child mnemonic or passphrase during this session.
    _wipeClipboard();
    _bip85Forget();

    // Reload master grid from session
    bip85_autoFillMasterSeed();

    showStatus('The BIP-85 Child Seeds tool has been reset. All child seed data cleared.', 'info');
}

/* Forget the child seed shown: result and QR codes. */
function _bip85ForgetResult() {
    // Wipe JS state
    _bip85LastResult.childMnemonic = '';
    _bip85LastResult.childFP = '';
    _bip85LastResult.parentFP = '';
    _bip85LastResult.derivPath = '';
    _bip85LastResult.childLength = 0;
    _bip85LastResult.childIndex = 0;
    _bip85LastResult.checksum = '';
    _bip85HasWork = false;

    // Wipe result DOM
    document.getElementById('bip85-output').style.display = 'none';
    document.getElementById('bip85-result-grid').innerHTML = '';
    document.getElementById('bip85-deriv-path').textContent = '\u2014';
    document.getElementById('bip85-parent-fp').textContent = '\u2014';
    document.getElementById('bip85-child-fp').textContent = '\u2014';

    // Clear QR canvas
    var qrCanvas = document.getElementById('bip85-qr');
    if (qrCanvas) { var ctx = qrCanvas.getContext('2d'); if (ctx) ctx.clearRect(0, 0, qrCanvas.width, qrCanvas.height); }
    var printQr = document.getElementById('bip85-print-qr');
    if (printQr) { var pctx = printQr.getContext('2d'); if (pctx) pctx.clearRect(0, 0, printQr.width, printQr.height); }
}

/* Forget the child seed: result, QR codes and inputs. */
function _bip85Forget() {
    _bip85ForgetResult();

    // Reset inputs
    document.getElementById('bip85-passphrase').value = '';
    document.getElementById('bip85-child-index').value = '0';
    var lengthSel = document.getElementById('bip85-child-length');
    if (lengthSel) lengthSel.value = '12';
}


