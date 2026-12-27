// ---- Navigation ----

// Generic state transition function for all SPA states (including new absorbed tools)
// System screens — these replace the entire viewport (no sidebar)
var _systemScreens = ['state-loading', 'state-welcome', 'state-backup'];
// Tool screens — these show alongside the persistent Dashboard sidebar
var _toolScreens = [
    'state-psbt-signer', 'state-passphrase', 'state-seedxor', 'state-bip85',
    'state-descriptor', 'state-seedqr', 'state-entropy', 'state-transfer',
    'state-securenote', 'state-designer', 'state-armory', 'state-authenticator',
    'state-slip39', 'state-reliquary', 'state-archive', 'state-2fa', 'state-receive', 'state-connect'
];

function showState(stateId) {
    // (Pre-1.1beta: this router enforced an integrity lock that
    // refused tool navigation if boot.html failed self-hash
    // verification. The check was a cryptographic paradox — a
    // file can't meaningfully hash itself — so the gate, its
    // sentinel, and the whole attestation pipeline were removed.
    // Tool navigation is unconditional from here down.)

    // Seed XOR or Shamir Backup: shares made but not all checked — intercept
    // any attempt to leave that tool with a warning modal. The user can still
    // proceed ("Leave Anyway"), but must make an informed choice.
    // See _shardSoftIntercept() for the modal wiring.
    if (typeof isShardLocked === 'function' && isShardLocked() && stateId !== _shardLockedScreen()) {
        if (typeof _shardSoftIntercept === 'function' &&
            _shardSoftIntercept({ kind: 'nav', stateId: stateId })) {
            return;
        }
    }

    // Passphrase Library: leaving (or reopening) it empties the workspace.
    var _ppScreen = document.getElementById('state-passphrase');
    if (_ppScreen && _ppScreen.offsetParent && typeof _cipherUnsaved === 'function' && _cipherUnsaved()) {
        if (stateId === 'state-passphrase') return;
        if (!confirm('This passphrase isn’t saved. Leave the Passphrase Library anyway? The passphrase will be lost unless you have written it down.')) return;
    }

    if (stateId !== 'state-psbt-signer' && typeof _psbtHwMode !== 'undefined' && _psbtHwMode) {
        _psbtHwMode = false;
        if (typeof _psbtApplyHwUi === 'function') _psbtApplyHwUi();
    }
    // Transfer Drive: mount silently (no-op once mounted). The dashboard
    // also does this, but a temporary session can open a tool (e.g. hardware
    // signing) without ever showing the dashboard.
    try { if (typeof _transferAutoMount === 'function') _transferAutoMount(); } catch (_) {}
    var allStates = _systemScreens.concat(['state-dashboard']).concat(_toolScreens);
    var isTool = _toolScreens.indexOf(stateId) !== -1;
    var isDashboard = (stateId === 'state-dashboard');

    // Camera off, whichever tool had it on.
    if (window.SKScanner && SKScanner.stopAll) SKScanner.stopAll();

    // Cleanup active scanners/streams when leaving tools
    // (skip eob_cleanup when navigating TO state-entropy — listeners were just attached by eob_init)
    if (typeof sqr_cleanup === 'function') sqr_cleanup();
    if (typeof xfr_cleanup === 'function') xfr_cleanup();
    if (typeof eob_cleanup === 'function' && stateId !== 'state-entropy') eob_cleanup();
    if (typeof tfa_cleanup === 'function') tfa_cleanup();
    if (typeof rlq_courierStop === 'function') rlq_courierStop();

    // Wipe sensitive DOM remnants from the tool we're leaving,
    // but PRESERVE the 4 persistent tool states (Shard, Covenant, Forge, Lineage)
    if (typeof _wipeSensitiveDOM === 'function') _wipeSensitiveDOM(_persistentToolStates);

    // Reset every .skb-seed-accordion back to its collapsed summary-
    // row state on any navigation. This enforces the "seed display
    // starts hidden on tool entry" contract across the Armory,
    // Script, Covenant, Shard, Lineage, and SeedQR tools.
    if (typeof seedAccordionResetAll === 'function') seedAccordionResetAll();

    // Camera off when leaving: the Shamir share check's scanner.
    if (typeof s39_stopScanning === 'function') {
        try { s39_stopScanning(); } catch (_) {}
    }

    // Same for the Seed XOR share check's scanner.
    if (typeof xor_stopScanning === 'function') {
        try { xor_stopScanning(); } catch (_) {}
    }

    // ---- Hide everything first ----
    allStates.forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.classList.remove('state-visible'); el.style.display = 'none'; }
    });

    // ---- Persistent Sidebar Routing ----
    if (isTool) {
        // Tool active: Dashboard becomes sidebar, tool fills workspace
        document.body.classList.add('tool-active');
        var dash = document.getElementById('state-dashboard');
        if (dash) { dash.style.display = ''; dash.classList.add('state-visible'); }

        var toolEl = document.getElementById(stateId);
        if (toolEl) { toolEl.style.display = ''; toolEl.classList.add('state-visible'); }
    } else {
        // System screen or full Dashboard: no sidebar
        document.body.classList.remove('tool-active');
        var el = document.getElementById(stateId);
        if (el) { el.style.display = ''; el.classList.add('state-visible'); }
    }

    // Toggle global header: visible on system screens + full dashboard, hidden when tool active
    var globalHeader = document.querySelector('.boot-header');
    if (globalHeader) {
        globalHeader.style.display = isTool ? 'none' : '';
    }

    // Long tool descriptions show two lines, with "More about this tool".
    if (isTool) { try { skui_compactHero(document.getElementById(stateId)); } catch (_) {} }

    // (Session elapsed-time clock has been removed from the Command Center.)

    // Special handling for specific states
    if (isDashboard) {
        clearStatus();
        if (typeof dashv2_render === 'function') dashv2_render();
        // Keep the Transfer Drive mount banner in sync whenever the
        // dashboard is shown — the user may have mounted from inside
        // The Archive and navigated back.
        if (typeof _dashSyncMountStatus === 'function') _dashSyncMountStatus();
    } else if (stateId === 'state-seedxor') {
        xor_autoFillMasterSeed();
    } else if (stateId === 'state-bip85') {
        bip85_autoFillMasterSeed();
    } else if (stateId === 'state-descriptor') {
        desc_autoFillMasterSeed();
        // The first time the page opens: Saved Wallets when there are any,
        // Build Single when there aren't. After that, the tab last used.
        savedWallets_load().then(function () {
            if (_descTabChosen) return;
            _descTabChosen = true;
            if (_savedWallets.length && desc_state.mode === 'single') desc_setMode('saved');
        });
    } else if (stateId === 'state-seedqr') {
        sqr_autoFillMasterSeed();
    } else if (stateId === 'state-armory') {
        // The "Connecting <app>" guide shows only when Connect a wallet app opened this screen.
        if (!(typeof _cn !== 'undefined' && _cn.pending)) { var cg = document.getElementById('arm-connect-guide'); if (cg) cg.hidden = true; }
        arm_init();
        sv_render();
    } else if (stateId === 'state-designer') {
        wrec_init();
    } else if (stateId === 'state-authenticator') {
        auth_init();
    } else if (stateId === 'state-slip39') {
        s39_init();
    } else if (stateId === 'state-passphrase') {
        cipher_init();
    } else if (stateId === 'state-securenote') {
        codex_init();
    } else if (stateId === 'state-reliquary') {
        rlq_init();
    } else if (stateId === 'state-archive') {
        archive_init();
    }

    // Sidebar active-card highlighting: mark the Dashboard card matching the active tool
    var allCards = document.querySelectorAll('.dash-tool-card');
    for (var ci = 0; ci < allCards.length; ci++) {
        allCards[ci].classList.remove('sidebar-active');
    }
    if (isTool) {
        for (var ci = 0; ci < allCards.length; ci++) {
            // data-state names the screen for cards whose onclick doesn't
            // (the PSBT Signer opens through openPsbtSigner()).
            var oc = allCards[ci].getAttribute('data-state') || allCards[ci].getAttribute('onclick') || '';
            if (oc.indexOf(stateId) !== -1) {
                allCards[ci].classList.add('sidebar-active');
                break;
            }
        }
    }

    // Update the sidebar seed status indicator on every navigation
    if (typeof _globalSeedStatusUpdate === 'function') _globalSeedStatusUpdate();

    clearStatus();
}

