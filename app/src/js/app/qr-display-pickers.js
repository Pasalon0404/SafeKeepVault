// ============================================================
//  UNIFIED "LOAD FROM CIPHER LIBRARY" MODULE
//
//  Reusable across ALL tools. Each tool provides:
//    - A button that calls lib_openDropdown('targetInputId', 'dropdownId')
//    - A <div id="XXX-lib-dropdown"> container for the rendered list
//
//  When the user picks a passphrase, it is injected into the
//  specified input field. No auto-apply — the user controls when
//  to commit the value via the tool's own derive/apply trigger.
// ============================================================

/**
 * ═══════════════════════════════════════════════════════════════════
 * UNIVERSAL PASSPHRASE VISIBILITY TOGGLE (Sprint 18)
 * Single DRY function used by every tool's Show/Hide button.
 * ═══════════════════════════════════════════════════════════════════
 */

/* Scroll so a QR code or camera view that has just appeared can be seen.
   Does nothing if it is already fully in view, hidden, being printed, or
   if the person is typing (a QR code that redraws as they type must not
   pull the page away from the box they're in). */
function skui_reveal(el) {
    if (!el || !el.getClientRects().length) return;
    if (/\bprinting-/.test(document.body.className)) return;
    var a = document.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || a.isContentEditable ||
              (a.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|range|file)$/i.test(a.type)))) return;
    var r = el.getBoundingClientRect(), vh = window.innerHeight;
    if (r.top >= 0 && r.bottom <= vh) return;
    el.scrollIntoView({ block: r.height > vh ? 'start' : 'center', behavior: 'smooth' });
}

/* Scroll so a panel that has just opened starts at the top of the screen,
   showing as much of it as fits. Nothing moves if it all fits already. */
function skui_revealPanel(el) {
    if (typeof el === 'string') el = document.getElementById(el);
    if (!el || !el.getClientRects().length) return;
    var r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) return;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/* Draw a QR code that may be too dense for a camera to read easily.
   Small codes draw as usual. A dense one (shared/animated-qr.js) gets a bar
   underneath offering to play it as an animated BC-UR QR code, which holds
   the same text in smaller frames; a code too big for any single QR plays
   animated straight away. opts are QRCode.toCanvas options. extra:
   { offer: true } offers the animated version even when the code isn't
   dense (some wallets, Nunchuk among them, only read key exports as BC-UR);
   { note: '…' } replaces the line about which wallets read BC-UR. */
var _skqrState = new WeakMap();
async function skqr_render(canvas, text, opts, extra) {
    if (!canvas || !window.QRCode) return;
    skqr_stop(canvas);
    var ecc = (opts && opts.errorCorrectionLevel) || 'M';
    var dense = !!(window.AnimatedQR && window.AnimatedQR.isDense(text, ecc));
    var st = { text: text, opts: opts || {}, extra: extra || {}, dense: dense, timer: null, frames: null };
    _skqrState.set(canvas, st);
    var fitsOne = true;
    try { window.QRCode.create(text, { errorCorrectionLevel: ecc }); } catch (_) { fitsOne = false; }
    if (dense && !fitsOne) return skqr_play(canvas);
    await window.QRCode.toCanvas(canvas, text, st.opts);
    _skqrStripSize(canvas);
    _skqrBar(canvas, (dense || st.extra.offer) ? 'static' : 'none');
}

/* Play the canvas's current text as animated BC-UR frames. */
function skqr_play(canvas) {
    var st = _skqrState.get(canvas);
    if (!st || !window.AnimatedQR) return;
    skqr_stop(canvas);
    st.frames = window.AnimatedQR.frames(st.text);
    var i = 0;
    var frameOpts = Object.assign({}, st.opts, { errorCorrectionLevel: 'L' });
    function paint() {
        if (!canvas.getClientRects().length) { skqr_stop(canvas); return; }   // tool left or QR hidden
        window.QRCode.toCanvas(canvas, st.frames[i], frameOpts).then(function () { _skqrStripSize(canvas); }, function () {});
        _skqrBar(canvas, 'animated', i + 1, st.frames.length);
        i = (i + 1) % st.frames.length;
    }
    paint();
    st.timer = setInterval(paint, window.AnimatedQR.frameMs);
}

/* Back to the single static QR code. */
function skqr_still(canvas) {
    var st = _skqrState.get(canvas);
    if (st) skqr_render(canvas, st.text, st.opts, st.extra);
}

