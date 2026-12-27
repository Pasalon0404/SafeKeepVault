// ---- Print my SeedQR (sqrp_*) ----
// Print It on a USB Printer: SafeKeepOS.printSeedQR → the Print Watcher's
// helper (usbbootdrive/safekeep-print.py), which draws the page in PCL and
// sends it over USB. No print system, no driver, never a network printer.
// It prints the code alone (no grid or numbers: those are for copying by
// hand). The preview mirrors the helper's layout: the code centred 105 mm
// from the paper's left edge and 30 mm down. The settings last printed with
// are kept in `safekeepSeedQrPrint` (a Device Options key, so they're saved
// in the vault).
var SQRP_KEY = 'safekeepSeedQrPrint';
var sqrp_state = { size: null, fingerprint: true, cutBox: false, boxMargin: 3, printers: null, busy: false };

function _sqrpTemplateSize() {
    var n = (sqr_state.modules || []).length;
    return window.QrDraw ? window.QrDraw.templateGridMm(n) : n * 3;
}

function sqrp_init() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(SQRP_KEY) || 'null'); } catch (_) {}
    if (sqrp_state.size == null) {
        sqrp_state.size = (saved && saved.size >= 10 && saved.size <= 150) ? saved.size : _sqrpTemplateSize();
        if (saved && typeof saved.fingerprint === 'boolean') sqrp_state.fingerprint = saved.fingerprint;
        if (saved && typeof saved.cutBox === 'boolean') sqrp_state.cutBox = saved.cutBox;
        if (saved && saved.boxMargin >= 0.5 && saved.boxMargin <= 30) sqrp_state.boxMargin = saved.boxMargin;
    }
    sqrp_state.printers = null;
    sqrp_state.busy = false;
}

function sqrp_set(change) {
    if ('size' in change) {
        var v = change.size === 'template' ? _sqrpTemplateSize() : Number(change.size);
        if (isFinite(v)) sqrp_state.size = Math.max(10, Math.min(150, Math.round(v * 100) / 100));
    }
    if ('fingerprint' in change) sqrp_state.fingerprint = !!change.fingerprint;
    if ('cutBox' in change) sqrp_state.cutBox = !!change.cutBox;
    if ('boxMargin' in change) {
        var bm = Number(change.boxMargin);
        if (isFinite(bm)) sqrp_state.boxMargin = Math.max(0.5, Math.min(30, Math.round(bm * 2) / 2));
    }
    _sqrpRender();
}

// The demo file has no printer to reach: say so, and never print.
var SKV_DEMO_PRINT_MSG = 'Printing works only on the offline vault: run it from its USB flash drive and connect a laser printer by USB. The demo doesn’t print.';

async function sqrp_check() {
    var os = window.SafeKeepOS;
    sqrp_state.printers = null;
    if (_skvDemoActive()) { _sqrpPrinter(SKV_DEMO_PRINT_MSG, 'warn'); _sqrpRender(); return; }
    _sqrpPrinter('Looking for a USB printer…', '');
    if (!os || typeof os.printDetect !== 'function') { _sqrpPrinter('Printing isn’t available here.', 'warn'); return; }
    var res = null;
    try { res = await os.printDetect(); } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
    if (!document.getElementById('sqrp-printer')) return;   // closed meanwhile
    if (!res || !res.ok) { _sqrpPrinter((res && res.error) || 'SafeKeep couldn’t look for printers.', 'warn'); return; }
    sqrp_state.printers = res.printers || [];
    var p = sqrp_state.printers;
    if (!p.length) _sqrpPrinter('No USB printer found. Connect it with a USB cable, switch it on, then press Check Again.', 'warn');
    else if (p.length > 1) _sqrpPrinter('More than one USB printer is connected. Unplug all but the one to use, then press Check Again.', 'warn');
    // Many printers understand PCL without listing it (the Samsung M2070 is
    // one), so this is a note to watch the first page, not a warning.
    else if (p[0].pcl === false) _sqrpPrinter('✓ ' + p[0].name + '. It doesn’t say it speaks PCL, the printer language SafeKeep uses, but many printers do anyway. If the page comes out garbled, this printer can’t be used.', 'ok');
    else _sqrpPrinter('✓ ' + p[0].name + (p[0].pcl ? ', speaks PCL' : ''), 'ok');
    _sqrpRender();
}

