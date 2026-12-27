// ===========================================================================
// SETTINGS → COLDCARD — send a passphrase (ccpp_*)
// ===========================================================================
// Typing a BIP-39 passphrase on a Coldcard's keys is slow. Here it's typed
// on the computer (twice) or picked from the Passphrase Library, and sent
// over USB (SafeKeepOS.coldcardSendPassphrase → safekeep-coldcard.py
// "passphrase", the same as Coinkite's `ckcc pass`). The Coldcard shows its
// length, shows it on request (2), and switches only on OK; with its Seed
// Vault on it offers to keep the wallet (1). SafeKeep works out the
// fingerprint the passphrase gives with its own seed, and checks it when
// the Coldcard was on that seed. The Passphrase Library is only read here
// (or added to, if asked). Nothing is kept once the panel closes.
var CCPP_RE = /^[\x20-\x7e]{1,99}$/;
var _ccpp = { source: 'type', libPass: '', libErr: false, busy: false };

function _ccppEl(id) { return document.getElementById(id); }

/* The passphrase to send, or '' if not ready. */
function _ccppValue() {
    return _ccpp.source === 'library' ? _ccpp.libPass : _ccppEl('ccpp-pass').value;
}

function _ccppMsg(text, cls) {
    var el = _ccppEl('ccpp-msg');
    el.className = 'ccpp-msg' + (cls ? ' ' + cls : '');
    el.textContent = text || '';
}

/* Why the Coldcard won't take this passphrase, or ''. */
function _ccppProblem(pw) {
    if (!pw) return '';
    if (pw.length > 99) return 'Too long: the Coldcard takes at most 99 characters.';
    if (!CCPP_RE.test(pw)) {
        var bad = Array.from(pw).filter(function (c) { return !/[\x20-\x7e]/.test(c); });
        var shown = bad.slice(0, 5).map(function (c) { return c === '\t' ? 'Tab' : (c === '\n' ? 'a new line' : '“' + c + '”'); }).join(', ');
        return 'The Coldcard can’t take ' + shown + ': only letters, digits, spaces and the symbols on a US keyboard.';
    }
    return '';
}

function ccpp_open() {
    if (_skvDemoActive()) { showStatus('SafeKeep demo: sending a passphrase to a Coldcard works only on the offline vault, run from its USB flash drive.', 'error'); return; }
    _ccppEl('ccpp-panel').hidden = false;
    _ccppEl('ccpp-open-btn').hidden = true;
    ccpp_setSource('type');
    _ccppEl('ccpp-pass').focus();
}

/* Close and forget everything typed or loaded. */
function ccpp_close() {
    if (_ccpp.busy) return;
    ['ccpp-pass', 'ccpp-pass2', 'ccpp-nick'].forEach(function (id) { _ccppEl(id).value = ''; });
    _ccppEl('ccpp-save').checked = false;
    _ccppEl('ccpp-nick-row').hidden = true;
    _ccppEl('ccpp-lib').innerHTML = '';
    _ccpp.libPass = ''; _ccpp.libErr = false;
    ['ccpp-send', 'ccpp-cancel', 'ccpp-pass', 'ccpp-pass2', 'ccpp-lib'].forEach(function (id) { _ccppEl(id).disabled = false; });
    _ccppEl('ccpp-pass').type = 'password'; _ccppEl('ccpp-pass2').type = 'password';
    _ccppEl('ccpp-eye').textContent = 'Show'; _ccppEl('ccpp-eye').setAttribute('aria-pressed', 'false');
    _ccppEl('ccpp-steps').hidden = true;
    _ccppEl('ccpp-result').hidden = true;
    _ccppMsg('');
    _ccppEl('ccpp-count').textContent = '';
    _ccppEl('ccpp-panel').hidden = true;
    _ccppEl('ccpp-open-btn').hidden = false;
}

