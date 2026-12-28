// ---- Draw my SeedQR (sqrd_*) ----
// ======================================================================
// Copy the generated SeedQR onto a blank template without a printer
// (window.QrDraw, shared/qr-draw.js):
//   light box   — the code full-screen on white at the template's real
//                 size; the printed template laid on the screen shows the
//                 squares to fill in. The Size is set by lining the template
//                 up with the code, and Remember as Default keeps it.
//   square by square — one 7×7 block at a time, numbered as the template
//                 is, with the dark squares of each row listed.
// Both end at Scan to Verify. Nothing is printed or written anywhere.
// ======================================================================
var sqrd_state = { mode: null, block: 0, size: null };

// The light box's Size is shown as a percentage of CSS's own millimetre
// (96 px per inch), with one decimal: 100.0 % = 96 / 25.4 px per mm. A
// screen's right number never changes, so Remember as Default keeps it in
// localStorage `safekeepSeedQrSize`, one of the Device Options keys the
// settings sync copies into the vault (the browser forgets localStorage at
// every boot). In a Temporary Session it lasts until the session ends.
var SQRD_BASE_PX_PER_MM = 96 / 25.4;
var SQRD_SIZE_MIN = 50, SQRD_SIZE_MAX = 320;
var SQRD_SIZE_KEY = 'safekeepSeedQrSize';

function _sqrdClampSize(pct) {
    var n = Math.round(Number(pct) * 10) / 10;
    if (!isFinite(n)) return null;
    return Math.max(SQRD_SIZE_MIN, Math.min(SQRD_SIZE_MAX, n));
}

/** The remembered default Size in %, or null. */
function _sqrdSavedSize() {
    try {
        var v = parseFloat(localStorage.getItem(SQRD_SIZE_KEY));
        if (v >= SQRD_SIZE_MIN && v <= SQRD_SIZE_MAX) return _sqrdClampSize(v);
    } catch (_) {}
    return null;
}

/** The current Size in %: this session's last one, else the default, else 100. */
function _sqrdSize() {
    if (sqrd_state.size == null) sqrd_state.size = _sqrdSavedSize() || 100;
    return sqrd_state.size;
}

function _sqrdPxPerMm() {
    return SQRD_BASE_PX_PER_MM * _sqrdSize() / 100;
}

