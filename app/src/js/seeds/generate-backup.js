// ---- Welcome Screen Actions ----
//
// Entropy Upgrade (1.0 hardware audit):
// The Welcome "Generate New Seed" flow no longer uses the legacy BYOE
// textarea; it now routes straight into THE FORGE's onboarding context
// so new users get the same dice / mouse / video noise entropy
// collection UI as the dashboard Forge tool. The old
// #generate-panel DOM is kept purely as a zero-display sink so the
// existing `document.getElementById('generate-panel').style.display =
// 'none'` calls scattered through the codebase remain no-ops and
// cannot throw. The old BYOE code (typed text XORed with a raw
// getRandomValues draw) was deleted in Dec 2026 (review G6): every new
// seed now comes from the Forge (shared/entropy-mix.js) or the hardened
// draw (shared/entropy-harden.js), both behind the RNG health check.

function showGeneratePanel() {
    clearStatus();
    // Hide the legacy BYOE panel if any stale CSS made it visible.
    var legacy = document.getElementById('generate-panel');
    if (legacy) legacy.style.display = 'none';
    // Route straight into the Forge in onboarding context.
    if (typeof eob_init === 'function') {
        eob_init('onboarding');
        if (typeof showState === 'function') showState('state-entropy');
    } else {
        // Preview mode: Forge scripts not loaded. Degrade gracefully
        // by showing a status message rather than silently failing.
        if (typeof showStatus === 'function') {
            showStatus('Entropy Generator module not loaded. Rebuild from source.', 'error');
        }
    }
}

function selectWordCount(count, el) {
    selectedStrength = count === 12 ? 128 : 256;
    document.querySelectorAll('.generate-word-option').forEach(o => o.classList.remove('selected'));
    el.classList.add('selected');
}

// ---- Disk verification banner ----
// Called after every seed write. Shows a green confirmation or red critical warning.
// Task #152: banner is now a fixed-position toast (see .disk-verify-banner CSS).
// Cancel any pending fade timer on every re-trigger so two back-to-back writes
// don't double-fade or strand the banner mid-transition.
function _showDiskVerification(verified) {
    var banner = document.getElementById('disk-verify-banner');
    if (!banner) return; // banner not in DOM (shouldn't happen)

    // Cancel any pending fade from a previous show — mirror showStatus()
    if (_skuiFadeTimers && _skuiFadeTimers['disk-verify-banner']) {
        clearTimeout(_skuiFadeTimers['disk-verify-banner']);
        delete _skuiFadeTimers['disk-verify-banner'];
    }
    banner.classList.remove('skui-fade-out');
    banner.style.opacity = '';

    // In Amnesia Mode, skip the disk banner entirely — the ghost badge handles messaging
    if (typeof isAmnesiaMode === 'function' && isAmnesiaMode()) {
        banner.style.display = 'none';
        banner.className = '';
        banner.innerHTML = '';
        return;
    }

    if (verified === false) {
        // Fail variant: stays visible until the next write attempt or page nav.
        // Errors must not auto-fade — the user needs to read the warning.
        banner.className = 'disk-verify-banner disk-verify-fail';
        banner.innerHTML = '<strong>CRITICAL ERROR:</strong> Seed failed to save to disk. ' +
            'Do NOT power off this machine. Your seed exists only in RAM. ' +
            'Write down your words immediately and investigate the vault storage.';
    } else if (verified === true) {
        banner.className = 'disk-verify-banner disk-verify-ok';
        banner.textContent = _seedKept() ? 'Seed safely written to vault.' : 'Seed in memory only: this flash drive doesn\u2019t keep it.';
        // Graceful fade-out via the shared helper — adds .skui-fade-out
        // (opacity → 0 over 0.6s), then sets display:none + clears innerHTML.
        skui_fadeMessage('disk-verify-banner', 8000);
    } else {
        banner.style.display = 'none';
        banner.className = '';
        banner.innerHTML = '';
    }
}

// Holds the generated seed data between backup screen and dashboard transition
let _pendingBackupSeed = null;


// ---- Backup challenge state ----
let _backupChallengeIndices = [];   // 3 random 0-based word indices
let _backupChallengeWords = [];     // expected words at those indices
let _backupVerified = false;        // true once challenge passed
let _backupVerifyScanner = null;    // SKScanner instance for QR verify
let _seedIsNew = false;             // true = just generated (no SeedQR exists yet)

