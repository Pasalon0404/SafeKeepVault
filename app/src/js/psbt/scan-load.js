// ---- INGEST: Camera Scan ----

// forReply: scanning a QR hardware wallet's signed reply on the signed screen,
// where the camera view is shown instead of on the loading screen.
async function psbtStartCameraScan(forReply) {
    if (!window.jsQR) { psbtShowStatus('Camera library not loaded. Rebuild with Vite.', 'error'); return; }
    _psbtCameraTarget = forReply === true ? 'reply' : 'psbt';
    const wrap = document.getElementById('psbt-camera-wrap');
    const place = document.getElementById(forReply === true ? 'psbt-reply-camera' : 'psbt-camera-home');
    if (place && wrap.parentNode !== place) place.appendChild(wrap);
    wrap.classList.add('visible');
    document.getElementById('psbt-scan-status').textContent = 'Awaiting QR code...';

    _psbtScanProcessing = false;
    _psbtUrDecoder = new (window.URDecoder)();
    _psbtBbqrParts = {};
    _psbtBbqrTotal = 0;
    _psbtBbqrEncoding = '';
    _psbtCourier = (window.QRParser && window.QRParser.createCourierCollector) ? window.QRParser.createCourierCollector() : null;

    try {
        if (_psbtCameraScanner) { _psbtCameraScanner.stop(); _psbtCameraScanner = null; }
        _psbtCameraScanner = SKScanner.create('psbt-camera-reader', psbtCancelCameraScan);
        await _psbtCameraScanner.start({ fps: 10 },
            function(text, binaryData) { _psbtOnQrScanned(text, binaryData); }
        );
    } catch (err) {
        psbtShowStatus(`Camera error: ${err.message}`, 'error');
        wrap.classList.remove('visible');
    }
}

function _psbtOnQrScanned(text, binaryData) {
    // Guard: jsQR fires the callback on EVERY frame that decodes,
    // so after we resolve a static QR, ignore further calls while stopping.
    if (_psbtScanProcessing) return;

    // Route through universal QR parser (shared/qr-parser.js). For PSBT
    // mode (UR/BBQr/base64) this is a transparent passthrough; for seed
    // mode the parser converts Numeric or Compact SeedQR signatures →
    // mnemonic string here, and sqr_wordsFromScan further down is
    // idempotent on that string.
    const parsed = window.QRParser
        ? window.QRParser.parseQRScan(text, binaryData)
        : text;
    const trimmed = (parsed || '').trim();

    // ---- SEED QR MODE: inject words into the temp seed textarea ----
    if (_psbtCameraTarget === 'seed') {
        _psbtHandleSeedQr(trimmed, binaryData);
        return;
    }

    // ---- PSBT MODE: UR / BBQr / Static router ----

    // Route 1: UR-encoded animated QR (Blue Wallet URv2, Keystone, etc.)
    if (trimmed.toUpperCase().startsWith('UR:')) {
        _psbtHandleUrFrame(trimmed);
        return;
    }

    // Route 2: BBQr animated QR (Sparrow BBQr, Blue Wallet BBQr)
    if (trimmed.startsWith('B$')) {
        _psbtHandleBbqrFrame(trimmed);
        return;
    }

    // Route 2b: a file sent with The Courier (animated file frames)
    const courierFrame = window.QRParser && window.QRParser.parseCourierFrame
        ? window.QRParser.parseCourierFrame(trimmed) : null;
    if (courierFrame) {
        _psbtHandleCourierFrame(courierFrame);
        return;
    }

    // Route 3: Static single-frame QR (Base64, hex, URL-safe Base64)
    const psbtBytes = _psbtDecodeStaticQr(trimmed);
    if (psbtBytes) {
        _psbtScanProcessing = true;
        psbtStopCameraScan();
        _psbtIngestComplete(psbtBytes, 'scanned-psbt.psbt', 'qr');
    }
    // If decode fails, just ignore — scanner keeps running for next frame
}

