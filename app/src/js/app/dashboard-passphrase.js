// ---- Dashboard Actions ----

/**
 * Called on every keystroke in the Dashboard passphrase input.
 * Does NOT auto-apply — just updates button visibility.
 * The user must click "Apply" to commit the passphrase.
 */
function _dash_onPassphraseInput() {
    // The passphrase changed: any half-finished confirmation no longer applies.
    _dash_hidePassphraseConfirm();
    _dash_updatePassphraseButtons();
}

/**
 * Toggle the Advanced Tools drawer open/closed on the dashboard.
 * Works by flipping `.is-open` on the `.dash-advanced` wrap — the drawer's
 * max-height transition handles the smooth expand/collapse animation.
 *
 * Kept deliberately simple: no measurement, no requestAnimationFrame,
 * no aria-controls regression. We just toggle a class and mirror the
 * state onto `aria-expanded` and `aria-hidden` for assistive tech.
 *
 * In sidebar mode (body.tool-active), the toggle button itself has
 * `pointer-events: none` via CSS, so this handler never fires there —
 * the drawer is always open in the sidebar.
 */
function dash_toggleAdvanced(btn) {
    if (!btn) return;
    var wrap = btn.closest('.dash-advanced');
    if (!wrap) return;

    var willOpen = !wrap.classList.contains('is-open');
    wrap.classList.toggle('is-open', willOpen);
    btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');

    var panel = document.getElementById('dash-advanced-content');
    if (panel) panel.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
}

function togglePassphraseVisibility() {
    // Dashboard wrapper — delegates to the unified Sprint 18 engine
    skui_toggleVis('dash-pp-input', 'dash-pp-vis-btn');
}

/**
 * Global sidebar seed status updater.
 * Mirrors the full dashboard identity card state into the compact sidebar
 * status box. Call this whenever the fingerprint or identity label changes.
 * Reads from the canonical dash-fingerprint / dash-identity-label elements.
 */
/* True when a seed is loaded (same test as the sidebar status box). */
function _sidebarHasSeed() {
    var fp = (document.getElementById('dash-fingerprint')?.textContent || '').trim();
    return !!(fp && fp !== '--------' && fp.length >= 4);
}

/* The sidebar's way home. With a seed: the Dashboard. Without one (a
   Temporary Session, or setup before a seed exists) the Dashboard's tools
   can't work, so go back to the welcome screen, where every restore option
   and, in a Temporary Session, "Unlock my vault instead" are. */
function sidebar_goHome() {
    if (_sidebarHasSeed()) { showState('state-dashboard'); return; }
    var psbt = document.getElementById('state-psbt-signer');
    if (typeof _psbtHwMode !== 'undefined' && _psbtHwMode && psbt && getComputedStyle(psbt).display !== 'none') {
        psbtBackToDashboard();   // its own way back to the welcome screen (wipes PSBT state)
        return;
    }
    try { if (typeof rlq_courierStop === 'function') rlq_courierStop(); } catch (_) {}
    welcome_returnNoSeed();
}

/* Back to the welcome screen with no seed loaded, keeping a Temporary
   Session's wording and buttons (transitionToWelcome sets a normal boot's). */
function welcome_returnNoSeed() {
    document.body.classList.remove('tool-active');
    transitionToWelcome();
    if (!_isEphemeralBoot()) return;
    try {
        var heading = document.querySelector('.welcome-message h2');
        var subtitle = document.querySelector('.welcome-message p');
        if (heading) heading.textContent = 'Temporary Session';
        if (subtitle) subtitle.textContent = 'RAM-only mode. Generate or restore a seed — it will live in memory only and vanish on power-off — or sign with a hardware wallet without loading any seed. Nothing is written to disk.';
        var hwb = document.getElementById('welcome-hw-btn');
        if (hwb) hwb.style.display = '';
        { const _tzb = document.getElementById('welcome-tz-btn'); if (_tzb && hwb) _tzb.style.display = hwb.style.display; }
        ['welcome-vault-btn', 'welcome-vault-note'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = ''; });
    } catch (_) {}
}

