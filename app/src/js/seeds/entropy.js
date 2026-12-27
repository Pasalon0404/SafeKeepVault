// ---- Unified Entropy Engine (eob_*) ----
// Shared by both onboarding (first seed creation) and The Forge (dashboard tool).
// eob_context controls routing after the forge completes:
//   'onboarding' → restoreMasterSeed + transitionToBackup
//   'forge'      → display results in-place (hex, binary, BIP-39 words)

var eob_context = 'forge';  // 'onboarding' | 'forge'

var _targetEntropyBits = 128;  // default 12 words (128 bits); eob_setWordCount toggles to 256
var _activeEntropyPool = '';
var _eobEstimatedBits = 0;
var _eobDiceCount = 0;
var _eobDiceRolls = [];       // hand-entered rolls only, for the fairness check
var _eobWiggleCount = 0;
var _eobMouseBits = 0;        // credit the mouse has earned so far (capped at half the target)
var _eobCamCount = 0;
var _eobWiggleLastX = -1;
var _eobWiggleLastY = -1;
var _eobWiggleThrottle = 0;
var _eobCamStream = null;
var _eobForgedMnemonic = '';  // stored for copy/set-as-master in forge mode
var _eobHasWork = false;      // Tracks whether The Forge has entropy/result state to preserve
var _eobVerifiable = false;   // Verifiable dice mode: seed = SHA-256(rolls), nothing mixed in
var _eobWordsMode = false;    // Draw Your Own Words: drawn words + coin flips, last word calculated
var _eobFlips = [];           // coin flips for the last word, '1' heads / '0' tails, in order
var _eobWordBoxes = null;     // word boxes for the drawn words (ShareFlow.createWordBoxes)
var _eobCamPrevLsbs = null;   // previous camera frame's noise bits, to credit only changing frames
var _eobDeckCards = [];       // cards drawn from the current deck, in order ("AS", "TH", ...)
var _eobCardRank = null;      // rank typed, waiting for its suit
// The seed-so-far preview (shared/entropy-preview.js). Mixed mode takes the
// device's random draw once, when collecting starts, and the seed is made with
// that same draw, so the preview shows the words you get. Wiped with the pool.
var _eobPreviewDevice = null;
var _eobPreviewTimer = null;
var _eobPreviewSeq = 0;
var _eobPreviewDoneKey = null; // the input a seed was just made from: no preview until it changes

// Entropy credits live in shared/entropy-sources.js; the fallback mirrors it
// for preview mode, where the module bundle isn't loaded.
function _eobCredit(source) {
    var c = window.EntropySources && window.EntropySources.ENTROPY_CREDIT;
    if (c) return c[source];
    return { diceRoll: Math.log2(6), mouseSample: 0.25, cameraFrame: 4 }[source];
}
function _eobRollsNeeded() {
    return _targetEntropyBits === 128 ? 50 : 99;
}

