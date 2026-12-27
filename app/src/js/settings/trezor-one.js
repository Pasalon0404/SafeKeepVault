// ===========================================================================
// TREZOR ONE — PIN grid, unlock flow, PSBT co-signing, Device Options
// ===========================================================================
// The Trezor One shows a SHUFFLED 3×3 number grid on its own screen. Here the
// user clicks the matching square on a BLANK grid; only the positions are sent
// (keypad layout: 7 8 9 / 4 5 6 / 1 2 3), so SafeKeep never learns the PIN.
// Rule: never call trezorDetect() between trezorPromptPin() and
// trezorSendPin() — looking for the device resets its PIN request.
const _TZ_GRID_POSITIONS = [7, 8, 9, 4, 5, 6, 1, 2, 3];   // top-left → bottom-right
let _tzPin = null;   // { path, positions, resolve, busy } while the grid is open

function _tzPinEls() {
    let overlay = document.getElementById('tz-pin-overlay');
    if (overlay) return overlay;
    overlay = _psbtEl('div', { class: 'tz-pin-overlay', id: 'tz-pin-overlay', role: 'dialog',
                                'aria-modal': 'true', 'aria-labelledby': 'tz-pin-title' });
    const modal = _psbtEl('div', { class: 'tz-pin-modal' });
    modal.appendChild(_psbtEl('h3', { id: 'tz-pin-title' }, 'Unlock your Trezor'));
    modal.appendChild(_psbtEl('p', null,
        'Your Trezor is showing your numbers in a shuffled grid. Use the mouse: for each digit of your PIN, ' +
        'find it on the Trezor\'s screen, then click the button in the same spot below. ' +
        'The buttons here have no numbers on purpose, so SafeKeep never learns your PIN.'));
    const grid = _psbtEl('div', { class: 'tz-pin-grid', id: 'tz-pin-grid' });
    _TZ_GRID_POSITIONS.forEach(function (pos, i) {
        const row = ['top', 'middle', 'bottom'][Math.floor(i / 3)];
        const col = ['left', 'center', 'right'][i % 3];
        grid.appendChild(_psbtEl('button', { type: 'button', class: 'tz-pin-cell',
            'aria-label': row + ' ' + col, onclick: function () { _tzPinAdd(pos); } }, '•'));
    });
    modal.appendChild(grid);
    modal.appendChild(_psbtEl('div', { class: 'tz-pin-dots', id: 'tz-pin-dots', 'aria-live': 'polite' }));
    modal.appendChild(_psbtEl('div', { class: 'tz-pin-msg', id: 'tz-pin-msg', 'aria-live': 'polite' }));
    const actions = _psbtEl('div', { class: 'tz-pin-actions', id: 'tz-pin-actions' });
    actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', id: 'tz-pin-back',
        onclick: _tzPinBackspace }, '⌫ Backspace'));
    actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', id: 'tz-pin-enter',
        onclick: _tzPinSubmit }, 'Unlock'));
    actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', id: 'tz-pin-retry',
        style: 'display: none;', onclick: _tzPinRetry }, 'Show a new grid'));
    actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', id: 'tz-pin-cancel',
        onclick: function () { _tzPinClose({ ok: false, status: 'cancelled', error: 'PIN entry canceled.' }); } }, 'Cancel'));
    modal.appendChild(actions);
    overlay.appendChild(modal);
    // Window + capture phase: runs before the app-wide Escape (back to the
    // dashboard) and number-key dashboard shortcuts, which would otherwise
    // also react to keys typed into the grid.
    window.addEventListener('keydown', _tzPinKey, true);
    document.body.appendChild(overlay);
    return overlay;
}

