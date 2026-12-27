// ============================================================
// THE ARCHIVE — Transfer Drive File Manager
// ============================================================
// Uses the HTML5 File System Access API (window.showDirectoryPicker)
// to give users browser-native directory access without breaking
// the air-gap. No network calls, no Node.js — pure browser API.
//
// Supported file types shown: .7z, .psbt, .txt, .json
// Operations: list, rename, delete

var _archiveDirHandle = null;  // FileSystemDirectoryHandle from showDirectoryPicker
var _archiveFiles = [];        // Array of { name, handle, size, lastModified }

// ---- Unified File System: Global Transfer Drive Handle ----
// When The Archive mounts a directory, it's published here so other tools
// (Codex, Reliquary, Courier) can silently write files to the transfer
// drive without prompting the user with a file picker dialog.
// Read by: codex_save(), rlq_export()
// Written by: archive_mount() (set), archive unmount (cleared)

/**
 * Dashboard-level mount — the primary entry point for connecting the
 * Transfer Drive. Calls archive_mount() internally, then updates the
 * Dashboard's mount banner. Safe to call from the Archive fallback
 * button too.
 */
async function dashMountTransferDrive() {
    await archive_mount();
    // archive_mount() sets window.vaultTransferDriveHandle on success.
    // Sync the status bar light + dashboard button so the user sees
    // the confirmation regardless of which button triggered the mount.
    _dashSyncMountStatus();
}

/**
 * Keep the Command Center status light and the Dashboard mount button
 * in sync with window.vaultTransferDriveHandle.
 * Called after mount and whenever the dashboard becomes visible.
 *
 * Task #153: When transitioning unmounted → mounted, fade #dash-mount-btn-wrap
 * out gracefully before setting display:none, so the dashboard doesn't reflow
 * with a hard snap.
 *
 * Task #159 (collapse refinement): the opacity-only fade left the rest of the
 * dashboard snapping upward at the end of the transition — visually jarring,
 * because the layout shift happened in a single frame after a smooth fade.
 * We now also collapse the box's physical footprint — max-height, vertical
 * margin, and vertical padding — to zero, with overflow:hidden on the wrapper
 * so children don't spill out of the shrinking box.
 *
 * Task #160 (sequencing refinement): firing the fade and the collapse on the
 * same tick felt rushed — the eye had no time to register the dismissal
 * before the layout started reshuffling. The two phases are now sequenced
 * via CSS transition-delay so they run back-to-back rather than in parallel:
 *   Phase 1 (0 – 400ms): opacity fades from 1 → 0.
 *   Phase 2 (400ms – 800ms): max-height, margin, and padding collapse to 0
 *                            while the box is already invisible.
 * The teardown setTimeout is bumped to 800ms to cover the combined window.
 * Display:none stays deferred via the shared _skuiFadeTimers map (so
 * back-to-back mount / unmount / mount cycles cancel a pending fade rather
 * than stranding the element with stuck inline geometry).
 */