function eob_init(context) {
    // Soft init: if the Forge already has work in progress (entropy pool or forged result),
    // skip the reset when re-entering from the dashboard. Always hard-reset for onboarding.
    if (_eobHasWork && context === 'forge') {
        eob_context = 'forge';
        // Re-attach wiggle listener (may have been detached by eob_cleanup on nav-away)
        var wiggleZone = document.getElementById('eob-wiggle-zone');
        if (wiggleZone) {
            wiggleZone.onmousemove = eob_handleWiggle;
            wiggleZone.ontouchmove = function(e) {
                e.preventDefault();
                var t = e.touches[0];
                eob_handleWiggle({ clientX: t.clientX, clientY: t.clientY, timeStamp: e.timeStamp });
            };
        }
        return;
    }

    eob_context = context || 'forge';

    // Reset pool state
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
    _eobStopCamera();
    _eobCamPrevLsbs = null;
    _eobDeckCards = [];
    _eobCardRank = null;
    _eobForgedMnemonic = '';
    _eobVerifiable = false;
    _eobWordsMode = false;
    _eobFlips = [];
    if (_eobWordBoxes) { _eobWordBoxes.destroy(); _eobWordBoxes = null; }
    // Default to 12 words (128 bits). eob_setWordCount syncs both the
    // _targetEntropyBits state AND the toggle button active-classes, so a
    // re-entry after the user previously picked 24 words snaps back to the
    // 12-word default in both the state and the UI.
    eob_setWordCount(12);

    // Context-aware header and back button
    var titleEl = document.getElementById('eob-title');
    var subtitleLabel = document.getElementById('eob-subtitle-label');
    var subtitleEl = document.getElementById('eob-subtitle');
    var backBtn = document.getElementById('eob-back-btn');
    var forgeBtn = document.getElementById('eob-forge-btn');

    if (eob_context === 'onboarding') {
        titleEl.innerHTML = 'The <span>Entropy Generator</span>';
        subtitleLabel.textContent = 'Master Seed Generation';
        subtitleEl.textContent = 'Build your own randomness. Mix physical dice, playing cards, mouse movement and camera noise with the device\'s random number generator to create a master seed.';
        if (backBtn) backBtn.textContent = '\u2190 Back to Welcome';
        forgeBtn.textContent = 'Generate Master Seed';
        // Full-screen wizard mode: hide dashboard sidebar + command center,
        // expand Forge to fill viewport. Cleared in eob_cancel() and the
        // successful restoreMasterSeed → transitionToBackup path.
        document.body.classList.add('onboarding-forge');
        document.body.classList.remove('tool-active');
    } else {
        titleEl.innerHTML = 'Entropy<span>Generator</span>';
        subtitleLabel.textContent = 'Generate secure cryptographic randomness';
        subtitleEl.textContent = 'Create 12 or 24 word seed phrases from physical dice, playing cards, mouse movement and camera noise, mixed with the device\'s random number generator.';
        if (backBtn) backBtn.textContent = '\u2190 Back to Dashboard';
        forgeBtn.textContent = 'Generate Seed';
        // Ensure wizard mode is cleared when opened from dashboard
        document.body.classList.remove('onboarding-forge');
    }

    // Reset UI elements. Highlight the 12-word button to match the
    // 128-bit engine default (eob_setWordCount(12) was called above).
    // Previously this hardcoded btn-24 active, which visually contradicted
    // the engine's 12-word default — the bug this corrects.
    document.getElementById('eob-btn-12').classList.add('active');
    document.getElementById('eob-btn-24').classList.remove('active');
    document.getElementById('eob-dice-display').textContent = '';
    document.getElementById('eob-dice-input').value = '';
    document.getElementById('eob-dice-count').textContent = '0';
    eob_renderDiceFairness();
    _eobRenderCards();
    document.getElementById('eob-wiggle-count').textContent = '0';
    document.getElementById('eob-wiggle-zone').textContent = 'Move cursor here';
    document.getElementById('eob-cam-count').textContent = '0';
    document.getElementById('eob-pool-raw').textContent = '\u2014';
    document.getElementById('eob-cam-preview').style.display = 'none';
    document.getElementById('eob-hash-display').textContent = '0000000000000000000000000000000000000000000000000000000000000000';
    document.getElementById('eob-hash-dot').classList.remove('pulse');
    document.getElementById('eob-forge-result').style.display = 'none';

    eob_setEntropyMode('mixed');   // also refreshes the meter

    // Attach wiggle listener
    var wiggleZone = document.getElementById('eob-wiggle-zone');
    wiggleZone.onmousemove = eob_handleWiggle;
    wiggleZone.ontouchmove = function(e) {
        e.preventDefault();
        var t = e.touches[0];
        eob_handleWiggle({ clientX: t.clientX, clientY: t.clientY, timeStamp: e.timeStamp });
    };
}

