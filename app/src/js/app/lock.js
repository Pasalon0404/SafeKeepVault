// ============================================================
// VOLATILE WORKSPACE — Lock / Unlock / Temporary Seed
// ============================================================

var _vaultVolatile = false;     // true when a temporary (non-master) seed is loaded
var _vtmpWordCount = 24;
var _vtmpQrScanner = null;
var _vtmpSelectedAC = -1;

/* What would be lost if the app closed or locked now, in words. */
function _unsavedWork() {
    var out = [];
    try { if (_codexUnsaved()) out.push('a note'); } catch (_) {}
    try { if (_cipherUnsaved()) out.push('a passphrase'); } catch (_) {}
    try { if (_tfaAccounts.some(function (a) { return !a.committed; })) out.push('scanned 2FA accounts'); } catch (_) {}
    return out;
}

/* Ask before an action that would lose unsaved work. true = go ahead. */
function _okToLoseUnsaved(action) {
    var w = _unsavedWork();
    return !w.length || confirm('Not saved yet: ' + w.join(', ') + '.\n\n' + action + ' anyway? It will be lost.');
}

/**
 * Lock the vault: zero session, show overlay. auto: Auto-Lock, which has
 * already shown its own warning.
 */
function vaultLock(auto) {
    if (auto !== true && !_okToLoseUnsaved('Lock')) return;
    // CIRCUIT BREAKER: Ephemeral boots never mounted the encrypted vault,
    // so there is literally nothing to "lock back into". Showing the
    // unlock overlay here would just dead-end the user against a password
    // field that can't unlock anything. Hard-block with a reassuring
    // message that tells them what to do next.
    //
    // EXCEPTION (boot drive): the true lock no longer needs a mounted vault.
    // The daemon's lock branch skips the unmount / luksClose (nothing is open),
    // clears EPHEMERAL_MODE and re-execs into the native unlock prompt, where
    // the user can choose the master vault. Closing Chromium also frees the
    // temporary seed from RAM. So on the boot drive, Lock is the way BACK to
    // the master seed from a Temporary session — no reboot needed. The old
    // hard block only remains where no daemon teardown exists (dev/website).
    var _trueLockAvailable = !!(window.SafeKeepOS && typeof window.SafeKeepOS.isBootDrive === 'function'
        && window.SafeKeepOS.isBootDrive() && typeof window.SafeKeepOS.lock === 'function');
    if (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot() && !_trueLockAvailable) {
        showStatus('The encrypted vault is unmounted during a Temporary session. Please reboot the device normally to access your saved vault.', 'error');
        return;
    }

    // Zero out seed session from memory
    if (window.SeedSession && window.SeedSession.clear) window.SeedSession.clear();
    if (window.SafeKeepOS && window.SafeKeepOS.clearPassphrase) window.SafeKeepOS.clearPassphrase();
    _vaultVolatile = false;
    try { _activePpName = null; _dashPpLibraryName = null; } catch (_) {}

    // Wipe dashboard identity, including the seed-derived Seed Nickname.
    try { var _nnEl = document.getElementById('dash-vault-fingerprint'); if (_nnEl) _nnEl.textContent = '--------'; var _nnChip = document.getElementById('dash-vfp-cc'); if (_nnChip) _nnChip.setAttribute('data-empty', 'true'); } catch (_) {}
    var fpEl = document.getElementById('dash-fingerprint');
    if (fpEl) fpEl.textContent = '--------';
    var idEl = document.getElementById('dash-identity-label');
    if (idEl) idEl.textContent = 'Master Seed Active';
    var wcEl = document.getElementById('dash-word-count');
    if (wcEl) wcEl.textContent = '-- words loaded into RAM';

    // ── Wipe volatile session UI state ──
    // Clear temp passphrase field so it doesn't leak into the next session
    var ppEl = document.getElementById('vtmp-passphrase');
    if (ppEl) ppEl.value = '';
    // Clear master unlock password field
    var muPw = document.getElementById('vault-unlock-pw');
    if (muPw) muPw.value = '';
    // Reset the temp seed word grid to blank
    if (typeof vtmp_clearAll === 'function') vtmp_clearAll();
    // Seed storage backup check: clear the typed words, stop the camera.
    try { if (typeof ssSettingsCancel === 'function') ssSettingsCancel(); } catch (_) {}

    // Drop the Message Signer (THE WITNESS) per-session cache so a
    // locked-then-reopened vault never resurfaces the prior seed's
    // signed message / derivation path / signature.
    if (typeof auth_clearState === 'function') auth_clearState();
    try { _authDerivedKey = null; } catch (_) {}
    try { _authDerivedAddress = ''; } catch (_) {}
    try { _authLastSignature = ''; } catch (_) {}

    // Clear the DASHBOARD passphrase input + applied-state flags.
    // Without this block the UI silently desyncs from the derivation
    // engine after a lock/unlock cycle: SeedSession.clear() +
    // SafeKeepOS.clearPassphrase() above correctly drop the passphrase
    // from RAM, but the dashboard's local UI state stays as if the
    // passphrase were still "applied" — dash-pp-input keeps its
    // stale text and pp_config._passphraseActive stays true, so
    // _dash_updatePassphraseButtons() (L13011, the function that
    // decides Apply-vs-Cancel button visibility from
    // pp_config._passphraseActive at line 13017) paints the red 'x'
    // Cancel button on the next render even though the engine has
    // already reverted to the base seed fingerprint. Mirrors the
    // relevant subset of dash_clearPassphrase() at line 13102.
    var dashPpInput = document.getElementById('dash-pp-input');
    if (dashPpInput) {
        dashPpInput.value = '';
        // Also reset the Show/Hide visibility toggle so the next
        // session doesn't open with the input in revealed-text mode.
        dashPpInput.type = 'password';
    }
    if (typeof pp_config !== 'undefined') {
        pp_config._passphraseActive = false;
        pp_config._lastAppliedFP = '';
        pp_config._lastAppliedPassphrase = '';
    }
    if (typeof _dash_updatePassphraseButtons === 'function') {
        _dash_updatePassphraseButtons();
    }

    // Update sidebar
    if (typeof _globalSeedStatusUpdate === 'function') _globalSeedStatusUpdate();

    // Clear the storage firewall: un-hides vault save/export buttons and
    // dismisses the persistent "Temporary Seed Active" warning banner now
    // that no volatile seed is in RAM.
    if (typeof _updateVolatileFirewall === 'function') _updateVolatileFirewall();

    // ── TRUE CRYPTOGRAPHIC LOCK (boot drive only) ──
    // The JS clears above are best-effort only: the mnemonic/passphrase live as
    // immutable strings in the V8 heap (and sessionStorage) that JavaScript
    // cannot zero. The ONLY reliable purge is to destroy the process. On the
    // real boot drive we hand off to the daemon: drop POWER_ACTION=lock and
    // close Chromium → daemon unmounts the vault + cryptsetup luksClose (evicts
    // the dm-crypt key) → daemon re-execs the boot script (Chromium already
    // exited, so its V8 heap is freed) → native zenity unlock prompt. See
    // SafeKeepOS.lock().
    if (window.SafeKeepOS && typeof window.SafeKeepOS.isBootDrive === 'function'
        && window.SafeKeepOS.isBootDrive() && typeof window.SafeKeepOS.lock === 'function') {
        _lockShowTeardown();
        document.getElementById('vault-lock-overlay').style.display = 'block';
        console.log('[VAULT] True lock initiated — evicting LUKS keys + tearing down session.');
        // lock() drops POWER_ACTION=lock, CONFIRMS it landed on disk, then closes
        // Chromium. It resolves false ONLY if the signal could not be confirmed —
        // in which case we must NOT leave the user staring at a stuck "Locking…"
        // panel (Chromium stays open), and we must surface that the lock didn't
        // take so they can retry. A failed lock never powers the box off.
        Promise.resolve()
            .then(function () { return window.SafeKeepOS.lock(); })
            .then(function (ok) {
                if (ok === false) {
                    console.error('[VAULT] lock signal not confirmed — session NOT torn down.');
                    showStatus('Lock failed: could not hand the lock signal to the daemon. Your session is unchanged — please try Lock again.', 'error');
                    _lockShowChoice();
                }
                // ok === true → Chromium is closing; the daemon takes over.
            })
            .catch(function (e) {
                console.error('[VAULT] lock() error:', e);
                showStatus('Lock error: ' + (e && e.message ? e.message : e) + '. Your session is unchanged — please try again.', 'error');
                _lockShowChoice();
            });
        return;
    }

    // Dev host / website fallback: no daemon to tear down the process, so just
    // show the lock overlay choice screen (legacy behavior).
    _lockShowChoice();
    document.getElementById('vault-lock-overlay').style.display = 'block';

    console.log('[VAULT] Session locked (UI overlay; no boot-drive teardown available).');
}

