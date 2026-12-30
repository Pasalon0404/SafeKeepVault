// ============================================================
// Tool 9: Wallet Record (wrec_*) — print-to-PDF generator
// ------------------------------------------------------------
// Replaces the previous "Inheritance Map" tool. Captures
// wallet-record metadata (title, purpose, type, script type,
// seed word sets, passphrase info, output descriptor) into a
// builder form, renders a live preview that mirrors the
// printed layout, and produces a clean one-page document via
// the browser's native print-to-PDF flow.
//
// ARCHITECTURE
//   • Form lives at #wrec-builder. All controls call
//     wrec_buildPreview() on change so the preview stays live.
//   • Preview lives at #wrec-preview. Same DOM shape as the
//     hidden #wrec-print-area below.
//   • Print is driven by the same body-class pattern other
//     tools use (printing-bip85, printing-passphrase, …):
//     wrec_print() copies the document HTML into
//     #wrec-print-area, renders the descriptor QR onto its
//     canvas, sets body.printing-wrec, calls window.print(),
//     then cleans up. @media print rules in the <style>
//     block hide everything else and show the print area.
//
// NOTHING IS SAVED
//   Older versions wrote a draft of the form (including any
//   passphrases typed into it) to localStorage. The form now
//   keeps no draft at all: wrec_init() starts fresh and removes
//   any draft an older version left behind.
//
// DESCRIPTOR FIRST
//   The output descriptor is the source of truth: wallet type,
//   M-of-N, script type, each key's fingerprint/path and the
//   first receiving address are all read from it
//   (_wrecParseDescriptor). The user only adds the human parts —
//   title, purpose, a name per key, passphrase info, notes. The
//   Wallet Type / Threshold / Script Type selects are a manual
//   fallback for wallets without a readable descriptor.
// ============================================================

// Draft key used by older versions (which saved passphrases in it).
var _WREC_LS_KEY = 'safekeepWalletRecord';

// The parsed descriptor when the Output Descriptor field holds a readable
// one; null when it's empty or unreadable (the manual fields apply then).
var _wrecMeta = null;
// One entry per key / seed word set: { fp, path, name, ppOn, pp }.
// fp and path come from the descriptor; name and passphrase from the user.
var _wrecKeys = [];
var _wrecDescDebounce = null;
var _wrecQrScanner = null;
var _wrecUrDecoder = null;
var _wrecScanDone = false;

/* HTML-escape helper used everywhere in this module so the document
   render path is XSS-safe even though all input originates locally. */
function _wrecEscape(s) {
    var d = document.createElement('div');
    d.textContent = (s == null) ? '' : String(s);
    return d.innerHTML;
}

