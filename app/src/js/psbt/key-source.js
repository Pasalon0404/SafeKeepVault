// ---- Hardware-only signing (temporary session, no seed) ----
// Opened from the welcome screen's "Sign with Hardware Wallet". The normal
// PSBT Signer flow (scan → review → export) is reused; no seed is ever
// loaded. On the review step the Signing Key card lists the transaction's
// keys instead of seed options, "Continue to Hardware Signing" skips seed
// signing, and the export card offers Sign with Trezor / Coldcard, pairing
// a device for this session after the user confirms it is one of the
// transaction's keys.
let _psbtHwMode = false;

function _psbtApplyHwUi() {
    const on = _psbtHwMode;
    const card = document.getElementById('psbt-signing-key-card');
    if (card) {
        Array.from(card.children).forEach(function (el) {
            if (el.id === 'psbt-signing-key-title' || el.id === 'psbt-fp-match-area') return;
            if (on) { el.dataset.hwHidden = '1'; el.style.display = 'none'; }
            else if (el.dataset.hwHidden) { delete el.dataset.hwHidden; el.style.display = ''; }
        });
    }
    const title = document.getElementById('psbt-signing-key-title');
    if (title) title.textContent = on ? 'Signers (hardware wallets)' : 'Signing Key';
    const signBtn = document.getElementById('psbt-sign-btn');
    if (signBtn && !signBtn.disabled) signBtn.textContent = on ? 'Continue to Hardware Signing' : 'Sign Transaction';
    document.querySelectorAll('#state-psbt-signer button[onclick="psbtBackToDashboard()"]').forEach(function (b) {
        b.textContent = on ? 'Back' : 'Done';
    });
    const sub = document.querySelector('#state-psbt-signer .tool-hero-subtitle');
    if (sub) sub.textContent = on ? 'sign with hardware wallets' : 'sign a transaction';
}

let _psbtHwWelcomeText = null;   // welcome heading/subtitle to restore on Back

function openHardwareSigner() {
    try {
        const h = document.querySelector('.welcome-message h2');
        const p = document.querySelector('.welcome-message p');
        _psbtHwWelcomeText = [h ? h.textContent : '', p ? p.textContent : ''];
    } catch (_) { _psbtHwWelcomeText = null; }
    showState('state-psbt-signer');
    _psbtHwMode = true;
    psbtResetToIngest();
    psbtShowStatus('Scan or load the transaction from your wallet (e.g. Sparrow). No seed is loaded: ' +
                   'the signatures will come from your hardware wallets.', 'info');
}

function openPsbtSigner() {
    // Pre-fill vault fingerprint before routing (dashboard is still in DOM)
    const fp = document.getElementById('dash-fingerprint')?.textContent || '--------';
    const pp = window.SafeKeepOS?.getPassphrase() || '';

    showState('state-psbt-signer');
    _psbtHwMode = false;
    psbtResetToIngest();
    _savedWalletsLoading = savedWallets_load();

    document.getElementById('psbt-vault-fp').textContent = fp;
    if (pp) document.getElementById('psbt-passphrase').value = pp;
}

function psbtBackToDashboard() {
    // Paranoid wipe of temporary seed
    _psbtWipeTempSeed();
    _psbtStopQrAnimation();
    psbtReplyClose();
    psbtStopCameraScan();
    psbtStopSeedScan();
    psbtCompareStopScan();

    // Reset all PSBT state
    _psbtLoadedBytes = null;
    _psbtSignedBytes = null;
    _psbtRawTxHex = null;
    _psbtLoadedFilename = '';

    // Clear temp seed textarea
    const ta = document.getElementById('psbt-temp-seed-input');
    if (ta) { ta.value = ''; }
    document.getElementById('psbt-passphrase').value = '';
    psbtShowStatus('', '');

    if (_psbtHwMode) {
        // Hardware-only signing was opened from the welcome screen (no seed,
        // so there is no dashboard): go back there.
        _psbtHwMode = false;
        _psbtApplyHwUi();
        transitionToWelcome();
        try {
            // transitionToWelcome() resets the heading for a normal boot;
            // put the temporary-session wording and the button back.
            const h = document.querySelector('.welcome-message h2');
            const p = document.querySelector('.welcome-message p');
            if (_psbtHwWelcomeText) {
                if (h) h.textContent = _psbtHwWelcomeText[0];
                if (p) p.textContent = _psbtHwWelcomeText[1];
            }
            const hwb = document.getElementById('welcome-hw-btn');
            if (hwb) hwb.style.display = '';
            { const _tzb = document.getElementById('welcome-tz-btn'); if (_tzb && hwb) _tzb.style.display = hwb.style.display; }
            ['welcome-vault-btn', 'welcome-vault-note'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = ''; });
        } catch (_) {}
        return;
    }
    showState('state-dashboard');
}