function eob_setWordCount(count) {
    var changed = _targetEntropyBits !== (count === 12 ? 128 : 256);
    _targetEntropyBits = count === 12 ? 128 : 256;
    document.getElementById('eob-btn-12').classList.toggle('active', count === 12);
    document.getElementById('eob-btn-24').classList.toggle('active', count === 24);
    // Draw Your Own Words: 11 or 23 boxes, 7 or 3 flips. Keep the words
    // already typed; the flips start over, since their number changes.
    if (changed || !_eobWordBoxes) {
        if (changed) _eobFlips = [];
        _eobBuildWordBoxes();
    }
    eob_updateMeter();
}

// ---- Draw Your Own Words ----
// The user draws 11 (23) words by hand and flips a coin 7 (3) times; the
// seed's entropy is exactly those bits and the last word carries the
// checksum (shared/entropy-sources.js finalWordEntropy, SeedSigner's
// "Calc 12th/24th word" with coin flips).
function _eobWordCount() { return _targetEntropyBits === 128 ? 12 : 24; }
function _eobFlipsNeeded() { return _eobWordCount() === 12 ? 7 : 3; }

function _eobBuildWordBoxes() {
    var host = document.getElementById('eob-words-grid');
    var SF = window.ShareFlow;
    if (!host || !SF || !SF.createWordBoxes) return;
    var kept = _eobWordBoxes ? _eobWordBoxes.getWords() : [];
    if (_eobWordBoxes) _eobWordBoxes.destroy();
    _eobWordBoxes = SF.createWordBoxes(host, { count: _eobWordCount() - 1, wordlist: SF.wordlists.bip39, idPrefix: 'eob-dw', columns: 4 });
    if (kept.some(Boolean)) _eobWordBoxes.setWords(kept.slice(0, _eobWordCount() - 1));
    _eobWordBoxes.onChange(function () {
        if (eob_context === 'forge') _eobHasWork = true;
        var ack = document.getElementById('eob-words-confirm-check');
        if (ack) ack.checked = false;   // a changed word needs confirming again
        eob_updateMeter();
    });
    _eobRenderFlips();
}

function _eobRenderFlips() {
    var disp = document.getElementById('eob-flips-display');
    if (disp) disp.textContent = _eobFlips.map(function (f) { return f === '1' ? 'H' : 'T'; }).join(' ');
    var cnt = document.getElementById('eob-flips-count');
    if (cnt) cnt.textContent = _eobFlips.length;
    var input = document.getElementById('eob-flips-input');
    if (input) input.value = '';
    document.querySelectorAll('.eob-words-n').forEach(function (el) { el.textContent = _eobWordCount() - 1; });
    document.querySelectorAll('.eob-flips-n').forEach(function (el) { el.textContent = _eobFlipsNeeded(); });
}

function eob_handleFlipKey(e) {
    if (e.key === 'Tab') return;
    e.preventDefault();
    var k = String(e.key).toLowerCase();
    if (k === 'backspace') {
        if (!_eobFlips.length) return;
        _eobFlips.pop();
    } else if (k === 'h' || k === '1' || k === 't' || k === '0') {
        if (_eobFlips.length >= _eobFlipsNeeded()) {
            showStatus('All ' + _eobFlipsNeeded() + ' coin flips are in. Press Backspace to change the last one.', 'info');
            return;
        }
        _eobFlips.push(k === 'h' || k === '1' ? '1' : '0');
    } else {
        return;
    }
    if (eob_context === 'forge') _eobHasWork = true;
    var ack = document.getElementById('eob-words-confirm-check');
    if (ack) ack.checked = false;
    _eobRenderFlips();
    eob_updateMeter();
}

// The drawn words (only complete ones count), the flips and the pattern check.
function _eobWordsState() {
    var words = _eobWordBoxes ? _eobWordBoxes.getWords() : [];
    var filled = words.filter(Boolean).length;
    var needed = _eobWordCount() - 1;
    var gate = { id: 'ok', reasons: [] };
    var ES = window.EntropySources;
    if (filled === needed && ES && ES.drawnWordsGate) gate = ES.drawnWordsGate(words, window.ShareFlow.wordlists.bip39);
    return { words: words, filled: filled, needed: needed, flips: _eobFlips.length, flipsNeeded: _eobFlipsNeeded(), gate: gate };
}

