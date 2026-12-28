// ---- Bare-Metal Power Sequence ----
// The dashboard Power button now opens the Power Options modal instead
// of firing an immediate shutdown. The modal offers two distinct actions:
//
//   • Power Off → SafeKeepOS.powerOff()  → `sudo poweroff` on the host
//   • Restart   → SafeKeepOS.restart()   → `sudo reboot`   on the host
//
// Both methods drop a POWER_ACTION.txt signal file (via a raw Blob
// download that bypasses the volatile/amnesia firewall), then close
// the Chromium kiosk. safekeep-boot.sh reads the signal and dispatches.

function skui_openPowerOptions() {
    var overlay = document.getElementById('power-options-overlay');
    if (!overlay) return;
    // True only on the flash drive's own system (safekeep-drive-watch.py), so
    // not said in the demo file.
    var pull = document.getElementById('power-opts-pull');
    if (pull) pull.style.display = window.SafeKeepOS && window.SafeKeepOS.isBootDrive && window.SafeKeepOS.isBootDrive() ? 'block' : 'none';
    overlay.style.display = 'flex';
}

function skui_closePowerOptions() {
    var overlay = document.getElementById('power-options-overlay');
    if (!overlay) return;
    overlay.style.display = 'none';
}

// Shared dispatcher: wipes sensitive RAM state, then invokes the
// requested SafeKeepOS power method. Always closes the modal first
// so the user gets immediate visual feedback.
function _skui_execPowerAction(action) {
    skui_closePowerOptions();
    // Wipe sensitive session data before the process goes away.
    try { if (typeof _fullSessionWipe === 'function') _fullSessionWipe(); } catch (_) {}

    // Fallback: if the OS bridge hasn't loaded yet, close the window
    // anyway — safekeep-boot.sh defaults to poweroff on a missing signal.
    if (!window.SafeKeepOS ||
        (action === 'poweroff' && typeof window.SafeKeepOS.powerOff !== 'function') ||
        (action === 'reboot'   && typeof window.SafeKeepOS.restart  !== 'function')) {
        console.warn('[POWER] SafeKeepOS bridge not ready — closing window for default poweroff.');
        try { window.close(); } catch (_) {}
        return;
    }

    try {
        if (action === 'reboot') {
            window.SafeKeepOS.restart();
        } else {
            window.SafeKeepOS.powerOff();
        }
    } catch (err) {
        console.error('[POWER] SafeKeepOS call threw:', err);
        try { window.close(); } catch (_) {}
    }
}

function skui_confirmPowerOff() { if (_okToLoseUnsaved('Power off')) _skui_execPowerAction('poweroff'); }
function skui_confirmRestart()  { if (_okToLoseUnsaved('Restart')) _skui_execPowerAction('reboot');   }


// ---- Ephemeral Fade Engine ----
// Reusable function that fades out a status message after a delay,
// then clears the element for reuse.
// Works on any element — status bar, inline labels, etc.
var _skuiFadeTimers = {};  // track per-element timers to prevent stacking

function skui_fadeMessage(elementId, delay) {
    if (typeof delay === 'undefined') delay = 5000;

    // Clear any pending fade on this element
    if (_skuiFadeTimers[elementId]) {
        clearTimeout(_skuiFadeTimers[elementId]);
        delete _skuiFadeTimers[elementId];
    }

    var el = document.getElementById(elementId);
    if (!el) return;

    // Ensure element is fully visible (reset from previous fade)
    el.classList.remove('skui-fade-out');
    el.style.opacity = '1';

    _skuiFadeTimers[elementId] = setTimeout(function() {
        el.classList.add('skui-fade-out');

        // After the CSS transition completes (600ms), clear the content
        setTimeout(function() {
            el.style.display = 'none';
            el.innerHTML = '';
            el.className = '';
            el.style.opacity = '';
            delete _skuiFadeTimers[elementId];
        }, 650);
    }, delay);
}

