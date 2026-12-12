/**
 * usb-sheet.js — lay out a printed sheet for a USB laser printer.
 *
 * The app never sends the printer a picture of the page. It describes the
 * sheet as a list of pieces placed in millimetres from the paper's top-left
 * corner, and the Print Watcher's helper (usbbootdrive/safekeep-print.py,
 * action "page") checks every piece and draws it in PCL:
 *
 *   text  { k: 't', x, y, pt, b, s }   one line of printable ASCII in the
 *                                      printer's Courier; x = left, y = baseline
 *   rect  { k: 'r', x, y, w, h }       a black rectangle (rules, box edges)
 *   qr    { k: 'q', x, y, size, m }    a QR code as rows of '0'/'1'
 *
 * Everything stays inside the printable area of both US Letter and A4
 * (8 mm from every edge: 210 × 279.4 mm less the edges), which is also what
 * the helper accepts. Courier is fixed pitch (0.6 em per character), so line
 * widths are exact and text never runs off the paper.
 *
 *   const s = createSheet({ title: 'SafeKeep Cold Storage Backup', footer: 'SafeKeep Cold Storage Backup' });
 *   s.section('Extended public key', () => { s.text('Derivation path: ' + path); s.mono(xpub); });
 *   s.qr(xpub, { size: 50, caption: 'Extended public key (zpub)' });
 *   const { pages } = s.build();
 */

export const PAGE = Object.freeze({ left: 18, right: 192, top: 16, bottom: 258, footerY: 267, edge: 8, width: 210, height: 279.4 });
const PT_MM = 25.4 / 72;
const charMm = (pt) => 0.6 * pt * PT_MM;
export const MAX_LINE = 140;   // the helper's limit for one line of text
export const MAX_PAGES = 12;

/** Plain printable ASCII for the printer's built-in font. */
export function toAscii(text) {
    const map = {
        '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '″': '"',
        '–': '-', '—': '-', '−': '-', '…': '...', '·': '-', '•': '*', '×': 'x',
        '→': '->', '←': '<-', '↔': '<->', '✓': 'v', '✔': 'v', '☐': '[ ]', '☑': '[x]', '☒': '[x]',
        ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '«': '"', '»': '"', '≤': '<=', '≥': '>=',
        '₿': 'BTC', '°': ' deg', '™': '(TM)', '©': '(C)', '®': '(R)', '½': '1/2', '≈': '~',
    };
    let out = '';
    for (const ch of String(text == null ? '' : text).normalize('NFC')) {
        if (/[\x20-\x7e]/.test(ch)) { out += ch; continue; }
        if (ch === '\n') { out += ch; continue; }   // line breaks are kept: wrap() splits on them
        if (ch === '\r') continue;
        if (ch === '\t') { out += '    '; continue; }
        if (map[ch] !== undefined) { out += map[ch]; continue; }
        const plain = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
        out += /^[\x20-\x7e]+$/.test(plain) ? plain : '?';
    }
    return out;
}

/** Wrap text to lines of at most `cols` characters, at spaces where it can. */
export function wrap(text, cols) {
    cols = Math.max(1, Math.min(MAX_LINE, cols | 0));
    const lines = [];
    for (const para of toAscii(text).split(/\r?\n/)) {
        let line = '';
        for (const word of para.split(' ')) {
            let w = word;
            if (line && (line + ' ' + w).length <= cols) { line += ' ' + w; continue; }
            if (line) { lines.push(line); line = ''; }
            while (w.length > cols) { lines.push(w.slice(0, cols)); w = w.slice(cols); }
            line = w;
        }
        lines.push(line);
    }
    return lines;
}

/** QR modules ('0'/'1' rows) for text, or null if it doesn't fit one code. */
export function qrRows(text, encode, ecc = 'M') {
    const enc = encode || (typeof window !== 'undefined' && window.QRCode && window.QRCode.create);
    if (!enc) return null;
    let q;
    try { q = enc(text, { errorCorrectionLevel: ecc }); } catch (_) { return null; }
    const n = q.modules.size, d = q.modules.data, rows = [];
    for (let r = 0; r < n; r++) {
        let s = '';
        for (let c = 0; c < n; c++) s += d[r * n + c] ? '1' : '0';
        rows.push(s);
    }
    return rows;
}