// ---- Lock Modal Panel Management ----
var _vaultUnlockQrScanner = null;

function _lockHideAllPanels() {
    // Kill any active QR scanners before switching panels (prevents zombie loops)
    if (window.SKScanner && SKScanner.stopAll) SKScanner.stopAll();
    document.getElementById('vault-lock-choice').style.display = 'none';
    document.getElementById('vault-master-unlock-panel').style.display = 'none';
    document.getElementById('vault-temp-seed-panel').style.display = 'none';
    var td = document.getElementById('vault-lock-teardown');
    if (td) td.style.display = 'none';
}

function _lockShowChoice() {
    _lockHideAllPanels();
    document.getElementById('vault-lock-choice').style.display = 'block';
}

// Boot-drive true-lock: show the "Locking…" teardown message while the daemon
// evicts keys + restarts the session into the native unlock prompt.
function _lockShowTeardown() {
    _lockHideAllPanels();
    var td = document.getElementById('vault-lock-teardown');
    if (td) td.style.display = 'block';
}

/**
 * Show the master vault password entry panel.
 */
function vaultShowMasterUnlock() {
    _lockHideAllPanels();
    document.getElementById('vault-master-unlock-panel').style.display = 'block';
    document.getElementById('vault-unlock-password').value = '';
    document.getElementById('vault-unlock-status').textContent = '';
    document.getElementById('vault-unlock-status').className = 'rst-status';
    document.getElementById('vault-unlock-btn').disabled = false;
    setTimeout(function() { document.getElementById('vault-unlock-password').focus(); }, 50);
}

