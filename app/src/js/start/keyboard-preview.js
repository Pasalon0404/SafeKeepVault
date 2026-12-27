// Fallback for non-Vite preview: stub SeedSession and SafeKeepOS if modules didn't load.
// =============================================
// GLOBAL ENTER-KEY SAFETY NET
// Prevents the browser from interpreting Enter
// as an implicit form submission on ANY input,
// select, or textarea (except multiline textareas
// where Enter is expected for newlines).
// This is the nuclear defense against phantom reloads.
// =============================================
document.addEventListener('keydown', function(evt) {
    if (evt.key !== 'Enter') return;
    var tag = evt.target.tagName;
    // Allow Enter in <textarea> for normal line breaks
    if (tag === 'TEXTAREA') return;
    // Block Enter on <input> and <select> to prevent implicit navigation
    if (tag === 'INPUT' || tag === 'SELECT') {
        evt.preventDefault();
    }
}, true);  // useCapture: true — fires BEFORE any tool-specific handler

// =============================================
// GLOBAL ESCAPE-KEY KIOSK ESCAPE HATCH
// ---------------------------------------------
// Context: SafeKeep runs in Chromium kiosk mode (no browser
// chrome, no back button, no address bar). When the dashboard
// sidebar layout doesn't fit at the active UI scale (raw
// viewport_width < 1100 * scale — see html.skb-sidebar-fits in
// the stylesheet), the sidebar is hidden, so once a user opens a
// tool they have no visible way to navigate back to the
// dashboard — they are trapped inside whatever tool they opened.
//
// Fix: a global Escape-key listener that routes back to the
// dashboard via the existing showState() router. Entirely
// keyboard-driven — no new buttons, no HTML changes, no
// visual back-nav affordances. Users running the full-width
// desktop layout still have the sidebar and are unaffected.
//
// Cooperative gating — THE TRICKY PART:
//   1. Only fires when body.tool-active is set. On the welcome
//      screen and dashboard itself, Escape does nothing (no
//      trap to escape from).
//   2. Only fires with a bare Escape press — any modifier
//      (Ctrl/Alt/Meta/Shift) is ignored so we never steal
//      power-user keyboard shortcuts.
//   3. Yields to open autocomplete dropdowns. Several tools
//      (seed-restore, xpub-recover, vault-template,
//      passphrase-template) have local Escape handlers that
//      close their AC menu but DO NOT call stopPropagation().
//      Without this guard a single Escape would simultaneously
//      close the dropdown AND navigate home — disorienting.
//      We query every [id*="-ac-"] element and bail if any
//      has display !== 'none'. Net UX: one Escape closes the
//      dropdown; a second Escape navigates home.
//
// useCapture: true so we fire BEFORE the tool-local handlers
// and can make the yield decision up-front. preventDefault()
// is only called on the branch that actually navigates, so
// the AC handlers still see the event when we yield.
// =============================================
document.addEventListener('keydown', function(evt) {
    if (evt.key !== 'Escape') return;
    // Bail on any modifier — don't steal power-user shortcuts
    if (evt.ctrlKey || evt.altKey || evt.metaKey || evt.shiftKey) return;
    // Only active while a tool is open (welcome + dashboard exempt)
    if (!document.body.classList.contains('tool-active')) return;
    // Yield to any open autocomplete dropdown (rst-ac-, xrr-ac-,
    // vtmp-ac-, ptmp-ac-, etc.) — let its local handler close it first
    var acList = document.querySelectorAll('[id*="-ac-"]');
    for (var i = 0; i < acList.length; i++) {
        var style = window.getComputedStyle(acList[i]);
        if (style.display !== 'none') return;
    }
    // Yield to an open overlay (file picker, Draw my SeedQR, COLDCARD
    // import): its own Escape closes it, and the tool stays open.
    if (document.querySelector('#skfp-overlay, #sqrd-overlay, #ccb-import-overlay')) return;
    // No seed loaded: home is the welcome screen, as for the sidebar link.
    if (typeof sidebar_goHome === 'function') {
        evt.preventDefault();
        sidebar_goHome();
        return;
    }
    // Hardware-only signing has no dashboard to return to (no seed).
    if (typeof _psbtHwMode !== 'undefined' && _psbtHwMode && typeof psbtBackToDashboard === 'function') {
        evt.preventDefault();
        psbtBackToDashboard();
        return;
    }
    // Defensive guard: showState must exist before we navigate
    if (typeof showState === 'function') {
        evt.preventDefault();
        showState('state-dashboard');
    }
}, true);  // useCapture: true — fires BEFORE tool-local Escape handlers

