// --- Shared seed-mnemonic extractor (used by EVERY seed scanner) ---
//
// Used by Glyph, Shard, Ledger, Seal, Restore, SLIP-39, PSBT-seed-mode, etc.
// Accepts (text, binaryData) from the SKScanner callback.
//   text       = decoded string from jsQR (code.data)
//   binaryData = Uint8ClampedArray of raw QR bytes (code.binaryData)
// Returns an array of 12 or 24 BIP-39 words, or null otherwise.
//
// Routes the scan through the central universal parser
// (shared/qr-parser.js → window.QRParser.parseQRScan). The parser
// handles:
//   • Numeric SeedQR (Standard) — 48 or 96 digit string,
//     0-indexed 4-digit chunks → BIP-39 words ("0000" = abandon).
//   • Compact SeedQR (SeedSigner binary) — 16 or 32 raw entropy bytes
//     → entropyToMnemonic (appends SHA-256 checksum).
//   • Plain text fallback — returns the scanner text exactly as-is.
//
// We then split on whitespace, accept a 12- or 24-token count, and let
// the caller mark each token valid/invalid against the BIP-39 wordlist
// (preserving the existing "fill grid + mark typo'd words red" UX —
// we intentionally do NOT validate wordlist membership here).
function sqr_wordsFromScan(text, binaryData) {
    var parser = window.QRParser;
    if (!parser || typeof parser.parseQRScan !== 'function') return null;

    var parsed = parser.parseQRScan(text, binaryData);
    var trimmed = (parsed || '').trim();
    if (!trimmed) return null;

    var parts = trimmed.split(/[\s\n,]+/).filter(function(w) { return w.length > 0; });
    if (parts.length !== 12 && parts.length !== 24) return null;

    return parts.map(function(w) { return w.toLowerCase(); });
}

// --- Standard SeedQR encoding: each word → its 0-indexed wordlist position, 4 digits ---
function sqr_encodeStandard(wordsArray) {
    var wl = window.BtcMath ? window.BtcMath.wordlist : null;
    if (!wl) throw new Error('Crypto libraries not available.');
    return wordsArray.map(function(w) {
        var idx = wl.indexOf(w);
        if (idx < 0) throw new Error('Invalid BIP-39 word: "' + w + '"');
        return String(idx).padStart(4, '0');
    }).join('');
}