function _sqrpPrinter(text, cls) {
    var box = document.getElementById('sqrp-printer');
    if (!box) return;
    box.className = 'sqrp-printer' + (cls ? ' ' + cls : '');
    document.getElementById('sqrp-printer-text').textContent = text;
}

/*
 * To print, the app hands the SeedQR to the OS in a file saved in Chromium's
 * download folder: the encrypted vault on a normal start (deleted within a
 * second of being read), memory in a Temporary Session. That only matters
 * when the vault shouldn't hold this seed: the vault is set not to keep the
 * seed, or this SeedQR isn't the vault's own seed (typed in, or a temporary
 * seed). Then the panel says so and suggests a Temporary Session.
 */
function _sqrpVaultNotice() {
    if (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot()) return '';
    var os = window.SafeKeepOS;
    var kept = !(os && typeof os.isSeedKept === 'function') || os.isSeedKept() !== false;
    var why = !kept ? 'This vault is set not to keep the seed. '
            : !sqr_state.isVaultSeed ? 'This SeedQR isn’t the seed your vault keeps. ' : '';
    if (!why) return '';
    return why + 'To reach the printer, SafeKeep briefly saves the SeedQR in the encrypted vault on this flash drive and deletes it within a second, but a trace can stay on the flash drive. To keep it off the flash drive entirely, print from a Temporary Session instead.';
}

function _sqrpMsg(text, cls) {
    var el = document.getElementById('sqrp-msg');
    if (!el) return;
    el.className = 'sqrp-msg' + (cls ? ' ' + cls : '');
    el.textContent = text;
}

async function sqrp_print() {
    var os = window.SafeKeepOS;
    if (_skvDemoActive()) { _sqrpPrinter(SKV_DEMO_PRINT_MSG, 'warn'); return; }
    if (sqrp_state.busy || !os || typeof os.printSeedQR !== 'function' || !sqr_state.modules) return;
    sqrp_state.busy = true;
    _sqrpRender();
    _sqrpMsg('Sending the page to the printer…', '');
    document.getElementById('sqrp-verify').hidden = true;
    var res = null;
    try {
        res = await os.printSeedQR({
            modules: sqr_state.modules,
            sizeMm: sqrp_state.size,
            fingerprint: sqrp_state.fingerprint ? (sqr_state.fingerprint || '') : '',
            cutBox: sqrp_state.cutBox,
            boxMarginMm: sqrp_state.boxMargin
        });
    } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
    sqrp_state.busy = false;
    if (!document.getElementById('sqrp-msg')) return;
    if (res && res.ok) {
        try { localStorage.setItem(SQRP_KEY, JSON.stringify({ size: sqrp_state.size, fingerprint: sqrp_state.fingerprint, cutBox: sqrp_state.cutBox, boxMargin: sqrp_state.boxMargin })); } catch (_) {}
        _sqrpMsg('Sent to ' + res.printer + ' (' + Number(res.size_mm).toFixed(1) + ' mm wide' + (res.box_mm ? ', in a ' + Number(res.box_mm).toFixed(1) + ' mm square to cut out' : '') + '). When the page is out, switch the printer off to clear its memory, then check the printout with Scan to Verify.', 'ok');
        document.getElementById('sqrp-verify').hidden = false;
    } else {
        _sqrpMsg((res && res.error) || 'The page wasn’t printed.', 'err');
    }
    _sqrpRender();
}

