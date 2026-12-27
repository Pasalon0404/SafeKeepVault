// ---- Receive a backup with the Courier (restore from Welcome) ----
var _rlqCourierScanner = null;
var _rlqCourier = null;
var _rlqCourierBusy = false;

async function rlq_courierStart() {
    if (!window.jsQR || !window.QRParser || !window.QRParser.createCourierCollector) {
        showStatus('QR scanner library not available.', 'error');
        return;
    }
    if (typeof rlq_stopPasswordScan === 'function' && _rlqPwScanTarget) rlq_stopPasswordScan();
    rlq_courierStop();
    _rlqCourier = window.QRParser.createCourierCollector();
    _rlqCourierBusy = false;
    document.getElementById('rlq-courier-start-btn').style.display = 'none';
    document.getElementById('rlq-courier-area').style.display = 'block';
    document.getElementById('rlq-courier-progress').style.width = '0%';
    document.getElementById('rlq-courier-status').textContent = 'Waiting for the Courier loop...';
    try {
        _rlqCourierScanner = SKScanner.create('rlq-courier-reader', rlq_courierStop);
        await _rlqCourierScanner.start({ fps: 15 }, function(text, binaryData) {
            _rlqCourierOnScan(text, binaryData);
        });
    } catch (err) {
        rlq_courierStop();
        showStatus('Camera failed: ' + (err && err.message ? err.message : err), 'error');
    }
}

function rlq_courierStop() {
    if (_rlqCourierScanner) { try { _rlqCourierScanner.stop(); } catch (_) {} _rlqCourierScanner = null; }
    var area = document.getElementById('rlq-courier-area');
    var btn = document.getElementById('rlq-courier-start-btn');
    if (area) area.style.display = 'none';
    if (btn) btn.style.display = '';
}

function _rlqCourierOnScan(text, binaryData) {
    if (_rlqCourierBusy || !_rlqCourier) return;
    var parsed = window.QRParser.parseQRScan ? window.QRParser.parseQRScan(text, binaryData) : text;
    var frame = window.QRParser.parseCourierFrame(String(parsed || '').trim());
    var statusEl = document.getElementById('rlq-courier-status');
    if (!frame) {
        if (statusEl) statusEl.textContent = 'That QR code is not a Courier file loop. Choose File in the Courier Tool and send the .7z backup.';
        return;
    }
    var r = _rlqCourier.add(frame);
    var name = rlq_courierFileName(r.filename);
    document.getElementById('rlq-courier-progress').style.width = (r.total ? (r.received / r.total) * 100 : 0) + '%';
    if (statusEl) {
        statusEl.textContent = 'Receiving “' + name + '” — chunk ' + r.received + ' / ' + r.total +
            (r.status === 'bad-checksum' ? ' (a damaged chunk was skipped, keep scanning)' : '');
    }
    if (!r.done) return;
    _rlqCourierBusy = true;
    rlq_courierStop();
    rlq_courierSave(r.bytes, name);
}

