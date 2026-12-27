// ============================================
// ABSORBED TOOL JAVASCRIPT (9 tools)
// ============================================


// ---- Tool 1: Passphrase Generator (pp_*) ----
// Uses ONLY crypto.getRandomValues() — absolutely no Math.random().
// Generates passphrases from the BIP-39 wordlist with configurable
// separators, capitalization, and optional number/symbol suffixes.

var pp_config = {
    wordCount: 6,     // 66 bits; 4 words (44 bits) is too few to stand against a guessing attack on a stolen wallet
    separator: '-',
    capitalization: 'lower',  // 'lower' | 'title' | 'upper'
    lastPassphrase: '',
    _lastAppliedPassphrase: ''
};

// Cryptographically-secure random integer in [0, max)
// Uses rejection sampling to eliminate modulo bias.
function pp_cryptoRandomInt(max) {
    if (max <= 0) return 0;
    var arr = new Uint32Array(1);
    var limit = Math.floor(4294967296 / max) * max; // 2^32 floored
    do {
        window.crypto.getRandomValues(arr);
    } while (arr[0] >= limit);
    return arr[0] % max;
}

function pp_setWordCount(count) {
    pp_config.wordCount = count;
    ['pp-wc-4', 'pp-wc-6', 'pp-wc-8'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.style.background = 'var(--skb-bg-input)'; el.style.color = ''; el.style.fontWeight = ''; }
    });
    var active = document.getElementById('pp-wc-' + count);
    if (active) { active.style.background = 'var(--skb-primary)'; active.style.color = 'black'; active.style.fontWeight = '600'; }
    pp_generate();
}

function pp_setSeparator(sep) {
    pp_config.separator = sep;
    var map = { '-': 'pp-sep-hyphen', ' ': 'pp-sep-space', '.': 'pp-sep-dot', '': 'pp-sep-none' };
    ['pp-sep-hyphen', 'pp-sep-space', 'pp-sep-dot', 'pp-sep-none'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.style.background = 'var(--skb-bg-input)'; el.style.color = ''; el.style.fontWeight = ''; }
    });
    var active = document.getElementById(map[sep]);
    if (active) { active.style.background = 'var(--skb-primary)'; active.style.color = 'black'; active.style.fontWeight = '600'; }
    pp_render();
}

function pp_setCapitalization(mode) {
    pp_config.capitalization = mode;
    ['pp-cap-lower', 'pp-cap-title', 'pp-cap-upper'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.style.background = 'var(--skb-bg-input)'; el.style.color = ''; el.style.fontWeight = ''; }
    });
    var active = document.getElementById('pp-cap-' + mode);
    if (active) { active.style.background = 'var(--skb-primary)'; active.style.color = 'black'; active.style.fontWeight = '600'; }
    pp_render();
}

function pp_applyCase(word) {
    if (pp_config.capitalization === 'upper') return word.toUpperCase();
    if (pp_config.capitalization === 'title') return word.charAt(0).toUpperCase() + word.slice(1);
    return word.toLowerCase();
}

// The current random draw: the lowercase words, plus the appended digit and
// symbol (each with the word it attaches to), drawn the first time they're
// switched on. Separator, capitalization and the number/symbol toggles only
// change how the draw is rendered (pp_render), so they keep the same words;
// only Regenerate and a word-count change make a new draw (pp_generate).
var _ppDraw = null;

function pp_generate() {
    try {
        // Read wordlist LAZILY at call time — window.BtcMath is set by the
        // module entry point (boot-entry.js), which runs AFTER inline scripts.
        var wl = window.BtcMath?.wordlist;
        if (!wl || wl.length === 0) {
            showStatus('BIP-39 wordlist not loaded. Please reload.', 'error');
            return;
        }

        var words = [];
        for (var i = 0; i < pp_config.wordCount; i++) {
            words.push(wl[pp_cryptoRandomInt(wl.length)]);
        }
        _ppDraw = { words: words, num: null, sym: null };
        pp_render();
    } catch (err) {
        showStatus('Generation failed: ' + err.message, 'error');
    }
}