function _globalSeedStatusUpdate() {
    var statusEl = document.getElementById('sidebar-seed-status');
    if (!statusEl) return;

    var labelEl  = document.getElementById('sidebar-seed-label');
    var fpEl     = document.getElementById('sidebar-seed-fp');

    // Read canonical state from the full dashboard identity card
    var fp       = (document.getElementById('dash-fingerprint')?.textContent || '').trim();
    var identity = (document.getElementById('dash-identity-label')?.textContent || '').trim();

    var hasSeed  = fp && fp !== '--------' && fp.length >= 4;
    // With no seed there is no real Dashboard: the link goes back to the
    // welcome screen instead (sidebar_goHome).
    var homeEl = document.getElementById('sidebar-seed-home');
    if (homeEl) homeEl.textContent = hasSeed ? '\u2190 Dashboard' : '\u2190 Back to Welcome';

    if (hasSeed) {
        // Seed is loaded
        labelEl.textContent = identity || 'Seed Active';
        fpEl.textContent    = '[' + fp + ']';

        // ── Semantic color: teal for default seed, purple for passphrase wallet ──
        // Orange (--skb-primary) is reserved for actions/warnings — when the
        // seed is being modified by an active BIP-39 passphrase we paint the
        // sidebar (and the dashboard badge below) in --skb-passphrase-active
        // (#a78bfa). Detection is via the dashboard identity label, which
        // every passphrase-apply path (dash_applyPassphrase line 11617,
        // pp_apply line ~20060) sets to "Passphrase Wallet Active" before
        // calling this function — so the cascade is automatic for all four
        // apply/clear sites without any extra plumbing.
        var isPassphrase = identity.toLowerCase().indexOf('passphrase') >= 0;
        statusEl.style.borderColor = isPassphrase ? 'var(--skb-passphrase-active)' : 'var(--skb-secondary)';
        statusEl.style.background  = isPassphrase ? 'rgba(167, 139, 250, 0.08)' : 'rgba(34, 197, 94, 0.06)';
        labelEl.style.color        = isPassphrase ? 'var(--skb-passphrase-active)' : 'var(--skb-secondary)';
        // Fingerprint hex always renders in the text color (white, or near
        // black in the light theme) regardless of mode — the
        // border + label color carry the semantic teal-vs-purple cue,
        // while the fingerprint itself stays high-contrast for legibility.
        // Previously this matched the label color, which left the
        // passphrase-active fingerprint as low-contrast purple-on-purple.
        fpEl.style.color           = 'var(--skb-text)';

        // ── Dashboard badge: same semantic via class toggle ──
        // The dashboard fingerprint badge (.dash-fingerprint-badge) is a
        // pure-CSS-styled element (no inline color rules), so we drive its
        // passphrase-active state by adding/removing a modifier class. The
        // class is defined in the <style> block alongside the base badge
        // rules and overrides background/border/hover/focus to the same
        // purple. This keeps every fingerprint surface in the app in sync
        // with a single isPassphrase test.
        var dashBadge = document.getElementById('dash-fingerprint');
        if (dashBadge) {
            dashBadge.classList.toggle('dash-fingerprint-badge--passphrase', isPassphrase);
        }
    } else {
        // No seed loaded
        labelEl.textContent = 'Vault Locked';
        fpEl.textContent    = 'No seed loaded';
        statusEl.style.borderColor = 'var(--skb-danger)';
        statusEl.style.background  = 'rgba(239, 68, 68, 0.06)';
        labelEl.style.color        = 'var(--skb-danger)';
        fpEl.style.color           = 'var(--skb-text-dim)';

        // Defensive: clear the passphrase modifier so a previously-applied
        // purple state doesn't linger on the dashboard badge after a lock.
        var dashBadge = document.getElementById('dash-fingerprint');
        if (dashBadge) {
            dashBadge.classList.remove('dash-fingerprint-badge--passphrase');
        }
    }
    try { if (typeof sv_syncBanner === 'function') sv_syncBanner(); } catch (_) {}
}

/**
 * Update button visibility based on passphrase input state.
 * - Apply button: shown when text is present AND not yet applied (or differs from last applied)
 * - Clear button: shown when a passphrase is actively applied
 */