/** A safe Transfer Drive name for a received file (no folders, no dot files, exFAT-legal). */
function rlq_courierFileName(raw) {
    var n = String(raw || '').replace(/[\/\\\u0000-\u001f\u007f"*:<>?|]/g, '_').replace(/^[.\s]+/, '').trim();
    if (n.length > 120) {
        var dot = n.lastIndexOf('.');
        var ext = dot > 0 && n.length - dot <= 10 ? n.slice(dot) : '';
        n = n.slice(0, 120 - ext.length) + ext;
    }
    return n || 'courier-backup.7z';
}

/** True when the bytes start with the 7-Zip signature (37 7A BC AF 27 1C). */
function rlq_is7z(bytes) {
    var sig = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];
    if (!bytes || bytes.length < sig.length) return false;
    for (var i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
    return true;
}

async function rlq_courierSave(bytes, name) {
    if (!rlq_is7z(bytes)) {
        showStatus('The file received with the Courier (“' + _psbtEscape(name) + '”) is not a .7z backup. Send the .7z file made by Encrypted Backup.', 'error');
        return;
    }
    if (!/\.7z$/i.test(name)) name = name.replace(/\.[^.]{0,8}$/, '') + '.7z';

    if (!window.vaultTransferDriveHandle && typeof _transferAutoMount === 'function') {
        try { await _transferAutoMount(); } catch (_) {}
    }
    var dir = window.vaultTransferDriveHandle;
    if (!dir) {
        showStatus('The Transfer Drive is not available, so the backup could not be saved. Restart SafeKeep and try again.', 'error');
        return;
    }
    try {
        // Keep an existing file with the same name: save as "name (2).7z".
        var base = name.slice(0, -3), finalName = name, n = 2;
        while (n < 100) {
            try { await dir.getFileHandle(finalName); } catch (_) { break; }
            finalName = base + ' (' + n + ').7z';
            n++;
        }
        var fh = await dir.getFileHandle(finalName, { create: true });
        var w = await fh.createWritable();
        await w.write(bytes);
        await w.close();
        await rlq_refreshBackupList();
        rlq_pickBackup(finalName);
        showStatus('Backup received and saved to the Transfer Drive: ' + _psbtEscape(finalName) + '. Enter its password to unlock it.', 'success');
        var pw = document.getElementById('rlq-restore-password');
        if (pw) pw.focus();
    } catch (err) {
        showStatus('Saving the backup to the Transfer Drive failed: ' + _psbtEscape(err && err.message ? err.message : String(err)), 'error');
    }
}

// ---- Send a new backup with the Courier (export → phone) ----
var _rlqLastBackupName = '';

function _rlqShowSendWithCourier(filename) {
    var resultDiv = document.getElementById('rlq-export-result');
    if (!resultDiv || !filename) return;
    _rlqLastBackupName = String(filename);
    resultDiv.innerHTML =
        '<div class="skb-card" style="border-color: var(--skb-success, #00c896);">' +
        '<div style="font-weight: 700; color: var(--skb-success, #00c896); margin-bottom: 0.35rem;">Backup saved to the Transfer Drive</div>' +
        '<div style="font-family: var(--skb-mono); font-size: 0.85rem; color: var(--skb-text); word-break: break-all; margin-bottom: 0.6rem;">' + _psbtEscape(filename) + '</div>' +
        '<p style="font-size: 0.8rem; color: var(--skb-text-muted); margin: 0 0 0.6rem;">To keep a copy on your phone without plugging this flash drive into another computer, send it with the Courier and receive it with the Courier Tool at safekeepbitcoin.com.</p>' +
        '<div class="tool-grid-2">' +
        '<button type="button" id="rlq-send-courier-btn" class="skb-btn" onclick="rlq_sendWithCourier()">Send with the Courier</button>' +
        '<button type="button" id="rlq-check-this-btn" class="skb-btn" onclick="rlq_checkThisBackup()">Check this backup</button>' +
        '</div>' +
        '</div>';
    resultDiv.style.display = 'block';
    // The card sits below the form, often out of view: bring it up so the
    // Courier option is seen.
    if (typeof skui_revealPanel === 'function') skui_revealPanel(resultDiv);
}

async function rlq_sendWithCourier() {
    var name = _rlqLastBackupName;
    if (!name) return;
    if (!window.vaultTransferDriveHandle && typeof _transferAutoMount === 'function') {
        try { await _transferAutoMount(); } catch (_) {}
    }
    var dir = window.vaultTransferDriveHandle;
    if (!dir) {
        showStatus('The Transfer Drive is not available. Open the Transfer Hub and mount it, then use TRANSMIT on the backup.', 'error');
        return;
    }
    // The drive's listing can trail a just-made backup by a moment.
    var file = null, lastErr = null;
    for (var i = 0; i < 10 && !file; i++) {
        try { file = await (await dir.getFileHandle(name)).getFile(); }
        catch (err) { lastErr = err; await new Promise(function(r) { setTimeout(r, 400); }); }
    }
    if (!file) {
        showStatus('Could not read the backup from the Transfer Drive: ' + _psbtEscape(lastErr && lastErr.message ? lastErr.message : 'not found'), 'error');
        return;
    }
    _xfrOpenWithFile(file, true);
}

// ---- Check a Backup (open it, see what it holds, restore nothing) ----

/** SHA-256 (hex) of the loaded seed's words, as the Restore Watcher hashes them; '' if none. */
async function _rlqLoadedSeedHash() {
    var s = window.SeedSession && window.SeedSession.get ? window.SeedSession.get() : null;
    var words = s && s.mnemonic ? String(s.mnemonic) : '';
    if (!words) return '';
    var norm = words.normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(norm));
    return Array.from(new Uint8Array(digest)).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');
}

async function rlq_checkRefreshList(selectName) {
    var sel = document.getElementById('rlq-check-file');
    if (!sel) return;
    var keep = selectName || sel.value;
    var names = [];
    try {
        var os = window.SafeKeepOS;
        var listed = os && typeof os.listBackups === 'function' ? await os.listBackups() : [];
        names = (await rlq_mergeDriveListing(listed)).filter(function(n) { return rlq_classifyEntry(n) === 'backup'; });
    } catch (_) { names = []; }
    sel.innerHTML = '';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = names.length ? 'Choose a backup...' : 'No .7z backups on the Transfer Drive';
    sel.appendChild(first);
    names.forEach(function(n) {
        var o = document.createElement('option');
        o.value = n;
        o.textContent = n;
        sel.appendChild(o);
    });
    sel.value = names.indexOf(keep) !== -1 ? keep : '';
}

/** From the "Backup saved" card: check the backup just made. */
async function rlq_checkThisBackup() {
    await rlq_checkRefreshList(_rlqLastBackupName);
    var res = document.getElementById('rlq-check-result');
    if (res) { res.style.display = 'none'; res.innerHTML = ''; }
    var card = document.getElementById('rlq-check-card');
    if (card && typeof skui_revealPanel === 'function') skui_revealPanel(card);
    var pw = document.getElementById('rlq-check-password');
    if (pw) pw.focus();
}

async function rlq_checkBackup() {
    var sel = document.getElementById('rlq-check-file');
    var pwEl = document.getElementById('rlq-check-password');
    var btn = document.getElementById('rlq-check-btn');
    var res = document.getElementById('rlq-check-result');
    var filename = sel ? sel.value : '';
    var password = pwEl ? pwEl.value : '';
    if (!filename) { showStatus('Choose a backup to check.', 'error'); return; }
    if (!password) { showStatus('Type the backup\'s password.', 'error'); if (pwEl) pwEl.focus(); return; }
    var os = window.SafeKeepOS;
    if (!os || typeof os.checkReliquary !== 'function') { showStatus('OS bridge not available.', 'error'); return; }

    btn.disabled = true;
    btn.textContent = 'Checking...';
    res.style.display = 'none';
    var r;
    try {
        r = await os.checkReliquary(filename, password, await _rlqLoadedSeedHash());
    } catch (err) {
        r = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    btn.disabled = false;
    btn.textContent = 'Check Backup';
    pwEl.value = '';
    res.innerHTML = rlq_renderCheckResult(filename, r);
    res.style.display = 'block';
    if (typeof skui_reveal === 'function') skui_reveal(res);
}

/** HTML for a check result. Every value from the backup or the OS is escaped. */
function rlq_renderCheckResult(filename, r) {
    var esc = _psbtEscape;
    var GOOD = 'var(--skb-success, #00c896)', WARN = 'var(--skb-warning, #ffb020)', BAD = 'var(--skb-danger, #ff3c3c)';
    var name = '<div style="font-family: var(--skb-mono); font-size: 0.82rem; color: var(--skb-text); word-break: break-all; margin-bottom: 0.5rem;">' + esc(filename) + '</div>';
    if (!r || !r.ok) {
        return '<div style="padding: 0.75rem; background: rgba(255, 60, 60, 0.08); border: 1px solid ' + BAD + '; border-radius: var(--skb-radius-sm);">' +
            '<div style="font-weight: 700; color: ' + BAD + '; margin-bottom: 0.35rem;">This backup did not open</div>' + name +
            '<div style="font-size: 0.82rem; color: var(--skb-text);">' + esc(r && r.error ? r.error : 'Unknown error.') + '</div>' +
            '</div>';
    }
    var rows = [];
    var row = function(color, text) {
        rows.push('<li style="margin: 0.2rem 0; color: ' + color + ';">' + text + '</li>');
    };
    if (r.seed) {
        if (r.seedMatch === true) row(GOOD, '&#10003; Master Seed: the same seed as the one loaded now');
        else if (r.seedMatch === false) row(WARN, '&#9888; Master Seed: a <strong>different</strong> seed from the one loaded now');
        else row('var(--skb-text)', 'Master Seed (no seed is loaded to compare it with)');
    } else {
        row('var(--skb-text-muted)', 'No Master Seed in this backup');
    }
    if (r.codex) row('var(--skb-text)', 'Private Notes: ' + esc(r.codexCount));
    if (r.documents) row('var(--skb-text)', 'Documents: ' + esc(r.documentsCount));
    if (r.cipher) row('var(--skb-text)', 'Saved Passphrases: ' + esc(r.cipherCount));
    if (r.twofaCount) row('var(--skb-text)', '2FA Accounts: ' + esc(r.twofaCount));
    if (r.seedVaultCount) row('var(--skb-text)', 'Seed Vault seeds: ' + esc(r.seedVaultCount));
    if (r.settings) row('var(--skb-text)', 'Application Settings');
    var border = r.seedMatch === false ? WARN : GOOD;
    return '<div style="padding: 0.75rem; background: rgba(0, 200, 150, 0.06); border: 1px solid ' + border + '; border-radius: var(--skb-radius-sm);">' +
        '<div style="font-weight: 700; color: ' + GOOD + '; margin-bottom: 0.35rem;">&#10003; This backup opens with that password</div>' + name +
        '<ul style="margin: 0 0 0.5rem; padding-left: 1.1rem; font-size: 0.85rem;">' + rows.join('') + '</ul>' +
        '<div style="font-size: 0.78rem; color: var(--skb-text-muted);">Nothing was restored or changed' + (r.demo ? ' (demo mode)' : '') + '.</div>' +
        '</div>';
}

/**
 * Initialize The Reliquary when opened from the dashboard (export mode).
 */
function rlq_init() {
    // Reset to backup mode
    document.getElementById('rlq-backup-panel').style.display = 'block';
    document.getElementById('rlq-restore-panel').style.display = 'none';
    // Reset checkboxes
    document.getElementById('rlq-chk-codex').checked = false;
    var docsChk = document.getElementById('rlq-chk-documents');
    if (docsChk) docsChk.checked = false;
    document.getElementById('rlq-chk-settings').checked = false;
    document.getElementById('rlq-chk-cipher').checked = false;
    var twofaChk = document.getElementById('rlq-chk-twofa');
    if (twofaChk) twofaChk.checked = false;
    rlq_syncSelectAll();
    var seedChk = document.getElementById('rlq-chk-seed');
    // Bug-fix (Task #40): the seed checkbox MUST NOT carry `disabled`.
    // macOS/WebKit + Chromium both render disabled checkboxes by stripping
    // accent-color and the native styled box, leaving a flat dead-gray
    // square that visually mismatches the three siblings above. Click-
    // prevention for the "Type Yes" gate is enforced at the JS layer by
    // rlq_onSeedClick(event)'s preventDefault — the disabled attribute is
    // redundant AND visually destructive. We also defensively removeAttribute
    // here in case any prior session/state left it on the element.
    if (seedChk) {
        seedChk.checked = false;
        seedChk.disabled = false;
        seedChk.removeAttribute('disabled');
    }
    _rlqSeedConfirmed = false;
    _rlqSeedScopeHide();
    // Seed not kept on this flash drive: there is no seed file to back up.
    var _rlqSeedKept = _seedKept() || (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot());
    var _rlqSeedItem = document.getElementById('rlq-item-seed');
    if (_rlqSeedItem) _rlqSeedItem.style.display = _rlqSeedKept ? 'flex' : 'none';
    var _rlqSeedNote = document.getElementById('rlq-seed-not-kept');
    if (_rlqSeedNote) _rlqSeedNote.style.display = _rlqSeedKept ? 'none' : 'block';
    var _rlqAllHint = document.getElementById('rlq-all-hint');
    if (_rlqAllHint) _rlqAllHint.textContent = _rlqSeedKept
        ? 'Every item below except the Master Seed, which you confirm on its own'
        : 'Every item below';
    // Reset visual styling
    ['rlq-item-cipher', 'rlq-item-seed'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.style.background = ''; el.style.borderColor = ''; }
    });
    document.getElementById('rlq-seed-modal').style.display = 'none';
    document.getElementById('rlq-backup-password').value = '';
    _rlqSetBackupFromQr(false);
    rlq_renderStrength();
    document.getElementById('rlq-export-result').style.display = 'none';
    var chkPw = document.getElementById('rlq-check-password');
    if (chkPw) chkPw.value = '';
    var chkRes = document.getElementById('rlq-check-result');
    if (chkRes) { chkRes.style.display = 'none'; chkRes.innerHTML = ''; }
    rlq_checkRefreshList();
}

