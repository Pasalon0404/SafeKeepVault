// ======================================================================
// ---- Seed XOR Recovery (xrr_*) ----
// Combines N BIP-39 mnemonic shares via byte-wise XOR to reconstruct
// the original master seed. Each share uses the same rst_ autocomplete
// grid system for input quality.
// ======================================================================

var _xrrShareCount = 3;
var _xrrWordCount = 24;
var _xrrRecoveredMnemonic = null;
var _xrrCombined = '';   // the words that gave it

function showXorRecoveryPanel() {
    document.getElementById('welcome-buttons').style.display = 'none';
    document.getElementById('restore-panel').style.display = 'none';
    document.getElementById('generate-panel').style.display = 'none';
    document.getElementById('shamir-recovery-panel').style.display = 'none';
    document.getElementById('xor-recovery-panel').style.display = 'block';
    clearStatus();
    xrr_reset();
    skui_revealPanel('xor-recovery-panel');
}

function hideXorRecoveryPanel() {
    document.getElementById('xor-recovery-panel').style.display = 'none';
    document.getElementById('welcome-buttons').style.display = 'flex';
    xrr_stopAllQR();
    _xrrClearResult();
    // Typed shares are not kept.
    _xrrBoxes.forEach(function(b) { b.destroy(); });
    _xrrBoxes = [];
    clearStatus();
}

/* Forget the recovered seed, on screen too, and offer Combine again. */
function _xrrClearResult() {
    _xrrRecoveredMnemonic = null;
    _xrrCombined = '';
    document.getElementById('xrr-result').style.display = 'none';
    document.getElementById('xrr-result-grid').innerHTML = '';
    document.getElementById('xrr-action-btns').style.display = 'flex';
}

function _xrrTyped() {
    return _xrrBoxes.map(function(b) { return b.getWords().join(' '); }).join('|');
}

function xrr_reset() {
    _xrrShareCount = 3;
    _xrrWordCount = 24;
    _xrrClearResult();
    document.querySelectorAll('#xrr-count-btns button').forEach(function(btn, i) {
        btn.classList.toggle('active', i === 1); // default to 3
    });
    document.getElementById('xrr-btn-12').classList.remove('active');
    document.getElementById('xrr-btn-24').classList.add('active');
    xrr_buildAllGrids();
}

function xrr_setCount(n) {
    _xrrShareCount = n;
    _xrrClearResult();
    document.querySelectorAll('#xrr-count-btns button').forEach(function(btn) {
        btn.classList.toggle('active', parseInt(btn.textContent) === n);
    });
    xrr_buildAllGrids();
}

function xrr_setWordCount(n) {
    _xrrWordCount = n;
    _xrrClearResult();
    document.getElementById('xrr-btn-12').classList.toggle('active', n === 12);
    document.getElementById('xrr-btn-24').classList.toggle('active', n === 24);
    xrr_buildAllGrids();
}

// The share word boxes (ShareFlow.createWordBoxes), one set per share.
var _xrrBoxes = [];
var _xrrStopScan = null;

function xrr_buildAllGrids() {
    xrr_stopAllQR();
    _xrrBoxes.forEach(function(b) { b.destroy(); });
    _xrrBoxes = [];
    var container = document.getElementById('xrr-shares-container');
    container.innerHTML = '';
    for (var s = 0; s < _xrrShareCount; s++) {
        var block = document.createElement('div');
        block.className = 'xrr-share-block';
        block.innerHTML =
            '<div class="sf-share-head"><span class="sf-share-label">Share ' + (s + 1) + ' of ' + _xrrShareCount + '</span>' +
                '<span><button type="button" class="skb-btn" id="xrr-scan-btn-' + s + '" onclick="xrr_scanQR(' + s + ')">Scan QR</button> ' +
                '<button type="button" class="skb-btn sf-quiet" onclick="xrr_clearShare(' + s + ')">Clear</button></span></div>' +
            '<div id="xrr-qr-reader-' + s + '" class="sf-reader" style="display: none;"></div>' +
            '<div id="xrr-grid-' + s + '"></div>';
        container.appendChild(block);
        var boxes = window.ShareFlow.createWordBoxes(document.getElementById('xrr-grid-' + s),
            { count: _xrrWordCount, wordlist: window.ShareFlow.wordlists.bip39, idPrefix: 'xrr-' + s });
        boxes.onChange(xrr_validateAll);
        _xrrBoxes.push(boxes);
    }
    xrr_validateAll();
}

