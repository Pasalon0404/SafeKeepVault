// =============================================
// MULTI-SIG: Update UI when M/N dropdowns change
// =============================================
function desc_updateMultisigUI() {
    var mSelect = document.getElementById('desc-ms-m');
    var nSelect = document.getElementById('desc-ms-n');
    var m = parseInt(mSelect.value);
    var n = parseInt(nSelect.value);

    // Clamp M <= N
    if (m > n) {
        mSelect.value = n;
        m = n;
    }
    // Disable M options > N
    Array.from(mSelect.options).forEach(function(opt) {
        opt.disabled = parseInt(opt.value) > n;
    });

    desc_state.msM = m;
    desc_state.msN = n;

    // Update local Key 1 status from session
    desc_updateLocalKeyStatus();

    // Render cosigner input blocks (Key 2 through N)
    desc_renderCosignerInputs(n);

    document.getElementById('desc-output').style.display = 'none';
}

// =============================================
// MULTI-SIG: Update UI when Address Type changes
// =============================================
function desc_updateMsAddrType() {
    var addrType = document.getElementById('desc-ms-addr-type').value;
    desc_state.msAddrType = addrType;
    // BIP-48 suffix: 0'=Legacy, 1'=Nested, 2'=Native SegWit
    var suffixMap = { '44': "0'", '49': "1'", '84': "2'" };
    var pathEl = document.getElementById('desc-ms-deriv-path');
    if (pathEl) pathEl.textContent = "m/48'/0'/0'/" + suffixMap[addrType];
    document.getElementById('desc-output').style.display = 'none';
    desc_updateLocalKeyStatus();
    desc_msRefreshSeedVaultKeys();
}

// =============================================
// MULTI-SIG: Show Key 1 (local device) status
// =============================================
var _descLocalKeySeq = 0;
var _descLocalKey = '';

// Key 1 = this device's BIP-48 account key, shown as the key origin string
// that goes into the descriptor ([fingerprint/48'/0'/0'/2']xpub…).
async function _descLocalKeyOrigin(seed, passphrase, addrType) {
    var B = window.BtcMath;
    var suffix = { '44': "0'", '49': "1'", '84': "2'" }[addrType] || "2'";
    var path = "m/48'/0'/0'/" + suffix;
    var root = B.HDKey.fromMasterSeed(await B.bip39.mnemonicToSeed(seed, passphrase), { public: 0x0488b21e, private: 0x0488ade4 });
    var fp = root.fingerprint.toString(16).padStart(8, '0');
    return { fingerprint: fp, origin: '[' + fp + '/' + path.replace('m/', '') + ']' + _descNormalizeXpub(root.derive(path).publicExtendedKey) };
}

/* A passphrase is usable once it is empty, loaded unchanged from the
   Library, or typed a second time exactly (capitals and spaces count). */
function _descPassphraseConfirmed(inputId) {
    var input = document.getElementById(inputId);
    var value = input ? input.value : '';
    if (!value) return true;
    if (_ppFromLibrary[inputId] === value) return true;
    var confirmEl = document.getElementById(inputId + '-confirm');
    return !!confirmEl && confirmEl.value === value;
}

/* Show the Confirm box while a typed passphrase is unconfirmed, and say whether it matches. */
function desc_onPassphraseInput(inputId) {
    if (inputId === 'bip85-passphrase') bip85_inputChanged();
    if (inputId === 'desc-passphrase' || inputId === 'desc-ms-passphrase') desc_inputsChanged();
    var input = document.getElementById(inputId);
    var row = document.getElementById(inputId + '-confirm-row');
    var confirmEl = document.getElementById(inputId + '-confirm');
    var note = document.getElementById(inputId + '-confirm-note');
    var value = input ? input.value : '';
    if (_ppFromLibrary[inputId] !== undefined && _ppFromLibrary[inputId] !== value) delete _ppFromLibrary[inputId];
    var needs = !!value && _ppFromLibrary[inputId] !== value;
    if (row) row.style.display = needs ? 'block' : 'none';
    if (!needs && confirmEl) confirmEl.value = '';
    if (note) {
        var typed = confirmEl ? confirmEl.value : '';
        if (!needs || !typed) { note.textContent = needs ? 'Not confirmed yet.' : ''; note.className = 'desc-pp-confirm__note'; }
        else if (typed === value) { note.textContent = '\u2714 Matches.'; note.className = 'desc-pp-confirm__note is-ok'; }
        else { note.textContent = 'Doesn\u2019t match yet. Capitals and spaces count.'; note.className = 'desc-pp-confirm__note is-bad'; }
    }
    if (inputId === 'desc-ms-passphrase') desc_updateLocalKeyStatus();
}