function _dashSyncMountStatus() {
    var mounted = !!window.vaultTransferDriveHandle;

    // ---- Command Center status light ----
    var dot   = document.getElementById('status-transfer-dot');
    var label = document.getElementById('status-transfer-label');
    if (dot)   dot.style.background = mounted ? '#22c55e' : '#ef4444';
    if (label) label.textContent    = mounted
        ? 'TRANSFER: MOUNTED'
        : 'TRANSFER: UNMOUNTED';

    // ---- Dashboard mount button (graceful collapse when mounted) ----
    var btnWrap = document.getElementById('dash-mount-btn-wrap');
    if (!btnWrap) return;

    var FADE_KEY      = 'dash-mount-btn-wrap';
    var FADE_PHASE_MS = 400;                              // Phase 1: opacity 1 → 0
    var COLLAPSE_MS   = 400;                              // Phase 2: height/margin/padding → 0
    var TOTAL_MS      = FADE_PHASE_MS + COLLAPSE_MS;      // 800ms — total dismissal window

    // Original inline geometry shipped in the HTML
    // (`<div id="dash-mount-btn-wrap" style="margin: 1rem 0 0; padding: 0.75rem 1.25rem; ...">`).
    // We restore these on the un-mount path so a remount starts from the
    // exact box the markup defines, not from cleared longhands.
    var ORIG_MARGIN  = '1rem 0 0';
    var ORIG_PADDING = '0.75rem 1.25rem';

    // Cancel any pending hide/show timer so the new state wins cleanly.
    if (_skuiFadeTimers && _skuiFadeTimers[FADE_KEY]) {
        clearTimeout(_skuiFadeTimers[FADE_KEY]);
        delete _skuiFadeTimers[FADE_KEY];
    }

    if (mounted) {
        // Already hidden? Skip the fade entirely (idempotent re-call).
        if (btnWrap.style.display === 'none') return;

        // 1. Lock in the current physical footprint as the starting frame
        //    of the height transition. `max-height: auto` is not animatable,
        //    so we measure the rendered height and pin it as a pixel value
        //    before transitioning toward zero.
        var startHeight = btnWrap.offsetHeight;
        btnWrap.style.maxHeight = startHeight + 'px';
        btnWrap.style.overflow  = 'hidden'; // clip children as the box shrinks

        // 2. Force a reflow so the browser commits the starting frame
        //    before we set the transition + target values on the same
        //    tick. Without this read, the two style mutations get
        //    coalesced and the animation is skipped entirely.
        // eslint-disable-next-line no-unused-expressions
        void btnWrap.offsetHeight;

        // 3. Apply *sequenced* transitions. Phase 1 fades opacity 1 → 0 over
        //    400ms; phase 2 collapses max-height/margin/padding to 0 over the
        //    next 400ms (transition-delay = 400ms on the geometry tracks).
        //    The eye registers the dismissal before the layout starts to
        //    reshuffle, which feels less hurried than the parallel version.
        btnWrap.style.transition =
            'opacity 0.4s ease-out, '         +
            'max-height 0.4s ease-out 0.4s, ' +
            'margin 0.4s ease-out 0.4s, '     +
            'padding 0.4s ease-out 0.4s';
        btnWrap.style.opacity       = '0';
        btnWrap.style.maxHeight     = '0px';
        btnWrap.style.marginTop     = '0';
        btnWrap.style.marginBottom  = '0';
        btnWrap.style.paddingTop    = '0';
        btnWrap.style.paddingBottom = '0';
        btnWrap.style.pointerEvents = 'none'; // disable clicks during collapse

        // 4. Sync the DOM removal with the end of phase 2. setTimeout (rather
        //    than transitionend) gives a single deterministic teardown — the
        //    four sequenced transitions would otherwise emit four separate
        //    events at two different timestamps, each of which would have
        //    to be filtered.
        _skuiFadeTimers[FADE_KEY] = setTimeout(function() {
            btnWrap.style.display = 'none';
            // Reset so a future un-mount → mount cycle starts from a clean
            // slate. Setting `style.margin` / `style.padding` writes the
            // shorthand and re-establishes all four longhands at once,
            // overriding the marginTop/paddingTop overrides we set above.
            btnWrap.style.maxHeight     = '';
            btnWrap.style.overflow      = '';
            btnWrap.style.opacity       = '';
            btnWrap.style.transition    = '';
            btnWrap.style.margin        = ORIG_MARGIN;
            btnWrap.style.padding       = ORIG_PADDING;
            btnWrap.style.pointerEvents = '';
            delete _skuiFadeTimers[FADE_KEY];
        }, TOTAL_MS);
    } else {
        // Unmounted: the automatic mount comes first, so the button only
        // appears once that has been tried and failed. Then it snaps back
        // to fully visible immediately. No fade-in — a re-appearing CTA
        // should be assertive, not coy. Restore the original shorthand
        // margin/padding so the box returns to its shipped geometry rather
        // than to cleared (zero) longhands.
        btnWrap.style.display       = _transferAutoMountTried ? '' : 'none';
        btnWrap.style.maxHeight     = '';
        btnWrap.style.overflow      = '';
        btnWrap.style.opacity       = '';
        btnWrap.style.transition    = '';
        btnWrap.style.margin        = ORIG_MARGIN;
        btnWrap.style.padding       = ORIG_PADDING;
        btnWrap.style.pointerEvents = '';
    }
}