/* Temporary Session: leave the backup screen without keeping the new seed. */
function backup_exitAsk() {
    var c = document.getElementById('backup-exit-confirm');
    if (c) c.hidden = false;
    var b = document.getElementById('backup-exit-btn');
    if (b) b.hidden = true;
}
function backup_exitCancel() {
    var c = document.getElementById('backup-exit-confirm');
    if (c) c.hidden = true;
    var b = document.getElementById('backup-exit-btn');
    if (b) b.hidden = false;
}
function backup_exitConfirm() {
    if (!_isEphemeralBoot()) return;   // only offered in a Temporary Session
    // Clear the words from the page before handing over to Lock.
    var grid = document.getElementById('backup-word-grid');
    if (grid) grid.innerHTML = '';
    vaultLock();
}

function transitionToBackup(seedData) {
    // Hide ALL other states — including entropy-onboarding which is a separate creation flow
    document.body.classList.remove('onboarding-forge');
    document.body.classList.remove('tool-active');
    document.getElementById('state-welcome').style.display = 'none';
    document.getElementById('state-loading').style.display = 'none';
    document.getElementById('state-dashboard').style.display = 'none';
    document.getElementById('state-psbt-signer').style.display = 'none';
    document.getElementById('state-entropy').style.display = 'none';
    document.getElementById('state-backup').style.display = 'block';
    clearStatus();

    // A Temporary Session's way out (nothing is kept there).
    var _bExit = document.getElementById('backup-ephemeral-exit');
    if (_bExit) _bExit.hidden = !_isEphemeralBoot();
    backup_exitCancel();

    // Reset to Phase 1 (show words)
    document.getElementById('backup-phase-words').style.display = 'block';
    document.getElementById('backup-phase-verify').style.display = 'none';
    _backupVerified = false;

    // Populate fingerprint
    document.getElementById('backup-fingerprint').textContent = seedData.fingerprint || '--------';

    // Hybrid-entropy badge: show ONLY when this seed came from the hardened
    // 1-click path (entropyMode === 'hardened'). Hidden for manual Forge, BYOE,
    // and every other flow — set explicitly each entry so it never goes stale.
    var _entBadge = document.getElementById('backup-entropy-badge');
    if (_entBadge) {
        _entBadge.style.display = (seedData && seedData.entropyMode === 'hardened') ? 'flex' : 'none';
    }

    // Populate word grid
    const words = seedData.mnemonic.trim().split(/\s+/);
    const grid = document.getElementById('backup-word-grid');
    grid.innerHTML = '';
    words.forEach((word, i) => {
        const el = document.createElement('div');
        el.className = 'backup-word';
        el.innerHTML = `<span class="backup-word-num">${i + 1}.</span><span class="backup-word-text">${word}</span>`;
        grid.appendChild(el);
    });

    // Update word count in confirmation label
    document.getElementById('backup-word-count-label').textContent = words.length;

    // Pick 3 random challenge indices (spread across the word list)
    _backupChallengeIndices = _pickChallengeIndices(words.length);
    _backupChallengeWords = _backupChallengeIndices.map(i => words[i].toLowerCase());

    // Reset confirmation
    document.getElementById('backup-confirm-check').checked = false;
    document.getElementById('backup-proceed-verify-btn').disabled = true;

    // Update Phase 2 description and scan option based on seed origin.
    // For new seeds: user has no SeedQR yet, so hide the scan option
    // and update the description text to only mention typing words.
    var verifyDesc = document.getElementById('backup-verify-desc');
    var scanSection = document.getElementById('backup-scan-section');
    if (_seedIsNew) {
        if (verifyDesc) verifyDesc.textContent =
            'Your words are now hidden. Prove you wrote them down correctly by entering the requested words from your backup.';
        if (scanSection) scanSection.style.display = 'none';
    } else {
        if (verifyDesc) verifyDesc.textContent =
            'Your words are now hidden. Prove you wrote them down correctly by entering the requested words from your backup, or scan your SeedQR.';
        if (scanSection) scanSection.style.display = '';
    }
}

/**
 * Pick 3 well-distributed random indices from a word list.
 * Divides the list into 3 equal zones and picks one from each.
 * Uses rejection sampling (same as pp_cryptoRandomInt) to
 * eliminate modulo bias from the random selection.
 */
