// --- Method A: Manual Dice ---
function _eobRenderDiceRolls() {
    var display = document.getElementById('eob-dice-display');
    display.textContent = _eobDiceRolls.join('');
    display.scrollTop = display.scrollHeight;
    document.getElementById('eob-dice-count').textContent = _eobDiceCount;
    document.getElementById('eob-dice-input').value = '';
    eob_renderDiceFairness();
}

function eob_handleDiceKey(e) {
    if (e.key === 'Tab') return;   // moves on to the next control
    e.preventDefault();
    var key = e.key;
    if (key === 'Backspace') {
        // Undo the last roll. Its text stays in the mixed pool (extra data
        // never hurts a hash), but it no longer counts, feeds the fairness
        // check, or goes into a verifiable seed.
        if (!_eobDiceRolls.length) return;
        _eobDiceRolls.pop();
        _eobDiceCount--;
        _eobEstimatedBits = Math.max(0, _eobEstimatedBits - _eobCredit('diceRoll'));
        _eobRenderDiceRolls();
        eob_updateMeter();
        return;
    }
    if (key >= '1' && key <= '6') {
        if (_eobVerifiable && _eobDiceRolls.length >= _eobRollsNeeded()) {
            showStatus('All ' + _eobRollsNeeded() + ' rolls are in. Press Backspace to change the last one.', 'info');
            return;
        }
        _eobDiceCount++;
        _eobDiceRolls.push(Number(key));
        _eobRenderDiceRolls();
        eob_addToPool('D' + key + Date.now().toString(36), _eobCredit('diceRoll'));
    }
}

// Pearson chi-squared fairness check on the hand-entered rolls (advisory only;
// never blocks forging). Math lives in shared/dice-fairness.js.
function eob_renderDiceFairness() {
    var panel = document.getElementById('eob-dice-fairness');
    if (!panel) return;
    var DF = window.DiceFairness;
    if (!DF || !_eobDiceRolls.length) {
        panel.hidden = true;
        panel.textContent = '';
        var emptyConfirm = document.getElementById('eob-dice-confirm');
        if (emptyConfirm) emptyConfirm.hidden = true;
        return;
    }
    var r = DF.assessDice(_eobDiceRolls, 6);
    var titles = { 'need-more': 'Fairness check: collecting rolls', ok: 'Fairness check: looks fair',
                   suspicious: 'Fairness check: possibly biased', biased: 'Fairness check: likely biased' };
    // The face counts alone can't see order: 123456123456… counts as
    // perfectly fair. A pattern overrides the verdict.
    var pat = DF.findRollPatterns ? DF.findRollPatterns(_eobDiceRolls) : { level: 'none', reasons: [] };
    panel.hidden = false;
    panel.dataset.tone = pat.level === 'pattern' ? 'danger' : pat.level === 'suspicious' && r.verdict.tone !== 'danger' ? 'warn' : r.verdict.tone;
    panel.textContent = '';
    var title = document.createElement('strong');
    title.textContent = pat.level === 'pattern' ? 'Pattern check: these rolls are not random'
        : pat.level === 'suspicious' ? 'Pattern check: unusual order'
        : (titles[r.verdict.id] || '');
    panel.appendChild(title);
    var peak = Math.max(r.expected, Math.max.apply(null, r.counts)) || 1;
    r.counts.forEach(function (count, i) {
        var row = document.createElement('div');
        row.className = 'eob-dice-fairness-face';
        var label = document.createElement('span');
        label.textContent = String(i + 1);
        var track = document.createElement('span');
        track.className = 'eob-dice-fairness-track';
        var bar = document.createElement('span');
        bar.className = 'eob-dice-fairness-bar';
        bar.style.width = (count / peak * 100).toFixed(1) + '%';
        var exp = document.createElement('span');
        exp.className = 'eob-dice-fairness-expected';
        exp.style.left = (r.expected / peak * 100).toFixed(1) + '%';
        exp.title = 'Expected for a fair die: ' + r.expected.toFixed(1);
        track.append(bar, exp);
        var c = document.createElement('span');
        c.className = 'eob-dice-fairness-count';
        c.textContent = String(count);
        row.append(label, track, c);
        panel.appendChild(row);
    });
    var note = document.createElement('p');
    note.textContent = DF.describeAssessment(r);
    if (pat.level !== 'none') {
        note.textContent = (pat.level === 'pattern' ? 'Real dice don\u2019t do this: ' : 'Real dice rarely do this: ') +
            pat.reasons.join('; ') + '. ' +
            (_eobVerifiable
                ? (pat.level === 'pattern'
                    ? 'Verifiable mode won\u2019t make a seed from these rolls. Press Backspace to remove them and roll again.'
                    : 'If these are real rolls you can still use them. Confirm below.')
                : 'These rolls add little randomness. The device\u2019s random number generator still protects the seed.');
    }
    panel.appendChild(note);

    // Any change to the rolls clears an earlier confirmation.
    var confirmBox = document.getElementById('eob-dice-confirm');
    var confirmCheck = document.getElementById('eob-dice-confirm-check');
    if (confirmCheck) confirmCheck.checked = false;
    if (confirmBox) {
        confirmBox.hidden = !(_eobVerifiable && _eobDiceRolls.length === _eobRollsNeeded() &&
            _eobVerifiableGate().id === 'confirm');
    }
}