export function createSheet(opts = {}) {
    const encode = opts.encode || null;
    const pages = [];
    let items, y, box = null;
    const W = PAGE.right - PAGE.left;

    function footer() {
        if (!opts.footer && !opts.pageNumbers) return;
        const pt = 7;
        if (opts.footer) items.push({ k: 't', x: PAGE.left, y: PAGE.footerY, pt, b: false, s: toAscii(opts.footer).slice(0, Math.floor(W * 0.6 / charMm(pt))) });
    }
    function newPage() {
        if (items) { closeBox(true); footer(); }
        if (pages.length >= MAX_PAGES) throw new Error('This sheet is longer than ' + MAX_PAGES + ' pages.');
        items = [];
        pages.push({ items });
        y = PAGE.top;
        if (box) openBox(box.label + ' (continued)', box.opts);
    }
    function room(h) { if (y + h > PAGE.bottom) newPage(); }
    function line(text, pt, x, bold) {
        items.push({ k: 't', x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, pt, b: !!bold, s: text });
    }
    // A labelled box around a section; it closes and reopens across pages.
    function openBox(label, bopts) {
        box = { label, opts: bopts || {}, top: y, x0: PAGE.left, x1: PAGE.right };
        y += 1.5;
        if (label) {
            const pt = 8;
            y += pt * PT_MM;
            line(toAscii(label).toUpperCase().slice(0, Math.floor((W - 6) / charMm(pt))), pt, PAGE.left + 3, true);
            y += 1.2;
            items.push({ k: 'r', x: PAGE.left, y: y, w: W, h: 0.2 });
            y += 1.6;
        }
    }
    function closeBox(forPageBreak) {
        if (!box) return;
        const b = box;
        y += 1.6;
        const t = 0.3, h = y - b.top;
        items.push({ k: 'r', x: b.x0, y: b.top, w: W, h: t }, { k: 'r', x: b.x0, y: y - t, w: W, h: t },
                   { k: 'r', x: b.x0, y: b.top, w: t, h }, { k: 'r', x: b.x1 - t, y: b.top, w: t, h });
        y += 3;
        if (!forPageBreak) box = null;
    }
    const inner = () => box ? { x: PAGE.left + 3, w: W - 6 } : { x: PAGE.left, w: W };

    const sheet = {
        /** Big centered title, and an optional smaller line under it. */
        title(text, sub) {
            const pt = 15;
            room(pt * PT_MM + 6);
            y += pt * PT_MM;
            const s = toAscii(text).slice(0, Math.floor(W / charMm(pt)));
            line(s, pt, PAGE.left + (W - s.length * charMm(pt)) / 2, true);
            y += 2;
            if (sub) {
                const spt = 9;
                for (const l of wrap(sub, Math.floor(W / charMm(spt)))) {
                    y += spt * PT_MM * 1.25;
                    line(l, spt, PAGE.left + (W - l.length * charMm(spt)) / 2, false);
                }
                y += 1;
            }
            y += 4;
            return sheet;
        },
        /** Wrapped text. { pt, bold, center } */
        text(text, o = {}) {
            const pt = o.pt || 9, lh = pt * PT_MM * 1.3, { x, w } = inner();
            for (const l of wrap(text, Math.floor(w / charMm(pt)))) {
                room(lh);
                y += lh;
                line(l || ' ', pt, o.center ? x + (w - l.length * charMm(pt)) / 2 : x, o.bold);
            }
            y += o.after != null ? o.after : 1;
            return sheet;
        },
        /** A long unbroken value (an xpub, a descriptor): broken anywhere, 8.5 pt. */
        mono(text, o = {}) {
            const pt = o.pt || 8.5, lh = pt * PT_MM * 1.35, { x, w } = inner();
            const cols = Math.floor(w / charMm(pt));
            const s = toAscii(text).replace(/[\r\n\t]/g, ' ');   // every space kept: a passphrase must print exactly
            for (let i = 0; i < s.length; i += cols) {
                room(lh);
                y += lh;
                line(s.slice(i, i + cols), pt, x, o.bold);
            }
            y += 1.5;
            return sheet;
        },
        /** "LABEL  value" rows, the labels in a column. */
        pairs(rows, o = {}) {
            const pt = o.pt || 9, lh = pt * PT_MM * 1.35, { x, w } = inner();
            const lw = Math.min(28, Math.max(...rows.map(([k]) => toAscii(k).length))) + 2;
            const cols = Math.floor(w / charMm(pt)) - lw;
            for (const [k, v] of rows) {
                const vals = wrap(v, cols);
                vals.forEach((l, i) => {
                    room(lh);
                    y += lh;
                    if (i === 0) line(toAscii(k).slice(0, lw - 1), pt, x, true);
                    if (l) line(l, pt, x + lw * charMm(pt), false);
                });
            }
            y += 1;
            return sheet;
        },
        /** Numbered words in columns (down each column), large and clear. */
        words(words, o = {}) {
            const pt = o.pt || 11, lh = pt * PT_MM * 1.55, { x, w } = inner();
            const cols = o.cols || (words.length > 12 ? 4 : 3), rows = Math.ceil(words.length / cols), cw = w / cols;
            room(rows * lh + 2);
            for (let r = 0; r < rows; r++) {
                y += lh;
                for (let c = 0; c < cols; c++) {
                    const i = c * rows + r;
                    if (i >= words.length) continue;
                    const num = String(i + 1).padStart(2, ' ') + '.';
                    line(num, pt * 0.8, x + c * cw, false);
                    line(toAscii(words[i]).slice(0, Math.floor((cw - 4 * charMm(pt * 0.8)) / charMm(pt))), pt, x + c * cw + 4 * charMm(pt * 0.8) + 1, true);
                }
            }
            y += 2;
            return sheet;
        },
        /** A centered QR code with a caption under it, or a note if the text is too long for one code. */
        qr(textOrRows, o = {}) {
            const rows = Array.isArray(textOrRows) ? textOrRows : qrRows(textOrRows, encode, o.ecc || 'M');
            if (!rows) {
                return sheet.text(o.tooLong || 'Too long for one printed QR code: use the text above.', { pt: 8 });
            }
            let size = Math.max(10, Math.min(o.size || 50, 150, W - 10));
            size = Math.max(size, Math.min(150, rows.length * 0.45));   // squares at least 0.45 mm
            const capPt = 8, h = size + 4 + (o.caption ? capPt * PT_MM + 2 : 0);
            if (box && h > PAGE.bottom - PAGE.top - 20) size = PAGE.bottom - PAGE.top - 30;
            room(h + 2);
            y += 2;
            const x = PAGE.left + (W - size) / 2;
            items.push({ k: 'q', x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, size: Math.round(size * 100) / 100, m: rows });
            y += size + 2;
            if (o.caption) {
                y += capPt * PT_MM;
                const c = toAscii(o.caption).toUpperCase().slice(0, Math.floor(W / charMm(capPt)));
                line(c, capPt, PAGE.left + (W - c.length * charMm(capPt)) / 2, true);
            }
            y += 3;
            return sheet;
        },
        /** A labelled box around whatever fn() adds. */
        section(label, fn, o) {
            room(18);
            openBox(label, o);
            fn();
            closeBox(false);
            return sheet;
        },
        /** A thin rule across the page. */
        rule() { room(3); y += 1.5; items.push({ k: 'r', x: PAGE.left, y, w: W, h: 0.2 }); y += 1.5; return sheet; },
        gap(mm) { room(mm); y += mm; return sheet; },
        /** Start a new page (e.g. one share per page). */
        page() { if (items && items.length) newPage(); return sheet; },
        /** The finished sheet, as the helper expects it: { pages: [{ items }] }. */
        build() {
            closeBox(false);
            footer();
            const out = pages.filter((p) => p.items.length);
            items = null;
            return { pages: out };
        },
        /** Raw access for special layouts (the SeedQR blank grid). */
        raw(item) { items.push(item); return sheet; },
        get y() { return y; },
        set y(v) { y = v; },
    };
    newPage();
    if (opts.title) sheet.title(opts.title, opts.subtitle);
    return sheet;
}