function sqrd_open(mode) {
    var m = sqr_state.modules;
    if (!m || !m.length || !window.QrDraw) { showStatus('Generate a SeedQR first.', 'error'); return; }
    sqrd_close();
    sqrd_state.mode = mode;
    sqrd_state.block = 0;
    var ov = document.createElement('div');
    ov.id = 'sqrd-overlay';
    ov.className = 'sqrd-overlay sqrd-' + mode;
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    if (mode === 'lightbox') {
        ov.innerHTML =
            '<div class="sqrd-bar">' +
                '<span class="sqrd-bar-title">Light box</span>' +
                '<label class="sqrd-size">Size <input type="range" id="sqrd-scale" min="' + SQRD_SIZE_MIN + '" max="' + SQRD_SIZE_MAX + '" step="0.1" oninput="sqrd_setScale(this.value)" aria-label="Size"></label>' +
                '<label class="sqrd-size"><input type="number" id="sqrd-size-num" min="' + SQRD_SIZE_MIN + '" max="' + SQRD_SIZE_MAX + '" step="0.1" onchange="sqrd_setScale(this.value)" aria-label="Size in percent">%</label>' +
                '<button type="button" class="skb-btn" id="sqrd-remember-btn" onclick="sqrd_rememberSize()">Remember as Default</button>' +
                '<label class="sqrd-size skbright-row" title="Screen brightness">&#9728; <input type="range" class="skbright-range" min="30" max="100" step="5" oninput="skbright_set(this.value)" aria-label="Screen brightness" style="width: 7rem;"> <span class="skbright-label"></span></label>' +
                '<button type="button" class="skb-btn" onclick="sqrd_verify()">Scan to Verify</button>' +
                '<button type="button" class="skb-btn" onclick="sqrd_close()">Done</button>' +
            '</div>' +
            '<p class="sqrd-hint" id="sqrd-hint"></p>' +
            '<div class="sqrd-stage"><canvas id="sqrd-canvas"></canvas></div>';
    } else if (mode === 'print') {
        ov.innerHTML =
            '<div class="sqrd-bar">' +
                '<span class="sqrd-bar-title">Print</span>' +
                '<button type="button" class="skb-btn" onclick="sqrd_close()">Done</button>' +
            '</div>' +
            '<div class="sqrp-view">' +
                '<div><canvas id="sqrp-page" class="sqrp-page"></canvas><p class="sqrp-caption" id="sqrp-caption"></p></div>' +
                '<div class="sqrp-side">' +
                    '<div class="sqrp-printer" id="sqrp-printer"><span id="sqrp-printer-text">Looking for a USB printer…</span><button type="button" class="skb-btn" onclick="sqrp_check()">Check Again</button></div>' +
                    '<h4>Size</h4>' +
                    '<div class="sqrp-size"><input type="range" id="sqrp-size" min="10" max="150" step="0.5" oninput="sqrp_set({ size: this.value })" aria-label="Width of the code in millimeters">' +
                        '<input type="number" id="sqrp-size-num" min="10" max="150" step="0.5" onchange="sqrp_set({ size: this.value })" aria-label="Width in millimeters"> mm</div>' +
                    '<p class="sqrp-caption"><button type="button" class="skb-btn" onclick="sqrp_set({ size: \'template\' })" id="sqrp-template-size">Template size</button> Smaller codes are fine to scan; try the smallest your camera reads.</p>' +
                    '<h4>Fingerprint</h4>' +
                    '<label><input type="checkbox" id="sqrp-fp" onchange="sqrp_set({ fingerprint: this.checked })"> <span id="sqrp-fp-label">Print the seed fingerprint under the code</span></label>' +
                    '<h4>Cutting line</h4>' +
                    '<label><input type="checkbox" id="sqrp-box" onchange="sqrp_set({ cutBox: this.checked })"> Print a square line around it to cut along</label>' +
                    '<div id="sqrp-box-controls">' +
                        '<p class="sqrp-caption" style="margin: 0.5rem 0 0.25rem;">White space inside the line:</p>' +
                        '<div class="sqrp-size"><input type="range" id="sqrp-box-margin" min="0.5" max="30" step="0.5" oninput="sqrp_set({ boxMargin: this.value })" aria-label="Space inside the cutting line in millimeters">' +
                            '<input type="number" id="sqrp-box-margin-num" min="0.5" max="30" step="0.5" onchange="sqrp_set({ boxMargin: this.value })" aria-label="Space in millimeters"> mm</div>' +
                        '<p class="sqrp-caption">Close-up of what you’ll cut out:</p>' +
                        '<canvas id="sqrp-closeup" class="sqrp-page"></canvas>' +
                        '<p class="sqrp-caption" id="sqrp-box-note"></p>' +
                    '</div>' +
                    '<h4>Before you print</h4>' +
                    '<ul class="sqrp-safety">' +
                        '<li>Use your own printer, connected by a USB cable. SafeKeep never prints over a network.</li>' +
                        '<li>If the printer is also on Wi-Fi or a network, turn that off or unplug it first.</li>' +
                        '<li>Stay with the printer and take the page.</li>' +
                        '<li>Afterwards, switch the printer off: it keeps the page in its memory until then.</li>' +
                    '</ul>' +
                    '<p class="sqrp-vault-note" id="sqrp-vault-note" hidden></p>' +
                    '<p style="margin: 1rem 0 0; display: flex; gap: 0.5rem; flex-wrap: wrap;"><button type="button" class="skb-btn skb-btn--primary" id="sqrp-print" onclick="sqrp_print()" disabled>Print</button>' +
                        '<button type="button" class="skb-btn" id="sqrp-verify" onclick="sqrd_verify()" hidden>Scan to Verify</button></p>' +
                    '<p class="sqrp-msg" id="sqrp-msg"></p>' +
                '</div>' +
            '</div>';
    } else {
        ov.innerHTML =
            '<div class="sqrd-bar">' +
                '<span class="sqrd-bar-title">Square by square</span>' +
                '<span class="sqrd-progress" id="sqrd-progress"></span>' +
                '<button type="button" class="skb-btn" onclick="sqrd_step(-1)">&larr; Previous</button>' +
                '<button type="button" class="skb-btn skb-btn--primary" id="sqrd-next" onclick="sqrd_step(1)">Next &rarr;</button>' +
                '<button type="button" class="skb-btn" onclick="sqrd_close()">Done</button>' +
            '</div>' +
            '<div class="sqrd-blockview">' +
                '<div><canvas id="sqrd-block-canvas"></canvas></div>' +
                '<div class="sqrd-side"><canvas id="sqrd-map"></canvas>' +
                    '<h4>Dark squares in this block</h4><ol class="sqrd-rows" id="sqrd-rows"></ol>' +
                    '<p class="sqrd-note">Numbers match the template: rows top to bottom, columns left to right, starting at 1. The three big corner squares are already printed on the template.</p>' +
                '</div>' +
            '</div>';
    }
    document.body.appendChild(ov);
    document.addEventListener('keydown', _sqrdKey, true);
    window.addEventListener('resize', _sqrdRender);
    if (mode === 'print') sqrp_init();
    _sqrdRender();
    if (mode === 'lightbox' && typeof skbright_lightbox === 'function') skbright_lightbox(true);
    if (mode === 'print') sqrp_check();
}