function vaultHideMasterUnlock() {
    vaultUnlockStopQR();
    document.getElementById('vault-unlock-password').value = '';
    _lockShowChoice();
}

/**
 * Decrypt the master vault in-place using the entered password.
 * On success, dismiss the overlay and restore the dashboard — no redirect.
 */
async function vaultDoMasterUnlock() {
    var passwordEl = document.getElementById('vault-unlock-password');
    var statusEl = document.getElementById('vault-unlock-status');
    var btn = document.getElementById('vault-unlock-btn');
    var password = (passwordEl.value || '').trim();

    if (!password) {
        statusEl.textContent = 'Enter the encrypted drive password.';
        statusEl.className = 'rst-status invalid';
        passwordEl.focus();
        return;
    }

    btn.disabled = true;
    statusEl.textContent = 'Decrypting\u2026';
    statusEl.className = 'rst-status';
    _vaultVolatile = false;

    try {
        // SafeKeepOS.boot() accepts an optional password to unlock the encrypted partition.
        // On the real boot drive, this triggers LUKS + seed decryption.
        var bootResult = await window.SafeKeepOS.boot(password);
        if (bootResult && (bootResult.state === 'loaded' || bootResult.state === 'dashboard') && bootResult.seed) {
            // Success: dismiss overlay and restore active dashboard in-place
            document.getElementById('vault-lock-overlay').style.display = 'none';
            passwordEl.value = '';

            // Repopulate the dashboard identity card
            var seedData = bootResult.seed;
            document.getElementById('dash-fingerprint').textContent = seedData.fingerprint || '--------';
            var wc = seedData.wordCount || (seedData.mnemonic ? seedData.mnemonic.trim().split(/\s+/).length : '??');
            document.getElementById('dash-word-count').textContent = wc + ' words loaded into RAM';
            document.getElementById('dash-identity-label').textContent = 'Master Seed Active';
            // Seed Nickname — seed-derived (SHA-256 of the mnemonic), so the
            // same seed words reproduce the same 3-word phrase on any build.
            _updateDashVaultFingerprint(seedData && seedData.mnemonic ? seedData.mnemonic : '');

            // Restore passphrase if present
            var pp = window.SafeKeepOS.getPassphrase ? window.SafeKeepOS.getPassphrase() : '';
            if (pp) document.getElementById('dash-pp-input').value = pp;

            // Ensure dashboard is visible (it should already be showing from before lock)
            document.getElementById('state-dashboard').style.display = 'block';
            document.getElementById('state-welcome').style.display = 'none';

            // Disable Amnesia Mode + ephemeral flag — the user has
            // transitioned to a real persistent session backed by disk.
            if (typeof setAmnesiaMode === 'function') setAmnesiaMode(false);
            _ephemeralSessionActive = false;

            // Update sidebar indicator + settings lock button
            _globalSeedStatusUpdate();
            _updateSettingsLockBtn();
            _updateVolatileFirewall();
            if (typeof _updateAmnesiaBadge === 'function') _updateAmnesiaBadge();

            showStatus('Master vault unlocked.', 'success');
            console.log('[VAULT] Master vault decrypted in-place. Session restored.');
        } else {
            // No seed found on disk after decrypt — seed may have been wiped
            statusEl.textContent = 'No master seed found on disk. The vault may be empty.';
            statusEl.className = 'rst-status invalid';
            btn.disabled = false;
        }
    } catch (err) {
        statusEl.textContent = 'Decrypt failed: ' + (err.message || 'Unknown error');
        statusEl.className = 'rst-status invalid';
        btn.disabled = false;
        passwordEl.focus();
    }
}