/**
 * Prompt-free Transfer Drive bridge (shared/transfer-drive.js).
 *
 * On the boot drive the TRANSFER partition is already mounted by
 * safekeep-boot.sh, and its Transfer Watcher services reads/writes. We
 * obtain a FileSystemDirectoryHandle look-alike from window.SKTransfer so
 * every tool keeps using window.vaultTransferDriveHandle unchanged — but
 * with no folder picker and no "Allow this site to edit files?" prompt.
 *
 * Returns the handle, or null when the bridge is unavailable (web build,
 * watcher not running, partition missing) — callers then fall back to the
 * legacy showDirectoryPicker flow.
 */
var _skxDevBackend = null;
// Demo file: each file the app writes to the Transfer Drive is also
// downloaded, since the drive itself vanishes with the tab.
function _skvDemoDownload(name, blob) {
    try { window.SKTransfer.download(name, blob); } catch (_) {}
    try { if (window.SKVDemo && window.SKVDemo.notice) window.SKVDemo.notice('Saved to the Transfer Drive and to your Downloads folder: ' + name); } catch (_) {}
}
// Demo file: bring files from this computer onto the in-memory Transfer
// Drive (Add files, drag and drop, Choose a backup file). They aren't
// downloaded back. Returns the names added.
async function archive_addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return [];
    if (!window.vaultTransferDriveHandle && typeof _transferAutoMount === 'function') { try { await _transferAutoMount(); } catch (_) {} }
    var h = window.vaultTransferDriveHandle;
    if (!h || !h._backend || typeof h._backend.add !== 'function') { showStatus('Files can be added to the Transfer Drive only in the demo file.', 'error'); return []; }
    var added = [];
    for (var i = 0; i < files.length; i++) {
        var name = String(files[i].name || 'file').replace(/[\/\\\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '') || 'file';
        try { await h._backend.add(name, files[i]); added.push(name); }
        catch (e) { showStatus('\u201c' + files[i].name + '\u201d wasn\u2019t added: ' + e.message, 'error'); }
    }
    if (added.length) {
        try { if (typeof archive_refresh === 'function') await archive_refresh(); } catch (_) {}
        showStatus('Added to the Transfer Drive: ' + added.join(', '), 'success');
    }
    return added;
}
(function _skvDemoTransferUi() {
    function on() {
        if (!_skvDemoActive()) return;
        document.querySelectorAll('.skv-demo-only').forEach(function (el) { el.hidden = false; });
        var target = document.getElementById('state-archive') || document.body;
        target.addEventListener('dragover', function (e) {
            if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
        });
        target.addEventListener('drop', function (e) {
            if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
            e.preventDefault();
            archive_addFiles(e.dataTransfer.files);
        });
    }
    if (document.readyState === 'complete') on();
    else window.addEventListener('load', on);
})();

