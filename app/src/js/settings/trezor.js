// ===========================================================================
// SETTINGS → TREZOR — passphrase protection, erase, recover (tzx_*)
// ===========================================================================
// SafeKeepOS.trezorSetPassphraseProtection / trezorWipe / trezorRecover run
// in the Trezor helper, which asks its questions through a dialog channel:
// 'button' (confirm on the Trezor's screen), 'pin' (the blank grid, by
// position: _tzPinAsk), 'matrix' (advanced recovery: a blank grid matching
// the Trezor's screen, by position: _tzxAskMatrix) and 'word' (one word,
// typed or clicked: only for a Seed Vault seed, "Quicker"). The Trezor
// must have no seed (erase it first). Erasing needs the fingerprint the
// user saw, typed confirmation, and the Trezor's own confirmation.
var _tzx = { busy: false, boxes: null, wordResolve: null, gridResolve: null, typed: 0 };

function _tzxPanel(html) {
    var p = document.getElementById('tzx-panel');
    p.innerHTML = html;
    p.hidden = !html;
    return p;
}
function _tzxMsg(text, cls) {
    var el = document.getElementById('tzx-msg');
    if (el) { el.className = 'ccpp-msg' + (cls ? ' ' + cls : ''); el.textContent = text || ''; }
}
function _tzxBusy(on) {
    _tzx.busy = on;
    ['tzx-pp-btn', 'tzx-wipe-btn', 'tzx-recover-btn'].forEach(function (id) { var b = document.getElementById(id); if (b) b.disabled = on; });
}
function tzx_close() {
    if (_tzx.busy) return;
    _tzx.recWords = null; _tzx.svList = []; _tzx.gridResolve = null;
    if (_tzx.boxes) { _tzx.boxes.destroy(); _tzx.boxes = null; }
    _tzxPanel('');
}

/* Answer the Trezor's questions (see the dialog channel above). */
function _tzxOnQuestion(q) {
    if (q.need === 'button') {
        _tzxMsg(q.step === 'safety_checks'
            ? 'Look at the Trezor: it asks to relax its safety checks until it restarts. Confirm on its screen (or cancel there).'
            : 'Look at the Trezor: confirm on its screen (or cancel there).');
        return null;
    }
    if (q.need === 'pin') {
        _tzxMsg(q.kind === 'new_first' ? 'Choose a new PIN on the grid.' : q.kind === 'new_second' ? 'Repeat the new PIN on the grid.' : 'Enter the Trezor’s PIN on the grid.');
        return _tzPinAsk(q.kind).then(function (r) { return (r && r.ok && r.positions) ? { positions: r.positions } : { cancel: true }; });
    }
    if (q.need === 'word') return _tzxAskWord();
    if (q.need === 'matrix') return _tzxAskMatrix(q);
    return null;
}

/* ---- Trezor Tools on the welcome screen (Temporary Session) ----
   The Trezor section of Device Options, moved into an overlay (the way
   Import from a COLDCARD Backup opens over the Dashboard), and put back on close. */
var _tzxHome = null;
function tzx_openTools() {
    var sec = document.getElementById('settings-trezor-section');
    if (!sec || document.getElementById('tzx-overlay')) return;
    if (!_tzxHome) _tzxHome = { parent: sec.parentNode, next: sec.nextSibling };
    var ov = document.createElement('div');
    ov.id = 'tzx-overlay';
    ov.className = 'ccb-import-overlay';
    var box = document.createElement('div');
    box.className = 'skb-card';
    box.style.cssText = 'max-width: 46rem; margin: 2rem auto; padding: 1.25rem;';
    var close = document.createElement('button');
    close.type = 'button'; close.className = 'skb-btn'; close.id = 'tzx-overlay-close';
    close.textContent = 'Close'; close.style.cssText = 'float: right;';
    close.onclick = tzx_closeTools;
    box.appendChild(close);
    box.appendChild(sec);
    ov.appendChild(box);
    document.body.appendChild(ov);
    try { tzSettingsRefresh(); } catch (_) {}
}
function tzx_closeTools() {
    if (_tzx.busy) return;
    tzx_close();
    var sec = document.getElementById('settings-trezor-section');
    var ov = document.getElementById('tzx-overlay');
    if (sec && _tzxHome) _tzxHome.parent.insertBefore(sec, _tzxHome.next);
    if (ov) ov.remove();
}