function _pickChallengeIndices(wordCount) {
    var indices = [];
    var zoneSize = Math.floor(wordCount / 3);
    var arr = new Uint32Array(1);
    for (var z = 0; z < 3; z++) {
        var zoneStart = z * zoneSize;
        var zoneEnd = (z === 2) ? wordCount : (z + 1) * zoneSize;
        var range = zoneEnd - zoneStart;
        // Rejection sampling: discard values that would cause modulo bias
        var limit = Math.floor(4294967296 / range) * range; // 2^32 floored
        do {
            crypto.getRandomValues(arr);
        } while (arr[0] >= limit);
        indices.push(zoneStart + (arr[0] % range));
    }
    return indices;
}

function onBackupConfirmChange() {
    var checked = document.getElementById('backup-confirm-check').checked;
    document.getElementById('backup-proceed-verify-btn').disabled = !checked;
}

/** Phase 1 → Phase 2: hide words, show challenge */
function onBackupProceedToVerify() {
    // Hide word grid (security: don't show words during verification)
    document.getElementById('backup-phase-words').style.display = 'none';
    document.getElementById('backup-phase-verify').style.display = 'block';

    // Copy fingerprint to verify phase
    var fp = document.getElementById('backup-fingerprint').textContent;
    document.getElementById('backup-verify-fingerprint').textContent = fp;

    // Build challenge inputs
    var grid = document.getElementById('backup-challenge-grid');
    grid.innerHTML = '';
    _backupChallengeIndices.forEach(function(idx, i) {
        var row = document.createElement('div');
        row.className = 'backup-challenge-row';
        row.innerHTML =
            '<span class="backup-challenge-label">Word #' + (idx + 1) + ':</span>' +
            '<input type="text" class="backup-challenge-input" id="backup-challenge-' + i + '" ' +
            'autocomplete="off" spellcheck="false" autocapitalize="off" ' +
            'oninput="onBackupChallengeInput()" placeholder="Type word #' + (idx + 1) + '">';
        grid.appendChild(row);
    });

    // Reset state
    document.getElementById('backup-challenge-status').style.display = 'none';
    document.getElementById('backup-continue-btn').disabled = true;
    // Re-show "Show Words Again" on every fresh entry to the verify phase
    // (it gets hidden once the quiz is passed — see onBackupChallengeInput
    // and _backupVerifyScanResult).
    var _showAgainReset = document.getElementById('backup-show-again-btn');
    if (_showAgainReset) _showAgainReset.style.display = '';

    // Focus first input
    var first = document.getElementById('backup-challenge-0');
    if (first) first.focus();
}

/** Check all 3 challenge inputs against expected words */
function onBackupChallengeInput() {
    var allCorrect = true;
    for (var i = 0; i < 3; i++) {
        var input = document.getElementById('backup-challenge-' + i);
        if (!input) continue;
        var val = input.value.trim().toLowerCase();
        if (val === '') {
            input.classList.remove('challenge-correct', 'challenge-wrong');
            allCorrect = false;
        } else if (val === _backupChallengeWords[i]) {
            input.classList.remove('challenge-wrong');
            input.classList.add('challenge-correct');
        } else {
            input.classList.remove('challenge-correct');
            input.classList.add('challenge-wrong');
            allCorrect = false;
        }
    }

    var status = document.getElementById('backup-challenge-status');
    var _showAgainBtn = document.getElementById('backup-show-again-btn');
    if (allCorrect) {
        _backupVerified = true;
        document.getElementById('backup-continue-btn').disabled = false;
        status.style.display = 'block';
        status.style.color = 'var(--skb-secondary, #34d399)';
        status.textContent = 'All words correct — backup verified.';
        // Quiz passed — hide "Show Words Again" so a click can't loop the
        // user back into the words view and restart the challenge.
        if (_showAgainBtn) _showAgainBtn.style.display = 'none';
    } else {
        document.getElementById('backup-continue-btn').disabled = true;
        status.style.display = 'none';
        // Still working — keep the review option available.
        if (_showAgainBtn) _showAgainBtn.style.display = '';
    }
}

/** Go back to Phase 1 to re-view words */
function onBackupShowWordsAgain() {
    backupVerifyStopScan();
    document.getElementById('backup-phase-verify').style.display = 'none';
    document.getElementById('backup-phase-words').style.display = 'block';
}