/**
 * QR scanner for drive password (reads text QR and fills password field).
 */
async function vaultUnlockScanQR() {
    if (!window.SKScanner) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('vault-unlock-qr-area');
    if (_vaultUnlockQrScanner) { _vaultUnlockQrScanner.stop(); _vaultUnlockQrScanner = null; }
    area.style.display = 'block';
    try {
        _vaultUnlockQrScanner = SKScanner.create('vault-unlock-qr-reader', vaultUnlockStopQR);
        await _vaultUnlockQrScanner.start({ fps: 10 }, function(text, binaryData) {
            vaultUnlockStopQR();
            // Route through universal QR parser (shared/qr-parser.js).
            // For plain-text password QRs this is a transparent passthrough;
            // a scanned SeedQR would be converted to a mnemonic string.
            var parsed = window.QRParser
                ? window.QRParser.parseQRScan(text, binaryData)
                : text;
            if (parsed) {
                document.getElementById('vault-unlock-password').value = parsed.trim();
                document.getElementById('vault-unlock-status').textContent = 'Password scanned from QR.';
                document.getElementById('vault-unlock-status').className = 'rst-status valid';
            }
        });
    } catch (err) { area.style.display = 'none'; }
}

function vaultUnlockStopQR() {
    if (_vaultUnlockQrScanner) { _vaultUnlockQrScanner.stop(); _vaultUnlockQrScanner = null; }
    var a = document.getElementById('vault-unlock-qr-area');
    if (a) a.style.display = 'none';
}

/**
 * Show the temporary seed entry panel inside the lock modal.
 */
function vaultShowTempSeed() {
    _lockHideAllPanels();
    document.getElementById('vault-temp-seed-panel').style.display = 'block';
    _vtmpWordCount = 24;
    document.getElementById('vtmp-btn-12').classList.remove('active');
    document.getElementById('vtmp-btn-24').classList.add('active');
    vtmp_buildGrid(24);
}

function vaultHideTempSeed() {
    vtmp_stopQR();
    _lockShowChoice();
}

// ---- Temp Seed BIP-39 Grid (vtmp_*) ----
var _vtmpInputTimer = null;  // debounce handle for dictionary search + AC render

function vtmp_setWordCount(n) {
    _vtmpWordCount = n;
    document.getElementById('vtmp-btn-12').classList.toggle('active', n === 12);
    document.getElementById('vtmp-btn-24').classList.toggle('active', n === 24);
    vtmp_buildGrid(n);
}

function vtmp_buildGrid(count) {
    var grid = document.getElementById('vtmp-grid');
    grid.innerHTML = '';
    for (var i = 0; i < count; i++) {
        var cell = document.createElement('div');
        cell.className = 'rst-cell';
        cell.innerHTML =
            '<span class="rst-cell-num">' + (i + 1) + '</span>' +
            '<input type="text" id="vtmp-word-' + i + '" data-idx="' + i + '"' +
            ' spellcheck="false" autocomplete="off" autocapitalize="off"' +
            ' placeholder="word ' + (i + 1) + '">' +
            '<div class="rst-autocomplete" id="vtmp-ac-' + i + '"></div>';
        grid.appendChild(cell);
    }
    grid.querySelectorAll('input').forEach(function(input) {
        input.addEventListener('input', vtmp_onInput);
        input.addEventListener('keydown', vtmp_onKeydown);
        input.addEventListener('paste', vtmp_onPaste);
        input.addEventListener('blur', function() {
            var idx = parseInt(input.dataset.idx);
            setTimeout(function() { vtmp_hideAC(idx); }, 150);
            // Validate on blur — deferred from keystroke to avoid lag
            vtmp_validate();
        });
    });
    document.getElementById('vtmp-status').textContent = '';
    document.getElementById('vtmp-status').className = 'rst-status';
    document.getElementById('vtmp-load-btn').disabled = true;
    var first = document.getElementById('vtmp-word-0');
    if (first) setTimeout(function() { first.focus(); }, 50);
}

function vtmp_getWordlist() { return window.BtcMath?.wordlist || []; }

