// =============================================
// Receive: show one address (with QR) and check an address
// =============================================
// Both work from the descriptor alone, on this offline device. "Show" puts
// one receive address on screen by index; "Check" finds a pasted or scanned
// address among the first DESC_RECV_SEARCH receive and change addresses.
var DESC_RECV_SEARCH = 1000;
var _descRecv = { parsed: null, nodes: {}, address: '' };
var _descRecvScanner = null;

/* Parsed current descriptor plus per-chain nodes (cached until it changes). */
function _descRecvWallet() {
    var d = desc_state.currentDescriptor;
    if (!d) throw new Error('No descriptor yet. Generate one first.');
    if (!_descRecv.parsed || _descRecv.parsed.descriptor !== d.replace(/[\r\n]+/g, '').trim()) {
        var p = _wrecParseDescriptor(d);
        if (!p.ok) throw new Error(p.error || 'This descriptor couldn’t be read.');
        if (p.kind !== 'sp' && p.addressNote) throw new Error(p.addressNote);
        _descRecv.parsed = p;
        _descRecv.nodes = {};
    }
    return _descRecv.parsed;
}

function _descRecvAddressAt(p, chain, index) {
    if (!(chain in _descRecv.nodes)) _descRecv.nodes[chain] = _descChainNodes(p.keys, chain);
    var nodes = _descRecv.nodes[chain];
    if (!nodes) return null;   // e.g. a receive-only (…/0/*) descriptor has no change chain
    var pubs = nodes.map(function(n) { return n.deriveChild(index).publicKey; });
    return _wrecAddressFromPubkeys(p.kind, p.sorted, p.msM, pubs);
}

/* "bc1qcr8te4kr…" → groups of four, for character-by-character comparison. */
function _descRecvGroups(addr) {
    return (addr.match(/.{1,4}/g) || []).map(function(g) { return '<span>' + g + '</span>'; }).join(' ');
}

function desc_recvReset() {
    _descRecv = { parsed: null, nodes: {}, address: '' };
    desc_recvStopScan();
    var idx = document.getElementById('desc-recv-index');
    if (idx) idx.value = '0';
    var input = document.getElementById('desc-recv-check-input');
    if (input) input.value = '';
    var res = document.getElementById('desc-recv-result');
    if (res) { res.style.display = 'none'; res.textContent = ''; }
    _descSaveResult('', '');   // a different descriptor: the last save message no longer applies
    desc_recvShow();
}

function desc_recvStep(delta) {
    var el = document.getElementById('desc-recv-index');
    var i = parseInt(el.value, 10);
    el.value = String(Math.max(0, (isNaN(i) ? 0 : i) + delta));
    desc_recvShow();
}

