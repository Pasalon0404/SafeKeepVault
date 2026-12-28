// ---- Tool 7: Optical Transfer (xfr_*) ----
// FIREWALL: This tool is completely isolated from the wallet engine.
// NO SeedSession access. NO .bip85-out-grid / .rst-grid. Raw data only.

var xfr_state = {
    currentTab: 'transmit',
    mode: 'file',            // 'file' or 'text'
    isTransmitting: false,
    transmitTimeout: null,
    currentChunkIdx: 0,
    totalChunks: 0,
    currentLoop: 0,
    fileChunks: [],
    originalFile: null,
    recvScanner: null,
    receivedChunks: {},      // map of index -> base64 data
    recvTotalChunks: null,
    recvFilename: '',
    recvExtension: '',
    recvMimeType: '',
    recvUr: null,            // URDecoder for animated ur: codes (the Courier Tool's long text)
    recvBbqr: null,          // { total, parts } for animated BBQr codes
    completedBlob: null
};

// --- Tab switching ---
function xfr_switchTab(tab) {
    xfr_state.currentTab = tab;
    var tabs = document.querySelectorAll('#state-transfer .tool-tabs .tool-tab-btn');
    for (var i = 0; i < tabs.length; i++) {
        tabs[i].classList.toggle('active', (i === 0 && tab === 'transmit') || (i === 1 && tab === 'receive'));
    }
    document.getElementById('xfr-tab-transmit').style.display = tab === 'transmit' ? 'block' : 'none';
    document.getElementById('xfr-tab-receive').style.display = tab === 'receive' ? 'block' : 'none';

    // Cleanup when switching tabs
    if (tab === 'receive') xfr_stopTransmit();
    if (tab === 'transmit') xfr_stopReceive();
}

// --- Mode toggle (file vs text) ---
function xfr_setMode(mode) {
    xfr_state.mode = mode;
    document.getElementById('xfr-mode-file').classList.toggle('active', mode === 'file');
    document.getElementById('xfr-mode-text').classList.toggle('active', mode === 'text');
    document.getElementById('xfr-mode-file').setAttribute('aria-pressed', String(mode === 'file'));
    document.getElementById('xfr-mode-text').setAttribute('aria-pressed', String(mode === 'text'));
    document.getElementById('xfr-file-section').style.display = mode === 'file' ? 'block' : 'none';
    document.getElementById('xfr-text-section').style.display = mode === 'text' ? 'block' : 'none';

    xfr_stopTransmit();
    document.getElementById('xfr-qr-area').style.display = 'none';

    if (mode === 'file') {
        // Unified File System: populate transfer drive quick-pick
        if (typeof xfr_populateDriveFiles === 'function') xfr_populateDriveFiles();
    } else if (mode === 'text') {
        // Generate static QR immediately if there's text
        xfr_generateStaticQR();
    }
}

// --- Password visibility toggle ---
function xfr_togglePwd(inputId, btn) {
    var inp = document.getElementById(inputId);
    if (!inp) return;
    if (inp.tagName === 'TEXTAREA') {
        var masked = inp.classList.toggle('xfr-masked');
        btn.innerHTML = masked ? 'Show' : 'Hide';
        return;
    }
    if (inp.type === 'password') {
        inp.type = 'text';
        btn.innerHTML = 'Hide';
    } else {
        inp.type = 'password';
        btn.innerHTML = 'Show';
    }
}

// Make `file` the one to transmit and show it in the drop zone. Shared by
// the file picker, the Transfer Drive quick-pick and hand-offs from other
// tools. The box under the zone appears only for a large-file warning.
function _xfrShowLoadedFile(file) {
    xfr_state.originalFile = file;
    var startBtn = document.getElementById('xfr-start-btn');
    if (startBtn) startBtn.disabled = false;
    var title = document.getElementById('xfr-file-drop-title');
    if (title) title.textContent = file.name;
    var sub = document.getElementById('xfr-file-drop-sub');
    if (sub) sub.textContent = (file.size / 1024).toFixed(2) + ' KB \u00b7 click or drop to change';
    var drop = document.getElementById('xfr-file-drop');
    if (drop) drop.classList.add('has-file');
    var infoBox = document.getElementById('xfr-file-info');
    if (infoBox) {
        var warn = _xfrSizeWarning(file);
        infoBox.textContent = warn.trim();
        infoBox.style.display = warn ? 'block' : 'none';
    }
}

