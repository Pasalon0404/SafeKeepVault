// ============================================================
// EPHEMERAL BOOT — Skip Drive Unlock, Run Entirely in RAM
// ============================================================
// Called from the loading screen "Start Ephemeral Session" link.
// Activates Amnesia Mode BEFORE any seed input, skips the LUKS
// drive-mount sequence, and routes straight to the Welcome Menu.
// The Amnesia gatekeeper then blocks ALL disk writes for the
// lifetime of this session.
//
// Transition to persistent session: Lock Device → Unlock Master
// Vault → enter drive password → `vaultDoMasterUnlock()` mounts
// the drive and disables amnesia mode, restoring normal writes.

var _ephemeralSessionActive = false;

function startEphemeralSession() {
    // 1. Latch boot so the normal onBootComplete path does not fire
    //    after us and clobber the welcome screen.
    window._bootCompleted = true;
    window._SKB_DEVBOOT_FIRED = true;

    // 2. Ensure SafeKeepOS stubs exist (they may not if boot-entry.js
    //    hasn't finished loading yet — same stub the DOMContentLoaded
    //    fallback creates after 300ms).
    if (!window.SeedSession) {
        window.SeedSession = {
            get: function() { return null; }, set: function() {},
            clear: function() {},
            setPassphrase: function() {}, getPassphrase: function() { return ''; },
            clearPassphrase: function() {}
        };
    }
    if (!window.SafeKeepOS) {
        window.SafeKeepOS = {
            boot: async function() { return { state: 'welcome', seed: null }; },
            generateMasterSeed: async function() { throw new Error('Crypto libraries not loaded.'); },
            restoreMasterSeed: async function() { throw new Error('Crypto libraries not loaded.'); },
            factoryReset: async function() { return { state: 'welcome' }; },
            setPassphrase: function() {}, getPassphrase: function() { return ''; },
            clearPassphrase: function() {},
            getState: function() { return 'welcome'; },
            getFingerprint: function() { return null; },
            isBootDrive: function() { return false; }
        };
    }

    // 3. Activate Amnesia Mode — this is the RAM-only guarantee.
    //    setAmnesiaMode writes to sessionStorage, which lives purely
    //    in RAM and vanishes on power-off / tab close.
    setAmnesiaMode(true);

    // 4. Install the gatekeeper that monkey-patches SafeKeepOS to
    //    intercept generateMasterSeed / restoreMasterSeed and keep
    //    seeds in RAM only.
    if (typeof _installAmnesiaGatekeeper === 'function') {
        _installAmnesiaGatekeeper();
    }

    // 5. Set ephemeral flag for any downstream logic that needs to
    //    distinguish "booted ephemeral from scratch" vs "toggled
    //    amnesia from the settings panel mid-session".
    _ephemeralSessionActive = true;

    // 6. Transition UI: hide loading + lock overlay → show welcome menu
    var loadingEl = document.getElementById('state-loading');
    if (loadingEl) loadingEl.style.display = 'none';

    // Dismiss the lock overlay if we were triggered from within it
    // (the button lives on both the choice screen and the unlock panel).
    var lockOverlay = document.getElementById('vault-lock-overlay');
    if (lockOverlay) lockOverlay.style.display = 'none';

    // Hide the dashboard — the user is starting fresh from the welcome menu
    var dashEl = document.getElementById('state-dashboard');
    if (dashEl) dashEl.style.display = 'none';

    // Force the welcome screen into "no seed" mode (hide the
    // "vault initialized" notice, show the Generate/Restore buttons).
    try {
        var wb = document.getElementById('welcome-buttons');
        var vln = document.getElementById('vault-locked-notice');
        var heading = document.querySelector('.welcome-message h2');
        var subtitle = document.querySelector('.welcome-message p');
        if (wb) wb.style.display = 'flex';
        if (vln) vln.style.display = 'none';
        if (heading) heading.textContent = 'Temporary Session';
        if (subtitle) subtitle.textContent = 'RAM-only mode. Generate or restore a seed — it will live in memory only and vanish on power-off — or sign with a hardware wallet without loading any seed. Nothing is written to disk.';
        var hwb = document.getElementById('welcome-hw-btn');
        if (hwb) hwb.style.display = '';
        { const _tzb = document.getElementById('welcome-tz-btn'); if (_tzb && hwb) _tzb.style.display = hwb.style.display; }
        ['welcome-vault-btn', 'welcome-vault-note'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = ''; });
    } catch (e) {}

    var welcomeEl = document.getElementById('state-welcome');
    if (welcomeEl) {
        welcomeEl.style.display = 'block';
        welcomeEl.classList.add('state-visible');
    }

    // 7. Sync the amnesia toggle visual state (if it exists on this screen)
    try {
        var toggle = document.getElementById('amnesia-toggle');
        if (toggle) toggle.checked = true;
        if (typeof amnesiaToggleChanged === 'function') amnesiaToggleChanged(true);
    } catch (e) {}

    console.log('[TEMPORARY] Session started — drive unlock bypassed, Temporary Session active.');
}

