// ---- Tool 8: Private Notes (notes_*) ----

// ============================================================
// THE CODEX — Vault Notes (LUKS Sandbox Architecture)
// ============================================================
// Notes are plaintext files stored inside the LUKS-encrypted vault.
// No secondary passwords. Full-disk encryption is the single gate.

var _codexActiveSlug = null; // slug of the note currently in the editor
var _codexHasWork = false;   // Tracks whether The Codex has unsaved content to preserve
var _codexClean = null;      // { title, html } as last opened or saved; null = a new note

/* Does the editor hold changes that aren't saved? */
function _codexUnsaved() {
    var title = document.getElementById('codex-title').value;
    var ed = document.getElementById('codex-editor');
    if (_codexClean) return title !== _codexClean.title || ed.innerHTML !== _codexClean.html;
    return !!(title.trim() || ed.textContent.trim());
}

function _codexOkToDrop() {
    return !_codexUnsaved() || confirm('This note has changes that aren’t saved. Continue without saving them?');
}

/* A note's saved HTML, rebuilt from the formatting the editor can make and
   nothing else: a note can come from someone else's backup, so no scripts,
   event handlers, clickable links (the address stays as text) or outside images. Nodes are made one by one, so
   the note's own markup is never handed to the page. */
var _CODEX_TAGS = ('B I U S STRONG EM STRIKE DEL SUB SUP SMALL MARK P DIV SPAN BR HR UL OL LI H1 H2 H3 H4 H5 H6 ' +
    'BLOCKQUOTE PRE CODE FONT TABLE THEAD TBODY TFOOT TR TD TH').split(' ');
var _CODEX_DROP = ('SCRIPT STYLE TEMPLATE IFRAME FRAME OBJECT EMBED SVG MATH NOSCRIPT HEAD TITLE LINK META BASE ' +
    'AUDIO VIDEO TEXTAREA SELECT').split(' ');
var _CODEX_STYLES = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'text-align', 'font-size',
    'font-family', 'color', 'background-color', 'margin-left', 'padding-left', 'white-space', 'list-style-type'];
function _codexSafe(html) {
    var out = document.createDocumentFragment();
    (function copy(from, to) {
        for (var n = from.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.data)); continue; }
            if (n.nodeType !== 1) continue;
            var tag = n.nodeName.toUpperCase();
            if (_CODEX_DROP.indexOf(tag) >= 0) continue;
            if (tag === 'IMG') {   // a pasted picture, stored in the note itself
                var src = n.getAttribute('src') || '';
                if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+\/=\s]+$/.test(src)) {
                    var img = document.createElement('img');
                    img.setAttribute('src', src);
                    img.style.maxWidth = '100%';
                    to.appendChild(img);
                }
                continue;
            }
            if (_CODEX_TAGS.indexOf(tag) < 0) {   // unknown: keep its text
                copy(n, to);
                var href = tag === 'A' ? (n.getAttribute('href') || '') : '';
                if (/^(https?:|mailto:)/i.test(href) && n.textContent.indexOf(href) < 0) to.appendChild(document.createTextNode(' (' + href + ')'));
                continue;
            }
            var el = document.createElement(tag);
            if (n.style) _CODEX_STYLES.forEach(function (p) {
                var v = n.style.getPropertyValue(p);
                if (v && !/[(\\]/.test(v.replace(/^(rgb|hsl)a?\([\d.,%\s/]+\)$/, ''))) el.style.setProperty(p, v);
            });
            ['colspan', 'rowspan', 'size', 'color', 'align', 'start'].forEach(function (a) {
                var v = n.getAttribute(a);
                if (v && /^[#\w]{1,20}$/.test(v)) el.setAttribute(a, v);
            });
            copy(n, el);
            to.appendChild(el);
        }
    })(new DOMParser().parseFromString(String(html || ''), 'text/html').body, out);
    return out;
}

/**
 * Execute a formatting command from the toolbar.
 * Uses onmousedown (not onclick) + preventDefault to keep
 * the editor focused and the user's text selection intact.
 */
function codex_fmt(evt, command) {
    evt.preventDefault(); // don't steal focus from contenteditable
    document.execCommand(command, false, null);
    // Immediately refresh toolbar state after applying format
    _codexUpdateToolbar();
}

/**
 * PASTE — read clipboard text and insert at the user's current
 * cursor position inside the contenteditable editor. Uses the
 * async Clipboard API with graceful fallback.
 */
function codex_paste(evt) {
    evt.preventDefault();
    var editor = document.getElementById('codex-editor');
    if (!editor) return;
    editor.focus();

    function _pasteShowFallback() {
        var btn = document.getElementById('codex-paste-btn');
        if (btn) {
            btn.textContent = 'Use Ctrl+V / Cmd+V';
            btn.style.color = 'var(--skb-primary)';
            setTimeout(function() {
                btn.textContent = 'PASTE';
                btn.style.color = '';
            }, 3000);
        }
    }

    try {
        navigator.clipboard.readText().then(function(text) {
            if (!text) return;
            // Insert at current cursor position using execCommand
            // which respects the Selection/Range in contenteditable
            document.execCommand('insertText', false, text);
        }).catch(_pasteShowFallback);
    } catch (e) {
        _pasteShowFallback();
    }
}

/**
 * COPY — grab the currently highlighted text from the editor
 * and write it to the clipboard. Brief visual confirmation.
 */
function codex_copy(evt) {
    evt.preventDefault();
    var editor = document.getElementById('codex-editor');
    if (!editor) return;

    var sel = window.getSelection();
    var selectedText = sel && sel.rangeCount > 0 ? sel.toString() : '';

    if (!selectedText) {
        showStatus('No text selected. Highlight text in the editor first.', 'error');
        return;
    }

    try {
        navigator.clipboard.writeText(selectedText).then(function() {
            // Visual confirmation: swap button text for 1 second
            var btn = document.getElementById('codex-copy-btn');
            if (btn) {
                var orig = btn.textContent;
                btn.textContent = 'Copied!';
                setTimeout(function() { btn.textContent = orig; }, 1000);
            }
        }).catch(function() {
            showStatus('Clipboard write denied by browser.', 'error');
        });
    } catch (e) {
        showStatus('Clipboard API unavailable in this environment.', 'error');
    }
}