// --- File input handler ---
(function() {
    var fileInput = document.getElementById('xfr-file-input');
    if (fileInput) {
        fileInput.addEventListener('change', function(e) {
            var file = e.target.files[0];
            if (!file) return;
            _xfrShowLoadedFile(file);
        });
    }
    // Highlight the drop zone while a file is dragged over it
    var drop = document.getElementById('xfr-file-drop');
    if (drop) {
        var depth = 0;
        drop.addEventListener('dragenter', function() { depth++; drop.classList.add('is-dragover'); });
        drop.addEventListener('dragleave', function() { if (--depth <= 0) { depth = 0; drop.classList.remove('is-dragover'); } });
        drop.addEventListener('drop', function() { depth = 0; drop.classList.remove('is-dragover'); });
    }
})();

// ── Unified File System: Courier drive file picker ──
// When the transfer drive is mounted via The Archive, populate a quick-pick
// list so the user can select files without opening the OS dialog at all.
// .pdf added (kept in sync with the file-input `accept` attribute above).
var XFR_ALLOWED_EXT = /\.(7z|psbt|txt|json|pdf|csv)$/i;

// Soft size thresholds for the size-warning logic in the file-load handlers.
// No hard cap — the chunker is purely byte-based and any size in principle
// works — but PDFs can balloon beyond what's practical to send via animated
// QR, so we surface an honest estimate so the user can decide.
//   WARN_SIZE   ~  500 KB   ~ 2,000 chunks @ 250B  ~ 4.8 min / loop @ 7 FPS
//   HARD_WARN   ~ 2,000 KB  ~ 8,000 chunks @ 250B  ~ 19 min / loop @ 7 FPS
var XFR_WARN_SIZE      = 500 * 1024;
var XFR_HARD_WARN_SIZE = 2 * 1024 * 1024;
function _xfrSizeWarning(file) {
    if (!file) return '';
    if (file.size > XFR_HARD_WARN_SIZE) {
        var minsHard = Math.ceil((file.size / 500) / 7 / 60);
        return ' \u26A0 Very large for QR transfer (~' + minsHard +
            ' min per loop at default settings). Consider compressing first or ' +
            'using the Transfer Drive instead.';
    }
    if (file.size > XFR_WARN_SIZE) {
        var minsSoft = Math.ceil((file.size / 500) / 7 / 60);
        return ' \u26A0 Large file — ~' + minsSoft +
            ' min per loop at default 500 B / 7 FPS. Increase chunk size to speed up.';
    }
    return '';
}