function skqr_stop(canvas) {
    var st = canvas && _skqrState.get(canvas);
    if (st && st.timer) { clearInterval(st.timer); st.timer = null; }
}

function _skqrStripSize(canvas) {
    try { canvas.style.removeProperty('width'); canvas.style.removeProperty('height'); } catch (_) {}
}

/* The bar under the QR code: hidden, "dense: play animated", or "part i of n". */
function _skqrBar(canvas, mode, part, total) {
    var id = canvas.id + '-skqr-bar';
    var bar = document.getElementById(id);
    if (mode === 'none') { if (bar) bar.style.display = 'none'; return; }
    if (!bar) {
        bar = document.createElement('div');
        bar.id = id;
        bar.className = 'skqr-bar';
        var anchor = canvas.parentElement && /resizer/.test(canvas.parentElement.className) ? canvas.parentElement : canvas;
        anchor.insertAdjacentElement('afterend', bar);
    }
    bar.style.display = 'block';
    if (mode === 'static') {
        var st = _skqrState.get(canvas) || { extra: {} };
        bar.innerHTML = '<span></span> <button type="button" class="skb-btn skqr-btn">Play as animated QR</button><div class="skqr-note"></div>';
        bar.querySelector('span').textContent = st.dense
            ? 'This QR code is dense, and some cameras struggle to read it.'
            : 'This can also play as an animated QR code (BC-UR).';
        bar.querySelector('.skqr-note').textContent = st.extra.note ||
            'Animated QR codes use BC-UR, which Sparrow, Nunchuk, Keystone, BlueWallet and other wallets can scan.';
        bar.querySelector('button').onclick = function () { skqr_play(canvas); };
    } else {
        if (!bar.querySelector('.skqr-part')) {
            bar.innerHTML = '<span>Animated QR (BC-UR): <span class="skqr-part"></span>. Keep the camera on it until your wallet finishes.</span> ' +
                '<button type="button" class="skb-btn skqr-btn">Show as one QR</button>';
            bar.querySelector('button').onclick = function () { skqr_still(canvas); };
        }
        bar.querySelector('.skqr-part').textContent = 'part ' + part + ' of ' + total;
    }
}

/* Called after every QR code is drawn (boot-entry.js). Scrolls to it once
   each time it appears: an animated QR redraws many times a second, and
   the person must be free to scroll away from it. Hiding the QR code
   (its size drops to zero) makes the next appearance scroll again. */
var _skuiQrShown = new WeakSet();
var _skuiQrHideWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(function (entries) {
    entries.forEach(function (e) {
        if (!e.target.getClientRects().length) { _skuiQrShown.delete(e.target); _skuiQrHideWatch.unobserve(e.target); }
    });
}) : null;
function skui_onQrDrawn(canvas) {
    if (!canvas || typeof canvas.getClientRects !== 'function') return;
    // A screen can ask not to be pulled to its QR code (the PSBT Signer, while
    // the next signer's buttons above it matter more).
    if (canvas.dataset && canvas.dataset.skuiNoReveal === '1') return;
    setTimeout(function () {   // the code that drew it may show its box just after
        if (!canvas.getClientRects().length || _skuiQrShown.has(canvas)) return;
        _skuiQrShown.add(canvas);
        if (_skuiQrHideWatch) _skuiQrHideWatch.observe(canvas);
        skui_reveal(canvas);
    }, 60);
}

/**
 * Toggle a passphrase input between password (redacted) and text (visible).
 * Updates the companion button label to "Show" or "Hide".
 * @param {string} inputId — the passphrase <input> element ID
 * @param {string} btnId   — the toggle <button> element ID
 */
function skui_toggleVis(inputId, btnId) {
    var input = document.getElementById(inputId);
    var btn   = document.getElementById(btnId);
    if (!input || !btn) return;
    if (input.type === 'password') {
        input.type = 'text';
        btn.textContent = 'Hide';
    } else {
        input.type = 'password';
        btn.textContent = 'Show';
    }
}

/* (privacyMaskToggle / privacyMaskReset removed — replaced by the
   .skb-seed-accordion component below. Every seed-phrase display
   across the suite now uses the accordion pattern instead of the
   blur-toggle pattern these helpers used to drive.) */