async function _transferBridgeHandle() {
    var skx = window.SKTransfer;
    if (!skx) return null;
    try {
        if (window.location.protocol === 'file:' && !window.SKV_DEMO) {
            var backend = await skx.daemonBackend();
            return backend ? skx.makeHandle(backend) : null;
        }
        // Localhost dev server with the SafeKeepOS mock: in-memory drive so
        // the prompt-free flow can be exercised without the daemon. In the
        // demo file, every file written to it is also downloaded.
        if (window.SafeKeepOS && window.SafeKeepOS._mockLabel) {
            if (!_skxDevBackend) {
                _skxDevBackend = _skvDemoActive()
                    ? skx.memoryBackend('TRANSFER (in this browser tab)', { onWrite: _skvDemoDownload })
                    : skx.memoryBackend('TRANSFER (dev mock)');
            }
            return skx.makeHandle(_skxDevBackend);
        }
    } catch (e) {
        console.warn('[TRANSFER] bridge unavailable:', e && e.message);
    }
    return null;
}

function _archiveAdoptHandle(handle) {
    _archiveDirHandle = handle;
    window.vaultTransferDriveHandle = handle;
    var um = document.getElementById('archive-unmounted');
    var mt = document.getElementById('archive-mounted');
    var lb = document.getElementById('archive-dir-label');
    if (um) um.style.display = 'none';
    if (mt) mt.style.display = 'block';
    if (lb) lb.textContent = 'TRANSFER:// ' + (handle.label || handle.name || 'unknown');
    _dashSyncMountStatus();
}

/**
 * Silent auto-mount — called whenever the dashboard is shown. No-op if the
 * drive is already mounted. If the bridge is unavailable, the manual
 * "Mount Transfer Drive" button appears as the fallback.
 */
var _transferAutoMountBusy = false;
var _transferAutoMountTried = false;   // shows the manual button if it failed
async function _transferAutoMount() {
    if (window.vaultTransferDriveHandle || _transferAutoMountBusy) return;
    _transferAutoMountBusy = true;
    try {
        var h = await _transferBridgeHandle();
        if (h && !window.vaultTransferDriveHandle) {
            _archiveAdoptHandle(h);
            console.log('[TRANSFER] auto-mounted via Transfer Watcher → ' + (h.label || ''));
        }
    } finally {
        _transferAutoMountBusy = false;
        _transferAutoMountTried = true;
        if (!window.vaultTransferDriveHandle) _dashSyncMountStatus();
    }
}

/**
 * Mount: use the prompt-free bridge when available; otherwise prompt the
 * user to select the Transfer Drive directory (legacy / web build).
 */
async function archive_mount() {
    var bridged = await _transferBridgeHandle();
    if (bridged) {
        _archiveAdoptHandle(bridged);
        try { await archive_refresh(); } catch (_) {}
        return;
    }
    if (_skvDemoActive()) {
        showStatus('The Transfer Drive isn\u2019t ready yet. Try again in a moment.', 'error');
        return;
    }
    if (typeof window.showDirectoryPicker !== 'function') {
        showStatus('File System Access API not supported in this browser. Requires Chromium 86+.', 'error');
        return;
    }

    // Raise the whitelist flag BEFORE the picker call so the Storage
    // Integrity Sentinel recognizes this as a sanctioned mount.
    _storageTransferMountActive = true;
    try {
        _archiveDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });

        // Unified File System: publish handle globally so other tools
        // (Courier, Scribe, Codex, Reliquary) can write to the transfer
        // drive without prompting the user with a file picker dialog.
        window.vaultTransferDriveHandle = _archiveDirHandle;

        // Sync Archive's own chrome
        document.getElementById('archive-unmounted').style.display = 'none';
        document.getElementById('archive-mounted').style.display = 'block';
        document.getElementById('archive-dir-label').textContent =
            'TRANSFER:// ' + (_archiveDirHandle.name || 'unknown');

        // Sync Dashboard mount banner (if visible)
        _dashSyncMountStatus();

        await archive_refresh();
    } catch (err) {
        if (err.name === 'AbortError') {
            // User canceled the picker — not an error
            return;
        }
        showStatus('Failed to mount directory: ' + err.message, 'error');
    } finally {
        // ALWAYS clear the flag, even on cancel or error
        _storageTransferMountActive = false;
    }
}