function pp_render() {
    if (!_ppDraw || _ppDraw.words.length !== pp_config.wordCount) { pp_generate(); return; }
    try {
        var addNum = document.getElementById('pp-add-num') && document.getElementById('pp-add-num').checked;
        var addSym = document.getElementById('pp-add-sym') && document.getElementById('pp-add-sym').checked;

        // Number/symbol go onto a random word; drawn once, then kept
        var NUMBERS = '0123456789';
        var SYMBOLS = '!@#$%^&*';
        if (addNum && !_ppDraw.num) {
            _ppDraw.num = { at: pp_cryptoRandomInt(_ppDraw.words.length), ch: NUMBERS[pp_cryptoRandomInt(NUMBERS.length)] };
        }
        if (addSym && !_ppDraw.sym) {
            _ppDraw.sym = { at: pp_cryptoRandomInt(_ppDraw.words.length), ch: SYMBOLS[pp_cryptoRandomInt(SYMBOLS.length)] };
        }

        var words = _ppDraw.words.map(pp_applyCase);
        if (addNum) words[_ppDraw.num.at] += _ppDraw.num.ch;
        if (addSym) words[_ppDraw.sym.at] += _ppDraw.sym.ch;

        var passphrase = words.join(pp_config.separator);
        pp_config.lastPassphrase = passphrase;

        document.getElementById('pp-output').textContent = passphrase;
        document.getElementById('pp-output-card').style.display = 'block';

        pp_updateEntropy();
    } catch (err) {
        showStatus('Generation failed: ' + err.message, 'error');
    }
}

// Entropy (bits) of the generator's current settings.
function pp_entropyBits() {
    var addNum = document.getElementById('pp-add-num') && document.getElementById('pp-add-num').checked;
    var addSym = document.getElementById('pp-add-sym') && document.getElementById('pp-add-sym').checked;

    // BIP-39 wordlist = 2048 words → ~11 bits per word
    var entropy = pp_config.wordCount * Math.log2(2048);
    if (addNum) entropy += Math.log2(10);   // one digit
    if (addSym) entropy += Math.log2(8);    // one of 8 symbols
    return Math.round(entropy);
}

function pp_updateEntropy() {
    var bits = pp_entropyBits();
    var fillEl = document.getElementById('pp-entropy-fill');
    var textEl = document.getElementById('pp-entropy-text');
    var labelEl = document.getElementById('pp-strength-label');

    // Scale: 44 bits (4 words) to 88+ bits (8 words)
    var pct = Math.min(100, (bits / 100) * 100);
    fillEl.style.width = pct + '%';
    textEl.textContent = bits + ' bits';

    if (bits < 50) {
        fillEl.style.background = 'var(--skb-danger)';
        labelEl.textContent = 'Adequate for low-value use';
        labelEl.style.color = 'var(--skb-danger)';
    } else if (bits < 70) {
        fillEl.style.background = 'var(--skb-primary)';
        labelEl.textContent = 'Good — suitable for most passphrases';
        labelEl.style.color = 'var(--skb-primary)';
    } else {
        fillEl.style.background = 'var(--skb-secondary)';
        labelEl.textContent = 'Excellent — very strong passphrase';
        labelEl.style.color = 'var(--skb-secondary)';
    }
}

