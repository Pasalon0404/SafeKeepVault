/**
 * Application Settings registry — the canonical list of localStorage keys
 * the "Application Settings" checkbox bundles into the encrypted backup.
 *
 * The SafeKeepOS bridge scrapes localStorage when 'settings' is among the
 * selections, but we ALSO assemble an explicit payload below so that:
 *   1. The export contract is auditable from the JS layer alone.
 *   2. New settings (e.g. the Sound mute/volume preferences added in the
 *      Web Audio engine) can't silently regress out of the backup.
 *   3. The on-disk archive carries a self-describing `settings.json` blob
 *      keyed exactly by these names.
 *
 * RESTORE re-application: rlq_commit() ends with a full window.location.reload()
 * (~1.5s after commit). On reboot the audio engine IIFE rehydrates from
 * `safekeepUiAudio`, theme/scale read from their respective keys, etc., so
 * Sound mute state and volume level are reapplied automatically — both to
 * the Web Audio master GainNode AND to the Device Options UI controls
 * (#settings-audio-toggle / #settings-audio-volume).
 */
var _RLQ_APP_SETTINGS_KEYS = [
    'safekeepTheme',         // theme preference
    'safekeepUiScale',       // UI scale
    'safekeepUiAudio',       // Sound: { enabled: bool, volume: 0-1 }
    'safekeepIdleTimers',    // Idle Timers: { displaySleepMinutes, autoLockMinutes, autoOffMinutes } (task #198)
    'safekeepSeedQrSize',    // Draw my SeedQR light box: remembered Size in % ("104.3")
    'safekeepBrightness',    // Screen Brightness: software dimming % ("70"), set again at start
    'safekeepSeedQrPrint',   // SeedQR printing: { size, fingerprint, cutBox, boxMargin } last printed with
    'safekeepPsbtWallet',    // PSBT Signer: the wallet the signed PSBT is scanned with ("sparrow", ...)
    'safekeepBackupPause'    // Health: "Not now" on the backup-changes reminder: { sig, at }
];

/**
 * Read every Application Settings key out of localStorage and return a
 * plain object suitable for serialization. Missing keys are omitted so the
 * payload stays minimal and forward-compatible.
 */
function _rlqCollectAppSettings() {
    var out = {};
    for (var i = 0; i < _RLQ_APP_SETTINGS_KEYS.length; i++) {
        var k = _RLQ_APP_SETTINGS_KEYS[i];
        try {
            var v = localStorage.getItem(k);
            if (v !== null) out[k] = v;
        } catch (e) { /* localStorage unavailable — skip silently */ }
    }
    return out;
}

/**
 * Device Options → vault. The loader in <head> brought in whatever the
 * vault had at boot (window._skbVaultDeviceSettings). Every 2 s, compare
 * the Application Settings keys with what the vault last stored; once a
 * change has held still for one tick (so dragging the volume slider saves
 * once, not dozens of times), send it via SafeKeepOS.saveDeviceSettings().
 * The Settings Watcher in safekeep-boot.sh validates it and stores it in
 * the vault. Covers changes made in Device Options AND settings brought
 * back by an Encrypted Backup restore. Off in temporary sessions.
 */
(function _skbDeviceSettingsSync() {
    if (window.location.protocol !== 'file:' || window.SKV_DEMO || window.location.hash === '#ephemeral=true') return;
    function canon(obj) {
        var keys = Object.keys(obj).sort(), out = {};
        for (var i = 0; i < keys.length; i++) out[keys[i]] = obj[keys[i]];
        return JSON.stringify(out);
    }
    var saved   = window._skbVaultDeviceSettings ? canon(window._skbVaultDeviceSettings) : null;
    var pending = null;
    // After a restore, save once more though nothing differs: the OS also
    // keeps the Auto-Off time outside the vault, for the unlock prompt.
    try {
        if (localStorage.getItem('safekeepDeviceSettingsResave') === '1') { saved = null; localStorage.removeItem('safekeepDeviceSettingsResave'); }
    } catch (e) { /* noop */ }
    setInterval(function () {
        var cur = _rlqCollectAppSettings();
        if (Object.keys(cur).length === 0) return;
        var c = canon(cur);
        if (c === saved) { pending = null; return; }
        if (c !== pending) { pending = c; return; }
        try {
            if (window.SafeKeepOS && typeof window.SafeKeepOS.saveDeviceSettings === 'function' &&
                window.SafeKeepOS.saveDeviceSettings(cur)) {
                saved = c;
                pending = null;
            }
        } catch (e) { /* vault not ready yet: try again next tick */ }
    }, 2000);
})();