async function ccpp_setSource(src) {
    _ccpp.source = src;
    _ccpp.libPass = ''; _ccpp.libErr = false;
    document.querySelectorAll('input[name="ccpp-src"]').forEach(function (r) { r.checked = r.value === src; });
    _ccppEl('ccpp-type').hidden = src !== 'type';
    _ccppEl('ccpp-library').hidden = src !== 'library';
    _ccppEl('ccpp-result').hidden = true;
    if (src === 'library') {
        var sel = _ccppEl('ccpp-lib'), os = window.SafeKeepOS, list = [];
        try { list = (os && os.listPassphrases) ? await os.listPassphrases() : []; } catch (_) {}
        sel.innerHTML = '';
        var first = document.createElement('option');
        first.value = ''; first.textContent = list.length ? 'Choose a passphrase…' : 'No passphrases saved in the Passphrase Library';
        sel.appendChild(first);
        list.forEach(function (e) { var o = document.createElement('option'); o.value = e.slug; o.textContent = e.nickname; sel.appendChild(o); });
        sel.disabled = !list.length;
    }
    ccpp_check();
}

async function ccpp_pickLibrary() {
    var slug = _ccppEl('ccpp-lib').value, os = window.SafeKeepOS;
    _ccpp.libPass = ''; _ccpp.libErr = false;
    if (slug && os && os.loadPassphrase) {
        try { var r = await os.loadPassphrase(slug); if (r && r.found) _ccpp.libPass = r.passphrase || ''; } catch (_) {}
        _ccpp.libErr = !_ccpp.libPass;
    }
    ccpp_check();
}

function ccpp_toggleShow() {
    var show = _ccppEl('ccpp-pass').type === 'password';
    _ccppEl('ccpp-pass').type = show ? 'text' : 'password';
    _ccppEl('ccpp-pass2').type = show ? 'text' : 'password';
    _ccppEl('ccpp-eye').textContent = show ? 'Hide' : 'Show';
    _ccppEl('ccpp-eye').setAttribute('aria-pressed', show ? 'true' : 'false');
}

/* Check what's entered; enable Send only when it can go. */
function ccpp_check() {
    var pw = _ccppValue(), ok = !!pw, msg = '', cls = '';
    var typed = _ccpp.source === 'type';
    _ccppEl('ccpp-nick-row').hidden = !(typed && _ccppEl('ccpp-save').checked);
    _ccppEl('ccpp-count').textContent = pw ? pw.length + ' of 99 characters' : '';
    var problem = _ccppProblem(pw);
    if (!typed && _ccpp.libErr) { ok = false; msg = 'That passphrase couldn’t be read from the vault.'; cls = 'bad'; }
    else if (problem) { ok = false; msg = problem; cls = 'bad'; }
    else if (typed && pw && _ccppEl('ccpp-pass2').value && _ccppEl('ccpp-pass2').value !== pw) { ok = false; msg = 'The two entries don’t match.'; cls = 'bad'; }
    else if (typed && pw && _ccppEl('ccpp-pass2').value !== pw) { ok = false; }
    else if (typed && _ccppEl('ccpp-save').checked && !_ccppEl('ccpp-nick').value.trim()) { ok = false; msg = 'Give it a nickname to save it in the Passphrase Library.'; }
    else if (pw && pw !== pw.trim()) { msg = 'It starts or ends with a space. That counts: the Coldcard keeps it.'; cls = 'warn'; }
    _ccppMsg(msg, cls);
    _ccppEl('ccpp-send').disabled = !ok || _ccpp.busy;
}

