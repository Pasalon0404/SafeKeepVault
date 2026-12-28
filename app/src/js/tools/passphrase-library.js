// ============================================================
// THE CIPHER — Passphrase Library (cipher_* namespace)
// ============================================================

var _cipherActiveSlug = null; // currently loaded entry
var _cipherDirty = true;      // tracks whether workspace has unsaved edits
// Where the workspace passphrase came from. Typed and loaded passphrases are
// confirmed by re-typing (catches typos); a generated one can't be mistyped
// in the field, so instead the user checks their WRITTEN copy against it.
var _cipherSource = 'typed';  // 'typed' | 'loaded' | 'generated'
var _cipherVerified = false;  // generated only: written copy checked
var _cipherGenInfo = null;    // generated only: { passphrase, words, bits }

/**
 * HTML-escape helper for nicknames.
 */
function _cipherEscape(str) {
    var d = document.createElement('div');
    d.textContent = str || '';
    return d.innerHTML;
}

/**
 * Open/close the inline Generator under the passphrase field. Pass a boolean
 * to force a state; with no argument it toggles. Opening it shows the current
 * draw, or generates one straight away if there is none.
 */
function cipher_toggleGenerator(open) {
    var panel = document.getElementById('cipher-gen-panel');
    var btn = document.getElementById('cipher-gen-btn');
    if (!panel) return;
    if (typeof open !== 'boolean') open = panel.style.display === 'none';
    panel.style.display = open ? 'block' : 'none';
    if (btn) btn.textContent = open ? 'Close' : 'Generate';
    if (open) pp_render();   // re-shows the current draw, or makes the first one
}

/**
 * Sync the parts of the workspace that depend on where the passphrase came
 * from: read-only field + Edit button, badge, Confirm vs. written-copy check.
 * For a generated passphrase it also drives the action row; typed and loaded
 * passphrases keep using cipher_onConfirmInput / cipher_open for that.
 */
function _cipherApplySourceUI() {
    var generated = _cipherSource === 'generated';
    var show = function(id, on, display) {
        var el = document.getElementById(id);
        if (el) el.style.display = on ? (display || 'block') : 'none';
    };

    var field = document.getElementById('cipher-passphrase');
    field.readOnly = generated;
    field.type = 'text';
    show('cipher-edit-btn', generated, 'inline-block');
    var genBtn = document.getElementById('cipher-gen-btn');
    if (genBtn) genBtn.disabled = false;

    var badge = document.getElementById('cipher-pp-badge');
    if (badge) {
        badge.textContent = generated && _cipherGenInfo
            ? 'Generated · ' + _cipherGenInfo.words + ' words · ' + _cipherGenInfo.bits + ' bits' + (_cipherVerified ? ' · copy checked' : '')
            : '';
        badge.style.display = generated ? 'inline' : 'none';
    }

    show('cipher-confirm-block', !generated);
    show('cipher-verify-block', generated);
    show('cipher-verify-intro', generated && !_cipherVerified);
    show('cipher-verify-step', false);
    show('cipher-verify-done', generated && _cipherVerified);
    var verifyInput = document.getElementById('cipher-verify-input');
    if (verifyInput) verifyInput.value = '';
    var verifyStatus = document.getElementById('cipher-verify-status');
    if (verifyStatus) verifyStatus.textContent = '';

    if (!generated) return;

    var matchEl = document.getElementById('cipher-match-status');
    if (matchEl) matchEl.textContent = '';
    show('cipher-action-row', true);
    show('cipher-prematch-row', false);
    show('pp-print-btn', true, 'inline-block');

    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
    var saveBtn = document.getElementById('cipher-save-btn');
    if (saveBtn) {
        var canSave = !amnesia && _cipherVerified && _cipherDirty;
        saveBtn.disabled = !canSave;
        saveBtn.style.opacity = canSave ? '1' : '0.4';
        saveBtn.title = amnesia ? 'Temporary Session: saving disabled'
                      : (!_cipherVerified ? 'Check your written copy first' : '');
    }

    _cipherUpdateUseBtn();

    show('pp-fp-preview', true);
    _pp_computeLiveFP(field.value);
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var baseFpEl = document.getElementById('pp-fp-base');
    if (baseFpEl) baseFpEl.textContent = (session && session.fingerprint) || '--------';
}