function vtmp_onInput(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var val = input.value.trim().toLowerCase();
    // Immediate: clear stale classes so typing never feels sticky
    input.classList.remove('valid', 'invalid');
    if (!val) { vtmp_hideAC(idx); clearTimeout(_vtmpInputTimer); return; }
    // Debounce the dictionary search + AC dropdown rebuild.
    // On slow USB-boot hardware the 2048-word filter plus the DOM
    // churn in vtmp_showAC was blocking the main thread on every
    // character. A 200 ms debounce lets fast typists queue keystrokes
    // without jank while still feeling responsive on pauses.
    clearTimeout(_vtmpInputTimer);
    _vtmpInputTimer = setTimeout(function() {
        // Re-read value — it may have changed during the debounce window
        var current = input.value.trim().toLowerCase();
        if (!current) { vtmp_hideAC(idx); return; }
        var wl = vtmp_getWordlist();
        if (!wl.length) return;
        var matches = wl.filter(function(w) { return w.startsWith(current); });
        if (matches.length === 1 && matches[0] === current) {
            // Exact match — mark valid, close dropdown
            input.classList.add('valid'); vtmp_hideAC(idx);
        } else if (matches.length > 0 && matches.length <= 8) {
            vtmp_showAC(idx, matches, current);
        } else {
            vtmp_hideAC(idx);
            if (current.length >= 2 && matches.length === 0) input.classList.add('invalid');
        }
    }, 200);
    // NOTE: vtmp_validate() intentionally NOT called here.
    // Checksum validation is deferred to blur, Tab, Enter, and Space
    // to eliminate per-keystroke lag on slower hardware.
}

function vtmp_onKeydown(e) {
    var input = e.target;
    var idx = parseInt(input.dataset.idx);
    var acEl = document.getElementById('vtmp-ac-' + idx);
    var items = acEl ? acEl.querySelectorAll('.rst-autocomplete-item') : [];

    // ── Tab / Enter: autocomplete + validate + advance ──
    // Shift+Tab is explicitly excluded — it falls through to the browser's
    // native reverse-tab so users can step backwards through seed inputs.
    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        if (acEl && acEl.style.display === 'block' && items.length > 0) {
            // Pick the highlighted item (or first if none highlighted)
            var selIdx = Math.max(0, _vtmpSelectedAC);
            var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
            if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); vtmp_hideAC(idx); }
        } else {
            // No dropdown visible — try single-match autocomplete
            var val = input.value.trim().toLowerCase();
            if (val) {
                var matches = vtmp_getWordlist().filter(function(w) { return w.startsWith(val); });
                if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        var next = document.getElementById('vtmp-word-' + (idx + 1));
        if (next) next.focus();
        _vtmpSelectedAC = -1;
        vtmp_validate();
        return;
    }

    // ── Space: accept first match if available, then advance ──
    if (e.key === ' ') {
        e.preventDefault();
        var val = input.value.trim().toLowerCase();
        if (val) {
            var wl = vtmp_getWordlist();
            var matches = wl.filter(function(w) { return w.startsWith(val); });
            if (matches.length === 1) { input.value = matches[0]; input.classList.remove('invalid'); input.classList.add('valid'); }
            else if (acEl && acEl.style.display === 'block' && items.length > 0) {
                var selIdx = Math.max(0, _vtmpSelectedAC);
                var pick = items[selIdx] && items[selIdx].dataset ? items[selIdx].dataset.word : null;
                if (pick) { input.value = pick; input.classList.remove('invalid'); input.classList.add('valid'); }
            }
        }
        vtmp_hideAC(idx);
        var next = document.getElementById('vtmp-word-' + (idx + 1));
        if (next) next.focus();
        _vtmpSelectedAC = -1;
        vtmp_validate();
        return;
    }

    // ── Arrow keys: navigate dropdown ──
    if (e.key === 'ArrowDown' && acEl && acEl.style.display === 'block') { e.preventDefault(); _vtmpSelectedAC = Math.min(_vtmpSelectedAC + 1, items.length - 1); vtmp_highlightAC(items); return; }
    if (e.key === 'ArrowUp' && acEl && acEl.style.display === 'block') { e.preventDefault(); _vtmpSelectedAC = Math.max(_vtmpSelectedAC - 1, 0); vtmp_highlightAC(items); return; }
    if (e.key === 'Escape') { vtmp_hideAC(idx); _vtmpSelectedAC = -1; }
}

function vtmp_onPaste(e) {
    var pasted = (e.clipboardData || window.clipboardData).getData('text').trim();
    var words = pasted.split(/\s+/).filter(function(w) { return w; });
    if (words.length >= 12) {
        e.preventDefault();
        if (words.length === 12 && _vtmpWordCount !== 12) vtmp_setWordCount(12);
        else if (words.length >= 24 && _vtmpWordCount !== 24) vtmp_setWordCount(24);
        setTimeout(function() {
            var count = Math.min(words.length, _vtmpWordCount);
            var wl = vtmp_getWordlist();
            for (var i = 0; i < count; i++) {
                var el = document.getElementById('vtmp-word-' + i);
                if (el) { el.value = words[i].toLowerCase(); el.classList.remove('valid', 'invalid'); el.classList.add(wl.includes(words[i].toLowerCase()) ? 'valid' : 'invalid'); }
            }
            vtmp_validate();
        }, 50);
    }
}

