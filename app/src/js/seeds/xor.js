// ---- Tool 2: Seed XOR (xor_*) ----
// SHARE_TOOLS_DESIGN.md, Part 2. Step 1 (choose the number of shares) is
// #xor-setup; making the shares hands them to the shared guided flow
// (window.ShareFlow, shared/share-flow-ui.js), which shows each share,
// checks the user's copy word by word and finally calls _xorVerifyTyped to
// rebuild the seed from what was typed. Recovering a seed from shares is on
// the welcome screen (I already have a backup → Seed XOR shares, xrr_*), not in this tool.

let xor_state = {
    shares: 3,
    loadedSeed: null,       // the vault seed being split
    generatedShares: [],    // the share mnemonics, once made
    targetBip32FP: '',      // BIP-32 root fingerprint of loadedSeed, shown on
                            // every share and printed page; matches the
                            // dashboard's fingerprint.
    locked: false           // true from making the shares until every share
                            // is checked (the "leave anyway" warning)
};
var _xorHasWork = false;    // the tool holds shares; keep them across visits
var _xorFlow = null;        // the mounted guided flow
var _xorChecker = null;     // the mounted "check shares I already have" screen

// --- Step 1: number of shares ---
function xor_setShares(num) {
    xor_state.shares = num;
    [2, 3, 4].forEach(n => {
        const el = document.getElementById('xor-shares-' + n);
        if (!el) return;
        el.style.background = n === num ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
        el.style.color = n === num ? 'black' : '';
        el.style.fontWeight = n === num ? '600' : '';
    });
    const note = document.getElementById('xor-shares-note');
    if (note) note.textContent = 'All ' + num + ' shares are needed to recover your seed. Losing any one share loses the seed, so keep each in a different safe place.';
}

// --- The seed being split (the vault seed) ---
function xor_showSeedGrid(mnemonic, source) {
    xor_state.loadedSeed = mnemonic;
    const grid = document.getElementById('xor-seed-grid');
    grid.innerHTML = '';
    mnemonic.trim().split(/\s+/).forEach((word, i) => {
        const cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        const num = document.createElement('span');
        num.className = 'bip85-out-num';
        num.textContent = (i + 1) + '.';
        const w = document.createElement('div');
        w.className = 'bip85-out-word';
        w.textContent = word;
        cell.append(num, w);
        grid.appendChild(cell);
    });
    document.getElementById('xor-seed-display').style.display = 'block';
    document.getElementById('xor-seed-empty').style.display = 'none';
    const srcEl = document.getElementById('xor-seed-source');
    if (srcEl) srcEl.textContent = source || '';
    if (typeof seedAccordionRefreshSummaryFromMnemonic === 'function') {
        seedAccordionRefreshSummaryFromMnemonic('xor-seed-accordion', mnemonic);
    }
}

function xor_autoFillMasterSeed() {
    // Shares already made: keep them (and the flow) across visits.
    if (_xorHasWork) return;
    // Typed-in shares from "Check shares" are not kept across visits.
    xor_closeChecker();
    const seed = window.SeedSession?.get()?.mnemonic;
    if (seed) {
        xor_showSeedGrid(seed, 'Loaded from session');
    } else {
        xor_state.loadedSeed = null;
        document.getElementById('xor-seed-display').style.display = 'none';
        document.getElementById('xor-seed-empty').style.display = 'block';
        document.getElementById('xor-seed-source').textContent = '';
    }
}

// --- BIP-32 root fingerprint of a mnemonic (no BIP-39 passphrase) ---
async function _xorFingerprint(mnemonic) {
    const bip39 = window.BtcMath.bip39, HDKey = window.BtcMath.HDKey;
    const seedBytes = await bip39.mnemonicToSeed(mnemonic, '');
    try {
        const root = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
        return root.fingerprint.toString(16).padStart(8, '0').toLowerCase();
    } finally {
        if (seedBytes instanceof Uint8Array) seedBytes.fill(0);
    }
}

// --- Split: N-1 random shares, the last is the seed XOR all of them ---
function _xorSplitEntropy(entropy, count) {
    const shares = [];
    const last = new Uint8Array(entropy);
    for (let i = 0; i < count - 1; i++) {
        const r = new Uint8Array(entropy.length);
        window.crypto.getRandomValues(r);
        for (let j = 0; j < last.length; j++) last[j] ^= r[j];
        shares.push(r);
    }
    shares.push(last);
    return shares;
}