function psbtSetStep(num) {
    const ids = ['psbt-step-ingest', 'psbt-step-review', 'psbt-step-sign', 'psbt-step-export'];
    ids.forEach((id, i) => {
        const el = document.getElementById(id);
        el.className = 'psbt-step';
        if (i < num - 1) el.classList.add('completed');
        else if (i === num - 1) el.classList.add('active');
    });
}

function psbtShowStatus(msg, type) {
    // Scanning a signed reply: show camera and scan problems next to that camera.
    if (msg && _psbtCameraTarget === 'reply') { _psbtReplyStatus(type, msg); return; }
    // Task #145: paint the same status content onto two surfaces in
    // lockstep — the original top-of-tool banner (#psbt-status) AND
    // the sign-button-adjacent banner (#psbt-sign-status) inside the
    // Review phase. The duplication is intentional: ingest- and
    // export-phase messages keep their familiar top placement, while
    // the Review phase gets a copy near the action button so signing
    // errors land in the user's field of view instead of scrolling
    // them off-screen. The second target is hidden for non-review
    // phases (sits inside #psbt-phase-review), so duplicate writes
    // are invisible and harmless when not needed. No call site changes.
    const targets = [
        document.getElementById('psbt-status'),
        document.getElementById('psbt-sign-status'),
    ];
    if (!msg) {
        for (const el of targets) {
            if (!el) continue;
            el.style.display = 'none';
            el.innerHTML = '';
            el.className = '';
        }
        return;
    }
    for (const el of targets) {
        if (!el) continue;
        el.className = `psbt-alert ${type}`;
        el.innerHTML = msg;
        el.style.display = 'block';
    }
}