function vtmp_showAC(idx, matches, partial) {
    var acEl = document.getElementById('vtmp-ac-' + idx);
    if (!acEl) return;
    acEl.innerHTML = ''; _vtmpSelectedAC = 0;
    matches.forEach(function(word, mi) {
        var item = document.createElement('div');
        // First match gets .active — this is the "ghost" word that Tab will accept
        item.className = 'rst-autocomplete-item' + (mi === 0 ? ' active' : '');
        item.dataset.word = word;
        item.innerHTML = '<strong>' + word.slice(0, partial.length) + '</strong>' + word.slice(partial.length);
        item.addEventListener('mousedown', function(e) {
            e.preventDefault();
            var inp = document.getElementById('vtmp-word-' + idx);
            inp.value = word; inp.classList.remove('invalid'); inp.classList.add('valid');
            vtmp_hideAC(idx);
            var nxt = document.getElementById('vtmp-word-' + (idx + 1));
            if (nxt) nxt.focus();
            vtmp_validate();
        });
        acEl.appendChild(item);
    });
    acEl.style.display = 'block';
}
function vtmp_hideAC(idx) { var a = document.getElementById('vtmp-ac-' + idx); if (a) a.style.display = 'none'; }
function vtmp_highlightAC(items) { items.forEach(function(item, i) { item.classList.toggle('selected', i === _vtmpSelectedAC); }); }
function vtmp_clearAll() { vtmp_buildGrid(_vtmpWordCount); }

async function vtmp_scanQR() {
    if (!window.SKScanner) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('vtmp-qr-area');
    if (_vtmpQrScanner) { _vtmpQrScanner.stop(); _vtmpQrScanner = null; }
    area.style.display = 'block';
    try {
        _vtmpQrScanner = SKScanner.create('vtmp-qr-reader', vtmp_stopQR);
        await _vtmpQrScanner.start({ fps: 10 }, function(text, binaryData) {
            vtmp_stopQR();
            var words = sqr_wordsFromScan(text, binaryData);
            if (words && (words.length === 12 || words.length === 24)) {
                if (words.length !== _vtmpWordCount) vtmp_setWordCount(words.length);
                setTimeout(function() {
                    var wl = vtmp_getWordlist();
                    for (var i = 0; i < words.length; i++) {
                        var el = document.getElementById('vtmp-word-' + i);
                        if (el) { el.value = words[i].toLowerCase(); el.classList.remove('valid', 'invalid'); el.classList.add(wl.includes(words[i].toLowerCase()) ? 'valid' : 'invalid'); }
                    }
                    vtmp_validate();
                }, 50);
            }
        });
    } catch (err) { area.style.display = 'none'; }
}
function vtmp_stopQR() { if (_vtmpQrScanner) { _vtmpQrScanner.stop(); _vtmpQrScanner = null; } var a = document.getElementById('vtmp-qr-area'); if (a) a.style.display = 'none'; }

function vtmp_validate() {
    var wl = vtmp_getWordlist();
    var allFilled = true, allValid = true, words = [];
    for (var i = 0; i < _vtmpWordCount; i++) {
        var el = document.getElementById('vtmp-word-' + i);
        if (!el) continue;
        var val = el.value.trim().toLowerCase();
        if (!val) allFilled = false;
        else if (!wl.includes(val)) allValid = false;
        words.push(val);
    }
    var st = document.getElementById('vtmp-status');
    var btn = document.getElementById('vtmp-load-btn');
    if (!allFilled) {
        st.textContent = words.filter(function(w) { return w; }).length + ' / ' + _vtmpWordCount + ' words entered';
        st.className = 'rst-status'; btn.disabled = true; return;
    }
    if (!allValid) { st.textContent = 'One or more words are not valid.'; st.className = 'rst-status invalid'; btn.disabled = true; return; }
    var bip39 = window.BtcMath?.bip39;
    var mnemonic = words.join(' ');
    if (bip39 && bip39.validateMnemonic(mnemonic, wl)) {
        st.textContent = 'Valid mnemonic. Ready to load.'; st.className = 'rst-status valid'; btn.disabled = false;
    } else {
        st.textContent = 'Invalid checksum.'; st.className = 'rst-status invalid'; btn.disabled = true;
    }
}

/**
 * Load the temporary seed into RAM-only session with volatile flag.
 */
