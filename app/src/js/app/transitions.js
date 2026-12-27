// ---- State Transitions ----

/**
 * Convert an 8-hex-char Vault Fingerprint into a deterministic, human-readable
 * 3-word phrase using the BIP-39 English wordlist.
 *
 * The 32-bit integer parsed from `hexStr` is decomposed into three base-2048
 * digits (low → mid → high). Each digit picks a word from the 2048-word BIP-39
 * English wordlist; the words are returned Title-Cased and space-joined.
 *
 * The wordlist is read from `window.BtcMath.wordlist` — the same in-page bundle
 * already used by every `bip39.validateMnemonic(mnemonic, wordlist)` call site,
 * so no extra import or lazy-load is needed.
 *
 * Examples:
 *   '603DDD01' → indices [1281, 1979, 384] → "Parent Wash Copy"
 *   '00000000' → indices [   0,    0,   0] → "Abandon Abandon Abandon"
 *   'DEADBEEF' → indices [ ...        ...] → "Target Report Hungry"
 *
 * Returns '--------' when the wordlist isn't available or the hex is malformed,
 * matching the empty-state placeholder used elsewhere.
 */
function _generateVisualFingerprint(hexStr) {
    try {
        var wl = (window.BtcMath && window.BtcMath.wordlist) || null;
        if (!wl || wl.length < 2048) return '--------';
        if (typeof hexStr !== 'string' || !/^[0-9a-fA-F]{1,8}$/.test(hexStr)) {
            return '--------';
        }
        var n = parseInt(hexStr, 16);
        if (!Number.isFinite(n)) return '--------';
        var i1 = n % 2048; n = Math.floor(n / 2048);
        var i2 = n % 2048; n = Math.floor(n / 2048);
        var i3 = n % 2048;
        var w1 = wl[i1], w2 = wl[i2], w3 = wl[i3];
        if (!w1 || !w2 || !w3) return '--------';
        function tc(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
        return tc(w1) + ' ' + tc(w2) + ' ' + tc(w3);
    } catch (e) {
        return '--------';
    }
}

/**
 * Compute and stamp the Seed Nickname on the dashboard.
 *
 * The Seed Nickname is a deterministic 3-word phrase that identifies the
 * MASTER SEED. It is a convenience label only — it does NOT authenticate the
 * USB drive or detect a tampered/cloned OS (it is computed after unlock). Source of truth: SHA-256(normalized mnemonic) truncated to 8
 * hex chars — exactly `window.SafeKeepOS.vaultFingerprint()`. That 8-hex value
 * is fed to `_generateVisualFingerprint()` (BIP-39 mod-2048 visualizer).
 *
 * Because the input is the seed words alone, the same seed ALWAYS yields the
 * same 3-word phrase:
 *   - on every fresh USB build and on any physical drive,
 *   - across page reloads and lock/unlock cycles,
 *   - regardless of the BIP-39 passphrase (not part of the mnemonic words),
 *     derivation path, or address type.
 * A different seed (including a temporary-session seed) correctly yields a
 * different phrase, since it identifies the seed.
 *
 * History: a prior change derived this from the LUKS dm-crypt UUID of the
 * encrypted drive. Because cryptsetup randomizes that UUID at luksFormat time,
 * the phrase changed on every fresh build even for an identical seed — which
 * defeated its purpose (letting the user visually confirm "this is the same
 * seed"). It is once again seed-derived. The on-screen tooltip
 * ("derived from SHA-256(mnemonic)") now matches the implementation again.
 *
 * @param {string} [mnemonic] The active master mnemonic. Falls back to the
 *   live SeedSession mnemonic when omitted/empty.
 */
async function _updateDashVaultFingerprint(mnemonic) {
    var el = document.getElementById('dash-vault-fingerprint');
    var chip = document.getElementById('dash-vfp-cc');
    if (!el) return;
    try {
        var m = (typeof mnemonic === 'string' && mnemonic.trim()) ? mnemonic : _getActiveMnemonic();
        if (!m || !m.trim()) {
            if (chip) chip.setAttribute('data-empty', 'true');
            el.textContent = '--------';
            return;
        }
        var hex = await window.SafeKeepOS.vaultFingerprint(m);
        var phrase = hex ? _generateVisualFingerprint(hex) : '--------';
        if (phrase && phrase !== '--------') {
            el.textContent = '"' + phrase + '"';
            if (chip) chip.setAttribute('data-empty', 'false');
        } else {
            el.textContent = '--------';
            if (chip) chip.setAttribute('data-empty', 'true');
        }
    } catch (e) {
        console.error('[VAULT-ID] failed to compute identifier:', e);
        el.textContent = '--------';
        if (chip) chip.setAttribute('data-empty', 'true');
    }
}

/**
 * Read the currently active master mnemonic from SeedSession, if loaded.
 * Returns empty string if no seed is active.
 */
function _getActiveMnemonic() {
    try {
        var seedData = window.SeedSession && window.SeedSession.get && window.SeedSession.get();
        return (seedData && seedData.mnemonic) ? seedData.mnemonic : '';
    } catch (e) { return ''; }
}

function transitionToDashboard(seedData) {
    document.body.classList.remove('tool-active');
    document.body.classList.remove('onboarding-forge');
    document.getElementById('state-welcome').style.display = 'none';
    document.getElementById('state-loading').style.display = 'none';
    document.getElementById('state-psbt-signer').style.display = 'none';
    document.getElementById('state-dashboard').style.display = 'block';

    // ── Reset per-tool seed-derived caches ──
    // transitionToDashboard() is the single choke point through which every
    // seed-load event flows: vault unlock, temp-seed load (vtmp_loadTempSeed),
    // restore-from-backup, and the dev-mock seed path. By the time we reach
    // this function, SeedSession has the NEW active seed installed. Tool
    // caches like _bip85HasWork / xor_state.loadedSeed / _bip85LastResult
    // may still hold stale data from a previous seed session — wipe them
    // here so the next focus into any tool re-reads SeedSession freshly.
    // See _resetToolSeedCaches() for the full rationale.
    try { _resetToolSeedCaches(); } catch (_) {}

    // ── Storage Firewall DOM sync ──
    // Mirror the current `_vaultVolatile` flag onto the DOM by re-running
    // the firewall. This DOES NOT mutate the flag itself — it only syncs
    // the `data-volatile-hidden` attribute on every gated element to
    // match the live state.
    //
    // Why it lives here: prior to this addition only two of the seed-load
    // entry points (vtmp_loadTempSeed and vaultDoMasterUnlock) called
    // _updateVolatileFirewall() explicitly. The boot-time master unlock at
    // line 33251 + the Section 6 manual restore (line 11262) + the XOR
    // recovery path (line 11728) all skip it, relying on the static
    // `_vaultVolatile = false` initial value. That works on a clean boot,
    // but any path that touched the flag earlier in the session (or any
    // stale `data-volatile-hidden` attribute that snuck in via a corrupt
    // cache / service worker / race) leaves the codex-save / rlq-export
    // buttons hidden.
    //
    // Putting the sync here makes transitionToDashboard the single choke
    // point for firewall reconciliation. Safe for the temp-seed path
    // because vtmp_loadTempSeed sets `_vaultVolatile = true` BEFORE
    // calling this function — when the firewall runs here, it reads the
    // already-true flag and tags the gated elements correctly.
    try { if (typeof _updateVolatileFirewall === 'function') _updateVolatileFirewall(); } catch (_) {}

    // Populate identity card
    if (seedData) {
        document.getElementById('dash-fingerprint').textContent = seedData.fingerprint || '--------';
        const wc = seedData.wordCount || seedData.mnemonic?.trim().split(/\s+/).length || '??';
        document.getElementById('dash-word-count').textContent = `${wc} words loaded into RAM`;
    }
    // Seed Nickname — deterministic 3-word phrase derived from the master
    // seed (SHA-256 of the mnemonic). The same seed words always produce the
    // same phrase on every build/drive; independent of the BIP-39 passphrase.
    _updateDashVaultFingerprint(seedData && seedData.mnemonic ? seedData.mnemonic : '');

    // Transfer Drive — mount silently via the Transfer Watcher bridge (no
    // folder picker / permission prompt). Falls back to the manual button.
    try { if (typeof _transferAutoMount === 'function') _transferAutoMount(); } catch (_) {}

    // Update sidebar seed status indicator
    _globalSeedStatusUpdate();

    // Restore passphrase if one exists in session
    const pp = window.SafeKeepOS.getPassphrase();
    if (pp) {
        document.getElementById('dash-pp-input').value = pp;
    }

    // Show/hide the ghost badge based on amnesia mode state
    if (typeof _updateAmnesiaBadge === 'function') _updateAmnesiaBadge();

    // Fill the Dashboard (wallet card, Health). Arriving here at start-up
    // or after an unlock doesn't go through showState(), which used to be
    // the only caller, so Health stayed blank until another screen was
    // opened and closed.
    try { if (typeof dashv2_render === 'function') dashv2_render(); } catch (_) {}
    // Seed Vault: the Seed Vault button and the banner.
    try { if (typeof sv_refreshSwitcher === 'function') sv_refreshSwitcher(); } catch (_) {}
}

function transitionToWelcome() {
    // Helper: safe display setter. If any of these getElementById calls
    // return null (which can happen if a DOM node was removed during a
    // refactor), we must NOT throw — this function is on the critical
    // boot path and a throw here would strand the user on the loading
    // screen.
    function _setDisplay(id, value) {
        try {
            var el = document.getElementById(id);
            if (el) el.style.display = value;
        } catch (e) { /* non-fatal */ }
    }

    try { document.body.classList.remove('tool-active'); } catch (e) {}
    try { document.body.classList.remove('onboarding-forge'); } catch (e) {}
    _setDisplay('state-dashboard', 'none');
    _setDisplay('state-loading', 'none');
    _setDisplay('state-psbt-signer', 'none');
    _setDisplay('state-welcome', 'block');
    _setDisplay('generate-panel', 'none');
    _setDisplay('restore-panel', 'none');

    // Sync amnesia toggle checkbox to current session state
    try {
        var amnesiaOn = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
        var toggle = document.getElementById('amnesia-toggle');
        if (toggle) toggle.checked = amnesiaOn;
        // Sync visual state of the custom toggle switch
        if (typeof amnesiaToggleChanged === 'function') amnesiaToggleChanged(amnesiaOn);
    } catch (e) {
        console.warn('[BOOT] temporary-session toggle sync failed:', e && e.message);
    }

    // Hardware-wallet lock: if vault is initialized, hide Create/Restore
    // buttons and show the lock notice instead. All DOM queries are
    // null-guarded so a missing node can never throw out of this fn.
    try {
        const heading = document.querySelector('.welcome-message h2');
        const subtitle = document.querySelector('.welcome-message p');
        const wb = document.getElementById('welcome-buttons');
        const vln = document.getElementById('vault-locked-notice');
        if (vaultInitialized) {
            if (wb) wb.style.display = 'none';
            if (vln) vln.style.display = 'block';
            if (heading) heading.textContent = 'Master Seed Detected';
            if (subtitle) subtitle.textContent = 'This device already has a master seed stored in the vault. Use the Dashboard to access your tools, or perform a Factory Reset to start over.';
        } else {
            if (wb) wb.style.display = 'flex';
            if (vln) vln.style.display = 'none';
            const hwb = document.getElementById('welcome-hw-btn');
            if (hwb) hwb.style.display = (window.location.hash === '#ephemeral=true') ? '' : 'none';
            { const _tzb = document.getElementById('welcome-tz-btn'); if (_tzb && hwb) _tzb.style.display = hwb.style.display; }
            ['welcome-vault-btn', 'welcome-vault-note'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = (window.location.hash === '#ephemeral=true') ? '' : 'none'; });
            const seedFree = !_seedKept();
            if (wb) wb.classList.toggle('welcome-actions--seedfree', seedFree);
            const hbl = document.querySelector('.welcome-have-backup-label');
            if (hbl) hbl.textContent = seedFree ? 'Other kinds of backup' : 'I already have a backup';
            const rph = document.querySelector('#restore-panel h3');
            if (rph) rph.textContent = seedFree ? 'Enter Your Seed' : 'Restore Master Seed';
            const rsb = document.getElementById('rst-submit-btn');
            if (rsb) rsb.textContent = seedFree ? 'Load Seed' : 'Restore Seed';
            if (seedFree) {
                if (heading) heading.textContent = 'Enter your seed';
                if (subtitle) subtitle.textContent = 'This flash drive doesn\u2019t keep your seed. Scan your SeedQR or type your words to start: they stay in memory until you lock or shut down. Your passphrases, saved wallets and notes are in the vault.';
            } else {
                if (heading) heading.textContent = 'Welcome to SafeKeepVault';
                if (subtitle) subtitle.textContent = _skvDemoActive()
                    ? 'This is the demo file: everything stays in this browser tab, and nothing is kept when you close it. Create a new wallet, or bring back one you already have, but not for real funds.'
                    : 'Your keys stay on this flash drive and never touch the internet. Create a new wallet, or bring back one you already have.';
            }
        }
    } catch (e) {
        console.warn('[BOOT] welcome-message sync failed:', e && e.message);
    }
}