/** Scan SeedQR to verify backup */
function backupVerifyScan() {
    if (!window.jsQR) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('backup-verify-qr-area');
    if (_backupVerifyScanner) { _backupVerifyScanner.stop(); _backupVerifyScanner = null; }
    area.style.display = 'block';

    _backupVerifyScanner = SKScanner.create('backup-verify-qr-reader', backupVerifyStopScan);
    _backupVerifyScanner.start({ fps: 10 }, function(text, binaryData) {
        backupVerifyStopScan();
        var scannedWords = sqr_wordsFromScan(text, binaryData);
        if (!scannedWords || !_pendingBackupSeed) {
            _backupVerifyScanResult(false, 'QR does not contain a valid SeedQR.');
            return;
        }
        // Compare scanned mnemonic against the pending seed
        var expectedWords = _pendingBackupSeed.mnemonic.trim().split(/\s+/);
        if (scannedWords.length !== expectedWords.length) {
            _backupVerifyScanResult(false, 'Word count mismatch: scanned ' + scannedWords.length + ', expected ' + expectedWords.length + '.');
            return;
        }
        var match = true;
        for (var i = 0; i < expectedWords.length; i++) {
            if (scannedWords[i].toLowerCase() !== expectedWords[i].toLowerCase()) { match = false; break; }
        }
        if (match) {
            _backupVerifyScanResult(true, 'SeedQR verified — perfect match. Backup confirmed.');
        } else {
            _backupVerifyScanResult(false, 'MISMATCH — scanned QR does not match your seed. Check your backup.');
        }
    }).catch(function(err) {
        showStatus('Camera error: ' + err, 'error');
    });
}

function backupVerifyStopScan() {
    if (_backupVerifyScanner) { _backupVerifyScanner.stop(); _backupVerifyScanner = null; }
    var area = document.getElementById('backup-verify-qr-area');
    if (area) area.style.display = 'none';
}

function _backupVerifyScanResult(success, message) {
    var status = document.getElementById('backup-challenge-status');
    status.style.display = 'block';
    if (success) {
        _backupVerified = true;
        document.getElementById('backup-continue-btn').disabled = false;
        // Backup confirmed via SeedQR scan — hide "Show Words Again" too,
        // matching the typed-quiz success path.
        var _showAgainScan = document.getElementById('backup-show-again-btn');
        if (_showAgainScan) _showAgainScan.style.display = 'none';
        status.style.color = 'var(--skb-secondary, #34d399)';
        status.textContent = message;
        // Also fill the challenge inputs as correct
        for (var i = 0; i < 3; i++) {
            var input = document.getElementById('backup-challenge-' + i);
            if (input) {
                input.value = _backupChallengeWords[i];
                input.classList.remove('challenge-wrong');
                input.classList.add('challenge-correct');
            }
        }
    } else {
        status.style.color = 'var(--skb-danger, #ff3c3c)';
        status.textContent = message;
    }
}

function onBackupContinue() {
    if (!_pendingBackupSeed || !_backupVerified) return;
    // Clear sensitive data from DOM
    document.getElementById('backup-word-grid').innerHTML = '';
    document.getElementById('backup-challenge-grid').innerHTML = '';
    backupVerifyStopScan();
    _backupChallengeIndices = [];
    _backupChallengeWords = [];
    _backupVerified = false;
    _seedIsNew = false;
    document.getElementById('state-backup').style.display = 'none';
    transitionToDashboard(_pendingBackupSeed);
    _pendingBackupSeed = null;
}


/** Is the master seed kept on this flash drive? (Device Options → Seed storage) */
function _seedKept() {
    try {
        var os = window.SafeKeepOS;
        return !(os && typeof os.isSeedKept === 'function') || os.isSeedKept() !== false;
    } catch (_) { return true; }
}

/* Welcome (seed not kept): open the recovery-word panel with the camera on. */
function welcome_seedFreeScan() {
    showRestorePanel();
    try { rst_scanQR(); } catch (_) {}
}

/* Welcome: "I already have a backup" shows or hides the four restore methods. */
function welcome_toggleRestoreOptions() {
    var opts = document.getElementById('welcome-restore-options');
    var btn = document.getElementById('welcome-have-backup-btn');
    if (!opts) return;
    var open = opts.hidden;
    opts.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && typeof skui_revealPanel === 'function') skui_revealPanel(opts);
}

function showRestorePanel() {
    document.getElementById('welcome-buttons').style.display = 'none';
    document.getElementById('restore-panel').style.display = 'block';
    document.getElementById('generate-panel').style.display = 'none';
    document.getElementById('xor-recovery-panel').style.display = 'none';
    document.getElementById('shamir-recovery-panel').style.display = 'none';
    clearStatus();
    rst_init();
    skui_revealPanel('restore-panel');
}

function hideRestorePanel() {
    document.getElementById('restore-panel').style.display = 'none';
    document.getElementById('welcome-buttons').style.display = 'flex';
    rst_stopQR();
    clearStatus();
}