// --- Generate SeedQR (Compact or Standard, per sqr_state.format) ---
async function sqr_generate() {
    try {
        var words = sqr_getSeedWords();
        if (words.length !== 12 && words.length !== 24) {
            showStatus('Seed must be exactly 12 or 24 valid BIP-39 words. Found ' + words.length + '.', 'error');
            return;
        }

        // Validate all words are in the BIP-39 wordlist
        var bip39 = window.BtcMath ? window.BtcMath.bip39 : null;
        var wl = window.BtcMath ? window.BtcMath.wordlist : null;
        if (!bip39 || !wl) throw new Error('Crypto libraries not available.');

        // Validate mnemonic checksum
        var mnemonic = words.join(' ');
        if (!bip39.validateMnemonic(mnemonic, wl)) {
            showStatus('Invalid mnemonic — checksum does not match. Please check your words.', 'error');
            return;
        }

        // Verify compares entropy, so it works the same for either format.
        var entropyBytes = sqr_encodeCompact(words);
        sqr_state.currentEntropyBytes = entropyBytes;

        // SeedSigner SeedQR spec, error correction L:
        //   Compact  (raw entropy, byte mode):  12w → 16 bytes, V1 21x21; 24w → 32 bytes, V2 25x25
        //   Standard (4-digit indices, numeric): 12w → 48 digits, V2 25x25; 24w → 96 digits, V3 29x29
        var isStd = sqr_state.format === 'standard';
        var is24 = words.length === 24;
        var qrVersion = isStd ? (is24 ? 3 : 2) : (is24 ? 2 : 1);
        var gridSize = 17 + 4 * qrVersion;
        var segment = isStd
            ? { data: sqr_encodeStandard(words), mode: 'numeric' }
            : { data: entropyBytes, mode: 'byte' };

        var QR = window.QRCode;
        if (!QR) throw new Error('QR library not available.');

        var tempCanvas = document.createElement('canvas');
        await QR.toCanvas(tempCanvas, [segment], {
            errorCorrectionLevel: 'L',
            margin: 0,
            width: gridSize,
            version: qrVersion,
            color: { dark: '#000000', light: '#ffffff' }
        });

        // Scale up to a clean, printable canvas with grid overlay
        var finalCanvas = document.getElementById('sqr-canvas');
        var ctx = finalCanvas.getContext('2d');
        var blockSize = 20;
        var qrPx = gridSize * blockSize;
        var topPadding = 35;
        var leftPadding = 35;

        finalCanvas.width = qrPx + leftPadding;
        finalCanvas.height = qrPx + topPadding;

        // White background
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);

        // Read the tiny QR data and paint scaled blocks
        var tempCtx = tempCanvas.getContext('2d');
        var imgData = tempCtx.getImageData(0, 0, gridSize, gridSize).data;
        // The grid of modules, kept for Draw my SeedQR (sqrd_*).
        var modules = [];
        for (var my = 0; my < gridSize; my++) {
            var mrow = [];
            for (var mx = 0; mx < gridSize; mx++) mrow.push(imgData[(my * gridSize + mx) * 4] === 0);
            modules.push(mrow);
        }
        sqr_state.modules = modules;
        // The seed fingerprint (no passphrase), which Print can put under the code.
        sqr_state.fingerprint = null;
        try { sqr_state.fingerprint = await _recoveryFingerprint(words.join(' ')); } catch (_) {}
        // Is this the seed the vault itself holds? (Print warns when it isn't.)
        sqr_state.isVaultSeed = false;
        try {
            var sess = window.SeedSession && window.SeedSession.get();
            var norm = function (t) { return String(t || '').trim().toLowerCase().split(/\s+/).join(' '); };
            sqr_state.isVaultSeed = !(typeof _vaultVolatile !== 'undefined' && _vaultVolatile) && !!sess && norm(sess.mnemonic) === norm(words.join(' '));
        } catch (_) {}

        for (var y = 0; y < gridSize; y++) {
            for (var x = 0; x < gridSize; x++) {
                var rIndex = (y * gridSize + x) * 4;
                var isBlack = imgData[rIndex] === 0;
                ctx.fillStyle = isBlack ? '#000000' : '#ffffff';
                ctx.fillRect(
                    leftPadding + (x * blockSize),
                    topPadding + (y * blockSize),
                    blockSize,
                    blockSize
                );
            }
        }

        // Draw grid lines (red, heavier every 5th line)
        ctx.font = '14px monospace';
        ctx.fillStyle = '#888888';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (var i = 0; i <= gridSize; i++) {
            ctx.beginPath();
            ctx.strokeStyle = i % 5 === 0 ? 'rgba(255, 0, 0, 0.5)' : 'rgba(255, 0, 0, 0.2)';
            ctx.lineWidth = i % 5 === 0 ? 2 : 0.8;

            var vx = leftPadding + (i * blockSize);
            ctx.moveTo(vx, topPadding);
            ctx.lineTo(vx, topPadding + qrPx);

            var hy = topPadding + (i * blockSize);
            ctx.moveTo(leftPadding, hy);
            ctx.lineTo(leftPadding + qrPx, hy);
            ctx.stroke();

            // Row/column numbers (every other, 1-indexed)
            if (i < gridSize && i % 2 === 0) {
                ctx.fillText((i + 1).toString(), leftPadding + (i * blockSize) + (blockSize / 2), topPadding / 2);
                ctx.fillText((i + 1).toString(), leftPadding / 2, topPadding + (i * blockSize) + (blockSize / 2));
            }
        }

        sqr_state.lastGridSize = gridSize;
        document.getElementById('sqr-output').style.display = 'block';
        // Painted by hand from an offscreen QR, so the shared toCanvas hook
        // never sees this canvas: ask for the scroll-into-view directly.
        if (typeof skui_onQrDrawn === 'function') skui_onQrDrawn(finalCanvas);

        showStatus((isStd ? 'Standard' : 'Compact') + ' SeedQR generated — ' + words.length + ' words, ' + gridSize + '×' + gridSize + ' grid.', 'success');
    } catch (err) {
        document.getElementById('sqr-output').style.display = 'none';
        showStatus('SeedQR failed: ' + err.message, 'error');
    }
}