// ---- Dropdown Auto-Hide ----
// Fades out and hides a dropdown container after `delay` ms, WITHOUT
// wiping its innerHTML or className (unlike skui_fadeMessage).
// Used by the Passphrase Library dropdowns to make the transient
// "You have no passphrases saved. Create one in the Passphrase
// Library." empty state behave like a toast: show for 4s, then
// disappear cleanly. Re-opening
// the dropdown (or re-triggering the empty state) resets the timer.
//
// We namespace the timer key with "autohide:" so a simultaneous
// skui_fadeMessage on the same element id wouldn't clobber this one.
function skui_autoHideDropdown(dropdownId, delay) {
    if (typeof delay === 'undefined') delay = 4000;

    var key = 'autohide:' + dropdownId;

    // Cancel any pending hide on this dropdown (timer reset on re-trigger)
    if (_skuiFadeTimers[key]) {
        clearTimeout(_skuiFadeTimers[key]);
        delete _skuiFadeTimers[key];
    }

    var el = document.getElementById(dropdownId);
    if (!el) return;

    // Reset from any previous fade so the dropdown re-appears fully visible
    el.classList.remove('skui-fade-out');
    el.style.opacity = '';

    _skuiFadeTimers[key] = setTimeout(function() {
        // Only fade if the dropdown is still open — user may have
        // already clicked away and re-opened something else.
        if (el.style.display === 'none') {
            delete _skuiFadeTimers[key];
            return;
        }

        el.classList.add('skui-fade-out');

        setTimeout(function() {
            el.style.display = 'none';
            // Reset fade state but PRESERVE innerHTML and className —
            // this dropdown will be repopulated next time it's opened.
            el.classList.remove('skui-fade-out');
            el.style.opacity = '';
            delete _skuiFadeTimers[key];
        }, 650);
    }, delay);
}


// ---- UI State Management ----

let selectedStrength = 256; // default to 24 words

// Hardware-wallet lock: if the boot shell detected an existing seed, it passes
// #state=initialized so the UI can disable seed creation (one vault, one seed).
// This flag lives in JS so that factory reset can clear it within the same session.
//
// HASH FRAGMENT (NOT QUERY STRING): Chromium treats ?foo on file:/// URIs as
// part of the literal filename (ERR_FILE_NOT_FOUND). The boot shell passes
// state via the URL hash instead. Accept either "#state=initialized" or
// "state=initialized" (tolerate a stripped leading #).
let vaultInitialized = (function () {
    var h = (window.location.hash || '').replace(/^#/, '');
    return h === 'state=initialized';
})();

function showStatus(message, type) {
    const el = document.getElementById('boot-status');

    // Cancel any pending fade from a previous message
    if (_skuiFadeTimers && _skuiFadeTimers['boot-status']) {
        clearTimeout(_skuiFadeTimers['boot-status']);
        delete _skuiFadeTimers['boot-status'];
    }

    // Reset from any previous fade
    el.classList.remove('skui-fade-out');
    el.style.opacity = '';

    // Wrap the message in a flex row with a dismiss "×" button so stuck
    // banners can always be cleared manually. The dismiss button uses a
    // pure-HTML onclick to avoid any dependency on an init event.
    var safeMsg = (typeof message === 'string') ? message : String(message);
    el.innerHTML =
        '<span style="flex:1; text-align:left;">' + safeMsg + '</span>' +
        '<button type="button" aria-label="Dismiss" onclick="clearStatus()" ' +
        'style="background:transparent; border:0; color:inherit; font-size:1.125rem; ' +
        'font-weight:900; cursor:pointer; margin-left:0.75rem; padding:0 0.35rem; ' +
        'line-height:1; opacity:0.75;" ' +
        'onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=0.75">&times;</button>';
    el.className = type === 'error' ? 'status-error' : 'status-success';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'space-between';

    // Auto-fade every message — success/info after 5s, errors after 8s.
    // No message should ever be permanently stuck; the X is a manual escape.
    var delay = (type === 'error') ? 8000 : 5000;
    skui_fadeMessage('boot-status', delay);
}

function clearStatus() {
    const el = document.getElementById('boot-status');

    // Cancel any pending fade
    if (_skuiFadeTimers && _skuiFadeTimers['boot-status']) {
        clearTimeout(_skuiFadeTimers['boot-status']);
        delete _skuiFadeTimers['boot-status'];
    }

    el.classList.remove('skui-fade-out');
    el.style.opacity = '';
    el.style.display = 'none';
    el.innerHTML = '';
    el.className = '';
}


