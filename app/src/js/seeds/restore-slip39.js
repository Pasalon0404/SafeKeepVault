// ---- SLIP-39 Shamir Recovery (Welcome screen — s39r_*) ----
// ======================================================================
// Onboarding flow: collect SLIP-39 shares, combine via combineMnemonics,
// convert recovered entropy to BIP-39 mnemonic, hand off to existing
// disk-write pipeline (SafeKeepOS.restoreMasterSeed).
// ======================================================================

var _s39rShares = [];       // Array of mnemonic strings (one per share added)
var _s39rQrScanner = null;  // SKScanner instance for share QR scanning

/**
 * Show the Shamir recovery panel, hide other welcome panels.
 */
function showShamirRecoveryPanel() {
    document.getElementById('welcome-buttons').style.display = 'none';
    document.getElementById('restore-panel').style.display = 'none';
    document.getElementById('generate-panel').style.display = 'none';
    document.getElementById('xor-recovery-panel').style.display = 'none';
    document.getElementById('shamir-recovery-panel').style.display = 'block';
    clearStatus();
    s39r_reset();
    skui_revealPanel('shamir-recovery-panel');
}

/**
 * Hide the Shamir recovery panel, return to welcome buttons.
 */
function hideShamirRecoveryPanel() {
    _s39rClearChoice();
    document.getElementById('shamir-recovery-panel').style.display = 'none';
    document.getElementById('welcome-buttons').style.display = 'flex';
    s39r_stopQR();
    // Typed shares are not kept.
    if (_s39rBoxes) { _s39rBoxes.destroy(); _s39rBoxes = null; }
    _s39rShares = [];
    clearStatus();
}

/**
 * Reset all recovery state to blank.
 */
function s39r_reset() {
    _s39rShares = [];
    _s39rClearChoice();
    var pp = document.getElementById('s39r-passphrase');
    if (pp) pp.value = '';
    var statusEl = document.getElementById('s39r-status');
    if (statusEl) statusEl.style.display = 'none';
    s39r_setWordCount(33);
    s39r_renderShareList();
    s39r_updateRecoverBtn();
}

var _s39rBoxes = null;      // ShareFlow word boxes for the share being entered
var _s39rWordCount = 33;

/**
 * 20 or 33 words per share (a 12- or a 24-word seed). Rebuilds the boxes.
 */
function s39r_setWordCount(n) {
    _s39rWordCount = n;
    var b20 = document.getElementById('s39r-btn-20'), b33 = document.getElementById('s39r-btn-33');
    if (b20) b20.classList.toggle('active', n === 20);
    if (b33) b33.classList.toggle('active', n === 33);
    if (_s39rBoxes) { _s39rBoxes.destroy(); _s39rBoxes = null; }
    var host = document.getElementById('s39r-boxes');
    if (host && window.ShareFlow) {
        _s39rBoxes = window.ShareFlow.createWordBoxes(host, { count: n, wordlist: window.ShareFlow.wordlists.slip39, idPrefix: 's39r' });
    }
}

function s39r_clearBoxes() {
    if (_s39rBoxes) { _s39rBoxes.clear(); _s39rBoxes.focus(); }
}

// How many shares the added set needs: { need, label } for a single-group
// set (SafeKeep's own, and most Trezor ones), or null if unknown/groups.
function _s39rNeeded() {
    if (!_s39rShares.length || !window.SLIP39 || !window.SLIP39.shareInfo) return null;
    try {
        var info = window.SLIP39.shareInfo(_s39rShares[0]);
        if (info.groupCount !== 1 || info.groupThreshold !== 1) return null;
        return { need: info.memberThreshold };
    } catch (_) { return null; }
}

/**
 * Add the share in the word boxes to the list. Each share is checked on
 * its own first: its checksum, and that it belongs to the same set as the
 * shares already added.
 */