/**
 * Turn a generated passphrase back into an editable, typed one. Editing
 * means it no longer matches what the user wrote down, so it goes back
 * through the normal Confirm step.
 */
function cipher_editGenerated() {
    _cipherSource = 'typed';
    _cipherVerified = false;
    _cipherGenInfo = null;
    _cipherDirty = true;
    document.getElementById('cipher-confirm').value = '';
    _cipherApplySourceUI();
    cipher_onConfirmInput();
    var field = document.getElementById('cipher-passphrase');
    field.focus();
    showStatus('Passphrase is editable. Confirm it below once you are done.', 'info');
}

/**
 * Start the written-copy check: hide the passphrase and ask the user to
 * type it from what they wrote down.
 */
function cipher_startVerify() {
    if (_cipherSource !== 'generated') return;
    cipher_toggleGenerator(false);
    var genBtn = document.getElementById('cipher-gen-btn');
    if (genBtn) genBtn.disabled = true;   // the generator output shows the passphrase
    document.getElementById('cipher-passphrase').type = 'password';
    document.getElementById('cipher-verify-intro').style.display = 'none';
    document.getElementById('cipher-verify-step').style.display = 'block';
    document.getElementById('cipher-verify-status').textContent = '';
    var input = document.getElementById('cipher-verify-input');
    input.value = '';
    input.focus();
}

/**
 * Compare what the user typed from their written copy with the passphrase.
 */
function cipher_checkVerify() {
    if (_cipherSource !== 'generated') return;
    var input = document.getElementById('cipher-verify-input');
    var statusEl = document.getElementById('cipher-verify-status');
    if (!input.value) { statusEl.textContent = 'Type the passphrase from your written copy first.'; statusEl.style.color = 'var(--skb-text-muted)'; return; }

    if (input.value === document.getElementById('cipher-passphrase').value) {
        _cipherVerified = true;
        _cipherApplySourceUI();
        showStatus('Your written copy matches. You can now save the passphrase.', 'success');
    } else {
        input.value = '';
        statusEl.textContent = 'That does not match. Check your written copy carefully — capitals, separators, and any number or symbol all count. Use "Show passphrase again" to fix your copy.';
        statusEl.style.color = 'var(--skb-danger)';
        input.focus();
    }
}

/**
 * Leave the written-copy check and show the passphrase again.
 */
function cipher_cancelVerify() {
    _cipherApplySourceUI();
}

/**
 * Paste guard for the confirmation fields: a pasted copy proves nothing.
 */
function cipher_blockPaste(e) {
    if (e && e.preventDefault) e.preventDefault();
    showStatus('Paste is turned off here — type it, so the check actually catches mistakes.', 'info');
    return false;
}

/**
 * Whether the workspace passphrase has passed its check: the written-copy
 * check for a generated one, a matching Confirm for a typed or loaded one.
 * Gates both Save and "Use this wallet now".
 */
function _cipherReady() {
    var passphrase = document.getElementById('cipher-passphrase').value;
    if (!passphrase) return false;
    if (_cipherSource === 'generated') return _cipherVerified;
    return document.getElementById('cipher-confirm').value === passphrase;
}

/**
 * Sync the "Use this wallet now" button: enabled once the passphrase is
 * ready, and shown as in use when it is already the session's passphrase.
 */