// ------------------------------------------------------------------
// Print Security Interstitial
// ------------------------------------------------------------------
// Every window.print() call in SafeKeep OS MUST go through this gate.
// The native print dialog lets the user choose any destination, which
// on a kiosk Chromium setup means the default Downloads folder (which
// is volatile RAM on the live USB — data vanishes on reboot). We
// cannot programmatically force the save location, so we surface a
// loud acknowledgment modal BEFORE the dialog opens, reminding the
// user to manually target the mounted Transfer Drive.
//
// `callback` is the function that actually fires window.print().
function _skbPrintInterstitial(callback) {
    // Prevent duplicate overlays
    var existing = document.getElementById('skb-print-interstitial');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'skb-print-interstitial';
    overlay.style.cssText = 'position: fixed; inset: 0; z-index: 99999; background: rgba(0,0,0,0.88); display: flex; align-items: center; justify-content: center;';

    var card = document.createElement('div');
    card.style.cssText = 'max-width: 520px; padding: 2rem 2.25rem; background: var(--skb-bg-card, #1a1a1a); border: 2px solid var(--skb-border, #333); border-radius: 8px; text-align: center;';
    card.innerHTML =
        '<div style="font-family: var(--skb-mono); font-size: 1rem; font-weight: 900; color: var(--skb-text, #e0e0e0); letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 1rem;">SAVE DESTINATION REMINDER</div>' +
        '<p style="font-size: 0.88rem; color: var(--skb-text, #e0e0e0); line-height: 1.65; margin: 0 0 0.75rem;">' +
        'Please ensure your <strong>Transfer Drive</strong> is mounted.</p>' +
        '<p style="font-size: 0.88rem; color: var(--skb-text-muted, #aaa); line-height: 1.65; margin: 0 0 1.5rem;">' +
        'When the system print dialog opens, you must manually select your Transfer Drive as the save destination. ' +
        'Files saved outside the Transfer Drive are not preserved on reboot.</p>' +
        '<div style="display: flex; gap: 0.75rem; justify-content: center;">' +
        '<button type="button" id="skb-print-ack-btn" style="padding: 0.7rem 2rem; font-size: 0.95rem; font-weight: 700; ' +
        'background: var(--skb-primary, #f7931a); color: #fff; border: none; border-radius: 4px; cursor: pointer; ' +
        'font-family: var(--skb-mono); letter-spacing: 0.04em;">CONTINUE</button>' +
        '<button type="button" id="skb-print-cancel-btn" style="padding: 0.7rem 1.5rem; font-size: 0.95rem; ' +
        'background: transparent; border: 1px solid var(--skb-border, #444); color: var(--skb-text-muted, #888); ' +
        'border-radius: 4px; cursor: pointer; font-family: var(--skb-mono);">Cancel</button>' +
        '</div>';

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    document.getElementById('skb-print-ack-btn').onclick = function() {
        overlay.remove();
        if (typeof callback === 'function') callback();
    };
    document.getElementById('skb-print-cancel-btn').onclick = function() {
        overlay.remove();
    };
}

