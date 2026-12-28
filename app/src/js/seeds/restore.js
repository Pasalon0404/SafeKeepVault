// ---- Restore Grid System (rst_*) ----

let _rstWordCount = 24;
let _rstQrScanner = null;
let _rstSelectedAC = -1; // autocomplete selection index

function rst_init() {
    _rstWordCount = 24;
    document.getElementById('rst-btn-12').classList.remove('active');
    document.getElementById('rst-btn-24').classList.add('active');
    rst_buildGrid(24);
}

function rst_setWordCount(count) {
    _rstWordCount = count;
    document.getElementById('rst-btn-12').classList.toggle('active', count === 12);
    document.getElementById('rst-btn-24').classList.toggle('active', count === 24);
    rst_buildGrid(count);
}

function rst_buildGrid(count) {
    const grid = document.getElementById('rst-grid');
    grid.innerHTML = '';
    for (let i = 0; i < count; i++) {
        const cell = document.createElement('div');
        cell.className = 'rst-cell';
        cell.innerHTML = `
            <span class="rst-cell-num">${i + 1}</span>
            <input type="text" id="rst-word-${i}" data-idx="${i}"
                   spellcheck="false" autocomplete="off" autocapitalize="off"
                   placeholder="word ${i + 1}">
            <div class="rst-autocomplete" id="rst-ac-${i}"></div>
        `;
        grid.appendChild(cell);
    }

    // Attach event listeners to all inputs
    grid.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', rst_onInput);
        input.addEventListener('keydown', rst_onKeydown);
        input.addEventListener('paste', rst_onPaste);
        input.addEventListener('blur', () => {
            // Delay hiding to allow click on autocomplete item
            setTimeout(() => rst_hideAC(parseInt(input.dataset.idx)), 150);
        });
    });

    document.getElementById('rst-status').textContent = '';
    document.getElementById('rst-status').className = 'rst-status';
    document.getElementById('rst-submit-btn').disabled = true;

    // Focus first input
    const first = document.getElementById('rst-word-0');
    if (first) setTimeout(() => first.focus(), 50);
}

function rst_getWordlist() {
    return window.BtcMath?.wordlist || [];
}

function rst_onInput(e) {
    const input = e.target;
    const idx = parseInt(input.dataset.idx);
    const val = input.value.trim().toLowerCase();

    // Remove previous valid/invalid classes
    input.classList.remove('valid', 'invalid');

    if (!val) {
        rst_hideAC(idx);
        rst_validate();
        return;
    }

    const wordlist = rst_getWordlist();
    if (!wordlist.length) return;

    // Find matching words
    const matches = wordlist.filter(w => w.startsWith(val));

    if (matches.length === 1 && matches[0] === val) {
        // Exact match
        input.classList.add('valid');
        rst_hideAC(idx);
    } else if (matches.length > 0 && matches.length <= 8) {
        rst_showAC(idx, matches, val);
    } else {
        rst_hideAC(idx);
        if (val.length >= 2 && matches.length === 0) {
            input.classList.add('invalid');
        }
    }

    rst_validate();
}

function rst_onKeydown(e) {
    const input = e.target;
    const idx = parseInt(input.dataset.idx);
    const acEl = document.getElementById('rst-ac-' + idx);
    const items = acEl ? acEl.querySelectorAll('.rst-autocomplete-item') : [];

    // Shift+Tab is reserved for native DOM reverse-navigation so the user
    // can step back through previously-typed seed words. We ONLY intercept
    // a bare Tab (or Enter). The shifted variant falls through to the
    // browser's default focus order.
    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();

        // If autocomplete is showing, pick selected or first item
        if (acEl && acEl.style.display === 'block' && items.length > 0) {
            const selIdx = Math.max(0, _rstSelectedAC);
            const pick = items[selIdx]?.dataset?.word;
            if (pick) {
                input.value = pick;
                input.classList.remove('invalid');
                input.classList.add('valid');
                rst_hideAC(idx);
            }
        } else {
            // Try to auto-complete from partial
            const val = input.value.trim().toLowerCase();
            const wordlist = rst_getWordlist();
            const matches = wordlist.filter(w => w.startsWith(val));
            if (matches.length === 1) {
                input.value = matches[0];
                input.classList.remove('invalid');
                input.classList.add('valid');
            }
        }

        // Move to next input
        const next = document.getElementById('rst-word-' + (idx + 1));
        if (next) next.focus();
        _rstSelectedAC = -1;
        rst_validate();
        return;
    }

    if (e.key === 'ArrowDown' && acEl && acEl.style.display === 'block') {
        e.preventDefault();
        _rstSelectedAC = Math.min(_rstSelectedAC + 1, items.length - 1);
        rst_highlightAC(items);
        return;
    }

    if (e.key === 'ArrowUp' && acEl && acEl.style.display === 'block') {
        e.preventDefault();
        _rstSelectedAC = Math.max(_rstSelectedAC - 1, 0);
        rst_highlightAC(items);
        return;
    }

    if (e.key === 'Escape') {
        rst_hideAC(idx);
        _rstSelectedAC = -1;
    }
}

