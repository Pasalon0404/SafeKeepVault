// ---- Tool 11: The Armory (arm_*) ----

let _armDebounceTimer = null;
let _armXpubQRVisible = false;
let _armOverrideMnemonic = null;  // When set, Armory uses this instead of session seed
let _armInputLength = 12;         // Manual seed input grid word count
let _armSelectedAC = -1;          // Currently highlighted autocomplete index

function arm_init() {
    const session = window.SeedSession?.get();
    const lockedEl = document.getElementById('arm-locked');
    const contentEl = document.getElementById('arm-content');

    if (!session || !session.mnemonic) {
        lockedEl.style.display = 'block';
        contentEl.style.display = 'none';
        return;
    }

    lockedEl.style.display = 'none';
    contentEl.style.display = 'block';
    var armTitle = document.getElementById('arm-seed-title');
    if (armTitle) armTitle.textContent = sv_activeName() ? 'Seed Vault: ' + sv_activeName() : (_vaultVolatile ? 'Temporary Seed' : 'Master Seed');
    // Task #138: when re-entering the Seed Management tool — whether on
    // first load, after a seed switch, or after a tool-grid round-trip —
    // force the QR widget back to a clean closed state. We must reset
    // ALL THREE bindings together (flag, container display, button
    // label) so the toggle's DOM-derived check below cannot land on a
    // stale label from a prior session.
    _armXpubQRVisible = false;
    document.getElementById('arm-xpub-qr').style.display = 'none';
    var _armQrBtnReset = document.getElementById('arm-xpub-qr-btn');
    if (_armQrBtnReset) _armQrBtnReset.textContent = 'Show QR';

    // Populate seed word grid
    const words = session.mnemonic.trim().split(/\s+/);
    const grid = document.getElementById('arm-seed-grid');
    grid.innerHTML = '';
    words.forEach((word, i) => {
        const cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                         '<div class="bip85-out-word">' + word + '</div>';
        grid.appendChild(cell);
    });

    // Populate print-only checksum word (last word of mnemonic)
    const checksumWord = words[words.length - 1];
    const checksumEl = document.getElementById('arm-checksum-word');
    if (checksumEl) checksumEl.textContent = checksumWord;

    // Populate fingerprint
    const fp = session.fingerprint || window.SafeKeepOS?.getFingerprint() || '--------';
    document.getElementById('arm-fingerprint').textContent = fp;

    // Sync the seed-accordion's collapsed summary row so it reflects
    // the freshly-rendered grid. The helper extracts the last word
    // from the grid we just populated (it reads the trailing
    // .bip85-out-word cell), and stamps the same fingerprint we just
    // wrote into #arm-fingerprint into the accordion's FP slot.
    // Safe to call even if the accordion DOM isn't present on every
    // tool — the helper short-circuits on missing wrapper id.
    if (typeof seedAccordionRefreshSummary === 'function') {
        seedAccordionRefreshSummary('arm-seed-accordion', fp);
    }

    // Load existing passphrase from session if any
    const pp = window.SeedSession?.getPassphrase?.() || window.SafeKeepOS?.getPassphrase?.() || '';
    document.getElementById('arm-passphrase').value = pp;
    // The session's passphrase was confirmed when it was set, so it
    // needs no second typing here (same rule as a Library pick).
    if (pp) _ppFromLibrary['arm-passphrase'] = pp;
    else delete _ppFromLibrary['arm-passphrase'];
    document.getElementById('arm-passphrase-confirm').value = '';
    desc_onPassphraseInput('arm-passphrase');

    // Make sure the Wallet Type / Key Format gate reflects the current
    // dropdown values before the first derivation runs. The dropdowns
    // are static HTML defaults today (single + slip132), but treating
    // init as just another config-change event keeps this resilient if
    // we ever persist the selection across tool re-entries.
    arm_enforceCompatibility();

    // Derive wallet
    arm_deriveWallet();
}

function arm_onConfigChange() {
    // A new format or wallet: the last "Send with the Courier" offer was for the old file.
    try { arm_dismissCourierOffer(); } catch (_) {}
    // Cross-field gate runs synchronously — has to fire BEFORE the
    // debounced derive so the user never sees a flash of the invalid
    // combo (Multi-Sig + Electrum Watch-Only JSON, which our Electrum
    // builder can't produce). Also handles auto-correction so the
    // dropdowns can never linger in a state we then refuse to export.
    arm_enforceCompatibility();
    // Debounce rapid changes (typing passphrase)
    clearTimeout(_armDebounceTimer);
    _armDebounceTimer = setTimeout(arm_deriveWallet, 200);
}