function _cipherUpdateUseBtn() {
    var btn = document.getElementById('cipher-use-btn');
    if (!btn) return;
    var passphrase = document.getElementById('cipher-passphrase').value;
    var ready = _cipherReady();
    var active = (window.SeedSession && window.SeedSession.getPassphrase) ? window.SeedSession.getPassphrase() : '';
    var inUse = ready && active === passphrase;
    btn.disabled = !ready || inUse;
    // "In use" is a status, not an unavailable action — keep it readable
    btn.style.opacity = (btn.disabled && !inUse) ? '0.4' : '1';
    btn.style.color = inUse ? 'var(--skb-secondary, #28a745)' : '';
    btn.textContent = inUse ? '\u2713 Wallet in use' : 'Use this wallet now';
    btn.title = !ready ? (_cipherSource === 'generated' ? 'Check your written copy first' : 'Confirm the passphrase first')
              : (inUse ? 'Switch back to the base wallet from the Dashboard' : '');
}

/**
 * Switch the session to this passphrase wallet without leaving the Library
 * (same as loading it on the Dashboard and clicking Apply).
 */
async function cipher_useNow() {
    if (!_cipherReady()) {
        showStatus(_cipherSource === 'generated' ? 'Check your written copy of the passphrase first.' : 'Confirm the passphrase first.', 'error');
        return;
    }
    try {
        var newFP = await _applySessionPassphrase(document.getElementById('cipher-passphrase').value,
            (document.getElementById('cipher-nickname') || {}).value || '');
        _cipherUpdateUseBtn();
        showStatus('Now using this passphrase wallet. Fingerprint: <strong>' + newFP.toUpperCase() + '</strong>. All tools derive from it until you switch back on the Dashboard.', 'success');
    } catch (err) {
        showStatus('Could not use this passphrase: ' + err.message, 'error');
    }
}

/**
 * Called on passphrase input keystroke — sync confirm validation.
 */
function cipher_onPassphraseInput() {
    // Mark workspace as dirty when user edits the passphrase
    _cipherDirty = true;
    // Hand-editing a loaded passphrase makes it a typed one
    if (_cipherSource === 'loaded') _cipherSource = 'typed';
    // Re-validate the confirm field whenever the passphrase changes
    cipher_onConfirmInput();
}

/**
 * Initialize The Cipher when it opens.
 * Checks amnesia mode, refreshes the archive list, clears workspace.
 */
async function cipher_init() {
    // Amnesia Mode check
    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
    var banner = document.getElementById('cipher-amnesia-banner');
    var saveBtn = document.getElementById('cipher-save-btn');

    if (banner) banner.style.display = amnesia ? 'block' : 'none';
    if (saveBtn) {
        saveBtn.disabled = amnesia;
        saveBtn.style.opacity = amnesia ? '0.4' : '';
        saveBtn.title = amnesia ? 'Temporary Session: saving disabled' : '';
    }

    // Collapse generator by default
    cipher_toggleGenerator(false);

    // Init the revert/print buttons based on current passphrase state
    pp_initApplySection();

    // Refresh archive list
    await cipher_refreshArchive();

    // Clear workspace for fresh start
    cipher_new(true);
}

/**
 * Refresh the archive sidebar from SafeKeepOS.listPassphrases().
 */
async function cipher_refreshArchive() {
    var container = document.getElementById('cipher-archive-list');
    if (!container) return;

    var os = window.SafeKeepOS;
    if (!os || !os.listPassphrases) {
        container.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 1rem 0; text-align: center;">OS bridge unavailable</div>';
        return;
    }

    var entries = await os.listPassphrases();
    if (!entries || entries.length === 0) {
        container.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 1rem 0; text-align: center;">No saved passphrases</div>';
        return;
    }

    var html = '';
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var isActive = e.slug === _cipherActiveSlug;
        html += '<button type="button" onclick="cipher_open(' + _svEsc(JSON.stringify(e.slug)) + ')" ' +
            'style="display: block; width: 100%; text-align: left; padding: 0.5rem 0.6rem; margin-bottom: 0.25rem; ' +
            'background: ' + (isActive ? 'var(--skb-bg-input)' : 'transparent') + '; ' +
            'border: 1px solid ' + (isActive ? 'var(--skb-primary)' : 'var(--skb-border)') + '; ' +
            'border-radius: var(--skb-radius-sm); cursor: pointer; color: var(--skb-text); font-size: 0.8125rem; font-weight: ' + (isActive ? '600' : '400') + ';">' +
            _cipherEscape(e.nickname) +
            '<div style="font-size: 0.6875rem; color: var(--skb-text-dim); margin-top: 0.15rem; font-family: var(--skb-mono); word-break: break-all;">' +
            _cipherEscape(e.masked) + '</div>' +
            '</button>';
    }
    container.innerHTML = html;
}