function _tzPinRender(msg, isError) {
    const dots = document.getElementById('tz-pin-dots');
    if (dots && _tzPin) {
        const n = _tzPin.positions.length;
        dots.textContent = n ? '●'.repeat(n) : '';
        dots.setAttribute('aria-label', n + ' of up to 9 entered');
    }
    const m = document.getElementById('tz-pin-msg');
    if (m && msg !== undefined) { m.textContent = msg || ''; m.className = 'tz-pin-msg' + (isError ? ' error' : ''); }
    const busy = !_tzPin || _tzPin.busy;
    document.querySelectorAll('#tz-pin-grid .tz-pin-cell').forEach(b => { b.disabled = busy || (_tzPin && _tzPin.retryOnly); });
    const enter = document.getElementById('tz-pin-enter');
    const back = document.getElementById('tz-pin-back');
    const retry = document.getElementById('tz-pin-retry');
    const retryOnly = !!(_tzPin && _tzPin.retryOnly);
    if (enter) { enter.style.display = retryOnly ? 'none' : ''; enter.disabled = busy || !_tzPin.positions.length; }
    if (back) { back.style.display = retryOnly ? 'none' : ''; back.disabled = busy || !_tzPin.positions.length; }
    if (retry) { retry.style.display = retryOnly ? '' : 'none'; retry.disabled = busy; }
}

function _tzPinAdd(pos) {
    if (!_tzPin || _tzPin.busy || _tzPin.retryOnly || _tzPin.positions.length >= 9) return;
    _tzPin.positions += String(pos);
    _tzPinRender('');
}

function _tzPinBackspace() {
    if (!_tzPin || _tzPin.busy || _tzPin.retryOnly) return;
    _tzPin.positions = _tzPin.positions.slice(0, -1);
    _tzPinRender('');
}

function _tzPinKey(e) {
    if (!_tzPin) return;
    const overlay = document.getElementById('tz-pin-overlay');
    if (!overlay || !overlay.classList.contains('visible')) return;
    const k = e.key;
    // Only the grid's own keys are claimed; everything else (Tab, F-keys
    // and the kiosk lockdown) carries on as normal.
    if (!(/^[0-9]$/.test(k) || k === 'Backspace' || k === 'Enter' || k === 'Escape')) return;
    e.stopPropagation();
    // Enter means Unlock (or "Show a new grid" after a wrong PIN) wherever the
    // focus is — except on Cancel, which keeps its normal click.
    if (k === 'Enter' && e.target && e.target.id === 'tz-pin-cancel') return;
    e.preventDefault();
    if (k === 'Escape') { if (!_tzPin.busy) _tzPinClose({ ok: false, status: 'cancelled', error: 'PIN entry canceled.' }); return; }
    if (/^[1-9]$/.test(k)) { _tzPinAdd(Number(k)); return; }
    if (k === 'Backspace') { _tzPinBackspace(); return; }
    if (k === 'Enter') { if (_tzPin.retryOnly) _tzPinRetry(); else _tzPinSubmit(); }
}

async function _tzPinSubmit() {
    const os = window.SafeKeepOS;
    if (!_tzPin || _tzPin.busy || !_tzPin.positions.length) return;
    if (_tzPin.ask) {   // a question from the Trezor (recovery / settings): hand the positions back
        const pos = _tzPin.positions;
        _tzPin.positions = '';
        _tzPinClose({ ok: true, positions: pos });
        return;
    }
    const positions = _tzPin.positions;
    _tzPin.positions = '';               // never kept once sent
    _tzPin.busy = true;
    _tzPinRender('Checking the PIN on the Trezor…');
    let r;
    try { r = await os.trezorSendPin(_tzPin.path, positions); }
    catch (e) { r = { ok: false, error: 'Unexpected error: ' + (e && e.message ? e.message : e) }; }
    if (!_tzPin) return;
    _tzPin.busy = false;
    if (r && r.ok) { _tzPinClose({ ok: true, status: 'unlocked' }); return; }
    if (r && r.status === 'wrong_pin') {
        _tzPin.retryOnly = true;
        _tzPinRender((r.error || 'The Trezor did not accept that PIN.') + ' ', true);
        const retry = document.getElementById('tz-pin-retry');
        if (retry) retry.focus();
        return;
    }
    _tzPinClose({ ok: false, status: (r && r.status) || 'error', error: (r && r.error) || 'The Trezor could not be unlocked.' });
}

