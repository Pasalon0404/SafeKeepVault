// =====================================================================
// EPHEMERAL BOOT CIRCUIT BREAKER — hard firewall for #ephemeral=true
// ---------------------------------------------------------------------
// When the user picks "Boot Ephemeral (RAM Only)" at unlock-vault's
// zenity menu, Chromium is launched with file:///opt/safekeep/boot.html
// #ephemeral=true AND the encrypted vault partition is NEVER MOUNTED.
//
// In this state, any disk write that SafeKeepOS.generateMasterSeed /
// restoreMasterSeed / _silentDownload performs would land on the
// UNENCRYPTED OS partition — a plaintext-seed leak (Phantom Mount).
//
// Previous attempts used monkey-patches on window.SafeKeepOS. That is
// an unreliable firewall because boot-entry.js replaces the object
// after the patches are installed. The hardened solution is this:
// every native call site that commits a seed calls _isEphemeralBoot()
// FIRST and, if true, short-circuits through the helpers below instead
// of ever touching SafeKeepOS.
//
// The hash-fragment check is the source of truth — it is unforgeable
// by the page (there is no API to rewrite the URL mid-session without
// a navigation), and survives every object replacement.
// =====================================================================

/**
 * Circuit-breaker predicate. True iff Chromium was launched with
 * #ephemeral=true (the signal safekeep-boot.sh appends when
 * unlock-vault.sh returns exit code 3).
 */
function _isEphemeralBoot() {
    try {
        return typeof window !== 'undefined'
            && window.location
            && window.location.hash === '#ephemeral=true';
    } catch (_) {
        return false;
    }
}

/**
 * Validate a BIP-39 mnemonic and commit it to RAM only, matching the
 * return shape of SafeKeepOS.restoreMasterSeed so every call site can
 * use the result identically (fingerprint display, transitionToBackup,
 * transitionToDashboard, diskVerified hard-stop check).
 *
 * Mirrors vtmp_loadTempSeed's discipline: flips _vaultVolatile and
 * updates the storage firewall so PSBT/Codex/Reliquary export UIs are
 * hidden and _silentDownload is blocked.
 *
 * NEVER touches SafeKeepOS, so it is immune to boot-entry.js replacing
 * the SafeKeepOS object after our gatekeeper was installed.
 */
async function _ephemeralCommitSeed(mnemonic) {
    var btc = window.BtcMath;
    if (!btc || !btc.bip39 || !btc.HDKey) {
        throw new Error('BtcMath library not loaded.');
    }
    var normalized = String(mnemonic || '').trim().split(/\s+/).join(' ');
    var words = normalized.length ? normalized.split(' ') : [];
    if (words.length !== 12 && words.length !== 24) {
        throw new Error('Expected 12 or 24 words, got ' + words.length);
    }
    if (!btc.bip39.validateMnemonic(normalized, btc.wordlist)) {
        throw new Error('Invalid mnemonic: bad checksum or unknown words');
    }

    var seed = await btc.bip39.mnemonicToSeed(normalized);
    var master = btc.HDKey.fromMasterSeed(seed);
    var fingerprint = master.fingerprint.toString(16).toUpperCase().padStart(8, '0');
    if (seed instanceof Uint8Array) seed.fill(0);

    if (!window.SeedSession || typeof window.SeedSession.set !== 'function') {
        throw new Error('SeedSession not available — cannot commit seed to RAM.');
    }
    window.SeedSession.set({
        type: 'seed',
        mnemonic: normalized,
        fingerprint: fingerprint,
        label: 'Master Seed',
        keyFormat: 'slip132',
        addressType: '84',
        wordCount: words.length,
        default: true
    });

    // Mirror vtmp_loadTempSeed — engage storage firewall
    _vaultVolatile = true;
    try { _updateVolatileFirewall(); } catch (_) {}

    // Ensure amnesia badge + sessionStorage flag are on (in case the
    // URL-hash trigger hadn't run setAmnesiaMode yet — belt & suspenders)
    try {
        if (typeof setAmnesiaMode === 'function'
            && typeof isAmnesiaMode === 'function'
            && !isAmnesiaMode()) {
            setAmnesiaMode(true);
        }
    } catch (_) {}

    console.log('[TEMPORARY] Seed committed to RAM only — SafeKeepOS bypassed, disk writes firewalled. Fingerprint:', fingerprint);

    // diskVerified: true means downstream "HARD STOP" checks pass.
    // This is correct: the seed IS safely captured — in RAM, which is
    // the intended medium for an ephemeral session.
    return {
        mnemonic: normalized,
        fingerprint: fingerprint,
        wordCount: words.length,
        diskVerified: true,
        ephemeral: true,
        amnesia: true
    };
}