function xrr_clearShare(si) {
    if (_xrrBoxes[si]) _xrrBoxes[si].clear();
    xrr_validateAll();
}

// --- QR scan per share (plain words or Compact SeedQR) ---
function xrr_scanQR(si) {
    var wasThis = _xrrStopScan && _xrrStopScan.share === si;
    xrr_stopAllQR();
    if (wasThis) return;   // second click stops this scanner
    var reader = document.getElementById('xrr-qr-reader-' + si);
    var btn = document.getElementById('xrr-scan-btn-' + si);
    if (!reader) return;
    reader.style.display = 'block';
    if (btn) btn.textContent = 'Stop scanning';
    var stop = _xorScanShare(reader, function(words) {
        xrr_stopAllQR();
        if (!words || (words.length !== 12 && words.length !== 24)) {
            showStatus('That QR code isn\u2019t a 12- or 24-word share.', 'error');
            return;
        }
        if (words.length !== _xrrWordCount) {
            // Keep what was typed in the other shares when the length changes.
            var kept = _xrrBoxes.map(function(b) { return b.getWords(); });
            xrr_setWordCount(words.length);
            kept.forEach(function(w, k) { if (k !== si && _xrrBoxes[k] && w.length === words.length) _xrrBoxes[k].setWords(w); });
        }
        _xrrBoxes[si].setWords(words);
        xrr_validateAll();
        showStatus('Share ' + (si + 1) + ' scanned.', 'success');
    }, function(err) {
        xrr_stopAllQR();
        showStatus('The camera couldn\u2019t start: ' + (err && err.message ? err.message : String(err)), 'error');
    });
    _xrrStopScan = function() { stop(); reader.style.display = 'none'; if (btn) btn.textContent = 'Scan QR'; };
    _xrrStopScan.share = si;
}

function xrr_stopAllQR() {
    if (_xrrStopScan) { var f = _xrrStopScan; _xrrStopScan = null; try { f(); } catch (_) {} }
}

// --- Progress line under the boxes; Combine is enabled once every word is in ---
function xrr_validateAll() {
    var statusEl = document.getElementById('xrr-status');
    var combineBtn = document.getElementById('xrr-combine-btn');
    if (!statusEl || !combineBtn) return;
    // The result belongs to the words it was made from.
    if (_xrrRecoveredMnemonic) {
        if (_xrrTyped() === _xrrCombined) return;
        _xrrClearResult();
    }
    var filled = 0, expected = _xrrShareCount * _xrrWordCount;
    _xrrBoxes.forEach(function(b) { b.getWords().forEach(function(w) { if (w) filled++; }); });
    if (filled < expected) {
        statusEl.textContent = filled + ' / ' + expected + ' words entered across ' + _xrrShareCount + ' shares';
        statusEl.className = 'rst-status';
        combineBtn.disabled = true;
    } else {
        statusEl.textContent = 'All shares complete. Ready to combine.';
        statusEl.className = 'rst-status valid';
        combineBtn.disabled = false;
    }
}

// --- Combine: XOR all shares ---
/**
 * BIP-32 master fingerprint of a recovered mnemonic (no BIP-39 passphrase),
 * uppercase — the same value printed as "Master Fingerprint" on SafeKeep's
 * Seed XOR and SLIP-39 share cards. Used to confirm a recovery before it is
 * committed to the vault.
 */