async function pp_print() {
    // Pull the passphrase from the Cipher workspace field
    var text = document.getElementById('cipher-passphrase').value;
    if (!text) { showStatus('No passphrase in the workspace. Enter or load a passphrase first.', 'error'); return; }

    // Fill print area — passphrase
    document.getElementById('pp-print-passphrase').textContent = text;
    var wordCount = text.trim().split(/\s+/).length;
    // Entropy estimate: if it came from our generator, use the stats recorded
    // when it was placed in the workspace (the generator's options may have
    // changed since, and hyphen/dot/no separators defeat the word split above).
    var bits = 0;
    if (_cipherGenInfo && _cipherGenInfo.passphrase === text) {
        wordCount = _cipherGenInfo.words;
        bits = _cipherGenInfo.bits;
    } else {
        // Custom passphrase — rough estimate based on character entropy
        bits = Math.round(text.length * 4.7); // ~4.7 bits per random alphanumeric char
    }
    document.getElementById('pp-print-words').textContent = wordCount;
    document.getElementById('pp-print-entropy').textContent = bits + ' bits (est.)';
    document.getElementById('pp-print-date').textContent = new Date().toLocaleDateString();

    // Fill print area — seed identity
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var parentFpEl = document.getElementById('pp-print-parent-fp');
    var checksumEl = document.getElementById('pp-print-checksum-word');
    var ppFpEl = document.getElementById('pp-print-pp-fp');

    if (session && session.mnemonic) {
        // Parent fingerprint (base seed, no passphrase)
        parentFpEl.textContent = session.fingerprint || '--------';

        // Checksum word (#24 or last word)
        var seedWords = session.mnemonic.trim().split(/\s+/);
        checksumEl.textContent = seedWords[seedWords.length - 1] || '--------';

        // Passphrase fingerprint — always derived from the exact text being
        // printed. (A cached value could belong to a different passphrase,
        // e.g. the wallet applied on the Dashboard, and put the wrong
        // fingerprint on the backup sheet.)
        try {
            ppFpEl.textContent = await _ppFingerprint(session.mnemonic, text);
        } catch (e) {
            showStatus('Could not compute the passphrase fingerprint: ' + e.message, 'error');
            return;
        }
    } else {
        parentFpEl.textContent = 'No seed loaded';
        checksumEl.textContent = '--------';
        ppFpEl.textContent = '--------';
    }

    document.getElementById('pp-print-area').style.display = 'block';
    document.body.classList.add('printing-passphrase');

    function _doPPPrint() {
        window.print();
        setTimeout(function() {
            document.body.classList.remove('printing-passphrase');
            document.getElementById('pp-print-area').style.display = 'none';
        }, 500);
    }

    if (window.vaultTransferDriveHandle) {
        _doPPPrint();
    } else {
        _skbPrintInterstitial(_doPPPrint);
    }
}


// =============================================
// Passphrase Manager: Fingerprints
// =============================================

var _ppFpDebounce = null;

/**
 * BIP-32 master fingerprint (lowercase hex) of seed + passphrase.
 */
async function _ppFingerprint(mnemonic, passphrase) {
    var seedBytes = await window.BtcMath.bip39.mnemonicToSeed(mnemonic, passphrase);
    var root = window.BtcMath.HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
    if (seedBytes instanceof Uint8Array) seedBytes.fill(0);
    return root.fingerprint.toString(16).padStart(8, '0').toLowerCase();
}

/**
 * Compute the live fingerprint preview (debounced).
 */
function _pp_computeLiveFP(passphrase) {
    if (_ppFpDebounce) clearTimeout(_ppFpDebounce);
    var computingEl = document.getElementById('pp-fp-computing');
    if (computingEl) computingEl.style.display = 'inline';

    _ppFpDebounce = setTimeout(async function() {
        try {
            var session = window.SeedSession ? window.SeedSession.get() : null;
            if (!session || !session.mnemonic) {
                document.getElementById('pp-fp-value').textContent = 'No seed loaded';
                if (computingEl) computingEl.style.display = 'none';
                return;
            }

            var fp = await _ppFingerprint(session.mnemonic, passphrase);

            document.getElementById('pp-fp-value').textContent = fp;
            pp_config._liveFP = fp;
        } catch (e) {
            document.getElementById('pp-fp-value').textContent = 'Error: ' + e.message;
            pp_config._liveFP = '';
        }
        if (computingEl) computingEl.style.display = 'none';
    }, 300);
}

/**
 * Init hook called when navigating to The Cipher.
 * Syncs the UI to reflect whether a passphrase is currently active.
 */
function pp_initApplySection() {
    // Check if a passphrase is currently active
    var activePass = '';
    if (window.SeedSession && window.SeedSession.getPassphrase) {
        activePass = window.SeedSession.getPassphrase();
    } else if (window.SafeKeepOS && window.SafeKeepOS.getPassphrase) {
        activePass = window.SafeKeepOS.getPassphrase();
    }

    pp_config._passphraseActive = (activePass && activePass.length > 0);

    // Show Print button if a passphrase is in the workspace
    var printBtn = document.getElementById('pp-print-btn');
    if (printBtn) {
        printBtn.style.display = pp_config._passphraseActive ? 'inline-block' : 'none';
    }
}


