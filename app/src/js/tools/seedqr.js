// ---- Tool 5: SeedQR Generator (sqr_*) ----

var sqr_state = {
    currentTab: 'create',
    inputMode: 'session',   // 'session' or 'manual'
    inputLength: 12,
    format: 'compact',          // 'compact' (SeedSigner CompactSeedQR) or 'standard' (numeric SeedQR)
    lastGridSize: null,         // module count of the last generated QR (drives the blank print grid)
    currentEntropyBytes: null,  // Uint8Array — entropy of the last generated SeedQR (verify compares this)
    modules: null,              // rows of booleans (dark = true) of the last SeedQR, for Draw my SeedQR
    fingerprint: null,          // its seed fingerprint (8 hex digits, no passphrase), for Print
    isVaultSeed: false,         // true when it's the seed the open vault holds (Print's notice)
    importScanner: null,
    verifyScanner: null
};

// --- QR format toggle (Compact / Standard) ---
function sqr_setFormat(fmt) {
    sqr_state.format = fmt === 'standard' ? 'standard' : 'compact';
    var isStd = sqr_state.format === 'standard';
    document.getElementById('sqr-fmt-compact').classList.toggle('active', !isStd);
    document.getElementById('sqr-fmt-standard').classList.toggle('active', isStd);
    document.getElementById('sqr-fmt-hint-compact').style.display = isStd ? 'none' : 'block';
    document.getElementById('sqr-fmt-hint-standard').style.display = isStd ? 'block' : 'none';
    // A QR already on screen is in the old format — hide it so the user
    // regenerates before drawing or printing a grid of the wrong size.
    document.getElementById('sqr-output').style.display = 'none';
    sqr_state.lastGridSize = null;
}

// --- Tab switching ---
function sqr_switchTab(tab) {
    sqr_state.currentTab = tab;
    var tabs = document.querySelectorAll('#state-seedqr .tool-tab-btn');
    for (var i = 0; i < tabs.length; i++) {
        if (i < 2) tabs[i].classList.toggle('active', (i === 0 && tab === 'create') || (i === 1 && tab === 'verify'));
    }
    document.getElementById('sqr-tab-create').style.display = tab === 'create' ? 'block' : 'none';
    document.getElementById('sqr-tab-verify').style.display = tab === 'verify' ? 'block' : 'none';

    // If switching to verify with no QR generated, show hint
    if (tab === 'verify') {
        var hasQR = sqr_state.currentEntropyBytes !== null;
        document.getElementById('sqr-verify-no-qr').style.display = hasQR ? 'none' : 'block';
        document.getElementById('sqr-verify-start-btn').style.display = hasQR ? 'block' : 'none';
        document.getElementById('sqr-verify-result').style.display = 'none';
    }
}

// --- Auto-fill from SeedSession (called by showState) ---
function sqr_autoFillMasterSeed() {
    var seed = window.SeedSession ? window.SeedSession.get() : null;
    var mnemonic = seed ? seed.mnemonic : null;
    var grid = document.getElementById('sqr-session-grid');
    if (!grid) return;

    if (!mnemonic) {
        // No session seed — go straight to manual mode
        grid.innerHTML = '';
        sqr_showManualMode();
        return;
    }

    // Populate read-only grid
    var words = mnemonic.trim().split(/\s+/);
    grid.innerHTML = '';
    for (var i = 0; i < words.length; i++) {
        var cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                         '<div class="bip85-out-word">' + words[i] + '</div>';
        grid.appendChild(cell);
    }
    sqr_state.inputMode = 'session';
    sqr_state.inputLength = words.length;
    document.getElementById('sqr-session-section').style.display = 'block';
    document.getElementById('sqr-manual-section').style.display = 'none';

    // Refresh the seed accordion's collapsed summary (last word + FP).
    // SeedSession.fingerprint is sync-available, so prefer it over the
    // async derivation helper for snappier UI.
    if (typeof seedAccordionRefreshSummary === 'function') {
        var sessionFp = (seed && seed.fingerprint) ? seed.fingerprint : '';
        if (sessionFp) {
            seedAccordionRefreshSummary('sqr-session-accordion', sessionFp);
        } else if (typeof seedAccordionRefreshSummaryFromMnemonic === 'function') {
            seedAccordionRefreshSummaryFromMnemonic('sqr-session-accordion', mnemonic);
        }
    }

    // Passphrase pre-fill removed (Task #45) — the SeedQR tool no longer
    // exposes a passphrase input. Encoding a passphrase into a SeedQR is
    // a security mistake; the QR is raw mnemonic entropy only.
}

