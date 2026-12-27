// ---- Factory Reset (Item 6: Proof-of-Backup Quiz + Cooldown) ----
//
// The reset modal is now a strict three-phase friction gauntlet:
//   Phase 1 — Quiz: type 3 randomly-selected words from the active master
//                   seed. Indices are re-randomized on EVERY open so muscle
//                   memory is impossible. Wrong answer aborts the modal.
//   Phase 2 — Cooldown: 60-second countdown with a giant green Cancel button
//                   that stays active the entire time. The DESTROY input is
//                   hidden until the timer hits zero.
//   Phase 3 — Destroy: type "DESTROY" (case-sensitive) to enable the wipe
//                   button. Only then can doFactoryReset() actually fire.
//
// All quiz/cooldown state is held in this single object so hideResetModal()
// can deterministically tear it down (clearing the timer, blanking word
// fields, dropping mnemonic references) every time the modal closes.

var _resetState = {
    indices: [],          // 1-based positions of the 3 quiz words
    answers: [],          // expected words at each index (lower-cased)
    quizPassed: false,    // becomes true after a correct quiz submission
    cooldownComplete: false,
    destroyArmed: false,
    intervalId: null      // setInterval handle for the countdown
};

function _resetTeardown() {
    if (_resetState.intervalId) {
        clearInterval(_resetState.intervalId);
        _resetState.intervalId = null;
    }
    _resetState.indices = [];
    _resetState.answers = [];   // drop references to seed words
    _resetState.quizPassed = false;
    _resetState.cooldownComplete = false;
    _resetState.destroyArmed = false;
}

function _resetPickIndices(wordCount, n) {
    // Sample n distinct positions in [1, wordCount] using crypto RNG.
    var pool = [];
    for (var i = 1; i <= wordCount; i++) pool.push(i);
    var picked = [];
    var rngBuf = new Uint32Array(1);
    while (picked.length < n && pool.length > 0) {
        crypto.getRandomValues(rngBuf);
        var idx = rngBuf[0] % pool.length;
        picked.push(pool.splice(idx, 1)[0]);
    }
    picked.sort(function (a, b) { return a - b; });
    return picked;
}

function _resetBuildQuiz() {
    var mnemonic = (typeof _getActiveMnemonic === 'function') ? _getActiveMnemonic() : '';
    var words = mnemonic ? mnemonic.trim().split(/\s+/) : [];
    var grid = document.getElementById('reset-quiz-grid');
    var errEl = document.getElementById('reset-quiz-error');
    if (!grid) return false;

    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

    if (!words.length) {
        grid.innerHTML = '<div style="color: var(--skb-danger); font-size:0.9375rem;">No active master seed in memory &mdash; cannot run backup quiz.</div>';
        var submit = document.getElementById('reset-quiz-submit');
        if (submit) submit.disabled = true;
        return false;
    }

    // Pick 3 fresh random indices every open. With 12-word seeds we still
    // have 220 distinct combinations, so muscle memory cannot precompute.
    var picks = _resetPickIndices(words.length, Math.min(3, words.length));
    _resetState.indices = picks;
    _resetState.answers = picks.map(function (i) { return String(words[i - 1] || '').trim().toLowerCase(); });

    var html = '';
    for (var r = 0; r < picks.length; r++) {
        var pos = picks[r];
        html += '<div class="reset-quiz-row">' +
                  '<div class="reset-quiz-label">Word #' + pos + '</div>' +
                  '<input type="text" class="reset-quiz-input" id="reset-quiz-input-' + r + '" ' +
                    'autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" ' +
                    'placeholder="word ' + pos + '">' +
                '</div>';
    }
    grid.innerHTML = html;
    var submitBtn = document.getElementById('reset-quiz-submit');
    if (submitBtn) submitBtn.disabled = false;
    return true;
}

function showResetModal() {
    _resetTeardown();
    var modal = document.getElementById('reset-modal');
    if (!modal) return;
    modal.classList.add('visible');

    // Reset phase visibility
    var quizPhase = document.getElementById('reset-phase-quiz');
    var coolPhase = document.getElementById('reset-phase-cooldown');
    if (quizPhase) quizPhase.classList.add('active');
    if (coolPhase) coolPhase.classList.remove('active');

    // Reset cooldown UI bits
    var timerEl = document.getElementById('reset-cooldown-timer');
    if (timerEl) timerEl.textContent = '60';
    var subEl = document.getElementById('reset-cooldown-sub');
    if (subEl) subEl.textContent = 'seconds remaining — you can still cancel';
    var destroyRow = document.getElementById('reset-destroy-row');
    if (destroyRow) destroyRow.classList.remove('armed');
    var destroyInput = document.getElementById('reset-destroy-input');
    if (destroyInput) { destroyInput.value = ''; destroyInput.disabled = false; }
    var execBtn = document.getElementById('reset-execute-btn');
    if (execBtn) { execBtn.disabled = true; execBtn.textContent = 'Erase Everything'; }

    // Build the quiz fresh — picks new random indices every open
    var ok = _resetBuildQuiz();
    if (ok) {
        var first = document.getElementById('reset-quiz-input-0');
        if (first) setTimeout(function () { first.focus(); }, 30);
    }
}

function hideResetModal() {
    var modal = document.getElementById('reset-modal');
    if (modal) modal.classList.remove('visible');
    _resetTeardown();
    // Blank the quiz inputs so words don't sit in the DOM
    for (var i = 0; i < 3; i++) {
        var el = document.getElementById('reset-quiz-input-' + i);
        if (el) el.value = '';
    }
    var destroyInput = document.getElementById('reset-destroy-input');
    if (destroyInput) destroyInput.value = '';
}