/*
 * Where everything goes on the page, in mm. Mirrors safekeep-print.py's
 * layout(): the code centred 105 mm from the left, 30 mm down; the
 * fingerprint under it (5 mm below, or at most 3 mm below inside a cutting
 * line); the cutting line a square with the chosen white space inside it
 * (above, at the sides, below the fingerprint), shrunk to fit the paper.
 */
function _sqrpLayout(m, size) {
    var n = m.length, L = { n: n, size: size, cell: size / n, x0: 105 - size / 2, y0: 30, fp: null, box: null };
    var box = sqrp_state.cutBox, margin = box ? sqrp_state.boxMargin : 0;
    if (sqrp_state.fingerprint && sqr_state.fingerprint) {
        var widthOf = function (s, pt) { return s.length * 0.6 * pt * 25.4 / 72; };
        var pt, text;
        for (pt = 10; pt >= 6; pt--) {
            if (widthOf('Fingerprint ' + sqr_state.fingerprint, pt) <= size) { text = 'Fingerprint ' + sqr_state.fingerprint; break; }
            if (widthOf(sqr_state.fingerprint, pt) <= Math.max(size, widthOf(sqr_state.fingerprint, 6))) { text = sqr_state.fingerprint; break; }
        }
        if (pt < 6) { pt = 6; text = sqr_state.fingerprint; }
        var ptMm = pt * 25.4 / 72;
        L.fp = { text: text, ptMm: ptMm, base: L.y0 + size + (box ? Math.min(margin, 3) : 5) + ptMm * 0.75 };
    }
    if (box) {
        var square = function (mg) {
            var bottom = L.fp ? L.fp.base + L.fp.ptMm * 0.25 + mg : L.y0 + size + mg;
            return Math.max(bottom - (L.y0 - mg), size + 2 * mg);
        };
        var sq = square(margin);
        while (sq > 190 && margin > 0.5) { margin = Math.max(0.5, margin - 0.5); sq = square(margin); }
        L.box = { x: 105 - sq / 2, y: L.y0 - margin, size: sq, margin: margin };
    }
    return L;
}

function _sqrpDraw(ctx, m, L) {
    ctx.fillStyle = '#000';
    for (var r = 0; r < L.n; r++) for (var c = 0; c < L.n; c++) {
        if (m[r][c]) ctx.fillRect(L.x0 + c * L.cell, L.y0 + r * L.cell, L.cell + Math.min(0.3, L.cell * 0.1), L.cell + Math.min(0.3, L.cell * 0.1));   // overlap: no seams
    }
    if (L.fp) {
        ctx.font = L.fp.ptMm + 'px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.fillText(L.fp.text, 105, L.fp.base);
    }
    if (L.box) {
        ctx.strokeStyle = '#000'; ctx.lineWidth = 0.25;
        ctx.strokeRect(L.box.x + 0.125, L.box.y + 0.125, L.box.size - 0.25, L.box.size - 0.25);
    }
}