function desc_updateLocalKeyStatus() {
    var seed = window.SeedSession?.get()?.mnemonic;
    var statusEl = document.getElementById('desc-ms-local-status');
    var fpEl = document.getElementById('desc-ms-local-fp');
    var copyBtn = document.getElementById('desc-ms-local-copy');
    if (!statusEl) return;
    var seq = ++_descLocalKeySeq;
    _descLocalKey = '';
    if (copyBtn) copyBtn.disabled = true;

    if (!seed) {
        statusEl.textContent = 'No master seed loaded. Generate or restore a seed first, then return here.';
        statusEl.style.color = 'var(--skb-text-muted)';
        if (fpEl) fpEl.textContent = '';
        return;
    }
    if (!_descPassphraseConfirmed('desc-ms-passphrase')) {
        statusEl.textContent = 'Type the passphrase again below to see Key 1. A typo would give your cosigners the key of a different wallet.';
        statusEl.style.color = 'var(--skb-text-muted)';
        if (fpEl) fpEl.textContent = '';
        return;
    }
    statusEl.textContent = 'Working out your key\u2026';
    statusEl.style.color = 'var(--skb-text-muted)';
    (async function() {
        try {
            if (!window.BtcMath?.bip39 || !window.BtcMath?.HDKey) return;
            var pp = document.getElementById('desc-ms-passphrase')?.value || ''; // exact — never trim a BIP-39 passphrase
            var key = await _descLocalKeyOrigin(seed, pp, desc_state.msAddrType || document.getElementById('desc-ms-addr-type')?.value || '84');
            if (seq !== _descLocalKeySeq) return;   // a newer passphrase / address type is being worked out
            _descLocalKey = key.origin;
            statusEl.textContent = key.origin;
            statusEl.style.color = 'var(--skb-text)';
            if (fpEl) fpEl.textContent = key.fingerprint.toUpperCase();
            if (copyBtn) copyBtn.disabled = false;
        } catch (e) {
            if (seq !== _descLocalKeySeq) return;
            statusEl.textContent = 'Couldn\u2019t work out your key: ' + e.message;
            statusEl.style.color = 'var(--skb-danger)';
        }
    })();
}

function desc_copyLocalKey() {
    if (!_descLocalKey) return;
    navigator.clipboard.writeText(_descLocalKey).then(function() {
        showStatus('Key 1 copied to clipboard.', 'success');
    });
}