/**
 * Query the current formatting state at the caret position and
 * toggle .active on the matching toolbar buttons. This gives
 * Word-processor-style feedback — buttons stay lit while the
 * cursor is inside formatted text.
 */
function _codexUpdateToolbar() {
    var toolbar = document.getElementById('codex-toolbar');
    if (!toolbar) return;
    var btns = toolbar.querySelectorAll('button[data-cmd]');
    for (var i = 0; i < btns.length; i++) {
        var cmd = btns[i].getAttribute('data-cmd');
        try {
            var active = document.queryCommandState(cmd);
            if (active) {
                btns[i].classList.add('active');
            } else {
                btns[i].classList.remove('active');
            }
        } catch (e) {
            btns[i].classList.remove('active');
        }
    }
}

// Wire toolbar state updates to caret movement in the editor.
// Uses selectionchange (fires on every caret move) plus keyup/mouseup
// as belt-and-suspenders for browsers with spotty selectionchange support.
(function() {
    var editor = document.getElementById('codex-editor');
    if (editor) {
        editor.addEventListener('keyup', _codexUpdateToolbar);
        editor.addEventListener('mouseup', _codexUpdateToolbar);
    }
    document.addEventListener('selectionchange', function() {
        // Only update if selection is inside the codex editor
        var sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            var node = sel.anchorNode;
            var ed = document.getElementById('codex-editor');
            if (ed && ed.contains(node)) {
                _codexUpdateToolbar();
            }
        }
    });
})();

/**
 * Initialize The Codex when it opens.
 * Checks amnesia mode, refreshes the archive list.
 */
// ============================================================
// DOCUMENTS TAB (DOCUMENTS_DESIGN.md)
// ============================================================
// Files imported from the Transfer Drive and kept in the vault's
// documents/ folder. Saving, renaming and deleting go through
// SafeKeepOS (shared/boot.js) and safekeep-documents.py on the OS side.
// Previews open in the sealed viewer (shared/document-viewer.js): an
// opaque-origin sandboxed frame that can't read the vault or this page.
// Names from documents are only ever set with textContent.
var _docsTab = 'notes';
var _docsViewer = null;
var _docsBusy = false;

function _docsEl(tag, style, text) {
    var e = document.createElement(tag);
    if (style) e.style.cssText = style;
    if (text != null) e.textContent = text;
    return e;
}

function _docsSize(n) {
    if (!(n >= 0)) return '';
    if (n < 1024) return n + ' bytes';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1024 * 1048576) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(1) + ' GB';
}

function _docsDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Why Documents can't be used right now, or '' when it can. */
function _docsUnavailableReason() {
    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
    var idLabel = ((document.getElementById('dash-identity-label') || {}).textContent || '').toLowerCase();
    if (amnesia || idLabel.indexOf('temporary') >= 0) {
        return 'Documents are kept in the encrypted vault, so they aren\'t available in a Temporary Session.';
    }
    if (!window.SafeKeepOS || !window.SafeKeepOS.listDocuments || !window.SKDocViewer) return 'Documents aren\'t available in this build.';
    return '';
}

function docs_showStatus(text, type) {
    var el = document.getElementById('docs-status');
    if (!el) return;
    if (!text) { el.style.display = 'none'; el.textContent = ''; return; }
    var colors = { success: 'var(--skb-success, #22c55e)', error: 'var(--skb-danger, #ff3c3c)', info: 'var(--skb-text-muted)' };
    el.style.cssText = 'display: block; padding: 0.6rem 0.8rem; border-radius: var(--skb-radius-sm); font-size: 0.8rem; border: 1px solid ' +
        (colors[type] || colors.info) + '; color: ' + (colors[type] || colors.info) + ';';
    el.textContent = '';
    // Callers pass plain text only (names included), so no markup is parsed.
    el.textContent = text;
}

function docs_switchTab(tab) {
    _docsTab = tab === 'documents' ? 'documents' : 'notes';
    var notesBtn = document.getElementById('codex-tab-btn-notes');
    var docsBtn = document.getElementById('codex-tab-btn-documents');
    if (notesBtn) notesBtn.classList.toggle('active', _docsTab === 'notes');
    if (docsBtn) docsBtn.classList.toggle('active', _docsTab === 'documents');
    document.getElementById('codex-tab-notes').style.display = _docsTab === 'notes' ? 'block' : 'none';
    document.getElementById('codex-tab-documents').style.display = _docsTab === 'documents' ? 'block' : 'none';
    if (_docsTab === 'documents') docs_onPageOpen();
    else docs_closeViewer();
}

/** Called when Private Notes opens, and when the Documents tab is chosen. */
function docs_onPageOpen() {
    var reason = _docsUnavailableReason();
    var un = document.getElementById('docs-unavailable');
    var main = document.getElementById('docs-main');
    if (!un || !main) return;
    un.textContent = reason;
    un.style.display = reason ? 'block' : 'none';
    main.style.display = reason ? 'none' : 'flex';
    if (!reason && _docsTab === 'documents') docs_refresh();
    if (reason) docs_closeViewer();
}