// ============================================================
// HOT-SWAP TEMPORARY SEED — RAM-only seed rotation
// ------------------------------------------------------------
// In ephemeral (Temporary) boot, the encrypted vault is never
// mounted, so there is no "Lock Vault" operation to return to.
// Before task #89 the settings panel dead-ended the user with a
// "reboot normally" notice — forcing a full power-cycle just to
// rotate the active seed. This flow replaces that dead-end with
// an in-place hot-swap: aggressively wipe every RAM-resident
// mnemonic / derived key / PSBT / cached xpub, then route back
// to the initial Temporary Seed Ingest view so the user can
// generate or restore a fresh seed without losing the amnesia
// boot context.
//
// SECURITY CONTRACT: _wipeAllVolatileSeedState() is the single
// choke-point for RAM-wipe. Anything added later that caches
// seed-derived material (mnemonics, keys, PSBTs, xpubs, etc.)
// MUST be wiped here too, otherwise the previous session can
// bleed into the new one.
// ============================================================

/**
 * Aggressively zero all in-memory sensitive state that could
 * bleed from one Temporary seed session into the next.
 * Idempotent and safe to call even when no seed is loaded.
 */
function _wipeAllVolatileSeedState() {
    // --- Master seed session + passphrase ---
    try {
        if (window.SeedSession && window.SeedSession.clear) window.SeedSession.clear();
    } catch (_) {}
    try {
        if (window.SafeKeepOS && window.SafeKeepOS.clearPassphrase) window.SafeKeepOS.clearPassphrase();
    } catch (_) {}
    try { _vaultVolatile = false; } catch (_) {}
    try { _activePpName = null; _dashPpLibraryName = null; } catch (_) {}

    // --- Kill active camera scanners + any running PSBT QR animation ---
    try {
        if (window.SKScanner && SKScanner.stopAll) SKScanner.stopAll();
    } catch (_) {}
    try {
        if (typeof _psbtStopQrAnimation === 'function') _psbtStopQrAnimation();
    } catch (_) {}

    // --- PSBT signer: loaded/signed/raw-tx/temp-seed buffers + caches ---
    try { _psbtLoadedBytes = null; } catch (_) {}
    try { _psbtSignedBytes = null; } catch (_) {}
    try { _psbtPending = null; psbtReplyClose(); } catch (_) {}
    try { _psbtRawTxHex = null; } catch (_) {}
    try { _psbtLoadedFilename = ''; } catch (_) {}
    try { _psbtLastAuditResult = null; } catch (_) {}
    try { _psbtLastTx = null; } catch (_) {}
    try {
        if (_psbtCachedPsbtFps && typeof _psbtCachedPsbtFps.clear === 'function') {
            _psbtCachedPsbtFps.clear();
        }
    } catch (_) {}
    try { _psbtBbqrParts = {}; } catch (_) {}
    try { _psbtBbqrTotal = 0; } catch (_) {}
    try { _psbtBbqrEncoding = ''; } catch (_) {}
    try { if (_psbtCourier) _psbtCourier.reset(); _psbtCourier = null; } catch (_) {}

    // --- PSBT temp-seed textarea + predictive grid (paranoid overwrite) ---
    try {
        if (typeof _psbtWipeTempSeed === 'function') _psbtWipeTempSeed();
    } catch (_) {}

    // --- Tool-scoped mnemonic / xpub caches ---
    try { _xrrRecoveredMnemonic = null; } catch (_) {}
    try { _armOverrideMnemonic = null; } catch (_) {}
    try { _descCosignerXpubs = {}; } catch (_) {}

    // --- Message Signer (THE WITNESS) per-session tool cache ---
    // Drop the sessionStorage snapshot of the Sign section so a fresh
    // seed never inherits the previous seed's message/path/signature.
    try { if (typeof auth_clearState === 'function') auth_clearState(); } catch (_) {}
    try { _authDerivedKey = null; } catch (_) {}
    try { _authDerivedAddress = ''; } catch (_) {}
    try { _authLastSignature = ''; } catch (_) {}

    // --- BIP-85 Lineage children (mnemonics derived from master seed) ---
    try {
        _bip85LastResult = { mnemonic: '', wif: '', xprv: '', hex: '', path: '', appName: '', wordCount: 0 };
    } catch (_) {}
    try { _bip85HasWork = false; } catch (_) {}

    // --- Word-grid wipes across the temporary-seed tools ---
    try { if (typeof vtmp_clearAll === 'function') vtmp_clearAll(); } catch (_) {}
    try { if (typeof ptmp_clearAll === 'function') ptmp_clearAll(); } catch (_) {}

    // --- Passphrase / password input fields (overwrite-then-clear) ---
    try {
        var ppIds = ['vtmp-passphrase', 'vault-unlock-pw', 'vault-unlock-password'];
        for (var i = 0; i < ppIds.length; i++) {
            var el = document.getElementById(ppIds[i]);
            if (el && typeof el.value === 'string') {
                if (el.value.length) el.value = ' '.repeat(el.value.length);
                el.value = '';
            }
        }
    } catch (_) {}

    // --- Dashboard identity fields reset to "no seed" placeholders ---
    // The Seed Nickname (#dash-vault-fingerprint) is derived from the seed
    // words (SHA-256 of the mnemonic), so it is cleared together with the
    // seed — leaving it on screen would show a nickname for a seed that is
    // no longer loaded. (An older design derived it from the dm-crypt UUID
    // and deliberately kept it; that design was dropped.)
    try { var _nnEl = document.getElementById('dash-vault-fingerprint'); if (_nnEl) _nnEl.textContent = '--------'; var _nnChip = document.getElementById('dash-vfp-cc'); if (_nnChip) _nnChip.setAttribute('data-empty', 'true'); } catch (_) {}
    try {
        var fpEl = document.getElementById('dash-fingerprint');
        if (fpEl) fpEl.textContent = '--------';
        var idEl = document.getElementById('dash-identity-label');
        if (idEl) idEl.textContent = 'No Seed Loaded';
        var wcEl = document.getElementById('dash-word-count');
        if (wcEl) wcEl.textContent = '-- words loaded into RAM';
    } catch (_) {}

    // --- Seed accordion reset across every tool's seed display ---
    // Collapses every .skb-seed-accordion back to its summary-row state
    // so the next time the user opens a tool, the seed grid starts hidden.
    try { if (typeof seedAccordionResetAll === 'function') seedAccordionResetAll(); } catch (_) {}

    // --- Sidebar + storage-firewall refresh so UI reflects no-seed state ---
    try { if (typeof _globalSeedStatusUpdate === 'function') _globalSeedStatusUpdate(); } catch (_) {}
    try { if (typeof _updateVolatileFirewall === 'function') _updateVolatileFirewall(); } catch (_) {}
}