// Cross-field validator for the Address Type × Wallet Type × Key
// Format dropdowns. Two rules govern the legal combinations:
//
//   1. SPECTER COMPATIBILITY (allowed): the previous version of this
//      validator blocked the Multi-Sig × BIP-32 Watch-Only JSON
//      (`electrum_json`) combination, on the grounds that Electrum's
//      JSON keystore shape has only one root_fingerprint slot. That
//      block has been removed because Specter wallet's import flow
//      requires exactly that combination — Specter can ingest a
//      multi-sig setup expressed as a series of single-key BIP-32
//      Watch-Only JSON exports, one per cosigner. If the downstream
//      export logic ever needs to differentiate the multi-sig case
//      from the single-sig case for `electrum_json`, that's an
//      export-layer concern, not a UI-validation concern.
//
//   2. TAPROOT MULTISIG GUARD (blocked): Taproot multi-signature
//      (p2tr-multi, MuSig2/FROST etc.) is not yet formally
//      standardized across wallet ecosystems. Allowing the UI to
//      build a Taproot × Multi-Sig configuration would let users
//      generate keys / descriptors that no other wallet can verify,
//      which is exactly the kind of foot-gun this tool exists to
//      prevent. So whenever Address Type = BIP-86 (Taproot), we
//      force Wallet Type back to Single-Sig and disable the
//      Multi-Sig option in the dropdown.
//
// Idempotent: safe to call repeatedly. Designed for both per-change
// invocation (arm_onConfigChange) and one-shot init (arm_init), so
// the initial dropdown state is always consistent.
function arm_enforceCompatibility() {
    const dvSel = document.getElementById('arm-derivation');
    const wtSel = document.getElementById('arm-wallet-type');
    const kfSel = document.getElementById('arm-key-format');
    if (!dvSel || !wtSel || !kfSel) return;

    // Step 1 — auto-correction for the Taproot × Multi-Sig conflict.
    // If the user just flipped Address Type to Taproot while Wallet
    // Type was still on Multi-Sig, coerce Wallet Type back to
    // Single-Sig BEFORE we apply the `disabled` bit on the option.
    // Order matters: setting `disabled = true` on a currently-selected
    // <option> leaves the <select> showing that option as the value
    // even though it's nominally unselectable, so we must clear the
    // selection first.
    if (dvSel.value === '86' && wtSel.value === 'multi') {
        wtSel.value = 'single';
    }

    // Step 2 — paint the disabled bits.
    //
    // Multi-Sig option: disabled iff Address Type is Taproot (BIP-86).
    // For every other Address Type (BIP-84 / BIP-49 / BIP-44) the
    // Multi-Sig option is freely selectable.
    //
    // BIP-32 Watch-Only JSON option: NEVER disabled by this validator.
    // The Specter workflow needs `multi × electrum_json` to be a
    // legal combination, so we explicitly clear any prior `disabled`
    // attribute that earlier validator versions may have set on a
    // cached DOM. (Setting to `false` is a no-op on a fresh DOM but
    // a real side-effect on a hot-reloaded one — useful during dev.)
    const multiOpt = wtSel.querySelector('option[value="multi"]');
    if (multiOpt) multiOpt.disabled = (dvSel.value === '86');

    const electrumOpt = kfSel.querySelector('option[value="electrum_json"]');
    if (electrumOpt) electrumOpt.disabled = false;
}

function arm_onPassphraseInput() {
    desc_onPassphraseInput('arm-passphrase');
    arm_onConfigChange();
}

// The passphrase to derive with. Throws while a typed passphrase has
// not been typed a second time, so no export uses an unchecked one.
function _armPassphrase() {
    if (!_descPassphraseConfirmed('arm-passphrase')) {
        throw new Error('Type the passphrase a second time to confirm it.');
    }
    return document.getElementById('arm-passphrase').value || '';
}

function arm_clearPassphrase() {
    document.getElementById('arm-passphrase').value = '';
    arm_onPassphraseInput();
}

function arm_clearSeed() {
    _armOverrideMnemonic = null;
    document.getElementById('arm-seed-grid').innerHTML = '';
    // Hide the whole accordion (not just the inner grid) when the seed
    // is cleared, so the user doesn't see an empty-but-styled wrapper
    // floating above the manual-input area. The wrapper-level hide is
    // the right level of granularity now that the grid is one slot
    // inside a structured component.
    var armSeedAcc = document.getElementById('arm-seed-accordion');
    if (armSeedAcc) armSeedAcc.style.display = 'none';
    document.getElementById('arm-seed-input-area').style.display = 'block';
    document.getElementById('arm-fingerprint').textContent = '--------';
    document.getElementById('arm-checksum-word').textContent = '---';
    document.getElementById('arm-xpub').textContent = 'No seed loaded';
    document.getElementById('arm-path').textContent = '---';
    document.getElementById('arm-addr-body').innerHTML = '';
    // Reset the accordion's collapsed summary back to placeholders so
    // it doesn't briefly flash the previous seed's last word + FP if
    // the user re-loads a different seed.
    if (typeof seedAccordionRefreshSummary === 'function') {
        seedAccordionRefreshSummary('arm-seed-accordion', '--------');
    }
    arm_buildInputGrid(_armInputLength);
}