// --- Combine share mnemonics into the seed mnemonic they XOR to ---
// Throws on an invalid share (BIP-39 checksum) or shares of different
// lengths, and, unless `exact` is set, on a share entered twice or an
// all-zero result. `exact` is for comparing with a known seed, where
// equality is the stronger test (and the all-zero "abandon … art" test
// seed must still split).
function _xorCombine(shareMnemonics, exact) {
    const bip39 = window.BtcMath.bip39, wordlist = window.BtcMath.wordlist;
    const entropies = shareMnemonics.map((m, i) => {
        if (!bip39.validateMnemonic(m, wordlist)) throw new Error('Share ' + (i + 1) + ' is not a valid BIP-39 phrase (its checksum word does not match).');
        return bip39.mnemonicToEntropy(m, wordlist);
    });
    if (entropies.some(e => e.length !== entropies[0].length)) throw new Error('The shares have different lengths.');
    const combined = new Uint8Array(entropies[0].length);
    entropies.forEach(e => { for (let j = 0; j < combined.length; j++) combined[j] ^= e[j]; });
    if (!exact) _xorCheckShares(entropies, combined);
    return bip39.entropyToMnemonic(combined, wordlist);
}

async function xor_handleSplit() {
    try {
        const bip39 = window.BtcMath?.bip39;
        const wordlist = window.BtcMath?.wordlist;
        if (!bip39 || !wordlist || !window.BtcMath?.HDKey) throw new Error('BIP-39 library not available.');
        if (!xor_state.loadedSeed) throw new Error('No seed loaded. Return to the Dashboard and load a seed first.');
        if (!window.ShareFlow) throw new Error('The share screens did not load.');

        xor_state.targetBip32FP = await _xorFingerprint(xor_state.loadedSeed);
        const entropy = bip39.mnemonicToEntropy(xor_state.loadedSeed, wordlist);
        const shares = _xorSplitEntropy(entropy, xor_state.shares).map(e => bip39.entropyToMnemonic(e, wordlist));
        // Belt and braces: the shares must rebuild the seed before anyone
        // is asked to write them down.
        if (_xorCombine(shares, true) !== xor_state.loadedSeed) throw new Error('The shares did not rebuild the seed. Nothing was shown; try again.');
        xor_state.generatedShares = shares;

        _xorHasWork = true;
        _shardLockEngage();
        _xorStartFlow();
    } catch (e) {
        showStatus('Could not make the shares: ' + e.message, 'error');
    }
}

// --- Steps 2-4: the shared guided flow ---
function _xorStartFlow() {
    const n = xor_state.generatedShares.length;
    const all = n === 2 ? 'both' : 'all ' + n;
    document.getElementById('xor-setup').style.display = 'none';
    const host = document.getElementById('xor-flow');
    if (_xorFlow) { _xorFlow.destroy(); _xorFlow = null; }
    _xorFlow = window.ShareFlow.mount(host, {
        idPrefix: 'xorf',
        shares: xor_state.generatedShares,
        wordlist: window.ShareFlow.wordlists.bip39,
        shareName: 'XOR share',
        schemeLine: 'All ' + n + ' shares are needed to recover your seed. On each paper, note which share it is and the fingerprint.',
        fingerprint: xor_state.targetBip32FP,
        print: (i) => xor_printShare(i),
        usbPrint: (i) => xor_printShareUsb(i),
        drawQR: (canvas, i) => window.QRCode.toCanvas(canvas, xor_state.generatedShares[i], { width: 260, margin: 2, color: { dark: '#000000', light: '#ffffff' } }),
        scan: _xorScanShare,
        verifyAll: _xorVerifyTyped,
        doneLines: [
            'Keep each share in a different safe place. Anyone who gets ' + all + ' can rebuild your seed.',
            (n === 2 ? 'Both shares are needed to recover it. Losing either one' : 'All ' + n + ' shares are needed to recover it. Losing any one') + ' loses the seed.',
            'Each share is labelled with your seed’s fingerprint, ' + xor_state.targetBip32FP + ', if you printed it. Write the fingerprint on handwritten shares too.',
            'To recover: on the welcome screen, choose I already have a backup → Seed XOR shares and enter ' + all + ' shares.',
        ],
        onFinish: () => { xor_clearAll(); showState('state-dashboard'); },
        onCancel: xor_cancel,
    });
}