// =============================================
// MULTI-SIG: Render cosigner input blocks
// =============================================
function desc_renderCosignerInputs(n) {
    // Save existing xpub values before re-rendering
    desc_saveCosignerXpubs();

    // Stop any active cosigner scanners
    Object.keys(_descCosignerScanners).forEach(function(key) {
        desc_stopCosignerQR(parseInt(key));
    });

    var container = document.getElementById('desc-ms-cosigners');
    container.innerHTML = '';
    var svOn = typeof _svAvailable === 'function' && _svAvailable();

    // Build Key 2 through N
    for (var i = 2; i <= n; i++) {
        var block = document.createElement('div');
        block.className = 'skb-card';
        block.style.cssText = 'margin-bottom: 1rem;';
        block.innerHTML =
            '<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">' +
                '<label style="font-size: 0.875rem; font-weight: 600; color: var(--skb-primary);">Key ' + i + ' — Co-Signer</label>' +
                '<span style="font-family: var(--skb-mono); font-size: 0.6875rem; color: var(--skb-text-muted);" id="desc-ms-cosigner-fp-' + i + '"></span>' +
            '</div>' +
            '<div style="margin-bottom: 0.5rem;">' +
                '<label style="font-size: 0.8125rem; color: var(--skb-text-muted); display: block; margin-bottom: 0.35rem;">Master Fingerprint</label>' +
                '<input type="text" id="desc-ms-fp-' + i + '" maxlength="8" placeholder="Optional" oninput="desc_inputsChanged()" ' +
                    'autocomplete="off" spellcheck="false" ' +
                    'style="width: 120px; box-sizing: border-box; padding: 0.4rem 0.6rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm); font-family: var(--skb-mono); font-size: 0.8125rem; color: var(--skb-text); text-transform: lowercase;">' +
            '</div>' +
            '<div style="margin-bottom: 0.5rem;">' +
                '<label style="font-size: 0.8125rem; color: var(--skb-text-muted); display: block; margin-bottom: 0.35rem;">Extended Public Key</label>' +
                '<input type="text" id="desc-ms-xpub-' + i + '" placeholder="[fingerprint/48h/0h/0h/2h]Zpub... or xpub..." oninput="desc_onCosignerKey(' + i + ')" ' +
                    'autocomplete="off" spellcheck="false" ' +
                    'style="width: 100%; box-sizing: border-box; padding: 0.5rem 0.75rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm); font-family: var(--skb-mono); font-size: 0.8125rem; color: var(--skb-text);">' +
            '</div>' +
            '<div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">' +
                '<button type="button" class="skb-btn" style="flex: 1; border: 1px dashed var(--skb-border); font-size: 0.8125rem;" onclick="desc_scanCosignerQR(' + i + ')">Scan QR</button>' +
                '<button type="button" class="skb-btn" style="flex: 1; font-size: 0.8125rem;" id="desc-ms-cc-btn-' + i + '" onclick="desc_importCosignerFromDevice(' + i + ', \'coldcard\')" title="Read this cosigner\'s key from a Coldcard plugged in by USB">Coldcard (USB)</button>' +
                '<button type="button" class="skb-btn" style="flex: 1; font-size: 0.8125rem;" id="desc-ms-tz-btn-' + i + '" onclick="desc_importCosignerFromDevice(' + i + ', \'trezor\')" title="Read this cosigner\'s key from a Trezor One plugged in by USB">Trezor (USB)</button>' +
                (svOn ? '<button type="button" class="skb-btn" style="flex: 1; font-size: 0.8125rem;" id="desc-ms-sv-btn-' + i + '" onclick="desc_msPickSeedVault(' + i + ')" title="Use the key of a seed kept in SafeKeep\'s Seed Vault">Seed Vault</button>' : '') +
            '</div>' +
            '<div id="desc-ms-sv-area-' + i + '" hidden style="margin-top: 0.5rem;"><select id="desc-ms-sv-pick-' + i + '" onchange="desc_msUseSeedVault(' + i + ')" aria-label="Seed from SafeKeep\'s Seed Vault" ' +
                'style="width: 100%; padding: 0.45rem 0.55rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); color: var(--skb-text); font-family: var(--skb-mono); font-size: 0.8125rem;"></select></div>' +
            '<div id="desc-ms-hw-status-' + i + '" role="status" style="display: none; margin-top: 0.5rem; font-size: 0.8125rem; line-height: 1.5;"></div>' +
            '<div id="desc-ms-qr-area-' + i + '" style="display: none; margin-top: 0.75rem;">' +
                '<div id="desc-ms-qr-reader-' + i + '" style="width: 100%; min-height: 280px; border-radius: var(--skb-radius-sm); overflow: hidden;"></div>' +
                '<button type="button" class="skb-btn" style="width: 100%; margin-top: 0.5rem; font-size: 0.8125rem;" onclick="desc_stopCosignerQR(' + i + ')">Stop Scanner</button>' +
            '</div>' +
            '<div style="margin-top: 0.5rem; font-size: 0.75rem; color: var(--skb-text-muted);">' +
                'Paste or scan the full key origin string from the co-signer device. Format: <code>[fingerprint/path]xpub...</code>' +
            '</div>';
        container.appendChild(block);
    }

    // Restore saved xpub values
    desc_restoreCosignerXpubs();
}