/**
 * Refresh: re-read the directory contents and render the table.
 */
async function archive_refresh() {
    if (!_archiveDirHandle) return;

    _archiveFiles = [];
    // The Archive reads ONLY the Transfer Drive (mounted via the Dashboard).
    // NO extension filter — the user gets total visibility over every file
    // on the physical exFAT partition. Hidden / dot-files are still skipped
    // (they're OS bookkeeping), but everything else is surfaced regardless
    // of extension. This eliminates the class of bugs where a valid file
    // (e.g. a .psbt with a missing or non-standard extension) is silently
    // hidden from the listing.

    try {
        // Use .entries() — returns [name, handle] pairs.
        // More reliable than .values() across Chromium builds (some
        // embedded/kiosk Chromium versions silently yield nothing from .values()).
        for await (const [entryName, entryHandle] of _archiveDirHandle.entries()) {
            // Only files, skip subdirectories
            if (entryHandle.kind !== 'file') continue;

            // Skip hidden / system files (dot-prefix)
            if (entryName.startsWith('.')) continue;

            // Read file metadata — wrap individually so one bad file
            // doesn't abort the entire listing
            try {
                var file = await entryHandle.getFile();
                _archiveFiles.push({
                    name:         entryName,
                    handle:       entryHandle,
                    size:         file.size,
                    lastModified: file.lastModified
                });
            } catch (fileErr) {
                console.warn('Archive: skipping unreadable file:', entryName, fileErr);
            }
        }

        // Sort newest-first
        _archiveFiles.sort(function(a, b) { return b.lastModified - a.lastModified; });

        // Render — always call even if 0 files (shows empty state)
        archive_renderTable();

    } catch (err) {
        console.error('Archive: directory iteration failed:', err);
        showStatus('Error reading directory: ' + err.message, 'error');
    }
}

/**
 * Render the file table from _archiveFiles.
 */
function archive_renderTable() {
    var tableWrap = document.getElementById('archive-table-wrap');
    var tbody     = document.getElementById('archive-tbody');
    var emptyEl   = document.getElementById('archive-empty');
    var summaryEl = document.getElementById('archive-summary');
    var countEl   = document.getElementById('archive-file-count');

    if (!tableWrap || !tbody) return;   // guard: DOM not ready

    // Always show the table wrapper and summary once we've attempted a read
    tableWrap.style.display = 'block';
    if (summaryEl) summaryEl.style.display = 'block';

    // Clear previous rows
    tbody.innerHTML = '';

    var count = _archiveFiles ? _archiveFiles.length : 0;

    if (count === 0) {
        if (emptyEl) emptyEl.style.display = 'block';
        if (countEl) countEl.textContent = '0 FILES';
        return;
    }

    if (emptyEl) emptyEl.style.display = 'none';
    if (countEl) countEl.textContent = count + ' FILE' + (count !== 1 ? 'S' : '');

    for (var i = 0; i < count; i++) {
        (function(idx) {
            var f  = _archiveFiles[idx];
            var tr = document.createElement('tr');

            // Filename
            var tdName = document.createElement('td');
            tdName.className = 'archive-td-name';
            tdName.textContent = f.name;
            tr.appendChild(tdName);

            // Size
            var tdSize = document.createElement('td');
            tdSize.className = 'archive-td-size';
            tdSize.textContent = archive_formatSize(f.size);
            tr.appendChild(tdSize);

            // Modified
            var tdMod = document.createElement('td');
            tdMod.className = 'archive-td-modified';
            tdMod.textContent = archive_formatDate(f.lastModified);
            tr.appendChild(tdMod);

            // Actions
            var tdAct = document.createElement('td');
            tdAct.className = 'archive-td-actions';

            var transmitBtn = document.createElement('button');
            transmitBtn.textContent = 'TRANSMIT';
            transmitBtn.onclick = function() { archive_transmit(idx); };
            tdAct.appendChild(transmitBtn);

            var renameBtn = document.createElement('button');
            renameBtn.textContent = 'RENAME';
            renameBtn.onclick = function() { archive_startRename(idx); };
            tdAct.appendChild(renameBtn);

            var deleteBtn = document.createElement('button');
            deleteBtn.textContent = 'DELETE';
            deleteBtn.className = 'archive-btn-delete';
            deleteBtn.onclick = function() { archive_delete(idx); };
            tdAct.appendChild(deleteBtn);

            tr.appendChild(tdAct);
            tbody.appendChild(tr);
        })(i);
    }
}