/**
 * User-facing hot-swap entry point. Zeros every RAM-resident
 * seed artifact via _wipeAllVolatileSeedState(), then reloads
 * the page, which brings back the initial Temporary Seed Ingest view
 * (the welcome screen in "Temporary Session" mode) so the
 * user can generate or restore a fresh seed without rebooting.
 *
 * Guarded to ephemeral mode only — calling this during a
 * normal boot would destroy a legitimate persistent session
 * without the user explicitly invoking Lock Vault.
 */
function ephemeralHotSwapSeed() {
    var isEphemeral = (typeof _isEphemeralBoot === 'function') && _isEphemeralBoot();
    if (!isEphemeral) {
        if (typeof showStatus === 'function') {
            showStatus('Hot-swap is only available in Temporary (ephemeral) mode.', 'error');
        }
        return;
    }

    if (!_okToLoseUnsaved('Load a new temporary seed')) return;

    // Clear what we can by name, then reload the page. Only the reload
    // drops everything: tool screens kept the old seed's words, shares and
    // passphrases when each one had to be cleared by hand. The
    // #ephemeral=true in the address starts the Temporary Session again.
    _wipeAllVolatileSeedState();
    try { _wipeSensitiveDOM(); _wipeClipboard(); } catch (_) {}
    try { sessionStorage.clear(); sessionStorage.setItem('safekeepSeedCleared', '1'); } catch (_) {}
    window.location.reload();
}