function psbtResetToIngest() {
    psbtReplyClose();
    _psbtWipeTempSeed();
    psbtCompareStopScan();
    _psbtCosignMessage = null;
    _psbtTzPpReset();
    if (_psbtCosignConfirm) { const cf = _psbtCosignConfirm; _psbtCosignConfirm = null; cf.resolve(false); }
    var _cosignCard = document.getElementById('psbt-cosign-card');
    if (_cosignCard) { _cosignCard.style.display = 'none'; _cosignCard.textContent = ''; }
    _psbtStopQrAnimation();
    psbtStopSeedScan();
    _psbtLoadedBytes = null;
    _psbtSignedBytes = null;
    _psbtRawTxHex = null;
    _psbtLoadedFilename = '';
    _psbtKeySource = 'vault';
    _psbtLastAuditResult = null;
    _psbtLastTx = null;
    _psbtDietAcknowledged = false;
    _psbtCachedPsbtFps = new Set();
    // Reset the fingerprint-match state so a freshly-ingested PSBT
    // can't inherit a stale "matched" decision from the previous one.
    _psbtFpMatchState = { computed: false, noFpData: false, hasWildcard: false, matches: false };

    // Reset the force-sign override so the user must re-opt-in for
    // every new PSBT rather than silently carrying the override across
    // transactions.
    var forceSignChk = document.getElementById('psbt-force-sign');
    if (forceSignChk) forceSignChk.checked = false;

    // Restore the audit card to its default visible state — the gate
    // will re-evaluate once _psbtCheckFingerprints runs on the next
    // ingest. Without this the card could stay hidden from the prior
    // mismatch and the next PSBT would render into thin air.
    var auditCard = document.getElementById('psbt-audit-card');
    if (auditCard) auditCard.style.display = '';
    var gatedNotice = document.getElementById('psbt-audit-gated-notice');
    if (gatedNotice) gatedNotice.style.display = 'none';

    // Tear down per-destination verification state so the next PSBT
    // starts with a completely clean slate — no stale checks can leak
    // from a previously-reviewed transaction.
    if (typeof _psbtVerifyReset === 'function') _psbtVerifyReset();
    var lockBanner = document.getElementById('psbt-sign-lock-banner');
    if (lockBanner && lockBanner.parentNode) {
        lockBanner.parentNode.removeChild(lockBanner);
    }

    // Reset sign button to default state
    const signBtn = document.getElementById('psbt-sign-btn');
    if (signBtn) {
        signBtn.disabled = false;
        signBtn.textContent = 'Sign Transaction';
        signBtn.style.background = '';
        signBtn.style.borderColor = '';
        signBtn.style.opacity = '';
        signBtn.style.cursor = '';
    }

    document.getElementById('psbt-phase-ingest').style.display = 'block';
    document.getElementById('psbt-phase-review').style.display = 'none';
    document.getElementById('psbt-phase-export').style.display = 'none';

    document.getElementById('psbt-key-vault').classList.add('active');
    document.getElementById('psbt-key-temp').classList.remove('active');
    document.getElementById('psbt-temp-seed-area').style.display = 'none';
    document.getElementById('psbt-vault-info').style.display = 'block';

    const ta = document.getElementById('psbt-temp-seed-input');
    if (ta) ta.value = '';

    // Re-inherit the dashboard's currently-active passphrase and
    // fingerprint rather than blanking these fields. Without this,
    // clicking "Load Different" (or starting any new PSBT ingestion
    // mid-session) silently reverts the signer's local math to the
    // base un-passphrased seed even though the dashboard still shows
    // the passphrased fingerprint as active — _psbtCheckFingerprints
    // would then read an empty psbt-passphrase input
    // and derive a fingerprint that no longer matches the PSBT the
    // user just loaded. Mirrors the population pattern in
    // openPsbtSigner() so both entry points to the ingest phase show
    // identical global state.
    const _globalFp = document.getElementById('dash-fingerprint')?.textContent || '--------';
    const _vaultFpEl = document.getElementById('psbt-vault-fp');
    if (_vaultFpEl) _vaultFpEl.textContent = _globalFp;
    const _globalPp = (window.SafeKeepOS && window.SafeKeepOS.getPassphrase)
        ? (window.SafeKeepOS.getPassphrase() || '')
        : '';
    document.getElementById('psbt-passphrase').value = _globalPp;

    psbtSetStep(1);
    psbtShowStatus('', '');
    _psbtApplyHwUi();
}


// ---- Key Source Toggle ----

function psbtSetKeySource(source) {
    _psbtKeySource = source;
    if (source === 'temp') { const _more = document.getElementById('psbt-key-more'); if (_more) _more.open = true; }
    document.getElementById('psbt-key-vault').classList.toggle('active', source === 'vault');
    document.getElementById('psbt-key-temp').classList.toggle('active', source === 'temp');
    document.getElementById('psbt-vault-info').style.display = source === 'vault' ? 'block' : 'none';
    document.getElementById('psbt-temp-seed-area').style.display = source === 'temp' ? 'block' : 'none';

    // Lazy-init the predictive BIP-39 grid the first time the user
    // opens the Temporary Seed panel. Subsequent toggles keep the
    // entered words so the user can flip back and forth without
    // losing their input.
    if (source === 'temp') {
        var grid = document.getElementById('ptmp-grid');
        if (grid && !grid.children.length) {
            ptmp_buildGrid(_ptmpWordCount || 24);
        }
    }

    // Re-audit with the new key source (triggers same logic as passphrase change)
    psbtOnPassphraseChanged();
}

// ============================================================
// Predictive BIP-39 Seed Grid for the Scribe / PSBT signer
// ============================================================
// Mirrors the vtmp_* grid used by the lock modal so the whole OS
// has a unified seed-entry UX. A hidden <textarea
// id="psbt-temp-seed-input"> acts as the backing store — every
// legacy read/write site (sign path, paranoid wipe, SeedQR
// injection) continues to talk to that element and is kept in
// sync by ptmp_syncBackingStore().
//
// Responsiveness: per-keystroke work is limited to prefix match
// + autocomplete render. Checksum validation is deferred to
// blur / Tab / Enter / Space so rapid typing never blocks on a
// full BIP-39 mnemonic validation.