async function docs_refresh() {
    var listEl = document.getElementById('docs-list');
    if (!listEl || _docsUnavailableReason()) return;
    var res = await window.SafeKeepOS.listDocuments();
    var used = 0;
    (res.documents || []).forEach(function (d) { used += d.size || 0; });
    var fill = document.getElementById('docs-space-fill');
    var txt = document.getElementById('docs-space-text');
    if (res.ok && res.total > 0) {
        var pct = Math.min(100, Math.round(((res.total - res.free) / res.total) * 100));
        if (fill) { fill.style.width = pct + '%'; fill.style.background = pct >= 90 ? 'var(--skb-danger, #ff3c3c)' : 'var(--skb-primary)'; }
        if (txt) txt.textContent = 'Documents use ' + _docsSize(used) + '. The vault has ' + _docsSize(res.free) + ' free of ' + _docsSize(res.total) + '.';
    } else if (txt) {
        txt.textContent = res.error || '';
    }
    listEl.textContent = '';
    if (!res.ok) {
        listEl.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-danger, #ff3c3c); padding: 1rem 0; text-align: center;', res.error));
        return;
    }
    if (!res.documents.length) {
        listEl.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-text-dim); padding: 1rem 0; text-align: center;', 'No documents yet'));
        return;
    }
    var V = window.SKDocViewer;
    res.documents.forEach(function (d) {
        var row = _docsEl('div', 'display: flex; align-items: center; gap: 0.75rem; padding: 0.55rem 0; border-bottom: 1px solid var(--skb-border); flex-wrap: wrap;');
        row.setAttribute('data-doc-id', d.id);
        var info = _docsEl('div', 'flex: 1 1 16rem; min-width: 0;');
        info.appendChild(_docsEl('div', 'font-size: 0.85rem; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', d.name));
        info.appendChild(_docsEl('div', 'font-size: 0.75rem; color: var(--skb-text-muted);',
            V.kindLabel(d.kind) + ' · ' + _docsSize(d.size) + (d.added ? ' · added ' + _docsDate(d.added) : '')));
        row.appendChild(info);
        var btns = _docsEl('div', 'display: flex; gap: 0.4rem; flex-wrap: wrap;');
        function btn(label, fn, danger) {
            var b = _docsEl('button', 'padding: 0.3rem 0.7rem; font-size: 0.78rem;' + (danger ? ' color: var(--skb-danger, #ff3c3c); border-color: var(--skb-danger, #ff3c3c);' : ''), label);
            b.type = 'button'; b.className = 'skb-btn'; b.onclick = fn;
            btns.appendChild(b);
            return b;
        }
        if (V.VIEWABLE.indexOf(d.kind) >= 0) btn('Open', function () { docs_open(d.id, d.name); });
        btn('Rename', function () { docs_startRename(row, d); });
        btn('Export', function () { docs_confirmExport(row, d); });
        btn('Delete', function () { docs_confirmDelete(row, d); }, true);
        row.appendChild(btns);
        listEl.appendChild(row);
    });
}

// ---- Import from the Transfer Drive ----

async function _docsTransferHandle() {
    if (!window.vaultTransferDriveHandle && typeof _transferAutoMount === 'function') {
        try { await _transferAutoMount(); } catch (e) { /* shown below */ }
    }
    return window.vaultTransferDriveHandle || null;
}

async function docs_openImport() {
    if (_docsUnavailableReason()) return;
    docs_showStatus('');
    var panel = document.getElementById('docs-import-panel');
    var list = document.getElementById('docs-import-list');
    panel.style.display = 'block';
    list.textContent = '';
    list.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-text-muted); padding: 0.5rem 0;', 'Reading the Transfer Drive…'));
    var drive = await _docsTransferHandle();
    list.textContent = '';
    if (!drive) {
        list.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-danger, #ff3c3c); padding: 0.5rem 0;',
            'The Transfer Drive isn\'t available. Return to the Dashboard and mount it, then try again.'));
        return;
    }
    var files = [];
    try {
        for await (var fh of drive.values()) {
            if (fh.kind === 'file' && fh.name.charAt(0) !== '.') files.push({ name: fh.name, size: (fh._meta && fh._meta.size) || 0 });
        }
    } catch (e) {
        list.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-danger, #ff3c3c); padding: 0.5rem 0;', 'The Transfer Drive couldn\'t be read: ' + (e && e.message || e)));
        return;
    }
    files.sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (!files.length) {
        list.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-text-muted); padding: 0.5rem 0;',
            'The Transfer Drive has no files. Copy a file onto it from your computer, then try again.'));
        return;
    }
    files.forEach(function (f) {
        var row = _docsEl('div', 'display: flex; align-items: center; gap: 0.75rem; padding: 0.45rem 0; border-bottom: 1px solid var(--skb-border);');
        var nm = _docsEl('div', 'flex: 1; min-width: 0; font-size: 0.82rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', f.name);
        var sz = _docsEl('div', 'font-size: 0.75rem; color: var(--skb-text-muted); flex: 0 0 auto;', _docsSize(f.size));
        var b = _docsEl('button', 'padding: 0.3rem 0.8rem; font-size: 0.78rem; flex: 0 0 auto;', 'Import');
        b.type = 'button'; b.className = 'skb-btn';
        if (f.size > window.SafeKeepOS.DOC_MAX_BYTES) { b.disabled = true; b.textContent = 'Over 100 MB'; }
        b.onclick = function () { docs_import(f.name); };
        row.appendChild(nm); row.appendChild(sz); row.appendChild(b);
        list.appendChild(row);
    });
}

function docs_closeImport() {
    var panel = document.getElementById('docs-import-panel');
    if (panel) panel.style.display = 'none';
}

async function docs_import(name) {
    if (_docsBusy) return;
    _docsBusy = true;
    var removeAfter = !!(document.getElementById('docs-remove-after') || {}).checked;
    try {
        var drive = await _docsTransferHandle();
        if (!drive) { docs_showStatus('The Transfer Drive isn\'t available.', 'error'); return; }
        docs_showStatus('Reading "' + name + '" from the Transfer Drive…', 'info');
        var file = await (await drive.getFileHandle(name)).getFile();
        if (file.size > window.SafeKeepOS.DOC_MAX_BYTES) { docs_showStatus('"' + name + '" is larger than 100 MB, the most a document can be.', 'error'); return; }
        var bytes = new Uint8Array(await file.arrayBuffer());
        docs_showStatus('Saving "' + name + '" into the vault…' + (bytes.length > 10485760 ? ' A large file can take a minute.' : ''), 'info');
        var res = await window.SafeKeepOS.saveDocument(name, bytes);
        if (!res.saved) { docs_showStatus('"' + name + '" wasn\'t saved: ' + res.error, 'error'); await docs_refresh(); return; }
        docs_closeImport();
        var msg = '"' + name + '" is saved in the vault.';
        if (removeAfter) {
            try {
                await drive.removeEntry(name);
                msg += ' It was removed from the Transfer Drive.';
            } catch (e) {
                msg += ' It couldn\'t be removed from the Transfer Drive, so delete it there yourself.';
            }
        } else {
            msg += ' A copy is still on the Transfer Drive, which isn\'t encrypted.';
        }
        docs_showStatus(msg, 'success');
        await docs_refresh();
    } catch (e) {
        docs_showStatus('"' + name + '" couldn\'t be imported: ' + (e && e.message || e), 'error');
    } finally {
        _docsBusy = false;
    }
}

