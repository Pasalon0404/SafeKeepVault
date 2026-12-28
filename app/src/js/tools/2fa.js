/* ============================================================
 * Tool 16 — 2FA / Authenticator Backup  (tfa_ family)
 * ------------------------------------------------------------
 * Scans authenticator QR codes with the shared SKScanner, decodes
 * them with shared/twofa-parser.js (window.TwoFA), skips repeats,
 * and saves the accounts to the vault.
 * ============================================================ */
var _tfaScanner = null;            // active SKScanner instance (or null)
var _tfaSeen = Object.create(null); // dedupe set: raw payload -> true
var _tfaPayloads = [];             // captured raw strings, in scan order
var _tfaAccounts = [];             // decoded account objects, in capture order
var _tfaAcctSeen = Object.create(null); // dedupe set: account identity key
var _tfaDirty = false;             // true when uncommitted accounts exist
var _tfaSaving = false;            // re-entry lock for tfa_save
var _tfaUnreadable = false;        // the vault's accounts couldn't be read

/** Identity key for an account (delegates to the shared parser). */
function tfa_key(a) {
    if (window.TwoFA && typeof window.TwoFA.accountKey === 'function') return window.TwoFA.accountKey(a);
    return [(a.issuer || ''), (a.account || ''), (a.secret || '')].join(' ');
}

/**
 * Reset + (re)load the tool. Pulls any accounts already persisted in the
 * vault so the table reflects committed state on entry. Async, but callers
 * (dashboard onclick) don't need to await it.
 */
async function tfa_init(discard) {
    // Scanned but not saved: still there when the user comes back.
    var pending = discard === true ? [] : _tfaAccounts.filter(function (a) { return !a.committed; });
    tfa_stopScan();
    _tfaSeen = Object.create(null);
    _tfaAcctSeen = Object.create(null);
    _tfaPayloads = [];
    _tfaAccounts = [];
    _tfaDirty = false;
    tfa_renderRaw();

    // Load previously-saved accounts (marked committed) so the user sees
    // what's already in the vault and what state they're in.
    _tfaUnreadable = false;
    try {
        if (window.SafeKeepOS && typeof window.SafeKeepOS.load2fa === 'function') {
            var res = await window.SafeKeepOS.load2fa();
            _tfaUnreadable = !!(res && res.readFailed);
            var saved = (res && res.accounts) ? res.accounts : [];
            for (var i = 0; i < saved.length; i++) {
                var a = saved[i];
                a.committed = true;
                _tfaAccounts.push(a);
                _tfaAcctSeen[tfa_key(a)] = true;
            }
        }
    } catch (_) { /* empty vault / demo mode — fine */ }
    pending.forEach(function (a) {
        if (_tfaAcctSeen[tfa_key(a)]) return;
        _tfaAcctSeen[tfa_key(a)] = true;
        _tfaAccounts.push(a);
        _tfaDirty = true;
    });

    tfa_renderTable();
    tfa_renderVaultState();
    if (_tfaUnreadable) tfa_setStatus('Your saved 2FA accounts couldn’t be read from the vault, so this list may be incomplete. They haven’t been changed. Leave this tool and open it again; if it keeps happening, restart SafeKeep.', 'error');
    else tfa_setStatus('Idle — camera off.');
}

/* Clear Unsaved: drop what was scanned but not saved. */
function tfa_clear() {
    var n = _tfaAccounts.filter(function (a) { return !a.committed; }).length;
    if (n && !confirm('Discard ' + n + ' scanned account' + (n === 1 ? '' : 's') + ' that ' + (n === 1 ? 'isn’t' : 'aren’t') + ' saved?')) return;
    tfa_init(true);
}

/* Delete one account from the vault, or drop it if it isn't saved yet. */
async function tfa_delete(index) {
    var a = _tfaAccounts[index];
    if (!a || _tfaSaving) return;
    var name = [a.issuer, a.account].filter(Boolean).join(' - ') || a.otpType;
    if (!confirm(a.committed
        ? 'Delete "' + name + '" from the vault? This cannot be undone.\n\nIf you have no other copy of this code, you could lose access to that account.'
        : 'Discard "' + name + '"? It isn’t saved.')) return;
    if (a.committed) {
        _tfaSaving = true;
        tfa_renderVaultState();
        tfa_setStatus('Deleting…');
        var r;
        try { r = await window.SafeKeepOS.delete2fa(tfa_stripFlags(a)); }
        catch (e) { r = { deleted: false, error: e && e.message }; }
        _tfaSaving = false;
        if (!r || !r.deleted) {
            tfa_renderVaultState();
            tfa_setStatus('Not deleted: ' + ((r && r.error) || 'unknown error'), 'error');
            return;
        }
    }
    _tfaAccounts = _tfaAccounts.filter(function (x) { return x !== a; });
    delete _tfaAcctSeen[tfa_key(a)];
    _tfaSeen = Object.create(null);   // its QR code can be scanned again
    _tfaPayloads = [];
    tfa_renderRaw();
    tfa_renderTable();
    tfa_renderVaultState();
    tfa_setStatus('"' + name + '" was ' + (a.committed ? 'deleted from the vault.' : 'discarded.'));
}