/* Split a descriptor argument list on its top-level commas. */
function _wrecSplitArgs(s) {
    var out = [], depth = 0, cur = '';
    for (var i = 0; i < s.length; i++) {
        var c = s[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
        else cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

/* "fn(arg, …)" → { fn, args }, or null when s isn't a function call. */
function _wrecCall(s) {
    var m = /^([a-z_]+)\((.*)\)$/i.exec((s || '').trim());
    return m ? { fn: m[1].toLowerCase(), args: _wrecSplitArgs(m[2]) } : null;
}

// Printed Script Type for each descriptor shape (wrappers / script).
var _WREC_SCRIPTS = {
    'wpkh':         'Native Segwit (P2WPKH)',
    'sh/wpkh':      'Nested Segwit (P2SH-P2WPKH)',
    'pkh':          'Legacy (P2PKH)',
    'tr':           'Taproot (P2TR)',
    'sp':           'Silent Payment (sp1q)',
    'wsh/multi':    'Native Segwit (P2WSH)',
    'sh-wsh/multi': 'Nested Segwit (P2SH-P2WSH)',
    'sh/multi':     'Legacy (P2SH)'
};

/* ----------------------------------------------------------------
   _wrecParseDescriptor(raw)
   Read everything the record needs from an output descriptor.
   Returns { ok, error, warnings[], descriptor (newlines removed),
   isMulti, msM, msN, script, keys[{fingerprint, path, xpub,
   wildcardSuffix}], pathWarning (also in warnings), firstAddress, addressNote, kind (key of
   _WREC_SCRIPTS), sorted (sortedmulti) }. Covers every shape
   the Output Descriptor tool produces plus common wallet exports:
   wpkh, sh(wpkh), pkh, tr (key path only), sp, and multi /
   sortedmulti inside wsh, sh(wsh) or sh.
   ---------------------------------------------------------------- */
function _wrecParseDescriptor(raw) {
    var out = { ok: false, error: '', warnings: [], descriptor: '', isMulti: false, msM: 1, msN: 1,
                script: '', keys: [], pathWarning: '', firstAddress: '', addressNote: '', kind: '', sorted: false };
    var d = (raw || '').replace(/[\r\n]+/g, '').trim();
    out.descriptor = d;
    if (!d) return out;

    // BIP-380 checksum: when present it proves every character is intact.
    var body = d;
    var cs = /^(.*)#([0-9a-z]{8})$/i.exec(d);
    if (cs) {
        body = cs[1];
        if (desc_checksum(body) !== cs[2].toLowerCase()) {
            out.error = 'The checksum at the end (#' + cs[2] + ') doesn’t match — a character in the descriptor is wrong or missing. Copy it again from the wallet app.';
            return out;
        }
    } else {
        out.warnings.push('No checksum (#…) at the end, so a typo can’t be detected. Make sure it was copied completely.');
    }

    if (/\b[xtyzuvYZUV]prv[1-9A-HJ-NP-Za-km-z]{20,}/.test(body)) {
        out.error = 'This descriptor contains a private key (xprv). A wallet record should hold public keys only — export the watch-only descriptor instead.';
        return out;
    }

    var node = _wrecCall(body);
    var wrap = [];
    while (node && (node.fn === 'sh' || node.fn === 'wsh') && node.args.length === 1 && _wrecCall(node.args[0])) {
        wrap.push(node.fn);
        node = _wrecCall(node.args[0]);
    }
    var fn = node ? (node.fn === 'sortedmulti' ? 'multi' : node.fn) : '';
    var kind = (wrap.length ? wrap.join('-') + '/' : '') + fn;
    out.script = _WREC_SCRIPTS[kind] || '';
    if (!out.script) {
        out.error = 'This kind of descriptor isn’t supported here yet. Enter the wallet details by hand below.';
        return out;
    }
    if (fn === 'tr' && node.args.length !== 1) {
        out.error = 'Taproot descriptors with script paths aren’t supported here yet. Enter the wallet details by hand below.';
        return out;
    }

    var keyArgs;
    if (fn === 'multi') {
        out.isMulti = true;
        out.msM = parseInt(node.args[0], 10);
        keyArgs = node.args.slice(1);
        out.msN = keyArgs.length;
        if (!(out.msM >= 1 && out.msM <= out.msN)) {
            out.error = 'The multisig threshold doesn’t make sense (' + node.args[0] + ' of ' + out.msN + ').';
            return out;
        }
    } else {
        keyArgs = node.args.slice(0, 1);   // sp(key, birthday) — the birthday isn't a key
    }
    try {
        out.keys = keyArgs.map(function(k) { return desc_parseKeyOrigin(k); });
    } catch (e) {
        out.error = 'A key in the descriptor couldn’t be read: ' + e.message;
        return out;
    }
    var unranged = [];
    out.keys.forEach(function(k, i) {
        if (!k.fingerprint) out.warnings.push('Key ' + (i + 1) + ' has no fingerprint in the descriptor.');
        if (kind !== 'sp' && /^[a-zA-Z]pub/.test(k.xpub) && (k.wildcardSuffix || '').indexOf('*') === -1) unranged.push(i + 1);
        var steps = (k.wildcardSuffix || '').split('/').filter(Boolean);
        if (steps.length >= 2 && steps[steps.length - 2] === '1') {
            out.warnings.push('Key ' + (i + 1) + ' is on the change chain (…/1/*), so the address below is a change address.');
        }
    });

    out.pathWarning = _wrecPathWarning(kind, out.script, out.keys);
    if (out.pathWarning) out.warnings.push(out.pathWarning);

    // An xpub with nothing after it (no …/<0;1>/*) names one fixed key, not a
    // wallet's address chain — usually an incomplete export. Working out an
    // address from it would give one that doesn't match the wallet, so don't.
    if (unranged.length) {
        out.warnings.push('Key ' + unranged.join(', ') + (unranged.length > 1 ? ' have' : ' has') +
            ' no \u2026/<0;1>/* after the xpub, so this descriptor doesn\u2019t describe the wallet\u2019s addresses. Wallet apps normally include it \u2014 check the export.');
        out.addressNote = 'Not worked out: the descriptor is missing the \u2026/<0;1>/* path after an xpub (see above).';
        out.ok = true;
        return out;
    }
    out.kind = kind;
    out.sorted = node.fn === 'sortedmulti';
    try {
        out.firstAddress = _wrecFirstAddress(kind, out.sorted, out.msM, out.keys);
    } catch (e) {
        out.addressNote = 'Couldn’t work out the first address (' + e.message + '). You can type it in.';
    }
    out.ok = true;
    return out;
}

/* A key's path says which address type it was made for (m/84' is Native
   SegWit). When the descriptor uses it for another one, wallet apps restoring
   from the seed look at other addresses. Returns the warning, or ''. Only
   paths with a settled meaning are judged. */
function _wrecPathWarning(kind, script, keys) {
    var single = { "44'": 'Legacy', "49'": 'Nested SegWit', "84'": 'Native SegWit', "86'": 'Taproot' };
    var multi = { "1'": 'Nested SegWit', "2'": 'Native SegWit' };
    var want = { 'pkh': "44'", 'sh/wpkh': "49'", 'wpkh': "84'", 'tr': "86'", 'sh/multi': "0'", 'sh-wsh/multi': "1'", 'wsh/multi': "2'" }[kind];
    if (!want) return '';
    var bad = [], isMulti = /multi$/.test(kind);
    keys.forEach(function(k, i) {
        var steps = String(k.path || '').replace(/[hH]/g, "'").split('/'), made = '';
        if (isMulti) { if (steps[0] === "48'" && steps.length === 4 && multi[steps[3]] && steps[3] !== want) made = multi[steps[3]] + ' multisig'; }
        else if (steps[0] !== want) made = single[steps[0]] || (steps[0] === "48'" ? 'multisig' : '');
        if (made) bad.push((keys.length > 1 ? 'Key ' + (i + 1) : 'The key') + ' is a ' + made + ' key (m/' + steps.join('/') + ')');
    });
    if (!bad.length) return '';
    return bad.join(', ') + ', but this descriptor makes ' + script + ' addresses. Other wallet apps may look for your money at different addresses. ' +
        'Export the wallet again from the app that made it, and compare the first receive address before using it.';
}

/* Public key at index 0 of a descriptor key: follow the key's own suffix
   (/<0;1>/* → 0/0, /0/* → 0/0, /* → 0). Hardened steps can't be derived
   from an xpub. */
function _wrecIndexZeroPubkey(key) {
    var node = window.BtcMath.HDKey.fromExtendedKey(_descNormalizeXpub(key.xpub));
    var steps = (key.wildcardSuffix || '').split('/').filter(Boolean);
    for (var i = 0; i < steps.length; i++) {
        var st = steps[i];
        var mp = /^<(\d+);\d+>$/.exec(st);
        var idx = mp ? parseInt(mp[1], 10) : (st === '*' ? 0 : (/^\d+$/.test(st) ? parseInt(st, 10) : NaN));
        if (isNaN(idx)) throw new Error('step "' + st + '" can’t be derived from a public key');
        node = node.deriveChild(idx);
    }
    return node.publicKey;
}

function _wrecCompareBytes(a, b) {
    for (var k = 0; k < Math.min(a.length, b.length); k++) {
        if (a[k] !== b[k]) return a[k] - b[k];
    }
    return a.length - b.length;
}

/* First receiving address (index 0) of a parsed descriptor. */
function _wrecFirstAddress(kind, sorted, m, keys) {
    var B = window.BtcMath;
    var signer = B.btcSigner;
    if (kind === 'sp') {
        var SP = window.SilentPayments;
        if (!SP) throw new Error('Silent Payments module not loaded');
        var sp = SP.decodeSpscan(keys[0].xpub);
        return SP.encodeSilentPaymentAddress(B.secp256k1.getPublicKey(sp.scanPrivKey, true), sp.spendPubKey);
    }
    return _wrecAddressFromPubkeys(kind, sorted, m, keys.map(_wrecIndexZeroPubkey));
}

/* Address for one set of child public keys (one per descriptor key). */
function _wrecAddressFromPubkeys(kind, sorted, m, pubs) {
    var signer = window.BtcMath.btcSigner;
    if (kind === 'wpkh')    return signer.p2wpkh(pubs[0]).address;
    if (kind === 'sh/wpkh') return signer.p2sh(signer.p2wpkh(pubs[0])).address;
    if (kind === 'pkh')     return signer.p2pkh(pubs[0]).address;
    if (kind === 'tr')      return signer.p2tr(pubs[0].slice(1)).address;
    if (sorted) pubs = pubs.slice().sort(_wrecCompareBytes);
    var ms = signer.p2ms(m, pubs);
    if (kind === 'wsh/multi')    return signer.p2wsh(ms).address;
    if (kind === 'sh-wsh/multi') return signer.p2sh(signer.p2wsh(ms)).address;
    if (kind === 'sh/multi')     return signer.p2sh(ms).address;
    throw new Error('unsupported descriptor');
}

/* Shape typed into the manual fallback fields. */
function _wrecManualShape() {
    var type = (document.getElementById('wrec-type') || {}).value || 'single';
    return {
        isMulti: type === 'multisig',
        msM: parseInt((document.getElementById('wrec-ms-m') || {}).value || '2', 10),
        msN: parseInt((document.getElementById('wrec-ms-n') || {}).value || '3', 10),
        script: (document.getElementById('wrec-script') || {}).value || 'Native Segwit (P2WPKH)'
    };
}

function _wrecBlankKey() { return { fp: '', path: '', name: '', ppOn: false, pp: '' }; }

/* Manual mode: one key row for single-sig, N rows for multisig. */
function _wrecResizeManualKeys() {
    var shape = _wrecManualShape();
    var n = shape.isMulti ? shape.msN : 1;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(_wrecKeys[i] || _wrecBlankKey());
    _wrecKeys = keys;
}

/* Descriptor mode: one row per descriptor key. Names and passphrases the
   user already entered follow their key (matched by fingerprint, or by
   position for rows typed before the descriptor was added). */
function _wrecSyncKeysToMeta() {
    var old = _wrecKeys;
    _wrecKeys = _wrecMeta.keys.map(function(k, i) {
        var prev = null;
        for (var j = 0; j < old.length; j++) {
            if (old[j].fp && old[j].fp === k.fingerprint) { prev = old[j]; break; }
        }
        if (!prev && old[i] && !old[i].fp) prev = old[i];
        return { fp: k.fingerprint, path: k.path, name: prev ? prev.name : '', ppOn: prev ? prev.ppOn : false, pp: prev ? prev.pp : '' };
    });
}

/* How a passphrase entry names its key on the printed record. */
function _wrecKeyTarget(i, isMulti) {
    var name = (_wrecKeys[i] && _wrecKeys[i].name || '').trim();
    if (!isMulti) return name || 'Set 1';
    return 'Set ' + (i + 1) + (name ? ' (' + name + ')' : '');
}

/* Read the form into the data object the record renderer consumes
   (same shape as before, so the printed record is unchanged). */
function _wrecCollectFormData() {
    var meta = _wrecMeta;
    var shape = meta || _wrecManualShape();
    var isMulti = !!shape.isMulti;

    // Keys print with the user's name only. The descriptor's fingerprint is that
    // of seed words + passphrase when the key has a passphrase, so printing it as
    // the key's identity could mislead an heir holding just the seed words; the
    // user writes the seed's own fingerprint into the name if they want it.
    var anyKeyInfo = _wrecKeys.some(function(k) { return k.fp || (k.name || '').trim(); });
    var seedSets = !anyKeyInfo ? [] : _wrecKeys.map(function(k, i) {
        return (k.name || '').trim() || ('Set ' + (i + 1));
    });

    var passphrases = [];
    _wrecKeys.forEach(function(k, i) {
        if (k.ppOn) passphrases.push({ target: _wrecKeyTarget(i, isMulti), value: k.pp || '' });
    });

    var descText = ((document.getElementById('wrec-descriptor') || {}).value || '').replace(/[\r\n]+/g, '').trim();
    return {
        title:        (document.getElementById('wrec-title')   || {}).value || '',
        purpose:      (document.getElementById('wrec-purpose') || {}).value || '',
        type:         isMulti ? 'multisig' : 'single',
        msM:          String(isMulti ? shape.msM : 1),
        msN:          String(isMulti ? shape.msN : 1),
        script:       shape.script,
        seedSets:     seedSets,
        ppRequired:   passphrases.length > 0,
        passphrases:  passphrases,
        descriptor:   descText,
        firstAddress: ((document.getElementById('wrec-first-address') || {}).value || '').trim(),
        notes:        (document.getElementById('wrec-notes') || {}).value || ''
    };
}

/* Paint one row per key: its fingerprint/path (when known), a name, and
   an optional passphrase (typed or picked from the Passphrase Library). */
function _wrecRenderKeys() {
    var wrap = document.getElementById('wrec-keys-wrap');
    if (!wrap) return;
    var esc = _wrecEscape;
    var inStyle = 'width: 100%; box-sizing: border-box; padding: 0.45rem 0.6rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm); color: var(--skb-text); font-size: 0.875rem;';
    var n = _wrecKeys.length;
    var html = '';
    for (var i = 0; i < n; i++) {
        var k = _wrecKeys[i];
        var head = (n > 1 ? 'Key ' + (i + 1) + ' of ' + n : 'Key') +
            (k.fp ? ' &middot; descriptor fingerprint <span style="font-family: var(--skb-mono); color: var(--skb-text);">' + esc(k.fp.toUpperCase()) + '</span>' +
                ' <span style="opacity: 0.8;">(includes the passphrase, if this key has one)</span>' : '') +
            (k.path ? ' &middot; <span style="font-family: var(--skb-mono);">m/' + esc(k.path) + '</span>' : '');
        html +=
            '<div class="wrec-key-row" style="margin-bottom: 0.6rem; padding: 0.6rem 0.7rem; background: var(--skb-bg, #1a1a1a); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm);">' +
                '<div style="font-size: 0.75rem; color: var(--skb-text-muted); margin-bottom: 0.4rem; word-break: break-all;">' + head + '</div>' +
                '<input type="text" id="wrec-key-name-' + i + '" class="wrec-key-name" value="' + esc(k.name) + '" autocomplete="off" ' +
                    'placeholder="' + (i === 0 ? 'e.g. Dave\u2019s Coldcard \u2014 home safe (seed fingerprint 9F8E7D6C)' : 'e.g. Spare seed plate \u2014 bank box') + '" ' +
                    'oninput="wrec_onKeyInput(' + i + ', \'name\', this.value)" style="' + inStyle + '">' +
                '<label style="display: flex; align-items: center; gap: 0.45rem; margin-top: 0.45rem; font-size: 0.8125rem; color: var(--skb-text); cursor: pointer;">' +
                    '<input type="checkbox" id="wrec-key-ppon-' + i + '"' + (k.ppOn ? ' checked' : '') + ' onchange="wrec_onKeyPassphraseToggle(' + i + ', this.checked)">' +
                    'This key needs a passphrase' +
                '</label>' +
                '<div id="wrec-key-ppwrap-' + i + '" style="display: ' + (k.ppOn ? 'block' : 'none') + '; margin-top: 0.4rem;">' +
                    '<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem; gap: 0.5rem;">' +
                        '<label for="wrec-key-pp-' + i + '" style="font-size: 0.75rem; color: var(--skb-text-muted);">Passphrase <span style="opacity: 0.8;">(leave blank to record only that one is needed)</span></label>' +
                        '<button type="button" class="skb-btn" onclick="lib_openDropdown(\'wrec-key-pp-' + i + '\', \'wrec-key-lib-' + i + '\')" ' +
                            'style="padding: 0.18rem 0.55rem; font-size: 0.6875rem; border: 1px dashed var(--skb-primary); color: var(--skb-primary); background: transparent; border-radius: 3px;">&#9919; Library</button>' +
                    '</div>' +
                    '<div id="wrec-key-lib-' + i + '" style="display: none; margin-bottom: 0.4rem; padding: 0.4rem; background: var(--skb-bg-card); border: 1px solid var(--skb-primary); border-radius: var(--skb-radius-sm); max-height: 160px; overflow-y: auto;"></div>' +
                    '<input type="text" id="wrec-key-pp-' + i + '" class="wrec-key-pp" value="' + esc(k.pp) + '" autocomplete="off" spellcheck="false" ' +
                        'placeholder="exact, case-sensitive passphrase" oninput="wrec_onKeyInput(' + i + ', \'pp\', this.value)" ' +
                        'style="' + inStyle + ' font-family: var(--skb-mono);">' +
                '</div>' +
            '</div>';
    }
    wrap.innerHTML = html;
}

function wrec_onKeyInput(i, field, value) {
    if (!_wrecKeys[i]) return;
    _wrecKeys[i][field] = value;
    wrec_buildPreview();
}

function wrec_onKeyPassphraseToggle(i, on) {
    if (!_wrecKeys[i]) return;
    _wrecKeys[i].ppOn = !!on;
    var w = document.getElementById('wrec-key-ppwrap-' + i);
    if (w) w.style.display = on ? 'block' : 'none';
    wrec_buildPreview();
}

/* Manual fallback fields changed (type / threshold): show the threshold
   for multisig and, without a descriptor, size the key rows to match. */
function wrec_onManualShapeChange() {
    var shape = _wrecManualShape();
    var tw = document.getElementById('wrec-ms-threshold-wrap');
    if (tw) tw.style.display = shape.isMulti ? 'block' : 'none';
    if (!_wrecMeta) { _wrecResizeManualKeys(); _wrecRenderKeys(); }
    wrec_buildPreview();
}

function wrec_onDescriptorInput() {
    if (_wrecDescDebounce) clearTimeout(_wrecDescDebounce);
    _wrecDescDebounce = setTimeout(_wrecApplyDescriptor, 250);
}

/* Read the Output Descriptor field and update everything that comes from
   it: the detected summary, the key rows and the first receiving address. */
function _wrecApplyDescriptor() {
    if (_wrecDescDebounce) { clearTimeout(_wrecDescDebounce); _wrecDescDebounce = null; }
    var esc = _wrecEscape;
    var meta = _wrecParseDescriptor((document.getElementById('wrec-descriptor') || {}).value || '');
    _wrecMeta = meta.ok ? meta : null;

    var box = document.getElementById('wrec-detected');
    var manual = document.getElementById('wrec-manual');
    var fa = document.getElementById('wrec-first-address');
    var faNote = document.getElementById('wrec-first-address-note');
    var clearAutoAddress = function() {
        fa.readOnly = false;
        if (fa._wrecAuto) { fa.value = ''; fa._wrecAuto = false; }
    };

    if (!meta.descriptor) {
        box.style.display = 'none';
        manual.style.display = 'block';
        clearAutoAddress();
        faNote.textContent = '';
    } else if (!meta.ok) {
        box.style.display = 'block';
        box.style.background = 'rgba(220, 53, 69, 0.08)';
        box.style.border = '1px solid rgba(220, 53, 69, 0.35)';
        box.innerHTML = '<span style="color: var(--skb-danger); font-weight: 600;">&#9888; ' + esc(meta.error) + '</span>';
        manual.style.display = 'block';
        manual.open = true;
        clearAutoAddress();
        faNote.textContent = '';
    } else {
        var typeText = meta.isMulti ? meta.msM + '-of-' + meta.msN + ' multisig' : 'Single-signature';
        box.style.display = 'block';
        box.style.background = 'rgba(40, 167, 69, 0.08)';
        box.style.border = '1px solid rgba(40, 167, 69, 0.35)';
        box.innerHTML =
            '<div style="color: var(--skb-secondary, #28a745); font-weight: 600;">&#10003; ' + esc(typeText) + ' &middot; ' + esc(meta.script) +
                ' &middot; ' + meta.keys.length + (meta.keys.length === 1 ? ' key' : ' keys') +
                (meta.warnings.length && /checksum/.test(meta.warnings[0]) ? '' : ' &middot; checksum OK') + '</div>' +
            meta.warnings.map(function(w) {
                return '<div style="color: var(--skb-primary); margin-top: 0.25rem;">&#9888; ' + esc(w) + '</div>';
            }).join('');
        manual.style.display = 'none';
        _wrecSyncKeysToMeta();
        if (meta.firstAddress) {
            fa.value = meta.firstAddress;
            fa.readOnly = true;
            fa._wrecAuto = true;
            faNote.textContent = 'Worked out from the descriptor.';
        } else {
            clearAutoAddress();
            faNote.textContent = meta.addressNote;
        }
    }
    if (!_wrecMeta) _wrecResizeManualKeys();
    _wrecRenderKeys();
    wrec_buildPreview();
}

/* ----------------------------------------------------------------
   wrec_init — entry point fired by showState('state-designer').
   Every visit starts with an empty record.
   ---------------------------------------------------------------- */
function wrec_init() {
    // Older versions saved a draft here, passphrases included — remove it.
    try { localStorage.removeItem(_WREC_LS_KEY); } catch (_) {}
    wrec_stopQR();

    _wrecMeta = null;
    _wrecKeys = [_wrecBlankKey()];
    ['wrec-title', 'wrec-purpose', 'wrec-descriptor', 'wrec-notes'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.value = '';
    });
    var fa = document.getElementById('wrec-first-address');
    if (fa) { fa.value = ''; fa.readOnly = false; fa._wrecAuto = false; }
    var faNote = document.getElementById('wrec-first-address-note');
    if (faNote) faNote.textContent = '';
    var defaults = { 'wrec-type': 'single', 'wrec-ms-m': '2', 'wrec-ms-n': '3', 'wrec-script': 'Native Segwit (P2WPKH)' };
    Object.keys(defaults).forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.value = defaults[id];
    });
    var box = document.getElementById('wrec-detected');
    if (box) box.style.display = 'none';
    var manual = document.getElementById('wrec-manual');
    if (manual) { manual.style.display = 'block'; manual.open = false; }

    // Notes counter: live "X / 200" label; the textarea's maxlength
    // enforces the hard limit.
    var notesEl = document.getElementById('wrec-notes');
    if (notesEl && !notesEl._wrecCounterBound) {
        notesEl.addEventListener('input', function() {
            var c = document.getElementById('wrec-notes-count');
            if (c) c.textContent = notesEl.value.length + ' / 200';
        });
        notesEl._wrecCounterBound = true;
    }
    var counter = document.getElementById('wrec-notes-count');
    if (counter) counter.textContent = '0 / 200';

    wrec_onManualShapeChange();
}