// Clear the drawn words and flips (they are the seed).
function _eobClearWords() {
    _eobFlips = [];
    if (_eobWordBoxes) _eobWordBoxes.clear();
    var ack = document.getElementById('eob-words-confirm-check');
    if (ack) ack.checked = false;
    _eobRenderFlips();
}

// Mixed: every source plus the device's random number generator.
// Verifiable: physical dice only, seed = SHA-256 of the rolls (SeedSigner /
// COLDCARD method), so the user can reproduce it on one of those devices.
function eob_setEntropyMode(mode) {
    _eobVerifiable = mode === 'verifiable';
    _eobWordsMode = mode === 'words';
    var mixed = !_eobVerifiable && !_eobWordsMode;
    document.getElementById('eob-mode-mixed').classList.toggle('active', mixed);
    document.getElementById('eob-mode-verifiable').classList.toggle('active', _eobVerifiable);
    document.getElementById('eob-mode-words').classList.toggle('active', _eobWordsMode);
    document.getElementById('eob-mode-desc-mixed').hidden = !mixed;
    document.getElementById('eob-mode-desc-verifiable').hidden = !_eobVerifiable;
    document.getElementById('eob-mode-desc-words').hidden = !_eobWordsMode;
    ['eob-card-cards', 'eob-card-wiggle', 'eob-card-cam', 'eob-pool-wrap', 'eob-live-hash-wrap'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.hidden = !mixed;
    });
    var diceCard = document.getElementById('eob-card-dice');
    diceCard.hidden = _eobWordsMode;
    diceCard.classList.toggle('eob-card-wide', _eobVerifiable);
    document.getElementById('eob-card-words').hidden = !_eobWordsMode;
    if (_eobWordsMode && !_eobWordBoxes) _eobBuildWordBoxes();
    _eobRenderFlips();
    // Only Mixed mode shows the camera card, so stop a running camera too.
    if (!mixed) _eobStopCamera();
    eob_renderDiceFairness();   // pattern advice and the confirm box depend on the mode
    eob_updateMeter();
    // Verifiable Dice has one place to type: put the cursor there.
    if (_eobVerifiable) {
        var diceInput = document.getElementById('eob-dice-input');
        if (diceInput && diceInput.offsetParent) diceInput.focus({ preventScroll: true });
    }
}

// Verifiable mode has nothing mixed in, so made-up rolls (123456123456…)
// would make a guessable seed. shared/dice-fairness.js refuses a clear
// pattern and asks the user to confirm unusual rolls.
function _eobVerifiableGate() {
    var DF = window.DiceFairness;
    if (!DF || !DF.verifiableDiceGate) return { id: 'block', reasons: ['the dice check did not load'] };
    return DF.verifiableDiceGate(_eobDiceRolls);
}

// Bits that count towards the current target. The mouse's share is capped at
// half the target; this also holds if the user collects for 24 words and then
// switches to 12.
function _eobCountedBits() {
    var mouseOver = Math.max(0, _eobMouseBits - _targetEntropyBits / 2);
    return Math.max(0, _eobEstimatedBits - mouseOver);
}

function _eobCanForge() {
    if (_eobWordsMode) {
        var st = _eobWordsState();
        if (st.filled !== st.needed || st.flips !== st.flipsNeeded || st.gate.id !== 'ok') return false;
        var wack = document.getElementById('eob-words-confirm-check');
        return !!(wack && wack.checked);
    }
    if (_eobVerifiable) {
        if (_eobDiceRolls.length !== _eobRollsNeeded()) return false;
        var gate = _eobVerifiableGate();
        if (gate.id === 'block') return false;
        if (gate.id === 'confirm') {
            var ack = document.getElementById('eob-dice-confirm-check');
            return !!(ack && ack.checked);
        }
        return true;
    }
    return _eobCountedBits() >= _targetEntropyBits;
}