/* { nickname, passphrase } as last opened or saved; null = a new entry. */
var _cipherClean = null;

/* Would clearing the workspace lose a passphrase? Not when it's in use. */
function _cipherUnsaved() {
    var pp = document.getElementById('cipher-passphrase').value;
    if (!pp) return false;
    if (_cipherClean) {
        var nickname = document.getElementById('cipher-nickname').value.trim();
        return _cipherClean.nickname !== nickname || _cipherClean.passphrase !== pp;
    }
    return !(window.SeedSession && window.SeedSession.getPassphrase && window.SeedSession.getPassphrase() === pp);
}

function _cipherOkToDrop() {
    return !_cipherUnsaved() || confirm('This passphrase has changes that aren’t saved. Continue without saving them?');
}

/* A new nickname can be saved without typing the passphrase again. */
function cipher_onNicknameInput() {
    if (!_cipherClean) return;
    _cipherDirty = true;
    // A generated passphrase has no Confirm box: its written copy was checked.
    if (_cipherSource === 'generated') { if (_cipherVerified) _cipherApplySourceUI(); return; }
    cipher_onConfirmInput();
}

/**
 * Open a passphrase from the archive into the workspace.
 */
async function cipher_open(slug) {
    var os = window.SafeKeepOS;
    if (!os || !os.loadPassphrase) return;
    if (_cipherBusy()) return;
    if (!_cipherOkToDrop()) return;

    var result = await os.loadPassphrase(slug);
    if (!result.found) {
        showStatus('Passphrase not found: ' + slug, 'error');
        return;
    }

    _cipherActiveSlug = slug;
    _cipherClean = { nickname: String(result.nickname || '').trim(), passphrase: result.passphrase };
    _cipherSource = 'loaded';
    _cipherVerified = false;
    _cipherGenInfo = null;
    _cipherApplySourceUI();
    cipher_toggleGenerator(false);
    document.getElementById('cipher-nickname').value = result.nickname;
    document.getElementById('cipher-passphrase').value = result.passphrase;
    // Pre-fill confirmation for existing entries (no need to re-type what's already saved)
    document.getElementById('cipher-confirm').value = result.passphrase;
    var matchEl = document.getElementById('cipher-match-status');
    if (matchEl) { matchEl.textContent = 'Loaded from vault'; matchEl.style.color = 'var(--skb-secondary, #28a745)'; }

    // Show action row with all buttons for loaded entries
    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
    var actionRow = document.getElementById('cipher-action-row');
    if (actionRow) actionRow.style.display = 'block';
    var preRow = document.getElementById('cipher-prematch-row');
    if (preRow) preRow.style.display = 'none';

    var saveBtn = document.getElementById('cipher-save-btn');
    if (saveBtn) {
        // Loaded from archive → clean state, disable save until edited
        saveBtn.disabled = true;
        saveBtn.style.opacity = '0.4';
    }

    // Track that we loaded an unmodified archive entry
    _cipherDirty = false;

    // Show fingerprint preview for loaded passphrase
    var fpPreview = document.getElementById('pp-fp-preview');
    if (fpPreview) fpPreview.style.display = 'block';
    if (typeof _pp_computeLiveFP === 'function') _pp_computeLiveFP(result.passphrase);
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var baseFpEl = document.getElementById('pp-fp-base');
    if (baseFpEl) baseFpEl.textContent = (session && session.fingerprint) || '--------';

    // Show delete button for existing entries
    var deleteBtn = document.getElementById('cipher-delete-btn');
    if (deleteBtn) {
        deleteBtn.style.display = amnesia ? 'none' : 'inline-block';
    }
    var printBtn = document.getElementById('pp-print-btn');
    if (printBtn) printBtn.style.display = 'inline-block';
    _cipherUpdateUseBtn();

    await cipher_refreshArchive();
}