function _dash_updatePassphraseButtons() {
    var input = document.getElementById('dash-pp-input');
    var applyBtn = document.getElementById('dash-pp-apply-btn');
    var clearBtn = document.getElementById('dash-pp-clear-btn');

    var hasValue = input && input.value.length > 0;
    var isApplied = (typeof pp_config !== 'undefined') && pp_config._passphraseActive;

    // Show Apply if there's text AND either nothing applied yet, or the text changed
    if (applyBtn) {
        var needsApply = hasValue && (!isApplied || (input.value !== pp_config._lastAppliedPassphrase));
        applyBtn.style.display = needsApply ? 'inline-block' : 'none';
    }

    // Show Clear if anything is in the field (whether applied or just typed)
    if (clearBtn) {
        clearBtn.style.display = (hasValue || isApplied) ? 'inline-block' : 'none';
    }
}

/**
 * Apply the Dashboard passphrase: derive a new master fingerprint from
 * the current seed + passphrase, update the identity badge, and push
 * the passphrase into the global session.
 */
/**
 * Make `passphrase` the session's active BIP-39 passphrase: derive the new
 * master fingerprint, store the passphrase in both session layers, and update
 * the dashboard. Shared by the Dashboard's Apply and the Passphrase Library's
 * "Use this wallet now". Returns the new fingerprint; throws on failure.
 */
async function _applySessionPassphrase(passphrase, name) {
    var session = window.SeedSession ? window.SeedSession.get() : null;
    if (!session || !session.mnemonic) throw new Error('No seed loaded.');
    if (!window.BtcMath || !window.BtcMath.bip39 || !window.BtcMath.HDKey) throw new Error('Core crypto libraries not loaded.');

    // Derive root with passphrase
    var newFP = await _ppFingerprint(session.mnemonic, passphrase);

    // Store passphrase in both session layers
    if (window.SeedSession && window.SeedSession.setPassphrase) window.SeedSession.setPassphrase(passphrase);
    if (window.SafeKeepOS && window.SafeKeepOS.setPassphrase) window.SafeKeepOS.setPassphrase(passphrase);

    // Save base fingerprint (before passphrase) for revert
    if (typeof pp_config !== 'undefined') {
        if (!pp_config._baseFingerprint) {
            pp_config._baseFingerprint = session.fingerprint;
        }
        pp_config._lastAppliedFP = newFP;
        pp_config._lastAppliedPassphrase = passphrase;
        pp_config._passphraseActive = true;
    }

    // Keep the dashboard passphrase field in step when applied from elsewhere
    var dashInput = document.getElementById('dash-pp-input');
    if (dashInput) dashInput.value = passphrase;

    // Update dashboard fingerprint badge
    var dashFP = document.getElementById('dash-fingerprint');
    if (dashFP) dashFP.textContent = newFP;

    _activePpName = (typeof name === 'string' && name.trim()) ? name.trim() : null;

    // Update identity label → "Passphrase Wallet Active"
    var dashLabel = document.getElementById('dash-identity-label');
    if (dashLabel) dashLabel.textContent = 'Passphrase Wallet Active';

    // Update button states (Apply hides, Clear shows)
    _dash_updatePassphraseButtons();
    _globalSeedStatusUpdate();
    return newFP;
}

// The exact passphrase last loaded from the Passphrase Library into the
// Dashboard field. Library passphrases were checked against the written copy
// when they were saved, so they apply without being typed again. Anything
// typed (or a loaded one that was then edited) must be confirmed.
var _dashPpFromLibrary = null;
var _dashPpLibraryName = null;   // its name in the Library
// Name of the passphrase wallet in use (its Passphrase Library name), shown
// as the wallet card's title; null for a typed passphrase or none.
var _activePpName = null;