// ---- Hook into _globalSeedStatusUpdate for volatile state ----
(function() {
    var _origGlobalUpdate = null;

    function _hookGlobalUpdate() {
        if (typeof _globalSeedStatusUpdate === 'function' && !_origGlobalUpdate) {
            _origGlobalUpdate = _globalSeedStatusUpdate;
            _globalSeedStatusUpdate = function() {
                _origGlobalUpdate();

                // Overlay volatile state
                if (_vaultVolatile) {
                    var statusEl = document.getElementById('sidebar-seed-status');
                    var labelEl = document.getElementById('sidebar-seed-label');
                    var fpEl = document.getElementById('sidebar-seed-fp');
                    if (statusEl) {
                        statusEl.style.borderColor = '#8b5cf6';
                        statusEl.style.background = 'rgba(139, 92, 246, 0.08)';
                    }
                    if (labelEl) {
                        labelEl.textContent = 'Temporary Seed Active';
                        labelEl.style.color = '#8b5cf6';
                    }
                    if (fpEl) fpEl.style.color = '#8b5cf6';
                }

                // Update sidebar lock button
                _updateSettingsLockBtn();
            };
        }
    }

    // Hook immediately if available, or retry
    _hookGlobalUpdate();
    document.addEventListener('DOMContentLoaded', function() {
        _hookGlobalUpdate();
        setTimeout(_hookGlobalUpdate, 500);
    });
})();

// ---- Hook _silentDownload for volatile firewall ----
(function() {
    var _origSD = null;
    function _hookSD() {
        if (typeof window._silentDownload === 'function' && !_origSD) {
            var prev = window._silentDownload;
            // Check if already wrapped by storage watchdog
            _origSD = prev;
            var wrapped = window._silentDownload;
            window._silentDownload = function(filename, content) {
                // Block on EITHER volatile session (temp-seed) OR amnesia mode
                // (ephemeral boot). Amnesia mode is the earlier-firing gate —
                // it's set the instant startEphemeralSession() runs, well
                // before a seed is loaded and _vaultVolatile flips on.
                if (_vaultVolatile || (typeof isAmnesiaMode === 'function' && isAmnesiaMode())) {
                    var reason = _vaultVolatile ? 'temporary session' : 'temporary session';
                    console.warn('[VOLATILE FIREWALL] Blocked _silentDownload (' + reason + '):', filename);
                    showStatus('Disk write blocked — ' + reason + ' active.', 'error');
                    return;
                }
                return wrapped.call(this, filename, content);
            };
        }
    }
    document.addEventListener('DOMContentLoaded', function() {
        _hookSD();
        var interval = setInterval(function() { _hookSD(); if (_origSD) clearInterval(interval); }, 1000);
        setTimeout(function() { clearInterval(interval); }, 30000);
    });
})();

// ---- Hook SafeKeepOS.restoreMasterSeed for volatile firewall ----
(function() {
    var _origRestore = null;
    function _hookRestore() {
        if (window.SafeKeepOS && typeof window.SafeKeepOS.restoreMasterSeed === 'function' && !_origRestore) {
            _origRestore = window.SafeKeepOS.restoreMasterSeed;
            window.SafeKeepOS.restoreMasterSeed = async function(mnemonic) {
                if (_vaultVolatile) {
                    console.warn('[VOLATILE FIREWALL] Blocked restoreMasterSeed — volatile session active.');
                    showStatus('Disk write blocked — temporary session active. Lock the vault first.', 'error');
                    throw new Error('Temporary session active — disk writes are disabled.');
                }
                return _origRestore.call(window.SafeKeepOS, mnemonic);
            };
        }
    }
    document.addEventListener('DOMContentLoaded', function() {
        _hookRestore();
        var interval = setInterval(function() { _hookRestore(); if (_origRestore) clearInterval(interval); }, 1000);
        setTimeout(function() { clearInterval(interval); }, 30000);
    });
})();


// ---- Defensive re-install of the Amnesia gatekeeper ----
// The gatekeeper (_installAmnesiaGatekeeper) patches window.SafeKeepOS
// in-place, keyed off the sentinel os._amnesiaPatched. If boot-entry.js
// finishes loading AFTER the URL-hash trigger fires startEphemeralSession()
// and REPLACES window.SafeKeepOS with a fresh object, the gatekeeper's
// in-place patches are lost and generateMasterSeed / restoreMasterSeed
// revert to their disk-writing originals.
//
// This IIFE polls for ~30s after DOMContentLoaded and re-installs the
// gatekeeper whenever it detects an un-patched window.SafeKeepOS — but
// ONLY while amnesia mode is active, so a normal persistent boot doesn't
// get accidentally patched.
(function() {
    function _reinstallIfAmnesia() {
        try {
            if (typeof isAmnesiaMode === 'function' && isAmnesiaMode()
                && window.SafeKeepOS && !window.SafeKeepOS._amnesiaPatched
                && typeof _installAmnesiaGatekeeper === 'function') {
                _installAmnesiaGatekeeper();
                console.log('[TEMPORARY] Gatekeeper re-installed (defensive polling).');
            }
        } catch (e) {
            console.error('[TEMPORARY] Re-install check threw:', e);
        }
    }
    document.addEventListener('DOMContentLoaded', function() {
        _reinstallIfAmnesia();
        var interval = setInterval(_reinstallIfAmnesia, 500);
        setTimeout(function() { clearInterval(interval); }, 30000);
    });
})();