/**
 * Read every saved Private Note out of the in-memory _notesStore (via the
 * OS bridge's listNotes/loadNote pair) and return a plain array of full
 * note objects suitable for serialization.
 *
 * The Private Notes ("Codex") tool already persists notes through the OS
 * bridge (codex_save → os.saveNote). When 'codex' is among
 * the export selections, the SafeKeepOS bridge will scrape the encrypted
 * partition's notes directory directly. We additionally assemble an
 * explicit payload here so that:
 *   1. The export contract for notes is visible at the JS layer alongside
 *      the Application Settings contract — both are audit-friendly.
 *   2. Future bridge versions can prefer the explicit payload over a
 *      filesystem scrape when both are available.
 *   3. The on-disk archive carries a self-describing notes.json alongside
 *      whatever per-file blobs the bridge writes.
 *
 * RESTORE re-application: rlq_commit() ends with window.location.reload().
 * On reboot the bridge re-populates _notesStore from the encrypted
 * partition, and codex_init() → codex_refreshArchive() repaints the
 * Archive sidebar from os.listNotes() — so notes reappear automatically
 * with no extra UI rehydration code needed.
 *
 * Each entry shape: { slug, title, content, updatedAt }.
 * Returns [] (not null) when no notes exist or the bridge is missing, so
 * callers can serialize unconditionally without null-checks.
 */
async function _rlqCollectNotes() {
    var out = [];
    try {
        var os = window.SafeKeepOS;
        if (!os || !os.listNotes || !os.loadNote) return out;

        var listing = await os.listNotes();
        if (!listing || !listing.length) return out;

        for (var i = 0; i < listing.length; i++) {
            var meta = listing[i];
            try {
                var loaded = await os.loadNote(meta.slug);
                if (loaded && loaded.found) {
                    out.push({
                        slug:      meta.slug,
                        title:     loaded.title,
                        content:   loaded.content,
                        updatedAt: meta.updatedAt
                    });
                }
            } catch (_) { /* skip individual note read failures, keep going */ }
        }
    } catch (_) { /* bridge error — return whatever we collected so far */ }
    return out;
}

/**
 * Export: collect selections and password, call SafeKeepOS.createReliquary.
 */
