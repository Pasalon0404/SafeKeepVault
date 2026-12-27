/* A tool's header description: show two lines and a "More about this
   tool" link when it is longer (extra paragraphs are folded in too).
   Runs when the tool is shown, since hidden text can't be measured; once
   per tool. */
function skui_compactHero(toolEl) {
    var hero = toolEl && toolEl.querySelector('.tool-hero');
    if (!hero || hero.getAttribute('data-compact') === '1') return;
    var descs = hero.querySelectorAll('.tool-hero-desc');
    if (!descs.length) return;
    var first = descs[0];
    if (!first.getClientRects().length) return;
    hero.setAttribute('data-compact', '1');
    first.classList.add('skb-clamped');
    var longer = first.scrollHeight > first.clientHeight + 2 || descs.length > 1;
    if (!longer) { first.classList.remove('skb-clamped'); return; }
    var rest = Array.prototype.slice.call(descs, 1);
    rest.forEach(function (d) { d.hidden = true; });
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool-hero-more';
    btn.textContent = 'More about this tool';
    btn.setAttribute('aria-expanded', 'false');
    btn.onclick = function () {
        var open = btn.getAttribute('aria-expanded') !== 'true';
        first.classList.toggle('skb-clamped', !open);
        rest.forEach(function (d) { d.hidden = !open; });
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.textContent = open ? 'Less' : 'More about this tool';
    };
    var after = descs[descs.length - 1];
    after.parentNode.insertBefore(btn, after.nextSibling);
}

// Restore persisted UI scale preset on first load. The pre-paint
// bootstrap at the top of the file stashes the resolved scale on
// documentElement[data-ui-scale]; we lift it onto body.style.zoom
// here now that body exists, and sync the segmented-control state.
document.addEventListener('DOMContentLoaded', skui_initUiScale);


