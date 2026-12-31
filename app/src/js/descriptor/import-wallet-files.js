// =============================================
// WALLET EXPORT → DESCRIPTOR (Verify tab)
// Check Descriptor also takes wallet exports that aren't descriptors yet and
// converts them here, on the vault, before the usual checks:
//   - multisig setup files (BlueWallet, Coldcard, Sparrow's Coldcard export):
//     Name / Policy / Derivation / Format lines + one "FINGERPRINT: xpub" line
//     per cosigner;
//   - BSMS 1.0 records (descriptor + first address, which is then checked);
//   - descriptor files with comments (Sparrow) or a descriptor list (Core);
//   - one extended public key, with or without its key origin.
// A plain descriptor is passed through untouched. Private keys, seed lines,
// testnet keys and anything ambiguous are refused rather than guessed.
// =============================================
var _DESC_IMPORT_KEY_TYPES = {
    0x0488B21E: { net: 'main', p: 'xpub' }, 0x049D7CB2: { net: 'main', p: 'ypub' }, 0x04B24746: { net: 'main', p: 'zpub' },
    0x0295B43F: { net: 'main', p: 'Ypub' }, 0x02AA7ED3: { net: 'main', p: 'Zpub' },
    0x043587CF: { net: 'test', p: 'tpub' }, 0x044A5262: { net: 'test', p: 'upub' }, 0x045F1CF6: { net: 'test', p: 'vpub' },
    0x024289EF: { net: 'test', p: 'Upub' }, 0x02575483: { net: 'test', p: 'Vpub' }
};
var _DESC_IMPORT_FORMATS = {
    'P2WSH':      { wrap: ['wsh'],       name: 'Native SegWit multisig (P2WSH)', maxKeys: 20 },
    'P2SH-P2WSH': { wrap: ['sh', 'wsh'], name: 'Nested SegWit multisig (P2SH-P2WSH)', maxKeys: 20 },
    'P2WSH-P2SH': { wrap: ['sh', 'wsh'], name: 'Nested SegWit multisig (P2SH-P2WSH)', maxKeys: 20 },
    'P2SH':       { wrap: ['sh'],        name: 'Legacy multisig (P2SH)', maxKeys: 15 }
};

/* Private material anywhere in the text → a refusal message, else ''. */
function _descImportPrivateCheck(text) {
    if (/\b[xtyzuvYZUV]prv[1-9A-HJ-NP-Za-km-z]{20,}/.test(text)) {
        return 'This contains a private key (xprv). SafeKeep only takes public keys here — export the watch-only (public) version from your wallet instead.';
    }
    var wif = text.match(/\b[5KLc9][1-9A-HJ-NP-Za-km-z]{50,51}\b/g) || [];
    for (var i = 0; i < wif.length; i++) {
        try {
            var p = _base58checkDecode(wif[i]);
            if ((p.length === 33 || (p.length === 34 && p[33] === 1)) && (p[0] === 0x80 || p[0] === 0xef)) {
                return 'This contains a private key (WIF). SafeKeep only takes public keys here — export the watch-only (public) version from your wallet instead.';
            }
        } catch (_) { /* not base58check: not a WIF */ }
    }
    if (/^\s*seed\s*:/im.test(text)) {
        return 'This file contains a cosigner’s seed phrase (a “seed:” line), so it holds private keys. In BlueWallet, export the coordination setup instead (public keys only), then try again.';
    }
    if (/^\s*#?\s*passphrase\s*:/im.test(text)) {
        return 'This file contains a passphrase line, so it holds private information. Export the coordination setup (public keys only) instead, then try again.';
    }
    return '';
}

/* One extended public key → { xpub (standard xpub), p (original prefix) }; throws a readable error. */
function _descImportKey(key, label) {
    var payload;
    try { payload = _base58checkDecode(key); } catch (_) { payload = null; }
    if (!payload || payload.length !== 78) throw new Error(label + ' isn’t a valid extended public key (the characters don’t check out). Copy it again.');
    var v = ((payload[0] << 24) | (payload[1] << 16) | (payload[2] << 8) | payload[3]) >>> 0;
    var t = _DESC_IMPORT_KEY_TYPES[v];
    if (!t) throw new Error(label + ' isn’t an extended public key SafeKeep knows (expected xpub, ypub, zpub, Ypub or Zpub).');
    if (t.net !== 'main') throw new Error(label + ' is a testnet key (' + t.p + '). SafeKeep works with mainnet wallets only.');
    return { xpub: _descNormalizeXpub(key), p: t.p };
}

/* "m/48'/0'/0'/2'" or "48h/0h/0h/2h" → "48'/0'/0'/2'"; '' for none; null if malformed. */
function _descImportPath(raw) {
    var s = String(raw || '').trim().replace(/^m\/?/i, '');
    if (!s) return '';
    if (!/^\d+[\x27hH]?(\/\d+[\x27hH]?)*$/.test(s)) return null;
    return s.replace(/[hH]/g, "'");
}

function _descImportWithChecksum(body) { return body + '#' + desc_checksum(body); }