/**
 * Phase 1: Unlock and inspect the archive.
 *
 * NOTE: No Transfer Drive gate here. The restore flow uses _silentDownload
 * (Chromium enterprise download routing) to communicate with the Restore
 * Watcher daemon, which monitors the OS download directory — NOT the
 * FSAPI-mounted transfer drive. Gating on vaultTransferDriveHandle broke
 * the daemon handshake and forced an unnecessary mount step at Welcome.
 */
async function rlq_unlock() {
    var filename = document.getElementById('rlq-restore-filename').value.trim();
    var password = document.getElementById('rlq-restore-password').value;

    if (!filename) {
        showStatus('Select a backup archive from the list above.', 'error');
        return;
    }
    if (!password) {
        showStatus('Decryption password is required.', 'error');
        document.getElementById('rlq-restore-password').focus();
        return;
    }

    showStatus('Unlocking archive...', 'info');

    try {
        var os = window.SafeKeepOS;
        var result = await os.inspectReliquary(filename, password);

        if (!result.unlocked) {
            // result.error is already sanitized by _sanitize7zError in
            // shared/boot.js — it will be a single short line, never
            // the raw 7-Zip banner dump.
            showStatus('Unlock failed: ' + (result.error || 'Incorrect password or corrupted archive.'), 'error');
            return;
        }

        _rlqLastManifest = result.manifest;

        // Build manifest display
        var m = result.manifest;
        var html = '';
        var items = [
            { key: 'codex', label: 'Private Notes', count: m.codexCount },
            { key: 'documents', label: 'Documents', count: m.documentsCount },
            { key: 'settings', label: 'Application Settings', count: null },
            { key: 'cipher', label: 'Saved Passphrases', count: m.cipherCount },
            { key: 'twofaCount', label: '2FA Accounts', count: m.twofaCount, unit: 'account' },
            { key: 'seed', label: 'Master Seed', count: null },
            { key: 'seedVaultCount', label: 'Seed Vault', count: m.seedVaultCount, unit: 'seed' }
        ];
        html += '<div style="font-size: 0.82rem; color: var(--skb-text-dim); margin-bottom: 0.5rem;">This .7z backup contains:</div>';
        for (var i = 0; i < items.length; i++) {
            var found = m[items[i].key];
            var icon = found ? '<span style="color: var(--skb-secondary, #03dac6);">&#10003;</span>' : '<span style="color: var(--skb-text-dim);">&#10007;</span>';
            var countStr = (found && items[i].count) ? ' (' + items[i].count + ' ' + (items[i].unit || 'file') + (items[i].count === 1 ? '' : 's') + ')' : '';
            var style = /^seed/.test(items[i].key) && found ? ' color: var(--skb-danger, #ff3c3c); font-weight: 600;' : '';
            html += '<div style="padding: 0.3rem 0;' + style + '">' + icon + ' ' + items[i].label + countStr + '</div>';
        }
        document.getElementById('rlq-manifest-display').innerHTML = html;

        // Show phase 2
        document.getElementById('rlq-restore-phase1').style.display = 'none';
        document.getElementById('rlq-restore-phase2').style.display = 'block';
        showStatus('Backup archive unlocked. Review the manifest and choose an action.', 'success');

    } catch (err) {
        showStatus('Unlock error: ' + err.message, 'error');
    }
}