function s39r_addShare() {
    if (!_s39rBoxes) return;
    var words = _s39rBoxes.getWords();
    var empty = words.filter(function(w) { return !w; }).length;
    if (empty) {
        s39r_showLocalStatus('Fill in every word: ' + empty + (empty === 1 ? ' box is' : ' boxes are') + ' empty or not a SLIP-39 word.', 'error');
        _s39rBoxes.focus();
        return;
    }
    var normalized = words.join(' ');

    var info = null;
    if (window.SLIP39 && window.SLIP39.shareInfo) {
        try {
            info = window.SLIP39.shareInfo(normalized);
        } catch (e) {
            s39r_showLocalStatus('This share has a wrong word: its checksum doesn\u2019t match. Check every word against your paper.', 'error');
            return;
        }
        if (_s39rShares.length) {
            var first = window.SLIP39.shareInfo(_s39rShares[0]);
            if (first.identifier !== info.identifier) {
                s39r_showLocalStatus('This share comes from a different set than Share 1. All shares must come from the same backup.', 'error');
                return;
            }
        }
    }
    for (var i = 0; i < _s39rShares.length; i++) {
        if (_s39rShares[i] === normalized) {
            s39r_showLocalStatus('This share has already been added (Share ' + (i + 1) + ').', 'error');
            return;
        }
    }

    _s39rShares.push(normalized);
    _s39rClearChoice();
    _s39rBoxes.clear();
    s39r_renderShareList();
    s39r_updateRecoverBtn();
    var needed = _s39rNeeded();
    if (needed && _s39rShares.length >= needed.need) {
        s39r_showLocalStatus('Share ' + _s39rShares.length + ' added. This set needs ' + needed.need + ' shares: you have enough. Press Combine & Recover.', 'success');
    } else if (needed) {
        s39r_showLocalStatus('Share ' + _s39rShares.length + ' added. This set needs ' + needed.need + ' shares: add ' + (needed.need - _s39rShares.length) + ' more.', 'success');
    } else {
        s39r_showLocalStatus('Share ' + _s39rShares.length + ' added.', 'success');
    }
}

/**
 * Remove a share by index.
 */
function s39r_removeShare(index) {
    _s39rShares.splice(index, 1);
    _s39rClearChoice();
    s39r_renderShareList();
    s39r_updateRecoverBtn();
    var needed = _s39rNeeded();
    s39r_showLocalStatus('Share removed.' + (needed && _s39rShares.length < needed.need ? ' This set needs ' + needed.need + ' shares: add ' + (needed.need - _s39rShares.length) + ' more.' : ''), 'info');
}

/* Another passphrase opens another wallet: combine again. */
function s39r_onPassphraseInput() {
    if (!_s39rPending) return;
    _s39rClearChoice();
    s39r_showLocalStatus('The passphrase changed. Press Combine & Recover again.', 'info');
}

/**
 * Render the collected shares as chip elements.
 */
function s39r_renderShareList() {
    var container = document.getElementById('s39r-share-list');
    var emptyEl = document.getElementById('s39r-share-empty');

    // Clear existing chips (keep the empty placeholder)
    var chips = container.querySelectorAll('.s39r-share-chip');
    for (var i = 0; i < chips.length; i++) {
        chips[i].remove();
    }

    if (_s39rShares.length === 0) {
        if (emptyEl) emptyEl.style.display = 'block';
    } else {
        if (emptyEl) emptyEl.style.display = 'none';
        for (var j = 0; j < _s39rShares.length; j++) {
            var words = _s39rShares[j].split(' ');
            var preview = words.slice(0, 4).join(' ') + ' ... ' + words.slice(-2).join(' ');

            var chip = document.createElement('div');
            chip.className = 's39r-share-chip';
            chip.innerHTML =
                '<div style="display: flex; align-items: center; overflow: hidden;">' +
                    '<span class="s39r-chip-label">Share ' + (j + 1) + '</span>' +
                    '<span class="s39r-chip-preview">' + preview + '</span>' +
                '</div>' +
                '<button type="button" class="s39r-chip-remove" onclick="s39r_removeShare(' + j + ')" title="Remove share">&times;</button>';
            container.appendChild(chip);
        }
    }

    var label = document.getElementById('s39r-entry-label');
    if (label) label.textContent = 'Share ' + (_s39rShares.length + 1);

    // Update counter
    var countEl = document.getElementById('s39r-share-count');
    if (countEl) {
        countEl.textContent = _s39rShares.length + ' share' + (_s39rShares.length !== 1 ? 's' : '');
    }
}