/* ---- Passphrase protection ---- */
async function tzx_passphrase() {
    var os = window.SafeKeepOS;
    if (_tzx.busy || !os || typeof os.trezorSetPassphraseProtection !== 'function') return;
    if (_skvDemoActive()) { showStatus('SafeKeep demo: Trezor tools work only on the offline vault, run from its USB flash drive.', 'error'); return; }
    _tzxPanel('<div class="ccpp-msg" id="tzx-msg"></div>');
    _tzxBusy(true);
    var d = await tzEnsureUnlocked(function (t) { _tzxMsg(t); });
    _tzxBusy(false);
    if (!d || !d.ok) { _tzxMsg((d && d.error) || 'No Trezor found.', 'bad'); return; }
    var on = !!d.passphrase_protection;
    _tzxPanel('<p style="margin: 0 0 0.6rem;">Passphrase protection is <strong>' + (on ? 'on' : 'off') + '</strong> on this Trezor (' + _psbtEscape(d.xfp || '') + '). ' +
        (on ? 'It then asks for a passphrase each time it opens, and SafeKeep can sign with its passphrase wallets.' : 'Turn it on to use passphrase wallets on the Trezor (SafeKeep can then send the passphrase when signing).') + '</p>' +
        '<div class="ccpp-row" style="gap: 0.5rem;"><button type="button" class="skb-btn skb-btn--primary" id="tzx-pp-go" onclick="tzx_passphraseSet(' + (on ? 'false' : 'true') + ')">Turn it ' + (on ? 'off' : 'on') + '</button>' +
        '<button type="button" class="skb-btn" onclick="tzx_close()">Cancel</button></div><div class="ccpp-msg" id="tzx-msg"></div>');
}

