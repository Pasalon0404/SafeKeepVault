// ---- Tool 4: Output Descriptor (desc_*) — REBUILT with Multi-Sig ----

var desc_state = {
    mode: 'single',      // 'single' or 'multi'
    scriptType: '84',
    inputLength: 12,
    loadedSeed: null,
    currentDescriptor: '',
    msM: 2,              // multisig threshold
    msN: 3,              // multisig total keys
    msAddrType: '84'     // multisig address type: '84' (Native), '49' (Nested), '44' (Legacy)
};
var _descSeedQrScanner = null;
var _descSelectedAC = -1;         // Currently highlighted autocomplete index
var _descCosignerScanners = {};   // keyed by cosigner index
var _descCosignerXpubs = {};      // preserved xpub values keyed by cosigner index

// =============================================
// MODE TOGGLE: Single vs Multi
// =============================================
function desc_setMode(mode, keepOutput) {
    // Save co-signer xpubs before switching away from multi
    if (desc_state.mode === 'multi' && mode !== 'multi') {
        desc_saveCosignerXpubs();
    }
    desc_state.mode = mode;
    document.getElementById('desc-mode-single').className = 'tool-tab-btn' + (mode === 'single' ? ' active' : '');
    document.getElementById('desc-mode-multi').className = 'tool-tab-btn' + (mode === 'multi' ? ' active' : '');
    document.getElementById('desc-mode-verify').className = 'tool-tab-btn' + (mode === 'verify' ? ' active' : '');
    var savedTab = document.getElementById('desc-mode-saved');
    if (savedTab) savedTab.className = 'tool-tab-btn' + (mode === 'saved' ? ' active' : '');
    document.getElementById('desc-single-section').style.display = mode === 'single' ? 'block' : 'none';
    document.getElementById('desc-multi-section').style.display = mode === 'multi' ? 'block' : 'none';
    document.getElementById('desc-verify-section').style.display = mode === 'verify' ? 'block' : 'none';
    var savedCard = document.getElementById('desc-saved-wallets');
    if (savedCard) savedCard.style.display = mode === 'saved' ? 'block' : 'none';
    if (!keepOutput) document.getElementById('desc-output').style.display = 'none';
    document.getElementById('desc-generate-btn').style.display = (mode === 'verify' || mode === 'saved') ? 'none' : '';
    if (mode === 'multi') {
        desc_updateMultisigUI();
    }
    if (mode === 'verify') {
        document.getElementById('desc-verify-result').style.display = 'none';
    }
}

// =============================================
// Script type selector (single-sig only)
// =============================================
function desc_setScript(bip) {
    desc_state.scriptType = bip;
    ['84', '86', '49', '44', '352'].forEach(function(b) {
        var el = document.getElementById('desc-st-' + b);
        if (!el) return;
        el.style.background = b === bip ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
        el.style.color = b === bip ? 'black' : '';
        el.style.fontWeight = b === bip ? '600' : '';
    });
    // For Silent Payment the displayed account path is m/352'/0'/0' (scan and
    // spend keys derive at .../1'/0 and .../0'/0); the generic form below
    // produces exactly that.
    var pathEl = document.getElementById('desc-deriv-path');
    if (pathEl) pathEl.textContent = "m/" + bip + "'/0'/0'";
}

// =============================================
// Read-only seed grid (same CSS as BIP-85 / XOR)
// =============================================
function desc_showSeedGrid(mnemonic, source) {
    desc_state.loadedSeed = mnemonic;
    var words = mnemonic.trim().split(/\s+/);
    var grid = document.getElementById('desc-seed-grid');
    grid.innerHTML = '';
    words.forEach(function(word, i) {
        var cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                         '<div class="bip85-out-word">' + word + '</div>';
        grid.appendChild(cell);
    });
    document.getElementById('desc-seed-display').style.display = 'block';
    document.getElementById('desc-seed-input-area').style.display = 'none';
    document.getElementById('desc-seed-empty').style.display = 'none';
    document.getElementById('desc-seed-source').textContent = source || '';
    // Refresh the seed accordion's collapsed summary (last word + FP).
    if (typeof seedAccordionRefreshSummaryFromMnemonic === 'function') {
        seedAccordionRefreshSummaryFromMnemonic('desc-seed-accordion', mnemonic);
    }
}

function desc_clearSeed() {
    desc_state.loadedSeed = null;
    document.getElementById('desc-seed-display').style.display = 'none';
    document.getElementById('desc-seed-empty').style.display = 'none';
    document.getElementById('desc-seed-input-area').style.display = 'block';
    document.getElementById('desc-seed-source').textContent = '';
    document.getElementById('desc-output').style.display = 'none';
    // Reset accordion summary so it doesn't briefly show stale data.
    if (typeof seedAccordionRefreshSummary === 'function') {
        document.getElementById('desc-seed-grid').innerHTML = '';
        seedAccordionRefreshSummary('desc-seed-accordion', '--------');
    }
    desc_buildInputGrid(desc_state.inputLength);
}

