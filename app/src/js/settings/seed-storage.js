// ===========================================================================
// SETTINGS → SEED STORAGE — keep the master seed on this flash drive, or not
// ===========================================================================
// Off: the OS deletes seeds/master-seed.json and keeps a flag in
// settings/seed-storage.json (see shared/boot.js setKeepSeed and the Seed
// Storage Watcher). Before deleting, the user proves they hold the backup:
// a scanned SeedQR or typed words must match the seed loaded now.
let _ssScanner = null;
let _ssMatched = false;

function _ssNormWords(text) {
    return String(text || '').toLowerCase().trim().split(/\s+/).filter(Boolean).join(' ');
}

function _ssLoadedMnemonic() {
    try {
        var s = window.SeedSession && window.SeedSession.get ? window.SeedSession.get() : null;
        return s && s.mnemonic ? _ssNormWords(s.mnemonic) : '';
    } catch (_) { return ''; }
}

function _ssSetCheck(html, kind) {
    var el = document.getElementById('settings-seed-check');
    if (!el) return;
    el.innerHTML = html;
    el.style.color = kind === 'ok' ? 'var(--skb-success, #22c55e)' : kind === 'bad' ? 'var(--skb-danger)' : 'var(--skb-text-muted)';
}

function _ssShow(id, on) { var el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; }

function ssSettingsRefresh() {
    var status = document.getElementById('settings-seed-status');
    if (!status) return;
    var os = window.SafeKeepOS;
    _ssShow('settings-seed-stop-btn', false);
    _ssShow('settings-seed-keep-btn', false);
    status.style.color = 'var(--skb-text)';
    if (!os || typeof os.isSeedKept !== 'function') { status.textContent = ''; return; }
    if (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot()) {
        status.textContent = 'Not available in a Temporary Session: the vault isn’t open.';
        status.style.color = 'var(--skb-text-muted)';
        return;
    }
    if (typeof _vaultVolatile !== 'undefined' && _vaultVolatile) {
        status.textContent = 'A temporary seed is loaded. Lock the vault and unlock it again to change this.';
        status.style.color = 'var(--skb-text-muted)';
        return;
    }
    var loaded = !!_ssLoadedMnemonic();
    if (os.isSeedKept()) {
        status.textContent = 'This flash drive keeps your seed in the vault, so unlocking opens your wallet.';
        _ssShow('settings-seed-stop-btn', loaded);
    } else {
        status.textContent = 'This flash drive doesn’t keep your seed. You scan your SeedQR or type your words each time you start.';
        _ssShow('settings-seed-keep-btn', loaded);
    }
}

function ssSettingsStartStop() {
    ssSettingsCancel();
    _ssShow('settings-seed-stop', true);
    _ssShow('settings-seed-stop-btn', false);
    _ssSetCheck('', '');
}

function ssSettingsStartKeep() {
    ssSettingsCancel();
    var fp = '';
    try { var s = window.SeedSession.get(); fp = (s && s.fingerprint || '').toUpperCase(); } catch (_) {}
    var fpEl = document.getElementById('settings-seed-keep-fp');
    if (fpEl) fpEl.textContent = fp || '--------';
    _ssShow('settings-seed-keep', true);
    _ssShow('settings-seed-keep-btn', false);
}

function ssSettingsCancel() {
    ssSettingsStopScan();
    _ssMatched = false;
    var ta = document.getElementById('settings-seed-words');
    if (ta) ta.value = '';
    var del = document.getElementById('settings-seed-delete-btn');
    if (del) del.disabled = true;
    _ssSetCheck('', '');
    _ssShow('settings-seed-stop', false);
    _ssShow('settings-seed-keep', false);
    ssSettingsRefresh();
}

function ssSettingsOnWords() {
    // Editing after a match must be checked again.
    _ssMatched = false;
    var del = document.getElementById('settings-seed-delete-btn');
    if (del) del.disabled = true;
    _ssSetCheck('', '');
}