async function dash_applyPassphrase() {
    var input = document.getElementById('dash-pp-input');
    var passphrase = input ? input.value : '';

    if (!passphrase) {
        showStatus('Type a passphrase first, then click Apply.', 'error');
        return;
    }

    var session = window.SeedSession ? window.SeedSession.get() : null;
    if (!session || !session.mnemonic) {
        showStatus('No seed loaded. Cannot apply passphrase.', 'error');
        return;
    }

    if (passphrase !== _dashPpFromLibrary) {
        var box = document.getElementById('dash-pp-confirm');
        var confirmInput = document.getElementById('dash-pp-confirm-input');
        if (box && confirmInput) {
            confirmInput.value = '';
            _dash_setConfirmError('');
            box.style.display = 'block';
            confirmInput.focus();
            showStatus('Type the passphrase again below to confirm it.', 'info');
            return;
        }
    }
    await _dash_applyConfirmedPassphrase(passphrase);
}

/* Confirm & Apply: the retyped passphrase must match exactly (spaces count). */
async function dash_confirmPassphrase() {
    var input = document.getElementById('dash-pp-input');
    var confirmInput = document.getElementById('dash-pp-confirm-input');
    if (!input || !confirmInput) return;
    var passphrase = input.value;
    var again = confirmInput.value;
    confirmInput.value = '';
    if (!again) {
        _dash_setConfirmError('Type the passphrase again first.');
        confirmInput.focus();
        return;
    }
    if (again !== passphrase) {
        _dash_setConfirmError('They don\u2019t match, so nothing was applied. Check the passphrase above (Show reveals it) and type it again. Capitals and spaces count.');
        confirmInput.focus();
        return;
    }
    _dash_hidePassphraseConfirm();
    await _dash_applyConfirmedPassphrase(passphrase);
}

function dash_cancelPassphraseConfirm() {
    _dash_hidePassphraseConfirm();
    showStatus('Passphrase not applied.', 'info');
}

function _dash_hidePassphraseConfirm() {
    var box = document.getElementById('dash-pp-confirm');
    var confirmInput = document.getElementById('dash-pp-confirm-input');
    if (confirmInput) confirmInput.value = '';
    _dash_setConfirmError('');
    if (box) box.style.display = 'none';
}

function _dash_setConfirmError(text) {
    var err = document.getElementById('dash-pp-confirm-error');
    if (!err) return;
    err.textContent = text;
    err.style.display = text ? 'block' : 'none';
}

async function _dash_applyConfirmedPassphrase(passphrase) {
    try {
        var newFP = await _applySessionPassphrase(passphrase, passphrase === _dashPpFromLibrary ? _dashPpLibraryName : null);
        showStatus('Passphrase applied. New fingerprint: <strong>' + (newFP || '').toUpperCase() + '</strong>. All tools now derive from the passphrase wallet. Check that this fingerprint matches the one you recorded for it.', 'success');
    } catch (err) {
        showStatus('Failed to apply passphrase: ' + err.message, 'error');
    }
}

/**
 * Clear the active passphrase from RAM and reset the dashboard input.
 * Also resets the displayed fingerprint back to the base seed fingerprint
 * and restores the identity badge to "Master Seed Active".
 */
function dash_clearPassphrase() {
    var input = document.getElementById('dash-pp-input');
    if (input) input.value = '';
    _dashPpFromLibrary = null;
    _dashPpLibraryName = null;
    _activePpName = null;
    _dash_hidePassphraseConfirm();

    // Clear from both session stores
    if (window.SafeKeepOS && window.SafeKeepOS.clearPassphrase) {
        window.SafeKeepOS.clearPassphrase();
    }
    if (window.SeedSession && window.SeedSession.clearPassphrase) {
        window.SeedSession.clearPassphrase();
    }

    // Reset the displayed fingerprint to the base seed fingerprint
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var baseFP = (session && session.fingerprint) || '--------';
    // Also check pp_config for stored base fingerprint
    if (typeof pp_config !== 'undefined' && pp_config._baseFingerprint) {
        baseFP = pp_config._baseFingerprint;
    }
    var dashFP = document.getElementById('dash-fingerprint');
    if (dashFP) dashFP.textContent = baseFP;

    // Restore identity label → "Master Seed Active" (or the Seed Vault seed in use)
    var dashLabel = document.getElementById('dash-identity-label');
    if (dashLabel) dashLabel.textContent = (typeof sv_activeName === 'function' && sv_activeName()) ? 'Seed Vault: ' + sv_activeName() : 'Master Seed Active';

    // Clear passphrase-active state
    if (typeof pp_config !== 'undefined') {
        pp_config._passphraseActive = false;
        pp_config._lastAppliedFP = '';
        pp_config._lastAppliedPassphrase = '';
    }

    // Reset visibility toggle
    if (input) input.type = 'password';
    // Find the Show/Hide button (after Apply button)
    var applyBtn = document.getElementById('dash-pp-apply-btn');
    var showBtn = applyBtn ? applyBtn.nextElementSibling : null;
    if (showBtn && showBtn.textContent === 'Hide') showBtn.textContent = 'Show';

    // Update all button states
    _dash_updatePassphraseButtons();
    _globalSeedStatusUpdate();

    showStatus('Passphrase cleared from RAM. Fingerprint reset to base seed.', 'success');
}

