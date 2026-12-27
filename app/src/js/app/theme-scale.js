// Dashboard session elapsed-time clock was removed from the Command
// Center. No setInterval tick remains — nothing to clean up.

// ---- Universal Theme Engine ----
// Dependency-free dark/light toggle. Uses [data-theme="light"] on <html>
// to stay compatible with design-system.css variable swaps.
// Persists to localStorage so the flash-prevention <script> in <head> can
// restore the theme before first paint.
function skui_toggleTheme() {
    var html = document.documentElement;
    var isLight = html.getAttribute('data-theme') === 'light';
    var next = isLight ? 'dark' : 'light';

    if (next === 'light') {
        html.setAttribute('data-theme', 'light');
    } else {
        html.removeAttribute('data-theme');
    }

    // Persist
    try { localStorage.setItem('safekeepTheme', next); } catch (e) { /* kiosk may block */ }

    // Update toggle glyph
    skui_syncThemeGlyph();
}

// ------------------------------------------------------------------
// UI SCALE — Device display scaling preset
// ------------------------------------------------------------------
// Handles the four preset scale factors exposed by the
// // DISPLAY SCALING section in Device Options: 0.8, 1, 1.25, 1.5.
//
// The UI is resized via `document.body.style.zoom` rather than CSS
// `transform: scale()`. Rationale:
//
//   - `zoom` reflows the layout, so scrollbars, fixed elements, and
//     modals (including the PSBT signer overlays) behave naturally.
//     `transform: scale()` on the body would leave the document
//     flow at the original size, producing phantom scrollbars and
//     broken hit-testing on anything positioned absolutely.
//
//   - Chromium implements `zoom` deterministically; this is the
//     same mechanism Chromium's own View > Zoom menu uses.
//
// The selected scale is persisted to localStorage under the key
// `safekeepUiScale`. A matching restore call runs in the tiny
// pre-paint bootstrap block at the top of this file so the preset
// is applied before first render and the UI never flashes at the
// wrong size on soft reload.
//
// Valid scale values are gated through a whitelist — we never pass
// an arbitrary number to the DOM, so a tampered localStorage entry
// can only ever produce "1" (the default).
// Eight-step scale ladder: 50% / 67% / 75% / 80% / 90% / 100% / 110% / 125%.
// Whitelist gating means a tampered localStorage value can only ever fall
// back to 1 (Standard).
var _SKB_UI_SCALE_VALID = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25];

function skui_setUiScale(scale) {
    var s = parseFloat(scale);
    if (isNaN(s) || _SKB_UI_SCALE_VALID.indexOf(s) === -1) {
        s = 1;
    }

    // Apply immediately. `zoom` is a CSS property on most engines
    // and a style property on Chromium — setting it on body.style
    // works in both.
    try {
        document.body.style.zoom = String(s);
    } catch (e) { /* extremely unlikely */ }

    // Mirror the active scale onto documentElement[data-ui-scale]
    // so any selector (or future analytics) can read it without
    // round-tripping through localStorage. The pre-paint bootstrap
    // sets this attribute too, but only at first paint — once the
    // user clicks a different scale preset that initial value goes
    // stale unless we re-sync here.
    try {
        document.documentElement.setAttribute('data-ui-scale', String(s));
    } catch (e) { /* noop */ }

    // Persist for soft-reload. Kiosk/private-browsing contexts may
    // throw on write; fail silently.
    try {
        localStorage.setItem('safekeepUiScale', String(s));
    } catch (e) { /* kiosk may block */ }

    // Sync the segmented-control pressed state.
    skui_syncUiScaleButtons(s);

    // Sidebar-fit recompute. Changing the scale shifts the
    // (1100 * scale) breakpoint, so even on a viewport that didn't
    // change size the sidebar layout may need to flip on or off.
    // Without this call the user would have to resize the window
    // to get the layout to update after toggling a scale preset.
    skui_updateSidebarFit();
}

function skui_syncUiScaleButtons(activeScale) {
    var btns = document.querySelectorAll('.skb-scale-btn');
    if (!btns || !btns.length) return;
    for (var i = 0; i < btns.length; i++) {
        var btn = btns[i];
        var val = parseFloat(btn.getAttribute('data-scale'));
        var isActive = (val === activeScale);
        btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    }
}