/* ----------------------------------------------------------------
   wrec_pullDescriptor — "Use the wallet I just built". Copies the
   descriptor from the Output Descriptor tool, reads it, and records
   the passphrase that tool used against the key it belongs to.
   ---------------------------------------------------------------- */
async function wrec_pullDescriptor() {
    var d = '';
    try {
        if (typeof desc_state !== 'undefined' && desc_state.currentDescriptor) {
            d = desc_state.currentDescriptor;
        } else {
            var domEl = document.getElementById('desc-descriptor-text');
            if (domEl) d = (domEl.textContent || '').trim();
        }
    } catch (_) { d = ''; }

    if (!d) {
        alert('Please generate an Output Descriptor in the Output Descriptor tool first — or paste one from your wallet app.');
        return;
    }

    document.getElementById('wrec-descriptor').value = d;
    _wrecApplyDescriptor();
    if (!_wrecMeta) { showStatus('The Output Descriptor tool’s descriptor couldn’t be read here.', 'error'); return; }

    // Fallback: if the address couldn't be worked out here, take index 0
    // from the Output Descriptor tool's own verified list.
    if (!_wrecMeta.firstAddress) {
        var firstAddr = '';
        try {
            var firstRow = document.querySelector('#desc-address-list div');
            var rawRow = firstRow ? (firstRow.textContent || '').trim() : '';
            if (/^\s*sp\s*\(/i.test(d)) {
                firstAddr = rawRow.split(/\s+/).filter(function(t) { return /^sp1q/i.test(t); })
                    .reduce(function(a, b) { return b.length > a.length ? b : a; }, '');
            } else {
                firstAddr = rawRow.replace(/^m\/0\/0\s*/, '').trim();
            }
        } catch (_) { firstAddr = ''; }
        if (firstAddr) {
            var fa = document.getElementById('wrec-first-address');
            fa.value = firstAddr;
            document.getElementById('wrec-first-address-note').textContent = 'Taken from the Output Descriptor tool.';
        }
    }

    // The passphrase the Output Descriptor tool derived with: its own field
    // first, the session passphrase as a fallback.
    var activePP = '';
    try {
        var localEl = document.getElementById(_wrecMeta.isMulti ? 'desc-ms-passphrase' : 'desc-passphrase');
        if (localEl && typeof localEl.value === 'string' && localEl.value.length > 0) {
            activePP = localEl.value;
        } else if (window.SafeKeepOS && typeof window.SafeKeepOS.getPassphrase === 'function') {
            activePP = window.SafeKeepOS.getPassphrase() || '';
        }
    } catch (_) { activePP = ''; }

    if (activePP) {
        // The passphrase belongs to this device's key: the one whose
        // fingerprint matches the loaded seed + passphrase. No match: this
        // wallet was made without it, so it must not go on the record.
        var idx = 0;
        if (typeof desc_state !== 'undefined' && desc_state.loadedSeed && _wrecKeys.every(function (k) { return !!k.fp; })) {
            try {
                var localFp = String(await _ppFingerprint(desc_state.loadedSeed, activePP)).toLowerCase();
                idx = _wrecKeys.findIndex(function (k) { return String(k.fp).toLowerCase() === localFp; });
            } catch (_) { idx = 0; }
        }
        if (idx < 0) {
            activePP = '';
        } else {
            _wrecKeys[idx].ppOn = true;
            _wrecKeys[idx].pp = activePP;
            _wrecRenderKeys();
            wrec_buildPreview();
        }
    }

    showStatus('Wallet added: ' + (_wrecMeta.isMulti ? _wrecMeta.msM + '-of-' + _wrecMeta.msN + ' multisig' : 'single-signature') +
        ', ' + _wrecMeta.script + (activePP ? ', passphrase included' : '') + '. Now name each key.', 'success');
}

/* ----------------------------------------------------------------
   Descriptor QR scanner: plain-text descriptors, and animated UR
   (crypto-output / crypto-account / bytes) as exported by hardware
   wallets. Decoding reuses the Output Descriptor tool's CBOR helpers.
   ---------------------------------------------------------------- */
async function wrec_scanQR() {
    if (!window.jsQR) { showStatus('QR scanner library not available.', 'error'); return; }
    wrec_stopQR();
    var area = document.getElementById('wrec-qr-area');
    area.style.display = 'block';
    _wrecScanDone = false;
    _wrecUrDecoder = window.URDecoder ? new window.URDecoder() : null;
    var statusEl = document.getElementById('wrec-scan-status');
    if (statusEl) statusEl.textContent = 'Point the camera at the descriptor QR code…';
    try {
        _wrecQrScanner = SKScanner.create('wrec-qr-reader', wrec_stopQR);
        await _wrecQrScanner.start({ fps: 10 }, _wrecOnQrScanned);
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

function wrec_stopQR() {
    if (_wrecQrScanner) { try { _wrecQrScanner.stop(); } catch (_) {} _wrecQrScanner = null; }
    var area = document.getElementById('wrec-qr-area');
    if (area) area.style.display = 'none';
}

function _wrecOnQrScanned(text, binaryData) {
    if (_wrecScanDone) return;
    var statusEl = document.getElementById('wrec-scan-status');
    var parsed = window.QRParser ? window.QRParser.parseQRScan(text, binaryData) : text;
    if (typeof parsed !== 'string') { if (statusEl) statusEl.textContent = 'That QR code isn’t a descriptor.'; return; }
    var t = parsed.trim();
    if (!t) return;

    var descriptor = t;
    if (t.toUpperCase().indexOf('UR:') === 0) {
        if (!_wrecUrDecoder) { if (statusEl) statusEl.textContent = 'Animated QR codes aren’t supported in this build.'; return; }
        try {
            _wrecUrDecoder.receivePart(t);
        } catch (e) {
            _wrecUrDecoder = new window.URDecoder();
            if (statusEl) statusEl.textContent = 'Bad frame — keep scanning…';
            return;
        }
        if (statusEl) statusEl.textContent = 'Scanning animated QR… ' + Math.round(_wrecUrDecoder.getProgress() * 100) + '%';
        if (!_wrecUrDecoder.isComplete()) return;
        if (!_wrecUrDecoder.isSuccess()) {
            _wrecUrDecoder = new window.URDecoder();
            if (statusEl) statusEl.textContent = 'Couldn’t assemble the animated QR — keep scanning…';
            return;
        }
        try {
            var ur = _wrecUrDecoder.resultUR();
            var urType = (ur.type || '').toLowerCase();
            if (urType === 'crypto-output' || urType === 'crypto-account') {
                descriptor = descv_decodeCryptoOutput(ur.cbor);
            } else if (urType === 'bytes') {
                var raw = window.CBOR.decode(Buffer.from(ur.cbor));
                var bytes = (raw instanceof Uint8Array) ? raw : ur.cbor;
                descriptor = '';
                for (var i = 0; i < bytes.length; i++) descriptor += String.fromCharCode(bytes[i]);
                descriptor = descriptor.trim();
            } else {
                _wrecUrDecoder = new window.URDecoder();
                if (statusEl) statusEl.textContent = 'That QR code is a "' + urType + '", not a descriptor.';
                return;
            }
        } catch (e) {
            _wrecUrDecoder = new window.URDecoder();
            if (statusEl) statusEl.textContent = 'Couldn’t decode the QR: ' + (e.message || e);
            return;
        }
    }

    _wrecScanDone = true;
    wrec_stopQR();
    document.getElementById('wrec-descriptor').value = descriptor;
    _wrecApplyDescriptor();
    showStatus(_wrecMeta ? 'Descriptor scanned. Now name each key.' : 'Scanned, but the descriptor couldn’t be read — see the message under it.', _wrecMeta ? 'success' : 'error');
}

/* ----------------------------------------------------------------
   _wrecRenderDocument(target, data, opts)
   Single source of truth for the wallet-record HTML. Used by both
   the live preview AND the print render so what you see is exactly
   what prints. `opts.qrCanvasId` lets each render target use its
   own QR canvas id (preview vs print) without colliding.
   ---------------------------------------------------------------- */
function _wrecRenderDocument(target, data, opts) {
    if (!target) return;
    opts = opts || {};
    var qrId = opts.qrCanvasId || 'wrec-qr-canvas';
    var esc  = _wrecEscape;

    // Wallet type display string — single-sig stays plain, multisig
    // shows the M-of-N threshold so the printed record is unambiguous.
    var typeLabel = data.type === 'multisig'
        ? 'Multisignature ' + esc(data.msM) + '-of-' + esc(data.msN)
        : 'Single-signature';

    // Keys-Used block — single-sig renders one inline "Seed Word Set:"
    // line; multisig renders a "Seed Word Sets:" heading followed by
    // one indented row per set ("Set 1 — …", "Set 2 — …", …) so the
    // printed record matches the multisig reference photo.
    var keysHtml = '';
    if (!data.seedSets || !data.seedSets.length) {
        keysHtml = '<div style="color: #999;"><em>(no seed word sets entered)</em></div>';
    } else if (data.seedSets.length === 1) {
        keysHtml =
            '<div style="margin-bottom: 0.15rem;">' +
                '<strong>Seed Word Set:</strong> ' + esc(data.seedSets[0]) +
            '</div>';
    } else {
        keysHtml = '<div><strong>Seed Word Sets:</strong></div>';
        for (var ks = 0; ks < data.seedSets.length; ks++) {
            keysHtml += '<div style="padding-left: 0.25rem;">Set ' + (ks + 1) + ' &mdash; ' + esc(data.seedSets[ks]) + '</div>';
        }
    }

    // Passphrase block — only rendered when "required" is checked. Each
    // entry in data.passphrases prints as its own pair of "Passphrase
    // applies to seed word set: …" + "Passphrase: …" lines so multisig
    // setups with different passphrases per key remain unambiguous.
    // Empty rows are filtered out so the print never carries blank entries.
    var ppHtml = '';
    if (data.ppRequired) {
        ppHtml =
            '<div style="margin-top: 0.4rem;"><strong>Passphrase Information</strong></div>' +
            '<div><strong>Passphrase required:</strong> Yes</div>';
        var nonEmpty = (data.passphrases || []).filter(function(p) {
            return (p && (p.target || p.value));
        });
        if (nonEmpty.length === 1) {
            // Single-passphrase shape — render as a flat block, matches
            // the original photo layout exactly.
            var p = nonEmpty[0];
            if (p.target) ppHtml += '<div><strong>Passphrase applies to seed word set:</strong> ' + esc(p.target) + '</div>';
            if (p.value)  ppHtml += '<div><strong>Passphrase:</strong> <span style="font-family: monospace;">' + esc(p.value) + '</span></div>';
        } else if (nonEmpty.length > 1) {
            // Multi-passphrase shape — number each pair so the heir can
            // map each passphrase to its target without ambiguity.
            for (var pi = 0; pi < nonEmpty.length; pi++) {
                var pn = pi + 1;
                ppHtml += '<div style="margin-top: 0.25rem;"><strong>Passphrase ' + pn + '</strong></div>';
                if (nonEmpty[pi].target) ppHtml += '<div style="padding-left: 0.25rem;"><strong>Applies to seed word set:</strong> ' + esc(nonEmpty[pi].target) + '</div>';
                if (nonEmpty[pi].value)  ppHtml += '<div style="padding-left: 0.25rem;"><strong>Passphrase:</strong> <span style="font-family: monospace;">' + esc(nonEmpty[pi].value) + '</span></div>';
            }
        }
    } else {
        ppHtml = '<div style="margin-top: 0.4rem;"><strong>Passphrase Information</strong></div>' +
                 '<div><strong>Passphrase required:</strong> No</div>';
    }

    // The descriptor block — monospace, word-broken so long xpubs
    // wrap rather than overflow the page.
    var descHtml = data.descriptor
        ? '<div style="font-family: monospace; font-size: 0.8125rem; word-break: break-all; line-height: 1.5;">' + esc(data.descriptor) + '</div>'
        : '<div style="color: #999; font-style: italic;">(no output descriptor — paste one above or click "Use the wallet I just built")</div>';

    target.innerHTML =
        // ── Top-half two-column layout ──
        '<div style="display: grid; grid-template-columns: 1fr 220px; gap: 1.5rem; align-items: start;">' +
            // Left column: metadata
            '<div style="font-size: 0.9375rem; line-height: 1.55;">' +
                '<div style="font-size: 1.125rem; margin-bottom: 0.7rem;"><strong>Wallet Record:</strong> <em>' + (data.title ? esc(data.title) : '<span style="color: #999;">untitled</span>') + '</em></div>' +
                (data.purpose
                    ? '<div style="margin-bottom: 0.45rem;"><strong>Wallet Purpose:</strong> <em>' + esc(data.purpose) + '</em></div>'
                    : '') +
                '<div style="margin-bottom: 0.25rem;"><strong>Wallet Type:</strong> <em>' + typeLabel + '</em></div>' +
                '<div style="margin-bottom: 0.45rem;"><strong>Script Type:</strong> <em>' + esc(data.script) + '</em></div>' +
                '<div><strong>Keys Used</strong></div>' +
                keysHtml +
                ppHtml +
            '</div>' +
            // Right column: descriptor QR
            '<div style="text-align: center;">' +
                '<canvas id="' + qrId + '" width="260" height="260" style="width: 220px; height: 220px; border: 1px solid #ddd; background: #fff;"></canvas>' +
            '</div>' +
        '</div>' +

        // ── Dotted divider (matches the photos) ──
        '<hr style="border: none; border-top: 1.5px dotted #888; margin: 1.4rem 0 1rem;">' +

        // ── Output Descriptor section (full-width, monospace) ──
        '<div style="font-size: 0.9375rem; line-height: 1.55;">' +
            '<div style="margin-bottom: 0.45rem;"><strong>Output Descriptor</strong></div>' +
            '<div style="font-weight: 600; margin-bottom: 0.4rem;">The descriptor below is a single continuous string of text. Line breaks are visual only.</div>' +
            descHtml +
        '</div>' +

        // ── First Receiving Address (m/0/0) ──
        // Renders directly beneath the descriptor as a verification anchor:
        // the heir derives addresses themselves and matches index 0 to this
        // string. Same monospace font as the descriptor so individual
        // characters (especially the bech32 separator "1") read clearly.
        // Omitted entirely when blank so a freshly-built record without a
        // pulled descriptor doesn't carry an empty heading.
        ((data.firstAddress && data.firstAddress.trim())
            ? '<div style="font-size: 0.875rem; line-height: 1.5; margin-top: 0.6rem;">' +
                  '<strong>First Receiving Address:</strong> ' +
                  '<span style="font-family: monospace; word-break: break-all;">' + esc(data.firstAddress.trim()) + '</span>' +
              '</div>'
            : '') +

        // ── Dotted divider ──
        '<hr style="border: none; border-top: 1.5px dotted #888; margin: 1rem 0 0.85rem;">' +

        // ── Boilerplate notes (matches the photos verbatim, sans the
        //    standalone "Passphrase: one continuous line…" paragraph
        //    which was removed per Task #178). Always renders first so
        //    the heir's import instructions sit in a fixed location;
        //    the user's freeform Additional Notes block appears below. ──
        '<div style="font-size: 0.875rem; line-height: 1.55;">' +
            '<div style="margin-bottom: 0.4rem;"><strong>Notes</strong></div>' +
            '<div style="margin-bottom: 0.55rem;"><strong>Use the QR code to import the output descriptor. This is the easiest and least error-prone method and should be tried first.</strong></div>' +
            '<div style="margin-bottom: 0.55rem;">If the QR code cannot be used, the output descriptor must be imported <strong>exactly as written</strong>, as a <strong>single continuous block of text</strong>. Do <strong>not</strong> add blank lines, extra spaces, line breaks, or indentation. Any added or missing characters &mdash; including spaces or line breaks &mdash; may cause the import to fail.</div>' +
        '</div>' +

        // ── User-supplied Additional Notes (omitted entirely when blank) ──
        // Now lives at the very bottom of the document, beneath the
        // boilerplate, so the heir-facing recovery advice is always the
        // first thing they read in the Notes footer and the user's
        // contextual notes form a closing remark on the record.
        ((data.notes && data.notes.trim())
            ? '<hr style="border: none; border-top: 1.5px dotted #888; margin: 1rem 0 0.8rem;">' +
              '<div style="font-size: 0.875rem; line-height: 1.55;">' +
                  '<div style="margin-bottom: 0.35rem;"><strong>Additional Notes</strong></div>' +
                  '<div>' + esc(data.notes.trim()) + '</div>' +
              '</div>'
            : '');
}

/* Renders the descriptor QR onto a canvas inside the document target.
   Uses the same QRCode.toCanvas pattern the Output Descriptor and
   BIP-85 print paths use. Returns a promise so the caller can await
   completion before firing window.print(). */
function _wrecRenderQR(canvasId, descriptor) {
    return new Promise(function(resolve) {
        var canvas = document.getElementById(canvasId);
        if (!canvas) { resolve(); return; }
        if (!window.QRCode || !window.QRCode.toCanvas || !descriptor) {
            // No library or no descriptor — leave the canvas blank.
            var ctx = canvas.getContext && canvas.getContext('2d');
            if (ctx) {
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.fillStyle = '#999';
                ctx.font = '14px sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('(no descriptor)', canvas.width / 2, canvas.height / 2);
            }
            resolve();
            return;
        }
        try {
            window.QRCode.toCanvas(canvas, descriptor, {
                width: canvas.width,
                margin: 1,
                color: { dark: '#000000', light: '#ffffff' }
            }, function() { resolve(); });
        } catch (_) { resolve(); }
    });
}

/* Repaint the on-screen preview from the current form. `force` is
   accepted for future ergonomics (e.g. a "Refresh Preview" button)
   but currently the function always rebuilds — fast enough that
   debouncing isn't worth it. */
function wrec_buildPreview(force) {
    var data = _wrecCollectFormData();
    var target = document.getElementById('wrec-preview');
    if (!target) return;
    _wrecRenderDocument(target, data, { qrCanvasId: 'wrec-qr-canvas' });
    _wrecRenderQR('wrec-qr-canvas', data.descriptor);
}

/* ----------------------------------------------------------------
   wrec_print — stage the print area, render its QR, set the body
   class, fire the native print dialog, then clean up.
   Mirrors bip85_print()/pp_print() exactly so the existing
   @media print blackout machinery picks it up.
   ---------------------------------------------------------------- */
async function wrec_print() {
    var data = _wrecCollectFormData();
    var printArea = document.getElementById('wrec-print-area');
    if (!printArea) return;

    // Render the document HTML first…
    _wrecRenderDocument(printArea, data, { qrCanvasId: 'wrec-print-qr-canvas' });
    // …then the QR onto its canvas before window.print() fires.
    await _wrecRenderQR('wrec-print-qr-canvas', data.descriptor);

    // Reveal the print area for the print compositor (the @media print
    // rules will hide it again on screen — this just lets the spooler
    // see it).
    printArea.style.display = 'block';
    document.body.classList.add('printing-wrec');

    // ── Dynamic PDF filename via document.title swap ──
    // Most browsers (Chromium, Firefox, WebKit) use document.title as the
    // default Save-as-PDF filename in the print dialog. We snapshot the
    // current title, swap in a record-specific one, and restore in the
    // post-print cleanup so the browser tab name doesn't stay changed
    // after the dialog closes.
    //
    // Format: "Wallet Record - <Title>" when the user typed a title,
    //         "Wallet Record" alone when the title is empty/whitespace.
    var _wrecOriginalTitle = document.title;
    var _wrecTitleStr = (data.title || '').trim();
    document.title = _wrecTitleStr
        ? 'Wallet Record - ' + _wrecTitleStr
        : 'Wallet Record';

    // Use rAF + a small timeout so the browser commits the layout
    // change before the print dialog snapshots the page.
    requestAnimationFrame(function() {
        setTimeout(function() {
            window.print();
            // Cleanup: matching delay used by pp_print/bip85_print so
            // the printer driver finishes its capture before we tear
            // down the print area. Restoring document.title here (rather
            // than immediately after window.print() returns) ensures
            // print compositors that read the title asynchronously still
            // see the record-specific value.
            setTimeout(function() {
                document.body.classList.remove('printing-wrec');
                printArea.style.display = 'none';
                printArea.innerHTML = '';   // don't leave a passphrase in the hidden copy
                document.title = _wrecOriginalTitle;
            }, 500);
        }, 60);
    });
}

/* Reset every form field to start a fresh record. */
function wrec_clearForm() {
    if (!confirm('Reset every Wallet Record field? This cannot be undone.')) return;
    wrec_init();
    showStatus('Wallet Record form reset.', 'success');
}

/**
 * Shared "Transfer Drive not mounted" reminder modal.
 * Reuses the same calm visual language as the print gatekeeper.
 * Displayed when a tool tries to save to the Transfer Drive but
 * window.vaultTransferDriveHandle is null.
 */
function _skbTransferReminder() {
    var existing = document.getElementById('skb-transfer-reminder');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'skb-transfer-reminder';
    overlay.style.cssText = 'position: fixed; inset: 0; z-index: 99999; background: rgba(0,0,0,0.88); display: flex; align-items: center; justify-content: center;';

    var card = document.createElement('div');
    card.style.cssText = 'max-width: 520px; padding: 2rem 2.25rem; background: var(--skb-bg-card, #1a1a1a); border: 2px solid var(--skb-border, #333); border-radius: 8px; text-align: center;';
    card.innerHTML =
        '<div style="font-family: var(--skb-mono); font-size: 1rem; font-weight: 900; color: var(--skb-text, #e0e0e0); letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 1rem;">TRANSFER DRIVE NOT MOUNTED</div>' +
        '<p style="font-size: 0.88rem; color: var(--skb-text, #e0e0e0); line-height: 1.65; margin: 0 0 0.75rem;">' +
        'This action saves a file to the Transfer Drive, but no drive is currently mounted.</p>' +
        '<p style="font-size: 0.88rem; color: var(--skb-text-muted, #aaa); line-height: 1.65; margin: 0 0 1.5rem;">' +
        'Return to the Dashboard and click <strong>Mount Transfer Drive</strong> to connect your exFAT partition, then try again.</p>' +
        '<button type="button" id="skb-transfer-reminder-ok" style="padding: 0.7rem 2rem; font-size: 0.95rem; font-weight: 700; ' +
        'background: var(--skb-primary, #f7931a); color: #fff; border: none; border-radius: 4px; cursor: pointer; ' +
        'font-family: var(--skb-mono); letter-spacing: 0.04em;">OK</button>';

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    document.getElementById('skb-transfer-reminder-ok').onclick = function() {
        overlay.remove();
    };
}


