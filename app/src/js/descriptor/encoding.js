// =============================================
// BIP-380 Descriptor Checksum (self-contained)
// =============================================
function desc_checksum(desc) {
    var INPUT_CHARSET = "0123456789()[],'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~ijklmnopqrstuvwxyzABCDEFGH`#\"\\ ";
    var CHECKSUM_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    var GENERATOR = [0xf5dee51989n, 0xa9fdca3312n, 0x1bab10e32dn, 0x3706b1677an, 0x644d626ffdn];

    function polymod(c, val) {
        var c0 = c >> 35n;
        c = ((c & 0x7ffffffffn) << 5n) ^ BigInt(val);
        if (c0 & 1n) c ^= GENERATOR[0];
        if (c0 & 2n) c ^= GENERATOR[1];
        if (c0 & 4n) c ^= GENERATOR[2];
        if (c0 & 8n) c ^= GENERATOR[3];
        if (c0 & 16n) c ^= GENERATOR[4];
        return c;
    }

    var c = 1n;
    var cls = 0;
    var clscount = 0;
    for (var ch of desc) {
        var pos = INPUT_CHARSET.indexOf(ch);
        if (pos === -1) return "";
        c = polymod(c, pos & 31);
        cls = cls * 3 + (pos >> 5);
        clscount++;
        if (clscount === 3) {
            c = polymod(c, cls);
            cls = 0;
            clscount = 0;
        }
    }
    if (clscount > 0) c = polymod(c, cls);
    for (var j = 0; j < 8; j++) c = polymod(c, 0);
    c ^= 1n;

    var ret = "";
    for (var j = 0; j < 8; j++) {
        ret += CHECKSUM_CHARSET[Number((c >> (5n * BigInt(7 - j))) & 31n)];
    }
    return ret;
}

// =============================================
// BIP-32 standard version bytes for descriptor payloads.
//
// Per the Bitcoin Core descriptor specification (BIP-380), every
// extended public key inside a descriptor wrapper MUST use the
// standard BIP-32 prefix — xpub on mainnet, tpub on testnet —
// because the wrapper itself (wpkh, wsh, sh(...), tr(...)) defines
// the script type. SLIP-132 prefixes (zpub/ypub/Zpub/Ypub/vpub/upub
// /Vpub/Upub) inside a descriptor are non-standard and are rejected
// by Bitcoin Core, Sparrow, Nunchuk, and every other descriptor-
// aware coordinator. Every descriptor build path normalizes through
// _descNormalizeXpub() below.
// =============================================
var DESC_BIP32_PUBLIC_MAINNET = 0x0488B21E; // xpub
var DESC_BIP32_PUBLIC_TESTNET = 0x043587CF; // tpub

// =============================================
// Base58 decode (inverse of _base58encode).
// Returns the decoded bytes including any leading-1 zero-byte prefix.
// Used by _base58checkDecode() and _descNormalizeXpub().
// =============================================
function _base58decode(str) {
    if (typeof str !== 'string') throw new Error('base58decode: input must be a string');
    var leadingZeros = 0;
    for (var i = 0; i < str.length && str.charAt(i) === '1'; i++) leadingZeros++;

    // Process remaining characters into a little-endian byte array
    var bytes = [];
    for (var i = leadingZeros; i < str.length; i++) {
        var idx = _B58_ALPHABET.indexOf(str.charAt(i));
        if (idx < 0) throw new Error('base58decode: invalid character "' + str.charAt(i) + '"');
        var carry = idx;
        for (var j = 0; j < bytes.length; j++) {
            carry += bytes[j] * 58;
            bytes[j] = carry & 0xff;
            carry >>>= 8;
        }
        while (carry > 0) {
            bytes.push(carry & 0xff);
            carry >>>= 8;
        }
    }

    // Reverse to big-endian
    bytes.reverse();

    var out = new Uint8Array(leadingZeros + bytes.length);
    for (var k = 0; k < bytes.length; k++) out[leadingZeros + k] = bytes[k];
    return out;
}