// =============================================
// Kiosk Keyboard Lockdown + Dashboard Shortcuts
// ---------------------------------------------
// One unified keydown handler for:
//   • Browser-level F-key suppression (F1 help, F5 reload, F7 caret,
//     F12 devtools). preventDefault() may not stop every browser-native
//     action — kiosk Chromium is launched with flags that disable most
//     of these — but layering preventDefault here is belt-and-suspenders.
//   • Numeric shortcuts 1/2/3 → core dashboard tools, gated to BOTH:
//       (a) the dashboard being currently visible, AND
//       (b) focus NOT inside an input/textarea/select/contenteditable.
//     Both gates must pass; otherwise the keystroke falls through to
//     normal text-input handling so users can type "1" / "2" / "3" into
//     any form field.
//   • Arrow-key spatial navigation across dashboard tool tiles. Uses
//     bounding-rect geometry so the grid layout (whatever the column
//     count happens to be) is respected — Up/Down moves to the closest
//     tile vertically, Left/Right horizontally.
//
// Tab and Enter are NOT intercepted: native browser behavior already
// walks focus through every focusable element with Tab and triggers
// click() on Enter for buttons / [role="button"]. Overriding either
// would risk breaking the seed-word grid Shift+Tab navigation
// (task #86) and the autocomplete Enter-to-select handlers.
// =============================================
(function _installKioskKeyboard() {
    var FN_BLOCK = { F1: 1, F5: 1, F7: 1, F12: 1 };

    function _isOnDashboard() {
        var el = document.getElementById('state-dashboard');
        if (!el) return false;
        // tool-active body class is the canonical "we left the dashboard"
        // signal; checking display alone misses the case where the
        // dashboard sidebar is visible but the tool fills the workspace.
        if (document.body.classList.contains('tool-active')) return false;
        return el.style.display !== 'none';
    }

    function _focusIsInInput() {
        var ae = document.activeElement;
        if (!ae) return false;
        var tag = (ae.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (ae.isContentEditable) return true;
        return false;
    }

    // Spatial-grid arrow navigation. Given the currently focused tile
    // (or first tile if focus is elsewhere), find the nearest tile in
    // the requested direction by Manhattan distance, biasing strongly
    // along the axis of motion. Returns the chosen element or null.
    function _findGridNeighbour(current, allTiles, direction) {
        if (!current || !allTiles.length) return allTiles[0] || null;
        var rect = current.getBoundingClientRect();
        var cx = rect.left + rect.width / 2;
        var cy = rect.top  + rect.height / 2;
        var best = null, bestScore = Infinity;
        for (var i = 0; i < allTiles.length; i++) {
            var el = allTiles[i];
            if (el === current) continue;
            var r = el.getBoundingClientRect();
            // Skip non-rendered tiles (display:none → 0×0 rect)
            if (r.width === 0 && r.height === 0) continue;
            var rcx = r.left + r.width / 2;
            var rcy = r.top  + r.height / 2;
            var dx = rcx - cx, dy = rcy - cy;
            var inDir = false, score = Infinity;
            // 5px threshold prevents same-row/column tiles from registering
            // as "above" or "below" each other under sub-pixel layout drift.
            if (direction === 'ArrowDown')  { inDir = dy > 5;  score = Math.abs(dx) * 2 + dy; }
            if (direction === 'ArrowUp')    { inDir = dy < -5; score = Math.abs(dx) * 2 - dy; }
            if (direction === 'ArrowRight') { inDir = dx > 5;  score = Math.abs(dy) * 2 + dx; }
            if (direction === 'ArrowLeft')  { inDir = dx < -5; score = Math.abs(dy) * 2 - dx; }
            if (inDir && score < bestScore) { best = el; bestScore = score; }
        }
        return best;
    }

    document.addEventListener('keydown', function(evt) {
        var k = evt.key;

        // 1. Block browser F-keys unconditionally. Always preventDefault,
        //    even when focus is in an input — none of these keys produce
        //    text and we never want their browser-native behavior to fire.
        if (FN_BLOCK[k]) {
            evt.preventDefault();
            return;
        }

        // 2. Numeric shortcuts — DASHBOARD-ONLY, NON-INPUT-FOCUS-ONLY.
        if ((k === '1' || k === '2' || k === '3')
            && !evt.ctrlKey && !evt.altKey && !evt.metaKey && !evt.shiftKey) {
            // Both gates must pass: dashboard visible, AND focus
            // is not in any text-input surface.
            if (_isOnDashboard() && !_focusIsInInput()) {
                evt.preventDefault();
                if (k === '1' && typeof openPsbtSigner === 'function') {
                    openPsbtSigner();
                } else if (k === '2' && typeof showState === 'function') {
                    showState('state-armory');
                } else if (k === '3' && typeof showState === 'function') {
                    showState('state-archive');
                }
                return;
            }
            // Otherwise fall through — let the keystroke reach inputs.
        }

        // 3. Arrow-key spatial navigation across dashboard tiles.
        //    Same dashboard-only gate; modifiers always pass through.
        if ((k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight')
            && !evt.ctrlKey && !evt.altKey && !evt.metaKey && !evt.shiftKey) {
            if (!_isOnDashboard() || _focusIsInInput()) return;
            // Tiles eligible for arrow navigation: every tool card the
            // user can click into, plus the fingerprint badge (which
            // doubles as a Lock Vault shortcut — task #132).
            var tiles = Array.prototype.slice.call(document.querySelectorAll(
                '#state-dashboard .dash-tool-card, ' +
                '#state-dashboard .dash-fingerprint-badge'
            ));
            // Filter out tiles inside collapsed <details> drawers so
            // arrow keys can't focus an off-screen tile.
            tiles = tiles.filter(function(el) {
                var r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            });
            if (!tiles.length) return;

            var current = document.activeElement;
            // If nothing on the dashboard is focused yet, pull focus to
            // the first visible tile on any arrow press — giving the user
            // a foothold to start navigating.
            if (tiles.indexOf(current) === -1) {
                evt.preventDefault();
                tiles[0].focus();
                return;
            }
            var next = _findGridNeighbour(current, tiles, k);
            if (next) {
                evt.preventDefault();
                next.focus();
            }
        }
    }, true);  // useCapture: true — match the Escape handler's phase
})();

// =====================================================================
// Idle Timers — Vault Auto-Lock + OS Display Sleep (task #198)
// ---------------------------------------------------------------------
// Two configurable inactivity timers controlled from Device Options:
//
//   (1) Auto-Lock (in-app)      — countdown reset by user activity;
//                                 fires vaultLock() at expiry.
//   (2) Display Sleep (OS-side) — passes the chosen seconds to the
//                                 SafeKeepOS bridge (which translates
//                                 to `xset dpms 0 0 <seconds>` on the
//                                 live USB). The browser side never
//                                 actually times anything for sleep —
//                                 it only ferries the value across.
//
// Both inputs accept minutes; 0 disables the corresponding timer.
//
// State lives in window.skbIdleTimers — exposed globally so the
// inline oninput handlers on the two Device Options inputs can call
// into it without scope juggling.
//
// Persistence: localStorage key `safekeepIdleTimers` holds
//   { displaySleepMinutes: number, autoLockMinutes: number }
// — added to _RLQ_APP_SETTINGS_KEYS so the Encrypted Backup tool
// captures both values when the user backs up Application Settings.
//
// Throttling: the activity-event listeners (mousemove, keydown,
// touchstart, wheel) all funnel through a leading-edge throttle with
// a 1000ms window. The first event in any 1-second window resets the
// auto-lock countdown via setTimeout/clearTimeout; every subsequent
// event in that window is dropped without recomputation. This keeps
// raw event dispatch cheap (one boolean check + one timestamp diff)
// even under sustained 60 Hz mousemove streams, while still resetting
// the timer with sub-second responsiveness.
// =====================================================================
window.skbIdleTimers = (function _installIdleTimers() {
    var LS_KEY = 'safekeepIdleTimers';
    var DEFAULTS = { displaySleepMinutes: 10, autoLockMinutes: 15, autoOffMinutes: 30 };
    var IDLE_WARN_SEC = 60;   // on-screen countdown before Auto-Lock and Auto-Off
    var THROTTLE_MS = 1000;

    var state = { displaySleepMinutes: DEFAULTS.displaySleepMinutes,
                  autoLockMinutes:     DEFAULTS.autoLockMinutes,
                  autoOffMinutes:      DEFAULTS.autoOffMinutes };

    var _autoLockTimerId = null;   // fires the warning
    var _autoLockTickId  = null;   // 1 s countdown while the warning shows
    var _autoOffTimerId  = null;   // fires the warning
    var _autoOffTickId   = null;   // 1 s countdown while the warning shows
    var _lastActivity    = 0;

    function _persist() {
        try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
        catch (_) { /* kiosk private-mode may block — fail silently */ }
    }

    function _restore() {
        var raw = null;
        try { raw = localStorage.getItem(LS_KEY); } catch (_) { raw = null; }
        if (!raw) return;
        try {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.displaySleepMinutes === 'number' && parsed.displaySleepMinutes >= 0) {
                    state.displaySleepMinutes = parsed.displaySleepMinutes;
                }
                if (typeof parsed.autoLockMinutes === 'number' && parsed.autoLockMinutes >= 0) {
                    state.autoLockMinutes = parsed.autoLockMinutes;
                }
                if (typeof parsed.autoOffMinutes === 'number' && parsed.autoOffMinutes >= 0 && parsed.autoOffMinutes <= 240) {
                    state.autoOffMinutes = Math.floor(parsed.autoOffMinutes);
                }
            }
        } catch (_) { /* corrupt JSON — fall through to defaults */ }
    }

    // OS bridge — best-effort. The real backend (shared/boot.js on the
    // live USB) translates this into `xset dpms 0 0 <seconds>`. The dev
    // mock at the bottom of this file declares a no-op stub that just
    // logs the call so the dev console can verify the bridge is invoked
    // at the right moments.
    function _applyDisplaySleepToOS() {
        var seconds = (state.displaySleepMinutes > 0)
            ? Math.max(0, Math.min(240, state.displaySleepMinutes)) * 60
            : 0;  // 0 = disable DPMS entirely
        try {
            if (window.SafeKeepOS && typeof window.SafeKeepOS.setDisplaySleep === 'function') {
                window.SafeKeepOS.setDisplaySleep(seconds);
            }
        } catch (_) { /* bridge unavailable — host won't sleep, dev-only */ }
    }

    function _clearAutoLockTimer() {
        if (_autoLockTimerId !== null) {
            clearTimeout(_autoLockTimerId);
            _autoLockTimerId = null;
        }
        if (_autoLockTickId !== null) { clearInterval(_autoLockTickId); _autoLockTickId = null; }
        _removeWarning('sk-auto-lock-warning');
    }

    function _scheduleAutoLockTimer() {
        _clearAutoLockTimer();
        if (state.autoLockMinutes <= 0) return;  // 0 = disabled
        var totalSec = state.autoLockMinutes * 60;
        var warnSec = Math.min(IDLE_WARN_SEC, totalSec);
        _autoLockTimerId = setTimeout(function () { _showAutoLockWarning(warnSec); }, (totalSec - warnSec) * 1000);
    }

    // Wall-clock backstop. setTimeout counts only while the computer runs,
    // so if it ever slept (SafeKeep turns sleep off, but firmware can still
    // force it) the timer would resume where it paused and the vault would
    // stay open on wake. Every 5 s, compare the real time since the last
    // activity with the Auto-Lock setting; past it, lock now.
    function _checkAutoLockDeadline() {
        if (state.autoLockMinutes <= 0 || !_lastActivity) return;
        if (Date.now() - _lastActivity >= state.autoLockMinutes * 60 * 1000) {
            _lastActivity = Date.now();   // once per deadline, not every 5 s
            _clearAutoLockTimer();
            _fireAutoLock();
        }
    }

    // Is there anything to lock? A loaded seed, or an open vault: its notes,
    // passphrases and 2FA codes can be read with no seed loaded (a flash
    // drive that doesn't keep the seed).
    function _canLock() {
        var hasSeed = !!(window.SeedSession && window.SeedSession.get
                         && window.SeedSession.get() && window.SeedSession.get().mnemonic);
        if (hasSeed) return true;
        var os = window.SafeKeepOS;
        return !!(os && typeof os.isBootDrive === 'function' && os.isBootDrive())
            && !(typeof _isEphemeralBoot === 'function' && _isEphemeralBoot());
    }

    // Never lock in the middle of a restore or an OS update.
    function _busy() {
        return (typeof _updBusy !== 'undefined' && _updBusy)
            || (typeof rlq_commit === 'function' && !!rlq_commit._busy);
    }

    function _fireAutoLock() {
        _clearAutoLockTimer();
        _lastActivity = Date.now();   // once: the wall-clock check starts over
        if (_busy()) { _scheduleAutoLockTimer(); return; }
        if (!_canLock()) return;
        if (typeof vaultLock === 'function') {
            try { vaultLock(true); } catch (_) { /* swallow — defensive */ }
        }
    }

    function _showAutoLockWarning(seconds) {
        _autoLockTimerId = null;
        if (_busy()) { _scheduleAutoLockTimer(); return; }
        if (!_canLock()) return;
        var unsaved = typeof _unsavedWork === 'function' ? _unsavedWork() : [];
        _autoLockTickId = _showWarning('sk-auto-lock-warning', 'Locking in ', seconds,
            'No activity for a while, so SafeKeep will lock the vault (Auto-Lock). Move the mouse or press a key to keep it open.' +
            (unsaved.length ? ' Not saved yet: ' + unsaved.join(', ') + '.' : ''),
            'Keep Open', _fireAutoLock);
    }

    // ---- Auto-Off (Settings → Idle Timers) ----
    // After autoOffMinutes without mouse / keyboard / touch activity,
    // SafeKeep powers off (which also clears RAM), whether or not a seed
    // is loaded. A 60-second on-screen countdown comes first; any activity
    // cancels it. 0 = stay on. Only on the flash drive (file://): the
    // website demo has nothing to power off. With the browser closed (at
    // boot or after a lock), unlock-vault.sh's prompts time out instead.
    function _autoOffAvailable() {
        return window.location.protocol === 'file:' && !window.SKV_DEMO;
    }

    function _clearAutoOffTimer() {
        if (_autoOffTimerId !== null) { clearTimeout(_autoOffTimerId); _autoOffTimerId = null; }
        if (_autoOffTickId !== null) { clearInterval(_autoOffTickId); _autoOffTickId = null; }
        _removeWarning('sk-auto-off-warning');
    }

    function _removeWarning(id) {
        var ov = document.getElementById(id);
        if (ov) ov.remove();
    }

    function _scheduleAutoOffTimer() {
        _clearAutoOffTimer();
        if (state.autoOffMinutes <= 0 || !_autoOffAvailable()) return;   // 0 = stay on
        var totalSec = state.autoOffMinutes * 60;
        var warnSec = Math.min(IDLE_WARN_SEC, totalSec);
        _autoOffTimerId = setTimeout(function () { _showAutoOffWarning(warnSec); }, (totalSec - warnSec) * 1000);
    }

    function _showAutoOffWarning(seconds) {
        _autoOffTimerId = null;
        _autoOffTickId = _showWarning('sk-auto-off-warning', 'Turning off in ', seconds,
            'No activity for a while, so SafeKeep will power off and clear its memory (Auto-Off). Move the mouse or press a key to stay on.',
            'Stay On', _fireAutoOff);
    }

    /* A countdown over the whole screen; returns its interval id. */
    function _showWarning(id, label, seconds, text, button, onEnd) {
        var left = seconds;
        var ov = document.createElement('div');
        ov.id = id;
        ov.setAttribute('role', 'alertdialog');
        ov.setAttribute('aria-live', 'assertive');
        ov.style.cssText = 'position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;' +
            'background:rgba(0,0,0,0.72);font-family:system-ui,sans-serif;';
        var box = document.createElement('div');
        box.style.cssText = 'background:var(--skb-bg-card,#1a1a1a);color:var(--skb-text,#fff);border:2px solid var(--skb-primary,#f7931a);' +
            'border-radius:12px;padding:1.75rem 2rem;max-width:30rem;text-align:center;box-shadow:0 8px 32px rgba(0,0,0,0.6);';
        var title = document.createElement('div');
        title.style.cssText = 'font-size:1.25rem;font-weight:800;margin-bottom:0.5rem;';
        title.textContent = label + left + ' s';
        var msg = document.createElement('div');
        msg.style.cssText = 'font-size:0.9375rem;line-height:1.5;color:var(--skb-text-muted,#bbb);margin-bottom:1.25rem;';
        msg.textContent = text;
        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:0.75rem;justify-content:center;';
        var stay = document.createElement('button');
        stay.type = 'button'; stay.className = 'skb-btn skb-btn--primary'; stay.textContent = button;
        stay.onclick = function () { window.skbIdleTimers.stayOn(); };
        row.appendChild(stay);
        box.appendChild(title); box.appendChild(msg); box.appendChild(row); ov.appendChild(box);
        (document.body || document.documentElement).appendChild(ov);
        return setInterval(function () {
            left -= 1;
            if (left <= 0) { onEnd(); return; }
            title.textContent = label + left + ' s';
        }, 1000);
    }

    function _fireAutoOff() {
        _clearAutoOffTimer();
        if (typeof _skui_execPowerAction === 'function') {
            try { _skui_execPowerAction('poweroff'); return; } catch (_) { /* fall through */ }
        }
        try { if (window.SafeKeepOS && window.SafeKeepOS.powerOff) window.SafeKeepOS.powerOff(); } catch (_) {}
    }

    // Leading-edge throttle: the FIRST activity event in any
    // THROTTLE_MS window does the work; subsequent events in that
    // window are dropped via the timestamp diff check.
    function _onActivity() {
        var now = Date.now();
        if (now - _lastActivity < THROTTLE_MS) return;
        _lastActivity = now;
        _scheduleAutoLockTimer();
        _scheduleAutoOffTimer();
    }

    function _attachActivityListeners() {
        var events = ['mousemove', 'keydown', 'touchstart', 'wheel'];
        for (var i = 0; i < events.length; i++) {
            // passive:true on touchstart/wheel so we never block the
            // browser's compositor thread on a hot input path.
            document.addEventListener(events[i], _onActivity, { passive: true, capture: false });
        }
    }

    function _syncInputsToState() {
        var dEl = document.getElementById('settings-display-sleep-min');
        var aEl = document.getElementById('settings-auto-lock-min');
        if (dEl) dEl.value = String(state.displaySleepMinutes);
        if (aEl) aEl.value = String(state.autoLockMinutes);
        var oEl = document.getElementById('settings-auto-off-min');
        if (oEl) oEl.value = String(state.autoOffMinutes);
    }

    // Public methods — invoked from oninput on the Device Options inputs.
    function onDisplaySleepInput(raw) {
        var v = parseInt(raw, 10);
        if (isNaN(v)) return;   // emptied: keep the last value
        if (v < 0) v = 0;
        if (v > 240) v = 240;  // sane upper bound (4h) prevents typos like "9999"
        state.displaySleepMinutes = v;
        _persist();
        _applyDisplaySleepToOS();
    }

    function onAutoLockInput(raw) {
        var v = parseInt(raw, 10);
        if (isNaN(v)) return;   // emptied: keep the last value
        if (v < 0) v = 0;
        if (v > 240) v = 240;
        state.autoLockMinutes = v;
        _persist();
        _scheduleAutoLockTimer();  // re-arm with new duration (or disable if 0)
    }

    function onAutoOffInput(raw) {
        var v = parseInt(raw, 10);
        if (isNaN(v)) return;   // emptied: keep the last value
        if (v < 0) v = 0;
        if (v > 240) v = 240;
        state.autoOffMinutes = v;
        _persist();
        _scheduleAutoOffTimer();   // re-arm with new duration (or stay on if 0)
    }

    // Init: restore from localStorage, sync inputs, attach listeners,
    // arm the timers. Run after DOMContentLoaded so the inputs exist.
    function _init() {
        _restore();
        _syncInputsToState();
        _attachActivityListeners();
        _lastActivity = Date.now();
        _scheduleAutoLockTimer();
        _scheduleAutoOffTimer();
        _applyDisplaySleepToOS();
        setInterval(_checkAutoLockDeadline, 5000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _init, { once: true });
    } else {
        _init();
    }

    // Public surface — onDisplaySleepInput / onAutoLockInput are
    // referenced by the inline oninput handlers; getState() and
    // setState() are useful for the backup-restore path.
    return {
        onDisplaySleepInput: onDisplaySleepInput,
        onAutoLockInput:     onAutoLockInput,
        onAutoOffInput:      onAutoOffInput,
        showSaved:           _syncInputsToState,   // leaving a box: show what is in effect
        stayOn:              function() { _lastActivity = Date.now(); _scheduleAutoLockTimer(); _scheduleAutoOffTimer(); },
        _checkAutoLockDeadline: _checkAutoLockDeadline,   // tests
        getState:            function() { return { displaySleepMinutes: state.displaySleepMinutes, autoLockMinutes: state.autoLockMinutes, autoOffMinutes: state.autoOffMinutes }; }
    };
})();