/* The preview: a US Letter page at 1.6 px per mm, and a close-up of the square to cut out. */
function _sqrpRender() {
    var m = sqr_state.modules, cv = document.getElementById('sqrp-page');
    if (!m || !cv) return;
    var n = m.length, size = sqrp_state.size;
    var range = document.getElementById('sqrp-size'), num = document.getElementById('sqrp-size-num');
    if (Number(range.value) !== size) range.value = size;
    if (document.activeElement !== num) num.value = size;
    var fpBox = document.getElementById('sqrp-fp');
    fpBox.checked = sqrp_state.fingerprint && !!sqr_state.fingerprint;
    fpBox.disabled = !sqr_state.fingerprint;
    document.getElementById('sqrp-box').checked = sqrp_state.cutBox;
    document.getElementById('sqrp-fp-label').textContent = sqr_state.fingerprint
        ? 'Print the seed fingerprint under the code (' + sqr_state.fingerprint + ')'
        : 'Print the seed fingerprint under the code (not available for this SeedQR)';
    document.getElementById('sqrp-template-size').textContent = 'Template size (' + _sqrpTemplateSize().toFixed(2) + ' mm)';
    var vaultNote = document.getElementById('sqrp-vault-note'), vaultText = _sqrpVaultNotice();
    vaultNote.textContent = vaultText;
    vaultNote.hidden = !vaultText;
    var one = sqrp_state.printers && sqrp_state.printers.length === 1;
    document.getElementById('sqrp-print').disabled = sqrp_state.busy || !one;
    document.getElementById('sqrp-print').textContent = sqrp_state.busy ? 'Printing…' : 'Print';

    var L = _sqrpLayout(m, size);
    var dpr = window.devicePixelRatio || 1;
    // The whole page, US Letter at 1.6 px per mm.
    var pxmm = 1.6, W = 216 * pxmm, H = 279 * pxmm;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr * pxmm, 0, 0, dpr * pxmm, 0, 0);   // draw in millimetres
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 216, 279);
    _sqrpDraw(ctx, m, L);
    // The close-up: the square to cut out, enlarged to 260 px across.
    var controls = document.getElementById('sqrp-box-controls'), boxNote = document.getElementById('sqrp-box-note');
    controls.hidden = !L.box;
    document.getElementById('sqrp-box-margin').value = sqrp_state.boxMargin;
    var bmNum = document.getElementById('sqrp-box-margin-num');
    if (document.activeElement !== bmNum) bmNum.value = sqrp_state.boxMargin;
    if (L.box) {
        var cu = document.getElementById('sqrp-closeup'), CW = 260, pad = 4, k = (CW - 2 * pad) / L.box.size;
        cu.style.width = CW + 'px'; cu.style.height = CW + 'px';
        cu.width = Math.round(CW * dpr); cu.height = Math.round(CW * dpr);
        var cx = cu.getContext('2d');
        cx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (pad - L.box.x * k), dpr * (pad - L.box.y * k));
        cx.fillStyle = '#fff'; cx.fillRect(L.box.x - pad / k, L.box.y - pad / k, L.box.size + 2 * pad / k, L.box.size + 2 * pad / k);
        _sqrpDraw(cx, m, L);
        var thin = L.box.margin < 2 * L.cell;
        boxNote.textContent = 'A ' + L.box.size.toFixed(1) + ' mm square, with ' + L.box.margin.toFixed(1) + ' mm of white inside the line.' +
            (L.box.margin < sqrp_state.boxMargin ? ' (Less than you chose, so the square fits on the paper.)' : '') +
            (thin ? ' That’s less than two squares of the code: some cameras may not read it, so check the printout with Scan to Verify.' : '');
    } else {
        boxNote.textContent = '';
    }
    document.getElementById('sqrp-caption').textContent = 'Preview on US Letter. The code prints ' + size.toFixed(1) + ' mm wide.';
}



// ---- Print on a USB Printer: any sheet (usbp_*) ----
// The same USB printing as SeedQR's (Print Watcher → safekeep-print.py), for
// the sheets that hold seed words: BIP-85 child seeds, Seed XOR shares and
// SLIP-39 shares. Every other sheet prints a PDF only. Each tool lays its
// sheet out with window.UsbSheet (text, boxes and QR codes in millimetres);
// the helper checks every piece and draws it in PCL. No print system, no
// driver, never a network printer.
//
//   usbp_open({ name: 'Seed Management backup', build: () => sheet.build(),
//               holds: 'your child seed words' })   // holds: '' if nothing secret
var usbp_state = { sheet: null, page: 0, printers: null, busy: false, opts: null };