function skui_initUiScale() {
    // Read the persisted preference. Default to 1 (Standard) on any
    // read error or unknown value.
    var raw = null;
    try { raw = localStorage.getItem('safekeepUiScale'); } catch (e) { raw = null; }
    var s = parseFloat(raw);
    if (isNaN(s) || _SKB_UI_SCALE_VALID.indexOf(s) === -1) {
        s = 1;
    }

    // Apply to body (the pre-paint bootstrap may have already set
    // this; reapplying is idempotent and ensures body.style.zoom is
    // always in sync with what the selector will render).
    try { document.body.style.zoom = String(s); } catch (e) { /* noop */ }

    // Mirror onto documentElement so attribute selectors stay
    // accurate even if the bootstrap fell back to "1" because
    // localStorage was unreadable at pre-paint time.
    try { document.documentElement.setAttribute('data-ui-scale', String(s)); } catch (e) { /* noop */ }

    // Sync the segmented-control highlight to match.
    skui_syncUiScaleButtons(s);

    // Re-evaluate the sidebar-fit class now that body exists and
    // we have the canonical scale value. The bootstrap set this
    // class pre-paint when localStorage was readable; rerun here
    // to cover the kiosk-blocks-localStorage path where the
    // bootstrap silently fell back to scale=1 and the class would
    // otherwise reflect the wrong threshold.
    skui_updateSidebarFit();
}

// ------------------------------------------------------------------
// SIDEBAR-FIT REACTIVE — keeps html.skb-sidebar-fits in sync with
// the available scaled horizontal space.
// ------------------------------------------------------------------
// The persistent dashboard sidebar layout (see the PHASE 3 block in
// the stylesheet) is gated on the `html.skb-sidebar-fits` class,
// not on a media query. The class is true when the *scaled* layout
// fits in the raw viewport — i.e.
//
//     window.innerWidth >= 1100 * activeUiScale
//
// 1100 is the unscaled width at which the sidebar layout was
// designed to look right (Dashboard ≈ 280px + Tool ≈ 800px + gaps).
// `body.style.zoom = s` shrinks rendered content by `s`× but does
// NOT change what the viewport reports to JS or to @media queries,
// so the threshold has to be multiplied by `s`.
//
// Why a class instead of a media query: media queries cannot
// consume CSS custom properties, so we can't write
//   @media (min-width: calc(1100px * var(--scale)))
// and we'd otherwise need a separate @media block per preset
// (eight presets × three layout blocks = 24 duplicated rules).
//
// Called from: skui_setUiScale (after a preset click),
// skui_initUiScale (on DOMContentLoaded), and the resize listener
// registered below. Idempotent — safe to call as often as needed.
function skui_updateSidebarFit() {
    // Determine the active scale. We prefer body.style.zoom since
    // that is what is actually rendering on screen; fall back to
    // documentElement[data-ui-scale] (set by the bootstrap before
    // body existed); fall back to 1 if neither is meaningful.
    var s = 1;
    try {
        var rawZoom = (document.body && document.body.style.zoom) || '';
        var z = parseFloat(rawZoom);
        if (!isNaN(z) && z > 0) {
            s = z;
        } else {
            var attr = document.documentElement.getAttribute('data-ui-scale');
            var a = parseFloat(attr);
            if (!isNaN(a) && a > 0) s = a;
        }
    } catch (e) { /* keep s = 1 */ }

    // Sanity floor — paranoia against a corrupted scale that would
    // collapse the threshold and force the layout on at any width
    // (which would shove the tool pane off-screen on a phone).
    if (!(s >= 0.25 && s <= 4)) s = 1;

    var fits = window.innerWidth >= (1100 * s);
    var cls = document.documentElement.classList;
    if (fits) {
        cls.add('skb-sidebar-fits');
    } else {
        cls.remove('skb-sidebar-fits');
    }
}

// Recompute on viewport resize so users dragging the kiosk window
// (or rotating a tablet) get the right layout immediately. Direct
// listener — no debounce — because xrandr/window-manager resize
// events are coarse already and the only work is one classList
// toggle.
window.addEventListener('resize', skui_updateSidebarFit);

function skui_syncThemeGlyph() {
    var btn = document.getElementById('dash-theme-btn');
    if (!btn) return;
    var isLight = document.documentElement.getAttribute('data-theme') === 'light';
    // ◧ = half-black square (dark mode indicator), ◨ = half-white square (light mode indicator)
    btn.innerHTML = isLight ? '&#9640;' : '&#9681;';
    btn.title = isLight ? 'Switch to dark mode' : 'Switch to light mode';
}

// Sync glyph on first load (theme may already be set by flash-prevention script)
document.addEventListener('DOMContentLoaded', skui_syncThemeGlyph);