// ---- Viewing ----

function _docsTheme() {
    var cs = getComputedStyle(document.documentElement);
    var v = function (n, d) { var x = cs.getPropertyValue(n).trim(); return x || d; };
    return { bg: v('--skb-bg', '#0a0a0b'), fg: v('--skb-text', '#e5e5e5'), muted: v('--skb-text-muted', '#9a9a9a'),
             border: v('--skb-border', '#2a2a2a'), accent: v('--skb-primary', '#f7931a') };
}

async function docs_open(id, name) {
    docs_closeViewer();
    docs_showStatus('');
    var panel = document.getElementById('docs-viewer');
    var frameBox = document.getElementById('docs-viewer-frame');
    var stat = document.getElementById('docs-viewer-status');
    document.getElementById('docs-viewer-name').textContent = name;
    stat.textContent = 'Reading it from the vault…';
    panel.style.display = 'block';
    var res = await window.SafeKeepOS.readDocument(id);
    if (!res.ok) { stat.textContent = res.error; return; }
    var V = window.SKDocViewer;
    _docsViewer = V.openViewer(frameBox, {
        name: name, bytes: res.bytes, lib: V.pdfjs.lib, worker: V.pdfjs.worker, theme: _docsTheme(),
        onStatus: function (s) { stat.textContent = s.text; },
    });
    stat.textContent = 'Opening…';
    try { panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* cosmetic */ }
}

function docs_closeViewer() {
    if (_docsViewer) { try { _docsViewer.destroy(); } catch (e) { /* gone */ } _docsViewer = null; }
    var panel = document.getElementById('docs-viewer');
    if (panel) panel.style.display = 'none';
    var box = document.getElementById('docs-viewer-frame');
    if (box) box.textContent = '';
}

// ---- Rename, export, delete (each confirmed inline, in the row) ----

function _docsInlinePanel(row, build) {
    var old = row.querySelector('.docs-inline');
    if (old) old.remove();
    var p = _docsEl('div', 'flex: 1 1 100%; padding: 0.5rem 0 0.2rem;');
    p.className = 'docs-inline';
    build(p, function () { p.remove(); });
    row.appendChild(p);
    return p;
}

function docs_startRename(row, d) {
    _docsInlinePanel(row, function (p, close) {
        var wrap = _docsEl('div', 'display: flex; gap: 0.5rem; align-items: center;');
        var input = _docsEl('input', 'flex: 1; min-width: 0; padding: 0.4rem 0.6rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm); color: var(--skb-text); font-size: 0.82rem;');
        input.type = 'text'; input.value = d.name; input.maxLength = 200; input.setAttribute('aria-label', 'New name');
        var save = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem;', 'Save name'); save.type = 'button'; save.className = 'skb-btn';
        var cancel = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem;', 'Cancel'); cancel.type = 'button'; cancel.className = 'skb-btn';
        cancel.onclick = close;
        save.onclick = async function () {
            save.disabled = true; save.textContent = 'Saving…';
            var r = await window.SafeKeepOS.renameDocument(d.id, input.value);
            if (!r.ok) { save.disabled = false; save.textContent = 'Save name'; docs_showStatus('The name wasn\'t changed: ' + r.error, 'error'); return; }
            docs_showStatus('Renamed to "' + input.value.trim() + '".', 'success');
            await docs_refresh();
        };
        input.onkeydown = function (e) { if (e.key === 'Enter') save.onclick(); if (e.key === 'Escape') close(); };
        wrap.appendChild(input); wrap.appendChild(save); wrap.appendChild(cancel);
        p.appendChild(wrap);
        setTimeout(function () { input.focus(); input.select(); }, 0);
    });
}

function _docsExportName(name, taken) {
    if (taken.indexOf(name) < 0) return name;
    var dot = name.lastIndexOf('.');
    var stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    for (var i = 2; i < 1000; i++) {
        var n = stem + ' (' + i + ')' + ext;
        if (taken.indexOf(n) < 0) return n;
    }
    return stem + ' (' + Date.now() + ')' + ext;
}

function docs_confirmExport(row, d) {
    _docsInlinePanel(row, function (p, close) {
        p.appendChild(_docsEl('div', 'font-size: 0.8rem; color: var(--skb-warning, #f59e0b); margin-bottom: 0.5rem;',
            'The copy on the Transfer Drive won\'t be encrypted: anyone with the flash drive can read it there. Delete it from the Transfer Drive once you\'ve copied it where you need it.'));
        var go = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem;', 'Export to Transfer Drive'); go.type = 'button'; go.className = 'skb-btn';
        var cancel = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem; margin-left: 0.5rem;', 'Cancel'); cancel.type = 'button'; cancel.className = 'skb-btn';
        cancel.onclick = close;
        go.onclick = async function () {
            go.disabled = true; go.textContent = 'Exporting…';
            try {
                var drive = await _docsTransferHandle();
                if (!drive) throw new Error('the Transfer Drive isn\'t available');
                var res = await window.SafeKeepOS.readDocument(d.id);
                if (!res.ok) throw new Error(res.error);
                var taken = [];
                for await (var k of drive.keys()) taken.push(k);
                var out = _docsExportName(d.name.replace(/[\/\\]/g, '_').replace(/^\.+/, ''), taken);
                var fh = await drive.getFileHandle(out, { create: true });
                var w = await fh.createWritable();
                await w.write(res.bytes);
                await w.close();
                close();
                docs_showStatus('Exported to the Transfer Drive as "' + out + '". Remember to delete it there when you\'re done.', 'success');
            } catch (e) {
                go.disabled = false; go.textContent = 'Export to Transfer Drive';
                docs_showStatus('"' + d.name + '" couldn\'t be exported: ' + (e && e.message || e), 'error');
            }
        };
        p.appendChild(go); p.appendChild(cancel);
    });
}