async function vtmp_loadTempSeed() {
    var words = [];
    for (var i = 0; i < _vtmpWordCount; i++) {
        var el = document.getElementById('vtmp-word-' + i);
        if (el) words.push(el.value.trim().toLowerCase());
    }
    var mnemonic = words.join(' ');
    var passphrase = document.getElementById('vtmp-passphrase')?.value || ''; // exact — BIP-39 passphrases are never trimmed

    try {
        var btc = window.BtcMath;
        if (!btc || !btc.bip39) throw new Error('BtcMath library not loaded.');
        if (!btc.bip39.validateMnemonic(mnemonic, btc.wordlist)) throw new Error('Invalid mnemonic checksum.');

        var seed = await btc.bip39.mnemonicToSeed(mnemonic, passphrase);
        var master = btc.HDKey.fromMasterSeed(seed);
        var fingerprint = master.fingerprint.toString(16).toUpperCase().padStart(8, '0');
        if (seed instanceof Uint8Array) seed.fill(0);

        // Set session with volatile flag
        window.SeedSession.set({
            type: 'seed', mnemonic: mnemonic, fingerprint: fingerprint,
            label: 'Temporary Seed', keyFormat: 'slip132', addressType: '84',
            wordCount: words.length, default: true
        });
        if (passphrase && window.SafeKeepOS.setPassphrase) {
            window.SafeKeepOS.setPassphrase(passphrase);
        }

        // CRITICAL: Set volatile flag
        _vaultVolatile = true;

        // Close overlay and transition
        document.getElementById('vault-lock-overlay').style.display = 'none';
        vtmp_clearAll();
        document.getElementById('vtmp-passphrase').value = '';

        transitionToDashboard({
            mnemonic: mnemonic, fingerprint: fingerprint,
            wordCount: words.length, diskVerified: true
        });

        // Override identity label for volatile
        document.getElementById('dash-identity-label').textContent = 'Temporary Seed Active';
        _globalSeedStatusUpdate();
        _updateVolatileFirewall();

        showStatus('Temporary Mode Active', 'success');
    } catch (err) {
        showStatus('Failed: ' + err.message, 'error');
    }
}

/**
 * Update the settings lock button visibility.
 *
 * Ephemeral boots never mount the encrypted vault — "Lock Session"
 * would just deposit the user into an unlock modal that can't unlock
 * anything. Hide the whole section and render a reassuring notice in
 * its place.
 */
function _updateSettingsLockBtn() {
    var section = document.getElementById('settings-lock-section');
    if (!section) return;

    var isEphemeral = (typeof _isEphemeralBoot === 'function') && _isEphemeralBoot();
    if (isEphemeral) {
        // Replace the section contents with a static informational block
        // the first time we hit this branch, and keep it hidden so the
        // button never becomes clickable again.
        if (!section.getAttribute('data-ephemeral-notice')) {
            section.setAttribute('data-ephemeral-notice', '1');
            // Restore the spacing/border that the empty placeholder lacks
            // so the hot-swap UI visually matches the other Device Options
            // sections (UI Display Scaling, Factory Reset, etc.).
            section.style.marginBottom   = '1.25rem';
            section.style.paddingBottom  = '1.25rem';
            section.style.borderBottom   = '1px solid var(--skb-border)';
            // Temporary-mode replacement: the old dead-end notice told the
            // user to reboot to rotate seeds. Task #89 swaps it for an
            // in-place hot-swap button that zeros RAM and routes back to
            // the Temporary Seed Ingest screen, so the user can cycle
            // between seeds without a full power-cycle. The encrypted
            // vault remains untouched — this is purely RAM rotation.
            section.innerHTML =
                '<h4 style="color: var(--skb-primary); margin: 0 0 0.5rem; font-family: var(--skb-mono); font-size: 0.9375rem; font-weight: 700; letter-spacing: 0.04em;">Temporary Session</h4>' +
                '<p style="color: var(--skb-text-muted); font-family: var(--skb-mono); font-size: 0.8125rem; margin: 0 0 1rem; line-height: 1.6;">' +
                'The encrypted vault is not unlocked in this session. ' +
                'Return to your master vault (you will re-enter its passphrase at the unlock prompt) ' +
                '— or load a fresh seed phrase in place. Either way the current RAM-only seed and every ' +
                'derived key, PSBT, and cached xpub are wiped from memory first.' +
                '</p>' +
                ((window.SafeKeepOS && typeof window.SafeKeepOS.lock === 'function')
                    ? '<button type="button" id="settings-return-master-btn" class="btn-danger" ' +
                      'style="border-color: var(--skb-primary); color: var(--skb-primary); margin-right: 0.5rem; margin-bottom: 0.5rem;" ' +
                      'onclick="vaultLock()">RETURN TO MASTER VAULT</button>'
                    : '') +
                '<button type="button" id="settings-hotswap-btn" class="btn-danger" ' +
                'style="border-color: var(--skb-primary); color: var(--skb-primary);" ' +
                'onclick="ephemeralHotSwapSeed()">LOAD NEW TEMPORARY SEED PHRASE</button>';
        }
        section.style.display = 'block';
        return;
    }

    // Normal boot: the redundant Lock Vault button has been removed from
    // Device Options (vaultLock() is still reachable from the lock-screen
    // path). Keep the empty placeholder hidden permanently so it neither
    // collapses the dropdown nor leaves a stray border.
    section.style.display = 'none';
}