function desc_saveCosignerXpubs() {
    // Scan the DOM for any existing cosigner xpub and fingerprint inputs
    for (var i = 2; i <= 7; i++) {
        var xpubEl = document.getElementById('desc-ms-xpub-' + i);
        var fpEl = document.getElementById('desc-ms-fp-' + i);
        var xpub = xpubEl ? xpubEl.value.trim() : '';
        var fp = fpEl ? fpEl.value.trim() : '';
        if (xpub || fp) {
            _descCosignerXpubs[i] = { xpub: xpub, fp: fp };
        } else if (xpubEl && fpEl) {
            delete _descCosignerXpubs[i];   // emptied by hand: don't bring the old key back
        }
    }
}

function desc_restoreCosignerXpubs() {
    // Restore saved xpub and fingerprint values into the newly rendered inputs
    Object.keys(_descCosignerXpubs).forEach(function(key) {
        var saved = _descCosignerXpubs[key];
        if (!saved) return;
        var xpubEl = document.getElementById('desc-ms-xpub-' + key);
        var fpEl = document.getElementById('desc-ms-fp-' + key);
        if (xpubEl) xpubEl.value = saved.xpub || '';
        if (fpEl) fpEl.value = saved.fp || '';
        if (fpEl && saved.fp && saved.fp === _descKeyFp(saved.xpub)) fpEl._fromKey = saved.fp;
    });
}

/* The master fingerprint a key origin string carries ([fingerprint/path]xpub),
   or '' when it has none (a bare xpub, or the 00000000 placeholder). */
function _descKeyFp(key) {
    var m = /^\s*\[([0-9a-fA-F]{8})[\/\]]/.exec(key || '');
    return m && m[1] !== '00000000' ? m[1].toLowerCase() : '';
}

/* A co-signer's key was typed, pasted, scanned or read: its Fingerprint box
   shows that key's fingerprint. For a key without one, a fingerprint that came
   from the key before it is removed; one typed by hand stays. */
function desc_onCosignerKey(idx) {
    desc_inputsChanged();
    var xpubEl = document.getElementById('desc-ms-xpub-' + idx);
    var fpEl = document.getElementById('desc-ms-fp-' + idx);
    if (!xpubEl || !fpEl) return;
    var fp = _descKeyFp(xpubEl.value);
    if (fp) fpEl.value = fp;
    else if (fpEl._fromKey && fpEl.value.trim().toLowerCase() === fpEl._fromKey) fpEl.value = '';
    fpEl._fromKey = fp;
}

function desc_clearCosignerXpubs() {
    desc_inputsChanged();
    _descCosignerXpubs = {};
    for (var i = 2; i <= 7; i++) {
        var xpubEl = document.getElementById('desc-ms-xpub-' + i);
        var fpEl = document.getElementById('desc-ms-fp-' + i);
        if (xpubEl) xpubEl.value = '';
        if (fpEl) fpEl.value = '';
    }
    document.getElementById('desc-output').style.display = 'none';
    showStatus('Co-signer keys cleared.', 'success');
}

