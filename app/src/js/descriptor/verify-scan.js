// =============================================
// Verify tab: descriptors from other wallets are read by
// _wrecParseDescriptor (desc_verify / desc_useVerified above);
// this key-origin reader is shared by both parsers.
// =============================================

/**
 * Parse a key origin expression: [fingerprint/path]xpub/derivation
 * Returns: { fingerprint, path, xpub, wildcardSuffix }
 */
function desc_parseKeyOrigin(keyExpr) {
    var fingerprint = '';
    var path = '';
    var xpub = '';
    var wildcardSuffix = '';

    if (keyExpr.startsWith('[')) {
        var closeBracket = keyExpr.indexOf(']');
        if (closeBracket === -1) throw new Error('Malformed key origin: missing ]');
        var originStr = keyExpr.slice(1, closeBracket);
        var slashIdx = originStr.indexOf('/');
        if (slashIdx !== -1) {
            fingerprint = originStr.slice(0, slashIdx).toLowerCase();
            path = originStr.slice(slashIdx + 1);
        } else {
            fingerprint = originStr.toLowerCase();
        }
        var remainder = keyExpr.slice(closeBracket + 1);
        // Split xpub from trailing wildcard (e.g., /0/* or /<0;1>/*)
        var wcMatch = remainder.match(/^([A-Za-z0-9]+)(\/.*)?$/);
        if (wcMatch) {
            xpub = wcMatch[1];
            wildcardSuffix = wcMatch[2] || '';
        } else {
            xpub = remainder;
        }
    } else {
        // Bare xpub with possible wildcard
        var wcMatch2 = keyExpr.match(/^([A-Za-z0-9]+)(\/.*)?$/);
        if (wcMatch2) {
            xpub = wcMatch2[1];
            wildcardSuffix = wcMatch2[2] || '';
        } else {
            xpub = keyExpr;
        }
    }

    return { fingerprint: fingerprint, path: path, xpub: xpub, wildcardSuffix: wildcardSuffix };
}

// =============================================
// Descriptor QR Scanner for The Validator (descv_*)
// Supports: plaintext descriptors, single-frame UR,
// animated multi-part UR (fountain codes), and
// ur:crypto-output CBOR decoding.
// =============================================
var _descvQrScanner = null;
var _descvUrDecoder = null;
var _descvScanProcessing = false;
var _descvCourier = null;    // Courier file transfer (a wallet export sent as a file)
var _descvBbqr = {};         // BBQr frames by part number (Sparrow / COLDCARD animated codes)