// The typed shares must XOR back to the exact seed that was split.
async function _xorVerifyTyped(typedShares) {
    let combined;
    try {
        combined = _xorCombine(typedShares, true);
    } catch (e) {
        return { ok: false, message: e.message };
    }
    if (combined !== xor_state.loadedSeed) {
        return { ok: false, message: 'The shares you typed rebuild a different seed. Check every share against your paper and start again.' };
    }
    const fp = await _xorFingerprint(combined);
    if (fp !== xor_state.targetBip32FP) {
        return { ok: false, message: 'The rebuilt seed has fingerprint ' + fp + ', not ' + xor_state.targetBip32FP + '.' };
    }
    _shardLockRelease();
    return { ok: true };
}

// Scan a share's QR code (plain words or Compact SeedQR) for the check step.
function _xorScanShare(reader, onWords, onError) {
    let scanner = null, stopped = false;
    try {
        scanner = SKScanner.create(reader.id, function() { xor_stopScanning(); xrr_stopAllQR(); });
        scanner.start({ fps: 10 }, function(text, binaryData) {
            const words = (typeof sqr_wordsFromScan === 'function') ? sqr_wordsFromScan(text, binaryData) : null;
            onWords(words || null);
        }).catch(function(err) { if (!stopped) onError(err); });
    } catch (err) {
        onError(err);
    }
    return function() { stopped = true; if (scanner) { try { scanner.stop(); } catch (_) {} } };
}

// Cancel in the flow: warn first if shares aren't all checked.
function xor_cancel() {
    if (isShardLocked() && _shardSoftIntercept({ kind: 'cancel' })) return;
    _shardLockRelease();
    xor_clearAll();
    showState('state-dashboard');
}

// Camera off when leaving the tool (showState).
function xor_stopScanning() {
    if (_xorFlow) { try { _xorFlow.stopScanning(); } catch (_) {} }
    if (_xorChecker) { try { _xorChecker.stopScanning(); } catch (_) {} }
}

// --- Check shares I already have ---
// Shares made earlier (here or on a Coldcard) are typed in or scanned and
// combined; the result is compared with the vault seed. The combined
// seed's words are never shown and nothing is loaded. Shares for a
// different wallet belong in a Temporary session (Restore via Seed XOR).
function xor_openChecker() {
    if (!xor_state.loadedSeed) { showStatus('No seed loaded. Return to the Dashboard and load a seed first.', 'error'); return; }
    if (!window.ShareFlow) { showStatus('The share screens did not load.', 'error'); return; }
    xor_closeChecker();
    document.getElementById('xor-setup').style.display = 'none';
    _xorChecker = window.ShareFlow.check(document.getElementById('xor-flow'), {
        idPrefix: 'xorc',
        wordlist: window.ShareFlow.wordlists.bip39,
        // Shares of either length can be checked (and their words shown);
        // the vault seed's length is the default.
        wordCount: xor_state.loadedSeed.trim().split(/\s+/).length,
        wordCounts: [12, 24],
        wordCountLabel: function(n) { return n + ' words'; },
        shareName: 'XOR share',
        counts: [2, 3, 4],
        count: xor_state.shares,
        intro: 'Type in each share from your paper, or scan its QR code. SafeKeep tells you whether they rebuild your vault seed, and can show the rebuilt seed\u2019s words if you ask. Nothing is loaded or saved.',
        scan: _xorScanShare,
        check: _xorCheckExisting,
        onBack: xor_closeChecker,
    });
}

function xor_closeChecker() {
    if (_xorChecker) { try { _xorChecker.destroy(); } catch (_) {} _xorChecker = null; }
    const setup = document.getElementById('xor-setup');
    if (setup && !_xorFlow) setup.style.display = '';
}

async function _xorCheckExisting(typedShares) {
    const n = typedShares.length;
    let combined;
    try {
        combined = _xorCombine(typedShares, true);
    } catch (e) {
        return { ok: false, message: e.message };
    }
    var fp = await _xorFingerprint(combined);
    if (combined === xor_state.loadedSeed) {
        return { ok: true, message: 'These ' + n + ' shares rebuild your vault seed (fingerprint ' + fp + '). Your XOR backup is good.',
                 words: combined, wordsLabel: 'These are your vault seed\u2019s words (fingerprint ' + fp + ').' };
    }
    // Not the vault seed: a share entered twice or an all-zero result says
    // more than "a different seed".
    try { _xorCombine(typedShares); } catch (e) { return { ok: false, message: e.message }; }
    return { ok: false, message: 'These shares rebuild a different seed (fingerprint ' + fp + '), not your vault seed (fingerprint ' + await _xorFingerprint(xor_state.loadedSeed) + '). Check every word of every share against your paper, and that you have all of them: one wrong word or a missing share changes the result.',
             words: combined, wordsLabel: 'This is NOT your vault seed. It is the seed these shares rebuild (fingerprint ' + fp + '). If you expected your own seed, a share is wrong or missing.' };
}

