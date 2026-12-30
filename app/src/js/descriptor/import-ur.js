// =============================================
// UR crypto-output CBOR Decoder
// Converts BCR-2020-010 CBOR-tagged structures
// into standard plaintext output descriptors.
//
// CBOR Tag Map (BCR-2020-010):
//   400 = sh()         401 = wsh()
//   402 = pk()         403 = pkh()
//   404 = wpkh()       406 = multi()
//   407 = sortedmulti() 408 = addr()
//   409 = tr()
//   40303 = crypto-hdkey   40304 = crypto-keypath
//   40305 = crypto-coininfo
// =============================================

// Register semantic decoders so cbor-sync preserves CBOR tags as {_tag, _value}
// instead of silently stripping them. Must be called once before any decode.
var _cborTagsRegistered = false;
function _cborRegisterTags() {
    if (_cborTagsRegistered) return;
    if (!window.CBOR) return;
    [400, 401, 402, 403, 404, 406, 407, 408, 409, 40303, 40304, 40305].forEach(function(t) {
        window.CBOR.addSemanticDecode(t, function(data) { return { _tag: t, _value: data }; });
    });
    _cborTagsRegistered = true;
}

/**
 * Decode a CBOR buffer from ur:crypto-output into a plaintext descriptor string.
 * @param {Buffer|Uint8Array} cborBuffer — raw CBOR bytes from ur.decodeCBOR()
 * @returns {string} — e.g. "wpkh([73c5da0a/84'/0'/0']xpub.../0/*)"
 */
function descv_decodeCryptoOutput(cborBuffer) {
    if (!window.CBOR) throw new Error('CBOR library not available. Rebuild with Vite.');
    _cborRegisterTags();
    var decoded = window.CBOR.decode(Buffer.from(cborBuffer));
    var desc = _cborTagToDescriptor(decoded);
    // Add the BIP-380 checksum so the descriptor can be printed and imported as-is.
    var cs = desc_checksum(desc);
    return cs ? desc + '#' + cs : desc;
}

/**
 * Recursively walk CBOR tagged values and reconstruct the descriptor string.
 * cbor-sync with addSemanticDecode produces {_tag: number, _value: any}.
 */
function _cborTagToDescriptor(node) {
    // If it's a CBOR tagged value, node has ._tag and ._value
    if (node && typeof node === 'object' && node._tag !== undefined) {
        var tag = node._tag;
        var val = node._value;

        switch (tag) {
            case 400: // sh(inner)
                return 'sh(' + _cborTagToDescriptor(val) + ')';

            case 401: // wsh(inner)
                return 'wsh(' + _cborTagToDescriptor(val) + ')';

            case 402: // pk(key)
                return 'pk(' + _cborDecodeKey(val) + ')';

            case 403: // pkh(key)
                return 'pkh(' + _cborDecodeKey(val) + ')';

            case 404: // wpkh(key)
                return 'wpkh(' + _cborDecodeKey(val) + ')';

            case 406: // multi(threshold, key, key, ...)
                return _cborDecodeMulti('multi', val);

            case 407: // sortedmulti(threshold, key, key, ...)
                return _cborDecodeMulti('sortedmulti', val);

            case 409: // tr(key) or tr(key, tree)
                if (Array.isArray(val)) {
                    // tr(internalKey, scriptTree) — tree decoding is out of scope for v1
                    return 'tr(' + _cborDecodeKey(val[0]) + ')';
                }
                return 'tr(' + _cborDecodeKey(val) + ')';

            case 40303: // crypto-hdkey — this IS the key itself
                return _cborDecodeHDKey(val);

            default:
                // Unknown tag — try to recurse into value
                return _cborTagToDescriptor(val);
        }
    }

    // If it's a plain map (no tag), it might be an HDKey directly
    if (node && typeof node === 'object' && !Array.isArray(node) && node['3'] !== undefined) {
        // Map key 3 = key-data (pubkey bytes) — likely an untagged hdkey
        return _cborDecodeHDKey(node);
    }

    throw new Error('Unable to decode CBOR structure: unexpected node type');
}

/**
 * Decode a multi/sortedmulti descriptor from CBOR.
 * Value is a CBOR map: { 1: threshold, 2: [key, key, ...] }
 */
function _cborDecodeMulti(funcName, val) {
    var threshold = val['1'] || val[1];
    var keys = val['2'] || val[2] || [];
    var keyStrs = [];
    for (var i = 0; i < keys.length; i++) {
        keyStrs.push(_cborDecodeKey(keys[i]));
    }
    return funcName + '(' + threshold + ',' + keyStrs.join(',') + ')';
}