// --- Method B: Playing Cards ---
// One shuffled 52-card deck, entered from the top. Each card is worth
// log2(cards still in the deck), so a duplicate can't be right: it means a
// typo, a second deck, or a card read twice, and is refused.
function _eobRenderCards() {
    var ES = window.EntropySources;
    var display = document.getElementById('eob-cards-display');
    if (!display) return;
    display.textContent = ES ? _eobDeckCards.map(ES.cardLabel).join(' ') : _eobDeckCards.join(' ');
    display.scrollTop = display.scrollHeight;
    document.getElementById('eob-cards-count').textContent = _eobDeckCards.length;
    document.getElementById('eob-cards-input').value = _eobCardRank ? (_eobCardRank === 'T' ? '10' : _eobCardRank) + ' \u2026' : '';
    document.getElementById('eob-cards-newdeck').disabled = !_eobDeckCards.length;
}

function eob_handleCardKey(e) {
    var ES = window.EntropySources;
    if (e.key === 'Tab') return;
    e.preventDefault();
    if (!ES) { showStatus('Card entry is unavailable: entropy module not loaded.', 'error'); return; }
    if (e.key === 'Backspace') {
        if (_eobCardRank) { _eobCardRank = null; }
        else if (_eobDeckCards.length) {
            _eobDeckCards.pop();
            // Card text stays in the pool (harmless); its credit comes off.
            _eobEstimatedBits = Math.max(0, _eobEstimatedBits - ES.cardCredit(_eobDeckCards.length));
            eob_updateMeter();
        }
        _eobRenderCards();
        return;
    }
    if (!_eobCardRank) {
        var rank = ES.cardRankFromKey(e.key);
        if (rank) { _eobCardRank = rank; _eobRenderCards(); }
        return;
    }
    var suit = ES.cardSuitFromKey(e.key);
    if (!suit) {
        var newRank = ES.cardRankFromKey(e.key);   // a second rank replaces the first
        if (newRank) { _eobCardRank = newRank; _eobRenderCards(); }
        return;
    }
    var code = _eobCardRank + suit;
    _eobCardRank = null;
    if (_eobDeckCards.length >= ES.DECK_SIZE) {
        showStatus('All 52 cards are in. Reshuffle and start a new deck to add more.', 'info');
    } else if (_eobDeckCards.indexOf(code) !== -1) {
        showStatus(ES.cardLabel(code) + ' was already entered from this deck. Check the card, or press Backspace to fix an earlier one.', 'error');
    } else {
        var credit = ES.cardCredit(_eobDeckCards.length);
        _eobDeckCards.push(code);
        eob_addToPool('C' + code + Date.now().toString(36), credit);
    }
    _eobRenderCards();
}

function eob_newDeck() {
    if (!_eobDeckCards.length) return;
    // Cards already entered keep their credit; the next card starts a fresh,
    // reshuffled 52-card deck.
    _eobDeckCards = [];
    _eobCardRank = null;
    _eobRenderCards();
    showStatus('New deck: shuffle thoroughly (at least 7 riffle shuffles) before entering cards.', 'info');
}