function eob_addToPool(data, estimatedBits) {
    _activeEntropyPool += data;
    _eobEstimatedBits += estimatedBits;
    if (eob_context === 'forge') _eobHasWork = true;
    eob_updateMeter();

    // Update raw pool preview
    var rawEl = document.getElementById('eob-pool-raw');
    if (rawEl) {
        var display = _activeEntropyPool.length > 500
            ? '...' + _activeEntropyPool.slice(-500)
            : _activeEntropyPool;
        rawEl.textContent = display;
    }

    // Live Hash Visualizer
    eob_updateLiveHash();
}

var _eobHashTimer = null;

async function eob_updateLiveHash() {
    try {
        var poolBytes = new TextEncoder().encode(_activeEntropyPool);
        var hashBuffer = await crypto.subtle.digest('SHA-256', poolBytes);
        var hashArray = new Uint8Array(hashBuffer);
        var hex = Array.from(hashArray).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');

        var display = document.getElementById('eob-hash-display');
        var dot = document.getElementById('eob-hash-dot');
        if (!display) return;

        display.textContent = hex;

        display.classList.add('flash');
        if (dot) dot.classList.add('pulse');

        clearTimeout(_eobHashTimer);
        _eobHashTimer = setTimeout(function() {
            display.classList.remove('flash');
            if (dot) dot.classList.remove('pulse');
        }, 250);
    } catch (_) {
        // SHA-256 always available — silent fallback
    }
}

// The mouse card: samples, the bits the mouse has added out of its share
// (half the target), and a plain note once that share is used up, since
// the sample count keeps rising while the meter doesn't.
function _eobRenderMouse() {
    var cap = _targetEntropyBits / 2;
    var cnt = document.getElementById('eob-wiggle-count');
    if (cnt) cnt.textContent = _eobWiggleCount;
    var bits = document.getElementById('eob-wiggle-bits');
    if (bits) bits.textContent = Math.floor(Math.min(_eobMouseBits, cap)) + ' / ' + cap;
    var full = document.getElementById('eob-wiggle-full');
    if (full) full.hidden = _eobMouseBits < cap;
}

// ---- The seed so far (shown under the meter) ----
// Redrawn at most ten times a second: the mouse adds entropy very often.
function eob_updatePreview() {
    if (_eobPreviewTimer) return;
    _eobPreviewTimer = setTimeout(function () { _eobPreviewTimer = null; _eobRenderPreview(); }, 100);
}

function _eobPreviewKey() {
    return (_eobVerifiable ? 'v' : 'm') + ':' + _targetEntropyBits + ':' + _eobDiceRolls.join('') + ':' + _activeEntropyPool.length + ':' + _activeEntropyPool.slice(-24);
}

function _eobPreviewWipe() {
    if (_eobPreviewDevice) _eobPreviewDevice.fill(0);
    _eobPreviewDevice = null;
    _eobPreviewSeq++;
    var grid = document.getElementById('eob-preview-grid');
    if (grid) grid.textContent = '';
    var box = document.getElementById('eob-preview');
    if (box) box.hidden = true;
}