// ============================================================
// URL-HASH EPHEMERAL TRIGGER
// ------------------------------------------------------------
// The real entry point for ephemeral sessions is the native zenity
// passphrase dialog in unlock-vault.sh. When the user picks
// "Boot Ephemeral (RAM Only)", unlock-vault exits 3, safekeep-boot
// skips the vault mount and launches Chromium with:
//     file:///opt/safekeep/boot.html#ephemeral=true
//
// HASH FRAGMENT (NOT QUERY STRING): Chromium treats "?foo=bar" on a
// file:/// URI as part of the literal filename and crashes with
// ERR_FILE_NOT_FOUND. Hash fragments (#foo=bar) are client-side only
// and load cleanly. This handler reads window.location.hash.
//
// This IIFE detects the hash and fires startEphemeralSession()
// immediately, before the normal SafeKeepOS.boot() path in boot-entry.js
// has a chance to render the lock overlay or welcome screen.
// startEphemeralSession() latches _bootCompleted and _SKB_DEVBOOT_FIRED,
// so any late-firing boot callbacks become no-ops.
// ============================================================
(function _ephemeralUrlHashTrigger() {
    try {
        if (window.location.hash !== '#ephemeral=true') return;

        var fire = function () {
            try {
                startEphemeralSession();
            } catch (e) {
                console.error('[TEMPORARY URL] startEphemeralSession threw:', e);
            }
            try {   // after ephemeralHotSwapSeed()
                if (sessionStorage.getItem('safekeepSeedCleared')) {
                    sessionStorage.removeItem('safekeepSeedCleared');
                    showStatus('The old seed was cleared. Load a new temporary seed phrase to continue.', 'success');
                }
            } catch (_) {}
        };

        // Latch the boot flags immediately so SafeKeepOS.boot() can't race us.
        // startEphemeralSession sets these too, but belt-and-suspenders: if the
        // normal boot path fires between script parse and DOMContentLoaded,
        // these flags turn it into a no-op.
        window._bootCompleted = true;
        window._SKB_DEVBOOT_FIRED = true;

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', fire, { once: true });
        } else {
            // DOM is already parsed (e.g. script was deferred). Fire now.
            fire();
        }

        console.log('[TEMPORARY URL] #ephemeral=true detected — bypassing lock overlay.');
    } catch (e) {
        console.error('[TEMPORARY URL] Detection failed:', e);
    }
})();


// ============================================================
// AMNESIA MODE — Stateless Boot System
// ============================================================

/**
 * Amnesia Mode state. Stored in sessionStorage (RAM only) so it
 * persists across tool navigation but vanishes on power-off.
 * NEVER written to disk/localStorage.
 */
function isAmnesiaMode() {
    try {
        return sessionStorage.getItem('safekeep_amnesia') === '1';
    } catch (e) { return false; }
}

function setAmnesiaMode(enabled) {
    try {
        if (enabled) {
            sessionStorage.setItem('safekeep_amnesia', '1');
        } else {
            sessionStorage.removeItem('safekeep_amnesia');
        }
    } catch (e) {}
    _updateAmnesiaBadge();
}

/**
 * Called when the toggle is flipped on the welcome screen.
 */
function amnesiaToggleChanged(checked) {
    setAmnesiaMode(checked);
    var track = document.getElementById('amnesia-toggle-track');
    var thumb = document.getElementById('amnesia-toggle-thumb');
    if (checked) {
        if (track) track.style.background = '#8b5cf6';
        if (thumb) { thumb.style.transform = 'translateX(20px)'; thumb.style.background = '#fff'; }
    } else {
        if (track) track.style.background = 'var(--skb-bg-input)';
        if (thumb) { thumb.style.transform = 'translateX(0)'; thumb.style.background = 'var(--skb-text-muted)'; }
    }
}