// --- Share sanity checks (also used by Restore via Seed XOR, xrr_combine) ---
// XOR of ANY set of valid shares is itself a valid seed, so checksums can't
// catch a share entered twice (the pair cancels out) or a set that XORs to
// all zeros ("abandon abandon ... art"). Reject both before showing a result.
function _xorCheckShares(entropies, combined) {
    for (var a = 0; a < entropies.length; a++) {
        for (var b = a + 1; b < entropies.length; b++) {
            var same = entropies[a].length === entropies[b].length;
            for (var i = 0; same && i < entropies[a].length; i++) same = entropies[a][i] === entropies[b][i];
            if (same) throw new Error('Share ' + (a + 1) + ' and Share ' + (b + 1) + ' are identical — one share was probably entered twice.');
        }
    }
    var zero = true;
    for (var j = 0; zero && j < combined.length; j++) zero = combined[j] === 0;
    if (zero) throw new Error('These shares cancel out to an all-zero seed, which is never a real wallet. Check that every share is entered correctly.');
}

/**
 * Print a single XOR share with loud warning labels + the Target Master
 * Fingerprint stamped on the page. Uses a fresh window so the full
 * template is self-contained — no external fonts, no chrome.
 *
 * IMPORTANT: any copy of the share that leaves the screen MUST carry
 * both the "ALL N REQUIRED" warning and the BIP-32 master fingerprint.
 * Without the fingerprint stamp, the user has no way to tell which
 * master a loose shard belongs to. The stamp uses the BIP-32 root
 * fingerprint specifically (not SHA-256) so it is comparable against
 * every other wallet/signer the user might consult.
 */
/* One XOR share, for a USB printer (usbp_*). */
function xor_printShareUsb(index) {
    var mnemonic = xor_state.generatedShares[index];
    if (!mnemonic) return;
    var n = xor_state.generatedShares.length, fp = xor_state.targetBip32FP || '--------';
    var words = mnemonic.split(' ');
    usbp_open({
        name: 'XOR share ' + (index + 1) + ' of ' + n,
        holds: 'one of your seed shares',
        build: function () {
            var S = window.UsbSheet.createSheet({ title: 'SafeKeep XOR Share Backup', subtitle: 'Share ' + (index + 1) + ' of ' + n + ' - Seed XOR (BIP-39)',
                                                   footer: 'SafeKeep XOR Share Backup  -  ' + new Date().toLocaleString() });
            S.section('', function () {
                S.text('ALL ' + n + ' SHARES REQUIRED FOR RECOVERY', { pt: 11, bold: true, center: true });
                S.text('NO THRESHOLD RECOVERY - LOSING ANY ONE SHARE MEANS PERMANENT LOSS OF THE SEED', { pt: 7.5, bold: true, center: true });
            });
            S.section('Target master fingerprint', function () {
                S.text(fp.toUpperCase(), { pt: 13, bold: true });
                S.text('BIP-32 root fingerprint of the master mnemonic - confirm every share carries this same value before attempting recovery.', { pt: 7.5 });
            });
            S.section('Share ' + (index + 1) + ' seed words', function () { S.words(words); });
            S.qr(mnemonic, { size: 45, caption: 'Share ' + (index + 1) + ' of ' + n + ' QR payload' });
            S.section('Recovery', function () {
                S.text('This paper is only one piece of the puzzle. Store each share in a separate, secure location. To recover the seed, ALL ' + n + ' shares must be combined via BIP-39 XOR - there is NO threshold recovery.', { pt: 7.5 });
            });
            return S.build();
        }
    });
}