async function xfr_populateDriveFiles() {
    var container = document.getElementById('xfr-drive-files');
    var listDiv = document.getElementById('xfr-drive-file-list');
    if (!container || !listDiv) return;

    var driveHandle = window.vaultTransferDriveHandle;
    if (!driveHandle) {
        container.style.display = 'none';
        return;
    }

    listDiv.innerHTML = '<div style="font-size: 0.78rem; color: var(--skb-text-dim); padding: 0.3rem 0;">Scanning...</div>';
    container.style.display = 'block';

    try {
        var files = [];
        for await (var entry of driveHandle.values()) {
            if (entry.kind !== 'file') continue;
            if (entry.name.startsWith('.')) continue;
            if (!XFR_ALLOWED_EXT.test(entry.name)) continue;
            try {
                var f = await entry.getFile();
                files.push({ name: entry.name, handle: entry, size: f.size, lastModified: f.lastModified });
            } catch (e) { /* skip unreadable */ }
        }

        files.sort(function(a, b) { return b.lastModified - a.lastModified; });

        if (files.length === 0) {
            listDiv.innerHTML = '<div style="font-size: 0.78rem; color: var(--skb-text-dim); padding: 0.3rem 0;">No files found on transfer drive.</div>';
            return;
        }

        var html = '';
        for (var i = 0; i < files.length; i++) {
            var sizeKB = (files[i].size / 1024).toFixed(1);
            html += '<button type="button" data-xfr-drive-idx="' + i + '"' +
                ' style="display: flex; justify-content: space-between; align-items: center; width: 100%; text-align: left; padding: 0.45rem 0.65rem; margin-bottom: 0.3rem;' +
                ' background: rgba(187, 134, 252, 0.06); border: 1px solid var(--skb-border); border-radius: var(--skb-radius-sm);' +
                ' color: var(--skb-text); font-family: var(--skb-mono); font-size: 0.8rem; cursor: pointer;"' +
                ' onmouseover="this.style.borderColor=\'var(--skb-primary)\';this.style.background=\'rgba(187,134,252,0.15)\'"' +
                ' onmouseout="this.style.borderColor=\'var(--skb-border)\';this.style.background=\'rgba(187,134,252,0.06)\'">' +
                '<span>' + _wrecEscape(files[i].name) + '</span>' +
                '<span style="font-size: 0.72rem; color: var(--skb-text-dim);">' + sizeKB + ' KB</span>' +
                '</button>';
        }
        listDiv.innerHTML = html;

        // Store references for click handler
        listDiv._driveFiles = files;

        // Delegate click events
        listDiv.onclick = async function(e) {
            var btn = e.target.closest('[data-xfr-drive-idx]');
            if (!btn) return;
            var idx = parseInt(btn.getAttribute('data-xfr-drive-idx'), 10);
            var entry = listDiv._driveFiles[idx];
            if (!entry) return;

            try {
                var file = await entry.handle.getFile();
                _xfrShowLoadedFile(file);

                // Visual highlight on the selected button
                var allBtns = listDiv.querySelectorAll('[data-xfr-drive-idx]');
                for (var j = 0; j < allBtns.length; j++) {
                    allBtns[j].style.borderColor = 'var(--skb-border)';
                    allBtns[j].style.background = 'rgba(187, 134, 252, 0.06)';
                    allBtns[j].style.fontWeight = 'normal';
                }
                btn.style.borderColor = 'var(--skb-primary)';
                btn.style.background = 'rgba(187, 134, 252, 0.18)';
                btn.style.fontWeight = '700';
            } catch (err) {
                showStatus('Failed to read file: ' + err.message, 'error');
            }
        };
    } catch (err) {
        listDiv.innerHTML = '<div style="font-size: 0.78rem; color: var(--skb-danger); padding: 0.3rem 0;">Error reading drive: ' + err.message + '</div>';
    }
}

// --- Text input live QR ---
(function() {
    var textInput = document.getElementById('xfr-text-input');
    if (textInput) {
        textInput.addEventListener('input', function() {
            if (xfr_state.mode === 'text') xfr_generateStaticQR();
        });
    }
})();

// --- Static QR generation (text mode) ---
function xfr_generateStaticQR() {
    var textVal = document.getElementById('xfr-text-input').value.trim();
    var qrArea = document.getElementById('xfr-qr-area');
    if (!textVal) {
        qrArea.style.display = 'none';
        return;
    }

    var QR = window.QRCode;
    if (!QR) { showStatus('QR library not available.', 'error'); return; }

    qrArea.style.display = 'block';
    var canvas = document.getElementById('xfr-qr-canvas');
    var info = document.getElementById('xfr-qr-info');

    QR.toCanvas(canvas, textVal, {
        width: 525,
        margin: 2,
        errorCorrectionLevel: 'L',
        color: { dark: '#000000', light: '#ffffff' }
    }, function(error) {
        // Too long for one code: never leave the previous text's code there.
        canvas.parentNode.style.display = error ? 'none' : 'inline-block';
        info.textContent = error
            ? 'This text is too long for one QR code (' + textVal.length + ' characters). Shorten it, or put it in a file and send the file instead.'
            : 'Static QR — ' + textVal.length + ' characters';
    });
}

// === TRANSMITTER ENGINE (File mode — animated chunked loop) ===

// Simple checksum for chunk integrity verification
function xfr_checksum(uint8Arr) {
    var sum = 0;
    for (var i = 0; i < uint8Arr.length; i++) sum += uint8Arr[i];
    return sum.toString(16);
    // Pad to 8 chars
}
function xfr_checksumPad(uint8Arr) {
    var s = xfr_checksum(uint8Arr);
    while (s.length < 8) s = '0' + s;
    return s;
}

// ArrayBuffer → Base64
function xfr_arrayToBase64(buffer) {
    var bytes = new Uint8Array(buffer);
    var binary = '';
    for (var i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary);
}