/**
 * Format bytes into human-readable size.
 */
function archive_formatSize(bytes) {
    if (bytes === 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = Math.floor(Math.log(bytes) / Math.log(1024));
    if (i >= units.length) i = units.length - 1;
    var val = bytes / Math.pow(1024, i);
    return val.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

/**
 * Format timestamp to compact date string.
 */
function archive_formatDate(ts) {
    var d = new Date(ts);
    var year = d.getFullYear();
    var month = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    var hours = String(d.getHours()).padStart(2, '0');
    var mins = String(d.getMinutes()).padStart(2, '0');
    return year + '-' + month + '-' + day + ' ' + hours + ':' + mins;
}

/**
 * Inline rename: replace the filename cell with an input field.
 */
function archive_startRename(idx) {
    var f = _archiveFiles[idx];
    if (!f) return;

    var tbody = document.getElementById('archive-tbody');
    var row = tbody.children[idx];
    if (!row) return;

    var tdName = row.children[0];
    var oldName = f.name;

    // Extract name without extension for editing
    var dotPos = oldName.lastIndexOf('.');
    var baseName = dotPos > 0 ? oldName.substring(0, dotPos) : oldName;
    var ext = dotPos > 0 ? oldName.substring(dotPos) : '';

    tdName.innerHTML = '';
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'archive-rename-input';
    input.value = baseName;

    var extLabel = document.createElement('span');
    extLabel.style.cssText = 'font-family: var(--skb-mono); font-size: 0.8125rem; color: var(--skb-text-muted); margin-left: 0.25rem;';
    extLabel.textContent = ext;

    tdName.appendChild(input);
    tdName.appendChild(extLabel);
    input.focus();
    input.select();

    // Replace action buttons with SAVE / CANCEL
    var tdAct = row.children[3];
    tdAct.innerHTML = '';

    var saveBtn = document.createElement('button');
    saveBtn.textContent = 'SAVE';
    saveBtn.style.borderColor = 'var(--skb-primary)';
    saveBtn.style.color = 'var(--skb-primary)';
    saveBtn.onclick = function() { archive_commitRename(idx, input.value.trim() + ext); };
    tdAct.appendChild(saveBtn);

    var cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'CANCEL';
    cancelBtn.onclick = function() { archive_renderTable(); };
    tdAct.appendChild(cancelBtn);

    // Enter = save, Escape = cancel
    input.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            archive_commitRename(idx, input.value.trim() + ext);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            archive_renderTable();
        }
    });
}

/**
 * Commit a rename operation via the File System Access API.
 * Strategy: read old file → write new file → delete old file.
 * (FileSystemFileHandle has no native rename method.)
 */