async function rlq_export() {
    // ── Transfer Drive gate ──
    // The .7z backup must land on the physical transfer drive.
    // Block early if the drive isn't mounted so the user gets a
    // clear prompt instead of a Chrome download warning.
    if (!window.vaultTransferDriveHandle) {
        _skbTransferReminder();
        return;
    }

    var selections = [];
    if (document.getElementById('rlq-chk-codex').checked) selections.push('codex');
    if (document.getElementById('rlq-chk-documents') && document.getElementById('rlq-chk-documents').checked) selections.push('documents');
    if (document.getElementById('rlq-chk-settings').checked) selections.push('settings');
    if (document.getElementById('rlq-chk-cipher').checked) selections.push('cipher');
    if (document.getElementById('rlq-chk-twofa') && document.getElementById('rlq-chk-twofa').checked) selections.push('twofa');
    if (document.getElementById('rlq-chk-seed').checked && _rlqSeedConfirmed) selections.push('seed');

    if (selections.length === 0) {
        showStatus('Select at least one item to export.', 'error');
        return;
    }

    // The Seed Vault's seeds go with the Master Seed unless "Master seed
    // only" is chosen; a backup that could spend from a saved multisig
    // wallet needs the typed confirmation.
    var seedVaultOpt = true;
    if (selections.indexOf('seed') !== -1) {
        seedVaultOpt = _rlqIncludeSv();
        if (_rlqSpendRisk(seedVaultOpt).length && !_rlqSpendConfirmed) {
            rlq_renderSeedScope();
            showStatus('This backup could spend from a multisig wallet on its own. Back up the master seed only, or type the confirmation.', 'error');
            var w = document.getElementById('rlq-spend-warning');
            if (w) try { w.scrollIntoView({ block: 'center' }); } catch (_) {}
            return;
        }
    }

    var password = document.getElementById('rlq-backup-password').value;
    if (!password) {
        showStatus('An encryption password is required.', 'error');
        document.getElementById('rlq-backup-password').focus();
        return;
    }
    var rating = rlq_rateBackupPassword(password);
    if (rating && rating.band === 'weak') {
        rlq_renderStrength();
        showStatus('This password is too easy to guess for a backup. Choose a stronger one.', 'error');
        document.getElementById('rlq-backup-password').focus();
        return;
    }

    // Password confirmation — prevent unrecoverable typo-encrypted backups
    var confirmPassword = document.getElementById('rlq-confirm-password').value;
    var mismatchEl = document.getElementById('rlq-pw-mismatch');
    if (password !== confirmPassword) {
        if (mismatchEl) mismatchEl.style.display = 'block';
        showStatus('Passwords do not match. Please re-enter.', 'error');
        document.getElementById('rlq-confirm-password').focus();
        return;
    }
    if (mismatchEl) mismatchEl.style.display = 'none';

    var btn = document.getElementById('rlq-export-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Encrypting & Writing to Drive...'; }

    try {
        var os = window.SafeKeepOS;

        // ── Explicit payload assembly ──
        // For each selection that has a JS-visible store, hand the OS bridge
        // a pre-assembled snapshot. The bridge already scrapes the encrypted
        // partition for every selection, but passing the payload explicitly:
        //   • makes the export contract visible at the JS layer (audit-friendly)
        //   • guarantees newly added settings/notes ride along even if the
        //     bridge's scrape rules drift out of sync with the UI
        //   • lets future bridge versions prefer the explicit payload over a
        //     blind filesystem/localStorage scrape, if needed.
        var payload = null;
        if (selections.indexOf('settings') !== -1) {
            payload = payload || {};
            payload.settings = _rlqCollectAppSettings();
        }
        if (selections.indexOf('codex') !== -1) {
            payload = payload || {};
            // _rlqCollectNotes() awaits os.loadNote() for each entry; await it
            // so payload.notes is fully populated before we hand it to the
            // bridge. Returns [] if no notes exist — never null.
            payload.notes = await _rlqCollectNotes();
        }

        var result = await os.createReliquary(selections, password, payload, { seedVault: seedVaultOpt });

        var resultDiv = document.getElementById('rlq-export-result');
        if (result.created) {
            resultDiv.innerHTML = '';
            resultDiv.style.display = 'none';
            if (!result.demo) _rlqShowSendWithCourier(result.filename);
            // Name the parts as the checkboxes do, not by their vault
            // folder names (codex, cipher, …), which mean nothing to people.
            var partNames = { codex: 'Private Notes', settings: 'Application Settings',
                              cipher: 'Saved Passphrases', twofa: '2FA Backup', seed: 'Master Seed' };
            var successMsg = 'Backup created: ' + result.filename +
                             ' (' + selections.map(function (k) { return partNames[k] || k; }).join(', ') + ')' +
                             (result.demo ? ' — demo mode' : '');
            showStatus(successMsg, 'success');

            // ── Unified File System: auto-refresh Archive listing ──
            // SafeKeepOS writes the .7z to the transfer drive. If The Archive
            // has already mounted that drive, silently refresh its file list
            // so the new backup appears without the user switching tools.
            if (typeof archive_refresh === 'function') {
                try { await archive_refresh(); } catch (e) { /* non-fatal */ }
            }
        } else {
            var errMsg = result.error || 'Unknown error';
            resultDiv.innerHTML = '<div style="padding: 0.75rem; background: rgba(255, 60, 60, 0.08); border: 1px solid var(--skb-danger, #ff3c3c); border-radius: var(--skb-radius-sm);">' +
                '<div style="font-weight: 700; color: var(--skb-danger, #ff3c3c); margin-bottom: 0.35rem;">Export Failed</div>' +
                '<div style="font-size: 0.82rem; color: var(--skb-text); word-break: break-word;">' + errMsg + '</div>' +
                '</div>';
            resultDiv.style.display = 'block';
            showStatus('Export failed: ' + errMsg, 'error');
        }
    } catch (err) {
        showStatus('Export error: ' + err.message, 'error');
    }

    if (btn) { btn.disabled = false; btn.textContent = '\u2690 Export Backup'; }
}