async function _tzPinRetry() {
    const os = window.SafeKeepOS;
    if (!_tzPin || _tzPin.busy) return;
    _tzPin.busy = true;
    _tzPinRender('Asking the Trezor for a new grid…');
    let r;
    try { r = await os.trezorPromptPin(_tzPin.path); }
    catch (e) { r = { ok: false, error: 'Unexpected error: ' + (e && e.message ? e.message : e) }; }
    if (!_tzPin) return;
    _tzPin.busy = false;
    if (r && r.ok && r.status === 'unlocked') { _tzPinClose({ ok: true, status: 'unlocked' }); return; }
    if (!r || !r.ok) { _tzPinClose({ ok: false, status: (r && r.status) || 'error', error: (r && r.error) || 'The Trezor did not show a new grid.' }); return; }
    _tzPin.retryOnly = false;
    _tzPin.positions = '';
    _tzPinRender('New grid on the Trezor — enter your PIN again.');
    const first = document.querySelector('#tz-pin-grid .tz-pin-cell');
    if (first) first.focus();
}

function _tzPinClose(result) {
    const overlay = document.getElementById('tz-pin-overlay');
    if (overlay) overlay.classList.remove('visible');
    const p = _tzPin;
    _tzPin = null;
    if (p && p.resolve) p.resolve(result);
}

/* The text of the PIN overlay: unlocking (default) or a question from the Trezor. */
function _tzPinTexts(title, intro, enterLabel) {
    const t = document.getElementById('tz-pin-title'), e = document.getElementById('tz-pin-enter');
    const p = document.querySelector('#tz-pin-overlay .tz-pin-modal > p');
    if (t) t.textContent = title || 'Unlock your Trezor';
    if (e) e.textContent = enterLabel || 'Unlock';
    if (p) p.textContent = intro || ('Your Trezor is showing your numbers in a shuffled grid. Use the mouse: for each digit of your PIN, ' +
        'find it on the Trezor\'s screen, then click the button in the same spot below. ' +
        'The buttons here have no numbers on purpose, so SafeKeep never learns your PIN.');
}

/* The Trezor asks for a PIN during recovery or a settings change: the same
   blank grid; resolves to { ok, positions } or { ok: false } (canceled). */
function _tzPinAsk(kind) {
    const texts = {
        new_first: ['Choose a new PIN', 'Your Trezor shows a shuffled grid. For each digit of the NEW PIN you choose (up to 9 digits), find it on the Trezor\'s screen and click the button in the same spot below. SafeKeep never learns the PIN.', 'Next'],
        new_second: ['Repeat the new PIN', 'The Trezor shows a new shuffled grid. Enter the same new PIN again, by position.', 'Set PIN'],
        current: ['Enter your PIN', 'The Trezor asks for its PIN. Find each digit on its shuffled grid and click the same spot below.', 'OK'],
    }[kind] || ['Enter the PIN', 'Find each digit on the Trezor\'s shuffled grid and click the same spot below.', 'OK'];
    return new Promise(function (resolve) {
        const overlay = _tzPinEls();
        _tzPin = { path: '', positions: '', resolve: resolve, busy: false, retryOnly: false, ask: true };
        _tzPinTexts(texts[0], texts[1], texts[2]);
        overlay.classList.add('visible');
        _tzPinRender('');
        const first = overlay.querySelector('.tz-pin-cell');
        if (first) first.focus();
    });
}

function _tzPinOpen(path) {
    return new Promise(function (resolve) {
        const overlay = _tzPinEls();
        _tzPin = { path: path, positions: '', resolve: resolve, busy: false, retryOnly: false };
        _tzPinTexts();
        overlay.classList.add('visible');
        _tzPinRender('');
        const first = overlay.querySelector('.tz-pin-cell');
        if (first) first.focus();
    });
}