/** Compare the given words (or the textarea) with the seed loaded now. */
function ssSettingsCheck(words) {
    var given = _ssNormWords(words != null ? words : (document.getElementById('settings-seed-words') || {}).value);
    var loaded = _ssLoadedMnemonic();
    var del = document.getElementById('settings-seed-delete-btn');
    _ssMatched = false;
    if (!loaded) { _ssSetCheck('No seed is loaded.', 'bad'); if (del) del.disabled = true; return false; }
    var n = given ? given.split(' ').length : 0;
    if (n !== 12 && n !== 24) {
        _ssSetCheck(n ? 'That is ' + n + ' words. A seed has 12 or 24.' : 'Scan your SeedQR or type your words first.', 'bad');
        if (del) del.disabled = true;
        return false;
    }
    _ssMatched = given === loaded;
    if (_ssMatched) _ssSetCheck('Your backup matches the seed loaded now.', 'ok');
    else _ssSetCheck('That doesn’t match the seed loaded now. Check your backup before going on: without a working backup, deleting the seed here would lose this wallet.', 'bad');
    if (del) del.disabled = !_ssMatched;
    // Never leave typed words on screen once checked.
    var ta = document.getElementById('settings-seed-words');
    if (ta && _ssMatched) ta.value = '';
    return _ssMatched;
}

async function ssSettingsScan() {
    if (!window.jsQR || typeof SKScanner === 'undefined') { _ssSetCheck('The QR scanner isn’t available.', 'bad'); return; }
    ssSettingsStopScan();
    _ssShow('settings-seed-qr-area', true);
    try {
        _ssScanner = SKScanner.create('settings-seed-qr-reader', ssSettingsStopScan);
        await _ssScanner.start({ fps: 10 }, function (text, binaryData) {
            ssSettingsStopScan();
            var words = (typeof sqr_wordsFromScan === 'function') ? sqr_wordsFromScan(text, binaryData) : null;
            if (words && (words.length === 12 || words.length === 24)) ssSettingsCheck(words.join(' '));
            else _ssSetCheck('That QR code isn’t a SeedQR.', 'bad');
        });
    } catch (err) {
        _ssShow('settings-seed-qr-area', false);
        _ssSetCheck('Camera failed: ' + (err && err.message ? err.message : err), 'bad');
    }
}

function ssSettingsStopScan() {
    if (_ssScanner) { try { _ssScanner.stop(); } catch (_) {} _ssScanner = null; }
    _ssShow('settings-seed-qr-area', false);
}

async function ssSettingsDelete() {
    if (!_ssMatched) return;
    var os = window.SafeKeepOS;
    var btn = document.getElementById('settings-seed-delete-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Deleting…'; }
    var r = { ok: false, error: 'Not available.' };
    try { r = await os.setKeepSeed(false); } catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (btn) btn.textContent = 'Delete the seed from this vault';
    if (r.ok) {
        ssSettingsCancel();
        showStatus('The seed is no longer kept on this flash drive. It stays in memory until you lock or shut down.', 'success');
    } else {
        if (btn) btn.disabled = false;
        _ssSetCheck('Not changed: ' + (r.error || 'unknown error'), 'bad');
    }
    ssSettingsRefresh();
    try { if (typeof dashv2_renderHealth === 'function') dashv2_renderHealth(); } catch (_) {}
}

async function ssSettingsKeep() {
    var os = window.SafeKeepOS;
    var mn = _ssLoadedMnemonic();
    var btn = document.getElementById('settings-seed-keep-go');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    var r = { ok: false, error: 'Not available.' };
    try { r = await os.setKeepSeed(true, mn); } catch (e) { r = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (btn) { btn.disabled = false; btn.textContent = 'Keep my seed here'; }
    if (r.ok) {
        ssSettingsCancel();
        showStatus('Your seed is kept in this vault again.', 'success');
    } else {
        showStatus('Not changed: ' + (r.error || 'unknown error'), 'error');
    }
    ssSettingsRefresh();
    try { if (typeof dashv2_renderHealth === 'function') dashv2_renderHealth(); } catch (_) {}
}

