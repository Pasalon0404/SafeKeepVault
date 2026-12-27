// ---- Screen brightness (skbright_*) ----
// Device Options → Screen Brightness and the ☀ slider in Draw my SeedQR's
// light box dim the picture in software on every screen
// (SafeKeepOS.setBrightness → the Brightness Watcher's xrandr), so they
// work on any computer; 100 % is the screen's own brightness. The level is
// kept in localStorage `safekeepBrightness` (a Device Options key, so it's
// saved in the vault and set again at the next start).
// The light box opens at 100 % and also asks for the hardware backlight at
// full (best effort; not every screen has one). Its slider is for that
// light box only: closing it puts back the saved level and the backlight.
// The keyboard's brightness keys step the hardware backlight (best effort).
var SKBRIGHT_KEY = 'safekeepBrightness';
var _skbrightLightbox = false;

function _skbrightSaved() {
    var v = NaN;
    try { v = parseInt(localStorage.getItem(SKBRIGHT_KEY), 10); } catch (_) {}
    return (v >= 30 && v <= 100) ? v : 100;
}

function _skbrightShow(n) {
    document.querySelectorAll('.skbright-range').forEach(function (r) { if (Number(r.value) !== n) r.value = n; });
    document.querySelectorAll('.skbright-label').forEach(function (l) { l.textContent = n + '%'; });
}

function _skbrightApply(n) {
    var os = window.SafeKeepOS;
    if (os && typeof os.setBrightness === 'function') os.setBrightness(n);
}

/* Device Options opened: show the saved level. */
function skbright_refresh() { if (!_skbrightLightbox) _skbrightShow(_skbrightSaved()); }

function skbright_set(v) {
    var n = Math.max(30, Math.min(100, Math.round(Number(v) || 0)));
    _skbrightApply(n);
    if (!_skbrightLightbox) { try { localStorage.setItem(SKBRIGHT_KEY, String(n)); } catch (_) {} }
    _skbrightShow(n);
}

/* The light box opens (true) at full brightness, or closes (false). */
function skbright_lightbox(open) {
    if (_skbrightLightbox === !!open) return;
    _skbrightLightbox = !!open;
    var os = window.SafeKeepOS;
    if (os && typeof os.lightboxBacklight === 'function') os.lightboxBacklight(!!open);
    var n = open ? 100 : _skbrightSaved();
    _skbrightApply(n);
    _skbrightShow(n);
}

(function _skbrightInit() {
    // The keyboard's brightness keys reach the page as BrightnessUp / BrightnessDown.
    document.addEventListener('keydown', function (e) {
        if (e.key !== 'BrightnessUp' && e.key !== 'BrightnessDown') return;
        var os = window.SafeKeepOS;
        if (!os || typeof os.stepBrightness !== 'function') return;
        e.preventDefault();
        os.stepBrightness(e.key === 'BrightnessUp' ? 1 : -1);
    }, true);
    // At start: dim to the saved level again (the screen starts at 100 %).
    function start() {
        var n = _skbrightSaved();
        if (n < 100) _skbrightApply(n);
        _skbrightShow(n);
    }
    if (document.readyState === 'complete') setTimeout(start, 1500);
    else window.addEventListener('load', function () { setTimeout(start, 1500); });
})();