/**
 * Make sure the single connected Trezor is unlocked (asking for the PIN on
 * the grid if needed). Resolves to the trezorDetect() result of the UNLOCKED
 * device ({ ok, path, xfp, id_xpub, ... }) or { ok: false, status, error }.
 * onStatus(text) gets progress messages.
 */
async function tzEnsureUnlocked(onStatus) {
    const os = window.SafeKeepOS;
    const say = typeof onStatus === 'function' ? onStatus : function () {};
    if (!os || typeof os.trezorDetect !== 'function') {
        return { ok: false, status: 'unavailable', error: 'Trezor support is not available in this build.' };
    }
    say('Looking for the Trezor… (plugged in by USB)');
    let d = await os.trezorDetect();
    if (!d || !d.ok) return d || { ok: false, error: 'No Trezor found.' };
    if (!d.locked) return d;
    say('The Trezor is locked — asking it to show its PIN grid…');
    const p = await os.trezorPromptPin(d.path);
    if (!p || !p.ok) return p || { ok: false, error: 'The Trezor did not show its PIN grid.' };
    if (p.status !== 'unlocked') {
        say('Enter your PIN on the grid (look at the Trezor\'s screen).');
        const u = await _tzPinOpen(d.path);
        if (!u || !u.ok) return u || { ok: false, error: 'The Trezor could not be unlocked.' };
    }
    // Unlocked now, so looking for it again is safe (no PIN request pending).
    say('Unlocked. Reading the Trezor…');
    d = await os.trezorDetect();
    if (d && d.ok && d.locked) return { ok: false, status: 'locked', error: 'The Trezor is still locked. Try again.' };
    return d || { ok: false, error: 'No Trezor found.' };
}

async function psbtCosignTrezor() {
    const os = window.SafeKeepOS;
    if (_psbtCosignBusy || !_psbtSignedBytes || !os || typeof os.trezorSign !== 'function') return;
    const before = _psbtSigningStatus(_psbtSignedBytes);
    const tzPassphrase = _psbtTzPpValue();
    if (tzPassphrase === null || _psbtTzPpProblem()) {
        _psbtCosignMessage = { kind: 'error', text: _psbtTzPpProblem() || 'Confirm the Trezor’s passphrase first.' };
        await _psbtUpdateCosignCard();
        return;
    }
    psbtReplyClose();
    _psbtCosignBusy = 'trezor';
    _psbtCosignMessage = { kind: 'info', text: 'Looking for the Trezor…' };
    await _psbtUpdateCosignCard();

    const u = await tzEnsureUnlocked(function (text) {
        _psbtCosignMessage = { kind: 'info', text: text };
        _psbtUpdateCosignCard();
    });
    if (!u || !u.ok) {
        _psbtCosignBusy = false;
        _psbtCosignMessage = (u && u.status === 'cancelled')
            ? { kind: 'info', text: 'PIN entry canceled. Nothing was signed.' }
            : { kind: 'error', text: (u && u.error) || 'The Trezor could not be unlocked.' };
        await _psbtUpdateCosignCard();
        return;
    }
    if (_psbtHwMode) {
        const p = await _psbtHwConfirmAndPair('trezor', u);
        if (!p || !p.ok) {
            _psbtCosignBusy = false;
            _psbtCosignMessage = { kind: (p && p.status === 'cancelled') ? 'info' : 'error', text: (p && p.error) || 'Nothing was signed.' };
            await _psbtUpdateCosignCard();
            return;
        }
    }

    _psbtCosignMessage = { kind: 'info',
        text: 'Approve on your Trezor: compare the amount and destination address on its screen with your wallet, then confirm (or cancel to decline). ' +
              'A Trezor One may not show outputs that go back to your own wallet, so check the amount carefully. SafeKeep is waiting…' };
    await _psbtUpdateCosignCard();
    let r;
    try { r = await os.trezorSign(_psbtSignedBytes, tzPassphrase); }
    catch (e) { r = { ok: false, error: 'Unexpected error: ' + (e && e.message ? e.message : e) }; }
    _psbtCosignBusy = false;

    if (r && r.ok && r.psbtBytes) {
        const after = _psbtSigningStatus(r.psbtBytes);
        if (after && before && after.signed > before.signed) {
            _psbtSignedBytes = r.psbtBytes;
            _psbtRawTxHex = null;
            const ppNote = r.passphraseXfp ? ' (its passphrase wallet ' + r.passphraseXfp + ')' : '';
            _psbtCosignMessage = { kind: 'success', text: after.complete
                ? 'The Trezor signed' + ppNote + '. All required signatures are present — ' + _psbtTakeItBack()
                : 'The Trezor signed' + ppNote + '. More signatures are still needed.' };
            _psbtTzPpReset();   // forget the passphrase once it has signed
            const statusEl = document.getElementById('psbt-export-status');
            if (statusEl && after.complete) {
                statusEl.textContent = '';
                statusEl.appendChild(_psbtEl('div', { class: 'psbt-alert success' },
                    'Fully signed (' + after.signed + ' of ' + after.required + '). Pass it to Sparrow or another online coordinator to broadcast.'));
            }
            _psbtApplyAutoQrFormat();
            _psbtRenderQr();
        } else {
            _psbtCosignMessage = { kind: 'error',
                text: 'The Trezor returned the transaction without adding a signature. Nothing changed.' };
        }
    } else {
        _psbtCosignMessage = { kind: 'error', text: (r && r.error) || 'The Trezor did not sign.' };
    }
    await _psbtUpdateCosignCard();
}