var _ptmpWordCount = 24;
var _ptmpSelectedAC = -1;
var _ptmpInputTimer = null;  // debounce handle for dictionary search + AC render

function ptmp_setWordCount(n) {
    _ptmpWordCount = n;
    var b12 = document.getElementById('ptmp-btn-12');
    var b24 = document.getElementById('ptmp-btn-24');
    if (b12) b12.classList.toggle('active', n === 12);
    if (b24) b24.classList.toggle('active', n === 24);
    ptmp_buildGrid(n);
}

function ptmp_buildGrid(count) {
    var grid = document.getElementById('ptmp-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (var i = 0; i < count; i++) {
        var cell = document.createElement('div');
        cell.className = 'rst-cell';
        cell.innerHTML =
            '<span class="rst-cell-num">' + (i + 1) + '</span>' +
            '<input type="text" id="ptmp-word-' + i + '" data-idx="' + i + '"' +
            ' spellcheck="false" autocomplete="off" autocapitalize="off"' +
            ' placeholder="word ' + (i + 1) + '">' +
            '<div class="rst-autocomplete" id="ptmp-ac-' + i + '"></div>';
        grid.appendChild(cell);
    }
    grid.querySelectorAll('input').forEach(function(input) {
        input.addEventListener('input', ptmp_onInput);
        input.addEventListener('keydown', ptmp_onKeydown);
        input.addEventListener('paste', ptmp_onPaste);
        input.addEventListener('blur', function() {
            var idx = parseInt(input.dataset.idx);
            setTimeout(function() { ptmp_hideAC(idx); }, 150);
            // Checksum validation only runs on blur — never on keystroke —
            // to keep the typing loop absolutely fluid.
            ptmp_validate();
        });
    });
    var status = document.getElementById('ptmp-status');
    if (status) { status.textContent = ''; status.className = 'rst-status'; }
    ptmp_syncBackingStore();
}

function ptmp_getWordlist() { return window.BtcMath?.wordlist || []; }

function ptmp_onInput(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var val = input.value.trim().toLowerCase();
    // Immediate: clear stale classes so typing never feels sticky
    input.classList.remove('valid', 'invalid');
    if (!val) {
        ptmp_hideAC(idx);
        clearTimeout(_ptmpInputTimer);
        ptmp_syncBackingStore();
        return;
    }
    // Backing store sync is cheap — keep it per-keystroke so the
    // fingerprint hint and cipher preview still react in real time.
    ptmp_syncBackingStore();
    // Debounce the dictionary search + AC dropdown rebuild (200 ms).
    // Same optimization as vtmp_onInput — prevents main-thread jank
    // on slower USB-boot hardware from the 2048-word filter + DOM churn.
    clearTimeout(_ptmpInputTimer);
    _ptmpInputTimer = setTimeout(function() {
        var current = input.value.trim().toLowerCase();
        if (!current) { ptmp_hideAC(idx); return; }
        var wl = ptmp_getWordlist();
        if (!wl.length) return;
        var matches = wl.filter(function(w) { return w.startsWith(current); });
        if (matches.length === 1 && matches[0] === current) {
            input.classList.add('valid');
            ptmp_hideAC(idx);
        } else if (matches.length > 0 && matches.length <= 8) {
            ptmp_showAC(idx, matches, current);
        } else {
            ptmp_hideAC(idx);
            if (current.length >= 2 && matches.length === 0) input.classList.add('invalid');
        }
    }, 200);
    // NOTE: ptmp_validate() intentionally NOT called here.
}