/**
 * Route a key value — may be a tagged hdkey or an untagged map.
 */
function _cborDecodeKey(val) {
    if (val && typeof val === 'object' && val._tag === 40303) {
        return _cborDecodeHDKey(val._value);
    }
    if (val && typeof val === 'object' && val._tag !== undefined) {
        return _cborTagToDescriptor(val);
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
        return _cborDecodeHDKey(val);
    }
    // Raw hex pubkey string
    if (typeof val === 'string') return val;
    throw new Error('Unable to decode key from CBOR');
}

/**
 * Decode a crypto-hdkey CBOR map into [fingerprint/path]xpub.../wildcard
 *
 * BCR-2020-007 crypto-hdkey map keys:
 *   2: is-private (bool)
 *   3: key-data (33 bytes pubkey)
 *   4: chain-code (32 bytes)
 *   5: use-info (tagged crypto-coininfo)
 *   6: origin (tagged crypto-keypath)
 *   7: children (tagged crypto-keypath)
 *   8: parent-fingerprint (uint32)
 */
function _cborDecodeHDKey(map) {
    // Extract raw key material
    var keyData = map['3'] || map[3];    // 33-byte compressed pubkey
    var chainCode = map['4'] || map[4];  // 32-byte chain code
    var origin = map['6'] || map[6];     // crypto-keypath (tagged 40304)
    var children = map['7'] || map[7];   // crypto-keypath for derivation suffix
    var parentFP = map['8'] || map[8];   // parent fingerprint (4 bytes or uint32)

    // Decode origin keypath → fingerprint + derivation path
    var originPath = _cborDecodeKeypath(origin);

    // Build the key origin prefix: [fingerprint/path]
    var prefix = '';
    if (originPath.fingerprint || originPath.path) {
        var fp = originPath.fingerprint || '00000000';
        prefix = '[' + fp + (originPath.path ? '/' + originPath.path : '') + ']';
    }

    // Build the xpub from raw key material
    var xpub = '';
    if (keyData && chainCode) {
        // Reconstruct a proper Base58 xpub
        var depth = originPath.depth || 0;
        var pfp = _cborResolveFingerprint(parentFP, originPath);
        var childNum = originPath.lastChildNumber || 0;
        xpub = descv_reconstructXpub(
            new Uint8Array(keyData),
            new Uint8Array(chainCode),
            depth,
            pfp,
            childNum
        );
    } else if (keyData) {
        // No chain code — bare pubkey hex
        xpub = _bytesToHex(new Uint8Array(keyData));
    }

    // Build children suffix: /0/* or /<0;1>/*
    var suffix = '';
    if (children) {
        var childPath = _cborDecodeKeypath(children);
        suffix = childPath.path ? '/' + childPath.path : '';
    } else if (keyData && chainCode) {
        // No children keypath: wallet exports (Sparrow's multisig QR among
        // them) leave it out and mean the standard receive/change chains.
        // Without this suffix the descriptor names only the account key
        // itself, and any address derived from it is wrong.
        suffix = '/<0;1>/*';
    }

    return prefix + xpub + suffix;
}

/**
 * Decode a crypto-keypath (CBOR tag 40304).
 * Map keys:
 *   1: components — array of path component pairs [childIndex, isHardened, ...]
 *   2: source-fingerprint (uint32)
 *   3: depth (uint)
 *
 * Components array format: [index, hardened?, index, hardened?, ...]
 * OR with ranges: each component can be a simple uint or {range tuple}
 */
function _cborDecodeKeypath(node) {
    if (!node) return { fingerprint: '', path: '', depth: 0, lastChildNumber: 0 };

    var map = node;
    // Unwrap tag if present
    if (node._tag === 40304) map = node._value;
    if (!map || typeof map !== 'object') return { fingerprint: '', path: '', depth: 0, lastChildNumber: 0 };

    var components = map['1'] || map[1] || [];
    var sourceFP = map['2'] || map[2];
    var depth = map['3'] || map[3] || 0;

    // Parse fingerprint
    var fingerprint = '';
    if (typeof sourceFP === 'number') {
        fingerprint = ('00000000' + sourceFP.toString(16)).slice(-8);
    } else if (sourceFP && sourceFP.length) {
        fingerprint = _bytesToHex(new Uint8Array(sourceFP));
    }

    // Parse path components: [index, hardened, index, hardened, ...]
    var pathParts = [];
    var lastChildNumber = 0;
    for (var i = 0; i < components.length; i += 2) {
        var idx = components[i];
        var hardened = components[i + 1] || false;

        // Wildcard: if the value is an empty array [], it means *
        if (Array.isArray(idx) && idx.length === 0) {
            pathParts.push('*');
            continue;
        }

        // Range pair for multipath: [0, 1] means <0;1>
        if (Array.isArray(idx)) {
            pathParts.push('<' + idx.join(';') + '>' + (hardened ? "'" : ''));
            continue;
        }

        lastChildNumber = hardened ? (idx | 0x80000000) >>> 0 : idx;
        pathParts.push(idx + (hardened ? "'" : ''));
    }

    return {
        fingerprint: fingerprint,
        path: pathParts.join('/'),
        depth: depth || (pathParts.length),
        lastChildNumber: lastChildNumber
    };
}