// ---- Device Options → Trezor — pair / forget ----
let _tzPendingDetect = null;

function _tzSettingsShowStatus(text, isError) {
    const el = document.getElementById('settings-trezor-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--skb-danger)' : 'var(--skb-text)';
}

async function tzSettingsRefresh() {
    const os = window.SafeKeepOS;
    const pairBtn = document.getElementById('settings-trezor-pair-btn');
    const forgetBtn = document.getElementById('settings-trezor-forget-btn');
    const confirmEl = document.getElementById('settings-trezor-confirm');
    if (!pairBtn) return;
    if (confirmEl) { confirmEl.style.display = 'none'; confirmEl.textContent = ''; }
    _tzPendingDetect = null;
    // Trezor settings (passphrase protection, erase, recover): not in the demo file.
    const tzxBlock = document.getElementById('tzx-block');
    if (tzxBlock) tzxBlock.hidden = _skvDemoActive() || !(os && typeof os.trezorRecover === 'function');
    if (!os || typeof os.trezorGetPairing !== 'function') {
        _tzSettingsShowStatus('Trezor support is not available in this build.', true);
        pairBtn.style.display = 'none'; forgetBtn.style.display = 'none';
        return;
    }
    const p = await os.trezorGetPairing();
    if (p) {
        _tzSettingsShowStatus('Paired: fingerprint ' + p.xfp + (p.temporary ? '  ·  this temporary session only' : ''), false);
        pairBtn.textContent = 'Pair a different Trezor';
        forgetBtn.style.display = '';
    } else {
        _tzSettingsShowStatus('Not paired.', false);
        pairBtn.textContent = 'Pair Trezor';
        forgetBtn.style.display = 'none';
    }
    pairBtn.style.display = '';
    pairBtn.disabled = false; forgetBtn.disabled = false;
}

async function tzSettingsStartPair() {
    const pairBtn = document.getElementById('settings-trezor-pair-btn');
    const forgetBtn = document.getElementById('settings-trezor-forget-btn');
    const confirmEl = document.getElementById('settings-trezor-confirm');
    if (!pairBtn || !confirmEl) return;
    pairBtn.disabled = true;
    if (forgetBtn) forgetBtn.disabled = true;
    confirmEl.style.display = 'none'; confirmEl.textContent = '';
    const d = await tzEnsureUnlocked(function (text) { _tzSettingsShowStatus(text, false); });
    pairBtn.disabled = false;
    if (forgetBtn) forgetBtn.disabled = false;
    if (!d || !d.ok || !d.xfp) {
        _tzSettingsShowStatus((d && d.error) || 'No Trezor found.', !(d && d.status === 'cancelled'));
        return;
    }
    _tzPendingDetect = d;
    pairBtn.style.display = 'none';
    if (forgetBtn) forgetBtn.style.display = 'none';
    _tzSettingsShowStatus('Found a Trezor One (unlocked).', false);
    confirmEl.style.display = '';
    let text = 'Fingerprint ' + d.xfp + '. Check this matches this key\'s fingerprint in your wallet software ' +
               '(in Sparrow: the wallet\'s Settings → the keystore → Master fingerprint) before pairing.';
    const vaultFp = _psbtVaultFingerprint();
    if (vaultFp && vaultFp === d.xfp) text += ' It is the same key as this SafeKeep vault\'s seed.';
    if (d.passphrase_protection) text += ' Passphrase protection is on for this Trezor: SafeKeep uses its standard wallet (no passphrase).';
    confirmEl.appendChild(_psbtEl('div', { class: 'psbt-alert info', style: 'margin-bottom: 0.5rem;' }, text));
    const row = _psbtEl('div', { style: 'display: flex; gap: 0.5rem; flex-wrap: wrap;' });
    row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', onclick: tzSettingsConfirmPair },
        'It matches — pair ' + d.xfp));
    row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', onclick: tzSettingsRefresh }, 'Cancel'));
    confirmEl.appendChild(row);
}