function ptmp_onKeydown(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var acEl = document.getElementById('ptmp-ac-' + idx);
    var items = acEl ? acEl.querySelectorAll('.rst-autocomplete-item') : [];

    // ── Tab / Enter: autocomplete + advance + validate ──
    // Shift+Tab is explicitly excluded — it falls through to the browser's
    // native reverse-tab so users can step backwards through seed inputs.
    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        if (acEl && acEl.style.display === 'block' && items.length > 0) {
            var selIdx = Math.max(0, _ptmpSelectedAC);
            var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
            if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); ptmp_hideAC(idx); }
        } else {
            var val = input.value.trim().toLowerCase();
            if (val) {
                var matches = ptmp_getWordlist().filter(function(w) { return w.startsWith(val); });
                if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        var next = document.getElementById('ptmp-word-' + (idx + 1));
        if (next) next.focus();
        _ptmpSelectedAC = -1;
        ptmp_syncBackingStore();
        ptmp_validate();
        return;
    }

    // ── Space: accept first match if available, advance ──
    if (e.key === ' ') {
        e.preventDefault();
        var val2 = input.value.trim().toLowerCase();
        if (val2) {
            var wl = ptmp_getWordlist();
            var matches2 = wl.filter(function(w) { return w.startsWith(val2); });
            if (matches2.length === 1) { input.value = matches2[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            else if (acEl && acEl.style.display === 'block' && items.length > 0) {
                var sel2 = Math.max(0, _ptmpSelectedAC);
                var pick2 = items[sel2] && items[sel2].dataset ? items[sel2].dataset.word : null;
                if (pick2) { input.value = pick2; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        ptmp_hideAC(idx);
        var next2 = document.getElementById('ptmp-word-' + (idx + 1));
        if (next2) next2.focus();
        _ptmpSelectedAC = -1;
        ptmp_syncBackingStore();
        ptmp_validate();
        return;
    }

    // ── Arrow keys: navigate dropdown ──
    if (e.key === 'ArrowDown' && acEl && acEl.style.display === 'block') { e.preventDefault(); _ptmpSelectedAC = Math.min(_ptmpSelectedAC + 1, items.length - 1); ptmp_highlightAC(items); return; }
    if (e.key === 'ArrowUp' && acEl && acEl.style.display === 'block') { e.preventDefault(); _ptmpSelectedAC = Math.max(_ptmpSelectedAC - 1, 0); ptmp_highlightAC(items); return; }
    if (e.key === 'Escape') { ptmp_hideAC(idx); _ptmpSelectedAC = -1; }
}

function ptmp_onPaste(e) {
    var pasted = (e.clipboardData || window.clipboardData).getData('text').trim();
    var words = pasted.split(/\s+/).filter(function(w) { return w; });
    if (words.length >= 12) {
        e.preventDefault();
        if (words.length === 12 && _ptmpWordCount !== 12) ptmp_setWordCount(12);
        else if (words.length >= 24 && _ptmpWordCount !== 24) ptmp_setWordCount(24);
        setTimeout(function() {
            ptmp_populateFromWords(words);
            ptmp_validate();
        }, 50);
    }
}

function ptmp_showAC(idx, matches, partial) {
    var acEl = document.getElementById('ptmp-ac-' + idx);
    if (!acEl) return;
    acEl.innerHTML = ''; _ptmpSelectedAC = 0;
    matches.forEach(function(word, mi) {
        var item = document.createElement('div');
        item.className = 'rst-autocomplete-item' + (mi === 0 ? ' active' : '');
        item.dataset.word = word;
        item.innerHTML = '<strong>' + word.slice(0, partial.length) + '</strong>' + word.slice(partial.length);
        item.addEventListener('mousedown', function(e) {
            e.preventDefault();
            var inp = document.getElementById('ptmp-word-' + idx);
            inp.value = word; inp.classList.remove('invalid'); inp.classList.add('valid');
            ptmp_hideAC(idx);
            var nxt = document.getElementById('ptmp-word-' + (idx + 1));
            if (nxt) nxt.focus();
            ptmp_syncBackingStore();
            ptmp_validate();
        });
        acEl.appendChild(item);
    });
    acEl.style.display = 'block';
}
function ptmp_hideAC(idx) { var a = document.getElementById('ptmp-ac-' + idx); if (a) a.style.display = 'none'; }
function ptmp_highlightAC(items) { items.forEach(function(item, i) { item.classList.toggle('selected', i === _ptmpSelectedAC); }); }

/**
 * Populate grid inputs from an array of words. Used by both the
 * paste handler and the SeedQR camera flow. Auto-switches word
 * count to match the input length (12 or 24).
 */
function ptmp_populateFromWords(words) {
    if (!Array.isArray(words) || !words.length) return;
    if (words.length === 12 && _ptmpWordCount !== 12) ptmp_setWordCount(12);
    else if (words.length >= 24 && _ptmpWordCount !== 24) ptmp_setWordCount(24);
    var wl = ptmp_getWordlist();
    var count = Math.min(words.length, _ptmpWordCount);
    for (var i = 0; i < count; i++) {
        var el = document.getElementById('ptmp-word-' + i);
        if (!el) continue;
        el.value = words[i].toLowerCase();
        el.classList.remove('valid', 'invalid');
        el.classList.add(wl.includes(words[i].toLowerCase()) ? 'valid' : 'invalid');
    }
    ptmp_syncBackingStore();
}

/**
 * Clear every cell and the backing textarea. Called by the
 * paranoid wipe, by psbtResetToIngest, and by the sign-time
 * memory scrub after a successful signature.
 */
function ptmp_clearAll() {
    var grid = document.getElementById('ptmp-grid');
    if (grid) {
        // If the grid has already been built, clear inputs in place
        // instead of rebuilding so the user's word-count choice is
        // preserved when they re-enter the Temporary Seed panel.
        var inputs = grid.querySelectorAll('input');
        if (inputs.length) {
            inputs.forEach(function(inp) {
                // Overwrite with spaces before clearing — same paranoid
                // pattern the old textarea wipe used.
                if (inp.value) inp.value = ' '.repeat(inp.value.length);
                inp.value = '';
                inp.classList.remove('valid', 'invalid');
            });
        }
    }
    var status = document.getElementById('ptmp-status');
    if (status) { status.textContent = ''; status.className = 'rst-status'; }
    _ptmpSelectedAC = -1;
    ptmp_syncBackingStore();
}

/**
 * Mirror the current grid contents into the hidden
 * psbt-temp-seed-input textarea. This is the bridge that lets
 * every legacy sign-time reader and the paranoid-wipe code keep
 * talking to a single source of truth.
 */
function ptmp_syncBackingStore() {
    var ta = document.getElementById('psbt-temp-seed-input');
    if (!ta) return;
    var words = [];
    for (var i = 0; i < _ptmpWordCount; i++) {
        var el = document.getElementById('ptmp-word-' + i);
        if (!el) continue;
        var v = el.value.trim().toLowerCase();
        if (v) words.push(v);
    }
    var before = ta.value;
    ta.value = words.join(' ');
    // Another whole seed: check the transaction's outputs again with it, so
    // its change is recognized and nothing rests on the seed before it.
    if (ta.value !== before && _psbtLoadedBytes && words.length === _ptmpWordCount) {
        try {
            if (window.BtcMath.bip39.validateMnemonic(ta.value, ptmp_getWordlist())) psbtOnPassphraseChanged();
        } catch (_) {}
    }
    // Kick the live fingerprint indicator if one exists — lets the
    // user see the computed fingerprint update as they type without
    // waiting for a full checksum validation.
    if (typeof _psbtRenderFingerprintMatch === 'function') {
        try { _psbtRenderFingerprintMatch(); } catch (_) {}
    }
}

/**
 * Full mnemonic validation — only runs on blur / Tab / Enter /
 * Space, never per-keystroke. Surfaces a cheap progress counter
 * while words are still being entered, then runs the full BIP-39
 * checksum check once every slot is filled.
 */
function ptmp_validate() {
    var wl = ptmp_getWordlist();
    var allFilled = true, allValid = true, words = [];
    for (var i = 0; i < _ptmpWordCount; i++) {
        var el = document.getElementById('ptmp-word-' + i);
        if (!el) continue;
        var val = el.value.trim().toLowerCase();
        if (!val) allFilled = false;
        else if (!wl.includes(val)) allValid = false;
        words.push(val);
    }
    var st = document.getElementById('ptmp-status');
    if (!st) return;
    if (!allFilled) {
        st.textContent = words.filter(function(w) { return w; }).length + ' / ' + _ptmpWordCount + ' words entered';
        st.className = 'rst-status';
        return;
    }
    if (!allValid) {
        st.textContent = 'One or more words are not valid.';
        st.className = 'rst-status invalid';
        return;
    }
    var bip39 = window.BtcMath?.bip39;
    var mnemonic = words.join(' ');
    if (bip39 && bip39.validateMnemonic(mnemonic, wl)) {
        st.textContent = 'Valid mnemonic.';
        st.className = 'rst-status valid';
    } else {
        st.textContent = 'Invalid checksum.';
        st.className = 'rst-status invalid';
    }
}