/** Draw one page of a sheet on a canvas (the preview), at pxPerMm. */
export function drawPage(canvas, page, pxPerMm = 2, paper = { w: 215.9, h: 279.4 }) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    canvas.style.width = paper.w * pxPerMm + 'px';
    canvas.style.height = paper.h * pxPerMm + 'px';
    canvas.width = Math.round(paper.w * pxPerMm * dpr);
    canvas.height = Math.round(paper.h * pxPerMm * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr * pxPerMm, 0, 0, dpr * pxPerMm, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, paper.w, paper.h);
    ctx.fillStyle = '#000';
    for (const it of page.items) {
        if (it.k === 't') {
            ctx.font = (it.b ? 'bold ' : '') + (it.pt * PT_MM) + 'px "Courier New", Courier, monospace';
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = 'left';
            // Courier is 0.6 em wide; squeeze or stretch to the printer's exact width.
            const want = it.s.length * charMm(it.pt), got = ctx.measureText(it.s).width || want;
            ctx.save();
            ctx.translate(it.x, it.y);
            ctx.scale(want / got, 1);
            ctx.fillText(it.s, 0, 0);
            ctx.restore();
        } else if (it.k === 'r') {
            ctx.fillRect(it.x, it.y, it.w, it.h);
        } else if (it.k === 'q') {
            const n = it.m.length, cell = it.size / n;
            for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
                if (it.m[r][c] === '1') ctx.fillRect(it.x + c * cell, it.y + r * cell, cell + 0.02, cell + 0.02);
            }
        }
    }
}

if (typeof window !== 'undefined') {
    window.UsbSheet = Object.freeze({ createSheet, drawPage, toAscii, wrap, qrRows, PAGE });
}