/**
 * Saving under a name that's in use replaces that note or passphrase: ask
 * first, unless it's the one that is open (activeSlug). true = go ahead.
 */
async function _okToReplaceSaved(kind, name, activeSlug) {
    var os = window.SafeKeepOS;
    if (!os || !os.findSavedName) return true;
    var slug = await os.findSavedName(kind, name);
    if (!slug || slug === activeSlug) return true;
    return confirm(kind === 'note'
        ? 'You already have a note called "' + name + '". Replace it?\n\nThe text saved in it now will be lost. To keep both, choose Cancel and change the title.'
        : 'You already have a saved passphrase called "' + name + '". Replace it?\n\nThe passphrase saved there now will be lost. If a wallet uses it and you have no other copy, you could lose access to that wallet. To keep both, choose Cancel and change the nickname.');
}

/* The open item is being saved under another name. true = rename it. */
function _askRename(kind, from, to) {
    return confirm('Rename the ' + (kind === 'note' ? 'note' : 'saved passphrase') + ' "' + from + '" to "' + to + '"?\n\nOK renames it. Cancel saves "' + to + '" and keeps "' + from + '" as well.');
}

/* After a rename: remove the old item, but only once the new one is really
   in the vault. false = the old one is still there. */
async function _finishRename(kind, oldSlug, newSlug) {
    if (!oldSlug || oldSlug === newSlug) return true;
    var os = window.SafeKeepOS;
    if (os.confirmSaved && !(await os.confirmSaved(kind, newSlug))) return false;
    var r = await (kind === 'note' ? os.deleteNote(oldSlug) : os.deletePassphrase(oldSlug));
    return !(r && r.deleted === false);
}

var _cipherSaving = false;
var _cipherWork = 0;   // goes up when the workspace is emptied

/* A save takes a few seconds: don't change the workspace meanwhile. */
function _cipherBusy() {
    if (_cipherSaving) showStatus('The passphrase is still being saved. Try again in a moment.', 'info');
    return _cipherSaving;
}

/**
 * Save the current workspace to the vault.
 */