/**
 * Show the restore panel (called from Welcome screen).
 * Auto-populates the backup list from the transfer drive.
 */
function rlq_showRestore() {
    showState('state-reliquary');
    document.getElementById('rlq-backup-panel').style.display = 'none';
    document.getElementById('rlq-restore-panel').style.display = 'block';
    document.getElementById('rlq-restore-phase1').style.display = 'block';
    document.getElementById('rlq-restore-phase2').style.display = 'none';
    // Reset selection state
    document.getElementById('rlq-restore-filename').value = '';
    document.getElementById('rlq-selected-file').style.display = 'none';
    // Auto-scan transfer drive for available backups
    rlq_refreshBackupList();
}

/**
 * Scan the transfer drive for .7z backup archives and populate the list.
 */
/**
 * Classify an archive entry by filename extension.
 *
 * Two kinds of files live on the transfer partition:
 *   • `.7z`    — encrypted Reliquary backup (restorable). Clicking
 *                it stages the file for the Unlock & Inspect flow.
 *   • `.json`  — hardware-wallet export (read-only). Clicking it
 *                surfaces a status toast; it never triggers the
 *                unlock / restore password prompt.
 *
 * Anything else (shouldn't happen with the current daemon/UI) is
 * classified as "unknown" and rendered disabled.
 */
function rlq_classifyEntry(filename) {
    var name = String(filename || '');
    var lower = name.toLowerCase();
    if (lower.slice(-3) === '.7z')   return 'backup';
    // Backups made in the browser (demo file, dev server): see the mock.
    if (lower.slice(-7) === '.skdemo' && window.SafeKeepOS && window.SafeKeepOS._mockLabel) return 'backup';
    if (lower.slice(-5) === '.json') return 'export';
    return 'unknown';
}

/**
 * Build the markup for a single archive-list row. Split out so the
 * styling stays coherent across the Backup (clickable → unlock) and
 * Export (read-only → toast) variants.
 */