function sqrd_close() {
    if (sqrd_state.mode === 'lightbox' && typeof skbright_lightbox === 'function') skbright_lightbox(false);
    var ov = document.getElementById('sqrd-overlay');
    if (ov) {
        ov.querySelectorAll('canvas').forEach(function (c) { c.width = 1; c.height = 1; });   // drop the drawn code
        ov.remove();
    }
    document.removeEventListener('keydown', _sqrdKey, true);
    window.removeEventListener('resize', _sqrdRender);
    sqrd_state.mode = null;
}

// Light box Size keys: + / → / ↑ bigger, − / ← / ↓ smaller, 0.1 % a
// press, 1 % with Shift. They work wherever the focus is in the light box,
// slider included (its own arrow-key step is replaced by this one), except
// while typing digits into the number box.
var SQRD_SIZE_KEYS = { '+': 1, '=': 1, 'ArrowRight': 1, 'ArrowUp': 1, '-': -1, '_': -1, 'ArrowLeft': -1, 'ArrowDown': -1 };

function _sqrdKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); sqrd_close(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (sqrd_state.mode === 'blocks') {
        if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); sqrd_step(1); }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); sqrd_step(-1); }
    } else if (sqrd_state.mode === 'lightbox') {
        if (e.target && e.target.classList && e.target.classList.contains('skbright-range')) return;   // its own arrow keys
        if (e.key === 'Enter' && e.target && e.target.id === 'sqrd-size-num') { e.preventDefault(); sqrd_setScale(e.target.value); e.target.select(); return; }
        var dir = SQRD_SIZE_KEYS[e.key];
        if (e.code === 'NumpadAdd') dir = 1;
        if (e.code === 'NumpadSubtract') dir = -1;
        if (!dir) return;
        e.preventDefault();
        e.stopPropagation();
        sqrd_setScale(_sqrdSize() + dir * (e.shiftKey ? 1 : 0.1));
    }
}

function sqrd_setScale(v) {
    var n = _sqrdClampSize(v);
    if (n == null) n = _sqrdSize();
    sqrd_state.size = n;
    _sqrdRender();
}

/* Keep this Size as the light box's default (saved in the vault). */
function sqrd_rememberSize() {
    var n = _sqrdSize();
    try { localStorage.setItem(SQRD_SIZE_KEY, n.toFixed(1)); }
    catch (_) { showStatus('Couldn’t remember the size.', 'error'); return; }
    var temp = (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot());
    showStatus(temp
        ? 'Size ' + n.toFixed(1) + '% kept until this Temporary Session ends. Open your vault to keep it for good.'
        : 'Size ' + n.toFixed(1) + '% remembered. The light box opens at this size from now on.', 'success');
    _sqrdRender();
}

/* Draw `modules` rows r0.. and columns c0.. into ctx, cell px each, with
   thin grid lines and the template's numbers (odd ones) around it. */
function _sqrdDrawGrid(ctx, modules, r0, c0, rows, cols, cell, pad, labelEvery) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    for (var y = 0; y < rows; y++) for (var x = 0; x < cols; x++) {
        if (modules[r0 + y][c0 + x]) { ctx.fillStyle = '#000000'; ctx.fillRect(pad + x * cell, pad + y * cell, cell, cell); }
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 1;
    for (var i = 0; i <= Math.max(rows, cols); i++) {
        if (i <= cols) { ctx.beginPath(); ctx.moveTo(Math.round(pad + i * cell) + 0.5, pad); ctx.lineTo(Math.round(pad + i * cell) + 0.5, pad + rows * cell); ctx.stroke(); }
        if (i <= rows) { ctx.beginPath(); ctx.moveTo(pad, Math.round(pad + i * cell) + 0.5); ctx.lineTo(pad + cols * cell, Math.round(pad + i * cell) + 0.5); ctx.stroke(); }
    }
    ctx.fillStyle = '#555555';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = Math.max(9, Math.min(16, cell * 0.45)) + 'px ui-monospace, monospace';
    for (var k = 0; k < Math.max(rows, cols); k++) {
        var colNo = c0 + k + 1, rowNo = r0 + k + 1;
        if (k < cols && (labelEvery === 1 || colNo % 2 === 1)) {
            ctx.fillText(String(colNo), pad + k * cell + cell / 2, pad / 2);
            ctx.fillText(String(colNo), pad + k * cell + cell / 2, pad + rows * cell + pad / 2);
        }
        if (k < rows && (labelEvery === 1 || rowNo % 2 === 1)) {
            ctx.fillText(String(rowNo), pad / 2, pad + k * cell + cell / 2);
            ctx.fillText(String(rowNo), pad + cols * cell + pad / 2, pad + k * cell + cell / 2);
        }
    }
}