// ---- Seed QR handler (Compact or Standard SeedQR) ----
function _psbtHandleSeedQr(text, binaryData) {
    const words = sqr_wordsFromScan(text, binaryData);

    if (!words) {
        document.getElementById('psbt-seed-scan-status').textContent = 'Not a valid SeedQR — keep scanning...';
        return;
    }

    // Success: inject into the predictive grid (which syncs the
    // hidden backing textarea), stop camera, trigger fingerprint recheck.
    _psbtScanProcessing = true;
    if (typeof ptmp_populateFromWords === 'function') {
        ptmp_populateFromWords(words);
        if (typeof ptmp_validate === 'function') ptmp_validate();
    } else {
        // Defensive fallback in case the grid helpers aren't loaded yet.
        document.getElementById('psbt-temp-seed-input').value = words.join(' ');
    }
    psbtStopSeedScan();
    psbtShowStatus(`Scanned ${words.length}-word seed from SeedQR.`, 'success');

    // Trigger live fingerprint recomputation
    _psbtRenderFingerprintMatch();
}

// ---- UR Route Handler ----
function _psbtHandleUrFrame(text) {
    try {
        _psbtUrDecoder.receivePart(text);
        const pct = Math.round(_psbtUrDecoder.getProgress() * 100);
        document.getElementById('psbt-scan-status').textContent = `Scanning UR QR... ${pct}%`;

        if (_psbtUrDecoder.isComplete()) {
            if (_psbtUrDecoder.isSuccess()) {
                _psbtScanProcessing = true;
                const ur = _psbtUrDecoder.resultUR();
                const psbtBytes = new Uint8Array(ur.decodeCBOR());
                psbtStopCameraScan();
                _psbtIngestComplete(psbtBytes, 'scanned-psbt.psbt', 'ur');
            } else {
                psbtShowStatus('UR decoding failed. Try again.', 'error');
                _psbtUrDecoder = new (window.URDecoder)();
            }
        }
    } catch (e) {
        // Corrupted UR frame — reset decoder and keep scanning
        _psbtScanProcessing = false;
        _psbtUrDecoder = new (window.URDecoder)();
        document.getElementById('psbt-scan-status').textContent = 'Bad UR frame — keep scanning...';
    }
}

// ---- Courier Route Handler ----
// A file sent with The Courier (from a computer's screen, or relayed by a
// phone): collect every chunk (each one checksum-verified, any order, from
// any point in the loop), put the file back together in memory and load it
// exactly like a file picked from the Transfer Drive. Nothing is written.
function _psbtHandleCourierFrame(frame) {
    if (!_psbtCourier) _psbtCourier = window.QRParser.createCourierCollector();
    const r = _psbtCourier.add(frame);
    // The name comes from the QR code: keep it to a plain file name (it is
    // reused for the signed export) and never insert it as HTML.
    const name = _psbtCourierFileName(r.filename);
    const statusEl = document.getElementById('psbt-scan-status');
    if (statusEl) {
        statusEl.textContent = 'Receiving file \u201c' + name + '\u201d \u2014 chunk ' + r.received + ' / ' + r.total +
            (r.status === 'bad-checksum' ? ' (a damaged chunk was skipped, keep scanning)' : '');
    }
    if (!r.done) return;

    _psbtScanProcessing = true;
    psbtStopCameraScan();
    // Same handling as a file from the Transfer Drive: binary, base64 or hex.
    const bytes = _psbtNormalizeIngestBytes(r.bytes);
    const isPsbt = bytes && bytes.length >= 5 && bytes[0] === 0x70 && bytes[1] === 0x73 &&
        bytes[2] === 0x62 && bytes[3] === 0x74 && bytes[4] === 0xff;
    if (!isPsbt) {
        psbtShowStatus('Received \u201c' + _psbtEscape(name) + '\u201d (' + r.bytes.length + ' bytes), but it isn\u2019t a PSBT. ' +
            'Send the unsigned transaction file (.psbt) from your wallet, then scan again.', 'error');
        return;
    }
    _psbtIngestComplete(bytes, name, 'courier');
}

function _psbtCourierFileName(raw) {
    const name = String(raw || '').replace(/[\/\\\u0000-\u001f\u007f]/g, '_').replace(/^[.\s]+/, '').slice(0, 80).trim();
    return name || 'courier-file.psbt';
}