function docs_confirmDelete(row, d) {
    _docsInlinePanel(row, function (p, close) {
        p.appendChild(_docsEl('div', 'font-size: 0.8rem; margin-bottom: 0.5rem;',
            'Delete "' + d.name + '" from the vault? This can\'t be undone, except from an Encrypted Backup that includes Documents.'));
        var go = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem; color: var(--skb-danger, #ff3c3c); border-color: var(--skb-danger, #ff3c3c);', 'Delete it');
        go.type = 'button'; go.className = 'skb-btn';
        var cancel = _docsEl('button', 'padding: 0.35rem 0.8rem; font-size: 0.78rem; margin-left: 0.5rem;', 'Cancel'); cancel.type = 'button'; cancel.className = 'skb-btn';
        cancel.onclick = close;
        go.onclick = async function () {
            go.disabled = true; go.textContent = 'Deleting…';
            if (_docsViewer && document.getElementById('docs-viewer-name').textContent === d.name) docs_closeViewer();
            var r = await window.SafeKeepOS.deleteDocument(d.id);
            if (!r.ok) { go.disabled = false; go.textContent = 'Delete it'; docs_showStatus('"' + d.name + '" wasn\'t deleted: ' + r.error, 'error'); return; }
            docs_showStatus('"' + d.name + '" was deleted from the vault.', 'success');
            await docs_refresh();
        };
        p.appendChild(go); p.appendChild(cancel);
    });
}

async function codex_init() {
    docs_onPageOpen();
    // Amnesia Mode check
    var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
    var banner = document.getElementById('codex-amnesia-banner');
    var saveBtn = document.getElementById('codex-save-btn');
    var deleteBtn = document.getElementById('codex-delete-btn');

    // ── Storage Firewall reconciliation (covers OTHER gated elements) ──
    // _updateVolatileFirewall handles #rlq-export-btn and any future
    // firewall-gated buttons; we run it first so those stay in sync.
    // The codex-save-btn visibility, however, is computed authoritatively
    // BELOW so the sequence is: firewall does its (possibly stale) pass →
    // we overwrite the codex button with the truth. Whatever the firewall
    // thought, the authoritative cleanup wins.
    try { if (typeof _updateVolatileFirewall === 'function') _updateVolatileFirewall(); } catch (_) {}

    // ── AUTHORITATIVE save-button visibility (sandbox against state-bleed) ──
    // We DELIBERATELY do not trust `_vaultVolatile` here. A state-bleed
    // bug (task #193) caused that flag to drift true after specific
    // cross-tool action sequences (e.g. BIP-85 generate + clipboard copy
    // → return to Codex), even though the master vault was fully
    // unlocked. Trusting _vaultVolatile alone meant codex_init would
    // hide the save button on re-entry.
    //
    // Authoritative truth comes from two source-of-truth signals that
    // CANNOT drift through cross-tool side effects:
    //
    //   (1) isAmnesiaMode() — boot.html in RAM-only mode (no encrypted
    //       vault, save inherently impossible). This is set by URL hash
    //       fragment / sessionStorage and only flipped by lock-vault /
    //       hot-swap paths, not by any tool execution.
    //
    //   (2) Dashboard identity label — every canonical seed-load entry
    //       point updates this DOM string ("Master Seed Active",
    //       "Passphrase Wallet Active", "Temporary Seed Active",
    //       "No Seed Loaded"). The substring "temporary" is the
    //       fingerprint of a temp-seed session. Reading from the live
    //       DOM means a stray module setting `_vaultVolatile = true`
    //       can't fool us.
    //
    // shouldHideSaveBtn is true ONLY when one of those authoritative
    // signals says we're not in a master-vault session. The result is
    // applied WITH HIGHER PRIORITY than whatever _updateVolatileFirewall
    // just did, since this code runs after.
    var idLabel = (document.getElementById('dash-identity-label') || {}).textContent || '';
    var inTemporaryMode = idLabel.toLowerCase().indexOf('temporary') >= 0;
    // In a volatile session (amnesia or temporary-seed) there is no encrypted
    // vault to write into, so saving is unavailable. We used to HIDE the Save
    // button entirely in this state — but a vanishing control looks broken and
    // confused users into thinking the feature was lost. Instead we keep the
    // button VISIBLE but disabled, with a self-explanatory label, so it's clear
    // *why* saving is off. This does not weaken the storage firewall: the button
    // is disabled here and codex_save() independently refuses to write in a
    // volatile session.
    var saveUnavailable = amnesia || inTemporaryMode;

    if (saveBtn) {
        // The Save button is no longer firewall-hidden — strip any stale
        // hiding mechanism left by an earlier _updateVolatileFirewall pass or a
        // contaminated _vaultVolatile flag (task #193), so it's always visible.
        saveBtn.removeAttribute('data-volatile-hidden');
        if (saveBtn.style.display === 'none')      saveBtn.style.display = '';
        if (saveBtn.style.visibility === 'hidden') saveBtn.style.visibility = '';

        if (saveUnavailable) {
            saveBtn.disabled = true;
            saveBtn.style.opacity = '0.5';
            saveBtn.style.cursor = 'not-allowed';
            saveBtn.textContent = 'Save unavailable (Temporary Session)';
            saveBtn.title = 'This is a temporary, RAM-only session — there is no encrypted vault to save into. Load your master seed to enable saving.';
        } else {
            saveBtn.disabled = false;
            saveBtn.style.opacity = '';
            saveBtn.style.cursor = '';
            saveBtn.textContent = 'Save to Vault';
            saveBtn.title = '';
        }
    }

    if (banner) banner.style.display = amnesia ? 'block' : 'none';

    // Refresh archive list (always — notes may have changed on disk)
    await codex_refreshArchive();

    // If the editor has content the user was working on, preserve it
    if (_codexHasWork || _codexUnsaved()) {
        // Re-check: if both title and editor are truly empty, allow fresh start
        var titleVal = document.getElementById('codex-title').value.trim();
        var editorContent = document.getElementById('codex-editor').innerHTML.trim();
        if (titleVal || (editorContent && editorContent !== '<br>')) return;
    }

    // Clear editor for a fresh start
    codex_new(true);
}

/**
 * Refresh the archive sidebar from SafeKeepOS.listNotes().
 */
async function codex_refreshArchive() {
    var container = document.getElementById('codex-archive-list');
    if (!container) return;

    var os = window.SafeKeepOS;
    if (!os || !os.listNotes) {
        container.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-text-dim); padding: 1rem 0; text-align: center;">OS bridge unavailable</div>';
        return;
    }

    var notes = await os.listNotes();
    if (!notes || notes.length === 0) {
        container.innerHTML = '<div style="font-size: 0.8rem; color: var(--skb-text-dim); padding: 1rem 0; text-align: center;">No saved notes</div>';
        return;
    }

    var html = '';
    for (var i = 0; i < notes.length; i++) {
        var n = notes[i];
        var isActive = n.slug === _codexActiveSlug;
        html += '<button type="button" onclick="codex_open(' + _svEsc(JSON.stringify(n.slug)) + ')" ' +
            'style="display: block; width: 100%; text-align: left; padding: 0.5rem 0.6rem; margin-bottom: 0.25rem; ' +
            'background: ' + (isActive ? 'var(--skb-bg-input)' : 'transparent') + '; ' +
            'border: 1px solid ' + (isActive ? 'var(--skb-primary)' : 'var(--skb-border)') + '; ' +
            'border-radius: var(--skb-radius-sm); cursor: pointer; color: var(--skb-text); font-size: 0.82rem; font-weight: ' + (isActive ? '600' : '400') + ';">' +
            _codexEscape(n.title) +
            '<div style="font-size: 0.7rem; color: var(--skb-text-dim); margin-top: 0.15rem;">' +
            (n.updatedAt ? new Date(n.updatedAt).toLocaleDateString() : '') + '</div>' +
            '</button>';
    }
    container.innerHTML = html;
}