/* ═══════════════════════════════════════════════════════════════════
 * SEED ACCORDION — reusable expand/collapse seed display
 * ═══════════════════════════════════════════════════════════════════
 *
 * Shared helpers for the .skb-seed-accordion CSS component (defined
 * near the top of the page <style>). Each tool's
 * seed display wraps its existing `.bip85-out-grid` in the accordion
 * shell with a unique wrapper id (e.g. `arm-seed-accordion`); the
 * inner grid keeps its existing id (`arm-seed-grid` etc.) so the
 * tool's render code that targets the grid by id continues to work
 * without modification.
 *
 * The collapsed view shows the LAST WORD of the seed phrase plus the
 * fingerprint, in a single horizontal row, so the user can recognize
 * which seed is loaded without having to expand. The expanded view
 * shows the full grid exactly as before.
 *
 * Tool integration is two lines:
 *   1. Wrap the existing grid in the accordion shell HTML (see the
 *      template comment in the .skb-seed-accordion CSS block).
 *   2. After the tool renders its grid AND knows the fingerprint,
 *      call seedAccordionRefreshSummary(accordionId, fingerprint).
 *      The helper auto-extracts the last word from the grid by
 *      reading the last `.bip85-out-word` cell, so no per-tool
 *      word-tracking is required.
 */

/**
 * Toggle a seed accordion between collapsed and expanded.
 * Called from the toggle button's inline onclick.
 */
function seedAccordionToggle(accordionId) {
    var el = document.getElementById(accordionId);
    if (!el) return;
    var isCollapsed = el.getAttribute('data-collapsed') !== '0';
    el.setAttribute('data-collapsed', isCollapsed ? '0' : '1');
    var toggle = el.querySelector('.skb-seed-accordion__toggle');
    if (toggle) toggle.setAttribute('aria-expanded', isCollapsed ? 'true' : 'false');
}

/**
 * Refresh the collapsed-state summary row for an accordion. Reads the
 * last word from whatever the tool just rendered into the inner grid
 * (no per-tool word tracking needed). The fingerprint argument is
 * optional — pass undefined to leave the existing fingerprint text
 * untouched (useful when a tool re-renders the grid but the FP didn't
 * change), or pass a string to update it.
 *
 * @param {string} accordionId — id of the .skb-seed-accordion wrapper
 * @param {string} [fingerprint] — 8-hex (or display string) for the FP slot
 */
function seedAccordionRefreshSummary(accordionId, fingerprint) {
    var el = document.getElementById(accordionId);
    if (!el) return;

    // Extract the last word from the inner grid's last cell. We read
    // `.bip85-out-word` because that's the cell-content class shared
    // by every grid in the suite (BIP-85, XOR, Shamir, SeedQR, Seed
    // Management). If the grid is empty, show an em-dash placeholder.
    var grid = el.querySelector('.bip85-out-grid');
    var lastWord = '';
    if (grid) {
        var cells = grid.querySelectorAll('.bip85-out-word');
        if (cells.length > 0) {
            lastWord = (cells[cells.length - 1].textContent || '').trim();
        }
    }
    var lastWordEl = el.querySelector('[data-role="last-word"]');
    if (lastWordEl) lastWordEl.textContent = lastWord || '—';

    if (typeof fingerprint === 'string') {
        var fpEl = el.querySelector('[data-role="fingerprint"]');
        if (fpEl) fpEl.textContent = fingerprint || '--------';
    }
}

/**
 * Convenience: refresh the summary from a mnemonic alone (no cached
 * fingerprint needed). Derives the BIP-32 root fingerprint from the
 * mnemonic — using the standard `mnemonicToSeed → HDKey.fromMasterSeed
 * → root.fingerprint` chain — and hands it to seedAccordionRefreshSummary.
 *
 * This is what every tool's grid-render function calls: a single
 * line that updates both the last-word slot (auto-read from the grid)
 * and the fingerprint slot (computed from the mnemonic argument).
 * No per-tool fingerprint plumbing needed.
 *
 * Async because BIP-39 seed derivation runs PBKDF2 under the hood;
 * the helper kicks off the derivation and updates the accordion
 * when the FP resolves. The last-word slot updates synchronously
 * via the inner call so the visible part of the summary never
 * lags the grid render.
 */
async function seedAccordionRefreshSummaryFromMnemonic(accordionId, mnemonic) {
    // Sync last-word update first so the visible summary updates
    // immediately even if FP derivation is slow.
    seedAccordionRefreshSummary(accordionId);
    if (!mnemonic || typeof mnemonic !== 'string') return;
    var BM = window.BtcMath || {};
    if (!BM.bip39 || !BM.HDKey) return;
    try {
        var seedBytes = await BM.bip39.mnemonicToSeed(mnemonic.trim(), '');
        var root = BM.HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
        var fp = root.fingerprint.toString(16).padStart(8, '0').toLowerCase();
        // Zero the seed buffer — defensive memory hygiene matching
        // the pattern used elsewhere in the file.
        if (seedBytes instanceof Uint8Array) seedBytes.fill(0);
        seedAccordionRefreshSummary(accordionId, fp);
    } catch (e) {
        // Bad mnemonic / lib unavailable — leave the FP slot at its
        // previous value (likely '--------' on a fresh accordion).
    }
}