async function tzSettingsConfirmPair() {
    const os = window.SafeKeepOS;
    const d = _tzPendingDetect;
    if (!os || !d) return;
    const confirmEl = document.getElementById('settings-trezor-confirm');
    if (confirmEl) confirmEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
    _tzSettingsShowStatus('Pairing…', false);
    const r = await os.trezorPair(d.xfp, d.id_xpub);
    await tzSettingsRefresh();
    if (!r || !r.ok) _tzSettingsShowStatus((r && r.error) || 'Pairing failed.', true);
}

// Diagnostics: the Trezor lines of this session's logs (RAM only, gone at
// power-off). They hold action names, statuses and timings — never PIN data.
async function tzSettingsShowLog() {
    const pre = document.getElementById('settings-trezor-log');
    if (!pre) return;
    if (pre.style.display !== 'none') { pre.style.display = 'none'; return; }
    async function read(url) {
        try { const r = await fetch(url, { cache: 'no-store' }); return r.ok ? await r.text() : null; }
        catch (_) { return null; }
    }
    const boot = await read('file:///tmp/safekeep-boot.log');
    const helper = await read('file:///tmp/safekeep-trezor.log');
    const tail = (t, n) => t.split('\n').filter(Boolean).slice(-n).join('\n');
    let out = '';
    out += '== Trezor Watcher (safekeep-boot.log) ==\n';
    out += boot === null ? '(not available here)\n'
        : (tail(boot.split('\n').filter(l => /Trezor/.test(l)).join('\n'), 40) || '(no Trezor activity yet)') + '\n';
    out += '\n== Trezor helper (safekeep-trezor.log) ==\n';
    out += helper === null ? '(no helper messages yet)' : (tail(helper, 60) || '(empty)');
    pre.textContent = out;
    pre.style.display = '';
    pre.scrollTop = pre.scrollHeight;
}

async function tzSettingsForget() {
    const os = window.SafeKeepOS;
    if (!os) return;
    const forgetBtn = document.getElementById('settings-trezor-forget-btn');
    if (forgetBtn) forgetBtn.disabled = true;
    const r = await os.trezorUnpair();
    await tzSettingsRefresh();
    if (!r || !r.ok) _tzSettingsShowStatus((r && r.error) || 'Could not forget the Trezor.', true);
}