/**
 * HTML-escape helper for note titles.
 */
function _codexEscape(str) {
    var d = document.createElement('div');
    d.textContent = str || '';
    return d.innerHTML;
}

/**
 * Open a note from the archive into the editor.
 */
async function codex_open(slug) {
    var os = window.SafeKeepOS;
    if (!os || !os.loadNote) return;
    if (_codexBusy()) return;
    if (!_codexOkToDrop()) return;

    var result = await os.loadNote(slug);
    if (result.readFailed) {
        showStatus('“' + _codexEscape(result.title) + '” couldn’t be read from the vault, so it wasn’t opened. The note hasn’t been changed. Try again; if it keeps happening, restart SafeKeep.', 'error');
        return;
    }
    if (!result.found) {
        showStatus('Note not found: ' + slug, 'error');
        return;
    }

    _codexActiveSlug = slug;
    _codexHasWork = true;
    document.getElementById('codex-title').value = result.title;
    var ed = document.getElementById('codex-editor');
    ed.replaceChildren(_codexSafe(result.content));
    _codexClean = { title: document.getElementById('codex-title').value, html: ed.innerHTML };

    // Show delete button for existing notes
    var deleteBtn = document.getElementById('codex-delete-btn');
    if (deleteBtn) {
        var amnesia = typeof isAmnesiaMode === 'function' && isAmnesiaMode();
        deleteBtn.style.display = amnesia ? 'none' : 'inline-block';
    }

    await codex_refreshArchive();
}

/**
 * Save the current editor contents to the vault.
 */
var _codexSaveLock = false;  // async promise lock
var _codexWork = 0;          // goes up when the editor is emptied or shows another note

/* A save takes a few seconds: don't change what's in the editor meanwhile. */
function _codexBusy() {
    if (_codexSaveLock) showStatus('The note is still being saved. Try again in a moment.', 'info');
    return _codexSaveLock;
}

async function codex_save() {
    // ── Hard volatile-session guard (defense in depth) ──
    // The button is disabled+relabeled in amnesia/temporary mode by codex_init,
    // but never trust the UI alone for a disk-write decision. Refuse to save in
    // any volatile session BEFORE touching the lock or button state.
    var _vSaveLabel = (document.getElementById('dash-identity-label') || {}).textContent || '';
    var _vSaveVolatile = (typeof isAmnesiaMode === 'function' && isAmnesiaMode())
                         || _vSaveLabel.toLowerCase().indexOf('temporary') >= 0;
    if (_vSaveVolatile) {
        showStatus('Temporary Session active: notes cannot be saved to disk.', 'error');
        return;
    }

    // Promise lock: prevent any re-entry until the entire save resolves
    if (_codexSaveLock) return;
    _codexSaveLock = true;

    // Visual feedback: disable button and show saving state
    var saveBtn = document.getElementById('codex-save-btn');
    var origText = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) {
        saveBtn.textContent = 'Saving...';
        saveBtn.disabled = true;
        saveBtn.style.opacity = '0.6';
    }

    try {
        // Block in amnesia mode
        if (typeof isAmnesiaMode === 'function' && isAmnesiaMode()) {
            showStatus('Temporary Session active: notes cannot be saved to disk.', 'error');
            return;
        }

        var rawTitle = document.getElementById('codex-title').value;
        var title = rawTitle.trim();
        var content = document.getElementById('codex-editor').innerHTML;

        if (!title) {
            showStatus('A title is required to save.', 'error');
            document.getElementById('codex-title').focus();
            return;
        }

        var os = window.SafeKeepOS;
        if (!os || !os.saveNote) {
            showStatus('OS bridge unavailable — cannot save.', 'error');
            return;
        }

        if (!(await _okToReplaceSaved('note', title, _codexActiveSlug))) {
            showStatus('Not saved. Change the title to keep both.', 'info');
            document.getElementById('codex-title').focus();
            return;
        }

        var oldSlug = _codexActiveSlug;
        var renameFrom = oldSlug && _codexClean && _codexClean.title.trim() !== title
            && _askRename('note', _codexClean.title.trim(), title) ? oldSlug : null;

        var work = _codexWork;
        var result = await os.saveNote(title, content);
        if (result.saved) {
            if (work === _codexWork) {
                _codexActiveSlug = result.slug;
                _codexClean = { title: rawTitle, html: content };
            }
            var renamed = await _finishRename('note', renameFrom, result.slug);

            // Show delete button now that it's persisted
            var deleteBtn = document.getElementById('codex-delete-btn');
            if (deleteBtn && _codexActiveSlug) deleteBtn.style.display = 'inline-block';

            await codex_refreshArchive();

            // Transfer-drive copy is handled by the Codex Watcher daemon
            // in safekeep-boot.sh — no frontend file write needed.
            if (renamed) showStatus('Note saved: ' + title, 'success');
            else showStatus('Saved as "' + _codexEscape(title) + '", but the old note couldn’t be removed. Both are in the list.', 'error');
        } else {
            showStatus('Not saved: ' + (result.error || 'unknown error') + ' Your text is still here: try again.', 'error');
        }
    } finally {
        // Always release the lock and restore the button
        _codexSaveLock = false;
        if (saveBtn) {
            saveBtn.textContent = origText;
            saveBtn.disabled = false;
            saveBtn.style.opacity = '';
        }
    }
}