async function archive_commitRename(idx, newName) {
    var f = _archiveFiles[idx];
    if (!f || !_archiveDirHandle) return;

    if (!newName || newName === f.name) {
        archive_renderTable();
        return;
    }

    // Validate filename (no path separators, no empty)
    if (/[\/\\]/.test(newName) || newName.startsWith('.')) {
        showStatus('Invalid filename.', 'error');
        return;
    }

    try {
        // Prompt-free bridge: one atomic rename request (a single download,
        // so Chromium's "multiple downloads" prompt can never trigger).
        if (_archiveDirHandle.isSafeKeepTransfer && f.handle && typeof f.handle.move === 'function') {
            await f.handle.move(newName);
            showStatus('Renamed: ' + f.name + ' \u2192 ' + newName, 'success');
            await archive_refresh();
            return;
        }
        // Read the original file contents
        var origFile = await f.handle.getFile();
        var contents = await origFile.arrayBuffer();

        // Create the new file
        var newHandle = await _archiveDirHandle.getFileHandle(newName, { create: true });
        var writable = await newHandle.createWritable();
        await writable.write(contents);
        await writable.close();

        // Remove the old file
        await _archiveDirHandle.removeEntry(f.name);

        showStatus('Renamed: ' + f.name + ' → ' + newName, 'success');
        await archive_refresh();
    } catch (err) {
        showStatus('Rename failed: ' + err.message, 'error');
        archive_renderTable();
    }
}

/**
 * Delete a file with confirmation.
 */
async function archive_delete(idx) {
    var f = _archiveFiles[idx];
    if (!f || !_archiveDirHandle) return;

    if (!confirm('Permanently delete "' + f.name + '"?\n\nThis cannot be undone.')) return;

    try {
        await _archiveDirHandle.removeEntry(f.name);
        showStatus('Deleted: ' + f.name, 'success');
        await archive_refresh();
    } catch (err) {
        showStatus('Delete failed: ' + err.message, 'error');
    }
}

/**
 * Bridge handler: route a File Transfer Hub row into the Courier Tool
 * ready to transmit. Reads the File via the File System Access API,
 * navigates to #state-transfer, forces the correct tab/mode, then
 * injects the File into xfr_state so the Courier Tool treats it as
 * a loaded payload — identical to the user picking it from the
 * drive quick-pick inside the Courier Tool itself.
 */
async function archive_transmit(idx) {
    var f = _archiveFiles[idx];
    if (!f) return;

    try {
        // Read the File object up front — if this fails (permission
        // revoked, file removed), fail loudly BEFORE navigating away.
        var file = await f.handle.getFile();
        _xfrOpenWithFile(file, false);
    } catch (err) {
        showStatus('Transmit failed: ' + err.message, 'error');
    }
}

/**
 * Open the Courier Tool on Transmit → File with `file` loaded, and start
 * the loop when `autoStart` is true.
 */
function _xfrOpenWithFile(file, autoStart) {
    // Navigate to the Courier Tool. showState() fires xfr_cleanup()
    // which only stops any in-flight transmit/receive; it does NOT
    // wipe xfr_state.originalFile, so our injection below sticks.
    showState('state-transfer');

    // Force the correct tab + mode. These are idempotent and safe
    // to call even if the Courier is already on transmit+file.
    if (typeof xfr_switchTab === 'function') xfr_switchTab('transmit');
    if (typeof xfr_setMode === 'function') xfr_setMode('file');

    // Inject the payload — mirrors xfr_populateDriveFiles click
    // handler so the Courier Tool is ready to press "START".
    _xfrShowLoadedFile(file);
    if (autoStart) xfr_startTransmit();
}

/**
 * Initialize The Archive when navigated to.
 */
function archive_init() {
    // Prompt-free bridge: mount silently if not yet mounted, then re-init.
    if (!_archiveDirHandle && typeof _transferAutoMount === 'function') {
        _transferAutoMount().then(function () {
            if (_archiveDirHandle) archive_init();
        });
    }
    // If we already have a directory handle, refresh the listing
    if (_archiveDirHandle) {
        document.getElementById('archive-unmounted').style.display = 'none';
        document.getElementById('archive-mounted').style.display = 'block';
        archive_refresh();
    } else {
        // Show the mount prompt
        document.getElementById('archive-unmounted').style.display = 'block';
        document.getElementById('archive-mounted').style.display = 'none';
        document.getElementById('archive-table-wrap').style.display = 'none';
        document.getElementById('archive-summary').style.display = 'none';
    }
}