function desc_recvShow() {
    var addrEl = document.getElementById('desc-recv-addr');
    var labelEl = document.getElementById('desc-recv-label');
    var canvas = document.getElementById('desc-recv-qr');
    var idxEl = document.getElementById('desc-recv-index');
    var row = document.getElementById('desc-recv-index-row');
    if (!addrEl || !idxEl) return;
    _descRecv.address = '';
    try {
        var p = _descRecvWallet();
        var addr, label;
        if (p.kind === 'sp') {
            // One static address; reusing it is fine — every payment lands at a different output.
            if (row) row.style.display = 'none';
            addr = p.firstAddress;
            label = 'Silent Payment address · the same one is used for every payment';
        } else {
            if (row) row.style.display = 'flex';
            var raw = String(idxEl.value).trim();
            var index = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
            if (!(index >= 0 && index <= 2147483647)) throw new Error('Enter an address number from 0 up.');
            addr = _descRecvAddressAt(p, 0, index);
            // Safety net: the first addresses must match the list shown above.
            var screen = _descScreenAddresses();
            if (index < screen.length && screen[index] !== addr) {
                throw new Error('This address doesn’t match address ' + index + ' in the list above. Generate the descriptor again.');
            }
            label = 'Receive #' + index + ' · path 0/' + index + ' · ' +
                (p.isMulti ? p.msM + '-of-' + p.msN + ' multisig' : 'single-sig') +
                ' · ' + p.keys.map(function(k) { return (k.fingerprint || '????????').toUpperCase(); }).join(', ');
        }
        _descRecv.address = addr;
        labelEl.textContent = label;
        addrEl.innerHTML = _descRecvGroups(addr);
        addrEl.style.color = '';
        if (canvas && window.QRCode) {
            // The bare address: every wallet and exchange can read it.
            QRCode.toCanvas(canvas, addr, { width: 220, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
        }
    } catch (e) {
        labelEl.textContent = '';
        addrEl.textContent = e.message;
        addrEl.style.color = 'var(--skb-danger)';
        if (canvas) { var c = canvas.getContext('2d'); c.clearRect(0, 0, canvas.width, canvas.height); }
    }
}

function desc_recvCopy() {
    if (!_descRecv.address) return;
    navigator.clipboard.writeText(_descRecv.address).then(function() {
        showStatus('Address copied to clipboard.', 'success');
    });
}

/* Clean a pasted / scanned address: trims, drops a bitcoin: prefix and ?params.
   Returns { address } or { error }. */
function _descRecvNormalize(raw) {
    var a = String(raw || '').trim();
    a = a.replace(/^bitcoin:/i, '').split('?')[0].trim();
    if (!a) return { error: 'Paste or scan an address first.' };
    if (/^(tb1|bcrt1|[mn2])/i.test(a) && !/^bc1/i.test(a)) {
        return { error: 'That’s a testnet address. This tool works with mainnet (bc1…, 1…, 3…) wallets.' };
    }
    if (/^sp1/i.test(a)) return { address: a.toLowerCase(), sp: true };
    var B = window.BtcMath && window.BtcMath.btcSigner;
    if (B && typeof B.Address === 'function') {
        try { B.Address(B.NETWORK).decode(a); }
        catch (e) { return { error: 'That isn’t a valid Bitcoin address: a character is wrong or missing. Copy or scan it again.' }; }
    }
    // Bech32 is case-insensitive; base58 isn't.
    return { address: /^bc1/i.test(a) ? a.toLowerCase() : a };
}

function _descRecvResult(kind, html) {
    var res = document.getElementById('desc-recv-result');
    if (!res) return;
    res.className = 'desc-recv-result' + (kind ? ' is-' + kind : '');
    res.innerHTML = html;
    res.style.display = 'block';
}

async function desc_recvCheck() {
    var input = document.getElementById('desc-recv-check-input');
    var n = _descRecvNormalize(input ? input.value : '');
    if (n.error) { _descRecvResult('bad', n.error); return; }
    var p;
    try { p = _descRecvWallet(); } catch (e) { _descRecvResult('bad', e.message); return; }

    if (p.kind === 'sp' || n.sp) {
        if (p.kind === 'sp' && n.address === p.firstAddress) _descRecvResult('ok', '&#10004; This is this wallet&rsquo;s Silent Payment address.');
        else _descRecvResult('bad', '&#10008; Not this wallet&rsquo;s address. Don&rsquo;t use it.');
        return;
    }

    var btn = document.getElementById('desc-recv-check-btn');
    if (btn) btn.disabled = true;
    _descRecvResult('busy', 'Checking the first ' + DESC_RECV_SEARCH.toLocaleString('en-US') + ' receive and change addresses…');
    try {
        for (var i = 0; i < DESC_RECV_SEARCH; i++) {
            for (var chain = 0; chain <= 1; chain++) {
                var a = _descRecvAddressAt(p, chain, i);
                if (a && a === n.address) {
                    _descRecvResult('ok', '&#10004; This wallet&rsquo;s <strong>' + (chain === 0 ? 'receive' : 'change') + ' address #' + i + '</strong> (path ' + chain + '/' + i + '). ' +
                        (chain === 0 ? 'Safe to give out.' : 'It belongs to you, but change addresses are normally used by your wallet, not given out.'));
                    if (chain === 0) {
                        document.getElementById('desc-recv-index').value = String(i);
                        desc_recvShow();
                    }
                    return;
                }
            }
            if (i % 100 === 99) {
                _descRecvResult('busy', 'Checking the first ' + DESC_RECV_SEARCH.toLocaleString('en-US') + ' receive and change addresses… ' + Math.round((i + 1) / DESC_RECV_SEARCH * 100) + '%');
                await new Promise(function(r) { setTimeout(r, 0); });
            }
        }
        _descRecvResult('bad', '&#10008; <strong>Not found</strong> in this wallet&rsquo;s first ' + DESC_RECV_SEARCH.toLocaleString('en-US') +
            ' receive or change addresses. Don&rsquo;t send to it until you know where it came from &mdash; it may belong to a different wallet, or be an address swapped in by malware.');
    } catch (e) {
        _descRecvResult('bad', 'Check failed: ' + e.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function desc_recvScan() {
    if (!window.jsQR) { showStatus('QR scanner not available.', 'error'); return; }
    var area = document.getElementById('desc-recv-qr-area');
    desc_recvStopScan();
    area.style.display = 'block';
    try {
        _descRecvScanner = SKScanner.create('desc-recv-qr-reader', desc_recvStopScan);
        await _descRecvScanner.start({ fps: 10 }, function(text, binaryData) {
            desc_recvStopScan();
            var parsed = window.QRParser ? window.QRParser.parseQRScan(text, binaryData) : text;
            document.getElementById('desc-recv-check-input').value = String(parsed || '').trim();
            desc_recvCheck();
        });
    } catch (err) {
        showStatus('Camera failed: ' + err.message, 'error');
        area.style.display = 'none';
    }
}

function desc_recvStopScan() {
    if (_descRecvScanner) { _descRecvScanner.stop(); _descRecvScanner = null; }
    var area = document.getElementById('desc-recv-qr-area');
    if (area) area.style.display = 'none';
}

function desc_toggleQR() {
    var wrap = document.getElementById('desc-qr-wrap');
    var btn = document.getElementById('desc-qr-toggle-btn');
    if (!desc_state.currentDescriptor) return;

    var canvas = document.getElementById('desc-qr-canvas');
    if (wrap.style.display !== 'none') {
        wrap.style.display = 'none';
        btn.textContent = 'Show QR';
        skqr_stop(canvas);
    } else {
        // Shown first, so a descriptor too big for one QR code can start
        // playing animated (a hidden canvas stops the animation).
        wrap.style.display = 'block';
        btn.textContent = 'Hide QR';
        desc_renderQR();
    }
}

var _descQRFormat = 'plain';

/** Descriptor or "For Specter" (Specter Desktop's wallet import format). */
function desc_setQRFormat(fmt) {
    _descQRFormat = fmt === 'specter' ? 'specter' : 'plain';
    ['plain', 'specter'].forEach(function (f) {
        var b = document.getElementById('desc-qr-fmt-' + f);
        if (b) b.setAttribute('aria-checked', f === _descQRFormat ? 'true' : 'false');
    });
    var opts = document.getElementById('desc-specter-opts');
    if (opts) opts.hidden = _descQRFormat !== 'specter';
    var nameEl = document.getElementById('desc-specter-name');
    if (_descQRFormat === 'specter' && nameEl && !nameEl.value) nameEl.value = _descSpecterDefaultName();
    desc_renderQR();
}

/* The saved wallet's name when this descriptor is one, else a plain default. */
function _descSpecterDefaultName() {
    try {
        var body = _savedWalletBody(desc_state.currentDescriptor);
        for (var i = 0; i < (_savedWallets || []).length; i++) {
            if (_savedWalletBody(_savedWallets[i].descriptor) === body) return _savedWallets[i].name;
        }
    } catch (_) {}
    return 'SafeKeep wallet';
}

/**
 * Specter Desktop's wallet import: {"label", "descriptor"}. Specter accepts
 * only keys ending /0/* (it adds the change branch itself), so SafeKeep's
 * /<0;1>/* becomes /0/* and the checksum is worked out again. Returns
 * { json } or { error } (silent payments, keys without the wildcard).
 */
function _descSpecterPayload(descriptor, label) {
    var body = String(descriptor || '').split('#')[0].trim();
    if (!body) return { error: 'No descriptor yet.' };
    if (/^sp\(/i.test(body)) return { error: 'Specter can\u2019t import a Silent Payments descriptor.' };
    body = body.split('/<0;1>/*').join('/0/*');
    var keys = body.match(/\][xtyzuv]pub[1-9A-HJ-NP-Za-km-z]+[^,)]*/g) || [];
    for (var i = 0; i < keys.length; i++) {
        if (!/\/0\/\*$/.test(keys[i])) return { error: 'Specter imports only wallets whose keys end in /0/* (receive addresses).' };
    }
    var d = body + '#' + desc_checksum(body);
    return { json: JSON.stringify({ label: String(label || '').trim() || 'SafeKeep wallet', descriptor: d }) };
}

async function desc_renderQR() {
    var canvas = document.getElementById('desc-qr-canvas');
    if (!canvas || !window.QRCode || !desc_state.currentDescriptor) return;
    var msg = document.getElementById('desc-specter-msg');
    if (msg) { msg.hidden = true; msg.textContent = ''; }
    var qrOpts = { width: 400, errorCorrectionLevel: 'L', color: { dark: '#000000', light: '#ffffff' } };
    if (_descQRFormat !== 'specter') {
        // A dense multisig descriptor gets the option to play animated.
        skqr_render(canvas, desc_state.currentDescriptor, qrOpts);
        return;
    }
    skqr_stop(canvas);
    var bar = document.getElementById(canvas.id + '-skqr-bar');
    if (bar) bar.style.display = 'none';
    var nameEl = document.getElementById('desc-specter-name');
    var p = _descSpecterPayload(desc_state.currentDescriptor, nameEl ? nameEl.value : '');
    var ctx = canvas.getContext('2d');
    if (p.error) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (msg) { msg.textContent = p.error; msg.hidden = false; }
        return;
    }
    // Specter's import scanner reads one QR code only (not animated).
    try {
        await window.QRCode.toCanvas(canvas, p.json, qrOpts);
        _skqrStripSize(canvas);
    } catch (e) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (msg) { msg.textContent = 'This wallet is too big for one QR code, and Specter\u2019s wallet import doesn\u2019t read animated ones. Use Copy and paste it into Specter instead.'; msg.hidden = false; }
    }
}

// =============================================
// Print PDF — The Script
// =============================================
async function desc_printPDF() {
    if (!desc_state.currentDescriptor) { showStatus('No descriptor to print. Generate one first.', 'error'); return; }

    var printArea = document.getElementById('desc-print-area');
    if (!printArea) return;

    var imported = desc_state.imported;   // descriptor from another wallet: no seed of ours behind it
    var isMulti = imported ? imported.isMulti : desc_state.mode === 'multi';

    // Date
    var dateEl = document.getElementById('desc-print-date');
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    // Seed row + Passphrase row: show for single-sig, hide for multi-sig
    var seedRow = document.getElementById('desc-print-seed-row');
    var ppBlock = document.getElementById('desc-print-passphrase-block');

    if (isMulti || imported) {
        // Multi-sig or imported: hide seed/fingerprint and passphrase rows
        if (seedRow) seedRow.style.display = 'none';
        if (ppBlock) ppBlock.style.display = 'none';
    } else {
        // Single-sig: populate seed info
        if (seedRow) seedRow.style.display = 'flex';

        var checksumEl = document.getElementById('desc-print-checksum');
        var seed = desc_state.loadedSeed || window.SeedSession?.get()?.mnemonic || '';
        var words = seed.trim().split(/\s+/);
        if (checksumEl) checksumEl.textContent = words.length > 0 ? words[words.length - 1].toUpperCase() : '---';

        var fpEl = document.getElementById('desc-print-fingerprint');
        var baseFP = window.SeedSession?.get()?.fingerprint || window.SafeKeepOS?.getFingerprint() || '--------';
        if (fpEl) fpEl.textContent = baseFP.toUpperCase();

        // Passphrase
        var ppText = document.getElementById('desc-print-passphrase');
        var ppFpEl = document.getElementById('desc-print-pp-fingerprint');
        var passphrase = document.getElementById('desc-passphrase')?.value || ''; // exact — never trim a BIP-39 passphrase

        if (passphrase && ppBlock) {
            ppBlock.style.display = 'block';
            ppText.textContent = passphrase;
            try {
                var bip39 = window.BtcMath?.bip39;
                var HDKey = window.BtcMath?.HDKey;
                if (bip39 && HDKey && seed) {
                    var seedBytes = await bip39.mnemonicToSeed(seed, passphrase);
                    var rootNode = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
                    ppFpEl.textContent = rootNode.fingerprint.toString(16).padStart(8, '0').toUpperCase();
                }
            } catch (_) {}
        } else if (ppBlock) {
            ppBlock.style.display = 'none';
        }
    }

    // Descriptor string
    var descEl = document.getElementById('desc-print-descriptor');
    if (descEl) descEl.textContent = desc_state.currentDescriptor;

    // QR of descriptor — larger for multi-sig (more vertical space)
    var qrSize = isMulti ? 400 : 300;
    var printCanvas = document.getElementById('desc-print-qr-canvas');
    if (printCanvas && window.QRCode) {
        try {
            await QRCode.toCanvas(printCanvas, desc_state.currentDescriptor, {
                width: qrSize, errorCorrectionLevel: 'L',
                color: { dark: '#000000', light: '#ffffff' }
            });
        } catch (_) {}
    }

    // Addresses — copy from live output
    var addrSource = document.getElementById('desc-address-list');
    var addrTarget = document.getElementById('desc-print-addresses');
    if (addrTarget && addrSource) addrTarget.innerHTML = addrSource.innerHTML;

    // Show print area, add print class, gate through interstitial, then print.
    // Transfer Drive reminder is skipped if the drive is already mounted.
    printArea.style.display = 'block';
    document.body.classList.add('printing-descriptor');

    function _doDescPrint() {
        window.print();
        // Defer cleanup so Chromium's print compositor captures the CSS
        // state with printing-descriptor still on <body>. Without this
        // delay, the class is removed while the preview is compositing
        // and other tool states leak into the PDF.
        setTimeout(function() {
            document.body.classList.remove('printing-descriptor');
            printArea.style.display = 'none';
        }, 500);
    }

    setTimeout(function() {
        if (window.vaultTransferDriveHandle) {
            _doDescPrint();
        } else {
            _skbPrintInterstitial(_doDescPrint);
        }
    }, 100);
}

// =============================================
// Auto-fill from SeedSession on navigation
// =============================================
/* Both passphrase boxes follow the wallet in use: filled in (or emptied)
   whenever the seed or the session's passphrase has changed since the last
   visit. What the user typed here stays until then. */
var _descPpFor = null;
function _descSyncPassphrase(seed) {
    var pp = window.SeedSession?.getPassphrase?.() || window.SafeKeepOS?.getPassphrase?.() || '';
    var now = (seed || '') + '\u0000' + pp;
    if (_descPpFor === now) return;
    _descPpFor = now;
    ['desc-passphrase', 'desc-ms-passphrase'].forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        el.value = pp;
        // Confirmed when it was set, so no second typing here.
        if (pp) _ppFromLibrary[id] = pp; else delete _ppFromLibrary[id];
        desc_onPassphraseInput(id);
    });
}

function desc_autoFillMasterSeed() {
    var seed = window.SeedSession?.get()?.mnemonic;
    _descSyncPassphrase(seed);
    document.getElementById('desc-output').style.display = 'none';

    // Single-sig: populate seed grid
    if (seed) {
        desc_showSeedGrid(seed, 'Loaded from session');
    } else {
        desc_state.loadedSeed = null;
        document.getElementById('desc-seed-display').style.display = 'none';
        document.getElementById('desc-seed-input-area').style.display = 'none';
        document.getElementById('desc-seed-empty').style.display = 'block';
        document.getElementById('desc-seed-source').textContent = '';
    }

    // Multi-sig: refresh Key 1 status
    desc_updateLocalKeyStatus();
}

