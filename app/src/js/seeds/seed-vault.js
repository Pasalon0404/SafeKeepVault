// ---- Seed Vault (sv_*) ----
// ======================================================================
// Other seeds kept in the vault beside the master seed (COLDCARD calls
// this its Seed Vault). Managed in Seed Management (#sv-card); switched to
// from the Dashboard (the Seed Vault button). Stored by SafeKeepOS.saveSeedVault →
// the OS Seed Vault Watcher → seeds/seed-vault.json. Off in a Temporary
// Session and on a flash drive set not to keep the seed.
//
// A stored seed in use is a normal session seed labelled
// "Seed Vault: <name>" (SeedSession), with default: false. Unlike a
// temporary seed it doesn't lock SafeKeep down: notes, saved wallets and
// Encrypted Backup belong to the vault, not to a seed. Any applied BIP-39
// passphrase is cleared on every switch. Back to Master Seed reads
// master-seed.json again (SafeKeepOS.reloadMasterSeed).
// ======================================================================
var SV_PREFIX = 'Seed Vault: ';
var _svList = [];         // the stored seeds, as last loaded
var _svUnreadable = false;   // the last load failed: _svList may be out of date
var _svBoxes = null;      // word boxes of the Add form
var _svScanner = null;
var _svAddTemp = false;   // the Add form keeps the temporary seed loaded now
var _svOpen = null;       // { i, mode: 'words' | 'delete' | 'rename' } for one row

function sv_activeName() {
    var sess = window.SeedSession && window.SeedSession.get();
    var label = sess && sess.label;
    return (typeof label === 'string' && label.indexOf(SV_PREFIX) === 0) ? label.slice(SV_PREFIX.length) : '';
}

function _svAvailable() {
    var os = window.SafeKeepOS;
    return !!(os && typeof os.seedVaultAvailable === 'function' && os.seedVaultAvailable());
}

async function _svLoad() {
    var os = window.SafeKeepOS;
    var list = (_svAvailable() && typeof os.loadSeedVault === 'function') ? await os.loadSeedVault() : [];
    // A failed read isn't an empty Seed Vault: keep the list as last loaded.
    _svUnreadable = _svAvailable() && !!(os.vaultListUnreadable && os.vaultListUnreadable('seeds'));
    if (!_svUnreadable) _svList = list;
    return _svList;
}

function _svStatus(text, cls) {
    var el = document.getElementById('sv-status');
    if (!el) return;
    el.className = 'sv-status' + (cls ? ' ' + cls : '');
    el.textContent = text || '';
}