// Split file into chunks
function xfr_splitFile(file, chunkSize) {
    return new Promise(function(resolve) {
        var reader = new FileReader();
        reader.onload = function(e) {
            var uint8 = new Uint8Array(e.target.result);
            var chunks = [];
            for (var i = 0; i < uint8.length; i += chunkSize) {
                var chunk = uint8.slice(i, i + chunkSize);
                chunks.push({
                    data: xfr_arrayToBase64(chunk),
                    checksum: xfr_checksumPad(chunk)
                });
            }
            resolve(chunks);
        };
        reader.readAsArrayBuffer(file);
    });
}

// Render one QR frame for a chunk
function xfr_sendChunk(chunk, index, total) {
    var file = xfr_state.originalFile;
    var fileName = file.name;
    var lastDot = fileName.lastIndexOf('.');
    var baseName = lastDot > 0 ? fileName.substring(0, lastDot) : fileName;
    var extension = lastDot > 0 ? fileName.substring(lastDot + 1) : '';
    var mimeType = file.type || 'application/octet-stream';

    // Protocol: loop/index/total~name~ext~mime~data~checksum
    var qrData = xfr_state.currentLoop + '/' + index + '/' + total + '~' +
        encodeURIComponent(baseName) + '~' + encodeURIComponent(extension) + '~' +
        mimeType + '~' + chunk.data + '~' + chunk.checksum;

    var QR = window.QRCode;
    if (!QR) return;

    var canvas = document.getElementById('xfr-qr-canvas');
    QR.toCanvas(canvas, qrData, {
        width: 525,
        margin: 2,
        errorCorrectionLevel: 'L',
        color: { dark: '#000000', light: '#ffffff' }
    }, function(error) {
        if (error) console.error(error);
    });

    document.getElementById('xfr-qr-info').textContent =
        'Loop ' + (xfr_state.currentLoop + 1) + '  |  Chunk ' + (index + 1) + ' / ' + total;
}

// Live readout updaters for the Density + Speed range sliders. Wired to
// both oninput (during drag) and onchange (on release) so the numeric
// label always tracks the thumb. These are display-only — the actual
// slider values are read by xfr_startTransmit at Start time (by the
// unchanged xfr-chunk-size / xfr-fps element IDs), so dragging mid-idle
// just updates the label; the next transmission picks up the new values.
function xfr_updateDensityReadout(v) {
    var el = document.getElementById('xfr-chunk-size-value');
    if (el) el.textContent = v + ' bytes';
    _xfrUpdateSliderFill(document.getElementById('xfr-chunk-size'));
    xfr_applyDensityLive(v);
}

/* While transmitting, a new density re-cuts the file and starts again from
   the first piece (after a short pause, so dragging doesn't re-cut on every
   step). Receivers see the new cut and start over (the Courier
   collector in shared/qr-parser.js). */
var _xfrDensityTimer = null;
function xfr_applyDensityLive(v) {
    clearTimeout(_xfrDensityTimer);
    if (!xfr_state.isTransmitting) return;
    var size = parseInt(v, 10);
    if (!(size >= 50) || size === xfr_state.txChunkSize) return;
    _xfrDensityTimer = setTimeout(async function () {
        if (!xfr_state.isTransmitting || !xfr_state.originalFile) return;
        var chunks = await xfr_splitFile(xfr_state.originalFile, size);
        if (!xfr_state.isTransmitting) return;
        xfr_state.fileChunks = chunks;
        xfr_state.totalChunks = chunks.length;
        xfr_state.currentChunkIdx = 0;
        xfr_state.currentLoop = 0;
        xfr_state.txChunkSize = size;
        showStatus('Density changed: now ' + chunks.length + ' frames. The receiver starts over automatically.', 'info');
    }, 300);
}

function xfr_updateSpeedReadout(v) {
    var el = document.getElementById('xfr-fps-value');
    if (el) el.textContent = v + ' FPS';
    _xfrUpdateSliderFill(document.getElementById('xfr-fps'));
    // Applies to the next frame while transmitting.
    var fps = parseInt(v, 10);
    if (fps >= 1 && fps <= 30) xfr_state.txFps = fps;
}

// Orange fill from the left end of a range slider up to its thumb
function _xfrUpdateSliderFill(el) {
    if (!el) return;
    var min = parseFloat(el.min) || 0, max = parseFloat(el.max) || 100;
    el.style.setProperty('--fill', ((el.value - min) / (max - min) * 100) + '%');
}
function _xfrInitSliderFills() {
    _xfrUpdateSliderFill(document.getElementById('xfr-chunk-size'));
    _xfrUpdateSliderFill(document.getElementById('xfr-fps'));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _xfrInitSliderFills);
