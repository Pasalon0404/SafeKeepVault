// ======================================================================
// SafeKeep file picker (skfp_*) — Transfer Drive only
// ======================================================================
// On the flash drive the system's file dialog (GTK) would offer Home,
// Other Locations and every mounted drive, and a web page can't restrict
// it. So whenever SafeKeep runs from its flash drive (file://), or on the
// dev server's in-memory Transfer Drive, EVERY attempt to open a file
// input — a click or input.click() from code — is caught here and shows
// SafeKeep's own list of files on the Transfer Drive instead, filtered by
// that input's `accept` extensions. The chosen file is handed to the input
// (DataTransfer + a "change" event), so each screen's handler is unchanged.
// The demo file uses the same list, for its in-memory Transfer Drive (so a
// file brought in with Add files is offered), plus "From This Computer…".
// Inputs marked data-skfp-native (the demo's Add files and Choose a backup
// file, which bring files in from the computer) keep the browser's picker.
var _skfpOpen = null;   // { resolve } while the picker is showing
var _skfpNative = false; // true while handing one click to the browser's picker

function skfp_inApp() {
    if (_skvDemoActive()) return true;
    return (window.location.protocol === 'file:' && !window.SKV_DEMO) || !!(window.SafeKeepOS && window.SafeKeepOS._mockLabel);
}

/* ".7z,.txt,text/plain" → ['.7z', '.txt'] (MIME types are ignored). */
function _skfpExts(accept) {
    return String(accept || '').split(',').map(function (s) { return s.trim().toLowerCase(); })
        .filter(function (s) { return /^\.[a-z0-9]{1,12}$/.test(s); });
}

function _skfpFmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

/* Files on the Transfer Drive matching `exts`, newest first, or null if
   the drive isn't available. */
async function _skfpList(exts) {
    if (!window.vaultTransferDriveHandle && typeof _transferAutoMount === 'function') {
        try { await _transferAutoMount(); } catch (_) {}
    }
    var h = window.vaultTransferDriveHandle;
    if (!h) return null;
    var out = [];
    for await (var entry of h.values()) {
        if (entry.kind !== 'file' || entry.name.charAt(0) === '.') continue;
        var lower = entry.name.toLowerCase();
        if (exts.length && !exts.some(function (x) { return lower.endsWith(x); })) continue;
        var m = entry._meta || {};
        out.push({ name: entry.name, handle: entry, size: m.size, lastModified: m.lastModified || 0 });
    }
    out.sort(function (a, b) { return (b.lastModified || 0) - (a.lastModified || 0) || a.name.localeCompare(b.name); });
    return out;
}

function skfp_close(file) {
    var ov = document.getElementById('skfp-overlay');
    if (ov) ov.remove();
    document.removeEventListener('keydown', _skfpKey, true);
    var o = _skfpOpen; _skfpOpen = null;
    if (o) o.resolve(file || null);
}

function _skfpKey(e) { if (e.key === 'Escape') { e.preventDefault(); skfp_close(null); } }