function usbp_open(opts) {
    usbp_close();
    var sheet = null, err = '';
    try { sheet = opts.build(); } catch (e) { err = e && e.message ? e.message : String(e); }
    if (sheet && (!sheet.pages || !sheet.pages.length)) { sheet = null; err = 'There is nothing to print yet.'; }
    if (!sheet) { showStatus('Couldn’t lay out the sheet for the printer: ' + err, 'error'); return; }
    usbp_state = { sheet: sheet, page: 0, printers: null, busy: false, opts: opts };
    var ov = document.createElement('div');
    ov.id = 'usbp-overlay';
    ov.className = 'sqrd-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Print on a USB Printer');
    ov.innerHTML =
        '<div class="sqrd-bar">' +
            '<span class="sqrd-bar-title" id="usbp-title"></span>' +
            '<button type="button" class="skb-btn" onclick="usbp_close()">Done</button>' +
        '</div>' +
        '<div class="sqrp-view">' +
            '<div><canvas id="usbp-page" class="sqrp-page"></canvas>' +
                '<p class="sqrp-caption" id="usbp-caption"></p>' +
                '<p class="sqrp-caption" id="usbp-nav" hidden><button type="button" class="skb-btn" onclick="usbp_turn(-1)">&larr; Previous page</button> ' +
                    '<button type="button" class="skb-btn" onclick="usbp_turn(1)">Next page &rarr;</button></p></div>' +
            '<div class="sqrp-side">' +
                '<div class="sqrp-printer" id="usbp-printer"><span id="usbp-printer-text">Looking for a USB printer…</span><button type="button" class="skb-btn" onclick="usbp_check()">Check Again</button></div>' +
                '<h4>Before you print</h4>' +
                '<ul class="sqrp-safety">' +
                    '<li>Use your own laser printer, connected by a USB cable. SafeKeep never prints over a network.</li>' +
                    '<li>If the printer is also on Wi-Fi or a network, turn that off or unplug it first.</li>' +
                    '<li>Stay with the printer and take the pages.</li>' +
                    '<li>Afterwards, switch the printer off: it keeps the pages in its memory until then.</li>' +
                '</ul>' +
                '<p class="sqrp-caption">The printer uses its own Courier font, so the sheet looks plainer than the PDF, with the same information.</p>' +
                '<p class="sqrp-vault-note" id="usbp-vault-note" hidden></p>' +
                '<p style="margin: 1rem 0 0; display: flex; gap: 0.5rem; flex-wrap: wrap;"><button type="button" class="skb-btn skb-btn--primary" id="usbp-print" onclick="usbp_print()" disabled>Print</button></p>' +
                '<p class="sqrp-msg" id="usbp-msg"></p>' +
            '</div>' +
        '</div>';
    document.body.appendChild(ov);
    document.addEventListener('keydown', _usbpKey, true);
    document.getElementById('usbp-title').textContent = 'Print on a USB Printer: ' + (opts.name || 'this sheet');
    var note = _usbpVaultNotice(opts.holds);
    var noteEl = document.getElementById('usbp-vault-note');
    noteEl.textContent = note;
    noteEl.hidden = !note;
    _usbpRender();
    usbp_check();
}

function _usbpKey(e) { if (e.key === 'Escape' && document.getElementById('usbp-overlay')) { e.preventDefault(); usbp_close(); } }

function usbp_close() {
    var ov = document.getElementById('usbp-overlay');
    if (ov) {
        ov.querySelectorAll('canvas').forEach(function (c) { c.width = 1; c.height = 1; });   // drop the drawn sheet
        ov.remove();
    }
    document.removeEventListener('keydown', _usbpKey, true);
    usbp_state = { sheet: null, page: 0, printers: null, busy: false, opts: null };   // the sheet may hold seed words
}

/* Same reasoning as SeedQR's note: the request passes through the download
   folder, which is the encrypted vault except in a Temporary Session. */
function _usbpVaultNotice(holds) {
    if (!holds) return '';
    if (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot()) return '';
    return 'This sheet holds ' + holds + '. To reach the printer, SafeKeep briefly saves it in the encrypted vault on this flash drive and deletes it within a second, but a trace can stay on the flash drive. To keep it off the flash drive entirely, print from a Temporary Session instead.';
}

function usbp_turn(d) {
    var n = usbp_state.sheet ? usbp_state.sheet.pages.length : 0;
    usbp_state.page = Math.max(0, Math.min(n - 1, usbp_state.page + d));
    _usbpRender();
}