else _xfrInitSliderFills();

// Start the animated loop
async function xfr_startTransmit() {
    if (!xfr_state.originalFile) {
        showStatus('Select a file first.', 'error');
        return;
    }

    var chunkSize = parseInt(document.getElementById('xfr-chunk-size').value) || 500;
    var fps = parseInt(document.getElementById('xfr-fps').value) || 7;

    document.getElementById('xfr-start-btn').style.display = 'none';
    document.getElementById('xfr-stop-btn').style.display = 'block';
    document.getElementById('xfr-qr-area').style.display = 'block';
    document.getElementById('xfr-qr-canvas').parentNode.style.display = 'inline-block';   // hidden after a text that was too long

    xfr_state.fileChunks = await xfr_splitFile(xfr_state.originalFile, chunkSize);
    xfr_state.totalChunks = xfr_state.fileChunks.length;
    xfr_state.currentChunkIdx = 0;
    xfr_state.currentLoop = 0;
    xfr_state.isTransmitting = true;

    showStatus('Transmitting ' + xfr_state.totalChunks + ' chunks at ' + fps + ' FPS...', 'info');

    xfr_state.txFps = fps;
    xfr_state.txChunkSize = chunkSize;

    function runLoop() {
        if (!xfr_state.isTransmitting) return;
        // Speed is read every frame, so the slider applies at once.
        var frameDelay = 1000 / (xfr_state.txFps || fps);

        if (xfr_state.currentChunkIdx < xfr_state.totalChunks) {
            xfr_sendChunk(
                xfr_state.fileChunks[xfr_state.currentChunkIdx],
                xfr_state.currentChunkIdx,
                xfr_state.totalChunks
            );
            xfr_state.currentChunkIdx++;
            var pct = (xfr_state.currentChunkIdx / xfr_state.totalChunks) * 100;
            document.getElementById('xfr-tx-progress-bar').style.width = pct + '%';
            xfr_state.transmitTimeout = setTimeout(runLoop, frameDelay);
        } else {
            // Loop complete — restart
            xfr_state.currentLoop++;
            xfr_state.currentChunkIdx = 0;
            document.getElementById('xfr-tx-progress-bar').style.width = '0%';
            xfr_state.transmitTimeout = setTimeout(runLoop, 500); // brief pause between loops
        }
    }
    runLoop();
}

function xfr_stopTransmit() {
    xfr_state.isTransmitting = false;
    if (xfr_state.transmitTimeout) {
        clearTimeout(xfr_state.transmitTimeout);
        xfr_state.transmitTimeout = null;
    }
    document.getElementById('xfr-start-btn').style.display = 'block';
    document.getElementById('xfr-stop-btn').style.display = 'none';
    document.getElementById('xfr-tx-progress-bar').style.width = '0%';
}

// === RECEIVER ENGINE ===

function xfr_startReceive() {
    if (!window.jsQR) { showStatus('Camera library not available.', 'error'); return; }

    // Reset state
    xfr_state.receivedChunks = {};
    xfr_state.recvTotalChunks = null;
    xfr_state.recvCollector = null;
    xfr_state.recvBytes = null;
    xfr_state.recvFilename = '';
    xfr_state.recvExtension = '';
    xfr_state.recvMimeType = '';
    xfr_state.recvUr = null;
    xfr_state.recvBbqr = null;
    xfr_state.completedBlob = null;

    // Reset UI
    document.getElementById('xfr-recv-camera').style.display = 'block';
    document.getElementById('xfr-recv-start-btn').style.display = 'none';
    document.getElementById('xfr-recv-static').style.display = 'none';
    document.getElementById('xfr-recv-complete').style.display = 'none';
    document.getElementById('xfr-recv-animated').style.display = 'block';
    document.getElementById('xfr-recv-progress-bar').style.width = '0%';
    document.getElementById('xfr-recv-chunk-count').textContent = '0 / 0';
    document.getElementById('xfr-recv-filename').textContent = 'Scanning...';

    if (xfr_state.recvScanner) { xfr_state.recvScanner.stop(); xfr_state.recvScanner = null; }
    xfr_state.recvScanner = SKScanner.create('xfr-recv-reader', xfr_stopReceive);
    xfr_state.recvScanner.start({ fps: 15 }, function(text, binaryData) {
        xfr_processQR(text, binaryData);
    }).catch(function(err) {
        showStatus('Camera error: ' + err, 'error');
    });
}