function _descImportSetup(text) {
    var lines = text.split('\n');
    var head = lines.filter(function(l) { return /^\s*#/.test(l); }).join(' ');
    var source = /bluewallet/i.test(head) ? 'BlueWallet multisig setup file'
               : /coldcard/i.test(head) ? 'Coldcard multisig setup file'
               : 'multisig setup file (BlueWallet / Coldcard format)';
    if (/sparrow/i.test(head)) source += ' (exported from Sparrow)';
    var policy = null, format = null, formatRaw = '', defaultPath = '', curPath = null, name = '';
    var keys = [];
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line) continue;
        var dm = /^#?\s*derivation\s*:\s*(\S+)\s*$/i.exec(line);
        if (dm) {
            var pth = _descImportPath(dm[1]);
            if (pth === null) throw new Error('The derivation path “' + dm[1] + '” on line ' + (i + 1) + ' isn’t a valid path.');
            if (keys.length === 0 && !/^#/.test(line) && curPath === null) defaultPath = pth;
            curPath = pth;
            continue;
        }
        if (/^#/.test(line)) continue;
        var km = /^([0-9A-Fa-f]{8})\s*:\s*(\S+)$/.exec(line);
        if (km) {
            var label = 'Key ' + (keys.length + 1) + ' (' + km[1].toUpperCase() + ')';
            var k = _descImportKey(km[2], label);
            keys.push({ fp: km[1].toLowerCase(), path: curPath !== null ? curPath : defaultPath, xpub: k.xpub, p: k.p, label: label });
            curPath = null;
            continue;
        }
        var hm = /^([A-Za-z][A-Za-z ]*?)\s*:\s*(.*)$/.exec(line);
        if (!hm) continue;
        var field = hm[1].toLowerCase(), val = hm[2].trim();
        if (field === 'name') name = val;
        else if (field === 'policy') {
            var pm = /^(\d+)\s*of\s*(\d+)$/i.exec(val);
            if (!pm) throw new Error('The policy line (“' + val + '”) isn’t in the form “2 of 3”.');
            policy = { m: parseInt(pm[1], 10), n: parseInt(pm[2], 10) };
        } else if (field === 'format') {
            formatRaw = val;
            format = _DESC_IMPORT_FORMATS[val.toUpperCase()] || null;
        }
    }
    if (!policy) throw new Error('The setup file has no “Policy: M of N” line, so the number of signatures needed is unknown. Export the file again.');
    if (!formatRaw) throw new Error('The setup file has no “Format:” line (P2WSH, P2SH-P2WSH or P2SH), so the address type is unknown. SafeKeep won’t guess it — export the file again.');
    if (!format) throw new Error('The format “' + formatRaw + '” isn’t one SafeKeep knows. Expected P2WSH, P2SH-P2WSH or P2SH.');
    if (keys.length !== policy.n) {
        throw new Error('The policy says ' + policy.m + ' of ' + policy.n + ', but the file has ' + keys.length + ' key' + (keys.length === 1 ? '' : 's') + '. The file looks incomplete or edited — export it again.');
    }
    if (policy.m < 1 || policy.m > policy.n) throw new Error('The policy “' + policy.m + ' of ' + policy.n + '” doesn’t make sense.');
    if (policy.n > format.maxKeys) throw new Error(format.name + ' allows at most ' + format.maxKeys + ' keys; this file has ' + policy.n + '.');
    var seen = {};
    keys.forEach(function(k) {
        if (seen[k.xpub]) throw new Error(k.label + ' is the same key as ' + seen[k.xpub] + '. Each cosigner needs its own key.');
        seen[k.xpub] = k.label;
        if (k.p === 'Zpub' && format.wrap.join('-') !== 'wsh') throw new Error(k.label + ' is a Zpub (Native SegWit multisig key), but the file says Format: ' + formatRaw + '. SafeKeep won’t guess which is right.');
        if (k.p === 'Ypub' && format.wrap.join('-') !== 'sh-wsh') throw new Error(k.label + ' is a Ypub (Nested SegWit multisig key), but the file says Format: ' + formatRaw + '. SafeKeep won’t guess which is right.');
    });
    var notes = [];
    if (name) notes.push('Wallet name: ' + name);
    notes.push(policy.m + ' of ' + policy.n + ', ' + format.name + ', sorted keys (BIP-67).');
    var noPath = keys.filter(function(k) { return !k.path; }).map(function(k) { return k.label; });
    if (noPath.length) notes.push('No derivation path for ' + noPath.join(', ') + ' — only the fingerprint is recorded for ' + (noPath.length > 1 ? 'them' : 'it') + '. Addresses are not affected.');
    var converted = keys.filter(function(k) { return k.p !== 'xpub'; });
    if (converted.length) notes.push(converted.map(function(k) { return k.label + ' ' + k.p; }).join(', ') + ' converted to xpub (same key, standard prefix).');
    var inner = 'sortedmulti(' + policy.m + ',' + keys.map(function(k) {
        return '[' + k.fp + (k.path ? '/' + k.path : '') + ']' + k.xpub + '/<0;1>/*';
    }).join(',') + ')';
    var body = format.wrap.reduceRight(function(acc, w) { return w + '(' + acc + ')'; }, inner);
    return { ok: true, converted: true, descriptor: _descImportWithChecksum(body), label: 'Converted from ' + source, notes: notes };
}

function _descImportBsms(text) {
    var lines = text.split('\n').map(function(l) { return l.trim(); }).filter(Boolean);
    if (lines.length < 4) throw new Error('This BSMS record is incomplete: it needs 4 lines (BSMS 1.0, descriptor, path restrictions, first address).');
    var d = lines[1], csm = /^(.*)#([0-9a-z]{8})$/i.exec(d);
    if (csm && desc_checksum(csm[1]) !== csm[2].toLowerCase()) throw new Error('The descriptor checksum in the BSMS record doesn’t match — a character is wrong or missing.');
    var body = csm ? csm[1] : d;
    var restr = lines[2].replace(/\s+/g, '');
    if (body.indexOf('/**') !== -1) {
        if (!/^(\/0\/\*,\/1\/\*|Nopathrestrictions)$/i.test(restr)) {
            throw new Error('The BSMS record limits the wallet to “' + lines[2] + '”, which SafeKeep doesn’t support. Expected /0/*,/1/*.');
        }
        body = body.split('/**').join('/<0;1>/*');
    }
    return { ok: true, converted: true, descriptor: _descImportWithChecksum(body), label: 'Converted from a BSMS 1.0 wallet record',
             notes: ['The record’s first address (' + lines[3] + ') is checked against the descriptor below.'], expectFirstAddress: lines[3] };
}

function _descImportDescriptorList(text) {
    var isJson = /^[\[\x7b]/.test(text);
    var body = text.split('\n').filter(function(l) { return !/^\s*#/.test(l); }).join('\n');
    var cands = body.split(/[\s\x22\x27\x60]+/).map(function(t) { return t.replace(/,$/, ''); })
        .filter(function(t) { return /^(sh|wsh|wpkh|pkh|tr|sp)\(/.test(t); });
    var uniq = cands.filter(function(c, i) { return cands.indexOf(c) === i; });
    if (!uniq.length) return null;
    uniq.forEach(function(c) {
        var m = /^(.*)#([0-9a-z]{8})$/i.exec(c);
        if (m && desc_checksum(m[1]) !== m[2].toLowerCase()) throw new Error('The checksum of the descriptor “' + c.slice(0, 24) + '…” doesn’t match — a character is wrong or missing.');
    });
    var strip = function(c) { return c.replace(/#[0-9a-z]{8}$/i, ''); };
    var src = isJson ? 'a descriptor list (Bitcoin Core format)' : 'a descriptor file';
    var multi = uniq.filter(function(c) { return c.indexOf('<0;1>') !== -1; });
    if (multi.length === 1) return { ok: true, converted: true, descriptor: multi[0], label: 'Taken from ' + src + ' (its receive-and-change descriptor)', notes: [] };
    if (multi.length > 1) throw new Error('This file holds ' + multi.length + ' different wallets’ descriptors. Paste just the one to check.');
    if (uniq.length === 2) {
        var r = uniq.filter(function(c) { return strip(c).indexOf('/0/*') !== -1; });
        var ch = uniq.filter(function(c) { return strip(c).indexOf('/1/*') !== -1; });
        if (r.length === 1 && ch.length === 1 &&
            strip(r[0]).split('/0/*').join('/<0;1>/*') === strip(ch[0]).split('/1/*').join('/<0;1>/*')) {
            return { ok: true, converted: true, descriptor: _descImportWithChecksum(strip(r[0]).split('/0/*').join('/<0;1>/*')),
                     label: 'Combined from ' + src + ': its receive (…/0/*) and change (…/1/*) descriptors', notes: [] };
        }
    }
    if (uniq.length === 1) return { ok: true, converted: true, descriptor: uniq[0], label: 'Taken from ' + src, notes: [] };
    throw new Error('This file holds ' + uniq.length + ' descriptors that aren’t one wallet’s receive and change pair. Paste just the one to check.');
}

function _descImportSingleKey(text) {
    var m = /^(?:\[([0-9A-Fa-f]{8})((?:\/\d+[\x27hH]?)*)\])?([a-zA-Z]{4}[1-9A-HJ-NP-Za-km-z]{100,112})$/.exec(text);
    if (!m) return null;
    var k = _descImportKey(m[3], 'The key');
    var path = m[2] ? _descImportPath(m[2].slice(1)) : '';
    if (k.p === 'Ypub' || k.p === 'Zpub') {
        throw new Error('This is a multisig cosigner key (' + k.p + '). One key can’t describe a multisig wallet — import the wallet’s multisig setup file or descriptor instead.');
    }
    var purpose = path ? path.split('/')[0] : '';
    if (purpose === "48'" || purpose === "45'") {
        throw new Error('This key’s path (m/' + path + ') is a multisig cosigner path. One key can’t describe a multisig wallet — import the multisig setup file or descriptor instead.');
    }
    var types = {
        wpkh: { body: 'wpkh(%)',     name: 'Native SegWit (P2WPKH)' },
        shw:  { body: 'sh(wpkh(%))', name: 'Nested SegWit (P2SH-P2WPKH)' },
        pkh:  { body: 'pkh(%)',      name: 'Legacy (P2PKH)' },
        tr:   { body: 'tr(%)',       name: 'Taproot (P2TR)' }
    };
    var byPath = { "84'": 'wpkh', "49'": 'shw', "44'": 'pkh', "86'": 'tr' }[purpose] || '';
    var byPrefix = { zpub: 'wpkh', ypub: 'shw' }[k.p] || '';
    if (byPath && byPrefix && byPath !== byPrefix) {
        throw new Error('The key prefix (' + k.p + ') says ' + types[byPrefix].name + ' but its path (m/' + path + ') says ' + types[byPath].name + '. SafeKeep won’t guess which is right.');
    }
    var pick = byPrefix || byPath || 'pkh', why;
    if (byPrefix) why = 'from the ' + k.p + ' prefix';
    else if (byPath) why = 'from the key path m/' + path;
    else why = 'ASSUMED: a bare xpub doesn’t say which address type it is, and xpub officially means Legacy. If your wallet uses another type, paste the key with its origin, e.g. [fingerprint/84\'/0\'/0\']xpub…, or as a zpub/ypub';
    var origin = m[1] ? '[' + m[1].toLowerCase() + (path ? '/' + path : '') + ']' : '';
    var keyExpr = origin + k.xpub + '/<0;1>/*';
    var notes = ['Address type: ' + types[pick].name + ' — ' + why + '.'];
    if (k.p !== 'xpub') notes.push(k.p + ' converted to xpub (same key, standard prefix).');
    if (!origin) notes.push('No key origin (fingerprint and path) was given, so it isn’t in the descriptor. Addresses are not affected.');
    return { ok: true, converted: true, descriptor: _descImportWithChecksum(types[pick].body.replace('%', keyExpr)),
             label: 'Built from a single extended public key (' + k.p + ')', notes: notes, assumed: !byPrefix && !byPath };
}

/* Text that arrived as hex (some wallets put the setup file's bytes in a QR
   as hex digits) → the text itself, else null. */
function _descImportFromHex(text) {
    var h = text.replace(/\s+/g, '');
    if (h.length < 40 || h.length % 2 || !/^[0-9a-fA-F]+$/.test(h)) return null;
    var bytes = new Uint8Array(h.length / 2);
    for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.substr(i * 2, 2), 16);
    var s;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { return null; }
    return /[\u0000-\u0008\u000e-\u001f]/.test(s) ? null : s;
}

/* A multisig setup file whose line breaks were lost ("…2026Policy: 2 of
   3Derivation: m/48'/0'/0'/2'Format: P2WSH# derivation: …8C466A54: xpub…")
   → the same file with its lines back. Only used when the text has no line
   breaks at all and clearly is such a file. */
function _descImportRestoreLines(text) {
    if (text.indexOf('\n') !== -1 || !/Policy\s*:/i.test(text) || !/[0-9A-Fa-f]{8}\s*:\s*[A-Za-z]pub/.test(text)) return text;
    return text
        .replace(/\s*(#)/g, '\n$1')
        .replace(/\s*(Name|Policy|Derivation|Format|seed|passphrase)\s*:/gi, '\n$1:')
        .replace(/(#\s*)\n(derivation:)/gi, '$1$2')
        .replace(/\s*([0-9A-Fa-f]{8})\s*:\s*(?=[xyzYZtuvUV]pub)/g, '\n$1: ')
        .replace(/^\n+/, '');
}

/* A single-key JSON export ({"xfp","xpub","path"}, as BlueWallet / Coldcard
   share one cosigner) → "[xfp/path]xpub", else null. */
function _descImportJsonKey(text) {
    if (!/^\x7b/.test(text)) return null;
    var j;
    try { j = JSON.parse(text); } catch (_) { return null; }
    if (!j || typeof j !== 'object') return null;
    var key = j.xpub || j.Zpub || j.zpub || j.Ypub || j.ypub;
    var fp = j.xfp || j.fingerprint || j.master_fingerprint;
    var path = j.path || j.deriv || j.derivation;
    if (typeof key !== 'string') {
        if (j.bip84 || j.bip49 || j.bip44 || j.bip48_2 || j.bip48_1) {
            throw new Error('This is a hardware wallet’s key export with several accounts in it. Export the wallet itself instead (a multisig setup file or descriptor from your wallet app).');
        }
        return null;
    }
    if (typeof fp === 'string' && /^[0-9A-Fa-f]{8}$/.test(fp) && typeof path === 'string') {
        var p = _descImportPath(path);
        if (p === null) throw new Error('The key path “' + path + '” in this file isn’t a valid path.');
        return '[' + fp.toLowerCase() + (p ? '/' + p : '') + ']' + key.trim();
    }
    return key.trim();
}

/* Main entry: raw Verify input → { ok, error, converted, descriptor, label, notes, expectFirstAddress }. */
/* A wallet export pasted or relayed (The Courier) as QR text: BBQr
   ("B$…", which Sparrow and COLDCARD can show) or UR ("UR:CRYPTO-OUTPUT/…",
   "UR:BYTES/…", one or more parts). Decode it to a descriptor or the text
   inside, then read that as usual. The camera scanner does the same with
   frames it sees. Anything else passes through unchanged. */
async function _descImportUnwrap(raw) {
    var t = String(raw || '').trim();
    if (/^ur:/i.test(t)) return _descImportFromUrText(t);
    if (!/^B\$[H2Z][A-Z][0-9A-Z]{4}/.test(t)) return raw;
    var r = await _bbqrDecode(t);
    if (r.type !== 'U' && r.type !== 'J') {
        throw new Error('This BBQr code holds ' + ({ P: 'a transaction to sign (PSBT): open it in the PSBT Signer', T: 'a signed transaction', B: 'a binary file' }[r.type] || 'something other than text') + ', not a wallet.');
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(r.bytes);
}

/* UR text (one frame, or several separated by spaces or new lines) →
   a descriptor (crypto-output / crypto-account) or text (bytes). */
function _descImportFromUrText(t) {
    var frames = t.split(/\s+/).filter(Boolean);
    if (!window.URDecoder) throw new Error('The UR decoder isn’t available.');
    var dec = new (window.URDecoder)();
    frames.forEach(function (f) {
        try { dec.receivePart(f.toLowerCase()); } catch (e) { throw new Error('This UR code is damaged (' + (e && e.message ? e.message : e) + ').'); }
    });
    if (!dec.isComplete()) {
        throw new Error('This UR code is animated and only part of it arrived (' + Math.round(dec.getProgress() * 100) + '%). Scan it with Scan QR / UR / Courier, or show it as a single QR code.');
    }
    if (!dec.isSuccess()) throw new Error('This UR code didn’t check out (checksum error). Scan it again.');
    var ur = dec.resultUR(), type = String(ur.type || '').toLowerCase();
    if (type === 'crypto-output' || type === 'crypto-account') return descv_decodeCryptoOutput(ur.cbor);
    if (type === 'bytes') {
        var raw = window.CBOR.decode(Buffer.from(ur.cbor));
        var bytes = (raw instanceof Uint8Array || Buffer.isBuffer(raw)) ? raw : ur.cbor;
        return new TextDecoder('utf-8').decode(new Uint8Array(bytes)).replace(/^\uFEFF/, '').trim();
    }
    if (type === 'crypto-psbt') throw new Error('This UR code holds a transaction to sign (PSBT): open it in the PSBT Signer.');
    throw new Error('This UR code is a “' + type + '”, not a wallet. Show the wallet’s output descriptor (crypto-output) instead.');
}

function _descImportConvert(raw) {
    var text = String(raw || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().replace(/^bitcoin:(\/\/)?/i, '');
    if (!text) return { ok: false, error: 'Paste, scan or load an output descriptor or wallet export first.' };
    var fromHex = _descImportFromHex(text);
    if (fromHex) text = fromHex.replace(/\r\n?/g, '\n').trim();
    text = _descImportRestoreLines(text);
    var priv = _descImportPrivateCheck(text);
    if (priv) return { ok: false, error: priv };
    try {
        var jsonKey = _descImportJsonKey(text);
        if (jsonKey) {
            var fromJson = _descImportSingleKey(jsonKey);
            if (fromJson) { fromJson.label += ', from a key export (JSON)'; return fromJson; }
        }
        var isSetup = /^\s*policy\s*:/im.test(text) || /^\s*format\s*:/im.test(text) ||
                      /^\s*[0-9A-Fa-f]{8}\s*:\s*[a-zA-Z]{4}[1-9A-HJ-NP-Za-km-z]{100,}\s*$/m.test(text);
        if (isSetup) return _descImportSetup(text);
        if (/^BSMS\s+1\.0\b/.test(text)) return _descImportBsms(text);
        // A plain descriptor (no comment lines, no JSON) is passed through untouched.
        if (/^(sh|wsh|wpkh|pkh|tr|sp)\(/.test(text) && !/^\s*#/m.test(text) && text.indexOf('"') === -1 && !/\n\s*\n/.test(text)) {
            return { ok: true, converted: false, descriptor: text };
        }
        var single = _descImportSingleKey(text);
        if (single) return single;
        var list = _descImportDescriptorList(text);
        if (list) return list;
    } catch (e) {
        return { ok: false, error: e.message };
    }
    var head = text.slice(0, 40).replace(/\s+/g, ' ');
    return { ok: false, error: 'SafeKeep doesn’t recognize this. Paste an output descriptor, a multisig setup file (BlueWallet, Coldcard, Sparrow…), a BSMS record, or an extended public key (xpub / ypub / zpub). ' +
             'Received ' + text.length + ' characters, starting “' + head + (text.length > 40 ? '…' : '') + '”.' };
}

/* Show (or hide, with null) the "converted from …" card above the result. */
function _descShowConverted(conv) {
    var box = document.getElementById('desc-verify-converted');
    if (!box) return;
    if (!conv) { box.style.display = 'none'; return; }
    document.getElementById('desc-verify-converted-label').textContent = conv.label;
    document.getElementById('desc-verify-converted-text').textContent = conv.descriptor;
    var notes = document.getElementById('desc-verify-converted-notes');
    notes.innerHTML = '';
    (conv.notes || []).forEach(function(n) {
        var d = document.createElement('div');
        d.textContent = n;
        if (/ASSUMED/.test(n)) { d.style.color = 'var(--skb-warning, #f59e0b)'; d.style.fontWeight = '600'; }
        notes.appendChild(d);
    });
    box.style.display = 'block';
}

/* Load a wallet export or descriptor from a file (Transfer Drive). Text only, read in memory. */
var DESC_VERIFY_FILE_MAX = 256 * 1024;
function desc_verifyLoadFile(event) {
    var file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > DESC_VERIFY_FILE_MAX) {
        showStatus('“' + _wrecEscape(file.name) + '” is too large for a wallet export (' + Math.round(file.size / 1024) + ' KB). Pick the setup or descriptor file.', 'error');
        return;
    }
    var reader = new FileReader();
    reader.onload = function(e) {
        _descVerifyFromBytes(new Uint8Array(e.target.result), file.name);
    };
    reader.readAsArrayBuffer(file);
}

/* Bytes from a file or a Courier transfer → text in the input → Check Descriptor. */
function _descVerifyFromBytes(bytes, name) {
    var text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { text = null; }
    if (text === null || /[\u0000-\u0008\u000e-\u001f]/.test(text)) {
        showStatus('“' + _wrecEscape(name) + '” isn’t a text file, so it can’t be a wallet export or descriptor.', 'error');
        return;
    }
    var input = document.getElementById('desc-verify-input');
    if (input) input.value = text.replace(/^﻿/, '').trim();
    showStatus('Loaded “' + _wrecEscape(name) + '” — checking...', 'success');
    desc_verify();
}

/* Receive / change address rows for the Verify card (count per chain). */
function _descVerifyAddrRows(p, chain, count) {
    if (p.kind === 'sp') {
        return chain === 0
            ? '<div style="margin-bottom: 0.3rem; word-break: break-all;">' + p.firstAddress + '</div>'
            : '<div style="color: var(--skb-text-muted);">Silent Payments use one static address — no change chain.</div>';
    }
    if (p.addressNote) return '<div style="color: var(--skb-warning, #f59e0b);">' + _wrecEscape(p.addressNote) + '</div>';
    var nodes = _descChainNodes(p.keys, chain);
    if (!nodes) return '<div style="color: var(--skb-text-muted);">This descriptor has no change chain (its keys end in a fixed …/0/*).</div>';
    var html = '';
    for (var i = 0; i < count; i++) {
        var pubs = nodes.map(function(n) { return n.deriveChild(i).publicKey; });
        var addr = _wrecAddressFromPubkeys(p.kind, p.sorted, p.msM, pubs);
        html += '<div style="margin-bottom: 0.3rem;"><span style="color: var(--skb-text-muted);">m/' + chain + '/' + i + '</span> &nbsp; ' + addr + '</div>';
    }
    return html;
}

async function desc_verify() {
    var btn = document.getElementById('desc-verify-btn');
    var resultDiv = document.getElementById('desc-verify-result');
    var bannerDiv = document.getElementById('desc-verify-banner');
    var detailsDiv = document.getElementById('desc-verify-details');
    var useBtn = document.getElementById('desc-verify-use-btn');
    var seq = ++_descVerifySeq;
    _descVerified = null;
    if (useBtn) useBtn.style.display = 'none';
    _descShowConverted(null);

    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }
        resultDiv.style.display = 'none';

        // Wallet exports (multisig setup files, BSMS, single keys …) are
        // converted to a descriptor first; a descriptor passes through as is.
        var conv = _descImportConvert(await _descImportUnwrap(document.getElementById('desc-verify-input').value));
        if (seq !== _descVerifySeq) return;   // edited, or checked again, meanwhile
        if (!conv.ok) throw new Error(conv.error);
        if (conv.converted) _descShowConverted(conv);
        var rawDesc = conv.descriptor;

        // Same reader as the Wallet Record: checksum checked, private keys
        // refused, every single-sig and multisig shape the app supports.
        var parsed = _wrecParseDescriptor(rawDesc);
        if (!parsed.ok) throw new Error(parsed.error || 'This descriptor couldn’t be read.');
        if (conv.expectFirstAddress && parsed.firstAddress !== conv.expectFirstAddress) {
            throw new Error('The first address in the file (' + conv.expectFirstAddress + ') doesn’t match the one worked out from its descriptor (' +
                            (parsed.firstAddress || 'none') + '). Don’t use this wallet record.');
        }
        (parsed.warnings || []).forEach(function(w) { if (w !== parsed.pathWarning) showStatus(_wrecEscape(w), 'warning'); });

        var bip39 = window.BtcMath.bip39;
        var HDKey = window.BtcMath.HDKey;
        if (!bip39 || !HDKey || !window.BtcMath.btcSigner) throw new Error('Core crypto libraries not loaded.');

        // ---- Optional: can the loaded seed sign for it? ----
        var seed = window.SeedSession ? window.SeedSession.get() : null;
        var haveSeed = !!(seed && seed.mnemonic) && parsed.kind !== 'sp';
        var matchFound = false, matchedKeyIdx = -1, myFingerprint = '';
        if (haveSeed) {
            // Exact passphrase — no trim (see desc-passphrase note above).
            var passphrase = document.getElementById('desc-verify-passphrase').value || '';
            var seedBytes = await bip39.mnemonicToSeed(seed.mnemonic, passphrase);
            if (seq !== _descVerifySeq) return;
            var rootNode = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
            myFingerprint = rootNode.fingerprint.toString(16).padStart(8, '0').toLowerCase();
            var descNodes = parsed.keys.map(function(k) {
                try { return HDKey.fromExtendedKey(_descNormalizeXpub(k.xpub)); } catch (e) { return null; }
            });
            var sameKey = function(a, b) {
                return a && b && desc_arraysEqual(a.publicKey, b.publicKey) && desc_arraysEqual(a.chainCode, b.chainCode);
            };
            // 1. The key whose fingerprint is ours, at its own path.
            for (var ki = 0; ki < parsed.keys.length && !matchFound; ki++) {
                var key = parsed.keys[ki];
                if (key.fingerprint === myFingerprint && key.path) {
                    try {
                        if (sameKey(rootNode.derive('m/' + key.path.replace(/h/g, "'")), descNodes[ki])) { matchFound = true; matchedKeyIdx = ki; }
                    } catch (e) { /* not derivable — not a match */ }
                }
            }
            // 2. Fingerprint missing or wrong: try the common account paths.
            var commonPaths = ["84'/0'/0'", "86'/0'/0'", "49'/0'/0'", "44'/0'/0'", "48'/0'/0'/2'", "48'/0'/0'/1'", "48'/0'/0'/0'"];
            for (var ci = 0; ci < commonPaths.length && !matchFound; ci++) {
                var tryNode;
                try { tryNode = rootNode.derive('m/' + commonPaths[ci]); } catch (e) { continue; }
                for (var kj = 0; kj < descNodes.length && !matchFound; kj++) {
                    if (sameKey(tryNode, descNodes[kj])) { matchFound = true; matchedKeyIdx = kj; }
                }
            }
        }

        // ---- Addresses (worked out from the descriptor alone) ----
        var recvHtml = _descVerifyAddrRows(parsed, 0, 3);
        var changeHtml = _descVerifyAddrRows(parsed, 1, 3);

        var descType = parsed.script + (parsed.isMulti ? ' (' + parsed.msM + '-of-' + parsed.msN + ')' : '');
        var descFps = parsed.keys.map(function(k) { return (k.fingerprint || '?').toUpperCase(); }).join(', ');

        if (!haveSeed) {
            bannerDiv.style.background = 'var(--skb-bg-input)';
            bannerDiv.style.border = '2px solid var(--skb-border)';
            bannerDiv.innerHTML =
                '<div style="font-size: 1.6rem; font-weight: 800; color: var(--skb-text); letter-spacing: 3px; margin-bottom: 0.4rem;">WATCH-ONLY</div>' +
                '<div style="font-size: 0.85rem; color: var(--skb-text-muted);">' +
                (parsed.kind === 'sp' ? 'Silent Payment descriptors aren’t checked against a seed here.'
                                      : 'No seed is loaded, so SafeKeep can’t check whether it can sign for this wallet.') +
                ' You can still use it to show and check receive addresses.</div>';
        } else if (matchFound) {
            bannerDiv.style.background = 'rgba(3,218,198,0.15)';
            bannerDiv.style.border = '3px solid var(--skb-accent)';
            bannerDiv.innerHTML =
                '<div style="font-size: 2.8rem; font-weight: 900; color: var(--skb-accent); letter-spacing: 6px; margin-bottom: 0.5rem;">MATCH</div>' +
                '<div style="font-size: 0.9rem; color: var(--skb-text);">This seed <strong>owns</strong> the private keys for this descriptor.' +
                (parsed.keys.length > 1 ? ' (Key ' + (matchedKeyIdx + 1) + ' of ' + parsed.keys.length + ')' : '') + '</div>';
        } else {
            bannerDiv.style.background = 'rgba(255,60,60,0.12)';
            bannerDiv.style.border = '3px solid var(--skb-danger)';
            bannerDiv.innerHTML =
                '<div style="font-size: 2.8rem; font-weight: 900; color: var(--skb-danger); letter-spacing: 4px; margin-bottom: 0.5rem;">MISMATCH</div>' +
                '<div style="font-size: 1rem; font-weight: 700; color: var(--skb-danger); margin-bottom: 0.25rem;">WATCH-ONLY</div>' +
                '<div style="font-size: 0.85rem; color: var(--skb-text);">This seed <strong>cannot sign</strong> for this descriptor. The wallet is watch-only with this seed.</div>';
        }

        var pathWarn = document.getElementById('desc-verify-path-warning');
        if (pathWarn) { pathWarn.textContent = parsed.pathWarning ? '\u26a0 ' + parsed.pathWarning : ''; pathWarn.hidden = !parsed.pathWarning; }
        document.getElementById('desc-verify-type').textContent = descType;
        document.getElementById('desc-verify-fp').textContent = descFps;
        document.getElementById('desc-verify-my-fp').textContent = haveSeed ? myFingerprint.toUpperCase() : '— (no seed loaded)';
        document.getElementById('desc-verify-recv-addrs').innerHTML = recvHtml;
        document.getElementById('desc-verify-change-addrs').innerHTML = changeHtml;

        _descVerified = { descriptor: parsed.descriptor, parsed: parsed };
        if (useBtn) useBtn.style.display = parsed.addressNote ? 'none' : '';
        // Import: save it right here (a single address can't be a wallet).
        var _impSave = document.getElementById('desc-import-save');
        if (_impSave) _impSave.style.display = parsed.addressNote ? 'none' : '';
        var _impRes = document.getElementById('desc-import-save-result');
        if (_impRes) { _impRes.style.display = 'none'; _impRes.textContent = ''; }
        detailsDiv.style.display = 'block';
        resultDiv.style.display = 'block';

    } catch (e) {
        if (seq !== _descVerifySeq) return;
        // Messages can quote the pasted / scanned text: never insert it as HTML.
        showStatus('Descriptor check failed: ' + _wrecEscape(e.message), 'error');
    } finally {
        if (btn && seq === _descVerifySeq) { btn.disabled = false; btn.textContent = 'Check Descriptor'; }
    }
}

// Load the checked descriptor into the output card, as watch-only: the
// Receive panel, address export, Bitcoin Core export, QR and Print PDF then
// work for a wallet built in another app. No keys are involved.
function desc_useVerified() {
    var v = _descVerified;
    if (!v || v.parsed.addressNote) return;
    _descLoadWatchOnly(v.descriptor, v.parsed, 'Loaded as a watch-only wallet: ');
}

/* Show a parsed descriptor in the output card as a watch-only wallet. */
/*
 * "How this wallet is built", read from the descriptor alone (so it is
 * complete whatever seed is loaded): address type, how many keys sign and
 * whether their order matters, and each key's fingerprint, path and xpub.
 * A key whose fingerprint is the loaded seed's is marked "this seed".
 * Everything is set with textContent.
 */
function _descRenderComposition(descriptor) {
    var box = document.getElementById('desc-composition');
    if (!box) return;
    box.textContent = '';
    box.hidden = true;
    var p;
    try { p = _wrecParseDescriptor(descriptor); } catch (e) { return; }
    if (!p || !p.ok || !p.keys || !p.keys.length) return;
    var make = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    box.appendChild(make('h4', null, 'How this wallet is built'));
    var sum;
    if (p.kind === 'sp') sum = p.script + ': a Silent Payment wallet, with a scan key and a spend key.';
    else if (p.isMulti) sum = p.script + ' · ' + p.msM + ' of ' + p.msN + ' keys must sign · ' +
        (p.sorted ? 'the keys can be listed in any order (sortedmulti)' : 'the keys are used in this fixed order (multi)');
    else sum = p.script + ' · one key signs';
    box.appendChild(make('p', 'desc-comp-sum', sum));
    var mine = '';
    try {
        var M = window.BtcMath;
        var mnemonic = desc_state.loadedSeed || (window.SeedSession && window.SeedSession.get ? (window.SeedSession.get() || {}).mnemonic : '');
        if (M && mnemonic) {
            // Without a passphrase: the fingerprint a key's origin names.
            var fpKey = 'fp:' + mnemonic;
            if (_descCompFpCache.key !== fpKey) {
                var root = M.HDKey.fromMasterSeed(M.bip39.mnemonicToSeedSync(mnemonic, ''));
                _descCompFpCache = { key: fpKey, fp: root.fingerprint.toString(16).padStart(8, '0') };
            }
            mine = _descCompFpCache.fp;
        }
    } catch (e) { mine = ''; }
    var table = make('table');
    var head = make('tr');
    ['Key', 'Fingerprint', 'Path', 'Extended public key', ''].forEach(function (h) { head.appendChild(make('th', null, h)); });
    table.appendChild(head);
    p.keys.forEach(function (k, i) {
        var tr = make('tr');
        var label = make('td', null, p.kind === 'sp' ? (i === 0 ? 'Scan' : 'Spend') : String(i + 1));
        tr.appendChild(label);
        var fpCell = make('td', 'mono', k.fingerprint || '(none given)');
        if (mine && k.fingerprint && k.fingerprint.toLowerCase() === mine) fpCell.appendChild(make('span', 'desc-comp-mine', 'this seed'));
        tr.appendChild(fpCell);
        tr.appendChild(make('td', 'mono', k.path ? 'm/' + k.path.replace(/h/g, '\u2019') : '(none given)'));
        var x = String(k.xpub || '');
        var xc = make('td', 'mono', x.length > 30 ? x.slice(0, 14) + '\u2026' + x.slice(-10) : x);
        xc.title = x;
        tr.appendChild(xc);
        var bc = make('td');
        if (x) {
            var b = make('button', 'skb-btn', 'Copy');
            b.type = 'button';
            b.onclick = function () {
                var done = function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1200); };
                try { navigator.clipboard.writeText(x).then(done, function () {}); } catch (e) { /* no clipboard */ }
            };
            bc.appendChild(b);
        }
        tr.appendChild(bc);
        table.appendChild(tr);
    });
    box.appendChild(table);
    box.hidden = false;
}
var _descCompFpCache = { key: '', fp: '' };

/*
 * Something the descriptor is built from was edited: the one on screen, which
 * could still be copied, printed or saved, belongs to what was entered before.
 * Also drops a build that is still being worked out (_descBuildSeq).
 */
function desc_inputsChanged() {
    _descBuildSeq++;
    if (desc_state.currentDescriptor) desc_closeOutput();
}

/* The text (or passphrase) on the Import tab was edited: the last check no longer applies. */
function desc_verifyInputChanged() {
    _descVerifySeq++;
    _descVerified = null;
    _descShowConverted(null);
    document.getElementById('desc-verify-result').style.display = 'none';
    var btn = document.getElementById('desc-verify-btn');
    btn.disabled = false;
    btn.textContent = 'Check Descriptor';
    desc_inputsChanged();
}

/* Close the wallet's card (opened, imported or generated). */
function desc_closeOutput() {
    document.getElementById('desc-output').style.display = 'none';
    var box = document.getElementById('desc-composition');
    if (box) { box.textContent = ''; box.hidden = true; }
    desc_state.currentDescriptor = '';
    document.getElementById('desc-descriptor-text').textContent = '';   // the Wallet Record reads it from here too
    if (typeof desc_recvReset === 'function') desc_recvReset();
}

function _descLoadWatchOnly(descriptor, p, message, note) {
    desc_state.currentDescriptor = descriptor;
    desc_state.imported = { isMulti: !!p.isMulti };
    document.getElementById('desc-descriptor-text').textContent = descriptor;
    if (typeof _descRenderComposition === 'function') { try { _descRenderComposition(descriptor); } catch (e) { /* the makeup is extra: never block the card */ } }

    var addrHtml = p.kind === 'sp'
        ? '<div style="margin-bottom: 0.3rem; word-break: break-all;">' + p.firstAddress + '</div>'
        : _descVerifyAddrRows(p, 0, 5);
    document.getElementById('desc-address-list').innerHTML = addrHtml;
    _descShowAddrExport(p.kind !== 'sp');
    desc_recvReset();

    var out = document.getElementById('desc-output');
    out.style.display = 'block';
    document.getElementById('desc-qr-wrap').style.display = 'none';
    document.getElementById('desc-qr-toggle-btn').textContent = 'Show QR';
    showStatus(message + p.script + (p.isMulti ? ', ' + p.msM + '-of-' + p.msN : '') +
               '. Use Receive below to show or check its addresses.' + (note || ''), 'success');
    try { out.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
}