async function _eobRenderPreview() {
    var box = document.getElementById('eob-preview');
    var grid = document.getElementById('eob-preview-grid');
    var EP = window.EntropyPreview, bip39 = window.BtcMath && window.BtcMath.bip39, wl = window.BtcMath && window.BtcMath.wordlist;
    if (!box || !grid) return;
    var words = _targetEntropyBits === 128 ? 12 : 24;
    var off = _eobWordsMode || !EP || !bip39 || !wl || _eobPreviewDoneKey === _eobPreviewKey()
        || (_eobVerifiable ? !_eobDiceRolls.length : !_activeEntropyPool)
        || (_eobVerifiable && _eobDiceRolls.length > _eobRollsNeeded());
    if (off) { box.hidden = true; grid.textContent = ''; return; }
    var pct = _eobVerifiable ? (_eobDiceRolls.length / _eobRollsNeeded()) * 100 : (_eobCountedBits() / _targetEntropyBits) * 100;
    var seq = ++_eobPreviewSeq;
    var res;
    try {
        var opts;
        if (_eobVerifiable) {
            opts = { mode: 'verifiable', rolls: _eobDiceRolls, words: words };
        } else {
            if (_activeEntropyPool && !_eobPreviewDevice) {
                var draw = await window.SKEntropyMix.drawCheckedRandom(32);
                if (seq !== _eobPreviewSeq || _eobPreviewDevice) draw.fill(0);
                else _eobPreviewDevice = draw;
            }
            opts = { mode: 'mixed', pool: _activeEntropyPool, device: _eobPreviewDevice, words: words };
        }
        res = await EP.previewWords(opts, pct, function (e) { return bip39.entropyToMnemonic(e, wl); });
    } catch (_) {
        // No preview if the generator fails its check; Generate reports that itself.
        if (seq === _eobPreviewSeq) { box.hidden = true; grid.textContent = ''; }
        return;
    }
    if (seq !== _eobPreviewSeq) return;   // a newer redraw is on its way
    if (grid.children.length !== words) {
        grid.textContent = '';
        for (var i = 0; i < words; i++) {
            var cell = document.createElement('div');
            cell.className = 'eob-preview-word is-hidden';
            cell.innerHTML = '<span class="n">' + (i + 1) + '</span><span class="w"></span>';
            grid.appendChild(cell);
        }
    }
    for (var j = 0; j < words; j++) {
        var c = grid.children[j], w = res.words[j];
        var text = w || '\u2022\u2022\u2022\u2022';
        var el = c.querySelector('.w');
        if (el.textContent !== text) {
            el.textContent = text;
            c.classList.remove('is-new');
            if (w) { void c.offsetWidth; c.classList.add('is-new'); }
        }
        c.classList.toggle('is-hidden', !w);
    }
    res.words.fill(null);
    box.hidden = false;
}

function eob_updateMeter() {
    eob_updatePreview();
    if (_eobWordsMode) { _eobUpdateWordsMeter(); return; }
    _eobRenderMouse();
    var needed = _eobRollsNeeded();
    var have = _eobVerifiable ? _eobDiceRolls.length : _eobCountedBits();
    var target = _eobVerifiable ? needed : _targetEntropyBits;
    var pct = Math.min(100, (have / target) * 100);
    var pctRounded = Math.floor(pct);

    var fill = document.getElementById('eob-meter-fill');
    if (fill) {
        fill.style.width = pct + '%';
        // Force layout recalc — critical on Chromium --disable-gpu software renderer.
        // Without this, batched style updates may never visually flush.
        void fill.offsetWidth;
    }
    var pctEl = document.getElementById('eob-meter-pct');
    if (pctEl) pctEl.textContent = pctRounded + '%';
    var labelEl = document.getElementById('eob-meter-label');
    if (labelEl) labelEl.textContent = _eobVerifiable ? 'Dice Rolls' : 'Your Entropy';
    var noteEl = document.getElementById('eob-meter-note');
    if (noteEl) noteEl.hidden = _eobVerifiable;
    var wgate = document.getElementById('eob-words-gate');
    if (wgate) wgate.hidden = true;
    var neededEl = document.getElementById('eob-verify-needed');
    if (neededEl) neededEl.textContent = needed;
    var wordsEl = document.getElementById('eob-verify-words');
    if (wordsEl) wordsEl.textContent = needed === 99 ? '24' : '12';
    var bitsEl = document.getElementById('eob-meter-bits');
    if (bitsEl) bitsEl.textContent = _eobVerifiable
        ? have + ' / ' + needed + ' rolls'
        : Math.floor(have) + ' / ' + _targetEntropyBits + ' bits from you';

    var forgeBtn = document.getElementById('eob-forge-btn');
    var forgeHint = document.getElementById('eob-forge-hint');
    var ready = _eobCanForge();
    if (forgeBtn) forgeBtn.disabled = !ready;
    if (!forgeHint) return;
    if (ready) {
        forgeHint.textContent = _eobVerifiable
            ? 'All ' + needed + ' rolls entered. Ready to generate.'
            : 'Entropy pool is full. Ready to forge!';
        forgeHint.style.color = 'var(--skb-primary, #34d399)';
    } else {
        var gate = (_eobVerifiable && have === needed) ? _eobVerifiableGate() : null;
        if (gate && gate.id === 'block') {
            forgeHint.textContent = 'These rolls follow a pattern, so the seed could be guessed. Clear them and roll a real die.';
            forgeHint.style.color = 'var(--skb-danger)';
            return;
        } else if (gate && gate.id === 'confirm') {
            forgeHint.textContent = 'These rolls look unusual. Check the dice fairness panel, then confirm the rolls are real to continue.';
            forgeHint.style.color = 'var(--skb-warning, #f59e0b)';
            return;
        } else if (_eobVerifiable && have > needed) {
            forgeHint.textContent = 'Too many rolls for ' + (needed === 50 ? 12 : 24) + ' words: press Backspace to remove ' + (have - needed) + '.';
        } else if (_eobVerifiable) {
            forgeHint.textContent = (needed - have) + ' more rolls needed.';
        } else {
            forgeHint.textContent = Math.ceil(_targetEntropyBits - have) + ' more bits needed. ' +
                (_eobMouseBits >= _targetEntropyBits / 2
                    ? 'The mouse has added all it can: add dice, cards or camera noise.'
                    : 'Keep adding entropy.');
        }
        forgeHint.style.color = 'var(--skb-text-muted, #888)';
    }
}