/**
 * Resolve parent fingerprint from various sources.
 */
function _cborResolveFingerprint(parentFP, originPath) {
    if (typeof parentFP === 'number') {
        return parentFP;
    }
    if (parentFP && parentFP.length === 4) {
        return (parentFP[0] << 24 | parentFP[1] << 16 | parentFP[2] << 8 | parentFP[3]) >>> 0;
    }
    // If no parent FP available, use 0x00000000
    return 0;
}

/**
 * Reconstruct a Base58Check xpub from raw key components.
 *
 * xpub serialization (78 bytes):
 *   4 bytes: version (0x0488B21E for mainnet xpub)
 *   1 byte:  depth
 *   4 bytes: parent fingerprint
 *   4 bytes: child number
 *   32 bytes: chain code
 *   33 bytes: public key
 *
 * Then Base58Check encode (with double-SHA256 checksum).
 */
function descv_reconstructXpub(pubkey, chainCode, depth, parentFingerprint, childNumber) {
    if (pubkey.length !== 33) throw new Error('Expected 33-byte compressed pubkey, got ' + pubkey.length);
    if (chainCode.length !== 32) throw new Error('Expected 32-byte chain code, got ' + chainCode.length);

    var buf = new Uint8Array(78);
    var view = new DataView(buf.buffer);

    // Version bytes: xpub = 0x0488B21E (mainnet public)
    view.setUint32(0, 0x0488B21E);
    // Depth
    buf[4] = depth & 0xFF;
    // Parent fingerprint
    view.setUint32(5, parentFingerprint >>> 0);
    // Child number
    view.setUint32(9, childNumber >>> 0);
    // Chain code (32 bytes at offset 13)
    buf.set(chainCode, 13);
    // Public key (33 bytes at offset 45)
    buf.set(pubkey, 45);

    // Base58Check: payload + 4-byte checksum from double SHA-256
    return _base58check(buf);
}

/**
 * Base58Check encode a byte array.
 * Uses the existing btcSigner utilities if available, otherwise manual.
 */
function _base58check(payload) {
    // Compute double SHA-256 checksum
    var hash1 = _sha256sync(payload);
    var hash2 = _sha256sync(hash1);
    var checksum = hash2.slice(0, 4);

    // Concatenate payload + checksum
    var data = new Uint8Array(payload.length + 4);
    data.set(payload, 0);
    data.set(checksum, payload.length);

    // Base58 encode
    return _base58encode(data);
}

/**
 * SHA-256 using WebCrypto (sync wrapper using @noble/hashes via btcSigner).
 * btcSigner bundles @noble/hashes internally.
 */
function _sha256sync(data) {
    // @scure/btc-signer re-exports @noble/hashes — access via the HDKey chain
    // HDKey.fromMasterSeed uses sha512 internally, but we need sha256.
    // Use the crypto.subtle API through a synchronous approach: pre-compute
    // Actually, we can use the Buffer + crypto approach from the noble stack:
    // btcSigner._sha256 may not be exported. Use SubtleCrypto workaround.

    // Simplest: use the existing noble/hashes sha256 bundled with bip32.
    // HDKey's internal hash is accessible. But let's just use the
    // synchronous approach: we know @scure/bip32 depends on @noble/hashes.
    // We can access it through the btcSigner bundle. However, the simplest
    // universal approach that works in our Vite bundle:

    // Web Crypto digestSync doesn't exist. Instead, since we have Buffer
    // and the full noble stack, let's use a manual SHA-256.
    // Actually — the SIMPLEST approach: import is already done in the
    // Vite bundle. We can use the BIP-32 HDKey which requires sha512,
    // meaning noble/hashes is bundled. Let's just compute it manually.

    // Use a known trick: create a dummy BIP-32 key to get at the hash.
    // No — that's absurd. Let's just implement a minimal SHA-256 or
    // use the SubtleCrypto API.

    // BEST APPROACH: Use the base58 encoder from @scure/base which is
    // already bundled by btcSigner. btcSigner.base58check exists!
    // Actually btcSigner likely exposes utils. Let's check what we have.

    // CLEANEST: Since btcSigner uses @scure/base internally, and it has
    // the complete p2wpkh/p2tr pipeline which does base58check encoding,
    // let's just use the built-in JS crypto that IS available:
    // We're in a browser, so we do have crypto.subtle — but it's async.

    // For a SYNC sha256 in the browser environment where we already have
    // the noble stack, the cleanest path is:
    // Buffer is available. Let's use a minimal inline SHA-256.
    return _sha256impl(data);
}