function _resetSubmitQuiz() {
    if (!_resetState.indices.length) return;
    var errEl = document.getElementById('reset-quiz-error');
    var allMatch = true;
    var firstBad = -1;
    for (var i = 0; i < _resetState.indices.length; i++) {
        var input = document.getElementById('reset-quiz-input-' + i);
        var typed = input ? String(input.value || '').trim().toLowerCase() : '';
        var expected = _resetState.answers[i] || '';
        var ok = (typed.length > 0) && (typed === expected);
        if (input) input.classList.toggle('bad', !ok);
        if (!ok) {
            allMatch = false;
            if (firstBad === -1) firstBad = i;
        }
    }

    if (!allMatch) {
        // Hard abort — do not allow retry, do not advance. The user must
        // dismiss the modal and re-open it (which re-randomizes indices).
        _resetState.quizPassed = false;
        if (errEl) {
            errEl.textContent = 'Backup verification failed. Reset canceled.';
            errEl.style.display = 'block';
        }
        var submit = document.getElementById('reset-quiz-submit');
        if (submit) { submit.disabled = true; submit.textContent = 'Reset Canceled'; }
        // Auto-close after a moment so the user sees the failure
        setTimeout(function () { hideResetModal(); }, 1800);
        return;
    }

    // Quiz passed — drop the mnemonic copies and advance to cooldown.
    _resetState.quizPassed = true;
    _resetState.answers = [];
    _resetAdvanceToCooldown();
}

function _resetAdvanceToCooldown() {
    var quizPhase = document.getElementById('reset-phase-quiz');
    var coolPhase = document.getElementById('reset-phase-cooldown');
    if (quizPhase) quizPhase.classList.remove('active');
    if (coolPhase) coolPhase.classList.add('active');

    // Cooldown duration — halved from 60s to 30s for the final 1.0 build.
    // Rationale: quiz gate + typed DESTROY phrase already provide two
    // independent barriers, so the cooldown is the third. 30s is long
    // enough to interrupt a muscle-memory click-through but short enough
    // to not feel like the device is broken.
    var seconds = 30;
    var timerEl = document.getElementById('reset-cooldown-timer');
    var subEl = document.getElementById('reset-cooldown-sub');
    if (timerEl) timerEl.textContent = String(seconds);

    if (_resetState.intervalId) clearInterval(_resetState.intervalId);
    _resetState.intervalId = setInterval(function () {
        seconds--;
        if (timerEl) timerEl.textContent = String(Math.max(0, seconds));
        if (seconds <= 0) {
            clearInterval(_resetState.intervalId);
            _resetState.intervalId = null;
            _resetState.cooldownComplete = true;
            if (subEl) subEl.textContent = 'cooldown complete — destruction phrase required';
            var destroyRow = document.getElementById('reset-destroy-row');
            if (destroyRow) destroyRow.classList.add('armed');
            var destroyInput = document.getElementById('reset-destroy-input');
            if (destroyInput) { destroyInput.disabled = false; destroyInput.focus(); }
        }
    }, 1000);
}

function _resetCheckDestroy() {
    var input = document.getElementById('reset-destroy-input');
    var btn = document.getElementById('reset-execute-btn');
    if (!input || !btn) return;
    // Case-sensitive — "destroy", "Destroy", "DESTROY " all fail.
    var ok = _resetState.cooldownComplete && (input.value === 'DESTROY');
    _resetState.destroyArmed = ok;
    btn.disabled = !ok;
}

async function doFactoryReset() {
    // Defense in depth — even if the button somehow gets clicked while
    // disabled (extension, devtools, automation), refuse unless every gate
    // is satisfied: quiz passed, cooldown elapsed, DESTROY typed exactly.
    if (!_resetState.quizPassed) { showStatus('Reset blocked: backup quiz not passed.', 'error'); return; }
    if (!_resetState.cooldownComplete) { showStatus('Reset blocked: cooldown still running.', 'error'); return; }
    if (!_resetState.destroyArmed) { showStatus('Reset blocked: type DESTROY exactly.', 'error'); return; }

    // SURGICAL VAULT WIPE:
    //   DESTROYS: master seed, codex notes, cipher passphrases, settings
    //   PRESERVES: Transfer Drive (.7z backups, .psbt exports) — NEVER touched
    clearStatus();
    var btn = document.getElementById('reset-execute-btn');
    var cancelBtn = document.querySelector('.reset-modal-actions .btn-secondary');
    if (btn) { btn.disabled = true; btn.textContent = 'Shredding vault...'; }
    if (cancelBtn) cancelBtn.disabled = true;
    // Show live feedback in the status area while polling
    showStatus('Waiting for OS to securely shred the vault contents... Transfer drive backups will be preserved.', 'info');

    try {
        var result = await window.SafeKeepOS.factoryReset();
        // Full session wipe: zero DOM remnants, clipboard, JS caches
        if (typeof _fullSessionWipe === 'function') _fullSessionWipe();
        // Clear the hardware-wallet lock so the user can generate a new seed
        // in this same session without rebooting.
        vaultInitialized = false;
        hideResetModal();
        if (btn) btn.textContent = 'Erase Everything';
        if (cancelBtn) cancelBtn.disabled = false;
        showStatus('Vault wiped. Seed, notes, and passphrases shredded. Transfer drive preserved.', 'success');
        transitionToWelcome();
    } catch (err) {
        if (btn) { btn.disabled = false; btn.textContent = 'Erase Everything'; }
        if (cancelBtn) cancelBtn.disabled = false;
        hideResetModal();
        showStatus('Factory reset FAILED: ' + err.message, 'error');
    }
}


