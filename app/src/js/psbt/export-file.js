// ---- EXPORT: Save to Transfer Drive ----

// Task #93: Stateless dynamic filename helpers for Transfer Drive export.
//
// Why stateless: the Transfer Drive is an exFAT partition the user rotates
// between air-gapped machines; we don't keep an index of what's already on
// it and we don't want to do a directory-listing round-trip before every
// write just to compute an increment number. A wall-clock timestamp gives
// us monotonic uniqueness per session (HHMMSS alone collides at midnight
// across sessions, so we prefix YYYYMMDD for full calendar uniqueness)
// without any filesystem query.
//
// Format: YYYYMMDD-HHMMSS (ISO-adjacent, no separators inside either half,
// a dash between them — sorts lexically and is exFAT-legal on every
// platform the Transfer Drive is mounted on).
function _psbtExportTimestamp() {
    var d = new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear().toString()
         + pad(d.getMonth() + 1)
         + pad(d.getDate())
         + '-'
         + pad(d.getHours())
         + pad(d.getMinutes())
         + pad(d.getSeconds());
}

// Strip any trailing extension from an ingested filename so we can
// re-suffix cleanly. Greedy with common wallet-coordinator extensions —
// Sparrow/Specter/Nunchuk emit .psbt, BlueWallet occasionally emits .txn,
// camera-scan flows have no extension at all. Also handles the case
// where a user has already re-saved and the file is named
// `foo-signed-20260422-143015.psbt` → we strip only the LAST extension,
// preserving the earlier signed-timestamp suffix intact so the audit
// trail through multiple rounds of signing stays readable.
function _psbtStripExt(name) {
    if (!name) return '';
    return String(name).replace(/\.[^./\\]+$/, '');
}

/**
 * The file name for an export: the loaded file's name + "-signed-<time>.psbt".
 * What an earlier export added is dropped first (a multisig transaction is
 * signed and saved several times), and the name is shortened to what the
 * Transfer Drive takes: 100 bytes in all.
 */
function _psbtExportName(kind, ext) {
    var tail = '-' + kind + '-' + _psbtExportTimestamp() + ext;
    var stem = _psbtStripExt(_psbtLoadedFilename).replace(/(-(signed|rawtx)(-\d{8}-\d{6}|-\d+)?)+$/, '');
    var enc = new TextEncoder(), chars = Array.from(stem || 'scanned-psbt');
    while (enc.encode(chars.join('') + tail).length > 100) chars.pop();
    return chars.join('') + tail;
}

async function psbtSaveToTransfer() {
    if (!_psbtSignedBytes) return;

    // Task #93: dynamic, collision-resistant filename.
    //   • If ingestion produced a filename, preserve its stem for audit
    //     continuity: `coldcard-tx-001-signed-20260422-143015.psbt`.
    //   • Camera-scanned / clipboard-pasted PSBTs have no stem, so we
    //     fall back to the documented `scanned-psbt` default.
    // Timestamp guarantees uniqueness within the session with zero
    // filesystem lookups — see _psbtExportTimestamp() for rationale.
    var downloadName = _psbtExportName('signed', '.psbt');

    // ── Strict routing: write ONLY via the mounted Transfer Drive handle.
    // If the user hasn't mounted the drive, surface a loud error instead
    // of silently dumping into a volatile browser sandbox / OPFS. ──
    if (!window.vaultTransferDriveHandle) {
        psbtShowStatus(
            '<strong>&#9888; Transfer Drive Not Mounted.</strong> ' +
            'Return to the Dashboard and click <strong>Mount Transfer Drive</strong> ' +
            'before exporting. Files saved without the mount are lost on reboot.',
            'error'
        );
        return;
    }

    try {
        var fileHandle = await window.vaultTransferDriveHandle.getFileHandle(downloadName, { create: true });
        var writable = await fileHandle.createWritable();
        await writable.write(_psbtSignedBytes);
        await writable.close();
        psbtShowStatus(`Saved to Transfer Drive: <strong>${_psbtEscape(downloadName)}</strong>`, 'success');

        // Auto-refresh The Archive so the file appears immediately
        if (typeof archive_refresh === 'function') {
            try { await archive_refresh(); } catch (e) { /* non-fatal */ }
        }
    } catch (err) {
        psbtShowStatus('Save failed: ' + err.message, 'error');
    }
}