function _svEsc(t) { return String(t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

async function _svSave(list, okMsg) {
    var os = window.SafeKeepOS;
    var res = await os.saveSeedVault(list, _svList);
    if (res && res.changed) { _svOpen = null; await sv_render(); }
    if (!res || !res.saved) { _svStatus((res && res.error) || 'The Seed Vault wasn’t saved.', 'bad'); return false; }
    _svList = list;
    if (okMsg) _svStatus(okMsg, 'ok');
    sv_refreshSwitcher();
    return true;
}

/* Seed Management's Seed Vault card. */
async function sv_render() {
    var card = document.getElementById('sv-card');
    if (!card) return;
    var off = document.getElementById('sv-off');
    var temp = typeof _isEphemeralBoot === 'function' && _isEphemeralBoot();
    var os = window.SafeKeepOS;
    var kept = !(os && typeof os.isSeedKept === 'function') || os.isSeedKept() !== false;
    var avail = _svAvailable();
    off.hidden = avail;
    off.textContent = temp ? 'A Temporary Session has no vault, so the Seed Vault is off.'
        : (!kept ? 'This flash drive is set not to keep seeds (Device Options → Seed storage), so the Seed Vault is off.' : '');
    document.getElementById('sv-main-actions').hidden = !avail;
    if (!avail) { document.getElementById('sv-list').innerHTML = ''; document.getElementById('sv-count').textContent = ''; sv_closeAdd(); return; }
    await _svLoad();
    document.getElementById('sv-keep-temp-btn').hidden = !(_vaultVolatile && !temp && window.SeedSession && window.SeedSession.get());
    document.getElementById('sv-count').textContent = _svUnreadable ? '' : _svList.length + ' of 20';
    document.getElementById('sv-add-btn').disabled = _svUnreadable || _svList.length >= 20;
    document.getElementById('sv-keep-temp-btn').disabled = _svUnreadable;
    var active = sv_activeName();
    var rows = _svList.map(function (e, i) {
        var open = _svOpen && _svOpen.i === i ? _svOpen.mode : '';
        var h = '<div class="sv-row"><div class="sv-row-head"><span class="sv-row-name">' + _svEsc(e.name) + '</span>' +
            (active === e.name ? '<span class="sv-row-inuse">IN USE</span>' : '') +
            '<span class="sv-row-meta">' + e.mnemonic.split(' ').length + ' words · ' + _svEsc(e.fingerprint) + (e.added ? ' · added ' + _svEsc(e.added.slice(0, 10)) : '') + '</span>' +
            '<span class="sv-row-btns">' +
                (active === e.name ? '' : '<button type="button" class="skb-btn skb-btn--primary" onclick="sv_use(' + i + ')">Use</button>') +
                '<button type="button" class="skb-btn" onclick="sv_openRow(' + i + ', \'rename\')">Rename</button>' +
                '<button type="button" class="skb-btn" onclick="sv_openRow(' + i + ', \'' + (open === 'words' ? '' : 'confirm-words') + '\')">' + (open === 'words' ? 'Hide words' : 'Show words') + '</button>' +
                '<button type="button" class="skb-btn" onclick="sv_openRow(' + i + ', \'delete\')">Delete</button>' +
            '</span></div>';
        if (open === 'confirm-words') {
            h += '<div class="sv-confirm">Show the words of ' + _svEsc(e.name) + '? Make sure nobody and no camera can see the screen. <button type="button" class="skb-btn skb-btn--primary" onclick="sv_openRow(' + i + ', \'words\')">Show</button><button type="button" class="skb-btn" onclick="sv_openRow(-1)">Cancel</button></div>';
        } else if (open === 'words') {
            h += '<div class="sv-words">' + e.mnemonic.split(' ').map(function (w, k) { return '<span><b>' + (k + 1) + '</b>' + _svEsc(w) + '</span>'; }).join('') + '</div>';
        } else if (open === 'delete') {
            h += '<div class="sv-confirm">Delete ' + _svEsc(e.name) + ' from the Seed Vault? Without a written backup of its words, that wallet is lost. <button type="button" class="skb-btn" style="border-color: var(--skb-danger); color: var(--skb-danger);" onclick="sv_delete(' + i + ')">Delete</button><button type="button" class="skb-btn" onclick="sv_openRow(-1)">Cancel</button></div>';
        } else if (open === 'rename') {
            h += '<div class="sv-rename"><input type="text" id="sv-rename-' + i + '" maxlength="40" value="' + _svEsc(e.name) + '" aria-label="New name" onkeydown="if (event.key === \'Enter\') sv_rename(' + i + ')"><button type="button" class="skb-btn skb-btn--primary" onclick="sv_rename(' + i + ')">Save</button><button type="button" class="skb-btn" onclick="sv_openRow(-1)">Cancel</button></div>';
        }
        return h + '</div>';
    });
    if (_svUnreadable) rows.unshift('<div class="sv-confirm" role="alert">The Seed Vault couldn’t be read, so this list may be incomplete. Your seeds haven’t been changed. <button type="button" class="skb-btn" onclick="sv_render()">Try again</button></div>');
    document.getElementById('sv-list').innerHTML = rows.length ? rows.join('') : '<p class="sv-row-meta">No seeds in the Seed Vault yet.</p>';
    if (_svOpen && _svOpen.mode === 'rename') { var ri = document.getElementById('sv-rename-' + _svOpen.i); if (ri) ri.focus(); }
}

function sv_openRow(i, mode) {
    _svOpen = (i >= 0 && mode) ? { i: i, mode: mode } : null;
    _svStatus('');
    sv_render();
}

function _svNameOk(name, exceptIndex) {
    if (!name) return 'Give the seed a name.';
    if (name.length > 40) return 'Use a name of at most 40 characters.';
    if (/[\x00-\x1f\x7f]/.test(name)) return 'The name has characters that can’t be used.';
    for (var k = 0; k < _svList.length; k++) {
        if (k !== exceptIndex && _svList[k].name.toLowerCase() === name.toLowerCase()) return 'A seed in the Seed Vault already has that name.';
    }
    return '';
}

async function sv_rename(i) {
    var e = _svList[i]; if (!e) return;
    var name = (document.getElementById('sv-rename-' + i).value || '').trim();
    var bad = _svNameOk(name, i);
    if (bad) { _svStatus(bad, 'bad'); return; }
    var wasActive = sv_activeName() === e.name;
    var list = _svList.map(function (x, k) { return k === i ? Object.assign({}, x, { name: name }) : x; });
    if (await _svSave(list, 'Renamed to ' + name + '.')) {
        if (wasActive) {   // keep the session label in step
            var sess = window.SeedSession.get();
            window.SeedSession.set(Object.assign({}, sess, { label: SV_PREFIX + name }));
            var dl = document.getElementById('dash-identity-label'); if (dl && !/passphrase/i.test(dl.textContent)) dl.textContent = SV_PREFIX + name;
            _globalSeedStatusUpdate();
            try { dashv2_render(); } catch (_) {}
        }
        _svOpen = null; sv_render();
    }
}

async function sv_delete(i) {
    var e = _svList[i]; if (!e) return;
    if (sv_activeName() === e.name) { _svStatus('This seed is in use. Switch back to the master seed first.', 'bad'); return; }
    var list = _svList.filter(function (_, k) { return k !== i; });
    if (await _svSave(list, 'Deleted ' + e.name + ' from the Seed Vault.')) { _svOpen = null; sv_render(); }
}

/* ---- Add a seed (typed, scanned, or the temporary seed loaded now) ---- */
function sv_setLength(n) {
    document.getElementById('sv-len-12').classList.toggle('active', n === 12);
    document.getElementById('sv-len-24').classList.toggle('active', n === 24);
    var SF = window.ShareFlow;
    if (_svBoxes) { _svBoxes.destroy(); _svBoxes = null; }
    if (SF && SF.createWordBoxes) _svBoxes = SF.createWordBoxes(document.getElementById('sv-add-grid'), { count: n, wordlist: SF.wordlists.bip39, idPrefix: 'sv-add' });
}

function sv_openAdd(fromTemp) {
    _svAddTemp = !!fromTemp;
    _svOpen = null;
    _svStatus('');
    document.getElementById('sv-add').hidden = false;
    document.getElementById('sv-main-actions').hidden = true;
    document.getElementById('sv-add-name').value = '';
    document.getElementById('sv-add-words-wrap').hidden = _svAddTemp;
    document.getElementById('sv-add-temp-note').hidden = !_svAddTemp;
    if (_svAddTemp) {
        var sess = window.SeedSession && window.SeedSession.get();
        document.getElementById('sv-add-temp-fp').textContent = sess ? sess.fingerprint : '';
    } else {
        sv_setLength(12);
    }
    document.getElementById('sv-add-name').focus();
}

function sv_closeAdd() {
    sv_stopScan();
    if (_svBoxes) { _svBoxes.destroy(); _svBoxes = null; }
    var add = document.getElementById('sv-add'); if (add) add.hidden = true;
    var acts = document.getElementById('sv-main-actions'); if (acts) acts.hidden = !_svAvailable();
    _svAddTemp = false;
}

async function sv_startScan() {
    if (!window.SKScanner) { _svStatus('The camera scanner isn’t available.', 'bad'); return; }
    sv_stopScan();
    document.getElementById('sv-scan').hidden = false;
    try {
        _svScanner = SKScanner.create('sv-qr-reader', sv_stopScan);
        await _svScanner.start({ fps: 10 }, function (text, binaryData) {
            sv_stopScan();
            var words = (typeof sqr_wordsFromScan === 'function') ? sqr_wordsFromScan(text, binaryData) : null;
            if (!words || (words.length !== 12 && words.length !== 24)) { _svStatus('That QR code isn’t a SeedQR.', 'bad'); return; }
            sv_setLength(words.length);
            _svBoxes.setWords(words);
            _svStatus('Scanned ' + words.length + ' words.', 'ok');
        });
    } catch (err) {
        sv_stopScan();
        _svStatus('Camera error: ' + (err && err.message ? err.message : err), 'bad');
    }
}

function sv_stopScan() {
    if (_svScanner) { try { _svScanner.stop(); } catch (_) {} _svScanner = null; }
    var sc = document.getElementById('sv-scan'); if (sc) sc.hidden = true;
}

/* Add a seed to the Seed Vault: the Seed Vault's own Add form and the Entropy
   Generator's "Save to the Seed Vault" both come here. Returns { ok, fp, index }
   or { error } (the Seed Vault list must be loaded: _svLoad). */
async function _svAddSeed(name, mnemonic) {
    var bad = _svNameOk(name, -1);
    if (bad) return { error: bad };
    mnemonic = String(mnemonic || '').normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
    var btc = window.BtcMath;
    if (!mnemonic || !btc || !btc.bip39.validateMnemonic(mnemonic, btc.wordlist)) return { error: 'Those words aren’t a valid seed: check them against your backup.' };
    if (_svList.some(function (e) { return e.mnemonic === mnemonic; })) return { error: 'This seed is already in the Seed Vault.' };
    var sess = window.SeedSession && window.SeedSession.get();
    if (sess && sess.mnemonic === mnemonic && !sv_activeName() && !_vaultVolatile) return { error: 'That’s your master seed: it’s already kept in this vault.' };
    var fp = await _recoveryFingerprint(mnemonic);
    var list = _svList.concat([{ name: name, mnemonic: mnemonic, fingerprint: fp, added: new Date().toISOString().slice(0, 10) }]);
    var res = await window.SafeKeepOS.saveSeedVault(list, _svList);
    if (res && res.changed) await sv_render();
    if (!res || !res.saved) return { error: (res && res.error) || 'The Seed Vault wasn’t saved.' };
    _svList = list;
    sv_refreshSwitcher();
    return { ok: true, fp: fp, index: list.length - 1 };
}

async function sv_saveAdd() {
    var name = (document.getElementById('sv-add-name').value || '').trim();
    var bad = _svNameOk(name, -1);
    if (bad) { _svStatus(bad, 'bad'); return; }
    var mnemonic = '';
    if (_svAddTemp) {
        var sess = window.SeedSession && window.SeedSession.get();
        mnemonic = sess && sess.mnemonic ? sess.mnemonic : '';
    } else {
        var words = _svBoxes ? _svBoxes.getWords() : [];
        if (!words.length || words.some(function (w) { return !w; })) { _svStatus('Fill in every word.', 'bad'); return; }
        mnemonic = words.join(' ');
    }
    var btn = document.getElementById('sv-add-save');
    btn.disabled = true;
    var r = await _svAddSeed(name, mnemonic);
    btn.disabled = false;
    if (r.error) { _svStatus(r.error, 'bad'); return; }
    _svStatus(name + ' (' + r.fp + ') is now in the Seed Vault. Switch to it from the Dashboard.', 'ok');
    sv_closeAdd();
    sv_render();
}

/* ---- Switching (Dashboard → Seed Vault button) ---- */
async function sv_refreshSwitcher() {
    var btn = document.getElementById('dashv2-switch-btn');
    if (!btn) return;
    if (!_svAvailable()) { btn.hidden = true; sv_closeSwitcher(); sv_syncBanner(); return; }
    await _svLoad();
    btn.hidden = !_svList.length && !sv_activeName();   // after a failed read: as before
    if (btn.hidden) sv_closeSwitcher();
    sv_syncBanner();
}

function sv_toggleSwitcher() {
    var menu = document.getElementById('dashv2-switcher');
    if (!menu.hidden) { sv_closeSwitcher(); return; }
    var active = sv_activeName();
    var isMaster = !active && !_vaultVolatile;
    var items = ['<button type="button" role="menuitem"' + (isMaster ? ' aria-current="true"' : '') + ' onclick="sv_backToMaster()"><span>Master Seed</span><span class="sv-sw-fp">' + (isMaster ? 'in use' : '') + '</span></button>'];
    _svList.forEach(function (e, i) {
        items.push('<button type="button" role="menuitem"' + (active === e.name ? ' aria-current="true"' : '') + ' onclick="sv_use(' + i + ')"><span>' + _svEsc(e.name) + '</span><span class="sv-sw-fp">' + _svEsc(e.fingerprint) + '</span></button>');
    });
    menu.innerHTML = items.join('');
    menu.hidden = false;
    document.getElementById('dashv2-switch-btn').setAttribute('aria-expanded', 'true');
}

function sv_closeSwitcher() {
    var menu = document.getElementById('dashv2-switcher');
    if (menu) { menu.hidden = true; menu.innerHTML = ''; }
    var btn = document.getElementById('dashv2-switch-btn'); if (btn) btn.setAttribute('aria-expanded', 'false');
}

/* Show the banner while a stored seed is in use. */
function sv_syncBanner() {
    var banner = document.getElementById('sv-banner');
    if (!banner) return;
    var name = sv_activeName();
    banner.hidden = !name;
    banner.style.display = name ? 'flex' : 'none';
    if (name) {
        var sess = window.SeedSession.get();
        document.getElementById('sv-banner-name').textContent = name;
        document.getElementById('sv-banner-fp').textContent = sess && sess.fingerprint ? sess.fingerprint : '';
    }
}

/* Make seed, a session seed object, active and show the Dashboard. */
function _svActivate(seed, label) {
    if (typeof dash_clearPassphrase === 'function') { try { dash_clearPassphrase(); } catch (_) {} }
    var words = seed.mnemonic.trim().split(/\s+/);
    window.SeedSession.set({ type: 'seed', mnemonic: seed.mnemonic, fingerprint: seed.fingerprint, label: label,
                             keyFormat: 'slip132', addressType: '84', wordCount: words.length, default: label === 'Master Seed' });
    if (typeof pp_config !== 'undefined') pp_config._baseFingerprint = seed.fingerprint;
    if (_vaultVolatile) { _vaultVolatile = false; }   // a stored seed or the master: the vault is in use again
    sv_closeSwitcher();
    showState('state-dashboard');
    transitionToDashboard({ mnemonic: seed.mnemonic, fingerprint: seed.fingerprint, wordCount: words.length, diskVerified: true });
    document.getElementById('dash-identity-label').textContent = label === 'Master Seed' ? 'Master Seed Active' : label;
    _globalSeedStatusUpdate();
    try { _updateVolatileFirewall(); } catch (_) {}
    try { dashv2_render(); } catch (_) {}
}

async function sv_use(i) {
    var e = _svList[i];
    if (!e) return;
    _svActivate({ mnemonic: e.mnemonic, fingerprint: e.fingerprint }, SV_PREFIX + e.name);
    showStatus('Now using ' + _svEsc(e.name) + ' (' + _svEsc(e.fingerprint) + ') from the Seed Vault.', 'success');
}

async function sv_backToMaster() {
    sv_closeSwitcher();
    if (!sv_activeName() && !_vaultVolatile) return;   // already on the master seed
    var os = window.SafeKeepOS;
    var master = (os && typeof os.reloadMasterSeed === 'function') ? await os.reloadMasterSeed() : null;
    if (!master || !master.mnemonic) {
        showStatus('The master seed couldn’t be read back. Lock and unlock the vault to return to it.', 'error');
        return;
    }
    _svActivate({ mnemonic: master.mnemonic, fingerprint: master.fingerprint }, 'Master Seed');
    showStatus('Back to the master seed (' + _svEsc(master.fingerprint) + ').', 'success');
}

/* COLDCARD backup: add the checked Seed Vault entries to SafeKeep's Seed
   Vault. A name already used gets " (COLDCARD)"; seeds already kept are
   skipped. Returns a sentence for the result message. */
async function sv_addFromColdcard(entries) {
    if (!entries.length || !_svAvailable()) return '';
    await _svLoad();
    if (_svUnreadable) return ' The Seed Vault entries weren’t kept: this vault’s Seed Vault couldn’t be read.';
    var list = _svList.slice(), added = 0, skipped = 0, full = 0;
    var sess = window.SeedSession && window.SeedSession.get();
    var master = sess && sess.default && !sv_activeName() && !_vaultVolatile ? sess.mnemonic : '';
    for (var k = 0; k < entries.length; k++) {
        var e = entries[k];
        var mn = String(e.mnemonic || '').normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
        if (!mn || list.some(function (x) { return x.mnemonic === mn; }) || mn === master) { skipped++; continue; }
        if (list.length >= 20) { full++; continue; }
        var base = String(e.label || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40) || 'COLDCARD seed';
        var name = base, n = 2;
        var taken = function (nm) { return list.some(function (x) { return x.name.toLowerCase() === nm.toLowerCase(); }); };
        if (taken(name)) name = (base.slice(0, 29) + ' (COLDCARD)');
        while (taken(name)) name = base.slice(0, 33) + ' (' + (n++) + ')';
        list.push({ name: name, mnemonic: mn, fingerprint: String(e.fingerprint || await _recoveryFingerprint(mn)).toUpperCase(), added: new Date().toISOString().slice(0, 10) });
        added++;
    }
    var tail = (skipped ? ' ' + skipped + ' seed' + (skipped === 1 ? ' was' : 's were') + ' already kept.' : '') +
               (full ? ' ' + full + ' seed' + (full === 1 ? '' : 's') + ' not kept: the Seed Vault holds at most 20.' : '');
    if (!added) return tail;
    var res = await window.SafeKeepOS.saveSeedVault(list, _svList);
    if (!res || !res.saved) return ' The Seed Vault entries weren’t kept: ' + ((res && res.error) || 'the save failed') + '.';
    _svList = list;
    sv_refreshSwitcher();
    return ' ' + added + ' seed' + (added === 1 ? '' : 's') + ' added to the Seed Vault.' + tail;
}