// --- Method C: Mouse Wiggle ---
function eob_handleWiggle(e) {
    var now = Date.now();
    if (now - _eobWiggleThrottle < 30) return;
    _eobWiggleThrottle = now;

    var x = Math.round(e.clientX);
    var y = Math.round(e.clientY);

    if (_eobWiggleLastX >= 0) {
        var dx = Math.abs(x - _eobWiggleLastX);
        var dy = Math.abs(y - _eobWiggleLastY);
        if (dx + dy < 3) return;
    }
    _eobWiggleLastX = x;
    _eobWiggleLastY = y;

    _eobWiggleCount++;

    var zone = document.getElementById('eob-wiggle-zone');
    zone.classList.add('active');
    zone.textContent = _eobWiggleCount + ' samples' + (_eobMouseBits >= _targetEntropyBits / 2 ? ' \u00b7 mouse share full' : '');
    clearTimeout(zone._fadeTimer);
    zone._fadeTimer = setTimeout(function() { zone.classList.remove('active'); }, 200);

    // The unpredictable part of a mouse sample is mostly its fine timing, so
    // record the high-resolution clock and the event time, not just the
    // position. The credit stops once the mouse has supplied half the target.
    var ES = window.EntropySources;
    var credit = ES && ES.mouseCredit ? ES.mouseCredit(_eobMouseBits, _targetEntropyBits)
        : Math.max(0, Math.min(_eobCredit('mouseSample'), _targetEntropyBits / 2 - _eobMouseBits));
    _eobMouseBits += credit;
    var fine = (typeof performance !== 'undefined' && performance.now) ? performance.now() : now;
    eob_addToPool('M' + x + ',' + y + ',' + fine + ',' + (e.timeStamp || 0), credit);
}

// --- Method D: Webcam Noise ---
// Turn the camera off (after each capture, and when leaving or resetting).
function _eobStopCamera() {
    if (_eobCamStream) {
        _eobCamStream.getTracks().forEach(function (t) { t.stop(); });
        _eobCamStream = null;
    }
    var video = document.getElementById('eob-cam-preview');
    if (video) {
        video.srcObject = null;
        video.style.display = 'none';
    }
}

var _eobCamBusy = false;

// Each press turns the camera on, takes 5 frames and turns it off again,
// so it is never left running. A press while a capture runs is ignored.
async function eob_captureVideoNoise() {
    if (_eobCamBusy) return;
    _eobCamBusy = true;
    var camBtn = document.getElementById('eob-cam-btn');
    if (camBtn) { camBtn.disabled = true; camBtn.textContent = 'Capturing\u2026'; }
    try {
        var video = document.getElementById('eob-cam-preview');
        var canvas = document.getElementById('eob-cam-canvas');
        var ctx = canvas.getContext('2d');

        if (!_eobCamStream) {
            _eobCamStream = await navigator.mediaDevices.getUserMedia({
                video: { width: 64, height: 64, facingMode: 'environment' }
            });
            video.srcObject = _eobCamStream;
            video.style.display = 'block';
            canvas.width = 64;
            canvas.height = 64;
            await new Promise(function(r) { setTimeout(r, 500); });
        }

        for (var f = 0; f < 5; f++) {
            await new Promise(function(r) { setTimeout(r, 100); });
            ctx.drawImage(video, 0, 0, 64, 64);
            var imageData = ctx.getImageData(0, 0, 64, 64);

            // Sensor noise lives in the lowest bit of each color value, so
            // keep those (R, G, B; alpha is always 255) and credit the frame
            // only if they changed since the last one.
            var ES = window.EntropySources;
            if (!ES) throw new Error('entropy module not loaded');
            var lsbs = ES.cameraFrameLsbs(imageData.data);
            var credit = ES.cameraFrameCredit(lsbs, _eobCamPrevLsbs);
            imageData.data.fill(0);
            if (_eobCamPrevLsbs) _eobCamPrevLsbs.fill(0);
            _eobCamPrevLsbs = lsbs;
            var sample = '';
            for (var i = 0; i < lsbs.length; i++) {
                sample += (lsbs[i] < 16 ? '0' : '') + lsbs[i].toString(16);
            }

            _eobCamCount++;
            eob_addToPool('V' + sample + Date.now().toString(36), credit);
        }

        document.getElementById('eob-cam-count').textContent = _eobCamCount;
        showStatus(_eobCamCount + ' video frames captured. The camera is off; press again for more.', 'success');

    } catch (err) {
        showStatus('Camera access failed: ' + err.message, 'error');
    } finally {
        _eobStopCamera();
        _eobCamBusy = false;
        if (camBtn) { camBtn.disabled = false; camBtn.textContent = 'Capture Video Noise'; }
    }
}