async function _recoveryFingerprint(mnemonic) {
    var seed = await window.BtcMath.bip39.mnemonicToSeed(mnemonic, '');
    var root = window.BtcMath.HDKey.fromMasterSeed(seed);
    var fp = (root.fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase();
    if (seed instanceof Uint8Array) seed.fill(0);
    return fp;
}

async function xrr_combine() {
    try {
        var bip39 = window.BtcMath?.bip39;
        var wordlist = window.BtcMath?.wordlist;
        if (!bip39 || !wordlist) throw new Error('BIP-39 library not available.');

        var combinedBytes = null;
        var entropies = [];

        for (var s = 0; s < _xrrShareCount; s++) {
            var words = _xrrBoxes[s] ? _xrrBoxes[s].getWords() : [];
            for (var i = 0; i < _xrrWordCount; i++) {
                if (!words[i]) throw new Error('Share ' + (s + 1) + ', word ' + (i + 1) + ' is empty or not a BIP-39 word.');
            }
            var mnemonic = words.join(' ');
            if (!bip39.validateMnemonic(mnemonic, wordlist)) {
                if (_xrrBoxes[s]) _xrrBoxes[s].markWrong([]);
                throw new Error('Share ' + (s + 1) + ' has a wrong word: its checksum doesn\u2019t match. Check every word against your paper.');
            }
            var entropyBytes = bip39.mnemonicToEntropy(mnemonic, wordlist);
            entropies.push(entropyBytes);
            if (!combinedBytes) {
                combinedBytes = new Uint8Array(entropyBytes);
            } else {
                for (var j = 0; j < combinedBytes.length; j++) {
                    combinedBytes[j] ^= entropyBytes[j];
                }
            }
        }
        _xorCheckShares(entropies, combinedBytes);

        var mergedMnemonic = bip39.entropyToMnemonic(combinedBytes, wordlist);

        // Validate checksum of the result
        if (!bip39.validateMnemonic(mergedMnemonic, wordlist)) {
            document.getElementById('xrr-status').textContent = 'XOR result has an invalid checksum. Verify your shares and word order.';
            document.getElementById('xrr-status').className = 'rst-status invalid';
            return;
        }

        _xrrRecoveredMnemonic = mergedMnemonic;
        _xrrCombined = _xrrTyped();

        // Render result grid
        var resultGrid = document.getElementById('xrr-result-grid');
        resultGrid.innerHTML = '';
        mergedMnemonic.split(' ').forEach(function(word, i) {
            var cell = document.createElement('div');
            cell.className = 'xrr-result-cell';
            cell.innerHTML = '<span class="xrr-result-num">' + (i + 1) + '.</span>' +
                             '<span class="xrr-result-word">' + word + '</span>';
            resultGrid.appendChild(cell);
        });

        document.getElementById('xrr-result').style.display = 'block';
        document.getElementById('xrr-action-btns').style.display = 'none';
        // Honest wording: XOR-ing valid shares ALWAYS yields a valid checksum,
        // so this proves nothing about correctness — the fingerprint does.
        try {
            var _xrrFp = await _recoveryFingerprint(mergedMnemonic);
            if (_xrrRecoveredMnemonic !== mergedMnemonic) return;   // a share changed meanwhile
            document.getElementById('xrr-status').textContent = 'Shares combined. Recovered seed fingerprint: ' + _xrrFp +
                ' — confirm it matches the Master Fingerprint printed on your share cards before loading.';
        } catch (_) {
            document.getElementById('xrr-status').textContent = 'Shares combined. Confirm the fingerprint matches your share cards before loading.';
        }
        document.getElementById('xrr-status').className = 'rst-status valid';

    } catch (e) {
        showStatus('XOR combine failed: ' + e.message, 'error');
    }
}

// --- Load recovered seed into vault ---
async function xrr_loadIntoVault() {
    if (!_xrrRecoveredMnemonic) return;
    clearStatus();

    try {
        // ── Fingerprint confirmation BEFORE committing ──
        // XOR of ANY set of valid shares is itself a valid seed phrase, so a
        // wrong or missing share cannot be detected by checksum. Compare with
        // the Master Fingerprint printed on the XOR share cards.
        var recFp = await _recoveryFingerprint(_xrrRecoveredMnemonic);
        if (!confirm('Recovered seed fingerprint: ' + recFp + '\n\n' +
                     'Does this match the "Master Fingerprint" printed on your Seed XOR share cards?\n\n' +
                     'If it does NOT match, a share is wrong, missing, or mistyped. Press Cancel and check your shares.')) {
            showStatus('Not loaded — fingerprint ' + recFp + ' was not confirmed. Check your shares and try again.', 'error');
            return;
        }

        // CIRCUIT BREAKER: ephemeral boot MUST NEVER call SafeKeepOS.
        var result = _isEphemeralBoot()
            ? await _ephemeralCommitSeed(_xrrRecoveredMnemonic)
            : await window.SafeKeepOS.restoreMasterSeed(_xrrRecoveredMnemonic);
        _showDiskVerification(result.diskVerified);

        if (result.diskVerified === false) {
            if (_SKB_DEV_MODE) {
                console.warn('DEV MODE: Simulated successful vault write (xrr_loadIntoVault)');
            } else {
                showStatus('Seed restored to RAM but disk write FAILED. Do not proceed until resolved.', 'error');
                return;
            }
        }

        showStatus('Master seed restored via XOR. Fingerprint: <strong>' + (result.fingerprint || '').toUpperCase() + '</strong>', 'success');
        _xrrClearResult();
        _xrrBoxes.forEach(function(b) { b.destroy(); });
        _xrrBoxes = [];
        transitionToDashboard(result);
    } catch (err) {
        showStatus('Restore failed: ' + err.message, 'error');
    }
}