// ---- UI Audio Engine ----------------------------------------------------
// Tactile audio feedback for hover + click on interactive controls.
// Wholly self-contained: every sound is synthesized on the fly via the
// Web Audio API rather than loaded from a sample file, so the air-gapped
// boot.html stays a single document with no base64-bloated audio assets.
//
//   Hover  → triangle "tick" at 480 Hz, ~30 ms exponential decay.
//            Triangle gives a slightly hollow timbre that reads as a
//            UI tick rather than a tone. Quiet by design — you should
//            barely register it consciously. (Originally 2400 Hz,
//            dropped to 1000 in task #163, then to 480 in task #164;
//            each step pushed the tick deeper into a register the
//            small laptop speakers can actually project.)
//   Click  → sine "pop" with a downward pitch sweep, 320 Hz → 160 Hz
//            over ~60 ms. The lower fundamental and the sweep give the
//            heavier "thock" feel of a mechanical key, immediately
//            distinguishable from the hover tick. (Originally 700 → 380
//            Hz — dropped per task #163 to land in the warmer low-mid
//            band requested.)
//
// AudioContext is lazily constructed on the first user gesture (Chrome's
// autoplay policy blocks pre-gesture playback). A master GainNode sits in
// front of `destination` so the user-visible mute toggle and volume
// slider in Device Options can attenuate everything in one place.
//
// Preferences (enabled, volume) persist via localStorage with the same
// try/catch silent-fail convention used by skui_setUiScale().
var skui_audio = (function () {
    var ctx        = null;
    var masterGain = null;
    var enabled    = true;
    var volume     = 0.5;
    var unlocked   = false;
    var lastHoverTarget   = null;
    var lastHoverTime     = 0;
    var HOVER_THROTTLE_MS = 120;  // suppress retriggers when skating across adjacent buttons

    // ---- Persisted prefs (best-effort; kiosk may block writes) ----
    try {
        var raw = localStorage.getItem('safekeepUiAudio');
        if (raw) {
            var p = JSON.parse(raw);
            if (typeof p.enabled === 'boolean') enabled = p.enabled;
            if (typeof p.volume  === 'number')  volume  = Math.max(0, Math.min(1, p.volume));
        }
    } catch (e) { /* noop */ }

    function _persist() {
        try {
            localStorage.setItem('safekeepUiAudio',
                JSON.stringify({ enabled: enabled, volume: volume }));
        } catch (e) { /* noop */ }
    }

    function _ensureCtx() {
        if (ctx) return ctx;
        try {
            var AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return null;
            ctx        = new AC();
            masterGain = ctx.createGain();
            masterGain.gain.value = enabled ? volume : 0;
            masterGain.connect(ctx.destination);
        } catch (e) {
            ctx = null;
        }
        return ctx;
    }

    function _unlock() {
        if (unlocked) return;
        var c = _ensureCtx();
        if (!c) return;
        if (c.state === 'suspended') {
            c.resume().then(function () { unlocked = true; })
                      .catch(function () { /* user gestureless context — ignore */ });
        } else {
            unlocked = true;
        }
    }

    function setVolume(v) {
        volume = Math.max(0, Math.min(1, parseFloat(v) || 0));
        if (masterGain && ctx) {
            masterGain.gain.setValueAtTime(enabled ? volume : 0, ctx.currentTime);
        }
        _persist();
        _syncControls();
    }

    function setEnabled(on) {
        enabled = !!on;
        if (masterGain && ctx) {
            masterGain.gain.setValueAtTime(enabled ? volume : 0, ctx.currentTime);
        }
        _persist();
        _syncControls();
    }

    function _hoverTick() {
        if (!enabled) return;
        var c = _ensureCtx();
        if (!c || c.state !== 'running' || !masterGain) return;
        var t   = c.currentTime;
        var osc = c.createOscillator();
        var g   = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(480, t); // ↓ from 2400 → 1000 → 480 — soft, deep tick
        // Per-tick envelope — low ceiling so the hover reads as a faint
        // tick rather than a beep. exponentialRampToValueAtTime can't
        // start from 0, hence the 0.0001 floor.
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.06,   t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
        osc.connect(g).connect(masterGain);
        osc.start(t);
        osc.stop(t + 0.045);
    }

    function _clickPop() {
        if (!enabled) return;
        var c = _ensureCtx();
        if (!c || c.state !== 'running' || !masterGain) return;
        var t   = c.currentTime;
        var osc = c.createOscillator();
        var g   = c.createGain();
        osc.type = 'sine';
        // Pitch sweep gives the snappy "thock"
        // ↓ from 700 → 380 Hz; the lower band reads as a heavier pop
        osc.frequency.setValueAtTime(320, t);
        osc.frequency.exponentialRampToValueAtTime(160, t + 0.06);
        // Slightly louder than the hover, longer tail
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.18,   t + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.10);
        osc.connect(g).connect(masterGain);
        osc.start(t);
        osc.stop(t + 0.12);
    }

    // ---- Element classification --------------------------------------
    // Selector list of "interactive but not a real <button>" elements
    // that still need hover/click feedback. Kept as a single string so
    // it's easy to extend if more clickable <div>s show up.
    //
    //   .dash-fingerprint-badge — dashboard fingerprint button (acts
    //       as the Lock Vault shortcut; already carries role="button"
    //       but listed explicitly for safety + intent).
    //   #sidebar-seed-status   — sidebar fingerprint indicator shown in
    //       the top-left of every tool view. It's a clickable <div>
    //       wired via inline onclick="showState('state-dashboard')"
    //       with NO role="button", so it would otherwise be invisible
    //       to the audio dispatcher.
    //   #sidebar-seed-fp       — the fingerprint text node nested inside
    //       sidebar-seed-status. The ancestor walk normally lifts the
    //       hover up to its parent, but listing the inner element too
    //       makes the intent self-documenting and survives any future
    //       restructuring of the sidebar block.
    var _AUDIO_EXTRA_SELECTOR =
        '[role="button"], [role="checkbox"], [role="radio"], '       +
        '.dash-fingerprint-badge, #sidebar-seed-status, #sidebar-seed-fp';

    function _isInteractive(el) {
        if (!el || el.nodeType !== 1) return false;
        var tag = el.tagName;
        if (tag === 'BUTTON' || tag === 'SUMMARY') return true;
        if (tag === 'A' && el.classList &&
            (el.classList.contains('skb-btn') || el.classList.contains('btn'))) return true;
        if (tag === 'INPUT') {
            var t = (el.type || '').toLowerCase();
            return t === 'checkbox' || t === 'radio';
        }
        if (el.matches && el.matches(_AUDIO_EXTRA_SELECTOR)) return true;
        return false;
    }

    function _findInteractiveAncestor(el) {
        while (el && el.nodeType === 1 && el !== document.body) {
            if (_isInteractive(el)) return el;
            el = el.parentNode;
        }
        return null;
    }

    function _shouldSkip(el) {
        // Don't fire feedback on the audio controls themselves — the
        // user is configuring audio, not interacting with the UI.
        if (!el) return true;
        return el.id === 'settings-audio-toggle' || el.id === 'settings-audio-volume';
    }

    // ---- Event delegation -------------------------------------------
    function _onMouseOver(e) {
        var target = _findInteractiveAncestor(e.target);
        if (!target || _shouldSkip(target)) return;
        // mouseover bubbles even when moving between children of the
        // same interactive element — suppress those.
        var related = e.relatedTarget;
        if (related && target.contains(related)) return;
        // Throttle to avoid retriggering on rapid back-and-forth
        // between adjacent buttons (mouse skating across a toolbar).
        var now = performance.now();
        if (target === lastHoverTarget && (now - lastHoverTime) < HOVER_THROTTLE_MS) return;
        lastHoverTarget = target;
        lastHoverTime   = now;
        _hoverTick();
    }

    function _onClick(e) {
        // First-click unlock for the autoplay policy.
        if (!unlocked) _unlock();
        var target = _findInteractiveAncestor(e.target);
        if (!target || _shouldSkip(target)) return;
        _clickPop();
    }

    // ---- Settings UI sync -------------------------------------------
    function _syncControls() {
        var toggle = document.getElementById('settings-audio-toggle');
        var slider = document.getElementById('settings-audio-volume');
        var label  = document.getElementById('settings-audio-volume-label');
        if (toggle) toggle.checked = enabled;
        if (slider) {
            slider.value    = String(Math.round(volume * 100));
            slider.disabled = !enabled;
        }
        if (label) label.textContent = enabled ? Math.round(volume * 100) + '%' : 'MUTED';
    }

    function init() {
        // Bind delegation in capture phase so feedback fires for
        // every interactive element regardless of where it sits in
        // the DOM, including elements added dynamically later.
        document.addEventListener('mouseover', _onMouseOver, true);
        document.addEventListener('click',     _onClick,     true);

        // Unlock on first user gesture (covers keyboard users too).
        var unlockOnce = function () {
            _unlock();
            window.removeEventListener('pointerdown', unlockOnce, true);
            window.removeEventListener('keydown',     unlockOnce, true);
        };
        window.addEventListener('pointerdown', unlockOnce, true);
        window.addEventListener('keydown',     unlockOnce, true);

        // Reflect persisted prefs into the Device Options controls.
        _syncControls();
    }

    return {
        init:       init,
        // The hover tick, for a QR chunk read by SKScanner. Same mute and
        // volume as every other UI sound.
        scanTick:   _hoverTick,
        setEnabled: setEnabled,
        setVolume:  setVolume,
        isEnabled:  function () { return enabled; },
        getVolume:  function () { return volume; }
    };
})();

document.addEventListener('DOMContentLoaded', function () { skui_audio.init(); });