function desc_restoreSeed() {
    var seed = window.SeedSession?.get()?.mnemonic;
    if (seed) {
        desc_showSeedGrid(seed, 'Loaded from session');
    } else {
        showStatus('No session seed available to restore.', 'error');
    }
}

function desc_setInputLength(len) {
    desc_state.inputLength = len;
    document.getElementById('desc-input-12').style.background = len === 12 ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
    document.getElementById('desc-input-12').style.color = len === 12 ? 'black' : '';
    document.getElementById('desc-input-12').style.fontWeight = len === 12 ? '600' : '';
    document.getElementById('desc-input-24').style.background = len === 24 ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
    document.getElementById('desc-input-24').style.color = len === 24 ? 'black' : '';
    document.getElementById('desc-input-24').style.fontWeight = len === 24 ? '600' : '';
    desc_buildInputGrid(len);
}

// =============================================
// Manual input grid with BIP-39 autocomplete
// =============================================
function desc_buildInputGrid(count) {
    var grid = document.getElementById('desc-input-grid');
    grid.innerHTML = '';
    for (var i = 0; i < count; i++) {
        var cell = document.createElement('div');
        cell.className = 'rst-cell';
        cell.innerHTML =
            '<span class="rst-cell-num">' + (i + 1) + '</span>' +
            '<input type="text" id="desc-in-word-' + i + '" data-idx="' + i + '" data-prefix="desc-in" ' +
            'spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="word ' + (i + 1) + '">' +
            '<div class="rst-autocomplete" id="desc-in-ac-' + i + '"></div>';
        grid.appendChild(cell);
    }
    grid.querySelectorAll('input').forEach(function(input) {
        input.addEventListener('input', desc_onInput);
        input.addEventListener('keydown', desc_onKeydown);
        input.addEventListener('paste', desc_onPaste);
        input.addEventListener('blur', function() {
            var idx = parseInt(input.dataset.idx);
            setTimeout(function() { desc_hideAC(idx); }, 150);
        });
    });
    var first = document.getElementById('desc-in-word-0');
    if (first) setTimeout(function() { first.focus(); }, 50);
}

function desc_getWordlist() { return window.BtcMath?.wordlist || []; }

function desc_onInput(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var val = input.value.trim().toLowerCase();
    input.classList.remove('valid', 'invalid');
    if (!val) { desc_hideAC(idx); return; }
    var wl = desc_getWordlist();
    if (!wl.length) return;
    var matches = wl.filter(function(w) { return w.startsWith(val); });
    if (matches.length === 1 && matches[0] === val) {
        // Exact match — mark valid, close dropdown
        input.classList.add('valid'); desc_hideAC(idx);
    } else if (matches.length > 0 && matches.length <= 8) {
        desc_showAC(idx, matches, val);
    } else {
        desc_hideAC(idx);
        if (val.length >= 2 && matches.length === 0) input.classList.add('invalid');
    }
    // NOTE: validation intentionally NOT called here.
    // Checksum validation is deferred to blur, Tab, Enter, and Space
    // to eliminate per-keystroke lag on slower hardware.
}