function rst_showAC(idx, matches, partial) {
    const acEl = document.getElementById('rst-ac-' + idx);
    if (!acEl) return;
    acEl.innerHTML = '';
    _rstSelectedAC = -1;
    matches.forEach(word => {
        const item = document.createElement('div');
        item.className = 'rst-autocomplete-item';
        item.dataset.word = word;
        // Bold the matching prefix
        item.innerHTML = '<strong>' + word.slice(0, partial.length) + '</strong>' + word.slice(partial.length);
        item.addEventListener('mousedown', (e) => {
            e.preventDefault(); // prevent blur
            const input = document.getElementById('rst-word-' + idx);
            input.value = word;
            input.classList.remove('invalid');
            input.classList.add('valid');
            rst_hideAC(idx);
            // Move to next
            const next = document.getElementById('rst-word-' + (idx + 1));
            if (next) next.focus();
            rst_validate();
        });
        acEl.appendChild(item);
    });
    acEl.style.display = 'block';
}

function rst_hideAC(idx) {
    const acEl = document.getElementById('rst-ac-' + idx);
    if (acEl) acEl.style.display = 'none';
}

function rst_highlightAC(items) {
    items.forEach((item, i) => {
        item.classList.toggle('selected', i === _rstSelectedAC);
    });
}

// --- Smart Paste ---
function rst_onPaste(e) {
    seedWords_paste(e, { prefix: 'rst-word-', count: () => _rstWordCount, setCount: rst_setWordCount, done: rst_validate });
}

/**
 * Paste recovery words into a grid of word boxes; every grid that isn't made
 * by ShareFlow.createWordBoxes uses this. The text may be a numbered or
 * comma-separated list (ShareFlow.splitWords). 12 or more words fill the
 * grid from its first box, set to 12 boxes for 12 words and to 24 otherwise;
 * fewer fill it from the box pasted into.
 *   o: { prefix: the boxes' id before their number, count() → boxes shown,
 *        setCount(12 or 24), done(): called once the words are in }
 */
function seedWords_paste(e, o) {
    const words = window.ShareFlow.splitWords((e.clipboardData || window.clipboardData).getData('text'));
    if (!words.length) return;
    e.preventDefault();
    const whole = words.length >= 12;
    const size = words.length === 12 ? 12 : 24;
    if (whole && o.count() !== size) o.setCount(size);
    const start = whole ? 0 : Number(e.target.id.slice(o.prefix.length)) || 0;
    const wordlist = window.BtcMath?.wordlist || [];
    words.slice(0, o.count() - start).forEach((w, i) => {
        const el = document.getElementById(o.prefix + (start + i));
        if (!el) return;
        el.value = w;
        el.classList.remove('valid', 'invalid');
        el.classList.add(wordlist.includes(w) ? 'valid' : 'invalid');
    });
    if (o.done) o.done();
}

// --- Clear All ---
function rst_clearAll() {
    rst_buildGrid(_rstWordCount);
}