// =============================================
// Base58Check decode — strips and verifies the trailing 4-byte
// double-SHA256 checksum, returning the raw payload (78 bytes for
// extended keys). Throws on checksum mismatch so callers can surface
// the error rather than emit a corrupt descriptor.
// =============================================
function _base58checkDecode(str) {
    var raw = _base58decode(str);
    if (raw.length < 5) throw new Error('base58check: input too short');
    var payload = raw.slice(0, raw.length - 4);
    var checksum = raw.slice(raw.length - 4);
    var expected = _sha256sync(_sha256sync(payload));
    for (var i = 0; i < 4; i++) {
        if (expected[i] !== checksum[i]) throw new Error('base58check: checksum mismatch');
    }
    return payload;
}

// =============================================
// _descNormalizeXpub
// -----------------------------------------------------------------
// Convert any extended public key into its standard BIP-32 form
// (xpub on mainnet, tpub on testnet) for safe inclusion inside an
// Output Descriptor. Decodes the base58check input, swaps the
// leading 4 version bytes to the standard BIP-32 prefix, and
// re-encodes. Idempotent for keys already in standard form, and
// returns the input unchanged when the version is unrecognized so
// unusual keys aren't silently corrupted.
//
// Mainnet SLIP-132 source prefixes recognized:
//   xpub (0x0488B21E) — already standard, returned unchanged
//   ypub (0x049D7CB2) — BIP-49 single-sig P2SH-P2WPKH
//   zpub (0x04B24746) — BIP-84 single-sig P2WPKH
//   Ypub (0x0295B43F) — BIP-48 multisig P2SH-P2WSH
//   Zpub (0x02AA7ED3) — BIP-48 multisig P2WSH
//
// Testnet SLIP-132 source prefixes recognized:
//   tpub (0x043587CF) — already standard, returned unchanged
//   upub (0x044A5262) — BIP-49 single-sig P2SH-P2WPKH testnet
//   vpub (0x045F1CF6) — BIP-84 single-sig P2WPKH testnet
//   Upub (0x024289EF) — BIP-48 multisig P2SH-P2WSH testnet
//   Vpub (0x02575483) — BIP-48 multisig P2WSH testnet
// =============================================
var _DESC_MAINNET_VERS = {
    0x0488B21E: 1, 0x049D7CB2: 1, 0x04B24746: 1, 0x0295B43F: 1, 0x02AA7ED3: 1
};
var _DESC_TESTNET_VERS = {
    0x043587CF: 1, 0x044A5262: 1, 0x045F1CF6: 1, 0x024289EF: 1, 0x02575483: 1
};

function _descNormalizeXpub(extKey) {
    if (!extKey || typeof extKey !== 'string') return extKey;
    var trimmed = extKey.trim();
    if (!trimmed) return extKey;

    var payload;
    try {
        payload = _base58checkDecode(trimmed);
    } catch (_) {
        // Decode failure — leave the input alone so the surrounding
        // descriptor generator surfaces a clear error rather than
        // emitting a silently mangled key.
        return extKey;
    }
    if (payload.length !== 78) return extKey;

    // Read current version (big-endian uint32 from bytes 0-3)
    var v = (
        (payload[0] << 24) |
        (payload[1] << 16) |
        (payload[2] <<  8) |
         payload[3]
    ) >>> 0;

    var newVersion;
    if (_DESC_MAINNET_VERS[v]) newVersion = DESC_BIP32_PUBLIC_MAINNET;
    else if (_DESC_TESTNET_VERS[v]) newVersion = DESC_BIP32_PUBLIC_TESTNET;
    else return extKey; // unknown version — pass through untouched

    if (v === newVersion) return extKey; // already standard

    var newPayload = new Uint8Array(78);
    newPayload.set(payload);
    newPayload[0] = (newVersion >>> 24) & 0xff;
    newPayload[1] = (newVersion >>> 16) & 0xff;
    newPayload[2] = (newVersion >>>  8) & 0xff;
    newPayload[3] =  newVersion         & 0xff;

    return _base58check(newPayload);
}