function xfr_stopReceive() {
    if (xfr_state.recvScanner) { xfr_state.recvScanner.stop(); xfr_state.recvScanner = null; }
    document.getElementById('xfr-recv-camera').style.display = 'none';
    document.getElementById('xfr-recv-start-btn').style.display = 'block';
}

// Smart router: detect animated chunk vs static text
function xfr_processQR(qrData, binaryData) {
    // Route through universal QR parser (shared/qr-parser.js). The animated
    // file-chunk format ("loop/index/total~filename~ext~mime~data~checksum")
    // doesn't match SeedQR signatures, so the parser is a transparent
    // passthrough for transfer scans.
    if (window.QRParser && typeof window.QRParser.parseQRScan === 'function') {
        qrData = window.QRParser.parseQRScan(qrData, binaryData);
    }
    try {
        // Animated UR (the online Courier Tool sends long text as ur:bytes
        // in many fountain-coded frames) and animated BBQr (its relay mode):
        // collect every frame before showing anything. A single frame used
        // to be shown as if it were the whole text.
        if (/^ur:/i.test(qrData)) { xfr_receiveUrFrame(qrData); return; }
        if (/^B\$[H2Z][A-Z][0-9A-Z]{4}/.test(qrData)) { xfr_receiveBbqrFrame(qrData); return; }

        var parts = qrData.split('~');
        // Animated chunk: 6 parts with "loop/index/total" header in parts[0]
        var isAnimated = parts.length === 6 && /^\d+\/\d+\/\d+$/.test(parts[0]);

        if (isAnimated) {
            // --- ANIMATED FILE CHUNK ---
            // The shared Courier collector (shared/qr-parser.js), as Restore,
            // the PSBT Signer and Output Descriptor use: checks each piece,
            // and never joins two cuts when the sender changes density
            // mid-transfer (it starts over instead).
            var frame = window.QRParser.parseCourierFrame(qrData);
            if (!frame) return;
            if (!xfr_state.recvCollector) xfr_state.recvCollector = window.QRParser.createCourierCollector();
            var r = xfr_state.recvCollector.add(frame);
            if (r.status === 'bad-checksum' || r.status === 'wait') return;
            if (r.status === 'new-file' || xfr_state.recvTotalChunks === null) {
                if (r.status === 'new-file' && xfr_state.recvTotalChunks !== null) {
                    showStatus('The sender changed its settings, so receiving starts over.', 'info');
                }
                xfr_state.recvTotalChunks = r.total;
                xfr_state.recvFilename = frame.name;
                xfr_state.recvExtension = frame.ext;
                xfr_state.recvMimeType = frame.mime;
                document.getElementById('xfr-recv-filename').textContent = frame.name + (frame.ext ? '.' + frame.ext : '');
            }
            xfr_state.recvTotalChunks = r.total;
            document.getElementById('xfr-recv-chunk-count').textContent = r.received + ' / ' + r.total;
            document.getElementById('xfr-recv-progress-bar').style.width = ((r.received / r.total) * 100) + '%';
            if (r.done) {
                xfr_state.recvBytes = r.bytes;
                xfr_onTransferComplete();
            }
        } else {
            // --- STATIC TEXT / PASSWORD ---
            xfr_showReceivedText(qrData, 'Static data received');
        }
    } catch (e) {
        console.error('QR parse error:', e);
    }
}

// Show received text (hidden until Show), keeping its line breaks.
function xfr_showReceivedText(text, what) {
    xfr_stopReceive();
    document.getElementById('xfr-recv-animated').style.display = 'none';
    document.getElementById('xfr-recv-static').style.display = 'block';
    var box = document.getElementById('xfr-recv-text');
    box.value = text;
    box.classList.add('xfr-masked');   // hidden until Show
    box.rows = Math.max(3, Math.min(14, String(text).split('\n').length + 1));
    var btn = box.parentNode && box.parentNode.querySelector('button');
    if (btn) btn.innerHTML = 'Show';
    showStatus(what + ' \u2014 ' + text.length + ' characters.', 'success');
}