function arm_restoreSeed() {
    _armOverrideMnemonic = null;
    document.getElementById('arm-seed-input-area').style.display = 'none';
    // Restore the accordion wrapper, not just the inner grid (see the
    // arm_clearSeed comment for why we toggle at the wrapper level).
    // The accordion's own collapsed/expanded state is preserved across
    // hide/show via the data-collapsed attribute — restoring display
    // just makes the wrapper visible again, it doesn't force-expand.
    var armSeedAccR = document.getElementById('arm-seed-accordion');
    if (armSeedAccR) armSeedAccR.style.display = '';
    // Re-run full init to repopulate from session
    arm_init();
}

function arm_setInputLength(len) {
    _armInputLength = len;
    var el12 = document.getElementById('arm-input-12');
    var el24 = document.getElementById('arm-input-24');
    el12.style.background = len === 12 ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
    el12.style.color = len === 12 ? 'black' : '';
    el12.style.fontWeight = len === 12 ? '600' : '';
    el24.style.background = len === 24 ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
    el24.style.color = len === 24 ? 'black' : '';
    el24.style.fontWeight = len === 24 ? '600' : '';
    arm_buildInputGrid(len);
}

function arm_buildInputGrid(count) {
    var grid = document.getElementById('arm-input-grid');
    grid.innerHTML = '';
    for (var i = 0; i < count; i++) {
        var cell = document.createElement('div');
        cell.className = 'rst-cell';
        cell.innerHTML =
            '<span class="rst-cell-num">' + (i + 1) + '</span>' +
            '<input type="text" id="arm-in-word-' + i + '" data-idx="' + i + '" ' +
            'spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="' + (i + 1) + '">' +
            '<div class="rst-autocomplete" id="arm-in-ac-' + i + '"></div>';
        grid.appendChild(cell);
    }
    grid.querySelectorAll('input').forEach(function(input) {
        input.addEventListener('input', arm_onWordInput);
        input.addEventListener('keydown', arm_onWordKeydown);
        input.addEventListener('paste', arm_onWordPaste);
        input.addEventListener('blur', function() {
            var idx = parseInt(input.dataset.idx);
            setTimeout(function() { arm_hideAC(idx); }, 150);
        });
    });
    var first = document.getElementById('arm-in-word-0');
    if (first) setTimeout(function() { first.focus(); }, 50);
}

function arm_getWordlist() { return window.BtcMath?.wordlist || []; }

function arm_onWordInput(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var val = input.value.trim().toLowerCase();
    input.classList.remove('valid', 'invalid');
    if (!val) { arm_hideAC(idx); return; }
    var wl = arm_getWordlist();
    if (!wl.length) return;
    var matches = wl.filter(function(w) { return w.startsWith(val); });
    if (matches.length === 1 && matches[0] === val) {
        // Exact match — mark valid, close dropdown
        input.classList.add('valid'); arm_hideAC(idx);
    } else if (matches.length > 0 && matches.length <= 8) {
        arm_showAC(idx, matches, val);
    } else {
        arm_hideAC(idx);
        if (val.length >= 2 && matches.length === 0) input.classList.add('invalid');
    }
    // NOTE: validation intentionally NOT called here.
    // Checksum validation is deferred to blur, Tab, Enter, and Space
    // to eliminate per-keystroke lag on slower hardware.
}