/**
 * Enable Combine once the set's threshold is reached (or 2 shares, when
 * the set uses groups and the library decides).
 */
function s39r_updateRecoverBtn() {
    var btn = document.getElementById('s39r-recover-btn');
    var needed = _s39rNeeded();
    if (btn) btn.disabled = _s39rShares.length < (needed ? needed.need : 2);
}

/**
 * Show a local status message within the recovery panel.
 */
function s39r_showLocalStatus(msg, type) {
    var el = document.getElementById('s39r-status');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
    if (type === 'error') {
        el.style.background = 'rgba(255,60,60,0.1)';
        el.style.color = 'var(--skb-danger)';
        el.style.border = '1px solid rgba(255,60,60,0.3)';
    } else if (type === 'success') {
        el.style.background = 'rgba(52, 211, 153,0.1)';
        el.style.color = 'var(--skb-accent)';
        el.style.border = '1px solid rgba(52, 211, 153,0.3)';
    } else {
        el.style.background = 'rgba(247,147,26,0.1)';
        el.style.color = 'var(--skb-primary)';
        el.style.border = '1px solid rgba(247,147,26,0.3)';
    }
}

/**
 * Scan a share's QR code into the word boxes, then add it.
 */
function s39r_scanShareQR() {
    if (_s39rQrScanner) { s39r_stopQR(); return; }   // second click stops it
    var reader = document.getElementById('s39r-qr-reader');
    var btn = document.getElementById('s39r-scan-btn');
    reader.style.display = 'block';
    if (btn) btn.textContent = 'Stop scanning';
    _s39rQrScanner = { stop: _s39ScanShare(reader, function(words) {
        s39r_stopQR();
        if (!words || (words.length !== 20 && words.length !== 33)) {
            s39r_showLocalStatus('That QR code isn\u2019t a 20- or 33-word SLIP-39 share.', 'error');
            return;
        }
        if (words.length !== _s39rWordCount) s39r_setWordCount(words.length);
        _s39rBoxes.setWords(words);
        s39r_addShare();
    }, function(err) {
        s39r_stopQR();
        s39r_showLocalStatus('The camera couldn\u2019t start: ' + (err && err.message ? err.message : String(err)), 'error');
    }) };
}

/**
 * Stop the share QR scanner.
 */
function s39r_stopQR() {
    if (_s39rQrScanner) { var sc = _s39rQrScanner; _s39rQrScanner = null; try { sc.stop(); } catch (_) {} }
    var reader = document.getElementById('s39r-qr-reader');
    if (reader) reader.style.display = 'none';
    var btn = document.getElementById('s39r-scan-btn');
    if (btn) btn.textContent = 'Scan QR';
}

/**
 * Core recovery: combine shares, convert entropy to BIP-39, write to vault.
 *
 * shamir-mnemonic-ts API:
 *   combineMnemonics(mnemonics, passphrase?) → Uint8Array (master secret)
 *
 * The master secret is raw entropy (16 or 32 bytes). Convert back to BIP-39:
 *   bip39.entropyToMnemonic(entropy, wordlist) → string
 *
 * Then hand off to the existing restore pipeline:
 *   SafeKeepOS.restoreMasterSeed(mnemonic) → { fingerprint, diskVerified, ... }
 */