// Hand received bytes to the save-to-Transfer-Drive screen as a file.
function xfr_receiveAsFile(bytes, name, ext, mime) {
    xfr_state.recvBytes = bytes;
    xfr_state.recvFilename = name;
    xfr_state.recvExtension = ext;
    xfr_state.recvMimeType = mime;
    xfr_onTransferComplete();
}

function xfr_bytesToText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { return null; }
}

function xfr_showReceiveProgress(label, pct) {
    document.getElementById('xfr-recv-filename').textContent = label;
    document.getElementById('xfr-recv-chunk-count').textContent = pct + '%';
    document.getElementById('xfr-recv-progress-bar').style.width = pct + '%';
}

// One frame of an animated (or single) UR code.
function xfr_receiveUrFrame(text) {
    if (!window.URDecoder) { showStatus('The UR decoder isn\u2019t available.', 'error'); return; }
    if (!xfr_state.recvUr) xfr_state.recvUr = new (window.URDecoder)();
    try {
        xfr_state.recvUr.receivePart(text);
    } catch (e) {
        // A frame from a different code, or a damaged one: start over.
        xfr_state.recvUr = new (window.URDecoder)();
        return;
    }
    var dec = xfr_state.recvUr;
    xfr_showReceiveProgress('Animated QR code (UR)', Math.round(dec.getProgress() * 100));
    if (!dec.isComplete()) return;
    xfr_state.recvUr = null;
    if (!dec.isSuccess()) { showStatus('The animated QR code didn\u2019t check out. Scan it again.', 'error'); return; }
    var ur = dec.resultUR();
    var type = String(ur.type || '').toLowerCase();
    var bytes = null;
    if (type === 'bytes' || type === 'crypto-psbt' || type === 'psbt') {
        var raw = window.CBOR.decode(Buffer.from(ur.cbor));
        bytes = new Uint8Array((raw instanceof Uint8Array || Buffer.isBuffer(raw)) ? raw : ur.cbor);
    }
    if (type === 'crypto-psbt' || type === 'psbt') {
        xfr_receiveAsFile(bytes, 'received', 'psbt', 'application/octet-stream');
    } else if (type === 'bytes') {
        var t = xfr_bytesToText(bytes);
        if (t !== null) xfr_showReceivedText(t, 'Text received');
        else xfr_receiveAsFile(bytes, 'received', 'bin', 'application/octet-stream');
    } else {
        // Another kind of UR (an account, an output…): show it as one UR text.
        xfr_showReceivedText(window.UREncoder && window.UREncoder.encodeSinglePart ? window.UREncoder.encodeSinglePart(ur) : text, 'UR (' + type + ') received');
    }
}