/**
 * Toggle the Cipher Library dropdown on the Dashboard.
 */
async function dash_showCipherDropdown() {
    var dropdown = document.getElementById('dash-cipher-dropdown');
    if (!dropdown) return;

    // Toggle visibility
    if (dropdown.style.display !== 'none') {
        dropdown.style.display = 'none';
        return;
    }
    dropdown.style.display = 'block';

    var listEl = document.getElementById('dash-cipher-list');
    listEl.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">Loading...</div>';

    var os = window.SafeKeepOS;
    if (!os || !os.listPassphrases) {
        listEl.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">OS bridge unavailable</div>';
        return;
    }

    var entries = await os.listPassphrases();
    if (!entries || entries.length === 0) {
        listEl.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">You have no passphrases saved. Create one in the Passphrase Library.</div>';
        // Auto-dismiss the empty-state toast after 4s (resets on re-trigger)
        skui_autoHideDropdown('dash-cipher-dropdown', 4000);
        return;
    }

    var html = '';
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        html += '<button type="button" onclick="dash_loadFromCipher(\'' + e.slug.replace(/'/g, "\\'") + '\')" ' +
            'style="display: block; width: 100%; text-align: left; padding: 0.45rem 0.5rem; margin-bottom: 0.2rem; ' +
            'background: transparent; border: 1px solid var(--skb-border); border-radius: 3px; cursor: pointer; color: var(--skb-text); font-size: 0.8125rem;">' +
            '<strong>' + (typeof _cipherEscape === 'function' ? _cipherEscape(e.nickname) : e.nickname) + '</strong>' +
            '<div style="font-size: 0.6875rem; color: var(--skb-text-dim); margin-top: 0.1rem; font-family: var(--skb-mono);">' +
            (typeof _cipherEscape === 'function' ? _cipherEscape(e.masked) : e.masked) + '</div>' +
            '</button>';
    }
    listEl.innerHTML = html;
}

/**
 * Pick a passphrase from the Passphrase Library on the Dashboard: it fills
 * the field and is applied right away. Library passphrases were checked
 * against the written copy when they were saved, so there is nothing to
 * confirm; picking one is the choice. (Typed passphrases still need Apply
 * and typing twice.)
 */
async function dash_loadFromCipher(slug) {
    var os = window.SafeKeepOS;
    if (!os || !os.loadPassphrase) return;

    var result = await os.loadPassphrase(slug);
    if (!result.found) {
        showStatus('Passphrase not found: ' + slug, 'error');
        return;
    }

    // Fill the dashboard passphrase field (kept hidden), then apply it
    var input = document.getElementById('dash-pp-input');
    if (input) {
        input.value = result.passphrase;
        input.type = 'password'; // ensure hidden
    }
    _dashPpFromLibrary = result.passphrase;   // already checked when it was saved
    _dashPpLibraryName = result.nickname || null;
    _dash_hidePassphraseConfirm();

    // Close dropdown
    var dropdown = document.getElementById('dash-cipher-dropdown');
    if (dropdown) dropdown.style.display = 'none';

    _dash_updatePassphraseButtons();
    await _dash_applyConfirmedPassphrase(result.passphrase);
}