async function cipher_save() {
    if (_cipherSaving) return;
    // Block in amnesia mode
    if (typeof isAmnesiaMode === 'function' && isAmnesiaMode()) {
        showStatus('Temporary Session active: passphrases cannot be saved to disk.', 'error');
        return;
    }

    var nickname = document.getElementById('cipher-nickname').value.trim();
    var passphrase = document.getElementById('cipher-passphrase').value;

    if (!nickname) {
        showStatus('A nickname is required to save.', 'error');
        document.getElementById('cipher-nickname').focus();
        return;
    }
    if (!passphrase) {
        showStatus('A passphrase is required to save.', 'error');
        document.getElementById('cipher-passphrase').focus();
        return;
    }
    // Same gates as the Save button, enforced here too
    if (!_cipherReady()) {
        showStatus(_cipherSource === 'generated' ? 'Check your written copy of the passphrase before saving.' : 'Passphrases do not match.', 'error');
        return;
    }

    var os = window.SafeKeepOS;
    if (!os || !os.savePassphrase) {
        showStatus('OS bridge unavailable — cannot save.', 'error');
        return;
    }

    var work = _cipherWork;
    _cipherSaving = true;   // from here on; a second click must not save twice
    var ok = false;
    try { ok = await _okToReplaceSaved('passphrase', nickname, _cipherActiveSlug); }
    finally { _cipherSaving = ok; }
    if (!ok) {
        showStatus('Not saved. Change the nickname to keep both.', 'info');
        document.getElementById('cipher-nickname').focus();
        return;
    }

    // Same passphrase, new nickname: a rename. A different passphrase is a new entry.
    var renameFrom = _cipherActiveSlug && _cipherClean && _cipherClean.passphrase === passphrase && _cipherClean.nickname !== nickname
        && _askRename('passphrase', _cipherClean.nickname, nickname) ? _cipherActiveSlug : null;

    var btn = document.getElementById('cipher-save-btn'), label = btn ? btn.textContent : '';
    var result, renamed = true;
    if (btn) { btn.textContent = 'Saving...'; btn.disabled = true; btn.style.opacity = '0.4'; }
    try {
        result = await os.savePassphrase(nickname, passphrase);
        if (result.saved) renamed = await _finishRename('passphrase', renameFrom, result.slug);
    } catch (e) {
        result = { saved: false, error: e && e.message };
    } finally {
        _cipherSaving = false;
        if (btn) btn.textContent = label;
    }
    if (result.saved && work !== _cipherWork) {   // the workspace was emptied meanwhile
        showStatus('Passphrase saved: ' + _cipherEscape(nickname), 'success');
        await cipher_refreshArchive();
        return;
    }
    if (result.saved) {
        _cipherActiveSlug = result.slug;
        _cipherClean = { nickname: nickname, passphrase: passphrase };
        // Clean, unless something was changed while it was being saved.
        _cipherDirty = document.getElementById('cipher-passphrase').value !== passphrase
            || document.getElementById('cipher-nickname').value.trim() !== nickname;
        if (renamed) showStatus('Passphrase saved: ' + nickname, 'success');
        else showStatus('Saved as "' + _cipherEscape(nickname) + '", but the old entry couldn’t be removed. Both are in the list.', 'error');

        // Dim the save button (clean state)
        var saveBtnPost = document.getElementById('cipher-save-btn');
        if (saveBtnPost) { saveBtnPost.disabled = !_cipherDirty; saveBtnPost.style.opacity = _cipherDirty ? '1' : '0.4'; }

        // Show delete button now that it's persisted
        var deleteBtn = document.getElementById('cipher-delete-btn');
        if (deleteBtn) deleteBtn.style.display = 'inline-block';

        await cipher_refreshArchive();
    } else {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
        showStatus('Not saved: ' + (result.error || 'unknown error') + (work === _cipherWork ? ' It’s still here: try again.' : ''), 'error');
    }
}

/**
 * Clear the workspace for a new entry.
 */
function cipher_new(force) {
    if (force !== true && (_cipherBusy() || !_cipherOkToDrop())) return;
    _cipherWork++;
    _cipherActiveSlug = null;
    _cipherClean = null;
    _cipherDirty = true; // fresh workspace is always saveable
    _cipherSource = 'typed';
    _cipherVerified = false;
    _cipherGenInfo = null;
    // A new entry gets a fresh generator draw (also drops the old one from memory)
    _ppDraw = null;
    pp_config.lastPassphrase = '';
    _cipherApplySourceUI();
    cipher_toggleGenerator(false);
    var printBtn = document.getElementById('pp-print-btn');
    if (printBtn) printBtn.style.display = 'none';
    document.getElementById('cipher-nickname').value = '';
    document.getElementById('cipher-passphrase').value = '';
    document.getElementById('cipher-confirm').value = '';
    var matchEl = document.getElementById('cipher-match-status');
    if (matchEl) matchEl.textContent = '';
    // Hide action row, show prematch
    var actionRow = document.getElementById('cipher-action-row');
    if (actionRow) actionRow.style.display = 'none';
    var preRow = document.getElementById('cipher-prematch-row');
    if (preRow) preRow.style.display = 'block';
    // Hide fingerprint preview
    var fpPreview = document.getElementById('pp-fp-preview');
    if (fpPreview) fpPreview.style.display = 'none';
    var deleteBtn = document.getElementById('cipher-delete-btn');
    if (deleteBtn) deleteBtn.style.display = 'none';
    cipher_refreshArchive();
}