function _sqrdRender() {
    var m = sqr_state.modules, QD = window.QrDraw;
    if (!m || !QD || !sqrd_state.mode) return;
    var n = m.length;
    if (sqrd_state.mode === 'print') { _sqrpRender(); return; }
    if (sqrd_state.mode === 'lightbox') {
        var ppm = _sqrdPxPerMm();
        var gridMm = QD.templateGridMm(n);
        var cell = (gridMm * ppm) / n;
        var pad = Math.max(18, Math.round(cell * 1.2));
        var cv = document.getElementById('sqrd-canvas');
        var dpr = window.devicePixelRatio || 1;
        var css = n * cell + 2 * pad;
        cv.style.width = css + 'px'; cv.style.height = css + 'px';
        cv.width = Math.round(css * dpr); cv.height = Math.round(css * dpr);
        var ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        _sqrdDrawGrid(ctx, m, 0, 0, n, n, cell, pad, 2);
        var size = _sqrdSize(), range = document.getElementById('sqrd-scale'), num = document.getElementById('sqrd-size-num');
        if (Number(range.value) !== size) range.value = size;
        if (document.activeElement !== num || Number(num.value) !== size) num.value = size.toFixed(1);
        var rem = document.getElementById('sqrd-remember-btn'), isDefault = _sqrdSavedSize() === size;
        rem.textContent = isDefault ? 'Default ✓' : 'Remember as Default';
        rem.disabled = isDefault;
        rem.title = isDefault ? 'The light box opens at this size.' : 'Open the light box at ' + size.toFixed(1) + '% from now on.';
        document.getElementById('sqrd-hint').textContent =
            'The light box opens at full brightness (☀ to dim it). Lay the printed ' + n + '×' + n + ' template on the screen and change the Size (slider, number box, or the arrow and + / − keys; hold Shift for bigger steps) until its grid lines up with this one. Press Remember as Default so it opens at that size next time. Then fill in every square that shows dark through the paper. Press lightly, and keep cameras and windows away from the screen.';
    } else {
        var blocks = QD.blocksFor(n, 7), b = blocks[sqrd_state.block];
        var bc = document.getElementById('sqrd-block-canvas');
        var avail = Math.min(window.innerHeight - 160, window.innerWidth * 0.55);
        var cellB = Math.max(28, Math.floor((avail - 80) / 7));
        var padB = Math.round(cellB * 0.9);
        bc.width = b.cols * cellB + 2 * padB; bc.height = b.rows * cellB + 2 * padB;
        _sqrdDrawGrid(bc.getContext('2d'), m, b.row0, b.col0, b.rows, b.cols, cellB, padB, 1);
        // Where this block sits in the whole code.
        var mp = document.getElementById('sqrd-map'), mc = 6, mctx = mp.getContext('2d');
        mp.width = n * mc; mp.height = n * mc;
        mctx.fillStyle = '#ffffff'; mctx.fillRect(0, 0, mp.width, mp.height);
        for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (m[y][x]) { mctx.fillStyle = '#bbbbbb'; mctx.fillRect(x * mc, y * mc, mc, mc); }
        mctx.strokeStyle = '#f7931a'; mctx.lineWidth = 2;
        mctx.strokeRect(b.col0 * mc + 1, b.row0 * mc + 1, b.cols * mc - 2, b.rows * mc - 2);
        var list = document.getElementById('sqrd-rows');
        list.innerHTML = '';
        for (var r = b.row0; r < b.row0 + b.rows; r++) {
            var li = document.createElement('li');
            var runs = QD.rowRuns(m, r, b.col0, b.col0 + b.cols);
            li.textContent = 'Row ' + (r + 1) + ': ' + (runs || 'none');
            list.appendChild(li);
        }
        document.getElementById('sqrd-progress').textContent = 'Block ' + (sqrd_state.block + 1) + ' of ' + blocks.length +
            ' · rows ' + (b.row0 + 1) + '–' + (b.row0 + b.rows) + ', columns ' + (b.col0 + 1) + '–' + (b.col0 + b.cols);
        var next = document.getElementById('sqrd-next');
        var last = sqrd_state.block === blocks.length - 1;
        next.innerHTML = last ? 'Scan to Verify' : 'Next &rarr;';
        next.onclick = last ? sqrd_verify : function () { sqrd_step(1); };
    }
}

function sqrd_step(d) {
    var n = sqr_state.modules ? sqr_state.modules.length : 0;
    var count = window.QrDraw.blocksFor(n, 7).length;
    sqrd_state.block = Math.max(0, Math.min(count - 1, sqrd_state.block + d));
    _sqrdRender();
}

/* Finish: check the drawn copy with the camera. */
function sqrd_verify() {
    sqrd_close();
    sqr_switchTab('verify');
    sqr_startVerify();
}