/* Show the picker; resolves with a File, or null if cancelled. */
function skfp_open(opts) {
    opts = opts || {};
    if (_skfpOpen) skfp_close(null);
    return new Promise(function (resolve) {
        _skfpOpen = { resolve: resolve };
        var ov = document.createElement('div');
        ov.id = 'skfp-overlay';
        ov.className = 'skfp-overlay';
        ov.setAttribute('role', 'dialog');
        ov.setAttribute('aria-modal', 'true');
        ov.innerHTML =
            '<div class="skfp-dialog">' +
                '<div class="skfp-head"><h3 class="skfp-title"></h3><p class="skfp-sub"></p></div>' +
                '<div class="skfp-list" id="skfp-list"><p class="skfp-empty">Reading the Transfer Drive…</p></div>' +
                '<div class="skfp-foot">' +
                    (opts.native ? '<button type="button" class="skb-btn" id="skfp-native">From This Computer&hellip;</button>' : '') +
                    '<button type="button" class="skb-btn" id="skfp-refresh">Refresh</button>' +
                    '<button type="button" class="skb-btn" id="skfp-cancel">Cancel</button>' +
                '</div>' +
            '</div>';
        ov.querySelector('.skfp-title').textContent = opts.title || 'Choose a file';
        var exts = opts.exts || [];
        ov.querySelector('.skfp-sub').textContent = 'Files on the Transfer Drive' + (exts.length ? ' (' + exts.join(', ') + ')' : '');
        ov.addEventListener('click', function (e) { if (e.target === ov) skfp_close(null); });
        document.body.appendChild(ov);
        document.getElementById('skfp-cancel').onclick = function () { skfp_close(null); };
        document.getElementById('skfp-refresh').onclick = function () { _skfpRender(exts); };
        if (opts.native) document.getElementById('skfp-native').onclick = function () { skfp_close(null); opts.native(); };
        document.addEventListener('keydown', _skfpKey, true);
        _skfpRender(exts);
    });
}

async function _skfpRender(exts) {
    var list = document.getElementById('skfp-list');
    if (!list) return;
    list.innerHTML = '<p class="skfp-empty">Reading the Transfer Drive…</p>';
    var files;
    try { files = await _skfpList(exts); }
    catch (e) { files = null; }
    if (!document.getElementById('skfp-list')) return;   // closed meanwhile
    list.innerHTML = '';
    var p = document.createElement('p');
    p.className = 'skfp-empty';
    if (files === null) {
        p.textContent = 'The Transfer Drive isn’t available. Restart SafeKeep and try again.';
        list.appendChild(p); return;
    }
    if (!files.length) {
        p.textContent = 'No ' + (exts.length ? exts.join(' or ') + ' ' : '') + 'files on the Transfer Drive. ' + (_skvDemoActive()
            ? 'Choose the file with From This Computer, or bring it onto the Transfer Drive with Add files on the Transfer Drive screen, then press Refresh.'
            : 'Copy the file onto the Transfer Drive, or receive it with the Courier, then press Refresh.');
        list.appendChild(p); return;
    }
    files.forEach(function (f, i) {
        // Names come from the drive: built with textContent, never as markup.
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'skfp-item';
        btn.setAttribute('data-skfp-idx', String(i));
        var n = document.createElement('span'); n.className = 'skfp-name'; n.textContent = f.name;
        var m = document.createElement('span'); m.className = 'skfp-meta';
        m.textContent = [f.size != null ? _skfpFmtSize(f.size) : '', f.lastModified ? new Date(f.lastModified).toLocaleString() : ''].filter(Boolean).join(' · ');
        btn.append(n, m);
        btn.onclick = async function () {
            btn.disabled = true;
            try { skfp_close(await f.handle.getFile()); }
            catch (e) { btn.disabled = false; showStatus('“' + _wrecEscape(f.name) + '” couldn’t be read: ' + _wrecEscape(e && e.message ? e.message : String(e)), 'error'); }
        };
        list.appendChild(btn);
    });
}

/* Open the picker for a file input and hand the chosen file to it. */
async function skfp_chooseFor(input) {
    var file = await skfp_open({
        title: input.getAttribute('data-skfp-title') || 'Choose a file', exts: _skfpExts(input.accept),
        // The demo file: the computer's own files too, through the browser's picker.
        native: _skvDemoActive() ? function () { _skfpNative = true; try { input.click(); } finally { _skfpNative = false; } } : null,
    });
    if (!file) return;
    var dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

// Catch every file input before the system dialog opens.
document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'INPUT' || t.type !== 'file' || !skfp_inApp()) return;
    if (_skfpNative || (_skvDemoActive() && t.hasAttribute('data-skfp-native'))) return;
    e.preventDefault();
    e.stopPropagation();
    skfp_chooseFor(t);
}, true);