// IMPORTANT: This mock only provides UI navigation — seed operations throw errors
// to prevent fake/insecure mnemonics from being silently generated.
// ============================================================
// Absolute Amnesia — RAM-only mode attestation badge
// ------------------------------------------------------------
// safekeep-boot.sh writes /run/safekeep-amnesia.json at early
// boot after running `swapoff -a`. We fetch that file here and
// render a pass/fail pill on the welcome screen and dashboard.
// If the file is unreachable (e.g. preview mode outside the
// live USB), we leave the badge hidden rather than fake a pass.
// ============================================================
async function _loadAmnesiaStatus() {
    // Unified Command Center only — the welcome-screen duplicate was
    // removed as part of the header consolidation pass.
    //
    // DEV-MODE HARDENING:
    //   This function runs on DOMContentLoaded and sits on the critical
    //   path of the welcome-screen boot. Any thrown exception here will
    //   halt the rest of the initialization chain and leave the UI
    //   blank — which is exactly what happens when the dev server
    //   (http://localhost:5173) tries to fetch('file:///run/...') and
    //   Chromium raises a cross-origin/protocol error.
    //
    //   Defense in depth:
    //     1. Protocol pre-check — if we're not running from file://
    //        we skip the fetch entirely. No cross-origin exception can
    //        ever be generated because no fetch is ever initiated.
    //     2. Inner try/catch around the live-USB fetch path.
    //     3. Outer try/catch wrapping the entire function body so a
    //        synchronous throw (e.g. from a stale DOM reference) is
    //        also contained.
    //     4. console.warn in every fallback branch so dev-mode state
    //        is visible without silently swallowing real errors.
    var commandCenterEl = null;
    var targets = [];

    function hide() {
        targets.forEach(function (el) {
            try { el.style.display = 'none'; } catch (e) { /* non-fatal */ }
        });
    }

    function render(state, label, detail) {
        targets.forEach(function (el) {
            try {
                el.classList.remove('skb-amnesia-badge--ok', 'skb-amnesia-badge--fail');
                if (state === 'ok') el.classList.add('skb-amnesia-badge--ok');
                else if (state === 'fail') el.classList.add('skb-amnesia-badge--fail');
                var labelEl = el.querySelector('.skb-amnesia-badge__label');
                var detailEl = el.querySelector('.skb-amnesia-badge__detail');
                if (labelEl) labelEl.textContent = label;
                if (detailEl) detailEl.textContent = detail || '';
                el.style.display = '';
            } catch (e) { /* non-fatal — keep initializing */ }
        });
    }

    try {
        commandCenterEl = document.getElementById('amnesia-attestation-cc');
        targets = [commandCenterEl].filter(function (el) { return !!el; });
        if (!targets.length) return;

        // --- Dev-mode fast-path --------------------------------------
        // If we're not running from the live USB (file:// origin), the
        // /run/ sentinel doesn't exist on this host and Chromium will
        // reject the fetch synchronously. Short-circuit the fetch, hide
        // the badge, and let the rest of the UI initialize normally.
        var proto = (window.location && window.location.protocol) || '';
        if (proto !== 'file:' || window.SKV_DEMO) {
            console.warn(
                '[DEV MODE] Temporary Session attestation skipped — not running from file:// origin. ' +
                'protocol=' + proto + ' (live USB expected "file:"). The RAM-only badge will stay hidden.'
            );
            hide();
            return;
        }

        // --- Live-USB path -------------------------------------------
        try {
            var res = await fetch('file:///run/safekeep-amnesia.json', { cache: 'no-store' });
            if (!res || !res.ok) { hide(); return; }
            var data = await res.json();
            if (data && data.status === 'ok') {
                render('ok',
                    'RAM-ONLY MODE VERIFIED',
                    (data.message || 'RAM-only mode verified: 0 swap devices active'));
            } else {
                render('fail',
                    'RAM-ONLY MODE FAILED',
                    (data && data.message)
                        ? data.message
                        : 'Swap device(s) still active — RAM-only guarantee is broken. Power off immediately.');
            }
        } catch (innerErr) {
            // Sentinel file missing on a live USB (early boot race) or
            // the JSON failed to parse. Hide silently; the live-USB
            // boot script is expected to write this file, so anything
            // landing here is recoverable on the next refresh.
            console.warn('[TEMPORARY] sentinel fetch failed — hiding badge:', innerErr && innerErr.message);
            hide();
        }
    } catch (outerErr) {
        // Absolute last line of defense. Nothing we do here may throw.
        try {
            console.warn('[TEMPORARY] unexpected failure in _loadAmnesiaStatus, continuing:', outerErr && outerErr.message);
            hide();
        } catch (_) { /* swallow — UI init must not halt */ }
    }
}
window.addEventListener('DOMContentLoaded', function () {
    // Wrapped in a listener shim so a rejected Promise from the async
    // function can never become an unhandled promise rejection that
    // browsers surface as a fatal page error.
    _loadAmnesiaStatus().catch(function (err) {
        try { console.warn('[TEMPORARY] top-level rejection swallowed:', err && err.message); } catch (_) {}
    });
});