// --- Print blank grid for hand-drawing, sized to the last generated QR
//     (Compact: 21x21 / 25x25; Standard: 25x25 / 29x29) ---
//
// Rewritten to use ES2015 template literals (backticks) instead of
// `'...' + variable + '...'` concatenation. The two forms are
// semantically identical, but the template-literal version:
//   (a) reads cleaner, especially for multi-attribute SVG markup;
//   (b) has exactly one quote level (backticks outside, double-quotes
//       inside attributes) so there is zero chance of a stray `'`
//       mid-expression being mis-paired by an HTML minifier, esbuild
//       transform, or regex-based tool;
//   (c) keeps each element's text on a single line so a future
//       diff-reader can see the whole attribute at a glance.
//
function sqr_printBlankGrid() {
    const gridSize = sqr_state.lastGridSize || (sqr_state.inputLength === 24 ? 25 : 21);
    const anchorOffset = gridSize - 7; // finder pattern position (top-right, bottom-left)
    const vbPad = 2;
    const vbSize = gridSize + (vbPad * 2);
    const negPad = -vbPad;

    const parts = [];
    parts.push(`<svg width="800" height="800" viewBox="${negPad} ${negPad} ${vbSize} ${vbSize}" xmlns="http://www.w3.org/2000/svg">`);
    parts.push(`<rect width="${gridSize}" height="${gridSize}" fill="white" stroke="black" stroke-width="0.1" />`);

    // Draw the three finder-pattern anchors (7x7 each).
    // Using a helper that appends directly to `parts` keeps the
    // template literals on one line each.
    function drawAnchor(cx, cy) {
        parts.push(`<rect x="${cx}" y="${cy}" width="7" height="7" fill="black" />`);
        parts.push(`<rect x="${cx + 1}" y="${cy + 1}" width="5" height="5" fill="white" />`);
        parts.push(`<rect x="${cx + 2}" y="${cy + 2}" width="3" height="3" fill="black" />`);
    }
    drawAnchor(0, 0);                     // top-left
    drawAnchor(anchorOffset, 0);          // top-right
    drawAnchor(0, anchorOffset);          // bottom-left

    // Grid lines
    for (let i = 0; i <= gridSize; i++) {
        const sw = i % 5 === 0 ? 0.08 : 0.03;
        const sc = i % 5 === 0 ? '#000000' : '#888888';
        parts.push(`<line x1="${i}" y1="0" x2="${i}" y2="${gridSize}" stroke="${sc}" stroke-width="${sw}" />`);
        parts.push(`<line x1="0" y1="${i}" x2="${gridSize}" y2="${i}" stroke="${sc}" stroke-width="${sw}" />`);
    }

    // Row/col numbers \u2014 all four sides for hand-coloring legibility
    // (Task #47). The original loop printed labels on the top edge and
    // left edge only; for users hand-coloring a 21x21 or 25x25 grid,
    // losing the row/column count partway down the page is a real risk.
    // Mirroring the labels onto the bottom and right edges gives the
    // user a fixed reference no matter where their pencil is on the
    // sheet. Sparse pattern (every other index, labels 1, 3, 5...) is
    // preserved from the original so the grid doesn't get crowded.
    //
    // Layout \u2014 coordinates are in SVG-grid units (1 unit per cell):
    //   \u2022 TOP   : y = -0.3       text-anchor=middle (above row 1)
    //   \u2022 BOTTOM: y = gridSize + 0.85   text-anchor=middle (below last row)
    //   \u2022 LEFT  : x = -0.3       text-anchor=end    (left of column 1)
    //   \u2022 RIGHT : x = gridSize + 0.3    text-anchor=start  (right of last column)
    // The viewBox already has vbPad=2 of slack on every side, so all
    // four label rings sit comfortably inside the viewport with no
    // viewBox adjustment needed.
    for (let i = 0; i < gridSize; i++) {
        if (i % 2 === 0) {
            const mid = i + 0.5;
            const labelNum = i + 1;
            // Top + Bottom (run along x)
            parts.push(`<text x="${mid}" y="-0.3" font-size="0.6" text-anchor="middle" fill="#555" font-family="monospace">${labelNum}</text>`);
            parts.push(`<text x="${mid}" y="${gridSize + 0.85}" font-size="0.6" text-anchor="middle" fill="#555" font-family="monospace">${labelNum}</text>`);
            // Left + Right (run along y)
            parts.push(`<text x="-0.3" y="${i + 0.7}" font-size="0.6" text-anchor="end" fill="#555" font-family="monospace">${labelNum}</text>`);
            parts.push(`<text x="${gridSize + 0.3}" y="${i + 0.7}" font-size="0.6" text-anchor="start" fill="#555" font-family="monospace">${labelNum}</text>`);
        }
    }

    // The previous in-SVG descriptor "Compact SeedQR \u2014 NxN (W words)"
    // has been removed: it sat at y = gridSize + 1.3 which now collides
    // with the new bottom-edge axis labels at y = gridSize + 0.85. The
    // identifying text moved out of the SVG entirely and lives in the
    // new HTML footer (#sqr-print-footer) below the grid \u2014 see Task #48.
    parts.push('</svg>');

    const svg = parts.join('');
    const printArea = document.getElementById('sqr-print-blank');
    if (printArea) printArea.innerHTML = svg;

    // Visibility of #sqr-print-area is driven entirely by CSS media
    // queries (Task #50/#51): @media screen keeps it display:none and
    // @media print flips it to display:block. We deliberately do NOT
    // toggle .style.display here — doing so caused a "ghost grid" to
    // flash on the live page during the print dialog because
    // window.print() blocks while the JS-mutation that would hide it
    // again is queued behind the dialog's close.
    //
    // The body class toggle below stays — the blackout/whitelist
    // pattern in @media print uses `body.printing-seedqr` to know
    // which #state-* container to keep visible during print. That
    // class has zero screen-visible effect because every selector
    // that references it is scoped under @media print.
    document.body.classList.add('printing-seedqr');

    function _doSqrPrint() {
        window.print();
        setTimeout(function() {
            document.body.classList.remove('printing-seedqr');
        }, 500);
    }

    if (window.vaultTransferDriveHandle) {
        _doSqrPrint();
    } else {
        _skbPrintInterstitial(_doSqrPrint);
    }
}