/**
 * Update the ghost badge visibility on the dashboard.
 *
 * Two sub-flavors of the badge:
 *   • Amnesia Mode from a normal boot — user CAN exit amnesia and save
 *     to the mounted encrypted vault. Show the "Save to Vault" button.
 *   • Ephemeral Boot (#ephemeral=true) — the encrypted vault is not
 *     even MOUNTED, so "Save to Vault" would land on the unencrypted
 *     OS partition. Hide the save button entirely and update the
 *     sub-text to tell the user to power off + reboot normally.
 */
function _updateAmnesiaBadge() {
    var badge = document.getElementById('amnesia-ghost-badge');
    if (!badge) return;

    var isEphemeral = (typeof _isEphemeralBoot === 'function') && _isEphemeralBoot();
    var showBadge = isAmnesiaMode() || isEphemeral;
    badge.style.display = showBadge ? 'block' : 'none';

    // Swap sub-text + save button visibility for ephemeral vs. amnesia
    var titleEl = document.getElementById('amnesia-ghost-title');
    var subEl = document.getElementById('amnesia-ghost-subtext');
    var saveBtn = document.getElementById('amnesia-save-btn');

    if (isEphemeral) {
        if (titleEl) titleEl.innerHTML = 'TEMPORARY BOOT — VAULT UNMOUNTED';
        if (subEl) subEl.textContent = 'The encrypted vault is not mounted, so nothing here is saved. To keep a seed, write down its words, then Lock: you go back to the unlock screen, where you can open your vault.';
        if (saveBtn) saveBtn.style.display = 'none';
    } else {
        if (titleEl) titleEl.innerHTML = 'TEMPORARY SESSION ACTIVE';
        if (subEl) subEl.textContent = 'Volatile RAM only — nothing is saved to disk. Seed vanishes on power off.';
        if (saveBtn) saveBtn.style.display = '';
    }
}

/**
 * Escape hatch: user clicked "Save to Vault" while in Amnesia Mode.
 * Exits amnesia mode, then triggers a real disk save via SafeKeepOS.
 */
async function amnesiaSaveToVault() {
    var seed = window.SeedSession ? window.SeedSession.get() : null;
    if (!seed || !seed.mnemonic) {
        showStatus('No active seed in session to save.', 'error');
        return;
    }

    // CIRCUIT BREAKER: ephemeral boot has NO encrypted vault mounted.
    // "Save to Vault" would write plaintext words to the unencrypted
    // OS partition. The ONLY path to persistence from an ephemeral
    // session is: write down words, power off, reboot normally, unlock
    // the real vault, then enter them via the Setup Wizard.
    if (_isEphemeralBoot()) {
        showStatus('Cannot save — this is a Temporary boot. The encrypted vault is not mounted; a save would land on unencrypted OS storage. To keep this seed, write its words down, then Lock: you go back to the unlock screen, where you can open your vault.', 'error');
        return;
    }

    // Confirm intent
    if (!confirm('This will exit Temporary Session mode and save the active seed to the encrypted vault on disk. Continue?')) return;

    // Disable amnesia mode
    setAmnesiaMode(false);

    // Trigger a real disk write via the original (unpatched) restoreMasterSeed.
    // The gatekeeper checks isAmnesiaMode() at call time, so with amnesia off,
    // the original function runs and writes to the vault.
    try {
        var result = await window.SafeKeepOS.restoreMasterSeed(seed.mnemonic);
        showStatus('Seed saved to vault. Temporary Session disabled.', 'success');
        _updateAmnesiaBadge();
    } catch (err) {
        // Re-enable amnesia if the save failed
        setAmnesiaMode(true);
        showStatus('Failed to save to vault: ' + err.message, 'error');
    }
}


// ============================================================
// PERSISTENCE GATEKEEPER — Amnesia Mode Blockade
// ============================================================
// Monkey-patches SafeKeepOS to intercept disk writes when
// Amnesia Mode is active. This runs once after boot-entry.js
// has exposed SafeKeepOS on window.