// ---- BBQr Route Handler ----
// BBQr frame format: B$ + encoding(1) + filetype(1) + totalParts(2, base 36) + partNum(2, base 36) + data
async function _psbtHandleBbqrFrame(text) {
    try {
        if (text.length < 8) return; // minimum header length

        const encoding = text[2];                           // H=hex, 2=base32, Z=zlib+base32
        const fileType = text[3];                           // P=PSBT, T=txn, etc.
        const totalParts = parseInt(text.substring(4, 6), 36);   // BBQr: base 36
        const partNum    = parseInt(text.substring(6, 8), 36);
        const data       = text.substring(8);

        if (isNaN(totalParts) || totalParts < 1 || totalParts > 1295) return;
        if (isNaN(partNum) || partNum >= totalParts) return;

        // Reset accumulator if total changed (new scan sequence)
        if (_psbtBbqrTotal !== totalParts) {
            _psbtBbqrParts = {};
            _psbtBbqrTotal = totalParts;
            _psbtBbqrEncoding = encoding;
        }

        _psbtBbqrParts[partNum] = data;
        const received = Object.keys(_psbtBbqrParts).length;
        document.getElementById('psbt-scan-status').textContent =
            `Scanning BBQr... ${received}/${totalParts} parts`;

        if (received >= totalParts) {
            _psbtScanProcessing = true;

            // Concatenate all parts in order
            let combined = '';
            for (let i = 0; i < totalParts; i++) {
                combined += _psbtBbqrParts[i] || '';
            }

            // Decode based on encoding type
            let psbtBytes;
            if (encoding === 'H') {
                // Hex-encoded raw bytes
                psbtBytes = new Uint8Array(combined.length / 2);
                for (let i = 0; i < combined.length; i += 2) {
                    psbtBytes[i / 2] = parseInt(combined.substr(i, 2), 16);
                }
            } else if (encoding === '2') {
                // Base32-encoded (RFC 4648), no compression
                psbtBytes = _psbtBase32Decode(combined);
            } else if (encoding === 'Z') {
                // Zlib-compressed then base32-encoded
                const compressed = _psbtBase32Decode(combined);
                psbtBytes = await _psbtZlibDecompress(compressed);
            } else {
                throw new Error('Unknown BBQr encoding: ' + encoding);
            }

            console.log(`[PSBT] BBQr complete: ${totalParts} parts, encoding=${encoding}, ${psbtBytes.length} bytes`);
            psbtStopCameraScan();
            _psbtIngestComplete(psbtBytes, 'scanned-psbt.psbt', 'bbqr');
        }
    } catch (e) {
        console.error('[PSBT] BBQr frame error:', e);
        document.getElementById('psbt-scan-status').textContent = 'Bad BBQr frame — keep scanning...';
        // Reset accumulator on error so we can start fresh
        _psbtBbqrParts = {};
        _psbtBbqrTotal = 0;
        _psbtScanProcessing = false;
    }
}

// ---- BBQr Helpers ----

/* Decode BBQr text (Coinkite's QR format, as Sparrow and COLDCARD show it):
   one or more frames "B$" + encoding + file type + total parts + part
   number (2 characters each, base 36) + data, separated by spaces or new
   lines. Encodings: H hex, 2 base32, Z raw-deflate then base32.
   Returns { type, bytes } — or throws with a plain reason. */
async function _bbqrDecode(text) {
    var frames = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!frames.length || !frames.every(function (f) { return /^B\$[H2Z][A-Z][0-9A-Z]{4}/.test(f); })) {
        throw new Error('This isn’t BBQr text.');
    }
    var enc = frames[0][2], type = frames[0][3], total = parseInt(frames[0].substring(4, 6), 36), parts = {};
    if (!(total >= 1 && total <= 1295)) throw new Error('This BBQr code has a bad part count.');
    frames.forEach(function (f) {
        if (f[2] !== enc || f[3] !== type || parseInt(f.substring(4, 6), 36) !== total) throw new Error('These BBQr parts come from different codes.');
        var n = parseInt(f.substring(6, 8), 36);
        if (!(n >= 0 && n < total)) throw new Error('This BBQr code has a bad part number.');
        parts[n] = f.substring(8);
    });
    var have = Object.keys(parts).length;
    if (have < total) throw new Error('This BBQr code has ' + total + ' parts, and only ' + have + ' arrived. Scan the whole animated code, or show it as a single QR code.');
    var data = '';
    for (var i = 0; i < total; i++) data += parts[i];
    var bytes;
    if (enc === 'H') {
        if (!/^[0-9A-Fa-f]*$/.test(data) || data.length % 2) throw new Error('This BBQr code’s hex data is damaged.');
        bytes = new Uint8Array(data.length / 2);
        for (var k = 0; k < data.length; k += 2) bytes[k / 2] = parseInt(data.substr(k, 2), 16);
    } else if (enc === '2') {
        bytes = _psbtBase32Decode(data);
    } else {
        bytes = await _psbtZlibDecompress(_psbtBase32Decode(data));
    }
    return { type: type, bytes: bytes };
}