/**
 * Clear the editor for a new note.
 */
function codex_new(force) {
    if (force !== true && (_codexBusy() || !_codexOkToDrop())) return;
    _codexWork++;
    _codexActiveSlug = null;
    _codexClean = null;
    _codexHasWork = false;
    document.getElementById('codex-title').value = '';
    document.getElementById('codex-editor').innerHTML = '';
    var deleteBtn = document.getElementById('codex-delete-btn');
    if (deleteBtn) deleteBtn.style.display = 'none';
    codex_refreshArchive();
}

/**
 * Delete the currently loaded note.
 */
async function codex_delete() {
    if (!_codexActiveSlug || _codexBusy()) return;

    var title = document.getElementById('codex-title').value || _codexActiveSlug;
    if (!confirm('Delete "' + title + '"? This cannot be undone.')) return;

    var os = window.SafeKeepOS;
    if (!os || !os.deleteNote) return;

    var del = await os.deleteNote(_codexActiveSlug);
    if (del && del.deleted === false) { showStatus('Not deleted: ' + (del.error || 'unknown error'), 'error'); return; }
    showStatus('Note deleted: ' + title, 'success');
    codex_new(true);
    await codex_refreshArchive();
}

// --- Codex state persistence: mark as dirty on any user input ---
(function() {
    var editorEl = document.getElementById('codex-editor');
    var titleEl = document.getElementById('codex-title');
    if (editorEl) editorEl.addEventListener('input', function() { _codexHasWork = true; });
    if (titleEl) titleEl.addEventListener('input', function() { _codexHasWork = true; });
})();

/**
 * Print a single note as a cold-storage backup. Spawns a self-contained popup
 * window (total DOM isolation, like the Seed XOR / SLIP-39 share prints), so
 * none of this styling can affect any other tool. Prints the note currently
 * open in the editor (title + plaintext content + its saved timestamp) and
 * embeds a QR of the full plaintext for frictionless re-entry.
 */