/**
 * Delete the currently loaded passphrase.
 */
async function cipher_delete() {
    if (!_cipherActiveSlug || _cipherBusy()) return;

    var nickname = document.getElementById('cipher-nickname').value || _cipherActiveSlug;
    if (!confirm('Delete "' + nickname + '"? This cannot be undone.')) return;

    var os = window.SafeKeepOS;
    if (!os || !os.deletePassphrase) return;

    var del = await os.deletePassphrase(_cipherActiveSlug);
    if (del && del.deleted === false) { showStatus('Not deleted: ' + (del.error || 'unknown error'), 'error'); return; }
    showStatus('Passphrase deleted: ' + nickname, 'success');
    cipher_new(true);
    await cipher_refreshArchive();
}

/**
 * Put the generated passphrase into the Workspace field. The field locks
 * (Edit unlocks it) and there's no Confirm re-type; instead Save stays
 * disabled until the user checks their written copy (cipher_startVerify).
 */
function cipher_useGenerated() {
    if (!pp_config.lastPassphrase) {
        showStatus('Generate a passphrase first.', 'error');
        return;
    }
    document.getElementById('cipher-passphrase').value = pp_config.lastPassphrase;
    document.getElementById('cipher-confirm').value = '';
    _cipherSource = 'generated';
    _cipherVerified = false;
    _cipherGenInfo = { passphrase: pp_config.lastPassphrase, words: pp_config.wordCount, bits: pp_entropyBits() };
    _cipherDirty = true;
    cipher_toggleGenerator(false);
    _cipherApplySourceUI();

    var nicknameEl = document.getElementById('cipher-nickname');
    if (!nicknameEl.value.trim()) nicknameEl.focus();
    showStatus('Passphrase placed in the workspace. Write it down, then check your copy to unlock saving.', 'success');
}

/**
 * Validate the confirmation input against the passphrase field.
 * When matched: reveals the action row, fingerprint preview, and enables buttons.
 */
function cipher_onConfirmInput() {
    var passphrase = document.getElementById('cipher-passphrase').value;
    var confirm    = document.getElementById('cipher-confirm').value;
    var matchEl    = document.getElementById('cipher-match-status');
    var actionRow  = document.getElementById('cipher-action-row');
    var preRow     = document.getElementById('cipher-prematch-row');
    var fpPreview  = document.getElementById('pp-fp-preview');
    var saveBtn    = document.getElementById('cipher-save-btn');

    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();

    // Mark workspace as dirty whenever the user types in the confirm field
    _cipherDirty = true;

    // No passphrase entered yet
    if (!passphrase || !confirm) {
        if (matchEl) matchEl.textContent = '';
        if (actionRow) actionRow.style.display = 'none';
        if (preRow) preRow.style.display = 'block';
        if (fpPreview) fpPreview.style.display = 'none';
        return;
    }

    if (confirm === passphrase) {
        if (matchEl) {
            matchEl.textContent = 'Passphrases match';
            matchEl.style.color = 'var(--skb-secondary, #28a745)';
        }

        // Reveal the action row, hide prematch
        if (actionRow) actionRow.style.display = 'block';
        if (preRow) preRow.style.display = 'none';

        // Archive (Save) button — respect amnesia + dirty state
        if (saveBtn) {
            var canSave = !amnesia && _cipherDirty;
            saveBtn.disabled = !canSave;
            saveBtn.style.opacity = canSave ? '1' : '0.4';
        }
        var printBtn = document.getElementById('pp-print-btn');
        if (printBtn) printBtn.style.display = 'inline-block';
        _cipherUpdateUseBtn();

        // Show fingerprint preview and compute live FP
        if (fpPreview) fpPreview.style.display = 'block';
        if (typeof _pp_computeLiveFP === 'function') _pp_computeLiveFP(passphrase);
        var session = window.SeedSession ? window.SeedSession.get() : null;
        var baseFpEl = document.getElementById('pp-fp-base');
        if (baseFpEl) baseFpEl.textContent = (session && session.fingerprint) || '--------';
    } else {
        if (matchEl) {
            matchEl.textContent = 'Passphrases do not match';
            matchEl.style.color = 'var(--skb-danger)';
        }
        if (actionRow) actionRow.style.display = 'none';
        if (preRow) preRow.style.display = 'block';
        if (fpPreview) fpPreview.style.display = 'none';
    }
}