async function s39r_recover() {
    var btn = document.getElementById('s39r-recover-btn');
    try {
        _s39rClearChoice();
        if (btn) { btn.disabled = true; btn.textContent = 'Recovering...'; }
        s39r_showLocalStatus('Combining shares and deriving master secret...', 'info');

        if (_s39rShares.length < 2) {
            throw new Error('At least 2 shares are required.');
        }

        var SLIP39 = window.SLIP39;
        if (!SLIP39 || !SLIP39.combineMnemonics) {
            throw new Error('SLIP-39 library not loaded.');
        }

        var passphrase = document.getElementById('s39r-passphrase').value || '';
        var typedNow = function() { return _s39rShares.join('|') + '\n' + (document.getElementById('s39r-passphrase').value || ''); };
        var typed = typedNow();

        // combineMnemonics expects an array of mnemonic strings + optional passphrase
        // SLIP-39 combines exactly the threshold number of shares. With more
        // shares of a single-group set, combine every run of that many
        // consecutive shares: they must all give the same secret.
        var needed = _s39rNeeded();
        var runs = [_s39rShares];
        if (needed && _s39rShares.length > needed.need) {
            runs = [];
            for (var r = 0; r < _s39rShares.length; r++) {
                var run = [];
                for (var k = 0; k < needed.need; k++) run.push(_s39rShares[(r + k) % _s39rShares.length]);
                runs.push(run);
            }
        }
        var recoveredSecret;
        try {
            for (var ri = 0; ri < runs.length; ri++) {
                var secretRun = await SLIP39.combineMnemonics(runs[ri], passphrase);
                if (!recoveredSecret) { recoveredSecret = secretRun; continue; }
                var same = recoveredSecret.length === secretRun.length;
                for (var bi = 0; same && bi < secretRun.length; bi++) same = recoveredSecret[bi] === secretRun[bi];
                if (secretRun.fill) secretRun.fill(0);
                if (!same) throw new Error('The shares you added don\u2019t all agree: one of them is probably mistyped. Remove the shares one at a time and try again.');
            }
        } catch (libErr) {
            if (/don\u2019t all agree/.test(libErr.message || '')) throw libErr;
            // Map library errors to user-friendly messages
            var msg = libErr.message || String(libErr);
            var count = /Expected (\d+) mnemonics.*but (\d+) were provided/i.exec(msg);
            if (count && +count[2] < +count[1]) {
                throw new Error('Not enough shares: this set needs ' + count[1] + ' shares to recover the seed, and you added ' + count[2] + '.');
            } else if (/threshold/i.test(msg) || /not enough/i.test(msg) || /insufficient/i.test(msg)) {
                throw new Error('Not enough shares to meet the threshold. You need more shares to recover. (' + msg + ')');
            } else if (/checksum/i.test(msg) || /invalid mnemonic/i.test(msg)) {
                throw new Error('One or more shares are invalid or corrupted. Check your share words carefully. (' + msg + ')');
            } else if (/different.*set/i.test(msg) || /identifier/i.test(msg) || /not.*same.*group/i.test(msg)) {
                throw new Error('These shares do not belong to the same split. Ensure all shares came from the same backup. (' + msg + ')');
            } else if (/passphrase/i.test(msg)) {
                throw new Error('Wrong passphrase, or the original split used no passphrase. (' + msg + ')');
            } else {
                throw new Error('Share combination failed: ' + msg);
            }
        }

        // recoveredSecret is Uint8Array (16 or 32 bytes of raw entropy)
        if (!recoveredSecret || (recoveredSecret.length !== 16 && recoveredSecret.length !== 32)) {
            throw new Error('Recovered secret has unexpected length: ' + (recoveredSecret ? recoveredSecret.length : 0) + ' bytes. Expected 16 or 32.');
        }

        s39r_showLocalStatus('Shares combined. Converting to BIP-39 mnemonic...', 'info');

        // Convert raw entropy → BIP-39 mnemonic
        var bip39 = window.BtcMath.bip39;
        var wordlist = window.BtcMath.wordlist;
        if (!bip39 || !wordlist) throw new Error('BIP-39 library not available.');

        // combineMnemonics returns Uint8Array or Buffer — ensure we pass Uint8Array to @scure/bip39
        var entropyBytes = new Uint8Array(recoveredSecret);
        var mnemonic = bip39.entropyToMnemonic(entropyBytes, wordlist);

        // Validate the resulting mnemonic (sanity check)
        var valid = bip39.validateMnemonic(mnemonic, wordlist);
        if (!valid) {
            throw new Error('Recovered entropy produced an invalid BIP-39 mnemonic. The shares may be corrupt or the passphrase may be wrong.');
        }

        var wordCount = mnemonic.trim().split(/\s+/).length;

        // ── Fingerprint confirmation BEFORE committing ──
        // SLIP-39 cannot detect a wrong passphrase: by design ANY passphrase
        // decrypts to a valid-looking secret, and the BIP-39 checksum above is
        // re-computed from that secret, so it always passes. A typo would
        // silently install a different (empty) wallet as the master seed. The
        // only real check is the Master Fingerprint printed on the share cards.
        // ── Both readings, BEFORE anything is saved ──
        // SafeKeep's own shares hold BIP-39 entropy (secret → 12/24 words →
        // wallet). Shares made on a Trezor or another SLIP-39 wallet use the
        // secret itself as the wallet's master seed (the SLIP-39 standard),
        // which has no 12/24 words: a different wallet. The shares can't tell
        // which, so the user picks by fingerprint / first address. Only the
        // SafeKeep reading can be restored.
        var readings = await _s39rReadings(mnemonic, new Uint8Array(recoveredSecret));
        if (recoveredSecret.fill) recoveredSecret.fill(0);
        entropyBytes.fill(0);
        if (typedNow() !== typed) {   // a share or the passphrase changed meanwhile
            if (_s39rShares.length) s39r_showLocalStatus('The shares or the passphrase changed. Press Combine & Recover again.', 'info');
            return;
        }
        _s39rPending = { mnemonic: mnemonic, wordCount: wordCount, safekeepFp: readings.safekeep.fp };
        _s39rShowChoice(readings, wordCount);
        s39r_showLocalStatus('Shares combined. Check which wallet these shares belong to below. Nothing has been saved yet.', 'info');

    } catch (e) {
        s39r_showLocalStatus(e.message, 'error');
        showStatus('SLIP-39 recovery failed: ' + e.message, 'error');
    } finally {
        if (btn) btn.textContent = 'Combine & Recover';
        s39r_updateRecoverBtn();
    }
}