// RFC 4648 Base32 decoder (used by BBQr '2' and 'Z' encodings)
function _psbtBase32Decode(str) {
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const lookup = {};
    for (let i = 0; i < ALPHABET.length; i++) lookup[ALPHABET[i]] = i;

    str = str.replace(/=+$/, '').toUpperCase();
    let bits = 0, value = 0;
    const output = [];

    for (let i = 0; i < str.length; i++) {
        const v = lookup[str[i]];
        if (v === undefined) continue; // skip invalid chars
        value = (value << 5) | v;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            output.push((value >>> bits) & 0xff);
        }
    }
    return new Uint8Array(output);
}

// Inflate helper — tries a specific DecompressionStream format
async function _psbtInflate(bytes, format) {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const chunks = [];
    const reader = ds.readable.getReader();
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
    }
    const totalLen = chunks.reduce((a, c) => a + c.length, 0);
    const result = new Uint8Array(totalLen);
    let off = 0;
    for (const c of chunks) { result.set(c, off); off += c.length; }
    return result;
}

// BBQr decompression — BBQr spec uses raw deflate (RFC 1951), NOT zlib-wrapped.
// Try 'deflate-raw' first (correct per spec), fall back to 'deflate' (zlib header)
// in case some wallets wrap with a zlib header.
async function _psbtZlibDecompress(bytes) {
    try {
        return await _psbtInflate(bytes, 'deflate-raw');
    } catch (e1) {
        console.log('[PSBT] deflate-raw failed, trying zlib (deflate):', e1.message);
        try {
            return await _psbtInflate(bytes, 'deflate');
        } catch (e2) {
            throw new Error('Decompression failed with both raw deflate and zlib: ' + e2.message);
        }
    }
}

// ---- Base43 decoder ----
// Electrum's native PSBT QR transport. Charset must match
// _PSBT_BASE43_CHARS exactly: 0123456789A-Z$*+-./:
// Treat the string as a big integer
// in base-43, then convert that integer to a big-endian byte array
// using iterated divmod-256. Leading '0' characters in the input
// correspond to leading zero bytes in the output.
function _psbtDecodeBase43(str) {
    if (!str || str.length === 0) return new Uint8Array(0);
    const charset = _PSBT_BASE43_CHARS;
    // Build the big integer as a base-256 array, MSB-first.
    let intBytes = [0];
    for (let i = 0; i < str.length; i++) {
        const digit = charset.indexOf(str[i]);
        if (digit < 0) throw new Error('Invalid base43 character: ' + str[i]);
        // intBytes = intBytes * 43 + digit
        let carry = digit;
        for (let j = intBytes.length - 1; j >= 0; j--) {
            const acc = intBytes[j] * 43 + carry;
            intBytes[j] = acc & 0xff;
            carry = acc >>> 8;
        }
        while (carry > 0) {
            intBytes.unshift(carry & 0xff);
            carry = carry >>> 8;
        }
    }
    // Strip the single leading zero we seeded with, if unused.
    while (intBytes.length > 1 && intBytes[0] === 0) intBytes.shift();
    // Restore leading zero bytes encoded as leading '0' chars.
    let leadingZeros = 0;
    for (let i = 0; i < str.length && str[i] === '0'; i++) leadingZeros++;
    // The encoder emits one '0' for each leading zero byte, but it also
    // naturally emits a '0' digit for a zero remainder — so we need to
    // be careful. The encoder's leading-zero loop adds exactly one '0'
    // per zero byte AFTER the main loop, so the count of '0' chars at
    // the start of the string is (leading zero bytes) unless the first
    // non-zero digit in the main result is also '0' (impossible — the
    // MSB of the big-int representation is always non-zero after strip).
    // So `leadingZeros` here equals the number of leading zero bytes.
    const out = new Uint8Array(leadingZeros + intBytes.length);
    for (let i = 0; i < intBytes.length; i++) out[leadingZeros + i] = intBytes[i];
    return out;
}