async function xor_printShare(index) {
    var mnemonic = xor_state.generatedShares[index];
    if (!mnemonic) return;
    var n = xor_state.generatedShares.length;
    // The BIP-32 root fingerprint (matches the dashboard and every
    // external wallet's master-fingerprint readout).
    var targetFP = xor_state.targetBip32FP || '--------';
    var words = mnemonic.split(' ');

    var rowsHtml = '';
    for (var i = 0; i < words.length; i++) {
        rowsHtml += '<div class="w"><span class="n">' + (i + 1) + '</span><span class="v">' + words[i] + '</span></div>';
    }

    // Generate a QR of this share's plaintext seed words (space-separated) in
    // THIS window (where window.QRCode lives), then embed it into the popup as
    // a data-URL <img> — the popup is a separate document with no QR library.
    var qrDataUrl = '';
    try {
        if (window.QRCode && window.QRCode.toCanvas) {
            var _qc = document.createElement('canvas');
            await window.QRCode.toCanvas(_qc, mnemonic, {
                width: 320, margin: 2, errorCorrectionLevel: 'M',
                color: { dark: '#000000', light: '#ffffff' }
            });
            qrDataUrl = _qc.toDataURL('image/png');
        }
    } catch (e) { qrDataUrl = ''; }
    var dateStr = new Date().toLocaleString();
    var qrBlockHtml = qrDataUrl
        ? '<div class="qrframe"><img class="qrimg" src="' + qrDataUrl + '" alt="Share QR">' +
          '<div class="qrcap">Share ' + (index + 1) + ' of ' + n + ' QR Payload</div></div>'
        : '';

    var html =
        '<!doctype html><html><head><meta charset="utf-8"><title>SafeKeep XOR Share ' + (index + 1) + ' of ' + n + '</title>' +
        '<style>' +
        '  * { box-sizing: border-box; }' +
        '  html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }' +
        '  .page { padding: 0.5in 0.6in; max-width: 7.5in; margin: 0 auto; font-size: 10.5pt; }' +
        /* Loud-but-clean high-contrast warning (retained, restyled) */
        '  .warn { border: 2px solid #000; background: #fff; color: #000; text-align: center; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; padding: 8px 10px; font-size: 11pt; line-height: 1.4; }' +
        '  .warn .sub { font-size: 8pt; font-weight: 700; margin-top: 4px; letter-spacing: 0.04em; }' +
        '  .head { text-align: center; margin: 0.5rem 0 0.4rem; }' +
        '  .head h2 { font-size: 15pt; margin: 0 0 0.1rem; letter-spacing: 0.02em; }' +
        '  .head .sub-hdr { font-size: 9pt; text-transform: uppercase; letter-spacing: 0.08em; color: #444; }' +
        /* Bounded boxes — identical styling to Armory/BIP-85/Descriptor */
        '  .box { border: 1px solid #ccc; background: #f8f9fa; border-radius: 4px; padding: 0.4rem 0.6rem; margin: 0 0 0.4rem; page-break-inside: avoid; break-inside: avoid; }' +
        '  .box-label { font-size: 8.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #444; margin-bottom: 0.3rem; padding-bottom: 0.18rem; border-bottom: 1px solid #ddd; }' +
        '  .note { font-size: 7.5pt; color: #666; margin-top: 0.3rem; }' +
        '  .fp { font-family: "Courier New", Courier, monospace; font-size: 13pt; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }' +
        '  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.22rem 0.9rem; font-family: "Courier New", Courier, monospace; }' +
        '  .w { font-size: 10pt; white-space: nowrap; }' +
        '  .n { display: inline-block; width: 1.7em; text-align: right; margin-right: 0.4em; font-size: 8.5pt; color: #888; }' +
        '  .v { font-weight: 700; color: #000; }' +
        /* QR framing — 1.8in, 2px border, quiet zone, bold caption */
        '  .qrframe { text-align: center; margin: 0.35rem auto 0.45rem; padding: 0.16in; border: 2px solid #000; border-radius: 4px; background: #fff; width: -moz-fit-content; width: fit-content; page-break-inside: avoid; break-inside: avoid; }' +
        '  .qrimg { width: 1.8in; height: 1.8in; display: block; margin: 0 auto; }' +
        '  .qrcap { font-size: 10pt; font-weight: 700; margin-top: 0.25rem; text-transform: uppercase; letter-spacing: 0.05em; }' +
        '  .ftr { margin-top: 0.5rem; padding-top: 0.3rem; border-top: 1px solid #ccc; display: flex; justify-content: space-between; font-size: 7.5pt; color: #555; font-family: "Courier New", Courier, monospace; }' +
        '  @media print { .noprint { display: none !important; } .page { padding: 0.4in 0.5in; } }' +
        '</style></head><body>' +
        '<div class="page">' +
        '  <div class="warn">' +
        '    &#9888; ALL ' + n + ' SHARES REQUIRED FOR RECOVERY &#9888;' +
        '    <div class="sub">NO THRESHOLD RECOVERY &mdash; LOSING ANY ONE SHARE MEANS PERMANENT LOSS OF THE SEED</div>' +
        '  </div>' +
        '  <div class="head">' +
        '    <h2>SafeKeep XOR Share Backup</h2>' +
        '    <div class="sub-hdr">Share ' + (index + 1) + ' of ' + n + ' &middot; Seed XOR (BIP-39)</div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Target Master Fingerprint</div>' +
        '    <div class="fp">' + targetFP + '</div>' +
        '    <div class="note">BIP-32 root fingerprint of the master mnemonic &mdash; confirm every share carries this same value before attempting recovery.</div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Share ' + (index + 1) + ' Seed Words</div>' +
        '    <div class="grid">' + rowsHtml + '</div>' +
        '  </div>' +
        qrBlockHtml +
        '  <div class="box">' +
        '    <div class="box-label">Recovery</div>' +
        '    <div class="note">This paper is only one piece of the puzzle. Store each share in a separate, secure location. To recover the seed, ALL ' + n + ' shares must be combined via BIP-39 XOR &mdash; there is NO threshold recovery.</div>' +
        '  </div>' +
        '  <div class="ftr"><span>SafeKeep XOR Share Backup</span><span>' + dateStr + '</span></div>' +
        '  <div class="noprint" style="margin-top:18px; text-align:center;">' +
        '    <button onclick="_xorPrintGated()">Print</button> &nbsp; <button onclick="window.close()">Close</button>' +
        '  </div>' +
        '  <div id="xor-print-gate" class="noprint" style="display:none; position:fixed; inset:0; z-index:99999; background:rgba(0,0,0,0.88); align-items:center; justify-content:center;">' +
        '    <div style="max-width:480px; padding:2rem; background:#1a1a1a; border:2px solid #333; border-radius:8px; text-align:center;">' +
        '      <div style="font-size:1rem; font-weight:900; color:#e0e0e0; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:1rem;">SAVE DESTINATION REMINDER</div>' +
        '      <p style="font-size:0.88rem; color:#e0e0e0; line-height:1.65; margin:0 0 0.75rem;">Please ensure your <strong>Transfer Drive</strong> is mounted.</p>' +
        '      <p style="font-size:0.88rem; color:#aaa; line-height:1.65; margin:0 0 1.5rem;">When the system print dialog opens, you must manually select your Transfer Drive as the save destination. Files saved outside the Transfer Drive are not preserved on reboot.</p>' +
        '      <button onclick="document.getElementById(\'xor-print-gate\').style.display=\'none\'; window.print();" style="padding:0.7rem 2rem; font-size:0.95rem; font-weight:700; background:#f7931a; color:#fff; border:none; border-radius:4px; cursor:pointer;">CONTINUE</button>' +
        '      <button onclick="document.getElementById(\'xor-print-gate\').style.display=\'none\';" style="margin-left:0.5rem; padding:0.7rem 1.5rem; font-size:0.95rem; background:transparent; border:1px solid #444; color:#888; border-radius:4px; cursor:pointer;">Cancel</button>' +
        '    </div>' +
        '  </div>' +
        '  <scr' + 'ipt>' +
        '    function _xorPrintGated() {' +
        /* State-sync fix: the Transfer-Drive reminder is only useful when the
           drive is NOT mounted. The mount state lives on the PARENT window as
           window.vaultTransferDriveHandle (the same flag every other tool gates
           on); this popup reads it via window.opener. If mounted, skip the
           redundant reminder and print immediately. */
        '      try { if (window.opener && window.opener.vaultTransferDriveHandle) { window.print(); return; } } catch (e) {}' +
        '      document.getElementById("xor-print-gate").style.display = "flex";' +
        '    }' +
        '  </scr' + 'ipt>' +
        '</div></body></html>';

    var w = window.open('', '_blank', 'width=820,height=1000');
    if (!w) {
        showStatus('Print window was blocked. Allow popups and try again.', 'error');
        return;
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
    // Focus the popup. Print is no longer auto-triggered — the user
    // must click the Print button and acknowledge the security notice.
    setTimeout(function() { try { w.focus(); } catch (e) { /* non-fatal */ } }, 250);
}