// --- Switch to manual input ---
function sqr_clearAndEdit() {
    sqr_showManualMode();
    sqr_buildInputGrid(sqr_state.inputLength);
}

function sqr_showManualMode() {
    sqr_state.inputMode = 'manual';
    document.getElementById('sqr-session-section').style.display = 'none';
    document.getElementById('sqr-manual-section').style.display = 'block';
    // Sync length toggle buttons
    document.getElementById('sqr-len-12').classList.toggle('active', sqr_state.inputLength === 12);
    document.getElementById('sqr-len-24').classList.toggle('active', sqr_state.inputLength === 24);
    if (!document.getElementById('sqr-input-grid').children.length) {
        sqr_buildInputGrid(sqr_state.inputLength);
    }
}

// --- Reload session seed ---
function sqr_reloadSession() {
    sqr_autoFillMasterSeed();
}

// --- Length toggle ---
function sqr_setLength(len) {
    sqr_state.inputLength = len;
    document.getElementById('sqr-len-12').classList.toggle('active', len === 12);
    document.getElementById('sqr-len-24').classList.toggle('active', len === 24);
    sqr_buildInputGrid(len);
}

// --- Editable word boxes: the app's standard ones (ShareFlow.createWordBoxes,
// shared/word-boxes.js), the same as Seed XOR, Shamir, Draw Your Own Words
// and the COLDCARD backup: suggestions as you type, Enter or Tab takes one,
// green for a list word and red for none, pasting fills several boxes.
// Box ids stay sqr-in-word-0… ---
var _sqrBoxes = null;
function sqr_buildInputGrid(count) {
    var host = document.getElementById('sqr-input-grid');
    var SF = window.ShareFlow;
    if (_sqrBoxes) { _sqrBoxes.destroy(); _sqrBoxes = null; }
    if (!host || !SF || !SF.createWordBoxes) return;
    _sqrBoxes = SF.createWordBoxes(host, { count: count, wordlist: SF.wordlists.bip39, idPrefix: 'sqr-in' });
    _sqrBoxes.focus();
}

// --- Extract seed from whichever mode is active ---
function sqr_getSeedWords() {
    if (sqr_state.inputMode === 'session') {
        var cells = document.querySelectorAll('#sqr-session-grid .bip85-out-word');
        var words = [];
        for (var i = 0; i < cells.length; i++) {
            var w = cells[i].textContent.trim();
            if (w) words.push(w);
        }
        return words;
    } else {
        var words = [];
        for (var i = 0; i < sqr_state.inputLength; i++) {
            var inp = document.getElementById('sqr-in-word-' + i);
            var w = inp ? inp.value.trim().toLowerCase() : '';
            if (w) words.push(w);
        }
        return words;
    }
}

// --- Compact SeedQR encoding: mnemonic words → raw entropy bytes ---
function sqr_encodeCompact(wordsArray) {
    var bip39 = window.BtcMath ? window.BtcMath.bip39 : null;
    var wl = window.BtcMath ? window.BtcMath.wordlist : null;
    if (!bip39 || !wl) throw new Error('Crypto libraries not available.');
    if (wordsArray.length !== 12 && wordsArray.length !== 24) {
        throw new Error('Expected 12 or 24 words, but found ' + wordsArray.length + '.');
    }
    var mnemonic = wordsArray.join(' ');
    // mnemonicToEntropy returns raw entropy bytes (16 for 12w, 32 for 24w)
    var entropy = bip39.mnemonicToEntropy(mnemonic, wl);
    return new Uint8Array(entropy);
}

// --- Compare two Uint8Arrays for equality ---
function sqr_bytesEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