// =============================================
// MULTI-SIG: Per-cosigner QR Scanner
// =============================================
async function desc_scanCosignerQR(idx) {
    if (!window.jsQR) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('desc-ms-qr-area-' + idx);
    if (_descCosignerScanners[idx]) { _descCosignerScanners[idx].stop(); _descCosignerScanners[idx] = null; }
    area.style.display = 'block';
    try {
        _descCosignerScanners[idx] = SKScanner.create('desc-ms-qr-reader-' + idx, function() { desc_stopCosignerQR(idx); });
        await _descCosignerScanners[idx].start({ fps: 10 }, function(text, binaryData) {
            desc_stopCosignerQR(idx);
            // Route through universal QR parser (passthrough for xpubs — they
            // never match the 48/96-digit or 16/32-byte SeedQR signatures).
            var parsed = window.QRParser
                ? window.QRParser.parseQRScan(text, binaryData)
                : text;
            var inputEl = document.getElementById('desc-ms-xpub-' + idx);
            if (inputEl) {
                var key = (parsed || '').trim(), fpEl = document.getElementById('desc-ms-fp-' + idx);
                // Another key was here: whatever its fingerprint box held goes with it.
                if (fpEl && inputEl.value.trim() && inputEl.value.trim() !== key) fpEl.value = '';
                inputEl.value = key;
                desc_onCosignerKey(idx);
                document.getElementById('desc-output').style.display = 'none';
                showStatus('Co-signer key ' + idx + ' scanned from QR.', 'success');
            }
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

// =============================================
// MULTI-SIG: a cosigner key from SafeKeep's Seed Vault
// =============================================
// Fills a cosigner slot with the BIP-48 key of a seed kept in the Seed
// Vault (the same key origin Key 1 uses). The seed in use (Key 1) isn't
// offered. A key picked here follows the address type when it changes.
// If this vault ends up holding enough keys to spend, the result says so
// (_descMsCustody): a multisig only protects you if its keys are apart.
var _descMsSv = {};      // slot → { name, fingerprint, origin } picked from the Seed Vault
var _descMsSvList = [];  // the Seed Vault list shown in the last picker

async function desc_msPickSeedVault(idx) {
    var area = document.getElementById('desc-ms-sv-area-' + idx), sel = document.getElementById('desc-ms-sv-pick-' + idx);
    if (!area || !sel) return;
    if (!area.hidden) { area.hidden = true; return; }
    var list = [];
    try { list = await window.SafeKeepOS.loadSeedVault(); } catch (_) { list = []; }
    var sess = window.SeedSession && window.SeedSession.get();
    var inUse = sess && sess.mnemonic ? sess.mnemonic : '';
    sel.innerHTML = '';
    var first = document.createElement('option');
    first.value = ''; first.textContent = list.length ? 'Choose a stored seed…' : 'No seeds in SafeKeep’s Seed Vault yet (Seed Management)';
    sel.appendChild(first);
    list.forEach(function (e, i) {
        var o = document.createElement('option');
        o.value = String(i);
        o.textContent = e.name + ' · ' + e.fingerprint + (e.mnemonic === inUse ? ' (Key 1: in use)' : '');
        o.disabled = e.mnemonic === inUse;
        sel.appendChild(o);
    });
    sel.disabled = !list.length;
    _descMsSvList = list;
    area.hidden = false;
}

async function desc_msUseSeedVault(idx) {
    var sel = document.getElementById('desc-ms-sv-pick-' + idx);
    var e = _descMsSvList[Number(sel && sel.value)];
    if (!sel || !sel.value || !e) return;
    var addrType = desc_state.msAddrType || (document.getElementById('desc-ms-addr-type') || {}).value || '84';
    try {
        var k = await _descLocalKeyOrigin(e.mnemonic, '', addrType);
        document.getElementById('desc-ms-xpub-' + idx).value = k.origin;
        desc_onCosignerKey(idx);
        _descMsSv[idx] = { name: e.name, fingerprint: k.fingerprint, origin: k.origin };
        document.getElementById('desc-output').style.display = 'none';
        document.getElementById('desc-ms-sv-area-' + idx).hidden = true;
        _descHwStatus(idx, '\u2714 From SafeKeep\u2019s Seed Vault: ' + e.name + ' (fingerprint ' + k.fingerprint.toUpperCase() + '), ' + (_DESC_MS_DERIV[addrType] || '') + '.', 'ok');
    } catch (err) {
        _descHwStatus(idx, 'Couldn\u2019t work out that seed\u2019s key: ' + (err && err.message ? err.message : err), 'error');
    }
}

/* The address type changed: work out again the keys picked from the Seed Vault. */
async function desc_msRefreshSeedVaultKeys() {
    var slots = Object.keys(_descMsSv);
    if (!slots.length) return;
    var list = [];
    try { list = await window.SafeKeepOS.loadSeedVault(); } catch (_) { return; }
    var addrType = desc_state.msAddrType || '84';
    for (var j = 0; j < slots.length; j++) {
        var idx = slots[j], pick = _descMsSv[idx], input = document.getElementById('desc-ms-xpub-' + idx);
        var e = list.find(function (x) { return x.fingerprint.toLowerCase() === pick.fingerprint.toLowerCase(); });
        if (!input || input.value.trim() !== pick.origin || !e) { delete _descMsSv[idx]; continue; }   // replaced by hand: leave it
        var k = await _descLocalKeyOrigin(e.mnemonic, '', addrType);
        input.value = k.origin;
        _descMsSv[idx] = { name: pick.name, fingerprint: k.fingerprint, origin: k.origin };
        _descHwStatus(Number(idx), '\u2714 From SafeKeep\u2019s Seed Vault: ' + pick.name + ' (fingerprint ' + k.fingerprint.toUpperCase() + '), ' + (_DESC_MS_DERIV[addrType] || '') + '.', 'ok');
    }
}

/* How many of the wallet's keys this vault holds: Key 1 (the seed in use)
   and every key whose fingerprint is a seed in the Seed Vault. When that is
   M or more, this flash drive alone can spend: say so. */
async function _descMsCustody(keyOrigins, m) {
    var box = document.getElementById('desc-ms-custody');
    if (!box) return;
    var fps = {};
    try { (await window.SafeKeepOS.loadSeedVault()).forEach(function (e) { fps[e.fingerprint.toLowerCase()] = e.name; }); } catch (_) {}
    var here = [], n = keyOrigins.length;
    keyOrigins.forEach(function (k, i) {
        var fp = (/^\[([0-9a-fA-F]{8})/.exec(k) || [])[1];
        if (i === 0) here.push('Key 1 (the seed in use)');
        else if (fp && fps[fp.toLowerCase()]) here.push('Key ' + (i + 1) + ' (' + fps[fp.toLowerCase()] + ')');
    });
    if (here.length < m) { box.hidden = true; box.innerHTML = ''; return; }
    var away = here.length - m + 1;
    box.innerHTML = '<strong>&#9888; ' + (here.length === n ? 'All ' + n + ' keys of this wallet are in this vault.' : 'This vault holds ' + here.length + ' of the ' + n + ' keys, and ' + m + ' are enough to spend.') + '</strong> ' +
        'Anyone who unlocks this flash drive can spend from this wallet without any other device, so it is no safer than a single-signature wallet. ' +
        'Keys here: ' + _wrecEscape(here.join(', ')) + '. ' +
        'For real savings, keep ' + (away === 1 ? 'at least one of these keys' : 'at least ' + away + ' of these keys') + ' only somewhere else: another device, or a Coldcard (Device Options → Coldcard → Send a Seed), with the seed then removed from SafeKeep’s Seed Vault. ' +
        'Fine for trying multisig out or for a test wallet.';
    box.hidden = false;
}

// =============================================
// MULTI-SIG: import a cosigner's key from a USB hardware wallet
// =============================================
// Reads the device's fingerprint and its BIP-48 multisig account key for the
// selected address type (read-only: nothing is paired or saved). The device
// is plugged into THIS offline computer, so the key never touches an
// online machine.
var _DESC_MS_DERIV = { '84': "m/48'/0'/0'/2'", '49': "m/48'/0'/0'/1'", '44': "m/48'/0'/0'/0'" };
var _descHwBusy = false;

function _descHwStatus(idx, text, kind) {
    var el = document.getElementById('desc-ms-hw-status-' + idx);
    if (!el) return;
    el.style.display = text ? 'block' : 'none';
    el.style.color = kind === 'error' ? 'var(--skb-danger)' : kind === 'ok' ? 'var(--skb-success, #00c896)' : 'var(--skb-text-muted)';
    el.textContent = text || '';
}

async function desc_importCosignerFromDevice(idx, kind) {
    var os = window.SafeKeepOS;
    var name = kind === 'trezor' ? 'Trezor' : 'Coldcard';
    var fn = kind === 'trezor' ? 'trezorXpub' : 'coldcardXpub';
    if (_descHwBusy) return;
    if (!os || typeof os[fn] !== 'function') {
        _descHwStatus(idx, name + ' import only works when SafeKeep is running from its USB flash drive.', 'error');
        return;
    }
    var addrType = desc_state.msAddrType || (document.getElementById('desc-ms-addr-type') || {}).value || '84';
    var deriv = _DESC_MS_DERIV[addrType] || _DESC_MS_DERIV['84'];
    _descHwBusy = true;
    var btns = document.querySelectorAll('[id^="desc-ms-cc-btn-"], [id^="desc-ms-tz-btn-"]');
    btns.forEach(function(b) { b.disabled = true; });
    try {
        var r;
        if (kind === 'trezor') {
            var u = await tzEnsureUnlocked(function(t) { _descHwStatus(idx, t); });
            if (!u || !u.ok) {
                _descHwStatus(idx, (u && u.error) || 'The Trezor could not be unlocked.', 'error');
                return;
            }
            _descHwStatus(idx, 'Reading the Trezor\u2019s key at ' + deriv + '\u2026');
            r = await os.trezorXpub(deriv);
        } else {
            _descHwStatus(idx, 'Reading the Coldcard\u2019s key at ' + deriv + '\u2026 (plugged in by USB, unlocked)');
            r = await os.coldcardXpub(deriv);
        }
        if (!r || !r.ok) {
            _descHwStatus(idx, (r && r.error) || ('Could not read the key from the ' + name + '.'), 'error');
            return;
        }
        var xfp = String(r.xfp || '').toLowerCase();
        var xpub = String(r.xpub || '');
        if (!/^[0-9a-f]{8}$/.test(xfp) || !/^xpub[1-9A-HJ-NP-Za-km-z]{100,112}$/.test(xpub) || r.deriv !== deriv) {
            _descHwStatus(idx, 'The ' + name + ' returned something SafeKeep cannot use.', 'error');
            return;
        }
        var originPath = deriv.replace(/^m\//, '');   // same notation as Key 1 in the descriptor
        document.getElementById('desc-ms-xpub-' + idx).value = '[' + xfp + '/' + originPath + ']' + xpub;
        desc_onCosignerKey(idx);
        document.getElementById('desc-output').style.display = 'none';

        // Same device already used for another key? (Building would refuse it too.)
        var clash = '';
        var localFp = (document.getElementById('desc-ms-local-fp') || {}).textContent || '';
        if (localFp && localFp.toLowerCase() === xfp) clash = 'Key 1 (this device)';
        for (var k = 2; k <= desc_state.msN && !clash; k++) {
            if (k === idx) continue;
            var other = document.getElementById('desc-ms-fp-' + k);
            if (other && other.value.trim().toLowerCase() === xfp) clash = 'Key ' + k;
        }
        var msg = '\u2714 Read from the ' + name + ': fingerprint ' + xfp.toUpperCase() + ', ' + deriv + '.';
        if (r.passphrase_protection) msg += ' This Trezor has passphrase protection on: SafeKeep reads its standard wallet (no passphrase).';
        if (clash) {
            _descHwStatus(idx, msg + ' But ' + clash + ' already has this fingerprint \u2014 each cosigner needs its own seed.', 'error');
        } else {
            _descHwStatus(idx, msg, 'ok');
        }
    } catch (e) {
        _descHwStatus(idx, 'Unexpected error: ' + (e && e.message ? e.message : e), 'error');
    } finally {
        _descHwBusy = false;
        btns.forEach(function(b) { b.disabled = false; });
    }
}

function desc_stopCosignerQR(idx) {
    if (_descCosignerScanners[idx]) { _descCosignerScanners[idx].stop(); _descCosignerScanners[idx] = null; }
    var area = document.getElementById('desc-ms-qr-area-' + idx);
    if (area) area.style.display = 'none';
}

