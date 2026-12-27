// ---- Encrypted backups of a saved wallet's descriptor (BIP-138) ----
// DESCRIPTOR_BACKUP_DESIGN.md. Only a holder of one of the wallet's own
// xpubs can open one; it holds no private key. shared/bip138.js does the
// work (window.BIP138); this is the screen.
var _dbk = null;          // the backup on screen: { name, bytes, b64, fps }
var _dbkScanner = null;

function _dbkSafeName(name) {
    return (String(name || 'wallet').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-') || 'wallet').slice(0, 60);
}

async function dbk_make(i) {
    var w = _savedWallets[i];
    var panel = document.getElementById('desc-bk-panel');
    if (!w || !panel || !window.BIP138) return;
    var r = _savedWalletParse(w.descriptor);
    var made;
    try {
        // Each key's path, from the descriptor's origins: an unusual one is
        // stored so its holder finds it (common ones are left out).
        var paths = [];
        String(w.descriptor).replace(/\[[0-9a-fA-F]{8}((?:\/\d+['hH]?)+)\]/g, function (_, p) { paths.push('m' + p); return _; });
        made = window.BIP138.backupDescriptor(w.descriptor, { name: w.name, paths: paths });
    } catch (e) {
        _dbk = null;
        panel.style.display = 'block';
        panel.innerHTML = '<div class="desc-recv-result is-error" style="display:block;">Can’t make an encrypted backup of “' + _wrecEscape(w.name) + '”: ' + _wrecEscape(e.message) + '.</div>';
        return;
    }
    var fps = r.parsed ? r.parsed.keys.map(function (k) { return (k.fingerprint || '????????').toUpperCase(); }) : [];
    _dbk = { name: w.name, bytes: made.bytes, b64: window.BIP138.toBase64(made.bytes), fps: fps };
    var excluded = made.excluded.length
        ? '<p class="dbk-note is-warn">' + made.excluded.length + ' key' + (made.excluded.length === 1 ? '' : 's') + ' of this wallet can’t open it: ' +
          made.excluded.map(function (x) { return _wrecEscape(x.why); }).join('; ') + '. Whoever holds only that key will need another cosigner to open the backup.</p>'
        : '';
    panel.style.display = 'block';
    panel.innerHTML =
        '<div class="dbk-title">Encrypted backup of “' + _wrecEscape(w.name) + '” <span class="dbk-badge">BIP-138 (draft)</span></div>' +
        '<p class="dbk-note">Any of these keys can open it: <b>' + _wrecEscape(fps.join(', ')) + '</b>. To anyone else it reveals nothing: no addresses, keys or balances. ' +
        'Keep copies wherever you like: email, cloud storage, a spare flash drive, paper.</p>' +
        excluded +
        '<div class="dbk-qr"><canvas id="dbk-qr-canvas"></canvas></div>' +
        '<div class="dbk-actions">' +
            '<button type="button" class="skb-btn skb-btn--primary" onclick="dbk_saveTransfer()">Save to the Transfer Drive</button>' +
            '<button type="button" class="skb-btn" onclick="dbk_print()">Print</button>' +
            '<button type="button" class="skb-btn" onclick="dbk_close()">Close</button>' +
        '</div>' +
        '<div id="dbk-save-result" class="desc-recv-result" style="display:none;"></div>' +
        '<p class="dbk-note">If one of these xpubs was ever shared with a wallet company’s server (Ledger Live and Trezor Suite send account xpubs to theirs), that company could open this backup too.</p>' +
        '<p class="dbk-note"><b>Not a seed backup.</b> It holds no private key and can’t spend anything. Keep your seeds as they are, and keep a plain copy of the descriptor somewhere you trust as well: this format is still a draft standard.</p>';
    try {
        await window.QRCode.toCanvas(document.getElementById('dbk-qr-canvas'), _dbk.b64, { width: 320, margin: 2, errorCorrectionLevel: 'L', color: { dark: '#000000', light: '#ffffff' } });
    } catch (_) {}
    try { panel.scrollIntoView({ block: 'nearest' }); } catch (_) {}
}

function dbk_close() {
    _dbk = null;
    var panel = document.getElementById('desc-bk-panel');
    if (panel) { panel.style.display = 'none'; panel.innerHTML = ''; }
}

function _dbkResult(id, kind, text) {
    var el = document.getElementById(id);
    if (!el) return;
    el.className = 'desc-recv-result' + (kind ? ' is-' + kind : '');
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
}

async function dbk_saveTransfer() {
    if (!_dbk) return;
    if (!window.vaultTransferDriveHandle) {
        _dbkResult('dbk-save-result', 'error', 'The Transfer Drive isn’t mounted. Mount it from the Dashboard first.');
        return;
    }
    var fileName = _dbkSafeName(_dbk.name) + '-' + new Date().toISOString().slice(0, 10) + '.bip138';
    try {
        var fh = await window.vaultTransferDriveHandle.getFileHandle(fileName, { create: true });
        var wr = await fh.createWritable();
        await wr.write(_dbk.bytes);
        await wr.close();
        _dbkResult('dbk-save-result', 'success', 'Saved to the Transfer Drive as ' + fileName + '.');
    } catch (e) {
        _dbkResult('dbk-save-result', 'error', 'Saving didn’t work: ' + e.message);
    }
}

async function dbk_print() {
    if (!_dbk) return;
    var area = document.getElementById('dbk-print-area');
    if (!area) return;
    document.getElementById('dbk-print-name').textContent = _dbk.name;
    document.getElementById('dbk-print-fps').textContent = _dbk.fps.join(', ');
    document.getElementById('dbk-print-text').textContent = _dbk.b64;
    try {
        await window.QRCode.toCanvas(document.getElementById('dbk-print-qr'), _dbk.b64, { width: 360, margin: 2, errorCorrectionLevel: 'L', color: { dark: '#000000', light: '#ffffff' } });
    } catch (_) {}
    area.style.display = 'block';
    document.body.classList.add('printing-dbackup');
    function _doDbkPrint() {
        window.print();
        setTimeout(function () { document.body.classList.remove('printing-dbackup'); area.style.display = 'none'; }, 500);
    }
    setTimeout(function () {
        if (window.vaultTransferDriveHandle) _doDbkPrint();
        else _skbPrintInterstitial(_doDbkPrint);
    }, 100);
}

// ---- Opening one ----
function dbk_toggleOpen() {
    var p = document.getElementById('desc-bk-open-panel');
    if (!p) return;
    var show = p.style.display === 'none';
    p.style.display = show ? 'block' : 'none';
    if (!show) dbk_stopScan();
}

async function dbk_scan() {
    if (!window.jsQR || typeof SKScanner === 'undefined') { _dbkResult('dbk-open-result', 'error', 'The QR scanner isn’t available.'); return; }
    var area = document.getElementById('dbk-qr-area');
    dbk_stopScan();
    area.style.display = 'block';
    try {
        _dbkScanner = SKScanner.create('dbk-qr-reader', dbk_stopScan);
        await _dbkScanner.start({ fps: 10 }, function (text) {
            dbk_stopScan();
            dbk_openText(text);
        });
    } catch (e) {
        area.style.display = 'none';
        _dbkResult('dbk-open-result', 'error', 'The camera didn’t start: ' + e.message);
    }
}

function dbk_stopScan() {
    if (_dbkScanner) { try { _dbkScanner.stop(); } catch (_) {} _dbkScanner = null; }
    var area = document.getElementById('dbk-qr-area');
    if (area) area.style.display = 'none';
}

function dbk_openPasted() {
    var t = document.getElementById('dbk-open-text');
    dbk_openText(t ? t.value : '');
}

function dbk_openText(text) {
    var bytes;
    try { bytes = window.BIP138.fromBase64(String(text || '').trim()); } catch (_) { bytes = null; }
    if (!bytes || !bytes.length) { _dbkResult('dbk-open-result', 'error', 'That isn’t an encrypted backup: expected the text a backup’s QR code holds.'); return; }
    return dbk_openBytes(bytes);
}

function dbk_loadFile(ev) {
    var f = ev && ev.target && ev.target.files && ev.target.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () {
        var b = new Uint8Array(reader.result);
        if (b.length > 6 && String.fromCharCode.apply(null, b.subarray(0, 6)) === 'BIP138') dbk_openBytes(b);
        else dbk_openText(new TextDecoder().decode(b));
    };
    reader.readAsArrayBuffer(f);
    ev.target.value = '';
}

/** The seeds that may open a backup: the one in use (with its passphrase), and the Seed Vault's. */
async function _dbkSeeds() {
    var out = [];
    var bip39 = window.BtcMath.bip39, HDKey = window.BtcMath.HDKey;
    var fpOf = function (root) { return (root.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0'); };
    try {
        var s = window.SeedSession && window.SeedSession.get();
        if (s && s.mnemonic) {
            var pp = (window.SafeKeepOS && window.SafeKeepOS.getPassphrase && window.SafeKeepOS.getPassphrase()) || '';
            var root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(s.mnemonic, pp));
            out.push({ label: 'the seed in use (' + fpOf(root) + ')', root: root });
        }
    } catch (_) {}
    try {
        var os = window.SafeKeepOS;
        if (os && typeof os.seedVaultAvailable === 'function' && os.seedVaultAvailable() && typeof os.loadSeedVault === 'function') {
            (await os.loadSeedVault() || []).forEach(function (e) {
                try {
                    var r = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(e.mnemonic, ''));
                    if (!out.some(function (x) { return x.root.fingerprint === r.fingerprint; })) out.push({ label: 'Seed Vault: ' + e.name + ' (' + fpOf(r) + ')', root: r });
                } catch (_) {}
            });
        }
    } catch (_) {}
    return out;
}

var _dbkOpened = null;   // { descriptor, name }

async function dbk_openBytes(bytes) {
    var B = window.BIP138;
    _dbkOpened = null;
    var parsed;
    try { parsed = B.parseBackup(bytes); } catch (e) {
        _dbkResult('dbk-open-result', 'error', 'This isn’t an encrypted backup SafeKeep can read (' + e.message + ').');
        return null;
    }
    var seeds = await _dbkSeeds();
    if (!seeds.length) { _dbkResult('dbk-open-result', 'error', 'Load a seed first: a backup opens with one of its wallet’s seeds.'); return null; }
    var paths = B.commonPaths().concat(parsed.paths.map(B.formatPath));
    var found = null, by = null;
    for (var i = 0; i < seeds.length && !found; i++) {
        var keys = [];
        paths.forEach(function (p) { try { keys.push(seeds[i].root.derive(p).publicKey.subarray(1)); } catch (_) {} });
        try { found = B.openDescriptorBackup(bytes, keys); } catch (_) { found = null; }
        if (found) by = seeds[i];
    }
    var out = document.getElementById('dbk-open-result');
    if (!found || !found.descriptor) {
        _dbkResult('dbk-open-result', 'error', 'None of the seeds here is one of this wallet’s keys. Tried ' +
            seeds.map(function (s) { return s.label; }).join(', ') + ', each at ' + paths.length + ' account paths.');
        return null;
    }
    _dbkOpened = { descriptor: found.descriptor, name: found.name };
    var chk = _savedWalletParse(found.descriptor);
    out.className = 'desc-recv-result is-success';
    out.style.display = 'block';
    out.innerHTML = '<div><b>Opened</b> with ' + _wrecEscape(by.label) + (found.name ? '. Wallet: <b>' + _wrecEscape(found.name) + '</b>' : '') + '.</div>' +
        '<div class="dbk-desc">' + _wrecEscape(found.descriptor) + '</div>' +
        (chk.parsed ? '<div class="desc-saved-meta">' + _wrecEscape(_savedWalletSummary(chk.parsed)) + ' · first address ' + _wrecEscape(chk.parsed.firstAddress) + '</div>'
                    : '<div class="desc-saved-meta">SafeKeep can’t read this descriptor: ' + _wrecEscape(chk.error) + '</div>') +
        (chk.parsed ? '<button type="button" class="skb-btn skb-btn--primary" style="margin-top:0.5rem;" onclick="dbk_saveOpened()">Save as a wallet</button>' : '');
    return found;
}

async function dbk_saveOpened() {
    if (!_dbkOpened) return;
    var d = _dbkOpened.descriptor;
    var strip = function (x) { return String(x).replace(/#[0-9a-z]{8}$/, ''); };
    var same = _savedWallets.find(function (w) { return strip(w.descriptor) === strip(d); });
    if (same) { _dbkResult('dbk-open-result', 'success', 'This wallet is already saved, as “' + same.name + '”.'); return; }
    var name = (_dbkOpened.name || 'Restored wallet').slice(0, 64);
    for (var n = 2; _savedWalletNameError(name, -1) && n < 100; n++) name = (_dbkOpened.name || 'Restored wallet').slice(0, 56) + ' (' + n + ')';
    var r = await _savedWalletsStore(_savedWallets.concat([{ name: name, descriptor: d, added: new Date().toISOString() }]));
    _dbkResult('dbk-open-result', r.saved ? 'success' : 'error', r.saved ? 'Saved as “' + name + '”.' : 'Not saved: ' + (r.error || 'the vault didn’t confirm it.'));
}

function _descSaveResult(kind, text) {
    var el = document.getElementById('desc-save-result');
    if (!el) return;
    el.className = 'desc-recv-result' + (kind ? ' is-' + kind : '');
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
}

async function desc_saveWallet() {
    var nameEl = document.getElementById('desc-save-name');
    var ok = await _descSaveAs(desc_state.currentDescriptor, nameEl, _descSaveResult, 'desc-save-btn');
    if (ok && nameEl) nameEl.value = '';
}

/* Import tab: save the checked descriptor straight from the result. */
async function desc_saveImported() {
    var v = _descVerified;
    var report = function (kind, text) {
        var el = document.getElementById('desc-import-save-result');
        if (!el) return;
        el.className = 'desc-recv-result' + (kind ? ' is-' + kind : '');
        el.textContent = text;
        el.style.display = text ? 'block' : 'none';
    };
    if (!v || v.parsed.addressNote) { report('bad', 'Check a wallet descriptor first.'); return; }
    await _descSaveAs(v.descriptor, document.getElementById('desc-import-save-name'), report, 'desc-import-save-btn');
}

/**
 * Save `descriptor` under the name in nameEl, reporting through report(kind,
 * text). Shared by Save Wallet in the output card and on the Import tab.
 * Returns true once stored.
 */
async function _descSaveAs(descriptorIn, nameEl, report, btnId) {
    var _descSaveResult = report;
    var name = (nameEl ? nameEl.value : '').trim();
    var descriptor = String(descriptorIn || '').replace(/[\r\n]+/g, '').trim();
    if (!descriptor) { _descSaveResult('bad', 'No descriptor yet. Generate or load one first.'); return false; }
    if (!name) { _descSaveResult('bad', 'Give the wallet a name first.'); if (nameEl) nameEl.focus(); return false; }
    var nameErr = _savedWalletNameError(name, -1);
    if (nameErr && nameErr.indexOf('already called') === -1) { _descSaveResult('bad', nameErr); return false; }
    var r = _savedWalletParse(descriptor);
    if (r.error) { _descSaveResult('bad', 'Not saved: ' + r.error); return false; }
    if (descriptor.indexOf('#') === -1) descriptor += '#' + desc_checksum(descriptor);

    await savedWallets_load();
    var body = _savedWalletBody(descriptor);
    for (var i = 0; i < _savedWallets.length; i++) {
        if (_savedWalletBody(_savedWallets[i].descriptor) === body) {
            _descSaveResult('ok', 'Already saved as “' + _savedWallets[i].name + '”.');
            return false;
        }
        if (_savedWallets[i].name.toLowerCase() === name.toLowerCase()) {
            _descSaveResult('bad', 'A saved wallet is already called “' + _savedWallets[i].name + '”. Choose another name.');
            return false;
        }
    }
    if (_savedWallets.length >= 50) { _descSaveResult('bad', 'The vault holds up to 50 saved wallets. Remove one first.'); return false; }

    var btn = document.getElementById(btnId);
    if (btn) btn.disabled = true;
    _descSaveResult('busy', 'Saving to the vault…');
    try {
        var res = await _savedWalletsStore(_savedWallets.concat([{ name: name, descriptor: descriptor, added: new Date().toISOString() }]));
        if (res.saved) {
            _descSaveResult('ok', 'Saved as “' + name + '”. The PSBT Signer will now check transactions against it. It’s on the Saved Wallets tab.');
            return true;
        }
        _descSaveResult('bad', 'Not saved: ' + (res.error || 'unknown error.'));
        return false;
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function desc_openSavedWallet(i) {
    var w = _savedWallets[i];
    if (!w) return;
    var r = _savedWalletParse(w.descriptor);
    if (r.error) { showStatus('“' + w.name + '” can’t be opened: ' + r.error, 'error'); return; }
    var note = '';
    var fill;
    try { fill = r.parsed.isMulti ? await _descFillMultisigForm(r.parsed) : await _descSetSingleForm(r.parsed); }
    catch (e) { fill = { filled: false, reason: e && e.message ? e.message : String(e) }; }
    if (r.parsed.isMulti) {
        var others = r.parsed.msN === 2 ? 'Key 2' : 'Keys 2–' + r.parsed.msN;
        note = fill.filled
            ? ' On Build Multi, ' + others + (r.parsed.msN === 2 ? ' is' : ' are') + ' filled in from it, so Generate Descriptor there rebuilds this wallet.'
            : ' On Build Multi, ' + others + (r.parsed.msN === 2 ? ' wasn’t' : ' weren’t') + ' filled in: ' + fill.reason;
    } else {
        note = fill.filled
            ? ' Build Single is set to it, so Generate Descriptor there rebuilds this wallet.'
            : ' ' + fill.reason.replace('The form above', 'Build Single');
    }
    // Filling the form switched to its tab: come back to Saved Wallets, and
    // show the wallet's card (Receive, exports, QR, Print) below the list.
    desc_setMode('saved', true);
    _descLoadWatchOnly(w.descriptor, r.parsed, 'Opened saved wallet “' + w.name + '”: ', note);
}

/* Empty Keys 2..7 and forget their kept values (keys typed for another wallet). */
function _descClearCosigners() {
    Object.keys(_descCosignerXpubs).forEach(function(k) { delete _descCosignerXpubs[k]; });
    for (var c = 2; c <= 7; c++) {
        ['desc-ms-xpub-', 'desc-ms-fp-'].forEach(function(id) { var el = document.getElementById(id + c); if (el) el.value = ''; });
    }
}

/*
 * Set the Single-Sig form to a saved single-sig wallet: Single-Sig mode, its
 * address type, and no cosigner keys left from a multisig opened before.
 * Generate builds from the loaded seed (with the Single-Sig passphrase) at
 * m/<type>'/0'/0', so say whether that is this wallet's key.
 * Returns { filled: true } or { filled: false, reason }.
 */
async function _descSetSingleForm(p) {
    var typeOf = { 'wpkh': '84', 'sh/wpkh': '49', 'pkh': '44', 'tr': '86' };
    var bip = typeOf[p.kind];
    _descClearCosigners();
    if (!bip) return { filled: false, reason: 'The form above can’t build this kind of wallet.' };
    if (desc_state.mode !== 'single') desc_setMode('single');
    desc_setScript(bip);

    var mnemonic = desc_state.loadedSeed || (window.SeedSession && window.SeedSession.get ? (window.SeedSession.get() || {}).mnemonic : '');
    if (!mnemonic) return { filled: false, reason: 'The form above is set to its address type; no seed is loaded to build it from.' };
    var M = window.BtcMath;
    var passphrase = (document.getElementById('desc-passphrase') || {}).value || '';
    var root = M.HDKey.fromMasterSeed(await M.bip39.mnemonicToSeed(mnemonic, passphrase), { public: 0x0488b21e, private: 0x0488ade4 });
    var mine = root.derive("m/" + bip + "'/0'/0'");
    var same = false;
    try { same = desc_arraysEqual(M.HDKey.fromExtendedKey(_descNormalizeXpub(p.keys[0].xpub)).publicKey, mine.publicKey); } catch (_) {}
    if (same) return { filled: true };
    return { filled: false, reason: 'The form above is set to its address type, but its key isn’t this seed’s key at m/' + bip + '’/0’/0’ (fingerprint ' +
        root.fingerprint.toString(16).padStart(8, '0') + (passphrase ? ', with the passphrase entered' : '') + '), so Generate Descriptor would build a different wallet.' +
        (passphrase ? ' If the wallet doesn’t use that passphrase, clear it and open the wallet again.' : ' If the wallet uses a passphrase for this seed, enter it and open the wallet again.') };
}

/*
 * Fill the Multisig form from a saved multisig wallet, so Generate Descriptor
 * rebuilds the same wallet: M, N, address type, and Keys 2..N from the
 * wallet's other keys. Only when that is possible: Key 1 is always the loaded
 * seed (with the Key 1 passphrase) at m/48'/0'/0'/<type>', and the form builds
 * sortedmulti. Returns { filled: true } or { filled: false, reason }.
 */
async function _descFillMultisigForm(p) {
    var typeOf = { 'wsh/multi': '84', 'sh-wsh/multi': '49', 'sh/multi': '44' };
    var addrType = typeOf[p.kind];
    _descClearCosigners();
    if (!addrType) return { filled: false, reason: 'the form only builds P2WSH, P2SH-P2WSH and P2SH multisig wallets.' };
    if (p.msN < 2 || p.msN > 7 || p.msM > 5) return { filled: false, reason: 'the form takes 2 to 7 keys and a threshold of up to 5.' };

    // Show this wallet's shape (M-of-N, address type, empty Keys 2..N) even
    // when its keys can't be filled in, so nothing from another wallet stays.
    if (desc_state.mode !== 'multi') desc_setMode('multi');
    document.getElementById('desc-ms-n').value = String(p.msN);
    document.getElementById('desc-ms-m').value = String(p.msM);
    document.getElementById('desc-ms-addr-type').value = addrType;
    desc_updateMsAddrType();
    desc_updateMultisigUI();
    if (!p.sorted) return { filled: false, reason: 'this wallet uses multi() with a fixed key order, and the form builds sortedmulti().' };

    var mnemonic = window.SeedSession && window.SeedSession.get ? (window.SeedSession.get() || {}).mnemonic : '';
    if (!mnemonic) return { filled: false, reason: 'no seed is loaded for Key 1.' };
    var M = window.BtcMath;
    var passphrase = (document.getElementById('desc-ms-passphrase') || {}).value || '';
    var suffix = { '44': "0'", '49': "1'", '84': "2'" }[addrType];
    var root = M.HDKey.fromMasterSeed(await M.bip39.mnemonicToSeed(mnemonic, passphrase), { public: 0x0488b21e, private: 0x0488ade4 });
    var mine = root.derive("m/48'/0'/0'/" + suffix);
    var myFp = root.fingerprint.toString(16).padStart(8, '0');

    var ownIdx = -1;
    p.keys.forEach(function(k, idx) {
        if (ownIdx !== -1) return;
        try {
            var node = M.HDKey.fromExtendedKey(_descNormalizeXpub(k.xpub));
            if (desc_arraysEqual(node.publicKey, mine.publicKey)) ownIdx = idx;
        } catch (_) {}
    });
    if (ownIdx === -1) {
        return { filled: false, reason: 'none of its keys is this seed\u2019s key at m/48\u2019/0\u2019/0\u2019/' + suffix +
            ' (fingerprint ' + myFp + (passphrase ? ', with the Key 1 passphrase' : '') + '). If the wallet uses a passphrase for this seed, enter it under Key 1 and open the wallet again.' };
    }

    var slot = 2;
    p.keys.forEach(function(k, idx) {
        if (idx === ownIdx) return;
        var origin = k.fingerprint ? '[' + k.fingerprint + (k.path ? '/' + k.path.replace(/h/g, "'") : '') + ']' : '';
        var fp = k.fingerprint || '';
        var xpub = origin + _descNormalizeXpub(k.xpub);
        document.getElementById('desc-ms-fp-' + slot).value = fp;
        document.getElementById('desc-ms-xpub-' + slot).value = xpub;
        desc_onCosignerKey(slot);
        _descCosignerXpubs[slot] = { xpub: xpub, fp: fp };
        slot++;
    });
    return { filled: true };
}

/* Rename: an inline box in the wallet's row. Show an Address keeps its
   address counters by the descriptor's checksum, so a new name loses nothing. */
function desc_startRenameSavedWallet(i) {
    var w = _savedWallets[i];
    var rows = document.querySelectorAll('#desc-saved-list .desc-saved-row');
    var row = rows[i];
    if (!w || !row) return;
    var old = row.querySelector('.desc-saved-rename');
    if (old) { old.remove(); return; }
    var box = document.createElement('div');
    box.className = 'desc-saved-rename';
    box.style.cssText = 'flex: 1 1 100%; display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; padding-top: 0.4rem;';
    var input = document.createElement('input');
    input.type = 'text'; input.className = 'skb-input'; input.maxLength = 64; input.value = w.name;
    input.spellcheck = false; input.autocomplete = 'off'; input.setAttribute('aria-label', 'New name');
    input.style.cssText = 'flex: 1 1 14rem; min-width: 0;';
    var save = document.createElement('button');
    save.type = 'button'; save.className = 'skb-btn'; save.textContent = 'Save name';
    var cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'skb-btn'; cancel.textContent = 'Cancel';
    var msg = document.createElement('div');
    msg.className = 'desc-saved-meta'; msg.style.cssText = 'flex: 1 1 100%; display: none;';
    cancel.onclick = function () { box.remove(); };
    save.onclick = async function () { await desc_renameSavedWallet(i, input.value, msg, save); };
    input.onkeydown = function (e) {
        if (e.key === 'Enter') { e.preventDefault(); save.onclick(); }
        if (e.key === 'Escape') box.remove();
    };
    box.appendChild(input); box.appendChild(save); box.appendChild(cancel); box.appendChild(msg);
    row.appendChild(box);
    setTimeout(function () { input.focus(); input.select(); }, 0);
}

async function desc_renameSavedWallet(i, newName, msgEl, btn) {
    var w = _savedWallets[i];
    var say = function (text) {
        if (msgEl) { msgEl.textContent = text; msgEl.style.display = text ? 'block' : 'none'; msgEl.style.color = 'var(--skb-danger, #ff3c3c)'; }
        else if (text) showStatus(text, 'error');
    };
    if (!w) return false;
    var name = String(newName || '').trim();
    if (name === w.name) { _descRenderSavedWallets(); return true; }
    var err = _savedWalletNameError(name, i);
    if (err) { say(err); return false; }
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    var list = _savedWallets.map(function (x, j) { return j === i ? { name: name, descriptor: x.descriptor, added: x.added } : x; });
    var res = await _savedWalletsStore(list);
    if (!res.saved) {
        if (btn) { btn.disabled = false; btn.textContent = 'Save name'; }
        say('Not renamed: ' + (res.error || 'unknown error.'));
        return false;
    }
    showStatus('Renamed “' + w.name + '” to “' + name + '”.', 'success');
    return true;
}

async function desc_removeSavedWallet(i) {
    var w = _savedWallets[i];
    if (!w) return;
    if (!confirm('Remove the saved wallet "' + w.name + '"?\n\nThis only removes it from SafeKeep’s list. Your bitcoin and your wallet app are not affected, and you can save it again from its descriptor.')) return;
    var res = await _savedWalletsStore(_savedWallets.filter(function(_, j) { return j !== i; }));
    if (res.saved) showStatus('Removed “' + w.name + '” from saved wallets.', 'success');
    else showStatus('Couldn’t remove it: ' + (res.error || 'unknown error.'), 'error');
}

/**
 * Constant-time-ish array comparison for Uint8Arrays.
 */
function desc_arraysEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}