async function tzx_passphraseSet(enable) {
    var os = window.SafeKeepOS;
    if (_tzx.busy) return;
    _tzxBusy(true);
    var go = document.getElementById('tzx-pp-go'); if (go) go.disabled = true;
    _tzxMsg('Sending the change to the Trezor…');
    var r;
    try { r = await os.trezorSetPassphraseProtection(enable, _tzxOnQuestion); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    _tzxBusy(false);
    if (r && r.ok) _tzxMsg('✔ Passphrase protection is now ' + (r.passphrase_protection ? 'on' : 'off') + '.' + (r.changed === false ? ' (It already was.)' : ''), 'ok');
    else { _tzxMsg((r && r.error) || 'The setting was not changed.', 'bad'); if (go) go.disabled = false; }
}

/* ---- Erase ---- */
function tzx_openWipe() {
    if (_tzx.busy) return;
    if (_skvDemoActive()) { showStatus('SafeKeep demo: Trezor tools work only on the offline vault, run from its USB flash drive.', 'error'); return; }
    _tzxPanel('<p style="margin: 0 0 0.5rem; color: var(--skb-danger);"><strong>Erasing removes the seed, PIN and settings from the Trezor.</strong> Any coins it holds can then be recovered only from its recovery words.</p>' +
        '<label class="ccpp-check"><input type="checkbox" id="tzx-wipe-have" onchange="tzx_wipeCheck()"> I have this Trezor’s recovery words, or I want to erase it anyway</label>' +
        '<label class="ccpp-label" for="tzx-wipe-type">Type ERASE to confirm</label>' +
        '<div class="ccpp-row"><input type="text" id="tzx-wipe-type" autocomplete="off" spellcheck="false" oninput="tzx_wipeCheck()"></div>' +
        '<div class="ccpp-row" style="gap: 0.5rem; margin-top: 0.6rem;"><button type="button" class="skb-btn" style="border-color: var(--skb-danger); color: var(--skb-danger);" id="tzx-wipe-go" disabled onclick="tzx_wipe()">Erase the Trezor</button>' +
        '<button type="button" class="skb-btn" onclick="tzx_close()">Cancel</button></div><div class="ccpp-msg" id="tzx-msg"></div>');
}
function tzx_wipeCheck() {
    var ok = document.getElementById('tzx-wipe-have').checked && document.getElementById('tzx-wipe-type').value.trim().toUpperCase() === 'ERASE';
    document.getElementById('tzx-wipe-go').disabled = !ok || _tzx.busy;
}
async function tzx_wipe() {
    var os = window.SafeKeepOS;
    if (_tzx.busy || !os || typeof os.trezorWipe !== 'function') return;
    _tzxBusy(true);
    document.getElementById('tzx-wipe-go').disabled = true;
    // Which Trezor: its fingerprint (after unlocking), or none if it has no seed yet.
    var d = await tzEnsureUnlocked(function (t) { _tzxMsg(t); });
    var xfp = '';
    if (d && d.ok) xfp = d.xfp || '';
    else if (!(d && d.status === 'no_seed')) { _tzxBusy(false); _tzxMsg((d && d.error) || 'No Trezor found.', 'bad'); tzx_wipeCheck(); return; }
    _tzxMsg(xfp ? 'Erasing Trezor ' + xfp + '…' : 'Erasing the Trezor (it has no seed)…');
    var r;
    try { r = await os.trezorWipe(xfp, _tzxOnQuestion); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    _tzxBusy(false);
    if (r && r.ok) {
        _tzxMsg('✔ The Trezor ' + (xfp ? '(' + xfp + ') ' : '') + 'is erased. Set it up again with Recover from Words, or with Trezor Suite.', 'ok');
        try { await tzSettingsRefresh(); } catch (_) {}
    } else { _tzxMsg((r && r.error) || 'Nothing was erased.', 'bad'); tzx_wipeCheck(); }
}

/* ---- Recover from words ---- */
async function tzx_openRecover() {
    if (_tzx.busy) return;
    if (_skvDemoActive()) { showStatus('SafeKeep demo: Trezor tools work only on the offline vault, run from its USB flash drive.', 'error'); return; }
    // Seeds from SafeKeep's Seed Vault (a Trezor takes 12, 18 or 24 words).
    _tzx.svList = [];
    if (typeof _svAvailable === 'function' && _svAvailable()) {
        try { _tzx.svList = (await window.SafeKeepOS.loadSeedVault()).filter(function (e) { return [12, 18, 24].indexOf(e.mnemonic.split(' ').length) >= 0; }); } catch (_) { _tzx.svList = []; }
    }
    var sv = _tzx.svList;
    _tzxPanel('<p style="margin: 0 0 0.5rem;">Sets up a Trezor that has <strong>no seed</strong> (erase it first) from recovery words. It then has a new PIN.</p>' +
        '<p class="ccpp-note" style="margin: 0 0 0.5rem;"><strong>Advanced recovery:</strong> for each word, the Trezor shows a grid of letter ranges on its own screen, then a few words. You click the same spot on SafeKeep’s blank grid, 4 clicks per word. Only the spot you click reaches this computer, never the word.</p>' +
        '<div class="ccpp-src" role="radiogroup" aria-label="Where the words come from">' +
            '<label><input type="radio" name="tzx-src" value="type" checked onchange="tzx_recSource()"> From a paper backup</label>' +
            (sv.length ? '<label><input type="radio" name="tzx-src" value="vault" onchange="tzx_recSource()"> From SafeKeep’s Seed Vault</label>' : '') + '</div>' +
        '<div id="tzx-rec-type"><div class="ccpp-src" role="radiogroup" aria-label="Number of words">' +
            [12, 18, 24].map(function (n) { return '<label><input type="radio" name="tzx-words" value="' + n + '"' + (n === 24 ? ' checked' : '') + '> ' + n + ' words</label>'; }).join('') + '</div></div>' +
        (sv.length ? '<div id="tzx-rec-vault" hidden><label class="ccpp-label" for="tzx-rec-pick">Seed</label><div class="ccpp-row"><select id="tzx-rec-pick">' +
            '<option value="">Choose a seed…</option>' + sv.map(function (e, i) { return '<option value="' + i + '">' + _psbtEscape(e.name) + ' · ' + e.mnemonic.split(' ').length + ' words · ' + _psbtEscape(e.fingerprint) + '</option>'; }).join('') +
            '</select></div>' +
            '<div class="ccpp-src" role="radiogroup" aria-label="How to give the words" style="flex-direction: column; align-items: flex-start;">' +
                '<label><input type="radio" name="tzx-method" value="advanced" checked> Advanced recovery: SafeKeep shows each word, you click its spot on the grid</label>' +
                '<label><input type="radio" name="tzx-method" value="words"> Quicker: click the words</label></div>' +
            '<p class="ccpp-note">Quicker: the Trezor asks for the words in a scrambled order. Click the number it shows; it also asks for a few words that aren’t in the seed (decoys): type those. This computer then sees the words, which adds no risk here, since SafeKeep already holds this seed: each word passes briefly through this vault on the flash drive (encrypted, then erased), where the seed is stored. For 12 or 18 words, the Trezor first asks you to relax its safety checks (confirm on its screen); they go back to Strict when you unplug it.</p></div>' : '') +
        '<label class="ccpp-check"><input type="checkbox" id="tzx-rec-pp"> Turn on passphrase protection too</label>' +
        '<div class="ccpp-row" style="gap: 0.5rem; margin-top: 0.6rem;"><button type="button" class="skb-btn skb-btn--primary" id="tzx-rec-go" onclick="tzx_recover()">Start Recovery</button>' +
        '<button type="button" class="skb-btn" id="tzx-rec-cancel" onclick="tzx_close()">Cancel</button></div>' +
        '<div id="tzx-grid" class="tzx-grid-box" hidden>' +
            '<div class="tzx-grid-head" id="tzx-grid-head"></div>' +
            '<div class="tzx-grid-word" id="tzx-grid-word" hidden></div>' +
            '<p class="ccpp-note" id="tzx-grid-help"></p>' +
            '<div class="tzx-grid" id="tzx-grid-keys" role="group" aria-label="Blank grid, matching the Trezor’s screen"></div>' +
            '<div class="ccpp-row" style="gap: 0.5rem; margin-top: 0.5rem;"><button type="button" class="skb-btn" id="tzx-grid-back" onclick="tzx_gridPick(\'back\')">Back One Step</button>' +
            '<button type="button" class="skb-btn" onclick="tzx_gridCancel()">Cancel Recovery</button></div></div>' +
        '<div id="tzx-word" hidden style="margin-top: 0.75rem;"><label class="ccpp-label" for="tzxw-word-0">Give the word the Trezor’s screen asks for</label>' +
            '<div id="tzx-word-chips" class="tzx-chips" hidden></div><div id="tzx-word-grid"></div>' +
            '<div class="ccpp-row" style="gap: 0.5rem; margin-top: 0.5rem;"><button type="button" class="skb-btn skb-btn--primary" id="tzx-word-next" onclick="tzx_wordNext()">Next</button>' +
            '<button type="button" class="skb-btn" onclick="tzx_wordCancel()">Cancel Recovery</button></div>' +
            '<div class="ccpp-note" id="tzx-word-count"></div></div>' +
        '<div class="ccpp-msg" id="tzx-msg"></div>');
}

/* ---- Advanced recovery: the blank grid ----
   The Trezor One shows, for each word, 3 grids of letter ranges and then up
   to 6 words (in 2 columns), in a shuffled layout on its own screen. Its
   buttons are laid out like a number pad (7 8 9 on top); in the 2-column
   grid the middle and right of a row are the same button. Only the
   position goes back ("1"-"9", or "back"). */
function _tzxAskMatrix(q) {
    var box = document.getElementById('tzx-grid');
    if (!box) return Promise.resolve({ cancel: true });
    var six = Number(q.layout) === 6, w = Number(q.word) || 1, of = Number(q.of) || 0, level = Number(q.level) || 0;
    var words = _tzx.recWords || [];
    box.hidden = false;
    document.getElementById('tzx-grid-head').textContent = 'Word ' + w + (of ? ' of ' + of : '') + ' · step ' + (level + 1) + ' of 4';
    var wEl = document.getElementById('tzx-grid-word');
    wEl.hidden = !words[w - 1];
    wEl.textContent = words[w - 1] || '';
    document.getElementById('tzx-grid-help').textContent = six
        ? 'The Trezor now shows a few words. Click the spot where it shows ' + (words[w - 1] ? '“' + words[w - 1] + '”' : 'your word') + '.'
        : 'On the Trezor’s screen, find the box whose range holds ' + (words[w - 1] ? '“' + words[w - 1] + '”' : 'your word') + ', and click the same spot here.';
    var rows = six ? [[7, 9], [4, 6], [1, 3]] : [[7, 8, 9], [4, 5, 6], [1, 2, 3]];
    var keys = document.getElementById('tzx-grid-keys');
    keys.className = 'tzx-grid' + (six ? ' tzx-grid--six' : '');
    keys.innerHTML = rows.map(function (r) { return r.map(function (d) { return '<button type="button" class="tzx-grid-key" data-pos="' + d + '" aria-label="Row ' + (3 - Math.floor((d - 1) / 3)) + ', ' + (six ? (d % 3 === 1 ? 'left' : 'right') : ['left', 'middle', 'right'][(d - 1) % 3]) + '" onclick="tzx_gridPick(\'' + d + '\')"></button>'; }).join(''); }).join('');
    document.getElementById('tzx-grid-back').disabled = (w === 1 && level === 0);
    _tzxMsg('Look at the Trezor’s screen and click the matching spot.');
    return new Promise(function (resolve) { _tzx.gridResolve = resolve; });
}
function tzx_gridPick(p) {
    var r = _tzx.gridResolve; if (!r) return;
    _tzx.gridResolve = null;
    document.getElementById('tzx-grid-keys').innerHTML = '';
    _tzxMsg('Sent. Waiting for the Trezor…');
    r({ position: String(p) });
}
function tzx_gridCancel() {
    var r = _tzx.gridResolve; _tzx.gridResolve = null;
    var g = document.getElementById('tzx-grid'); if (g) g.hidden = true;
    if (r) r({ cancel: true });
}
document.addEventListener('keydown', function (e) {
    if (!_tzx.gridResolve || document.querySelector('.tz-pin-overlay.visible')) return;
    if (/^[1-9]$/.test(e.key)) { e.preventDefault(); tzx_gridPick(Number(e.key) % 3 === 2 && document.querySelector('.tzx-grid--six') ? String(Number(e.key) + 1) : e.key); }
    else if (e.key === 'Backspace' && !document.getElementById('tzx-grid-back').disabled) { e.preventDefault(); tzx_gridPick('back'); }
});

function tzx_recSource() {
    var v = (document.querySelector('input[name="tzx-src"]:checked') || {}).value;
    document.getElementById('tzx-rec-type').hidden = v === 'vault';
    var vb = document.getElementById('tzx-rec-vault'); if (vb) vb.hidden = v !== 'vault';
}

/* Click a numbered word of the chosen Seed Vault seed: it fills the box. */
function tzx_pickChip(i) {
    var words = _tzx.recWords || [];
    var input = document.getElementById('tzxw-word-0');
    if (!input || !words[i]) return;
    input.value = words[i];
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    _tzxMsg('Word ' + (i + 1) + ' filled in. Check it is the word the Trezor asks for, then Next.');
}

function _tzxAskWord() {
    var box = document.getElementById('tzx-word');
    if (!box) return Promise.resolve({ cancel: true });
    box.hidden = false;
    var SF = window.ShareFlow;
    if (_tzx.boxes) { _tzx.boxes.destroy(); _tzx.boxes = null; }
    if (SF && SF.createWordBoxes) _tzx.boxes = SF.createWordBoxes(document.getElementById('tzx-word-grid'), { count: 1, wordlist: SF.wordlists.bip39, idPrefix: 'tzxw' });
    document.getElementById('tzx-word-count').textContent = 'Words given so far: ' + _tzx.typed + '. The Trezor decides the order and when it is done.';
    var chips = document.getElementById('tzx-word-chips'), words = _tzx.recWords || [];
    chips.hidden = !words.length;
    chips.innerHTML = words.map(function (w, i) { return '<button type="button" class="tzx-chip" onclick="tzx_pickChip(' + i + ')"><b>' + (i + 1) + '</b> ' + _psbtEscape(w) + '</button>'; }).join('');
    _tzxMsg('Type the word the Trezor shows, then Next.');
    setTimeout(function () { var i = document.getElementById('tzxw-word-0'); if (i) { i.focus(); i.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); tzx_wordNext(); } }; } }, 50);
    return new Promise(function (resolve) { _tzx.wordResolve = resolve; });
}
function tzx_wordNext() {
    var w = _tzx.boxes ? (_tzx.boxes.getWords()[0] || '') : '';
    var bip = window.ShareFlow && window.ShareFlow.wordlists && window.ShareFlow.wordlists.bip39;
    if (!w || (bip && bip.indexOf(w) < 0)) { _tzxMsg('That isn’t a word from the recovery word list. Check the Trezor’s screen.', 'bad'); return; }
    var r = _tzx.wordResolve; _tzx.wordResolve = null;
    _tzx.typed += 1;
    if (_tzx.boxes) _tzx.boxes.clear();
    document.getElementById('tzx-word').hidden = true;
    _tzxMsg('Sent. Waiting for the Trezor…');
    if (r) r({ word: w });
}
function tzx_wordCancel() {
    var r = _tzx.wordResolve; _tzx.wordResolve = null;
    if (_tzx.boxes) _tzx.boxes.clear();
    document.getElementById('tzx-word').hidden = true;
    if (r) r({ cancel: true });
}