async function codex_print() {
    var titleEl = document.getElementById('codex-title');
    var contentEl = document.getElementById('codex-editor');
    var title = (titleEl && titleEl.value ? titleEl.value : '').trim();
    // Plaintext only — never the rich-text HTML. innerText preserves line breaks.
    var plaintext = contentEl ? (contentEl.innerText || contentEl.textContent || '') : '';
    if (!title && !plaintext.trim()) {
        showStatus('Open or write a note before printing.', 'error');
        return;
    }

    // Original created/last-edited timestamp — looked up from the saved index.
    var savedTs = '';
    try {
        if (_codexActiveSlug && window.SafeKeepOS && window.SafeKeepOS.listNotes) {
            var notes = await window.SafeKeepOS.listNotes();
            for (var i = 0; i < notes.length; i++) {
                if (notes[i].slug === _codexActiveSlug && notes[i].updatedAt) {
                    savedTs = new Date(notes[i].updatedAt).toLocaleString();
                    break;
                }
            }
        }
    } catch (e) { /* non-fatal */ }
    if (!savedTs) savedTs = 'Unsaved — current session';
    var dateStr = new Date().toLocaleString();

    // Multi-part QR. The chunk size is driven by SCANNABILITY, not raw QR
    // capacity: at the printed 1.8in size, QR density depends only on payload
    // length, and a ~1800-char payload produces a v30+ QR whose modules are too
    // tiny for a phone camera. ~300 chars keeps each QR around version 11
    // (61x61 modules ≈ 0.75 mm/module at 1.8in) — comfortably scannable. Notes
    // are split into sequential ~300-char slices, one QR each; scanning the
    // parts in order and concatenating reproduces the note exactly (the captions
    // carry the order). Capped at MAX_PARTS; beyond that we fall back to
    // text-only to avoid an absurdly long printout. Each toCanvas is awaited
    // (yielding to the event loop between parts) so the UI never freezes.
    var CODEX_QR_CHUNK = 300;
    var CODEX_QR_MAX_PARTS = 16;
    var qrBlockHtml = '';
    var _chunks = [];
    for (var _ci = 0, _ce; _ci < plaintext.length; _ci = _ce) {
        _ce = Math.min(_ci + CODEX_QR_CHUNK, plaintext.length);
        // An emoji is two units long: never cut one in half.
        if (_ce < plaintext.length && /[\uD800-\uDBFF]/.test(plaintext[_ce - 1])) _ce--;
        _chunks.push(plaintext.slice(_ci, _ce));
    }
    var _qrReady = plaintext.trim() && window.QRCode && typeof window.QRCode.toCanvas === 'function';
    if (!_qrReady || _chunks.length === 0) {
        qrBlockHtml = '';
    } else if (_chunks.length > CODEX_QR_MAX_PARTS) {
        qrBlockHtml = '<div class="note" style="text-align:center;">(Note is ' + plaintext.length +
            ' characters &mdash; too long to encode as QR codes (&gt; ' + CODEX_QR_MAX_PARTS +
            ' parts). Transcribe the text above.)</div>';
    } else {
        var _parts = [];
        var _qrFailed = false;
        for (var _qi = 0; _qi < _chunks.length; _qi++) {
            try {
                var _qc = document.createElement('canvas');
                await window.QRCode.toCanvas(_qc, _chunks[_qi], {
                    width: 360, margin: 2, errorCorrectionLevel: 'L',
                    color: { dark: '#000000', light: '#ffffff' }
                });
                _parts.push(_qc.toDataURL('image/png'));
            } catch (e) { _qrFailed = true; break; }
        }
        if (_qrFailed || _parts.length === 0) {
            qrBlockHtml = '<div class="note" style="text-align:center;">(Note content could not be encoded as QR codes &mdash; transcribe the text above.)</div>';
        } else {
            var _total = _parts.length;
            var _framesHtml = '';
            for (var _pi = 0; _pi < _total; _pi++) {
                var _cap = (_total > 1)
                    ? 'Note Content QR Payload (Part ' + (_pi + 1) + ' of ' + _total + ')'
                    : 'Note Content QR Payload';
                _framesHtml += '<div class="qrframe"><img class="qrimg" src="' + _parts[_pi] + '" alt="Note QR part ' + (_pi + 1) + '">' +
                               '<div class="qrcap">' + _cap + '</div></div>';
            }
            // Flow the parts in a centered wrap so several scannable QRs sit a
            // few per row instead of one long vertical column.
            qrBlockHtml = '<div class="qrwrap">' + _framesHtml + '</div>';
        }
    }

    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    var html =
        '<!doctype html><html><head><meta charset="utf-8"><title>Private Note - ' + _esc(title || 'Untitled') + '</title>' +
        '<style>' +
        '  * { box-sizing: border-box; }' +
        '  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }' +
        '  .page { padding: 0.5in 0.6in; max-width: 7.5in; margin: 0 auto; font-size: 10.5pt; }' +
        '  .head { text-align: center; margin: 0 0 0.4rem; }' +
        '  .head h2 { font-size: 15pt; margin: 0 0 0.1rem; letter-spacing: 0.02em; }' +
        '  .head .sub-hdr { font-size: 9pt; text-transform: uppercase; letter-spacing: 0.08em; color: #444; }' +
        '  .box { border: 1px solid #ccc; background: #f8f9fa; border-radius: 4px; padding: 0.4rem 0.6rem; margin: 0 0 0.4rem; page-break-inside: avoid; break-inside: avoid; }' +
        '  .box-label { font-size: 8.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #444; margin-bottom: 0.3rem; padding-bottom: 0.18rem; border-bottom: 1px solid #ddd; }' +
        '  .note { font-size: 7.5pt; color: #666; margin-top: 0.3rem; }' +
        '  .meta { display: flex; flex-wrap: wrap; gap: 0.4rem 1.5rem; }' +
        '  .kv { display: flex; flex-direction: column; }' +
        '  .kv .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.04em; color: #888; }' +
        '  .kv .val { font-size: 11pt; font-weight: 700; }' +
        '  .content { font-family: "Courier New", Courier, monospace; font-size: 10pt; line-height: 1.5; white-space: pre-wrap; word-break: break-all; overflow-wrap: break-word; }' +
        '  .qrwrap { display: flex; flex-wrap: wrap; justify-content: center; align-items: flex-start; gap: 0.3rem; margin: 0.35rem 0 0.45rem; }' +
        '  .qrframe { text-align: center; margin: 0.2rem; padding: 0.14in; border: 2px solid #000; border-radius: 4px; background: #fff; width: -moz-fit-content; width: fit-content; page-break-inside: avoid; break-inside: avoid; }' +
        '  .qrimg { width: 1.8in; height: 1.8in; display: block; margin: 0 auto; }' +
        '  .qrcap { font-size: 9pt; font-weight: 700; margin-top: 0.25rem; text-transform: uppercase; letter-spacing: 0.05em; }' +
        '  .ftr { margin-top: 0.5rem; padding-top: 0.3rem; border-top: 1px solid #ccc; display: flex; justify-content: space-between; font-size: 7.5pt; color: #555; font-family: "Courier New", Courier, monospace; }' +
        '  @media print { .noprint { display: none !important; } .page { padding: 0.4in 0.5in; } }' +
        '</style></head><body>' +
        '<div class="page">' +
        '  <div class="head">' +
        '    <h2>Private Note Backup</h2>' +
        '    <div class="sub-hdr">SafeKeep Vault &middot; Generated ' + _esc(dateStr) + '</div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Note Metadata</div>' +
        '    <div class="meta">' +
        '      <div class="kv"><span class="k">Title</span><span class="val">' + _esc(title || 'Untitled') + '</span></div>' +
        '      <div class="kv"><span class="k">Last Saved</span><span class="val">' + _esc(savedTs) + '</span></div>' +
        '    </div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Note Content</div>' +
        '    <div class="content">' + _esc(plaintext) + '</div>' +
        '  </div>' +
        qrBlockHtml +
        '  <div class="ftr"><span>SafeKeep Private Note Backup</span><span>' + _esc(dateStr) + '</span></div>' +
        '  <div class="noprint" style="margin-top:18px; text-align:center;">' +
        '    <button onclick="window.print()">Print</button> &nbsp; <button onclick="window.close()">Close</button>' +
        '  </div>' +
        '</div></body></html>';

    function _doCodexPrint() {
        var w = window.open('', '_blank', 'width=820,height=1000');
        if (!w) {
            showStatus('Pop-up blocked. Allow pop-ups for this page and try again.', 'error');
            return;
        }
        w.document.open();
        w.document.write(html);
        w.document.close();
        setTimeout(function() { try { w.focus(); } catch (e) { /* non-fatal */ } }, 250);
    }

    // Honor the actual Transfer-Drive mount state (same gate as every other
    // tool): only show the mount reminder when the drive is NOT mounted.
    if (window.vaultTransferDriveHandle) {
        _doCodexPrint();
    } else {
        _skbPrintInterstitial(_doCodexPrint);
    }
}