function desc_onKeydown(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var acEl = document.getElementById('desc-in-ac-' + idx);
    var items = acEl ? acEl.querySelectorAll('.rst-autocomplete-item') : [];

    // ── Tab / Enter: autocomplete + advance ──
    // Shift+Tab is explicitly excluded — it falls through to the browser's
    // native reverse-tab so users can step backwards through seed inputs.
    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        if (acEl && acEl.style.display === 'block' && items.length > 0) {
            // Pick the highlighted item (or first if none highlighted)
            var selIdx = Math.max(0, _descSelectedAC);
            var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
            if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); desc_hideAC(idx); }
        } else {
            // No dropdown visible — try single-match autocomplete
            var val = input.value.trim().toLowerCase();
            if (val) {
                var matches = desc_getWordlist().filter(function(w) { return w.startsWith(val); });
                if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        var next = document.getElementById('desc-in-word-' + (idx + 1));
        if (next) next.focus();
        _descSelectedAC = -1;
        return;
    }

    // ── Space: accept first match if available, then advance ──
    if (e.key === ' ') {
        e.preventDefault();
        var val = input.value.trim().toLowerCase();
        if (val) {
            var wl = desc_getWordlist();
            var matches = wl.filter(function(w) { return w.startsWith(val); });
            if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            else if (acEl && acEl.style.display === 'block' && items.length > 0) {
                var selIdx = Math.max(0, _descSelectedAC);
                var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
                if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        desc_hideAC(idx);
        var next = document.getElementById('desc-in-word-' + (idx + 1));
        if (next) next.focus();
        _descSelectedAC = -1;
        return;
    }

    // ── Arrow keys: navigate dropdown ──
    if (e.key === 'ArrowDown' && acEl && acEl.style.display === 'block') { e.preventDefault(); _descSelectedAC = Math.min(_descSelectedAC + 1, items.length - 1); desc_highlightAC(items); return; }
    if (e.key === 'ArrowUp' && acEl && acEl.style.display === 'block') { e.preventDefault(); _descSelectedAC = Math.max(_descSelectedAC - 1, 0); desc_highlightAC(items); return; }
    if (e.key === 'Escape') { desc_hideAC(idx); _descSelectedAC = -1; }
}

function desc_onPaste(e) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text');
    var words = text.trim().split(/\s+/).filter(function(w) { return w; });
    if (words.length >= 12) {
        var len = words.length >= 24 ? 24 : 12;
        if (len !== desc_state.inputLength) desc_setInputLength(len);
        setTimeout(function() {
            var wl = window.BtcMath?.wordlist || [];
            for (var i = 0; i < Math.min(words.length, len); i++) {
                var el = document.getElementById('desc-in-word-' + i);
                if (el) {
                    el.value = words[i].toLowerCase();
                    el.classList.remove('valid', 'invalid');
                    el.classList.add(wl.includes(words[i].toLowerCase()) ? 'valid' : 'invalid');
                }
            }
        }, 20);
    }
}

function desc_showAC(idx, matches, partial) {
    var acEl = document.getElementById('desc-in-ac-' + idx);
    if (!acEl) return;
    acEl.innerHTML = ''; _descSelectedAC = 0;
    matches.forEach(function(word, mi) {
        var item = document.createElement('div');
        // First match gets .active — this is the "ghost" word that Tab will accept
        item.className = 'rst-autocomplete-item' + (mi === 0 ? ' active' : '');
        item.dataset.word = word;
        item.innerHTML = '<strong>' + word.slice(0, partial.length) + '</strong>' + word.slice(partial.length);
        item.addEventListener('mousedown', function(e) {
            e.preventDefault();
            var inp = document.getElementById('desc-in-word-' + idx);
            inp.value = word; inp.classList.remove('invalid'); inp.classList.add('valid');
            desc_hideAC(idx);
            var nxt = document.getElementById('desc-in-word-' + (idx + 1));
            if (nxt) nxt.focus();
        });
        acEl.appendChild(item);
    });
    acEl.style.display = 'block';
}
function desc_hideAC(idx) { var a = document.getElementById('desc-in-ac-' + idx); if (a) a.style.display = 'none'; }
function desc_highlightAC(items) { items.forEach(function(item, i) { item.classList.toggle('selected', i === _descSelectedAC); }); }

function desc_confirmManualSeed() {
    var bip39 = window.BtcMath?.bip39;
    var wl = window.BtcMath?.wordlist;
    if (!bip39 || !wl) { showStatus('BIP-39 library not available.', 'error'); return; }
    var words = [];
    for (var i = 0; i < desc_state.inputLength; i++) {
        var el = document.getElementById('desc-in-word-' + i);
        var val = el ? el.value.trim().toLowerCase() : '';
        if (!val) { showStatus('Word #' + (i + 1) + ' is missing.', 'error'); return; }
        if (!wl.includes(val)) { showStatus('Word #' + (i + 1) + ' is not valid.', 'error'); return; }
        words.push(val);
    }
    var mnemonic = words.join(' ');
    if (!bip39.validateMnemonic(mnemonic, wl)) { showStatus('Invalid seed (bad checksum).', 'error'); return; }
    desc_showSeedGrid(mnemonic, 'Manual entry');
    showStatus('Seed loaded.', 'success');
}

// =============================================
// QR Scanner — Single-sig seed input
// =============================================
async function desc_scanSeedQR() {
    if (!window.jsQR) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('desc-input-qr-area');
    if (_descSeedQrScanner) { _descSeedQrScanner.stop(); _descSeedQrScanner = null; }
    area.style.display = 'block';
    try {
        _descSeedQrScanner = SKScanner.create('desc-input-qr-reader', desc_stopSeedQR);
        await _descSeedQrScanner.start({ fps: 10 }, function(text, binaryData) {
            desc_stopSeedQR();
            var w = sqr_wordsFromScan(text, binaryData);
            if (w && (w.length === 12 || w.length === 24)) {
                desc_showSeedGrid(w.join(' '), 'Scanned from SeedQR');
                showStatus('SeedQR scanned — ' + w.length + ' words.', 'success');
            } else {
                showStatus('QR does not contain a valid SeedQR.', 'error');
            }
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

function desc_stopSeedQR() {
    if (_descSeedQrScanner) { _descSeedQrScanner.stop(); _descSeedQrScanner = null; }
    var area = document.getElementById('desc-input-qr-area');
    if (area) area.style.display = 'none';
}