/**
 * Phase 3: Commit the restored data to the vault.
 *
 * No Transfer Drive gate — same rationale as rlq_unlock().
 * The commit trigger is routed via _silentDownload to the daemon.
 *
 * Behavior is hardcoded to overwrite: the backup contents fully replace
 * the current vault state. The merge path was removed from the UI.
 * The internal wire-protocol call still passes 'overwrite' explicitly
 * to preserve the contract with the bash watcher daemon.
 */
// Demo file: a backup file from this computer → the Transfer Drive → selected.
async function rlq_demoAddBackup(fileList) {
    var added = await archive_addFiles(fileList);
    if (!added.length) return;
    try { await rlq_refreshBackupList(); } catch (_) {}
    if (typeof rlq_pickBackup === 'function') rlq_pickBackup(added[0]);
}

async function rlq_commit() {
    // ── Re-entrancy guard ──
    // Without this, every extra click on "Restore Backup" fired a fresh COMMIT
    // trigger at the daemon. After the first commit wiped /tmp/reliquary, the
    // follow-up triggers found no extraction and failed loudly ("no extracted
    // archive"), which looked like a total restore failure. A commit must run
    // exactly once per gesture; ignore clicks while one is in flight.
    if (rlq_commit._busy) return;

    if (!confirm('Restoring this backup will wipe your current vault data and replace it entirely with the backup contents. This cannot be undone. Continue?')) return;

    rlq_commit._busy = true;
    var btn = document.getElementById('rlq-commit-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; btn.style.cursor = 'not-allowed'; }

    showStatus('Restoring backup to vault...', 'info');

    // Pass the archive filename + password through to the daemon so it can
    // re-extract if its temp extraction was cleaned up between inspect and
    // commit. These are the same inputs the successful Unlock used.
    var fname = (document.getElementById('rlq-restore-filename') || {}).value || '';
    var fpw   = (document.getElementById('rlq-restore-password') || {}).value || '';

    try {
        var os = window.SafeKeepOS;
        var result = await os.commitReliquary('overwrite', fname, fpw);

        if (result.committed && result.inPlace) {
            // In the browser (demo file): restored in memory. A reload would
            // erase it, so go straight to the Dashboard instead.
            _rlqLastManifest = null;
            rlq_commit._busy = false;
            if (btn) { btn.disabled = false; btn.style.opacity = ''; btn.style.cursor = ''; }
            showStatus('Backup restored.', 'success');
            var cur = result.seed || (window.SeedSession && window.SeedSession.get && window.SeedSession.get());
            if (cur && cur.mnemonic && typeof transitionToDashboard === 'function') transitionToDashboard(cur);
            return;
        }
        if (result.committed) {
            showStatus('Vault restored successfully. Reloading application...', 'success');
            var broughtSettings = !!(_rlqLastManifest && _rlqLastManifest.settings);
            _rlqLastManifest = null;

            // Full page reload to reinitialize the entire boot sequence.
            // This cleanly picks up all restored data: seed, codex, settings,
            // cipher — instead of trying to patch individual UI components.
            // Short delay so the success toast is visible before reload.
            // Button stays disabled through the reload (success is terminal).
            setTimeout(function() {
                // Restored Device Options: drop this session's, so the loader
                // in <head> takes the vault's on reload. Otherwise the sync
                // below saved the old ones over them seconds later.
                if (broughtSettings) {
                    try {
                        _RLQ_APP_SETTINGS_KEYS.forEach(function (k) { localStorage.removeItem(k); });
                        localStorage.removeItem('safekeepDeviceSettingsApplied');
                        localStorage.setItem('safekeepDeviceSettingsResave', '1');
                    } catch (e) { /* storage blocked: nothing was kept there */ }
                }
                window.location.reload();
            }, 1500);
            return;
        } else {
            showStatus('Commit failed: ' + (result.error || 'Unknown error'), 'error');
        }
    } catch (err) {
        showStatus('Commit error: ' + err.message, 'error');
    }

    // Failure path: clear the guard and re-enable the button so the user can
    // retry (the daemon re-extracts on the next attempt).
    _rlqLastManifest = null;
    rlq_commit._busy = false;
    if (btn) { btn.disabled = false; btn.style.opacity = ''; btn.style.cursor = ''; }
}