async function descv_scanQR() {
    if (!window.jsQR) { showStatus('QR scanner library not available.', 'error'); return; }
    var area = document.getElementById('descv-qr-area');
    if (_descvQrScanner) { _descvQrScanner.stop(); _descvQrScanner = null; }
    area.style.display = 'block';
    _descvScanProcessing = false;
    _descvUrDecoder = new (window.URDecoder)();
    _descvCourier = (window.QRParser && window.QRParser.createCourierCollector) ? window.QRParser.createCourierCollector() : null;
    _descvBbqr = {};
    var statusEl = document.getElementById('descv-scan-status');
    if (statusEl) statusEl.textContent = 'Awaiting QR code...';

    try {
        _descvQrScanner = SKScanner.create('descv-qr-reader', descv_stopQR);
        await _descvQrScanner.start({ fps: 10 }, function(text, binaryData) {
            _descvOnQrScanned(text, binaryData);
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

function _descvOnQrScanned(text, binaryData) {
    if (_descvScanProcessing) return;
    // Route through universal QR parser (shared/qr-parser.js). Descriptors,
    // URv2 frames, and BBQr frames don't match SeedQR signatures so the
    // parser is a transparent passthrough for this callsite.
    var parsed = window.QRParser
        ? window.QRParser.parseQRScan(text, binaryData)
        : text;
    var trimmed = (parsed || '').trim();
    if (!trimmed) return;

    // Route 0: a file sent with The Courier (setup file, BSMS, descriptor file)
    var courierFrame = window.QRParser && window.QRParser.parseCourierFrame
        ? window.QRParser.parseCourierFrame(trimmed) : null;
    if (courierFrame) {
        _descvHandleCourierFrame(courierFrame);
        return;
    }

    // Route 1: UR-encoded QR (single-frame or animated)
    if (trimmed.toUpperCase().startsWith('UR:')) {
        _descvHandleUrFrame(trimmed);
        return;
    }

    // Route 1b: BBQr (B$…): collect every part, then read it like pasted text.
    if (/^B\$[H2Z][A-Z][0-9A-Z]{4}/.test(trimmed)) {
        var head = trimmed.substring(2, 6), total = parseInt(trimmed.substring(4, 6), 36), part = parseInt(trimmed.substring(6, 8), 36);
        if (_descvBbqr.head !== head) _descvBbqr = { head: head, parts: {} };   // a new code: start again
        _descvBbqr.parts[part] = trimmed;
        var have = Object.keys(_descvBbqr.parts).length;
        var st = document.getElementById('descv-scan-status');
        if (st) st.textContent = 'Scanning BBQr… ' + have + ' / ' + total + ' parts';
        if (have < total) return;
        _descvScanProcessing = true;
        descv_stopQR();
        var all = [];
        for (var i = 0; i < total; i++) all.push(_descvBbqr.parts[i]);
        _descvBbqr = {};
        var inp = document.getElementById('desc-verify-input');
        if (inp) inp.value = all.join('\n');
        showStatus('Wallet scanned from a BBQr code — verifying...', 'success');
        desc_verify();
        return;
    }

    // Route 2: Plaintext descriptor (standard QR)
    _descvScanProcessing = true;
    descv_stopQR();
    var input = document.getElementById('desc-verify-input');
    if (input) input.value = trimmed;
    showStatus('Descriptor scanned from QR — verifying...', 'success');
    desc_verify();
}

function _descvHandleCourierFrame(frame) {
    if (!_descvCourier) _descvCourier = window.QRParser.createCourierCollector();
    var r = _descvCourier.add(frame);
    var name = String(r.filename || 'courier-file').replace(/[\/\\\u0000-\u001f\u007f]/g, '_').slice(0, 80);
    var statusEl = document.getElementById('descv-scan-status');
    if (statusEl) {
        statusEl.textContent = 'Receiving file \u201c' + name + '\u201d \u2014 chunk ' + r.received + ' / ' + r.total +
            (r.status === 'bad-checksum' ? ' (a damaged chunk was skipped, keep scanning)' : '');
    }
    if (!r.done) return;
    _descvScanProcessing = true;
    descv_stopQR();
    if (r.bytes.length > DESC_VERIFY_FILE_MAX) {
        showStatus('The file received with The Courier is too large for a wallet export.', 'error');
        return;
    }
    _descVerifyFromBytes(r.bytes, name);
}

function _descvHandleUrFrame(text) {
    // Phase 1: Feed frame to URDecoder — accumulate until complete.
    // If receivePart throws, it's a corrupted frame: reset and keep scanning.
    try {
        _descvUrDecoder.receivePart(text);
    } catch (e) {
        // Corrupted UR frame — reset decoder, camera stays active
        _descvUrDecoder = new (window.URDecoder)();
        var statusEl = document.getElementById('descv-scan-status');
        if (statusEl) statusEl.textContent = 'Bad UR frame — keep scanning...';
        return;
    }

    // Update progress display (camera stays active, no processing flag set)
    var pct = Math.round(_descvUrDecoder.getProgress() * 100);
    var statusEl = document.getElementById('descv-scan-status');
    if (statusEl) statusEl.textContent = 'Scanning UR QR... ' + pct + '%';

    // Not yet complete — keep camera active for next frame
    if (!_descvUrDecoder.isComplete()) return;

    // Fountain assembly failed (checksum mismatch, etc.)
    if (!_descvUrDecoder.isSuccess()) {
        showStatus('UR decoding failed — checksum error. Try again.', 'error');
        _descvUrDecoder = new (window.URDecoder)();
        return;
    }

    // Phase 2: UR is fully assembled. NOW stop camera and decode.
    // This is separated from Phase 1 so that a decode error doesn't
    // reset the UR decoder or swallow the real error message.
    _descvScanProcessing = true;
    descv_stopQR();

    var input = document.getElementById('desc-verify-input');
    try {
        var ur = _descvUrDecoder.resultUR();
        var urType = (ur.type || '').toLowerCase();

        if (urType === 'crypto-output' || urType === 'crypto-account') {
            // Use ur.cbor (raw CBOR bytes) — NOT ur.decodeCBOR().
            // Our addSemanticDecode registrations mutate the shared cbor-sync
            // instance, so decodeCBOR() now returns a {_tag,_value} object
            // tree instead of a Buffer. descv_decodeCryptoOutput calls
            // CBOR.decode itself on the raw bytes.
            var cborBuffer = ur.cbor;
            var descriptor = descv_decodeCryptoOutput(cborBuffer);
            if (input) input.value = descriptor;
            showStatus('UR crypto-output decoded — verifying...', 'success');
            desc_verify();

        } else if (urType === 'bytes') {
            // ur:bytes — raw payload, not CBOR-tagged. Use ur.cbor to get
            // the raw CBOR wrapper, then decode to extract the byte string.
            var rawCbor = ur.cbor;
            var raw = window.CBOR.decode(Buffer.from(rawCbor));
            // Result should be a Buffer/Uint8Array of the plaintext descriptor
            // UTF-8 text: a descriptor, or a wallet export such as a
            // BlueWallet / Coldcard multisig setup file or text from The Courier.
            var bytes = (raw instanceof Uint8Array || Buffer.isBuffer(raw)) ? raw : rawCbor;
            var decoded = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
            if (input) input.value = decoded.replace(/^\uFEFF/, '').trim();
            showStatus('UR bytes decoded — checking...', 'success');
            desc_verify();

        } else {
            if (input) input.value = 'Error: Unsupported UR type "' + urType + '". Expected crypto-output.';
            showStatus('Unsupported UR type: ' + urType + '. Expected crypto-output.', 'error');
        }
    } catch (decodeErr) {
        // CBOR decode or xpub reconstruction failed — surface error visibly
        var errMsg = 'UR decode error: ' + (decodeErr.message || String(decodeErr));
        if (input) input.value = errMsg;
        showStatus(errMsg, 'error');
        console.error('[SafeKeep] UR crypto-output decode failed:', decodeErr);
    }
}

function descv_stopQR() {
    if (_descvQrScanner) { _descvQrScanner.stop(); _descvQrScanner = null; }
    _descvScanProcessing = false;
    var area = document.getElementById('descv-qr-area');
    if (area) area.style.display = 'none';
}