/* Fingerprint of a seed with a passphrase. */
async function _ccppFingerprint(mnemonic, pw) {
    var seed = await window.BtcMath.bip39.mnemonicToSeed(mnemonic, pw);
    var fp = (window.BtcMath.HDKey.fromMasterSeed(seed).fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase();
    if (seed instanceof Uint8Array) seed.fill(0);
    return fp;
}

async function ccpp_send() {
    var os = window.SafeKeepOS, pw = _ccppValue();
    if (!os || typeof os.coldcardSendPassphrase !== 'function' || !pw || _ccppProblem(pw) || _ccpp.busy) return;
    _ccpp.busy = true;
    // Asked before anything goes to the Coldcard, so the nickname can still be changed.
    var keep = true;
    try {
        if (_ccpp.source === 'type' && _ccppEl('ccpp-save').checked) keep = await _okToReplaceSaved('passphrase', _ccppEl('ccpp-nick').value.trim(), null);
    } catch (_) { keep = false; }
    if (!keep) {
        _ccpp.busy = false;
        ccpp_check();
        _ccppMsg('Nothing was sent or saved. Change the nickname to keep both.', 'warn');
        _ccppEl('ccpp-nick').focus();
        return;
    }
    ['ccpp-send', 'ccpp-cancel', 'ccpp-pass', 'ccpp-pass2', 'ccpp-lib'].forEach(function (id) { _ccppEl(id).disabled = true; });
    _ccppEl('ccpp-result').hidden = true;

    // What SafeKeep expects, from the seed it holds (if any).
    var sess = window.SeedSession && window.SeedSession.get(), base = '', expect = '';
    if (sess && sess.mnemonic) {
        try { base = await _recoveryFingerprint(sess.mnemonic); expect = await _ccppFingerprint(sess.mnemonic, pw); } catch (_) { base = expect = ''; }
    }
    _ccppEl('ccpp-len').textContent = String(pw.length);
    _ccppEl('ccpp-expect').textContent = expect
        ? 'If the Coldcard holds the same seed as SafeKeep (' + base + '), the new wallet’s fingerprint will be ' + expect + '.'
        : '';
    _ccppEl('ccpp-steps').hidden = false;
    _ccppMsg('Sending to the Coldcard… (plugged in, unlocked with its PIN, USB turned on)');

    var r;
    try { r = await os.coldcardSendPassphrase(pw); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }

    var res = _ccppEl('ccpp-result'), html = '';
    if (r && r.ok) {
        var fp = '';
        try { fp = (window.BtcMath.HDKey.fromExtendedKey(r.xpub).fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase(); } catch (_) {}
        if (base && r.xfpBefore === base && expect) {
            html = fp === expect
                ? '&#10004; The Coldcard switched to wallet <strong>' + fp + '</strong>, the one SafeKeep worked out for this passphrase on your seed (' + base + ').'
                : '&#10008; The Coldcard switched to wallet <strong>' + _psbtEscape(fp) + '</strong>, but SafeKeep expected ' + expect + '. Don’t use it: turn the Coldcard off and on to go back to its main wallet, then check the passphrase.';
            res.className = 'ccpp-result ' + (fp === expect ? 'ok' : 'bad');
        } else {
            html = '&#10004; The Coldcard switched to wallet <strong>' + (_psbtEscape(fp) || 'see its screen') + '</strong>' +
                (r.xfpBefore ? ' (from ' + _psbtEscape(r.xfpBefore) + ')' : '') + '. ' +
                (base ? 'It wasn’t on the seed SafeKeep holds (' + base + '), so SafeKeep can’t double-check the fingerprint: compare it with your records.'
                      : 'No seed is loaded in SafeKeep, so it can’t double-check the fingerprint: compare it with your records.');
            res.className = 'ccpp-result ok';
        }
        if (_ccpp.source === 'type' && _ccppEl('ccpp-save').checked && os.savePassphrase) {
            var nick = _ccppEl('ccpp-nick').value.trim(), sv = null;
            try { sv = await os.savePassphrase(nick, pw); } catch (_) {}
            html += (sv && sv.saved) ? ' Saved in the Passphrase Library as “' + _psbtEscape(nick) + '”.' : ' It wasn’t saved in the Passphrase Library.';
        }
        var nick = _ccpp.source === 'library' ? ((_ccppEl('ccpp-lib').selectedOptions[0] || {}).textContent || '')
                 : (_ccppEl('ccpp-save').checked ? _ccppEl('ccpp-nick').value.trim() : '');
        if (fp) html += ' If you kept it in the Coldcard&rsquo;s Seed Vault, it is listed there as <strong>[' + _psbtEscape(fp) + ']</strong> (the Coldcard names entries by fingerprint). To name it, while it is still in use: Seed Vault &rarr; [' + _psbtEscape(fp) + '] &rarr; Rename' +
                       (nick ? ', and type <strong>' + _psbtEscape(nick.slice(0, 40)) + '</strong>' : '') + '.';
        html += ' Keep a written copy of the passphrase: it is needed to recover this wallet anywhere else.';
    } else {
        res.className = 'ccpp-result bad';
        html = _psbtEscape((r && r.error) || 'The passphrase wasn’t sent.');
    }
    pw = '';
    _ccpp.busy = false;
    var resultHtml = html, resultCls = res.className;
    if (r && r.ok) {
        ccpp_close();                 // forget the passphrase
        ccpp_open();
    } else {
        ['ccpp-send', 'ccpp-cancel', 'ccpp-pass', 'ccpp-pass2', 'ccpp-lib'].forEach(function (id) { _ccppEl(id).disabled = false; });
        ccpp_check();
    }
    _ccppEl('ccpp-steps').hidden = true;
    _ccppMsg('');
    res.innerHTML = resultHtml;
    res.className = resultCls;
    res.hidden = false;
}

// ===========================================================================
// SETTINGS → COLDCARD — send a seed (ccsd_*)
// ===========================================================================
// Puts a seed on the Coldcard without typing its words there: one from
// SafeKeep's Seed Vault, or words typed or scanned here. Sent over USB as a
// one-seed plaintext backup with the "temporary" flag
// (SafeKeepOS.coldcardSendSeed → safekeep-coldcard.py "seed"): the Coldcard
// asks to restore it as a temporary seed, shows its fingerprint, and with
// its Seed Vault on offers to keep it. Its own seed is never replaced. The
// Coldcard reports nothing when the user answers, so "Check the Coldcard"
// reads which wallet it is using (coldcardDetect). A Coldcard stores only
// 12, 18 or 24 words.
var CCSD_WORD_COUNTS = [12, 18, 24];
var _ccsd = { source: 'words', boxes: null, scanner: null, list: [], sentFp: '', before: '', busy: false, token: 0 };

function _ccsdEl(id) { return document.getElementById(id); }

function _ccsdMsg(text, cls) {
    var el = _ccsdEl('ccsd-msg');
    el.className = 'ccpp-msg' + (cls ? ' ' + cls : '');
    el.textContent = text || '';
}

/* The words to send (normalized), or ''. */
function _ccsdMnemonic() {
    if (_ccsd.source === 'vault') {
        var e = _ccsd.list[Number(_ccsdEl('ccsd-pick').value)];
        return e ? e.mnemonic : '';
    }
    var w = _ccsd.boxes ? _ccsd.boxes.getWords() : [];
    if (!w.length || w.some(function (x) { return !x; })) return '';
    return w.join(' ').normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
}

async function ccsd_open() {
    if (_skvDemoActive()) { showStatus('SafeKeep demo: sending a seed to a Coldcard works only on the offline vault, run from its USB flash drive.', 'error'); return; }
    _ccsdEl('ccsd-panel').hidden = false;
    _ccsdEl('ccsd-open-btn').hidden = true;
    _ccsdEl('ccsd-steps').hidden = true;
    _ccsdEl('ccsd-result').hidden = true;
    var avail = typeof _svAvailable === 'function' && _svAvailable();
    _ccsd.list = [];
    if (avail) { try { _ccsd.list = await window.SafeKeepOS.loadSeedVault(); } catch (_) { _ccsd.list = []; } }
    _ccsdEl('ccsd-src-vault-label').hidden = !avail;
    var sel = _ccsdEl('ccsd-pick');
    sel.innerHTML = '';
    var first = document.createElement('option');
    first.value = ''; first.textContent = _ccsd.list.length ? 'Choose a seed…' : 'No seeds in SafeKeep’s Seed Vault yet';
    sel.appendChild(first);
    _ccsd.list.forEach(function (e, i) {
        var n = e.mnemonic.split(' ').length, ok = CCSD_WORD_COUNTS.indexOf(n) >= 0;
        var o = document.createElement('option');
        o.value = String(i);
        o.textContent = e.name + ' · ' + n + ' words · ' + e.fingerprint + (ok ? '' : ' (the Coldcard can’t store ' + n + ' words)');
        o.disabled = !ok;
        sel.appendChild(o);
    });
    ccsd_setSource(avail && _ccsd.list.length ? 'vault' : 'words');
}

function ccsd_close() {
    if (_ccsd.busy) return;
    ccsd_stopScan();
    if (_ccsd.boxes) { _ccsd.boxes.destroy(); _ccsd.boxes = null; }
    _ccsdEl('ccsd-pick').innerHTML = '';
    _ccsd.list = []; _ccsd.sentFp = ''; _ccsd.before = '';
    _ccsdMsg('');
    _ccsdEl('ccsd-fp').textContent = '';
    _ccsdEl('ccsd-steps').hidden = true;
    _ccsdEl('ccsd-result').hidden = true;
    _ccsdEl('ccsd-panel').hidden = true;
    _ccsdEl('ccsd-open-btn').hidden = false;
}

function ccsd_setSource(src) {
    _ccsd.source = src;
    document.querySelectorAll('input[name="ccsd-src"]').forEach(function (r) { r.checked = r.value === src; });
    _ccsdEl('ccsd-vault').hidden = src !== 'vault';
    _ccsdEl('ccsd-words').hidden = src !== 'words';
    if (src === 'words' && !_ccsd.boxes) ccsd_setLength(12);
    if (src !== 'words') ccsd_stopScan();
    ccsd_check();
}

function ccsd_setLength(n) {
    _ccsdEl('ccsd-len-12').classList.toggle('active', n === 12);
    _ccsdEl('ccsd-len-24').classList.toggle('active', n === 24);
    var SF = window.ShareFlow;
    if (_ccsd.boxes) { _ccsd.boxes.destroy(); _ccsd.boxes = null; }
    if (SF && SF.createWordBoxes) {
        _ccsd.boxes = SF.createWordBoxes(_ccsdEl('ccsd-grid'), { count: n, wordlist: SF.wordlists.bip39, idPrefix: 'ccsd' });
        _ccsd.boxes.onChange(function () { ccsd_check(); });
    }
    ccsd_check();
}

async function ccsd_startScan() {
    if (!window.SKScanner) { _ccsdMsg('The camera scanner isn’t available.', 'bad'); return; }
    ccsd_stopScan();
    _ccsdEl('ccsd-scan').hidden = false;
    try {
        _ccsd.scanner = SKScanner.create('ccsd-qr-reader', ccsd_stopScan);
        await _ccsd.scanner.start({ fps: 10 }, function (text, binaryData) {
            ccsd_stopScan();
            var words = (typeof sqr_wordsFromScan === 'function') ? sqr_wordsFromScan(text, binaryData) : null;
            if (!words || (words.length !== 12 && words.length !== 24)) { _ccsdMsg('That QR code isn’t a SeedQR.', 'bad'); return; }
            ccsd_setLength(words.length);
            _ccsd.boxes.setWords(words);
            ccsd_check();
        });
    } catch (err) {
        ccsd_stopScan();
        _ccsdMsg('Camera error: ' + (err && err.message ? err.message : err), 'bad');
    }
}

function ccsd_stopScan() {
    if (_ccsd.scanner) { try { _ccsd.scanner.stop(); } catch (_) {} _ccsd.scanner = null; }
    var sc = _ccsdEl('ccsd-scan'); if (sc) sc.hidden = true;
}

/* Is the seed ready to send? Shows its fingerprint. */
async function ccsd_check() {
    var token = ++_ccsd.token, mn = _ccsdMnemonic(), btc = window.BtcMath;
    _ccsdEl('ccsd-send').disabled = true;
    _ccsdEl('ccsd-fp').textContent = '';
    if (!mn) { _ccsdMsg(''); return; }
    var n = mn.split(' ').length;
    if (CCSD_WORD_COUNTS.indexOf(n) < 0) { _ccsdMsg('The Coldcard can store a seed of 12, 18 or 24 words.', 'bad'); return; }
    if (!btc || !btc.bip39.validateMnemonic(mn, btc.wordlist)) { _ccsdMsg('Those words aren’t a valid seed: check them against your backup.', 'bad'); return; }
    var fp = await _recoveryFingerprint(mn);
    if (token !== _ccsd.token) return;
    _ccsdMsg('');
    _ccsdEl('ccsd-fp').textContent = 'Seed fingerprint ' + fp + ' (' + n + ' words). The Coldcard shows the same fingerprint before it loads the seed.';
    _ccsdEl('ccsd-send').disabled = _ccsd.busy;
}

async function ccsd_send() {
    var os = window.SafeKeepOS, mn = _ccsdMnemonic(), btc = window.BtcMath;
    if (!os || typeof os.coldcardSendSeed !== 'function' || !mn || _ccsd.busy) return;
    if (!btc.bip39.validateMnemonic(mn, btc.wordlist)) return;
    _ccsd.busy = true;
    ['ccsd-send', 'ccsd-cancel', 'ccsd-pick'].forEach(function (id) { _ccsdEl(id).disabled = true; });
    _ccsdEl('ccsd-result').hidden = true;
    var fp = await _recoveryFingerprint(mn);
    var svPick = _ccsd.source === 'vault' ? _ccsd.list[Number(_ccsdEl('ccsd-pick').value)] : null;
    var nameSug = svPick ? svPick.name : '';
    var ent = btc.bip39.mnemonicToEntropy(mn, btc.wordlist);
    var hexEnt = Array.from(ent, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    if (ent.fill) ent.fill(0);
    mn = '';
    _ccsdMsg('Sending to the Coldcard… (plugged in, unlocked with its PIN, USB turned on)');
    var r;
    try { r = await os.coldcardSendSeed(hexEnt); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    hexEnt = '';
    _ccsd.busy = false;
    _ccsdMsg('');
    _ccsdEl('ccsd-cancel').disabled = false;
    _ccsdEl('ccsd-pick').disabled = false;
    var res = _ccsdEl('ccsd-result');
    if (r && r.ok) {
        _ccsd.sentFp = fp; _ccsd.before = r.xfpBefore || '';
        if (_ccsd.boxes) _ccsd.boxes.clear();       // the words aren't needed any more
        _ccsdEl('ccsd-pick').value = '';
        _ccsdEl('ccsd-fp').textContent = '';
        _ccsdEl('ccsd-step-fp').textContent = fp;
        _ccsdEl('ccsd-step-fp2').textContent = '[' + fp + ']';
        _ccsdEl('ccsd-step-name-sug').textContent = nameSug ? ', and type ' + nameSug.slice(0, 40) + ' (its name in SafeKeep)' : ' (up to 40 characters)';
        _ccsdEl('ccsd-steps').hidden = false;
        res.hidden = true;
    } else {
        res.className = 'ccpp-result bad';
        res.textContent = (r && r.error) || 'The seed wasn’t sent.';
        res.hidden = false;
        ccsd_check();
    }
}

/* After answering on the Coldcard: which wallet is it using now? */
async function ccsd_verify() {
    var os = window.SafeKeepOS, res = _ccsdEl('ccsd-result'), btn = _ccsdEl('ccsd-verify');
    if (!os || !_ccsd.sentFp) return;
    btn.disabled = true;
    var d;
    try { d = await os.coldcardDetect(); } catch (e) { d = { ok: false, error: String(e && e.message || e) }; }
    btn.disabled = false;
    var html, cls = 'bad';
    if (!d || !d.ok) html = _psbtEscape((d && d.error) || 'No Coldcard found.');
    else if (d.xfp === _ccsd.sentFp) {
        cls = 'ok';
        html = '&#10004; The Coldcard is now using the seed you sent (<strong>' + _psbtEscape(d.xfp) + '</strong>). If you pressed 1, it is in the Coldcard&rsquo;s Seed Vault: after you switch back or turn it off and on, you&rsquo;ll find it there. Keep a written backup of these words too.';
    } else if (d.xfp === _ccsd.before) {
        html = 'The Coldcard is still on its own wallet (' + _psbtEscape(d.xfp) + '), so it hasn&rsquo;t loaded the seed. If it is still asking, answer on its screen, then check again. If you pressed X, send the seed again.';
    } else {
        html = 'The Coldcard is using wallet ' + _psbtEscape(d.xfp) + ', not the seed you sent (' + _psbtEscape(_ccsd.sentFp) + '). Check its screen.';
    }
    res.className = 'ccpp-result ' + cls;
    res.innerHTML = html;
    res.hidden = false;
}