// ============================================================
// THE SCRIBE — Cipher Integration (psbt_cipher_* helpers)
// ============================================================

/**
 * Toggle the Cipher dropdown in The Scribe.
 * Fetches the passphrase list from SafeKeepOS on open.
 */
async function psbt_showCipherDropdown() {
    var dropdown = document.getElementById('psbt-cipher-dropdown');
    if (!dropdown) return;

    // Toggle visibility
    if (dropdown.style.display !== 'none') {
        dropdown.style.display = 'none';
        return;
    }
    dropdown.style.display = 'block';

    var listEl = document.getElementById('psbt-cipher-list');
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
        skui_autoHideDropdown('psbt-cipher-dropdown', 4000);
        return;
    }

    var html = '';
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        html += '<button type="button" data-slug="' + _cipherEscape(e.slug).replace(/"/g, '&quot;') + '" data-nickname="' + _cipherEscape(e.nickname).replace(/"/g, '&quot;') + '" ' +
            'onclick="psbt_loadFromCipher(this.dataset.slug, this.dataset.nickname)" ' +
            'style="display: block; width: 100%; text-align: left; padding: 0.45rem 0.5rem; margin-bottom: 0.2rem; ' +
            'background: transparent; border: 1px solid var(--skb-border); border-radius: 3px; cursor: pointer; color: var(--skb-text); font-size: 0.8125rem;">' +
            '<strong>' + _cipherEscape(e.nickname) + '</strong>' +
            '<div style="font-size: 0.6875rem; color: var(--skb-text-dim); margin-top: 0.1rem; font-family: var(--skb-mono);">' +
            _cipherEscape(e.masked) + '</div>' +
            '</button>';
    }
    listEl.innerHTML = html;
}

/**
 * Load a passphrase from The Cipher into The Scribe's passphrase field.
 */
async function psbt_loadFromCipher(slug, nickname) {
    var os = window.SafeKeepOS;
    if (!os || !os.loadPassphrase) return;

    var result = await os.loadPassphrase(slug);
    if (!result.found) {
        showStatus('Passphrase not found: ' + slug, 'error');
        return;
    }

    // Inject into The Scribe's passphrase input
    var input = document.getElementById('psbt-passphrase');
    if (input) {
        input.value = result.passphrase;
    }

    // Show the "loaded from" label
    var label = document.getElementById('psbt-cipher-loaded-label');
    var nameEl = document.getElementById('psbt-cipher-loaded-name');
    if (label) label.style.display = 'block';
    if (nameEl) nameEl.textContent = result.nickname;

    // Close the dropdown
    var dropdown = document.getElementById('psbt-cipher-dropdown');
    if (dropdown) dropdown.style.display = 'none';

    // Trigger the passphrase-changed handler to re-audit with the loaded passphrase
    if (typeof psbtOnPassphraseChanged === 'function') {
        psbtOnPassphraseChanged();
    }

    showStatus('Passphrase loaded from Passphrase Library: ' + result.nickname, 'success');
}