/**
 * Attempt to decode a static (single-frame) QR string into PSBT bytes.
 * Tries: standard Base64, URL-safe Base64, hex string, Electrum Base43.
 * Returns Uint8Array on success, null on failure.
 */
function _psbtDecodeStaticQr(text) {
    // PSBT magic bytes: 0x70 0x73 0x62 0x74 0xff ("psbt\xff")
    const MAGIC = [0x70, 0x73, 0x62, 0x74, 0xff];

    function checkMagic(bytes) {
        if (!bytes || bytes.length < 5) return false;
        return MAGIC.every((m, i) => bytes[i] === m);
    }

    // 1. Try standard Base64 (most common — Sparrow, Electrum)
    try {
        const raw = Uint8Array.from(atob(text), c => c.charCodeAt(0));
        if (checkMagic(raw)) return raw;
    } catch (e) {}

    // 2. Try URL-safe Base64 (replace -/_ with +/= first)
    try {
        const std = text.replace(/-/g, '+').replace(/_/g, '/');
        const padded = std + '='.repeat((4 - std.length % 4) % 4);
        const raw = Uint8Array.from(atob(padded), c => c.charCodeAt(0));
        if (checkMagic(raw)) return raw;
    } catch (e) {}

    // 3. Try hex string (some tools output raw hex)
    if (/^[0-9a-fA-F]+$/.test(text) && text.length >= 10 && text.length % 2 === 0) {
        try {
            const raw = new Uint8Array(text.length / 2);
            for (let i = 0; i < text.length; i += 2) {
                raw[i / 2] = parseInt(text.substr(i, 2), 16);
            }
            if (checkMagic(raw)) return raw;
        } catch (e) {}
    }

    // 4. Try Electrum Base43 — charset is 0-9 A-Z $*+-./: (no lowercase,
    // no base64 punctuation). The charset guard is what lets us
    // probe this branch without false-firing on base64/hex strings,
    // since the charsets don't overlap cleanly (base64 has lowercase
    // letters and '=' padding; hex is lowercase-only in step 3's
    // regex). A PSBT encoded as base43 is typically ~1.58x the byte
    // length, so require a reasonable minimum size.
    if (text.length >= 10 && /^[0-9A-Z$*+\-./:]+$/.test(text)) {
        try {
            const raw = _psbtDecodeBase43(text);
            if (checkMagic(raw)) return raw;
        } catch (e) {}
    }

    return null;
}

function psbtCancelCameraScan() {
    psbtStopCameraScan();
    if (_psbtCameraTarget === 'reply') _psbtCameraTarget = 'psbt';
}

function psbtStopCameraScan() {
    if (_psbtCameraScanner) { _psbtCameraScanner.stop(); _psbtCameraScanner = null; }
    _psbtUrDecoder = null;
    _psbtScanProcessing = false;
    _psbtBbqrParts = {};
    _psbtBbqrTotal = 0;
    _psbtBbqrEncoding = '';
    if (_psbtCourier) { _psbtCourier.reset(); _psbtCourier = null; }
    document.getElementById('psbt-camera-wrap').classList.remove('visible');
}


// ---- SEED QR: Context-Aware Camera for Phase 2 ----

async function psbtStartSeedScan() {
    if (!window.jsQR) { psbtShowStatus('Camera library not loaded. Rebuild with Vite.', 'error'); return; }
    _psbtCameraTarget = 'seed';
    _psbtScanProcessing = false;

    const wrap = document.getElementById('psbt-seed-camera-wrap');
    wrap.classList.add('visible');
    document.getElementById('psbt-seed-scan-status').textContent = 'Point camera at SeedQR...';
    document.getElementById('psbt-seed-scan-btn').style.display = 'none';

    try {
        if (_psbtCameraScanner) { _psbtCameraScanner.stop(); _psbtCameraScanner = null; }
        _psbtCameraScanner = SKScanner.create('psbt-seed-camera-reader', psbtStopSeedScan);
        await _psbtCameraScanner.start({ fps: 10 },
            function(text, binaryData) { _psbtOnQrScanned(text, binaryData); }
        );
    } catch (err) {
        psbtShowStatus(`Camera error: ${err.message}`, 'error');
        wrap.classList.remove('visible');
        document.getElementById('psbt-seed-scan-btn').style.display = '';
    }
}