// --- Import scan (camera → fill manual grid) — jsQR ---
function sqr_startImportScan() {
    if (!window.jsQR) { showStatus('Camera library not available.', 'error'); return; }

    document.getElementById('sqr-import-camera').style.display = 'block';

    if (sqr_state.importScanner) { sqr_state.importScanner.stop(); sqr_state.importScanner = null; }
    sqr_state.importScanner = SKScanner.create('sqr-import-reader', sqr_stopImportScan);
    sqr_state.importScanner.start({ fps: 10 }, function(text, binaryData) {
        sqr_stopImportScan();
        var words = sqr_wordsFromScan(text, binaryData);
        if (!words || (words.length !== 12 && words.length !== 24)) {
            showStatus('QR does not contain a valid SeedQR.', 'error');
            return;
        }
        var len = words.length;
        sqr_setLength(len);
        if (_sqrBoxes) _sqrBoxes.setWords(words);
        showStatus('Imported ' + len + ' words from SeedQR.', 'success');
    }).catch(function(err) {
        showStatus('Camera error: ' + err, 'error');
    });
}

function sqr_stopImportScan() {
    if (sqr_state.importScanner) { sqr_state.importScanner.stop(); sqr_state.importScanner = null; }
    document.getElementById('sqr-import-camera').style.display = 'none';
}

// --- Verify scan (camera → compare against generated QR) — jsQR ---
function sqr_startVerify() {
    if (!sqr_state.currentEntropyBytes) {
        showStatus('Generate a SeedQR first, then verify.', 'error');
        return;
    }
    if (!window.jsQR) { showStatus('Camera library not available.', 'error'); return; }

    document.getElementById('sqr-verify-camera').style.display = 'block';
    document.getElementById('sqr-verify-result').style.display = 'none';

    if (sqr_state.verifyScanner) { sqr_state.verifyScanner.stop(); sqr_state.verifyScanner = null; }
    sqr_state.verifyScanner = SKScanner.create('sqr-verify-reader', sqr_stopVerify);
    sqr_state.verifyScanner.start({ fps: 10 }, function(scannedText, binaryData) {
        sqr_stopVerify();

        // Decode scanned QR → words → entropy bytes for comparison
        var scannedWords = sqr_wordsFromScan(scannedText, binaryData);
        var scannedBytes = null;
        if (scannedWords) {
            try { scannedBytes = sqr_encodeCompact(scannedWords); } catch (_) {}
        }

        var resBox = document.getElementById('sqr-verify-result');
        resBox.style.display = 'block';

        if (scannedBytes && sqr_bytesEqual(scannedBytes, sqr_state.currentEntropyBytes)) {
            resBox.style.background = 'rgba(0, 200, 150, 0.1)';
            resBox.style.border = '2px solid var(--skb-success, #00c896)';
            resBox.style.color = 'var(--skb-success, #00c896)';
            resBox.textContent = 'SUCCESS — Perfect match. Your backup is verified.';
        } else {
            resBox.style.background = 'rgba(255, 60, 60, 0.1)';
            resBox.style.border = '2px solid var(--skb-danger, #ff3c3c)';
            resBox.style.color = 'var(--skb-danger, #ff3c3c)';
            resBox.textContent = 'FAILED — Scanned code does not match. Check your hand-drawn grid.';
        }
    }).catch(function(err) {
        showStatus('Camera error: ' + err, 'error');
    });
}

function sqr_stopVerify() {
    if (sqr_state.verifyScanner) { sqr_state.verifyScanner.stop(); sqr_state.verifyScanner = null; }
    document.getElementById('sqr-verify-camera').style.display = 'none';
}

// --- Cleanup (called when leaving the tool) ---
function sqr_cleanup() {
    sqr_stopImportScan();
    sqr_stopVerify();
    sqrd_close();
    if (_sqrBoxes) { _sqrBoxes.destroy(); _sqrBoxes = null; }   // typed words don't linger
}