// ============================================================
// First-Boot Integrity Attestation — REMOVED (pre-1.1beta)
// ------------------------------------------------------------
// The "BOOT INTEGRITY OK sha256:…" badge was a cryptographic
// paradox: hardcoding boot.html's own hash into boot.html
// invalidates that hash on every edit, and no runtime check
// inside a file can authenticate the file that's running it.
// The feature, its gate, its CSS, its failure banner, and its
// safekeep-integrity.json consumer have been fully removed to
// keep the air-gapped architecture mathematically pure.
// ============================================================

window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        if (!window.SafeKeepOS) {
            console.warn('SafeKeepOS: boot modules not loaded — preview mode (no crypto)');
            // Minimal SeedSession stub
            if (!window.SeedSession) {
                window.SeedSession = {
                    get: () => null, set: () => {}, clear: () => {},
                    setPassphrase: () => {}, getPassphrase: () => '', clearPassphrase: () => {}
                };
            }
            // Minimal SafeKeepOS stub — seed operations are intentionally broken
            window.SafeKeepOS = {
                boot: async () => ({ state: 'welcome', seed: null }),
                generateMasterSeed: async () => { throw new Error('Crypto libraries not loaded. Rebuild with Vite or check the browser console for module errors.'); },
                restoreMasterSeed: async () => { throw new Error('Crypto libraries not loaded. Rebuild with Vite or check the browser console for module errors.'); },
                factoryReset: async () => ({ state: 'welcome' }),
                setPassphrase: () => {}, getPassphrase: () => '', clearPassphrase: () => {},
                getState: () => 'welcome', getFingerprint: () => null, isBootDrive: () => false
            };
            // Trigger boot to show the welcome screen
            if (typeof window.onBootComplete === 'function') {
                window.onBootComplete({ state: 'welcome', seed: null });
            }
        }
    }, 300);
});