// One frame of an animated (or single) BBQr code.
async function xfr_receiveBbqrFrame(text) {
    var total = parseInt(text.substring(4, 6), 36), n = parseInt(text.substring(6, 8), 36);
    if (!(total >= 1 && total <= 1295) || !(n >= 0 && n < total)) return;
    var st = xfr_state.recvBbqr;
    if (!st || st.total !== total || st.head !== text.substring(0, 6)) {
        st = xfr_state.recvBbqr = { total: total, head: text.substring(0, 6), parts: {} };
    }
    st.parts[n] = text;
    var have = Object.keys(st.parts).length;
    xfr_showReceiveProgress('Animated QR code (BBQr)', Math.round(have / total * 100));
    if (have < total || st.done) return;
    st.done = true;
    try {
        var frames = [];
        for (var i = 0; i < total; i++) frames.push(st.parts[i]);
        var res = await _bbqrDecode(frames.join(' '));
        xfr_state.recvBbqr = null;
        if (res.type === 'P') return xfr_receiveAsFile(res.bytes, 'received', 'psbt', 'application/octet-stream');
        if (res.type === 'T') return xfr_showReceivedText(Array.from(res.bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join(''), 'Transaction received (hex)');
        var t = (res.type === 'U' || res.type === 'J') ? xfr_bytesToText(res.bytes) : null;
        if (t !== null) return xfr_showReceivedText(t, res.type === 'J' ? 'JSON received' : 'Text received');
        xfr_receiveAsFile(res.bytes, 'received', 'bin', 'application/octet-stream');
    } catch (e) {
        xfr_state.recvBbqr = null;
        showStatus('The animated QR code didn\u2019t decode: ' + e.message, 'error');
    }
}

// File reassembly
function xfr_onTransferComplete() {
    xfr_stopReceive();

    var allBytes = xfr_state.recvBytes || new Uint8Array(0);
    xfr_state.completedBlob = new Blob([allBytes], { type: xfr_state.recvMimeType });

    var suggestedName = xfr_state.recvExtension
        ? xfr_state.recvFilename + '.' + xfr_state.recvExtension
        : xfr_state.recvFilename;

    document.getElementById('xfr-recv-file-details').textContent = suggestedName;
    document.getElementById('xfr-recv-save-name').value = suggestedName;
    document.getElementById('xfr-recv-animated').style.display = 'none';
    document.getElementById('xfr-recv-complete').style.display = 'block';

    showStatus('Transfer complete — ' + allBytes.length + ' bytes reassembled.', 'success');
}

// Save the reassembled file — strict routing to Transfer Drive only.
// The ONLY accepted write path is the File System Access API handle
// published by the Dashboard's Mount Transfer Drive button. If the
// handle is null, we refuse to save and surface a loud error. This
// eliminates the phantom-save bug: _silentDownload and browser blob
// downloads both targeted volatile locations the user couldn't find.
async function xfr_downloadReceived() {
    if (!xfr_state.completedBlob) return;
    var filename = document.getElementById('xfr-recv-save-name').value.trim() || 'received_file';

    // ── Binary payload: read the blob once as a raw byte array so the
    // save preserves byte fidelity (the prior .text() path UTF-8 mangled
    // any byte ≥ 0x80 in binary PSBTs). ──
    var payloadBytes;
    try {
        payloadBytes = new Uint8Array(await xfr_state.completedBlob.arrayBuffer());
    } catch (err) {
        showStatus('Failed to read received payload: ' + err.message, 'error');
        return;
    }

    // ── Extension auto-detect: sniff PSBT magic (0x70 0x73 0x62 0x74 0xff)
    // and force the .psbt extension so The Scribe / Archive file filters
    // will find the saved file. ──
    try {
        var isPsbt = payloadBytes.length >= 5 &&
                     payloadBytes[0] === 0x70 && payloadBytes[1] === 0x73 &&
                     payloadBytes[2] === 0x62 && payloadBytes[3] === 0x74 &&
                     payloadBytes[4] === 0xff;
        if (isPsbt && !/\.psbt$/i.test(filename)) {
            filename = filename.replace(/\.(txt|bin|dat|raw)$/i, '') + '.psbt';
        }
    } catch (_magicErr) { /* non-fatal — fall through with user-provided name */ }

    // ── Strict routing: require a mounted Transfer Drive. ──
    if (!window.vaultTransferDriveHandle) {
        showStatus(
            '<strong>&#9888; Transfer Drive Not Mounted.</strong> ' +
            'Return to the Dashboard and click <strong>Mount Transfer Drive</strong> ' +
            'before saving. Without the mount, this file has nowhere safe to go.',
            'error'
        );
        return;
    }

    try {
        var fileHandle = await window.vaultTransferDriveHandle.getFileHandle(filename, { create: true });
        var writable = await fileHandle.createWritable();
        await writable.write(payloadBytes);
        await writable.close();
        showStatus('Saved to Transfer Drive: ' + filename, 'success');

        // Auto-refresh The Archive so the file appears immediately
        if (typeof archive_refresh === 'function') {
            try { await archive_refresh(); } catch (e) { /* non-fatal */ }
        }
    } catch (err) {
        showStatus('Save to Transfer Drive failed: ' + err.message, 'error');
    }
}

// Copy static received text
function xfr_copyReceived() {
    var text = document.getElementById('xfr-recv-text').value;
    if (!text) return;
    navigator.clipboard.writeText(text).then(function() {
        showStatus('Copied to clipboard.', 'success');
    }).catch(function(err) {
        showStatus('Copy failed: ' + err, 'error');
    });
}

// Scan again (reset receiver)
function xfr_scanAgain() {
    document.getElementById('xfr-recv-static').style.display = 'none';
    document.getElementById('xfr-recv-complete').style.display = 'none';
    xfr_startReceive();
}

// Cleanup (called when leaving the tool)
function xfr_cleanup() {
    xfr_stopTransmit();
    xfr_stopReceive();
}

