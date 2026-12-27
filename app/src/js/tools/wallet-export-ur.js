// =============================================================
// BC-UR helpers — self-contained, offline-only
// -------------------------------------------------------------
// Encodes a BIP-32 account node as a single-part `ur:crypto-hdkey`
// for Nunchuk / Passport / Sparrow (BCR-2020-007 + BCR-2020-012).
//
// Covers the tiny slice of UR we actually need:
//   - Deterministic CBOR (uint / bytes / bool / array / map / tag)
//   - CRC32 (IEEE 802.3, poly 0xEDB88320, init/final 0xFFFFFFFF)
//   - Bytewords "minimal" (first+last char of each of 256 words)
//   - `ur:<type>/<bytewords>` framing (single-part, no seq header)
//
// No dependencies. The 256-word table below is the authoritative
// Blockchain Commons list (identical to @ngraveio/bc-ur).
// =============================================================
var ARM_URH = (function () {
    // ---- CBOR primitives (major type in high 3 bits) --------
    function head(major, n) {
        var mt = major << 5;
        if (n < 24)       return [mt | n];
        if (n < 0x100)    return [mt | 24, n & 0xff];
        if (n < 0x10000)  return [mt | 25, (n >>> 8) & 0xff, n & 0xff];
        // uint32 max
        return [mt | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    }
    function cUint(n)      { return head(0, n >>> 0); }
    function cBytes(u8)    { return head(2, u8.length).concat(Array.prototype.slice.call(u8)); }
    function cArray(items) {
        var out = head(4, items.length);
        for (var i = 0; i < items.length; i++) out = out.concat(items[i]);
        return out;
    }
    function cMap(entries) {
        // entries: [[keyBytes, valBytes], ...]
        var out = head(5, entries.length);
        for (var i = 0; i < entries.length; i++) {
            out = out.concat(entries[i][0]).concat(entries[i][1]);
        }
        return out;
    }
    function cTag(tagNum, inner) { return head(6, tagNum).concat(inner); }
    function cBool(b)            { return [b ? 0xf5 : 0xf4]; }

    // ---- CRC32 (IEEE 802.3) ---------------------------------
    var CRC_TABLE = (function () {
        var t = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
            var c = n;
            for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            t[n] = c >>> 0;
        }
        return t;
    })();
    function crc32(u8) {
        var c = 0xffffffff;
        for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    }

    // ---- Bytewords (minimal) --------------------------------
    // Authoritative 256-word, 4-char table from Blockchain Commons.
    // Minimal encoding = first + last char of each word (2 chars/byte).
    var BW =
        'ableacidalsoapexaquaarchatomauntawayaxisbackbaldbarnbeltbeta' +
        'biasbluebodybragbrewbulbbuzzcalmcashcatschefcityclawcodecola' +
        'cookcostcruxcurlcuspcyandarkdatadaysdelidicedietdoordowndraw' +
        'dropdrumdulldutyeacheasyechoedgeepicevenexamexiteyesfactfair' +
        'fernfigsfilmfishfizzflapflewfluxfoxyfreefrogfuelfundgalagame' +
        'geargemsgiftgirlglowgoodgraygrimgurugushgyrohalfhanghardhawk' +
        'heathelphighhillholyhopehornhutsicedideaidleinchinkyintoiris' +
        'ironitemjadejazzjoinjoltjowljudojugsjumpjunkjurykeepkenokept' +
        'keyskickkilnkingkitekiwiknoblamblavalazyleaflegsliarlimplion' +
        'listlogoloudloveluaulucklungmainmanymathmazememomenumeowmild' +
        'mintmissmonknailnavyneednewsnextnoonnotenumbobeyoboeomitonyx' +
        'openovalowlspaidpartpeckplaypluspoempoolposepuffpumapurrquad' +
        'quizraceramprealredorichroadrockroofrubyruinrunsrustsafesaga' +
        'scarsetssilkskewslotsoapsolosongstubsurfswantacotasktaxitent' +
        'tiedtimetinytoiltombtoystriptunatwinuglyundouniturgeuservast' +
        'veryvetovialvibeviewvisavoidvowswallwandwarmwaspwavewaxywebs' +
        'whatwhenwhizwolfworkyankyawnyellyogayurtzapszerozestzinczonezoom';
    function bytewordsMinimal(u8) {
        var crc = crc32(u8);
        var n = u8.length;
        var withCrc = new Uint8Array(n + 4);
        withCrc.set(u8, 0);
        withCrc[n    ] = (crc >>> 24) & 0xff;
        withCrc[n + 1] = (crc >>> 16) & 0xff;
        withCrc[n + 2] = (crc >>>  8) & 0xff;
        withCrc[n + 3] =  crc         & 0xff;
        var out = '';
        for (var i = 0; i < withCrc.length; i++) {
            var idx = withCrc[i];
            out += BW[idx * 4] + BW[idx * 4 + 3];
        }
        return out;
    }

    // ---- Path / fingerprint helpers -------------------------
    function parsePath(path) {
        // "m/84'/0'/0'" → [{num:84,h:true},{num:0,h:true},{num:0,h:true}]
        var parts = String(path).replace(/^m\//, '').split('/');
        var res = [];
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i];
            if (!p) continue;
            var h = /['h]$/.test(p);
            var n = parseInt(p.replace(/['h]$/, ''), 10);
            res.push({ num: n, h: h });
        }
        return res;
    }
    function fpHexToUint(fpHex) {
        // 8-char hex → uint32
        return (parseInt(fpHex, 16) >>> 0);
    }

    // ---- crypto-keypath (tag 304) inner map -----------------
    //   1: [components]     — flat [num, bool, num, bool, ...]
    //   2: source-fingerprint (uint32) — MASTER seed FP per Dave's spec
    //   3: depth (uint8)
    function buildKeypathInner(components, sourceFpUint, depth) {
        var arrItems = [];
        for (var i = 0; i < components.length; i++) {
            arrItems.push(cUint(components[i].num));
            arrItems.push(cBool(!!components[i].h));
        }
        var entries = [
            [cUint(1), cArray(arrItems)]
        ];
        if (typeof sourceFpUint === 'number' && sourceFpUint !== 0) {
            entries.push([cUint(2), cUint(sourceFpUint)]);
        }
        if (typeof depth === 'number') {
            entries.push([cUint(3), cUint(depth)]);
        }
        return cMap(entries);
    }

    // ---- crypto-hdkey (untagged at the top level) -----------
    //   3: key-data         (33 compressed pubkey bytes)
    //   4: chain-code       (32 bytes)
    //   6: origin           (tag 304 → crypto-keypath)
    //   8: parent-fingerprint (uint32)
    function buildCryptoHdkey(hd) {
        var origin = buildKeypathInner(
            hd.pathComponents,
            fpHexToUint(hd.sourceFp),
            hd.depth
        );
        var entries = [
            [cUint(3), cBytes(hd.keyData)],
            [cUint(4), cBytes(hd.chainCode)],
            [cUint(6), cTag(304, origin)],
            [cUint(8), cUint(hd.parentFp >>> 0)]
        ];
        return cMap(entries);
    }

    // ---- Assemble ur:<type>[/<seq>]/<bytewords> ---------------------
    // If `seq` is provided (e.g. "1-1"), it is injected between the
    // UR type and the Bytewords payload.  Some scanners (notably
    // Nunchuk's) are tuned for animated URs and stall on a static
    // payload that lacks any sequence header — emitting a single-
    // frame "1-1" header convinces them this is a 1-of-1 fountain
    // sequence, which they then process immediately.
    function toUR(type, cborArr, seq) {
        var u8 = new Uint8Array(cborArr);
        var head = 'ur:' + type;
        if (seq) head += '/' + seq;
        return head + '/' + bytewordsMinimal(u8);
    }

    // ---- One-shot: accountNode + meta → ur:crypto-hdkey ----
    // hdNode: @scure/bip32 HDKey-like
    //         { publicKey:Uint8Array(33), chainCode:Uint8Array(32),
    //           parentFingerprint:uint32, depth:int }
    // masterFpHex: 8-char hex string of the master seed fingerprint
    //              (goes into source-fingerprint per BCR-2020-007 §6)
    // basePath:   "m/…" — parsed into components
    function encodeAccountAsHdkeyUR(hdNode, masterFpHex, basePath) {
        if (!hdNode || !hdNode.publicKey || !hdNode.chainCode) {
            throw new Error('BC-UR: HD node is missing publicKey/chainCode.');
        }
        if (hdNode.publicKey.length !== 33) {
            throw new Error('BC-UR: publicKey must be 33 compressed bytes.');
        }
        if (hdNode.chainCode.length !== 32) {
            throw new Error('BC-UR: chainCode must be 32 bytes.');
        }
        var components = parsePath(basePath);
        var cbor = buildCryptoHdkey({
            keyData:        hdNode.publicKey,
            chainCode:      hdNode.chainCode,
            pathComponents: components,
            sourceFp:       masterFpHex,
            depth:          (typeof hdNode.depth === 'number') ? hdNode.depth : components.length,
            parentFp:       (typeof hdNode.parentFingerprint === 'number') ? hdNode.parentFingerprint : 0
        });
        return toUR('crypto-hdkey', cbor);
    }

    // =========================================================
    // BCR-2020-010 / BCR-2020-015 — crypto-output + crypto-account
    // ---------------------------------------------------------
    // Script-expression tag numbers (outer-most first when
    // nested).  These are the BC-UR registry tags for output
    // descriptors.  When a crypto-output is embedded inside a
    // crypto-account, the script-expression tag *is* the
    // encoding — there is NO additional outer #6.308 wrapper.
    // Tag 308 is the *UR-type* tag for a standalone
    // `ur:crypto-output` message, not an embedding marker.
    //     sh      = 400        pkh = 403
    //     wsh     = 401        wpkh= 404
    //     tr      = 409
    // =========================================================
    function scriptTagsFor(pathType, isMulti) {
        if (isMulti) {
            // BIP-48 multi-sig cosigner export
            if (pathType === '84' || pathType === '86') return [401];         // wsh
            if (pathType === '49')                      return [400, 401];    // sh(wsh)
            if (pathType === '44')                      return [400];         // sh
        } else {
            if (pathType === '84') return [404];                              // wpkh
            if (pathType === '86') return [409];                              // tr
            if (pathType === '49') return [400, 404];                         // sh(wpkh)
            if (pathType === '44') return [403];                              // pkh
        }
        return [404]; // defensive default (native segwit single-sig)
    }

    // Apply nested script-expression tags (outermost first) to
    // a tagged crypto-hdkey. Example: [400, 404] + hdkey →
    //   #6.400(#6.404(#6.303({hdkey}))).
    function wrapInScriptTags(taggedHdkey, tagSeq) {
        var out = taggedHdkey;
        for (var i = tagSeq.length - 1; i >= 0; i--) {
            out = cTag(tagSeq[i], out);
        }
        return out;
    }

    // Build a top-level tagged #6.311 crypto-account map:
    //     { 1: master-fingerprint,
    //       2: [<crypto-output>...] }
    // outputs: array of already-fully-tagged CBOR byte arrays
    function buildCryptoAccount(masterFpUint, outputs) {
        var inner = cMap([
            [cUint(1), cUint(masterFpUint >>> 0)],
            [cUint(2), cArray(outputs)]
        ]);
        return cTag(311, inner);
    }

    // One-shot: HD node + config → `ur:crypto-account/...`
    // pathType: '44' | '49' | '84' | '86'
    // isMulti:  boolean — selects wsh/sh(wsh)/sh wrapper for multi-sig
    function encodeAccountAsCryptoAccountUR(hdNode, masterFpHex, basePath, pathType, isMulti) {
        if (!hdNode || !hdNode.publicKey || !hdNode.chainCode) {
            throw new Error('BC-UR: HD node is missing publicKey/chainCode.');
        }
        if (hdNode.publicKey.length !== 33) {
            throw new Error('BC-UR: publicKey must be 33 compressed bytes.');
        }
        if (hdNode.chainCode.length !== 32) {
            throw new Error('BC-UR: chainCode must be 32 bytes.');
        }
        var components = parsePath(basePath);
        // Build the crypto-hdkey map, then wrap it in tag 303 so it
        // is self-identifying once embedded inside the script expr.
        var hdkeyMap = buildCryptoHdkey({
            keyData:        hdNode.publicKey,
            chainCode:      hdNode.chainCode,
            pathComponents: components,
            sourceFp:       masterFpHex,
            depth:          (typeof hdNode.depth === 'number') ? hdNode.depth : components.length,
            parentFp:       (typeof hdNode.parentFingerprint === 'number') ? hdNode.parentFingerprint : 0
        });
        var taggedHdkey = cTag(303, hdkeyMap);

        // Wrap in the appropriate script expression tags.
        var tagSeq = scriptTagsFor(pathType, !!isMulti);
        var scriptExpr = wrapInScriptTags(taggedHdkey, tagSeq);

        // Wrap in the crypto-account envelope.  Master FP at the
        // top level MUST match the source-fingerprint inside the
        // hdkey's origin (both are the base-seed identity FP).
        var masterFpUint = fpHexToUint(masterFpHex);
        var account = buildCryptoAccount(masterFpUint, [scriptExpr]);
        // A plain single-part UR. It used to carry a "1-1" sequence
        // header, but a header promises a fountain-coded part, so
        // standard decoders (Sparrow's included) could not read it.
        return toUR('crypto-account', account);
    }

    return {
        encodeAccountAsHdkeyUR:         encodeAccountAsHdkeyUR,
        encodeAccountAsCryptoAccountUR: encodeAccountAsCryptoAccountUR,
        // Exposed for optional self-test / debugging:
        _crc32:               crc32,
        _bytewordsMinimal:    bytewordsMinimal,
        _buildCryptoHdkey:    buildCryptoHdkey,
        _buildCryptoAccount:  buildCryptoAccount,
        _scriptTagsFor:       scriptTagsFor,
        _parsePath:           parsePath
    };
})();