function rlq_renderEntryButton(filename, kind) {
    // The file name comes from the transfer drive — untrusted input. A stick
    // formatted ext4 (unlike exFAT) permits < > " in names, so a booby-trapped
    // name could inject markup/script into the kiosk page. HTML-escape it for
    // both the attribute and the visible label, and never splice it into
    // inline JavaScript: the click handler reads it back from the attribute.
    var safeName = String(filename)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    var isExport = (kind === 'export');
    var isUnknown = (kind === 'unknown');

    // Distinct palette per kind so users can tell at a glance which
    // files are restorable backups vs. read-only hardware-wallet exports.
    // • backup  → primary-purple (same as before — familiar to users)
    // • export  → secondary-teal (calls out "different thing" without
    //             signaling danger)
    // • unknown → dim border, no hover state, not clickable
    var BG_IDLE, BG_HOVER, BORDER, LABEL_TEXT, LABEL_BG, LABEL_COLOR, CURSOR;
    if (isExport) {
        BG_IDLE   = 'rgba(3, 218, 198, 0.06)';
        BG_HOVER  = 'rgba(3, 218, 198, 0.15)';
        BORDER    = 'var(--skb-secondary, #03dac6)';
        LABEL_TEXT  = 'EXPORT';
        LABEL_BG    = 'rgba(3, 218, 198, 0.18)';
        LABEL_COLOR = 'var(--skb-secondary, #03dac6)';
        CURSOR = 'pointer';
    } else if (isUnknown) {
        BG_IDLE   = 'rgba(255,255,255,0.02)';
        BG_HOVER  = 'rgba(255,255,255,0.02)';
        BORDER    = 'var(--skb-border)';
        LABEL_TEXT  = 'UNKNOWN';
        LABEL_BG    = 'rgba(255,255,255,0.04)';
        LABEL_COLOR = 'var(--skb-text-dim)';
        CURSOR = 'not-allowed';
    } else {
        BG_IDLE   = 'rgba(187, 134, 252, 0.06)';
        BG_HOVER  = 'rgba(187, 134, 252, 0.15)';
        BORDER    = 'var(--skb-border)';
        LABEL_TEXT  = 'BACKUP';
        LABEL_BG    = 'rgba(187, 134, 252, 0.18)';
        LABEL_COLOR = 'var(--skb-primary)';
        CURSOR = 'pointer';
    }

    var clickAttr = isUnknown
        ? ''
        : ' onclick="rlq_pickEntry(this.getAttribute(\'data-rlq-entry-name\'), \'' + kind + '\')"';

    // Hover behavior differs for unknown rows (no change) vs. clickable rows.
    var hoverIn = isUnknown
        ? ''
        : ' onmouseover="this.style.background=\'' + BG_HOVER + '\'"';
    var hoverOut = isUnknown
        ? ''
        : ' onmouseout="if(!this.classList.contains(\'rlq-entry-selected\')){this.style.background=\'' + BG_IDLE + '\'}"';

    return '<button type="button" data-rlq-entry-kind="' + kind + '" data-rlq-entry-name="' + safeName + '"' +
           clickAttr + hoverIn + hoverOut +
           ' style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;' +
           ' width: 100%; text-align: left; padding: 0.5rem 0.75rem; margin-bottom: 0.35rem;' +
           ' background: ' + BG_IDLE + '; border: 1px solid ' + BORDER + ';' +
           ' border-radius: var(--skb-radius-sm); color: var(--skb-text);' +
           ' font-family: var(--skb-mono); font-size: 0.82rem; cursor: ' + CURSOR + ';">' +
           '<span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">' + safeName + '</span>' +
           '<span style="flex: 0 0 auto; padding: 0.1rem 0.5rem; border-radius: 3px;' +
           ' font-family: var(--skb-mono); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.04em;' +
           ' background: ' + LABEL_BG + '; color: ' + LABEL_COLOR + ';">' + LABEL_TEXT + '</span>' +
           '</button>';
}

async function rlq_refreshBackupList() {
    var listDiv = document.getElementById('rlq-backup-list');
    if (!listDiv) return;

    listDiv.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-text-dim); text-align: center; padding: 0.5rem 0;">Scanning transfer drive...</div>';

    try {
        var os = window.SafeKeepOS;
        if (!os || typeof os.listBackups !== 'function') {
            listDiv.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-danger, #ff3c3c); text-align: center; padding: 0.5rem 0;">OS bridge not available.</div>';
            return;
        }

        var files = await rlq_mergeDriveListing(await os.listBackups());

        if (!files || files.length === 0) {
            listDiv.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-text-dim); text-align: center; padding: 0.5rem 0;">No backups or exports found on transfer drive. You can receive a backup with the Courier below.</div>';
            return;
        }

        var html = '';
        for (var i = 0; i < files.length; i++) {
            var fname = files[i];
            var kind = rlq_classifyEntry(fname);
            html += rlq_renderEntryButton(fname, kind);
        }
        listDiv.innerHTML = html;
    } catch (err) {
        listDiv.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-danger, #ff3c3c); text-align: center; padding: 0.5rem 0;">Error scanning: ' + err.message + '</div>';
    }
}

/**
 * Route a click on an archive-list row based on its kind.
 *
 * • backup  → stage the file for Unlock & Inspect (fills restore form)
 * • export  → show read-only toast, never stages the file, never
 *             surfaces the password prompt
 * • unknown → silently no-op (button is rendered non-clickable anyway
 *             but we keep this branch as a defense-in-depth guard)
 */