async function tzx_recover() {
    var os = window.SafeKeepOS;
    if (_tzx.busy || !os || typeof os.trezorRecover !== 'function') return;
    var n = Number((document.querySelector('input[name="tzx-words"]:checked') || {}).value || 24);
    var method = 'advanced';   // words from paper: always the grid (the computer never sees them)
    _tzx.recWords = null;
    if ((document.querySelector('input[name="tzx-src"]:checked') || {}).value === 'vault') {
        var e = (_tzx.svList || [])[Number((document.getElementById('tzx-rec-pick') || {}).value)];
        if (!e || !document.getElementById('tzx-rec-pick').value) { _tzxMsg('Choose a seed from SafeKeep’s Seed Vault.', 'bad'); return; }
        _tzx.recWords = e.mnemonic.split(' ');
        n = _tzx.recWords.length;
        method = ((document.querySelector('input[name="tzx-method"]:checked') || {}).value === 'words') ? 'words' : 'advanced';
    }
    var pp = document.getElementById('tzx-rec-pp').checked;
    _tzxBusy(true); _tzx.typed = 0;
    ['tzx-rec-go', 'tzx-rec-cancel'].forEach(function (id) { document.getElementById(id).disabled = true; });
    document.querySelectorAll('input[name="tzx-words"], input[name="tzx-src"], input[name="tzx-method"], #tzx-rec-pick, #tzx-rec-pp').forEach(function (i) { i.disabled = true; });
    _tzxMsg('Starting recovery on the Trezor… (plugged in by USB)');
    var r;
    try { r = await os.trezorRecover(n, pp, _tzxOnQuestion, method); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    _tzxBusy(false);
    if (_tzx.boxes) { _tzx.boxes.destroy(); _tzx.boxes = null; }
    _tzx.recWords = null;
    var chipsEl = document.getElementById('tzx-word-chips'); if (chipsEl) chipsEl.innerHTML = '';
    var wb = document.getElementById('tzx-word'); if (wb) wb.hidden = true;
    _tzx.gridResolve = null;
    var gb = document.getElementById('tzx-grid'); if (gb) gb.hidden = true;
    ['tzx-rec-go', 'tzx-rec-cancel'].forEach(function (id) { var b = document.getElementById(id); if (b) b.disabled = false; });
    document.querySelectorAll('input[name="tzx-words"], input[name="tzx-src"], input[name="tzx-method"], #tzx-rec-pick, #tzx-rec-pp').forEach(function (i) { i.disabled = false; });
    if (r && r.ok) {
        _tzxMsg('✔ Recovered. The Trezor’s fingerprint is ' + (r.xfp || '?') + (r.passphrase_protection ? ', with passphrase protection on' : '') +
            '. Check it matches your wallet, then pair it again (Pair Trezor above).' +
            (r.safety_checks_relaxed ? ' First unplug the Trezor and plug it back in: that puts its safety checks back to Strict.' : ''), 'ok');
        try { await tzSettingsRefresh(); } catch (_) {}
    } else {
        _tzxMsg((r && r.error) || 'The recovery did not finish.', 'bad');
    }
}