/**
 * Collapse every seed accordion on the page. Called by showState() on
 * tool navigation so the collapsed view is always the starting state
 * when the user enters a tool — matches the original privacy-mask
 * "always-hidden-on-arrival" behavior.
 */
function seedAccordionResetAll() {
    var nodes = document.querySelectorAll('.skb-seed-accordion');
    for (var i = 0; i < nodes.length; i++) {
        nodes[i].setAttribute('data-collapsed', '1');
        var toggle = nodes[i].querySelector('.skb-seed-accordion__toggle');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
    }
}

/*
 * ═══════════════════════════════════════════════════════════════════
 * UNIFIED PASSPHRASE LIBRARY MODULE
 * ═══════════════════════════════════════════════════════════════════
 */

/**
 * Open (or toggle) the Library dropdown for a specific input field.
 * @param {string} inputId — the <input> element to populate on selection
 * @param {string} dropdownId — the dropdown container div id
 */
async function lib_openDropdown(inputId, dropdownId) {
    var dropdown = document.getElementById(dropdownId);
    if (!dropdown) return;

    // Toggle visibility
    if (dropdown.style.display !== 'none') {
        dropdown.style.display = 'none';
        return;
    }
    dropdown.style.display = 'block';
    dropdown.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">Loading...</div>';

    var os = window.SafeKeepOS;
    if (!os || !os.listPassphrases) {
        dropdown.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">OS bridge unavailable</div>';
        return;
    }

    var entries = await os.listPassphrases();
    if (!entries || entries.length === 0) {
        dropdown.innerHTML = '<div style="font-size: 0.8125rem; color: var(--skb-text-dim); padding: 0.5rem 0; text-align: center;">You have no passphrases saved. Create one in the Passphrase Library.</div>';
        // Auto-dismiss the empty-state toast after 4s (resets on re-trigger)
        skui_autoHideDropdown(dropdownId, 4000);
        return;
    }

    var html = '';
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var escaped = typeof _cipherEscape === 'function' ? _cipherEscape(e.nickname) : e.nickname;
        var masked = typeof _cipherEscape === 'function' ? _cipherEscape(e.masked) : e.masked;
        html += '<button type="button" onclick="lib_pick(\'' + inputId + '\', \'' + dropdownId + '\', \'' + e.slug.replace(/'/g, "\\'") + '\')" ' +
            'style="display: block; width: 100%; text-align: left; padding: 0.45rem 0.5rem; margin-bottom: 0.2rem; ' +
            'background: transparent; border: 1px solid var(--skb-border); border-radius: 3px; cursor: pointer; color: var(--skb-text); font-size: 0.8125rem;">' +
            '<strong>' + escaped + '</strong>' +
            '<div style="font-size: 0.6875rem; color: var(--skb-text-dim); margin-top: 0.1rem; font-family: var(--skb-mono);">' + masked + '</div>' +
            '</button>';
    }
    dropdown.innerHTML = html;
}

/**
 * Handle a selection from the Library dropdown.
 * Loads the raw passphrase and injects it into the target input.
 */
// Per input id: the exact passphrase last loaded into it from the Library.
var _ppFromLibrary = {};

async function lib_pick(inputId, dropdownId, slug) {
    var os = window.SafeKeepOS;
    if (!os || !os.loadPassphrase) return;

    var result = await os.loadPassphrase(slug);
    if (!result.found) {
        showStatus('Passphrase not found: ' + slug, 'error');
        return;
    }

    var input = document.getElementById(inputId);
    if (input) {
        input.value = result.passphrase;
        _ppFromLibrary[inputId] = result.passphrase;   // checked against the written copy when it was saved
        // Fire oninput so the tool's own handler picks up the change
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    var dropdown = document.getElementById(dropdownId);
    if (dropdown) dropdown.style.display = 'none';

    showStatus('Passphrase loaded from Library: ' + (typeof _cipherEscape === 'function' ? _cipherEscape(result.nickname) : result.nickname), 'success');
}