// Minimal synchronous SHA-256 implementation
// (self-contained, no dependencies, correct for Base58Check encoding)
var _sha256K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function _sha256impl(data) {
    var msg = new Uint8Array(data);
    // Pre-processing: padding
    var bitLen = msg.length * 8;
    var padLen = (64 - ((msg.length + 9) % 64)) % 64;
    var padded = new Uint8Array(msg.length + 1 + padLen + 8);
    padded.set(msg, 0);
    padded[msg.length] = 0x80;
    // Big-endian 64-bit length at the end
    var dv = new DataView(padded.buffer);
    dv.setUint32(padded.length - 4, bitLen, false);

    // Initial hash values
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

    var W = new Uint32Array(64);

    for (var offset = 0; offset < padded.length; offset += 64) {
        for (var i = 0; i < 16; i++) {
            W[i] = dv.getUint32(offset + i * 4, false);
        }
        for (var i = 16; i < 64; i++) {
            var s0 = _rr(W[i-15], 7) ^ _rr(W[i-15], 18) ^ (W[i-15] >>> 3);
            var s1 = _rr(W[i-2], 17) ^ _rr(W[i-2], 19) ^ (W[i-2] >>> 10);
            W[i] = (W[i-16] + s0 + W[i-7] + s1) | 0;
        }

        var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

        for (var i = 0; i < 64; i++) {
            var S1 = _rr(e, 6) ^ _rr(e, 11) ^ _rr(e, 25);
            var ch = (e & f) ^ (~e & g);
            var temp1 = (h + S1 + ch + _sha256K[i] + W[i]) | 0;
            var S0 = _rr(a, 2) ^ _rr(a, 13) ^ _rr(a, 22);
            var maj = (a & b) ^ (a & c) ^ (b & c);
            var temp2 = (S0 + maj) | 0;

            h = g; g = f; f = e; e = (d + temp1) | 0;
            d = c; c = b; b = a; a = (temp1 + temp2) | 0;
        }

        h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
        h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }

    var result = new Uint8Array(32);
    var rv = new DataView(result.buffer);
    rv.setUint32(0, h0); rv.setUint32(4, h1); rv.setUint32(8, h2); rv.setUint32(12, h3);
    rv.setUint32(16, h4); rv.setUint32(20, h5); rv.setUint32(24, h6); rv.setUint32(28, h7);
    return result;
}

function _rr(n, b) { return ((n >>> b) | (n << (32 - b))) >>> 0; }

// Base58 alphabet
var _B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function _base58encode(data) {
    // Count leading zeros
    var zeros = 0;
    for (var i = 0; i < data.length && data[i] === 0; i++) zeros++;

    // Convert byte array to base58
    // Use BigInt-style long division on the byte array
    var b58 = [];
    var buf = Array.from(data);
    while (buf.length > 0) {
        var carry = 0;
        var newBuf = [];
        for (var i = 0; i < buf.length; i++) {
            carry = carry * 256 + buf[i];
            if (newBuf.length > 0 || Math.floor(carry / 58) > 0) {
                newBuf.push(Math.floor(carry / 58));
            }
            carry = carry % 58;
        }
        b58.push(_B58_ALPHABET[carry]);
        buf = newBuf;
    }

    // Add leading '1's for zero bytes
    for (var i = 0; i < zeros; i++) b58.push('1');

    return b58.reverse().join('');
}

/**
 * Convert Uint8Array to hex string.
 */
function _bytesToHex(bytes) {
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
        hex += ('0' + bytes[i].toString(16)).slice(-2);
    }
    return hex;
}

/**
 * Main verification flow: parse descriptor, derive from seed, compare.
 */
var _descVerifySeq = 0;     // bumped by each check and each edit, so a late result is dropped
var _descVerified = null;   // { descriptor, parsed } from the last successful Verify