// --- QR Scanner (jsQR) ---
async function rst_scanQR() {
    if (!window.jsQR) { showStatus('QR scanner library not available.', 'error'); return; }
    const area = document.getElementById('rst-qr-area');
    if (_rstQrScanner) { _rstQrScanner.stop(); _rstQrScanner = null; }
    area.style.display = 'block';
    try {
        _rstQrScanner = SKScanner.create('rst-qr-reader', rst_stopQR);
        await _rstQrScanner.start({ fps: 10 }, function(text, binaryData) {
            rst_stopQR();
            const words = sqr_wordsFromScan(text, binaryData);
            if (words && (words.length === 12 || words.length === 24)) {
                if (words.length !== _rstWordCount) rst_setWordCount(words.length);
                const wordlist = rst_getWordlist();
                for (let i = 0; i < words.length; i++) {
                    const el = document.getElementById('rst-word-' + i);
                    if (el) {
                        el.value = words[i].toLowerCase();
                        el.classList.remove('valid', 'invalid');
                        el.classList.add(wordlist.includes(words[i].toLowerCase()) ? 'valid' : 'invalid');
                    }
                }
                rst_validate();
                showStatus('SeedQR scanned — ' + words.length + ' words loaded.', 'success');
            } else {
                showStatus('QR code does not contain a valid SeedQR.', 'error');
            }
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

function rst_stopQR() {
    if (_rstQrScanner) { _rstQrScanner.stop(); _rstQrScanner = null; }
    var area = document.getElementById('rst-qr-area');
    if (area) area.style.display = 'none';
}

// --- Validation ---
function rst_validate() {
    const words = [];
    const wordlist = rst_getWordlist();
    let allFilled = true;
    let allValid = true;

    for (let i = 0; i < _rstWordCount; i++) {
        const el = document.getElementById('rst-word-' + i);
        if (!el) continue;
        const val = el.value.trim().toLowerCase();
        if (!val) {
            allFilled = false;
        } else if (!wordlist.includes(val)) {
            allValid = false;
        }
        words.push(val);
    }

    const statusEl = document.getElementById('rst-status');
    const submitBtn = document.getElementById('rst-submit-btn');

    if (!allFilled) {
        const filled = words.filter(w => w).length;
        statusEl.textContent = filled + ' / ' + _rstWordCount + ' words entered';
        statusEl.className = 'rst-status';
        submitBtn.disabled = true;
        return;
    }

    if (!allValid) {
        statusEl.textContent = 'One or more words are not in the BIP-39 wordlist.';
        statusEl.className = 'rst-status invalid';
        submitBtn.disabled = true;
        return;
    }

    // All filled and all valid words — check the mnemonic checksum
    const bip39 = window.BtcMath?.bip39;
    const mnemonic = words.join(' ');
    if (bip39 && bip39.validateMnemonic(mnemonic, wordlist)) {
        statusEl.textContent = 'Valid mnemonic. Ready to restore.';
        statusEl.className = 'rst-status valid';
        submitBtn.disabled = false;
    } else {
        statusEl.textContent = 'Invalid checksum — verify word order is correct.';
        statusEl.className = 'rst-status invalid';
        submitBtn.disabled = true;
    }
}

// --- Restore ---
async function rst_doRestore() {
    clearStatus();
    const words = [];
    for (let i = 0; i < _rstWordCount; i++) {
        const el = document.getElementById('rst-word-' + i);
        if (el) words.push(el.value.trim().toLowerCase());
    }
    const mnemonic = words.join(' ');

    try {
        // CIRCUIT BREAKER: ephemeral boot MUST NEVER call SafeKeepOS.
        // The encrypted vault is unmounted; a restoreMasterSeed call
        // would write plaintext words to the unencrypted OS partition.
        const result = _isEphemeralBoot()
            ? await _ephemeralCommitSeed(mnemonic)
            : await window.SafeKeepOS.restoreMasterSeed(mnemonic);
        _showDiskVerification(result.diskVerified);

        // HARD STOP: If disk write failed, do NOT proceed.
        if (result.diskVerified === false) {
            if (_SKB_DEV_MODE) {
                console.warn('DEV MODE: Simulated successful vault write (restoreMasterSeed)');
            } else {
                showStatus('Seed restored to RAM but disk write FAILED. Do not proceed until resolved.', 'error');
                return;
            }
        }

        showStatus((result.ramOnly ? 'Seed loaded into memory only (this flash drive doesn\u2019t keep it). Fingerprint: <strong>' : 'Master seed restored. Fingerprint: <strong>') + (result.fingerprint || '').toUpperCase() + '</strong>', 'success');
        // Clear the grid
        rst_clearAll();
        transitionToDashboard(result);
    } catch (err) {
        showStatus('Restore failed: ' + err.message, 'error');
    }
}