function arm_onWordKeydown(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var acEl = document.getElementById('arm-in-ac-' + idx);
    var items = acEl ? acEl.querySelectorAll('.rst-autocomplete-item') : [];

    // ── Tab / Enter: autocomplete + advance ──
    // Shift+Tab is explicitly excluded — it falls through to the browser's
    // native reverse-tab so users can step backwards through seed inputs.
    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        if (acEl && acEl.style.display === 'block' && items.length > 0) {
            // Pick the highlighted item (or first if none highlighted)
            var selIdx = Math.max(0, _armSelectedAC);
            var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
            if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); arm_hideAC(idx); }
        } else {
            // No dropdown visible — try single-match autocomplete
            var val = input.value.trim().toLowerCase();
            if (val) {
                var matches = arm_getWordlist().filter(function(w) { return w.startsWith(val); });
                if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        var next = document.getElementById('arm-in-word-' + (idx + 1));
        if (next) next.focus();
        _armSelectedAC = -1;
        return;
    }

    // ── Space: accept first match if available, then advance ──
    if (e.key === ' ') {
        e.preventDefault();
        var val = input.value.trim().toLowerCase();
        if (val) {
            var wl = arm_getWordlist();
            var matches = wl.filter(function(w) { return w.startsWith(val); });
            if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            else if (acEl && acEl.style.display === 'block' && items.length > 0) {
                var selIdx = Math.max(0, _armSelectedAC);
                var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
                if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        arm_hideAC(idx);
        var next = document.getElementById('arm-in-word-' + (idx + 1));
        if (next) next.focus();
        _armSelectedAC = -1;
        return;
    }

    // ── Arrow keys: navigate dropdown ──
    if (e.key === 'ArrowDown' && acEl && acEl.style.display === 'block') { e.preventDefault(); _armSelectedAC = Math.min(_armSelectedAC + 1, items.length - 1); arm_highlightAC(items); return; }
    if (e.key === 'ArrowUp' && acEl && acEl.style.display === 'block') { e.preventDefault(); _armSelectedAC = Math.max(_armSelectedAC - 1, 0); arm_highlightAC(items); return; }
    if (e.key === 'Escape') { arm_hideAC(idx); _armSelectedAC = -1; }
}

function arm_onWordPaste(e) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text');
    var words = text.trim().split(/\s+/).filter(function(w) { return w; });
    if (words.length >= 12) {
        var len = words.length >= 24 ? 24 : 12;
        if (len !== _armInputLength) arm_setInputLength(len);
        setTimeout(function() {
            var wl = window.BtcMath?.wordlist || [];
            for (var i = 0; i < Math.min(words.length, len); i++) {
                var el = document.getElementById('arm-in-word-' + i);
                if (el) {
                    el.value = words[i].toLowerCase();
                    el.classList.remove('valid', 'invalid');
                    el.classList.add(wl.includes(words[i].toLowerCase()) ? 'valid' : 'invalid');
                }
            }
        }, 50);
    } else {
        // Fewer than 12 words — just paste into this single box
        e.target.value = text.trim().toLowerCase();
    }
}

function arm_showAC(idx, matches, partial) {
    var acEl = document.getElementById('arm-in-ac-' + idx);
    if (!acEl) return;
    acEl.innerHTML = ''; _armSelectedAC = 0;
    matches.forEach(function(word, mi) {
        var item = document.createElement('div');
        // First match gets .active — this is the "ghost" word that Tab will accept
        item.className = 'rst-autocomplete-item' + (mi === 0 ? ' active' : '');
        item.dataset.word = word;
        item.innerHTML = '<strong>' + word.slice(0, partial.length) + '</strong>' + word.slice(partial.length);
        item.addEventListener('mousedown', function(e) {
            e.preventDefault();
            var inp = document.getElementById('arm-in-word-' + idx);
            inp.value = word; inp.classList.remove('invalid'); inp.classList.add('valid');
            arm_hideAC(idx);
            var nxt = document.getElementById('arm-in-word-' + (idx + 1));
            if (nxt) nxt.focus();
        });
        acEl.appendChild(item);
    });
    acEl.style.display = 'block';
}
function arm_hideAC(idx) { var a = document.getElementById('arm-in-ac-' + idx); if (a) a.style.display = 'none'; }
function arm_highlightAC(items) { items.forEach(function(item, i) { item.classList.toggle('selected', i === _armSelectedAC); }); }

function arm_loadManualSeed() {
    // Collect words from the input grid
    var words = [];
    for (var i = 0; i < _armInputLength; i++) {
        var el = document.getElementById('arm-in-word-' + i);
        var val = el ? el.value.trim().toLowerCase() : '';
        if (!val) {
            showStatus('Word ' + (i + 1) + ' is empty.', 'error');
            if (el) el.focus();
            return;
        }
        words.push(val);
    }
    var raw = words.join(' ');

    // Validate with BIP-39
    var bip39 = window.BtcMath?.bip39;
    var wordlist = window.BtcMath?.wordlist;
    if (bip39 && wordlist && !bip39.validateMnemonic(raw, wordlist)) {
        showStatus('Invalid seed phrase (bad checksum). Check your words.', 'error');
        return;
    }
    // Set override and rebuild the read-only pill grid
    _armOverrideMnemonic = raw;
    document.getElementById('arm-seed-input-area').style.display = 'none';
    var grid = document.getElementById('arm-seed-grid');
    grid.style.display = '';
    grid.innerHTML = '';
    words.forEach(function(word, i) {
        var cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                         '<div class="bip85-out-word">' + word + '</div>';
        grid.appendChild(cell);
    });
    document.getElementById('arm-checksum-word').textContent = words[words.length - 1];
    arm_deriveWallet();
    showStatus('Manual seed loaded. Deriving keys...', 'success');
}