// Draw Your Own Words: the meter counts words and flips.
function _eobUpdateWordsMeter() {
    var st = _eobWordsState();
    var have = st.filled + st.flips, target = st.needed + st.flipsNeeded;
    var pct = Math.min(100, (have / target) * 100);
    var fill = document.getElementById('eob-meter-fill');
    if (fill) { fill.style.width = pct + '%'; void fill.offsetWidth; }
    var pctEl = document.getElementById('eob-meter-pct');
    if (pctEl) pctEl.textContent = Math.floor(pct) + '%';
    var labelEl = document.getElementById('eob-meter-label');
    if (labelEl) labelEl.textContent = 'Words and Coin Flips';
    var noteEl = document.getElementById('eob-meter-note');
    if (noteEl) noteEl.hidden = true;
    var bitsEl = document.getElementById('eob-meter-bits');
    if (bitsEl) bitsEl.textContent = st.filled + ' / ' + st.needed + ' words \u00b7 ' + st.flips + ' / ' + st.flipsNeeded + ' coin flips';

    var gateEl = document.getElementById('eob-words-gate');
    if (gateEl) {
        gateEl.hidden = st.gate.id === 'ok';
        gateEl.textContent = st.gate.id === 'ok' ? '' :
            'These words follow a pattern (' + st.gate.reasons.join('; ') + '), so the seed could be guessed. Draw them again.';
    }

    var ready = _eobCanForge();
    var forgeBtn = document.getElementById('eob-forge-btn');
    if (forgeBtn) forgeBtn.disabled = !ready;
    var hint = document.getElementById('eob-forge-hint');
    if (!hint) return;
    hint.style.color = 'var(--skb-text-muted, #888)';
    if (ready) {
        hint.textContent = 'Words and flips entered. Ready to work out the last word.';
        hint.style.color = 'var(--skb-primary, #34d399)';
    } else if (st.filled < st.needed) {
        hint.textContent = (st.needed - st.filled) + ' more ' + (st.needed - st.filled === 1 ? 'word' : 'words') + ' needed.';
    } else if (st.gate.id !== 'ok') {
        hint.textContent = 'These words follow a pattern. Draw them again.';
        hint.style.color = 'var(--skb-danger)';
    } else if (st.flips < st.flipsNeeded) {
        hint.textContent = (st.flipsNeeded - st.flips) + ' more coin ' + (st.flipsNeeded - st.flips === 1 ? 'flip' : 'flips') + ' needed.';
    } else {
        hint.textContent = 'Check the box to confirm you drew the words and flipped a real coin.';
    }
}