function psbtStopSeedScan() {
    if (_psbtCameraScanner) { _psbtCameraScanner.stop(); _psbtCameraScanner = null; }
    _psbtScanProcessing = false;
    _psbtCameraTarget = 'psbt';
    document.getElementById('psbt-seed-camera-wrap').classList.remove('visible');
    document.getElementById('psbt-seed-scan-btn').style.display = '';
}


// ---- INGEST: File from Transfer Drive ----
// Strict routing: if The Archive has mounted the Transfer Drive, iterate it
// for .psbt files and present a quick-pick. This unifies The Scribe and The
// Courier — both use `window.vaultTransferDriveHandle` as the single source
// of truth for the sneakernet drive. Fall back to the native file picker
// only when the handle is absent (Live Server / unmounted testing).
async function psbtLoadFromTransfer() {
    // On the flash drive and in the demo file this opens SafeKeep's own
    // Transfer Drive list (skfp_*, which catches every file input).
    document.getElementById('psbt-file-input').click();
}

function psbtHandleFileSelect(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        let bytes = new Uint8Array(e.target.result);
        // Defensive auto-decode: users can pick a Courier-exported
        // Base64 / Hex .psbt text file here just as easily as a raw
        // binary one. Sniff the payload and normalize to binary
        // before handing it to the parser — otherwise the parser
        // trips on ASCII input with the cryptic
        // "Reader(magic):bytes: cannot find terminator." error.
        bytes = _psbtNormalizeIngestBytes(bytes);
        _psbtIngestComplete(bytes, file.name, 'file');
    };
    reader.readAsArrayBuffer(file);
    // Reset so the same file can be re-selected
    event.target.value = '';
}


// ---- PSBT v2 DETECTION ----
// BIP-370 defines PSBT v2 with a global key type 0xFB (PSBT_GLOBAL_VERSION).
// We parse the raw PSBT binary's global map to detect version >= 2.
// Format: [magic 0x70736274 0xff] [global keypairs until 0x00 separator]
// Each keypair: [compact_size keylen] [key bytes] [compact_size valuelen] [value bytes]
function _psbtDetectV2(bytes) {
    try {
        // Verify PSBT magic: "psbt" + 0xff
        if (bytes.length < 10) return false;
        if (bytes[0] !== 0x70 || bytes[1] !== 0x73 || bytes[2] !== 0x62 ||
            bytes[3] !== 0x74 || bytes[4] !== 0xff) return false;

        var offset = 5; // start of global map

        // Read compact size (simplified: handles 1-byte, 0xfd, 0xfe prefixes)
        function readCompactSize() {
            if (offset >= bytes.length) return -1;
            var first = bytes[offset++];
            if (first < 0xfd) return first;
            if (first === 0xfd) {
                if (offset + 2 > bytes.length) return -1;
                var v = bytes[offset] | (bytes[offset + 1] << 8);
                offset += 2;
                return v;
            }
            if (first === 0xfe) {
                if (offset + 4 > bytes.length) return -1;
                var v2 = bytes[offset] | (bytes[offset + 1] << 8) |
                         (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
                offset += 4;
                return v2 >>> 0;
            }
            return -1; // 0xff = 8-byte, won't appear in practice
        }

        // Scan global keypairs
        while (offset < bytes.length) {
            var keyLen = readCompactSize();
            if (keyLen === 0) break; // 0x00 separator = end of global map
            if (keyLen < 0 || offset + keyLen > bytes.length) return false;

            var keyType = bytes[offset]; // first byte of key is the type
            offset += keyLen;

            var valueLen = readCompactSize();
            if (valueLen < 0 || offset + valueLen > bytes.length) return false;

            // Key type 0xFB = PSBT_GLOBAL_VERSION (BIP-370)
            if (keyType === 0xfb && keyLen === 1 && valueLen === 4) {
                var version = bytes[offset] | (bytes[offset + 1] << 8) |
                              (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
                if (version >= 2) return true;
            }
            offset += valueLen;
        }
        return false;
    } catch (_) {
        return false; // Parse error — let fromPSBT() handle it
    }
}