function tfa_setStatus(msg, kind) {
    var el = document.getElementById('tfa-scan-status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = (kind === 'error') ? 'var(--skb-danger)' : 'var(--skb-text-muted)';
}

/** Begin a live camera scan using the shared SKScanner engine. */
async function tfa_startScan() {
    if (!window.SKScanner || !window.jsQR) {
        tfa_setStatus('Camera library not loaded. Rebuild with Vite.', 'error');
        return;
    }
    var wrap = document.getElementById('tfa-camera-wrap');
    if (wrap) wrap.style.display = 'block';
    tfa_setStatus('Awaiting QR code…');
    try {
        if (_tfaScanner) { try { _tfaScanner.stop(); } catch (_) {} _tfaScanner = null; }
        _tfaScanner = SKScanner.create('tfa-camera-reader', tfa_stopScan);
        _tfaStopButton(true);
        await _tfaScanner.start({ fps: 10 }, function (text, binaryData) {
            tfa_onScan(text, binaryData);
        });
    } catch (err) {
        tfa_setStatus('Camera error: ' + (err && err.message ? err.message : err), 'error');
        _tfaScanner = null;
        _tfaStopButton(false);
        if (wrap) wrap.style.display = 'none';
    }
}

/* Stop Scan works only while the camera is on. */
function _tfaStopButton(on) {
    var btn = document.getElementById('tfa-stop-btn');
    if (btn) { btn.disabled = !on; btn.style.opacity = on ? '' : '0.55'; }
}

/** Stop the camera and hide the viewfinder. Safe to call when idle. */
function tfa_stopScan() {
    _tfaStopButton(false);
    if (_tfaScanner) { try { _tfaScanner.stop(); } catch (_) {} _tfaScanner = null; }
    var wrap = document.getElementById('tfa-camera-wrap');
    if (wrap) wrap.style.display = 'none';
    if (_tfaPayloads.length) {
        tfa_setStatus('Scanner stopped — ' + _tfaPayloads.length + ' payload(s) captured.');
    }
}

/** Called by showState() when navigating away — kills the camera LED. */
function tfa_cleanup() {
    tfa_stopScan();
}

/** HTML-escape scanned text before injecting into the results table. */
function tfa_esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Per-frame scan callback. Captures the raw payload, then decodes it via
 * window.TwoFA (otpauth:// single URI or otpauth-migration:// batch protobuf)
 * and merges the resulting account(s) into the Captured Accounts table.
 */
function tfa_onScan(text, binaryData) {
    var raw = window.QRParser ? window.QRParser.parseQRScan(text, binaryData) : text;
    raw = (raw == null) ? '' : String(raw);
    if (!raw) return;

    // jsQR re-fires on every decoded frame; ignore payloads we've seen.
    if (_tfaSeen[raw]) return;
    _tfaSeen[raw] = true;
    _tfaPayloads.push(raw);
    tfa_renderRaw();

    // Decode + merge accounts.
    if (!window.TwoFA || typeof window.TwoFA.parseQrPayload !== 'function') {
        tfa_setStatus('Decoder not loaded (window.TwoFA missing). Rebuild with Vite.', 'error');
        tfa_renderTable();
        return;
    }
    var result = window.TwoFA.parseQrPayload(raw);
    if (result.kind === 'unknown') {
        tfa_setStatus('Scanned a non-2FA QR (' + _tfaPayloads.length + ' raw payload(s)). Ignored.', 'error');
        return;
    }
    if (result.error) {
        tfa_setStatus('Decode error on ' + result.kind + ' payload: ' + result.error, 'error');
        tfa_renderTable();
        return;
    }
    // Without its secret an account can't make codes: nothing to back up.
    var found = result.accounts.length;
    var usable = result.accounts.filter(window.TwoFA.hasSecret);
    if (!usable.length) {
        tfa_setStatus('That QR code has no usable secret in it, so there is nothing to back up. In the account’s security settings, show the setup QR code again and scan that.', 'error');
        return;
    }
    var added = 0, updated = 0;
    for (var i = 0; i < usable.length; i++) {
        var a = usable[i];
        var key = tfa_key(a);
        if (_tfaAcctSeen[key]) {               // dedupe across overlapping scans
            // Saved before SafeKeep kept the period: this setup code has it.
            var old = _tfaAccounts.find(function (x) { return tfa_key(x) === key; });
            if (old && result.kind === 'otpauth' && a.otpType === 'TOTP' && window.TwoFA.otpPeriod(old.period) !== a.period) {
                old.period = a.period;
                old.committed = false;
                updated++;
            }
            continue;
        }
        _tfaAcctSeen[key] = true;
        a.committed = false;                    // newly scanned -> not yet in vault
        _tfaAccounts.push(a);
        added++;
    }
    if (added > 0 || updated > 0) _tfaDirty = true;
    tfa_renderTable();
    tfa_renderVaultState();
    tfa_setStatus(_tfaAccounts.length + ' account(s) captured' +
        (found > usable.length ? ' — ' + (found - usable.length) + ' in that scan had no secret and ' + (found - usable.length === 1 ? 'was' : 'were') + ' left out' : '') +
        (updated ? ' — corrected how often its code changes, so save again' : added === 0 ? ' — no new accounts in that scan' : '') + ' — keep scanning, Save, or Stop.');
}

/**
 * Persist all captured accounts to the encrypted vault via SafeKeepOS.
 * Appends/updates — accounts already saved are no-ops on the OS side.
 */
async function tfa_save() {
    if (_tfaSaving) return;
    if (!_tfaAccounts.length) { tfa_setStatus('Nothing to save.', 'error'); return; }
    if (!window.SafeKeepOS || typeof window.SafeKeepOS.save2fa !== 'function') {
        tfa_setStatus('Vault storage API unavailable (SafeKeepOS missing).', 'error');
        return;
    }
    _tfaSaving = true;
    var btn = document.getElementById('tfa-save-btn');
    var orig = btn ? btn.textContent : '';
    if (btn) { btn.textContent = 'Saving...'; btn.disabled = true; btn.style.opacity = '0.55'; }
    // Only what is sent now is saved: the camera may add accounts meanwhile.
    var sent = _tfaAccounts.slice();
    try {
        var res = await window.SafeKeepOS.save2fa(sent.map(tfa_stripFlags));
        if (res && res.saved) {
            for (var i = 0; i < sent.length; i++) sent[i].committed = true;
            var left = _tfaAccounts.filter(function (a) { return !a.committed; }).length;
            _tfaDirty = left > 0;
            tfa_renderTable();
            var msg = 'Saved to vault - ' + (res.total != null ? res.total : _tfaAccounts.length) + ' account(s) total';
            if (res.warning) msg += ' (' + res.warning + ')';
            msg += '.';
            if (left) msg += ' ' + left + ' scanned since then ' + (left === 1 ? 'isn’t' : 'aren’t') + ' saved yet: save again.';
            tfa_setStatus(msg, res.warning ? 'error' : 'ok');
        } else {
            tfa_setStatus('Save failed: ' + ((res && res.error) || 'unknown error'), 'error');
        }
    } catch (err) {
        tfa_setStatus('Save error: ' + (err && err.message ? err.message : err), 'error');
    } finally {
        _tfaSaving = false;
        if (btn) { btn.textContent = orig; btn.style.opacity = ''; }
        tfa_renderVaultState();   // re-evaluates Save button enabled state
    }
}

/* ' · 60 s' when an account's code doesn't change every 30 seconds. */
function _tfaPeriodNote(a) {
    var s = a.otpType === 'TOTP' ? window.TwoFA.otpPeriod(a.period) : 30;
    return s === 30 ? '' : ' · ' + s + ' s';
}

/** Strip transient UI flags before handing accounts to the OS layer. */
function tfa_stripFlags(a) {
    return {
        otpType: a.otpType, issuer: a.issuer, account: a.account,
        secret: a.secret, digits: a.digits, algorithm: a.algorithm, period: a.period, counter: a.counter
    };
}

/** Update the commit-state badge + Save button enabled state. */
function tfa_renderVaultState() {
    var badge = document.getElementById('tfa-vault-state');
    var btn = document.getElementById('tfa-save-btn');
    var total = _tfaAccounts.length, uncommitted = 0;
    for (var i = 0; i < total; i++) if (!_tfaAccounts[i].committed) uncommitted++;

    if (badge) {
        if (_tfaUnreadable && uncommitted === 0) {
            badge.textContent = 'vault: couldn’t be read';
            badge.style.color = 'var(--skb-danger)';
            badge.style.borderColor = 'var(--skb-danger)';
        } else if (total === 0) {
            badge.textContent = 'vault: empty';
            badge.style.color = 'var(--skb-text-dim)';
            badge.style.borderColor = 'var(--skb-border)';
        } else if (uncommitted > 0) {
            badge.textContent = '● ' + uncommitted + ' unsaved';
            badge.style.color = 'var(--skb-primary)';
            badge.style.borderColor = 'var(--skb-primary)';
        } else {
            badge.textContent = '✓ saved (' + total + ')';
            badge.style.color = 'var(--skb-text-muted)';
            badge.style.borderColor = 'var(--skb-border)';
        }
    }
    if (btn) {
        var enable = uncommitted > 0 && !_tfaSaving;
        btn.disabled = !enable;
        btn.style.opacity = enable ? '' : '0.55';
    }
}

/** Render a restoration QR for one account via the shared QR library. */
function tfa_showQR(index) {
    var a = _tfaAccounts[index];
    if (!a) return;
    if (!window.TwoFA || typeof window.TwoFA.buildOtpauthUri !== 'function') {
        tfa_setStatus('QR builder unavailable (window.TwoFA missing).', 'error');
        return;
    }
    if (!window.QRCode || typeof window.QRCode.toCanvas !== 'function') {
        tfa_setStatus('QR library not loaded. Rebuild with Vite.', 'error');
        return;
    }
    var uri = window.TwoFA.buildOtpauthUri(a);
    var modal = document.getElementById('tfa-qr-modal');
    var title = document.getElementById('tfa-qr-title');
    var sub = document.getElementById('tfa-qr-sub');
    var canvas = document.getElementById('tfa-qr-canvas');
    if (title) title.textContent = (a.issuer ? a.issuer + ' - ' : '') + (a.account || a.otpType);
    if (sub) sub.textContent = a.otpType + ' · ' + (a.digits || 6) + ' digits · ' + (a.algorithm || 'SHA1') + _tfaPeriodNote(a);
    try {
        window.QRCode.toCanvas(canvas, uri, {
            width: 240, margin: 1, color: { dark: '#000000', light: '#ffffff' },
            errorCorrectionLevel: 'M'
        });
    } catch (e) {
        tfa_setStatus('QR render failed: ' + (e && e.message ? e.message : e), 'error');
        return;
    }
    if (modal) modal.style.display = 'flex';
}

/** Close the restoration QR modal and clear the rendered secret. */
function tfa_closeQR() {
    var modal = document.getElementById('tfa-qr-modal');
    if (modal) modal.style.display = 'none';
    var canvas = document.getElementById('tfa-qr-canvas');
    if (canvas && canvas.getContext) {
        try { canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); } catch (_) {}
    }
}

/**
 * Build a printer-friendly paper backup of all COMMITTED accounts and open
 * the browser print dialog. Each account prints Issuer, Account, Type/params,
 * the base32 Secret, and a scannable otpauth:// QR. The print area is wiped
 * after printing so the secrets don't linger in the DOM. Matches the Wallet
 * Record tool's JS-assisted print philosophy (body.printing-* + @media print).
 */
function tfa_print() {
    var committed = _tfaAccounts.filter(function (a) { return a.committed; });
    if (!committed.length) {
        tfa_setStatus('Nothing committed to print yet — save accounts to the vault first.', 'error');
        return;
    }
    if (!window.TwoFA || typeof window.TwoFA.buildOtpauthUri !== 'function' ||
        !window.QRCode || typeof window.QRCode.toCanvas !== 'function') {
        tfa_setStatus('Print prerequisites unavailable (TwoFA / QR library).', 'error');
        return;
    }
    var area = document.getElementById('tfa-print-area');
    if (!area) return;

    var dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    var html = '<h2 class="tfa-print-title">2FA / Authenticator Backup</h2>' +
               '<p class="tfa-print-meta">' + committed.length + ' account(s) &middot; ' + tfa_esc(dateStr) + '</p>';
    for (var i = 0; i < committed.length; i++) {
        var a = committed[i];
        html +=
            '<div class="tfa-print-card">' +
              '<div class="tfa-print-field">' +
                '<div><span class="tfa-print-label">Issuer:</span> ' + (a.issuer ? tfa_esc(a.issuer) : '&mdash;') + '</div>' +
                '<div><span class="tfa-print-label">Account:</span> ' + (a.account ? tfa_esc(a.account) : '&mdash;') + '</div>' +
                '<div><span class="tfa-print-label">Type:</span> ' + tfa_esc(a.otpType) + ' &middot; ' + (a.digits || 6) + ' digits &middot; ' + tfa_esc(a.algorithm || 'SHA1') + tfa_esc(_tfaPeriodNote(a)) + '</div>' +
                '<div class="tfa-print-secret"><span class="tfa-print-label">Secret:</span> ' + tfa_esc(a.secret) + '</div>' +
              '</div>' +
              '<canvas id="tfa-print-qr-' + i + '"></canvas>' +
            '</div>';
    }
    area.innerHTML = html;

    // Render the otpauth QR into each card's canvas (synchronous).
    for (var j = 0; j < committed.length; j++) {
        var canvas = document.getElementById('tfa-print-qr-' + j);
        if (!canvas) continue;
        try {
            window.QRCode.toCanvas(canvas, window.TwoFA.buildOtpauthUri(committed[j]), {
                width: 150, margin: 1, color: { dark: '#000000', light: '#ffffff' },
                errorCorrectionLevel: 'M'
            });
        } catch (e) { console.error('[tfa] print QR render failed for account', j, e); }
    }

    area.style.display = 'block';
    document.body.classList.add('printing-twofa');
    // Brief delay lets the canvases paint before the print compositor snapshots.
    setTimeout(function () {
        window.print();
        // Defer cleanup so Chromium captures the CSS state with the class on
        // <body>; then wipe the printed secrets out of the DOM.
        setTimeout(function () {
            document.body.classList.remove('printing-twofa');
            area.style.display = 'none';
            area.innerHTML = '';
        }, 500);
    }, 60);
}

/** Dump all captured raw payloads into the read-only textarea. */
function tfa_renderRaw() {
    var ta = document.getElementById('tfa-raw-output');
    if (ta) ta.value = _tfaPayloads.join('\n');
}

/** Render the decoded accounts into the Captured Accounts table. */
function tfa_renderTable() {
    var body = document.getElementById('tfa-results-body');
    if (!body) return;
    if (!_tfaAccounts.length) {
        body.innerHTML = '<tr><td colspan="5" style="padding: 1rem 0.6rem; text-align: center; color: var(--skb-text-dim);">No accounts captured yet.</td></tr>';
        return;
    }
    var cell = 'padding: 0.4rem 0.6rem; border-bottom: 1px solid var(--skb-border);';
    var rows = '';
    for (var i = 0; i < _tfaAccounts.length; i++) {
        var a = _tfaAccounts[i];
        var dim = '<span style="color: var(--skb-text-dim);">—</span>';
        // Commit-state glyph: ✓ = in vault, ● = unsaved (orange).
        var dot = a.committed
            ? '<span title="Saved to vault" style="color: var(--skb-text-muted);">✓</span> '
            : '<span title="Not yet saved" style="color: var(--skb-primary);">●</span> ';
        rows +=
            '<tr>' +
            '<td style="' + cell + ' font-family: var(--skb-mono); white-space: nowrap;">' + dot + tfa_esc(a.otpType + _tfaPeriodNote(a)) + '</td>' +
            '<td style="' + cell + '">' + (a.issuer ? tfa_esc(a.issuer) : dim) + '</td>' +
            '<td style="' + cell + '">' + (a.account ? tfa_esc(a.account) : dim) + '</td>' +
            '<td style="' + cell + ' font-family: var(--skb-mono); word-break: break-all;">' + (a.secret ? tfa_esc(a.secret) : dim) + '</td>' +
            '<td style="' + cell + ' text-align: right; white-space: nowrap;">' +
                '<button type="button" class="skb-btn" style="padding: 0.2rem 0.6rem; font-size: 0.72rem;" onclick="tfa_showQR(' + i + ')">Show QR</button> ' +
                '<button type="button" class="skb-btn" style="padding: 0.2rem 0.6rem; font-size: 0.72rem; border-color: var(--skb-danger); color: var(--skb-danger);" onclick="tfa_delete(' + i + ')">Delete</button>' +
            '</td>' +
            '</tr>';
    }
    body.innerHTML = rows;
}
