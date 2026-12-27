// ---- Boot Sequence (called from boot-entry.js) ----
//
// CRITICAL PATH HARDENING:
//   This handler lives at the end of the boot chain and is responsible
//   for hiding the "Checking for master seed..." loading screen and
//   showing the welcome/dashboard state. If ANY line here throws, the
//   user is stranded on the loading screen forever.
//
//   Rules for editing this function:
//     1. The first thing we do — always — is hide state-loading. This
//        is OUTSIDE the try block so even a null getElementById would
//        throw *after* hiding completes. (getElementById returns null
//        on miss; `.style` on null throws, but the loader is so core
//        to the page it will always exist.)
//     2. Everything else goes inside a try/catch. On error, we still
//        call transitionToWelcome() as a last-ditch attempt, but even
//        if that throws, the loading screen is already hidden so the
//        user at least sees the page chrome instead of a dead spinner.
//     3. No .catch() is appended to transitionToWelcome / Dashboard —
//        they are synchronous functions and appending .catch() would
//        itself throw ("Cannot read properties of undefined").
//
var _bootCompleted = !!window._SKB_DEVBOOT_FIRED; // true if dev bypass already resolved UI

window.onBootComplete = function(result) {
    // Latch: prevent a second call from overwriting state. The DEV_MODE
    // bulletproof bypass, the block-3 stub, boot-entry.js, or the
    // fast-path handler may each try to call us — only the first wins.
    if (_bootCompleted) return;
    _bootCompleted = true;

    // --- Step 1: Unconditionally hide the loading screen ------------
    // This happens FIRST, before any code that could throw. A crashed
    // initializer must never leave the user stuck on the spinner.
    try {
        var loadingEl = document.getElementById('state-loading');
        if (loadingEl) loadingEl.style.display = 'none';
    } catch (e) { /* swallow — nothing else we can do */ }

    // --- Step 2: Run the rest of the boot transition inside a guard -
    try {
        // Install amnesia gatekeeper now that SafeKeepOS is available.
        // Guarded with typeof in case the script block loaded out of order.
        try {
            if (typeof _installAmnesiaGatekeeper === 'function') {
                _installAmnesiaGatekeeper();
            }
        } catch (gkErr) {
            console.warn('[BOOT] temporary-session gatekeeper install failed:', gkErr && gkErr.message);
        }

        if (result && result.state === 'dashboard') {
            transitionToDashboard(result.seed);
        } else {
            transitionToWelcome();
            if (result && result.error === 'corrupt') {
                try {
                    showStatus('Warning: master-seed.json exists but appears corrupt. You may need to restore from your backup words.', 'error');
                } catch (_) {}
            }
        }
    } catch (bootErr) {
        // Last-ditch recovery. Loading screen is already hidden above,
        // so even if transitionToWelcome threw we still want to try to
        // expose the welcome state directly via DOM mutation.
        console.error('[BOOT] onBootComplete crashed, forcing welcome fallback:', bootErr);
        try {
            var welcomeEl = document.getElementById('state-welcome');
            if (welcomeEl) welcomeEl.style.display = 'block';
        } catch (_) {}
    }
};

// --- DEV_MODE fast-path boot (MOVED) ------------------------------
// Now lives in its own ISOLATED <script> block (between block 3 and
// this block) so it survives even if this 18k-line block has a fatal
// parse error. See "DEV_MODE BOOT BYPASS — ISOLATED SCRIPT BLOCK".

// --- Safety-net watchdog ------------------------------------------
// If, for ANY reason, state-loading is still visible 3 seconds after
// DOMContentLoaded, force-hide it and expose the welcome state. This
// is a belt-and-braces guarantee that a crash in the init chain can
// never leave the user stranded on the spinner.
document.addEventListener('DOMContentLoaded', function () {
    setTimeout(function () {
        try {
            var loadingEl = document.getElementById('state-loading');
            if (!loadingEl) return;
            var visible = loadingEl.style.display !== 'none' && loadingEl.offsetParent !== null;
            if (!visible) return;
            console.warn('[BOOT] safety-net: state-loading still visible after 3s — forcing welcome');
            loadingEl.style.display = 'none';
            var welcomeEl = document.getElementById('state-welcome');
            if (welcomeEl && welcomeEl.style.display === 'none') {
                // Try a graceful transition first; fall back to raw DOM mutation.
                try {
                    if (typeof transitionToWelcome === 'function') {
                        transitionToWelcome();
                    } else {
                        welcomeEl.style.display = 'block';
                    }
                } catch (e) {
                    welcomeEl.style.display = 'block';
                }
            }
        } catch (e) { /* swallow */ }
    }, 3000);
});