function _installAmnesiaGatekeeper() {
    var os = window.SafeKeepOS;
    if (!os || os._amnesiaPatched) return;

    // Patch generateMasterSeed: skip disk write in amnesia mode.
    var _origGenerate = os.generateMasterSeed;
    os.generateMasterSeed = async function(strength) {
        if (isAmnesiaMode()) {
            // Derive seed in RAM only — no disk write
            var btc = window.BtcMath;
            if (!btc || !btc.bip39) throw new Error('BtcMath library not loaded.');
            var _strength = strength || 256;
            var _byteLen = _strength / 8;
            var mnemonic;
            // The hardened, health-checked draw, or nothing.
            if (typeof window.generateHardenedEntropy !== 'function') throw new Error('Seed generation stopped: the checked random number source (entropy-harden.js) is not loaded. Rebuild the app.');
            var _hardened = await window.generateHardenedEntropy(_byteLen);
            mnemonic = btc.bip39.entropyToMnemonic(_hardened, btc.wordlist);
            _hardened.fill(0);
            var seed = await btc.bip39.mnemonicToSeed(mnemonic);
            var master = btc.HDKey.fromMasterSeed(seed);
            var fingerprint = master.fingerprint.toString(16).toUpperCase().padStart(8, '0');
            if (seed instanceof Uint8Array) seed.fill(0);
            var wordCount = mnemonic.trim().split(/\s+/).length;
            window.SeedSession.set({
                type: 'seed', mnemonic: mnemonic, fingerprint: fingerprint,
                label: 'Master Seed', keyFormat: 'slip132', addressType: '84',
                wordCount: wordCount, default: true
            });
            // CRITICAL: mirror vtmp_loadTempSeed() — flip the volatile flag
            // and activate the storage firewall so any subsequent
            // _silentDownload or restoreMasterSeed call is blocked and the
            // "Save to Vault" / "Export Backup" UI is hidden.
            _vaultVolatile = true;
            try { _updateVolatileFirewall(); } catch (_) {}
            console.log('[TEMPORARY] Seed generated in RAM only — no disk write. Volatile firewall engaged.');
            // Return diskVerified: true so callers do NOT hit the hard-stop.
            // The seed is safely in volatile RAM, which is correct for amnesia mode.
            return { mnemonic: mnemonic, fingerprint: fingerprint, wordCount: wordCount, diskVerified: true, amnesia: true };
        }
        return _origGenerate.apply(os, arguments);
    };

    // Patch restoreMasterSeed: skip disk write in amnesia mode
    var _origRestore = os.restoreMasterSeed;
    os.restoreMasterSeed = async function(mnemonic) {
        if (isAmnesiaMode()) {
            var btc = window.BtcMath;
            if (!btc || !btc.bip39) throw new Error('BtcMath library not loaded.');
            var words = mnemonic.trim().split(/\s+/);
            var normalized = words.join(' ');
            if (words.length !== 12 && words.length !== 24) throw new Error('Expected 12 or 24 words, got ' + words.length);
            if (!btc.bip39.validateMnemonic(normalized, btc.wordlist)) throw new Error('Invalid mnemonic: bad checksum or unknown words');
            var seed = await btc.bip39.mnemonicToSeed(normalized);
            var master = btc.HDKey.fromMasterSeed(seed);
            var fingerprint = master.fingerprint.toString(16).toUpperCase().padStart(8, '0');
            if (seed instanceof Uint8Array) seed.fill(0);
            window.SeedSession.set({
                type: 'seed', mnemonic: normalized, fingerprint: fingerprint,
                label: 'Master Seed', keyFormat: 'slip132', addressType: '84',
                wordCount: words.length, default: true
            });
            // CRITICAL: mirror vtmp_loadTempSeed() — flip the volatile flag
            // and activate the storage firewall. Without this an ephemeral
            // session that restored via the Setup Wizard would still show
            // "Save to Vault" / "Export Backup" controls and let
            // _silentDownload slip through.
            _vaultVolatile = true;
            try { _updateVolatileFirewall(); } catch (_) {}
            console.log('[TEMPORARY] Seed restored in RAM only — no disk write. Volatile firewall engaged.');
            // Return diskVerified: true so callers do NOT hit the hard-stop.
            return { mnemonic: normalized, fingerprint: fingerprint, wordCount: words.length, diskVerified: true, amnesia: true };
        }
        return _origRestore.apply(os, arguments);
    };

    os._amnesiaPatched = true;
    console.log('[TEMPORARY] Persistence gatekeeper installed.');
}