function _usbpPrinter(text, cls) {
    var box = document.getElementById('usbp-printer');
    if (!box) return;
    box.className = 'sqrp-printer' + (cls ? ' ' + cls : '');
    document.getElementById('usbp-printer-text').textContent = text;
}

function _usbpMsg(text, cls) {
    var el = document.getElementById('usbp-msg');
    if (!el) return;
    el.className = 'sqrp-msg' + (cls ? ' ' + cls : '');
    el.textContent = text;
}

async function usbp_check() {
    var os = window.SafeKeepOS;
    usbp_state.printers = null;
    if (_skvDemoActive()) { _usbpPrinter(SKV_DEMO_PRINT_MSG, 'warn'); _usbpRender(); return; }
    _usbpPrinter('Looking for a USB printer…', '');
    if (!os || typeof os.printDetect !== 'function' || typeof os.printPage !== 'function') { _usbpPrinter('Printing isn’t available here.', 'warn'); _usbpRender(); return; }
    var res = null;
    try { res = await os.printDetect(); } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
    if (!document.getElementById('usbp-printer')) return;   // closed meanwhile
    if (!res || !res.ok) { _usbpPrinter((res && res.error) || 'SafeKeep couldn’t look for printers.', 'warn'); _usbpRender(); return; }
    var p = usbp_state.printers = res.printers || [];
    if (!p.length) _usbpPrinter('No USB printer found. Connect it with a USB cable, switch it on, then press Check Again.', 'warn');
    else if (p.length > 1) _usbpPrinter('More than one USB printer is connected. Unplug all but the one to use, then press Check Again.', 'warn');
    else if (p[0].pcl === false) _usbpPrinter('✓ ' + p[0].name + '. It doesn’t say it speaks PCL, the printer language SafeKeep uses, but many printers do anyway. If the page comes out garbled, this printer can’t be used.', 'ok');
    else _usbpPrinter('✓ ' + p[0].name + (p[0].pcl ? ', speaks PCL' : ''), 'ok');
    _usbpRender();
}

async function usbp_print() {
    var os = window.SafeKeepOS;
    if (_skvDemoActive()) { _usbpPrinter(SKV_DEMO_PRINT_MSG, 'warn'); return; }
    if (usbp_state.busy || !usbp_state.sheet || !os || typeof os.printPage !== 'function') return;
    usbp_state.busy = true;
    _usbpRender();
    _usbpMsg('Sending the sheet to the printer…', '');
    var res = null;
    try { res = await os.printPage(usbp_state.sheet); } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
    usbp_state.busy = false;
    if (!document.getElementById('usbp-msg')) return;
    if (res && res.ok) {
        var n = res.pages || usbp_state.sheet.pages.length;
        _usbpMsg('Sent ' + n + (n === 1 ? ' page' : ' pages') + ' to ' + res.printer + '. When the pages are out, check them, then switch the printer off to clear its memory.', 'ok');
    } else {
        _usbpMsg((res && res.error) || 'The sheet wasn’t printed.', 'err');
    }
    _usbpRender();
}

function _usbpRender() {
    var st = usbp_state, cv = document.getElementById('usbp-page');
    if (!st.sheet || !cv) return;
    var n = st.sheet.pages.length;
    window.UsbSheet.drawPage(cv, st.sheet.pages[st.page], 1.9);
    document.getElementById('usbp-caption').textContent = 'Preview on US Letter' + (n > 1 ? ', page ' + (st.page + 1) + ' of ' + n : '') + '. It fits A4 too.';
    document.getElementById('usbp-nav').hidden = n < 2;
    var one = st.printers && st.printers.length === 1;
    var btn = document.getElementById('usbp-print');
    btn.disabled = st.busy || !one || _skvDemoActive();
    btn.textContent = st.busy ? 'Printing…' : (n > 1 ? 'Print ' + n + ' pages' : 'Print');
}