function rlq_pickEntry(filename, kind) {
    if (kind === 'export') {
        // Read-only informational toast. Explicitly do NOT touch the
        // restore filename input, the selected-file panel, or the
        // password flow — exports never feed inspectReliquary.
        if (typeof showStatus === 'function') {
            showStatus('Hardware Wallet Export. Move this file to your phone to import.', 'info');
        }
        // Briefly highlight the clicked row so the user sees their
        // click registered (distinct from "selected for restore").
        var listDiv = document.getElementById('rlq-backup-list');
        if (listDiv) {
            var buttons = listDiv.querySelectorAll('button[data-rlq-entry-kind="export"]');
            for (var i = 0; i < buttons.length; i++) {
                var btn = buttons[i];
                if (btn.getAttribute('data-rlq-entry-name') === filename) {
                    btn.style.background = 'rgba(3, 218, 198, 0.22)';
                    setTimeout((function(b) {
                        return function() { b.style.background = 'rgba(3, 218, 198, 0.06)'; };
                    })(btn), 600);
                }
            }
        }
        return;
    }

    if (kind !== 'backup') {
        // Unknown kind — refuse to stage for restore. This branch is
        // a safety net; non-clickable unknown rows shouldn't fire here.
        return;
    }

    // Backup path — original staging behavior.
    rlq_pickBackup(filename);
}

/**
 * Stage a `.7z` backup file for the Unlock & Inspect flow.
 *
 * Kept as a separate function (rather than inlined into rlq_pickEntry)
 * so programmatic callers that specifically want backup-only semantics
 * (e.g. tests, deep-links) still have a clean entry point.
 */
function rlq_pickBackup(filename) {
    document.getElementById('rlq-restore-filename').value = filename;
    var selDiv = document.getElementById('rlq-selected-file');
    var selName = document.getElementById('rlq-selected-file-name');
    if (selDiv && selName) {
        selName.textContent = filename;
        selDiv.style.display = 'block';
    }
    // Highlight the selected button (only within .7z rows — exports
    // never get this "selected for restore" treatment).
    var listDiv = document.getElementById('rlq-backup-list');
    if (listDiv) {
        var buttons = listDiv.querySelectorAll('button[data-rlq-entry-kind="backup"]');
        for (var i = 0; i < buttons.length; i++) {
            var btn = buttons[i];
            var btnName = btn.getAttribute('data-rlq-entry-name');
            if (btnName === filename) {
                btn.classList.add('rlq-entry-selected');
                btn.style.borderColor = 'var(--skb-primary)';
                btn.style.background = 'rgba(187, 134, 252, 0.18)';
                btn.style.fontWeight = '700';
            } else {
                btn.classList.remove('rlq-entry-selected');
                btn.style.borderColor = 'var(--skb-border)';
                btn.style.background = 'rgba(187, 134, 252, 0.06)';
                btn.style.fontWeight = 'normal';
            }
        }
    }
}

/**
 * The backup list comes from .backups-index.json, which the OS rebuilds at
 * boot and after a backup is made, but not when a file arrives through the
 * Transfer Drive (Courier, File Transfer Hub). Add the drive's own current
 * listing so those files show up without a reboot.
 */
async function rlq_mergeDriveListing(files) {
    var out = Array.isArray(files) ? files.slice() : [];
    var h = window.vaultTransferDriveHandle;
    if (!h && typeof _transferAutoMount === 'function') {
        try { await _transferAutoMount(); } catch (_) {}
        h = window.vaultTransferDriveHandle;
    }
    if (!h || !h.isSafeKeepTransfer || typeof h._list !== 'function') return out;
    try {
        var onDrive = (await h._list())
            .filter(function(f) { return rlq_classifyEntry(f.name) !== 'unknown'; })
            .sort(function(a, b) { return (b.lastModified || 0) - (a.lastModified || 0); })
            .map(function(f) { return f.name; });
        var extra = out.filter(function(n) { return onDrive.indexOf(n) === -1; });
        return onDrive.concat(extra);
    } catch (_) {
        return out;
    }
}