/**
 * Storage Firewall: hide/disable all save-to-vault, backup, and export features
 * when a volatile session is active. Any UI that would write the volatile
 * seed (or data derived from it) to the encrypted partition is suppressed.
 *
 * Also toggles the persistent "Temporary Seed Active" warning banner on the
 * dashboard. The banner shows when a temp-seed-in-RAM session is active from
 * a NORMAL boot (_vaultVolatile && !_isEphemeralBoot()). During an ephemeral
 * boot the amnesia ghost badge already covers the messaging, so we suppress
 * the temp-seed banner to avoid double-warning.
 */
function _updateVolatileFirewall() {
    // Elements to HIDE entirely in volatile mode.
    //
    // SCOPING RULE (task #91): the firewall only suppresses UI that writes
    // to the *encrypted* vault partition. The plaintext exFAT Transfer
    // Drive is a separate, non-sensitive air-gap partition intended for
    // moving PSBTs, addresses, and logs in/out of SafeKeep — its
    // availability is deliberately decoupled from the LUKS vault. Hiding
    // the Transfer-Drive save buttons during a volatile or ephemeral
    // session stranded users with no way to export signed PSBTs, which
    // is the primary reason one boots into Temporary mode in the first
    // place. Only codex/reliquary writers (which target the encrypted
    // vault) remain on the hide list.
    //
    //   REGRESSION HISTORY — do not re-add the Transfer-Drive buttons
    //   without reading this note: #psbt-save-transfer-btn and
    //   #psbt-save-rawtx-transfer-btn write exclusively via
    //   window.vaultTransferDriveHandle (see psbtSaveToTransfer() and
    //   psbtSaveRawTx()). That handle is populated by archive_mount() →
    //   showDirectoryPicker() pointed at /media/safekeep-transfer, the
    //   plaintext exFAT partition. There is no code path by which these
    //   buttons can write to the encrypted vault, so they belong
    //   OUTSIDE the volatile firewall.
    var hideSelectors = [
        // NOTE: #codex-save-btn is intentionally NOT firewall-hidden. codex_init()
        // keeps it visible but disabled+relabeled in volatile sessions so the
        // control never silently vanishes. codex_save() still refuses to write.
        '#rlq-export-btn'                  // Reliquary "Export Backup" button (encrypted vault target)
        // NOTE: #settings-lock-section intentionally NOT suppressed —
        // user must be able to lock vault to exit a volatile session.
        // NOTE: #psbt-save-transfer-btn / #psbt-save-rawtx-transfer-btn
        // intentionally NOT suppressed — they write to the plaintext
        // Transfer Drive, not the encrypted vault. See scoping rule above.
    ];

    if (_vaultVolatile) {
        // Tag elements for CSS hiding
        hideSelectors.forEach(function(sel) {
            var el = document.querySelector(sel);
            if (el) el.setAttribute('data-volatile-hidden', '1');
        });
        console.log('[VOLATILE] Storage firewall ACTIVE — disk writes blocked.');
    } else {
        // Restore everything
        document.querySelectorAll('[data-volatile-hidden]').forEach(function(el) {
            el.removeAttribute('data-volatile-hidden');
        });
    }

    // ---- Persistent temp-seed warning banner ----
    // Show whenever a volatile session is active from a NORMAL boot.
    // Ephemeral boots already surface the amnesia ghost badge, so skip.
    var tempBanner = document.getElementById('temp-seed-warning-banner');
    if (tempBanner) {
        var isEphemeral = (typeof _isEphemeralBoot === 'function') && _isEphemeralBoot();
        tempBanner.style.display = (_vaultVolatile && !isEphemeral) ? 'block' : 'none';
    }

    // Re-evaluate the settings lock section so it picks up ephemeral notice
    if (typeof _updateSettingsLockBtn === 'function') _updateSettingsLockBtn();

    // Re-evaluate the amnesia ghost badge (handles ephemeral sub-text swap)
    if (typeof _updateAmnesiaBadge === 'function') _updateAmnesiaBadge();
}