// ---- EXPORT: Copy raw tx hex to clipboard ----

function psbtCopyRawTx() {
    if (!_psbtRawTxHex) return;
    const textarea = document.getElementById('psbt-rawtx-hex');
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(_psbtRawTxHex).then(() => {
                _psbtCopyBtnFlash('psbt-copy-rawtx-btn', 'Copied!');
            }).catch(() => {
                document.execCommand('copy');
                _psbtCopyBtnFlash('psbt-copy-rawtx-btn', 'Copied!');
            });
        } else {
            document.execCommand('copy');
            _psbtCopyBtnFlash('psbt-copy-rawtx-btn', 'Copied!');
        }
    } catch (e) {
        psbtShowStatus('Copy failed — please select and copy manually.', 'error');
    }
}

function _psbtCopyBtnFlash(btnId, msg) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = msg;
    btn.style.opacity = '0.7';
    setTimeout(() => { btn.textContent = orig; btn.style.opacity = '1'; }, 1500);
}


// ---- EXPORT: Save raw tx hex to Transfer Drive ----

async function psbtSaveRawTx() {
    if (!_psbtRawTxHex) {
        psbtShowStatus('No finalized transaction to export.', 'error');
        return;
    }

    // ── Strict routing: require a mounted Transfer Drive. ──
    if (!window.vaultTransferDriveHandle) {
        psbtShowStatus(
            '<strong>&#9888; Transfer Drive Not Mounted.</strong> ' +
            'Return to the Dashboard and click <strong>Mount Transfer Drive</strong> ' +
            'before exporting. Files saved without the mount are lost on reboot.',
            'error'
        );
        return;
    }

    // Task #93: mirror the signed-PSBT dynamic naming logic. Same stem
    // preservation, same timestamp strategy — only the suffix and
    // extension differ. `.txt` is retained (matches the button label
    // "Export Raw Tx (.txt)" and the existing human-readable report
    // body below, which is explanatory text, not raw hex, so `.hex`
    // would be misleading).
    var downloadName = _psbtExportName('rawtx', '.txt');

    // Build a human-readable export file
    const now = new Date();
    const lines = [
        '═══════════════════════════════════════════════════════════════',
        '  SafeKeep Vault — Finalized Raw Transaction',
        '  Generated: ' + now.toISOString(),
        '═══════════════════════════════════════════════════════════════',
        '',
        'HOW TO BROADCAST:',
        '  1. mempool.space → "Broadcast Transaction" → paste the hex below',
        '  2. Bitcoin Core RPC: bitcoin-cli sendrawtransaction "<hex>"',
        '  3. Electrum console: network.broadcast_transaction("<hex>")',
        '  4. Any block explorer with a broadcast/push-tx feature',
        '',
        '─────────────────────────────────────────────────────────────',
        'RAW TRANSACTION HEX:',
        '─────────────────────────────────────────────────────────────',
        '',
        _psbtRawTxHex,
        '',
        '─────────────────────────────────────────────────────────────',
        'Size: ' + (_psbtRawTxHex.length / 2) + ' bytes (' + _psbtRawTxHex.length + ' hex chars)',
        '═══════════════════════════════════════════════════════════════',
        ''
    ].join('\n');

    try {
        var fileHandle = await window.vaultTransferDriveHandle.getFileHandle(downloadName, { create: true });
        var writable = await fileHandle.createWritable();
        await writable.write(lines);
        await writable.close();
        psbtShowStatus(`Saved to Transfer Drive: <strong>${_psbtEscape(downloadName)}</strong>`, 'success');

        if (typeof archive_refresh === 'function') {
            try { await archive_refresh(); } catch (e) { /* non-fatal */ }
        }
    } catch (err) {
        psbtShowStatus('Save failed: ' + err.message, 'error');
    }
}