var _s39rPending = null;    // { mnemonic, wordCount, safekeepFp } between Combine and Restore

/* Fingerprint and first Native SegWit receive address (m/84'/0'/0'/0/0) for
   both ways of reading a SLIP-39 secret. Zeroes the secret. */
async function _s39rReadings(mnemonic, secret) {
    var B = window.BtcMath;
    var describe = function(root) {
        var node = root.derive("m/84'/0'/0'/0/0");
        return { fp: (root.fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase(),
                 address: B.btcSigner.p2wpkh(node.publicKey).address };
    };
    var seed = await B.bip39.mnemonicToSeed(mnemonic, '');
    var safekeep = describe(B.HDKey.fromMasterSeed(seed));
    if (seed instanceof Uint8Array) seed.fill(0);
    var standard = describe(B.HDKey.fromMasterSeed(secret));
    secret.fill(0);
    return { safekeep: safekeep, standard: standard };
}

function _s39rShowChoice(r, wordCount) {
    var box = document.getElementById('s39r-choice');
    if (!box) return;
    var card = function(title, sub, rd, extra) {
        return '<div class="skb-card" style="margin-bottom: 0.6rem;">' +
            '<div style="font-size: 0.875rem; font-weight: 700; color: var(--skb-text); margin-bottom: 0.2rem;">' + title + '</div>' +
            '<div style="font-size: 0.8125rem; color: var(--skb-text-muted); margin-bottom: 0.5rem;">' + sub + '</div>' +
            '<div style="font-family: var(--skb-mono); font-size: 0.8125rem; color: var(--skb-text);">Fingerprint: <strong>' + rd.fp + '</strong></div>' +
            '<div style="font-family: var(--skb-mono); font-size: 0.75rem; color: var(--skb-text); word-break: break-all; margin-top: 0.2rem;">First Native SegWit address: ' + rd.address + '</div>' +
            extra + '</div>';
    };
    box.innerHTML =
        '<div style="font-size: 0.875rem; font-weight: 600; color: var(--skb-text); margin-bottom: 0.5rem;">Which wallet are these shares from?</div>' +
        '<div style="font-size: 0.8125rem; color: var(--skb-text-muted); margin-bottom: 0.6rem;">The same shares open a different wallet depending on what made them. Compare the fingerprint with the master fingerprint on your SafeKeep share cards, or the first receive address with your wallet app (Trezor Suite, Sparrow&hellip;). ' +
        'If neither matches, the passphrase is probably wrong: SLIP-39 can&rsquo;t detect that.</div>' +
        card('Made with SafeKeep', 'SafeKeep&rsquo;s shares hold a ' + wordCount + '-word BIP-39 phrase.', r.safekeep,
             '<button type="button" class="skb-btn skb-btn--primary" id="s39r-restore-btn" style="width: 100%; margin-top: 0.6rem;" onclick="s39r_restorePending()">Restore This Wallet (' + r.safekeep.fp + ')</button>') +
        card('Made on a Trezor or another SLIP-39 wallet', 'The standard SLIP-39 wallet. It has no 12/24-word phrase.', r.standard,
             '<div style="font-size: 0.8125rem; color: var(--skb-warning, #f59e0b); margin-top: 0.5rem; font-weight: 600;">SafeKeep can&rsquo;t open this wallet yet, so nothing will be saved for it. Your funds are safe: keep using the Trezor (or the wallet that made the shares) for this wallet.</div>');
    box.style.display = 'block';
}

function _s39rClearChoice() {
    _s39rPending = null;
    var box = document.getElementById('s39r-choice');
    if (box) { box.innerHTML = ''; box.style.display = 'none'; }
}

/* Restore the SafeKeep reading (the 12/24-word wallet) picked in the choice panel. */
async function s39r_restorePending() {
    var pend = _s39rPending;
    if (!pend) return;
    var btn = document.getElementById('s39r-restore-btn');
    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Restoring...'; }
        var mnemonic = pend.mnemonic, wordCount = pend.wordCount;
        s39r_showLocalStatus('Valid ' + wordCount + '-word BIP-39 mnemonic recovered. Writing to vault...', 'info');

        // Hand off to the hardened disk-write pipeline (same as rst_doRestore).
        // CIRCUIT BREAKER: ephemeral boot MUST NEVER call SafeKeepOS.
        var result = _isEphemeralBoot()
            ? await _ephemeralCommitSeed(mnemonic)
            : await window.SafeKeepOS.restoreMasterSeed(mnemonic);
        _showDiskVerification(result.diskVerified);

        // HARD STOP: If disk write failed, do NOT proceed.
        if (result.diskVerified === false) {
            if (_SKB_DEV_MODE) {
                console.warn('DEV MODE: Simulated successful vault write (SLIP-39 recovery)');
            } else {
                s39r_showLocalStatus('Seed restored to RAM but disk write FAILED. Do not proceed until resolved.', 'error');
                showStatus('CRITICAL: Seed exists only in RAM — disk write failed. Write down your words immediately.', 'error');
                return;
            }
        }

        showStatus('Master seed recovered from SLIP-39 shares. Fingerprint: <strong>' + (result.fingerprint || '').toUpperCase() + '</strong>', 'success');

        // Clean up and transition to dashboard
        _s39rShares = [];
        _s39rClearChoice();
        hideShamirRecoveryPanel();
        transitionToDashboard(result);
    } catch (e) {
        s39r_showLocalStatus(e.message, 'error');
        showStatus('SLIP-39 recovery failed: ' + e.message, 'error');
    } finally {
        if (btn && _s39rPending) { btn.disabled = false; btn.textContent = 'Restore This Wallet (' + _s39rPending.safekeepFp + ')'; }
    }
}


