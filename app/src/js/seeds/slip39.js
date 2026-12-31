// ---- Tool 13: Shamir Backup — SLIP-39 shares of the seed (s39_*) ----
// ======================================================================
// SHARE_TOOLS_DESIGN.md, Part 3. Step 1 (#s39-setup) picks the threshold
// (any M of N) and, under Advanced, an optional share passphrase. Making
// the shares hands them to the shared guided flow (window.ShareFlow): each
// share is shown, typed back or scanned and checked word by word, then
// _s39VerifyTyped rebuilds the seed from what was typed (asking for the
// share passphrase again if one was set). "Check Shares I Already Have"
// tests old shares against the vault seed without showing it.
//
// Shares hold the seed's BIP-39 entropy as the SLIP-39 master secret
// (shamir-mnemonic-ts via window.SLIP39; one group, M of N). Recovering
// is on the welcome screen (I already have a backup → Shamir shares, s39r_*).
// ======================================================================

var s39_state = {
    threshold: 2,       // M — shares required to recover
    totalShares: 3,     // N — total shares made
    isCustom: false,    // whether the custom M/N inputs are showing
    generatedShares: [],// the share mnemonics, once made
    seedMnemonic: '',   // the vault seed that was split
    fingerprint: '',    // its BIP-32 fingerprint, shown on every share
    hasPassphrase: false, // a share passphrase was set (it is not kept)
    numbersBad: false,  // the custom numbers shown can't be used
    locked: false       // true from making the shares until every share is
                        // checked (the "leave without checking?" warning)
};

var _s39HasWork = false;  // the tool holds shares; keep them across visits
var _s39Flow = null;      // the mounted guided flow
var _s39Checker = null;   // the mounted "check shares I already have" screen

/**
 * Reset the share passphrase fields to blank. The share passphrase is only
 * what the user types under Advanced. (It used to be filled in, and
 * locked, from the Dashboard's BIP-39 passphrase; the two are different
 * things, and the shares hold only the seed words.)
 */
function _s39ResetPassphraseFields() {
    var pp = document.getElementById('s39-passphrase');
    if (pp) { pp.value = ''; pp.readOnly = false; pp.type = 'password'; }
    var ppConfirm = document.getElementById('s39-passphrase-confirm');
    if (ppConfirm) { ppConfirm.value = ''; ppConfirm.type = 'password'; }
    var confirmWrap = document.getElementById('s39-passphrase-confirm-wrap');
    if (confirmWrap) confirmWrap.style.display = 'none';
    var matchEl = document.getElementById('s39-passphrase-match');
    if (matchEl) matchEl.style.display = 'none';
    var ppSection = document.getElementById('s39-passphrase-section');
    var ppDetails = ppSection ? ppSection.querySelector('details') : null;
    if (ppDetails) ppDetails.removeAttribute('open');
}

/**
 * Set threshold from preset buttons (2/3, 3/5, 4/7).
 */
function s39_setPreset(m, n) {
    s39_state.threshold = m;
    s39_state.totalShares = n;
    s39_state.isCustom = false;

    // Update preset button styles
    var presets = [
        { id: 's39-preset-2of3', m: 2, n: 3 },
        { id: 's39-preset-3of5', m: 3, n: 5 },
        { id: 's39-preset-4of7', m: 4, n: 7 }
    ];
    presets.forEach(function(p) {
        var el = document.getElementById(p.id);
        if (!el) return;
        var active = (p.m === m && p.n === n);
        el.style.background = active ? 'var(--skb-primary)' : 'var(--skb-bg-input)';
        el.style.color = active ? 'black' : '';
        el.style.fontWeight = active ? '600' : '';
    });
    var customBtn = document.getElementById('s39-preset-custom');
    if (customBtn) {
        customBtn.style.background = 'var(--skb-bg-input)';
        customBtn.style.color = '';
        customBtn.style.fontWeight = '';
    }

    // Hide custom inputs
    document.getElementById('s39-custom-config').style.display = 'none';

    _s39CustomError('');   // and the summary line
}

/**
 * Show custom M/N inputs.
 */
function s39_showCustom() {
    s39_state.isCustom = true;

    // Deactivate all preset buttons, activate custom
    ['s39-preset-2of3', 's39-preset-3of5', 's39-preset-4of7'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) { el.style.background = 'var(--skb-bg-input)'; el.style.color = ''; el.style.fontWeight = ''; }
    });
    var customBtn = document.getElementById('s39-preset-custom');
    if (customBtn) {
        customBtn.style.background = 'var(--skb-primary)';
        customBtn.style.color = 'black';
        customBtn.style.fontWeight = '600';
    }

    // Show custom inputs and populate with current values
    document.getElementById('s39-custom-config').style.display = 'block';
    document.getElementById('s39-custom-m').value = s39_state.threshold;
    document.getElementById('s39-custom-n').value = s39_state.totalShares;
    _s39CustomError('');
}

/**
 * Handle custom M/N input changes. Validate and update state.
 */
function s39_onCustomChange() {
    var mText = document.getElementById('s39-custom-m').value.trim(), nText = document.getElementById('s39-custom-n').value.trim();
    var m = Number(mText), n = Number(nText), bad = '';
    if (!/^\d+$/.test(mText) || !/^\d+$/.test(nText)) bad = 'Enter whole numbers.';
    else if (n < 2) bad = 'Make at least 2 shares in total.';
    else if (n > 16) bad = 'Shamir Backup makes at most 16 shares.';
    else if (m < 2) bad = 'At least 2 shares must be required: with 1, every share would be a full copy of your seed.';
    else if (m > n) bad = 'You can’t require more shares (' + m + ') than there are (' + n + ').';
    if (!bad) { s39_state.threshold = m; s39_state.totalShares = n; }
    _s39CustomError(bad);
}

/* Show why the custom numbers can't be used ('' = they can). Make Shares and
   the summary line follow: they never stand for other numbers than shown. */
function _s39CustomError(text) {
    var errEl = document.getElementById('s39-custom-error');
    errEl.textContent = text;
    errEl.style.display = text ? 'block' : 'none';
    s39_state.numbersBad = !!text;
    var seed = window.SeedSession ? window.SeedSession.get() : null;
    document.getElementById('s39-generate-btn').disabled = !!text || !(seed && seed.mnemonic);
    var summary = document.getElementById('s39-threshold-summary');
    if (summary) summary.style.display = text ? 'none' : '';
    if (!text) s39_updateSummary(s39_state.threshold, s39_state.totalShares);
}

/**
 * Show/hide passphrase confirmation when the user types a passphrase.
 */
function s39_onPassphraseInput() {
    var pp = document.getElementById('s39-passphrase').value;
    var confirmWrap = document.getElementById('s39-passphrase-confirm-wrap');
    if (pp.length > 0) {
        confirmWrap.style.display = 'block';
    } else {
        confirmWrap.style.display = 'none';
        document.getElementById('s39-passphrase-confirm').value = '';
        var matchEl = document.getElementById('s39-passphrase-match');
        if (matchEl) matchEl.style.display = 'none';
    }
}

/**
 * Live-check passphrase confirmation match.
 */
function s39_onPassphraseConfirm() {
    var pp = document.getElementById('s39-passphrase').value;
    var confirm = document.getElementById('s39-passphrase-confirm').value;
    var matchEl = document.getElementById('s39-passphrase-match');
    if (!confirm) { matchEl.style.display = 'none'; return; }
    if (pp === confirm) {
        matchEl.textContent = 'Passphrases match.';
        matchEl.style.color = 'var(--skb-accent)';
    } else {
        matchEl.textContent = 'Passphrases do not match.';
        matchEl.style.color = 'var(--skb-danger)';
    }
    matchEl.style.display = 'block';
}

/**
 * Validate the passphrase contains only printable ASCII (0x20–0x7E).
 */
function s39_validatePassphrase(pp) {
    for (var i = 0; i < pp.length; i++) {
        var code = pp.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) {
            return false;
        }
    }
    return true;
}

/**
 * Print a single Shamir share via the secure print gatekeeper.
 * Opens a new window with a self-contained print page containing:
 *   - The share mnemonic in a numbered word grid
 *   - Threshold context (M-of-N)
 *   - Master Seed Fingerprint
 * No word of the master seed: one share must not reveal any of it.
 */
/* One SLIP-39 share, for a USB printer (usbp_*). */
function s39_printShareUsb(index) {
    var mnemonic = s39_state.generatedShares[index];
    if (!mnemonic) { showStatus('Share data not found.', 'error'); return; }
    var m = s39_state.threshold, n = s39_state.totalShares;
    var words = mnemonic.trim().split(/\s+/);
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var fp = (session && session.fingerprint) || window.SafeKeepOS?.getFingerprint() || '--------';
    usbp_open({
        name: 'SLIP-39 share ' + (index + 1) + ' of ' + n,
        holds: 'one of your seed shares',
        build: function () {
            var S = window.UsbSheet.createSheet({ title: 'SafeKeep SLIP-39 Share Backup', subtitle: 'Share ' + (index + 1) + ' of ' + n + ' - Shamir Backup (SLIP-39)',
                                                   footer: 'SafeKeep SLIP-39 Share Backup  -  ' + new Date().toLocaleString() });
            S.section('', function () {
                S.text('ANY ' + m + ' OF ' + n + ' SHARES REQUIRED FOR RECOVERY', { pt: 11, bold: true, center: true });
                S.text('EACH SHARE ALONE REVEALS NOTHING - STORE EACH IN A SEPARATE SECURE LOCATION', { pt: 7.5, bold: true, center: true });
            });
            S.section('Master identity', function () { S.pairs([['Master fingerprint', fp], ['Threshold', m + ' of ' + n]]); });
            S.section('Share ' + (index + 1) + ' words (' + words.length + ')', function () { S.words(words); });
            S.qr(mnemonic, { size: 50, caption: 'Share ' + (index + 1) + ' of ' + n + ' QR payload' });
            S.section('Recovery', function () {
                S.text('This is one piece of a Shamir secret-sharing split. Any ' + m + ' of the ' + n + ' total shares reconstruct your BIP-39 master seed. The fingerprint identifies which master these shares belong to.', { pt: 7.5 });
                S.text('How to recover: on SafeKeepVault\'s welcome screen, choose "I already have a backup", then "Shamir shares (SLIP-39)". This rebuilds your original seed words. Do NOT restore these shares directly on a Trezor or other SLIP-39 wallet - that opens a different, empty wallet (your funds are not lost).', { pt: 7.5, bold: true });
                S.text('Without SafeKeepVault: any SLIP-39 tool that outputs the raw "master secret" will work - that secret IS your BIP-39 entropy; convert it to words with any offline BIP-39 tool and confirm the fingerprint above.', { pt: 7.5 });
            });
            return S.build();
        }
    });
}

async function s39_printShare(index) {
    var mnemonic = s39_state.generatedShares[index];
    if (!mnemonic) { showStatus('Share data not found.', 'error'); return; }

    var m = s39_state.threshold;
    var n = s39_state.totalShares;
    var words = mnemonic.trim().split(/\s+/);

    // Cryptographic context from the active session. Only the fingerprint:
    // a word of the seed (e.g. its last word) would give away part of the
    // seed to anyone holding this one share.
    var session = window.SeedSession ? window.SeedSession.get() : null;
    var fingerprint = (session && session.fingerprint) || window.SafeKeepOS?.getFingerprint() || '--------';

    // Build the word grid rows (numbered, monospace via .w/.n/.v CSS)
    var rowsHtml = '';
    for (var i = 0; i < words.length; i++) {
        rowsHtml += '<div class="w"><span class="n">' + (i + 1) + '</span><span class="v">' + words[i] + '</span></div>';
    }

    // Generate a QR of this share's plaintext words (space-separated) in THIS
    // window (where window.QRCode lives), then embed it as a data-URL <img> in
    // the popup (the popup is a separate document with no QR library).
    var qrDataUrl = '';
    try {
        if (window.QRCode && window.QRCode.toCanvas) {
            var _qc = document.createElement('canvas');
            await window.QRCode.toCanvas(_qc, mnemonic, {
                width: 360, margin: 2, errorCorrectionLevel: 'M',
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

    // Tag and closing script split to prevent HTML parser from
    // matching inside the JS string (same pattern as XOR share page)
    var html =
        '<!doctype html><html><head><meta charset="utf-8"><title>SafeKeep SLIP-39 Share ' + (index + 1) + ' of ' + n + '</title>' +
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
        /* Bounded boxes — identical styling to Armory/BIP-85/Descriptor/XOR */
        '  .box { border: 1px solid #ccc; background: #f8f9fa; border-radius: 4px; padding: 0.4rem 0.6rem; margin: 0 0 0.4rem; page-break-inside: avoid; break-inside: avoid; }' +
        '  .box-label { font-size: 8.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #444; margin-bottom: 0.3rem; padding-bottom: 0.18rem; border-bottom: 1px solid #ddd; }' +
        '  .note { font-size: 7.5pt; color: #666; margin-top: 0.3rem; }' +
        '  .idrow { display: flex; flex-wrap: wrap; gap: 0.4rem 1.5rem; }' +
        '  .kv { display: flex; flex-direction: column; }' +
        '  .kv .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.04em; color: #888; }' +
        '  .kv .val { font-family: "Courier New", Courier, monospace; font-size: 11pt; font-weight: 700; letter-spacing: 0.04em; }' +
        /* 4-column grid keeps 20/33-word SLIP-39 shares on a single page */
        '  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.18rem 0.7rem; font-family: "Courier New", Courier, monospace; }' +
        '  .w { font-size: 8.5pt; white-space: nowrap; }' +
        '  .n { display: inline-block; width: 1.8em; text-align: right; margin-right: 0.35em; font-size: 7.5pt; color: #888; }' +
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
        '    &#9888; ANY ' + m + ' OF ' + n + ' SHARES REQUIRED FOR RECOVERY &#9888;' +
        '    <div class="sub">EACH SHARE ALONE REVEALS NOTHING &mdash; STORE EACH IN A SEPARATE SECURE LOCATION</div>' +
        '  </div>' +
        '  <div class="head">' +
        '    <h2>SafeKeep SLIP-39 Share Backup</h2>' +
        '    <div class="sub-hdr">Share ' + (index + 1) + ' of ' + n + ' &middot; Shamir Backup (SLIP-39)</div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Master Identity</div>' +
        '    <div class="idrow">' +
        '      <div class="kv"><span class="k">Master Fingerprint</span><span class="val">' + fingerprint + '</span></div>' +
        '      <div class="kv"><span class="k">Threshold</span><span class="val">' + m + ' of ' + n + '</span></div>' +
        '    </div>' +
        '  </div>' +
        '  <div class="box">' +
        '    <div class="box-label">Share ' + (index + 1) + ' Words (' + words.length + ')</div>' +
        '    <div class="grid">' + rowsHtml + '</div>' +
        '  </div>' +
        qrBlockHtml +
        '  <div class="box">' +
        '    <div class="box-label">Recovery</div>' +
        '    <div class="note">This is one piece of a Shamir secret-sharing split. Any ' + m + ' of the ' + n + ' total shares reconstruct your BIP-39 master seed. The fingerprint identifies which master these shares belong to.<br><br>' +
        '<strong>How to recover:</strong> on SafeKeepVault&rsquo;s welcome screen, choose &ldquo;I already have a backup&rdquo;, then &ldquo;Shamir shares (SLIP-39)&rdquo;. This rebuilds your original seed words. ' +
        '<strong>Do NOT restore these shares directly on a Trezor or other SLIP-39 wallet</strong> &mdash; that opens a different, empty wallet (your funds are not lost). ' +
        'Without SafeKeepVault: any SLIP-39 tool that outputs the raw &ldquo;master secret&rdquo; will work &mdash; that secret IS your BIP-39 entropy; convert it to words with any offline BIP-39 tool and confirm the fingerprint above.</div>' +
        '  </div>' +
        '  <div class="ftr"><span>SafeKeep SLIP-39 Share Backup</span><span>' + dateStr + '</span></div>' +
        '  <div class="noprint" style="margin-top:18px; text-align:center;">' +
        '    <button onclick="window.print()">Print</button> &nbsp; <button onclick="window.close()">Close</button>' +
        '  </div>' +
        '</div></body></html>';

    function _doS39Print() {
        var w = window.open('', '_blank', 'width=820,height=1000');
        if (!w) {
            showStatus('Pop-up blocked. Allow pop-ups for this page and try again.', 'error');
            return;
        }
        w.document.open();
        w.document.write(html);
        w.document.close();
    }

    if (window.vaultTransferDriveHandle) {
        _doS39Print();
    } else {
        _skbPrintInterstitial(_doS39Print);
    }
}

/**
 * Entering the tool: load the vault seed. Shares already made are kept.
 */
function s39_init() {
    if (_s39HasWork) return;
    s39_closeChecker();
    _s39ResetPassphraseFields();

    var seed = window.SeedSession ? window.SeedSession.get() : null;
    var mnemonic = seed ? seed.mnemonic : null;
    if (mnemonic) {
        s39_showSeedGrid(mnemonic);
        document.getElementById('s39-seed-source').textContent = 'Loaded from session';
        document.getElementById('s39-seed-empty').style.display = 'none';
        document.getElementById('s39-seed-display').style.display = 'block';
        document.getElementById('s39-generate-btn').disabled = false;
        document.getElementById('s39-check-btn').disabled = false;
    } else {
        document.getElementById('s39-seed-display').style.display = 'none';
        document.getElementById('s39-seed-empty').style.display = 'block';
        document.getElementById('s39-seed-source').textContent = '';
        document.getElementById('s39-generate-btn').disabled = true;
        document.getElementById('s39-check-btn').disabled = true;
    }
    s39_setPreset(2, 3);
}

/**
 * Render the vault seed as a read-only word grid (inside the accordion).
 */
function s39_showSeedGrid(mnemonic) {
    var grid = document.getElementById('s39-seed-grid');
    grid.innerHTML = '';
    mnemonic.trim().split(/\s+/).forEach(function(word, i) {
        var cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        var num = document.createElement('span');
        num.className = 'bip85-out-num';
        num.textContent = (i + 1) + '.';
        var w = document.createElement('div');
        w.className = 'bip85-out-word';
        w.textContent = word;
        cell.append(num, w);
        grid.appendChild(cell);
    });
    if (typeof seedAccordionRefreshSummaryFromMnemonic === 'function') {
        seedAccordionRefreshSummaryFromMnemonic('s39-seed-accordion', mnemonic);
    }
}

/**
 * The threshold in plain words.
 */
function s39_updateSummary(m, n) {
    var el = document.getElementById('s39-threshold-summary');
    if (!el) return;
    var spare = n - m;
    el.textContent = 'Any ' + m + ' of ' + n + ' shares recover your seed. ' +
        (spare === 0 ? 'Every share is needed: losing one loses the seed.'
                     : 'You can lose ' + spare + (spare === 1 ? ' share' : ' shares') + ' and still recover it.');
}

/**
 * Combine SLIP-39 share mnemonics into the BIP-39 seed they hold.
 * Throws with a plain message on a typo, too few shares, or shares from
 * different splits.
 */
async function _s39Combine(shares, passphrase) {
    var SLIP39 = window.SLIP39;
    if (!SLIP39 || !SLIP39.combineMnemonics) throw new Error('SLIP-39 library not loaded.');
    var secret;
    try {
        secret = await SLIP39.combineMnemonics(shares, passphrase || '');
    } catch (libErr) {
        var msg = (libErr && libErr.message) || String(libErr);
        // The library combines exactly the threshold number of shares.
        var count = /Expected (\d+) mnemonics.*but (\d+) were provided/i.exec(msg);
        if (count) {
            var need = +count[1], got = +count[2];
            throw new Error(got < need
                ? 'Not enough shares: this set needs ' + need + ' shares to recover the seed, and you entered ' + got + '.'
                : 'Too many shares: this set combines exactly ' + need + ' shares at a time. Enter ' + need + ' of them.');
        }
        if (/checksum|invalid mnemonic|not a valid|unknown word/i.test(msg)) throw new Error('A share has a wrong word: its checksum doesn’t match. Check every word against your paper.');
        if (/threshold|not enough|insufficient/i.test(msg)) throw new Error('Not enough shares: these shares need more of the set to recover the seed.');
        if (/identifier|different|common|mismatch/i.test(msg)) throw new Error('These shares don’t all come from the same set.');
        throw new Error('The shares could not be combined: ' + msg);
    }
    if (!secret || (secret.length !== 16 && secret.length !== 32)) throw new Error('The shares hold a secret of an unexpected length.');
    var bytes = new Uint8Array(secret);
    try {
        return window.BtcMath.bip39.entropyToMnemonic(bytes, window.BtcMath.wordlist);
    } finally {
        bytes.fill(0);
    }
}

/**
 * Make the shares and start the guided flow.
 */
async function s39_generateShares() {
    var btn = document.getElementById('s39-generate-btn');
    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Making shares…'; }
        var seed = window.SeedSession ? window.SeedSession.get() : null;
        if (!seed || !seed.mnemonic) throw new Error('No master seed loaded.');
        if (s39_state.numbersBad) throw new Error('the custom numbers can’t be used.');
        var bip39 = window.BtcMath && window.BtcMath.bip39, wordlist = window.BtcMath && window.BtcMath.wordlist;
        if (!bip39 || !wordlist) throw new Error('BIP-39 library not available.');
        if (!window.ShareFlow) throw new Error('The share screens did not load.');
        var SLIP39 = window.SLIP39;
        if (!SLIP39 || !SLIP39.generateMnemonics) throw new Error('SLIP-39 library not loaded.');

        var passphrase = document.getElementById('s39-passphrase').value || '';
        if (passphrase) {
            if (!s39_validatePassphrase(passphrase)) throw new Error('The share passphrase can only use printable ASCII characters (SLIP-39).');
            if (passphrase !== (document.getElementById('s39-passphrase-confirm').value || '')) throw new Error('The share passphrases don’t match. Type it again in both boxes.');
        }

        var m = s39_state.threshold, n = s39_state.totalShares;
        if (m < 1 || n < 2 || m > n || n > 16) throw new Error('Invalid threshold: ' + m + ' of ' + n + '. Choose 2 to 16 shares in total, needing at least 2.');
        if (m === 1) throw new Error('A threshold of 1 means every single share is a complete copy of your seed. SLIP-39 does not allow this — choose 2 or more shares required, or use an ordinary seed backup.');

        // shamir-mnemonic-ts wants a Buffer (it uses .copy()).
        var entropy = Buffer.from(bip39.mnemonicToEntropy(seed.mnemonic, wordlist));
        if (entropy.length !== 16 && entropy.length !== 32) throw new Error('Only 12- and 24-word seeds can be split into Shamir shares.');
        var result = await SLIP39.generateMnemonics(1, [[m, n]], entropy, passphrase, 1);
        entropy.fill(0);
        var shares = result && result[0];
        if (!shares || shares.length !== n) throw new Error('Expected ' + n + ' shares but got ' + (shares ? shares.length : 0) + '.');
        // Belt and braces: the shares must rebuild the seed before anyone is
        // asked to write them down.
        if (await _s39Combine(shares.slice(0, m), passphrase) !== seed.mnemonic) throw new Error('The shares did not rebuild the seed. Nothing was shown; try again.');

        s39_state.generatedShares = shares;
        s39_state.seedMnemonic = seed.mnemonic;
        s39_state.fingerprint = await _xorFingerprint(seed.mnemonic);   // BIP-32 fingerprint (shared helper)
        s39_state.hasPassphrase = !!passphrase;
        _s39HasWork = true;
        _shardLockEngage('s39');
        _s39StartFlow();
    } catch (e) {
        showStatus('Could not make the shares: ' + e.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Make Shares'; }
    }
}

function _s39StartFlow() {
    var m = s39_state.threshold, n = s39_state.totalShares, spare = n - m;
    document.getElementById('s39-setup').style.display = 'none';
    if (_s39Flow) { _s39Flow.destroy(); _s39Flow = null; }
    var doneLines = [
        'Keep each share in a different safe place. Anyone who gets ' + m + ' of them can rebuild your seed.',
        'Any ' + m + ' of the ' + n + ' shares recover it. ' + (spare ? 'You can lose ' + spare + (spare === 1 ? ' share' : ' shares') + ' and still recover.' : 'Losing any share loses the seed.'),
        'Each share is labelled with your seed’s fingerprint, ' + s39_state.fingerprint + ', if you printed it. Write the fingerprint on handwritten shares too.',
        'To recover: on the welcome screen, choose I already have a backup → Shamir shares (SLIP-39) and enter any ' + m + ' shares.'
    ];
    if (s39_state.hasPassphrase) doneLines.splice(2, 0, 'You also need the share passphrase to recover. Without it the shares are useless.');
    var walletPassphrase = window.SeedSession && window.SeedSession.getPassphrase ? window.SeedSession.getPassphrase() : '';
    if (walletPassphrase) doneLines.push('Your wallet also uses a BIP-39 passphrase. These shares hold only the seed words, so keep a separate backup of that passphrase.');
    _s39Flow = window.ShareFlow.mount(document.getElementById('s39-flow'), {
        idPrefix: 's39f',
        shares: s39_state.generatedShares,
        wordlist: window.ShareFlow.wordlists.slip39,
        shareName: 'Shamir share',
        schemeLine: 'Any ' + m + ' of these ' + n + ' shares recover your seed' + (s39_state.hasPassphrase ? ', with the share passphrase' : '') + '. On each paper, note which share it is and the fingerprint.',
        fingerprint: s39_state.fingerprint,
        print: function(i) { s39_printShare(i); },
        usbPrint: function(i) { s39_printShareUsb(i); },
        drawQR: function(canvas, i) {
            // Upper case fits QR alphanumeric mode (a smaller code).
            window.QRCode.toCanvas(canvas, s39_state.generatedShares[i].toUpperCase(), { width: 260, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
        },
        scan: _s39ScanShare,
        verifyAll: _s39VerifyTyped,
        finalField: s39_state.hasPassphrase
            ? { label: 'Share passphrase', hint: 'Type your share passphrase from memory. SafeKeep rebuilds the seed with it and the shares you typed.' }
            : null,
        doneLines: doneLines,
        onFinish: function() { s39_clearAll(); showState('state-dashboard'); },
        onCancel: s39_cancel
    });
}

// The typed shares (with the passphrase, if one was set) must rebuild the
// exact seed that was split. SLIP-39 combines exactly M shares at a time,
// so every run of M consecutive shares (wrapping round) is combined: each
// share takes part, and every run must give the seed.
async function _s39VerifyTyped(typedShares, passphrase) {
    var m = s39_state.threshold, n = typedShares.length;
    var pp = s39_state.hasPassphrase ? (passphrase || '') : '';
    var different = false;
    for (var i = 0; i < n && !different; i++) {
        var run = [];
        for (var k = 0; k < m; k++) run.push(typedShares[(i + k) % n]);
        var combined;
        try {
            combined = await _s39Combine(run, pp);
        } catch (e) {
            return { ok: false, message: e.message };
        }
        if (combined !== s39_state.seedMnemonic) different = true;
        if (m === n) break;   // one run covers every share
    }
    if (different) {
        return { ok: false, message: s39_state.hasPassphrase
            ? 'That passphrase rebuilds a different seed. Every share matched, so the passphrase is wrong. Try again.'
            : 'The shares you typed rebuild a different seed. Check every share against your paper and start again.' };
    }
    _shardLockRelease('s39');
    return { ok: true };
}

// Scan a share's QR code (its words, any case) for the check steps.
function _s39ScanShare(reader, onWords, onError) {
    var scanner = null, stopped = false;
    try {
        scanner = SKScanner.create(reader.id, s39_stopScanning);
        scanner.start({ fps: 10 }, function(text, binaryData) {
            var parsed = window.QRParser ? window.QRParser.parseQRScan(text, binaryData) : text;
            onWords(parsed ? window.ShareFlow.splitWords(parsed) : null);
        }).catch(function(err) { if (!stopped) onError(err); });
    } catch (err) {
        onError(err);
    }
    return function() { stopped = true; if (scanner) { try { scanner.stop(); } catch (_) {} } };
}

/**
 * Cancel in the flow: warn first if shares aren't all checked, then wipe
 * and return to the Dashboard.
 */
function s39_cancel() {
    if (isShardLocked() && _shardSoftIntercept({ kind: 'cancel' })) return;
    _shardLockRelease('s39');
    s39_clearAll();
    showState('state-dashboard');
}

// Camera off when leaving the tool (showState).
function s39_stopScanning() {
    if (_s39Flow) { try { _s39Flow.stopScanning(); } catch (_) {} }
    if (_s39Checker) { try { _s39Checker.stopScanning(); } catch (_) {} }
}

// --- Check shares I already have ---
function s39_openChecker() {
    var seed = window.SeedSession ? window.SeedSession.get() : null;
    if (!seed || !seed.mnemonic) { showStatus('No seed loaded. Return to the Dashboard and load a seed first.', 'error'); return; }
    if (!window.ShareFlow) { showStatus('The share screens did not load.', 'error'); return; }
    s39_closeChecker();
    document.getElementById('s39-setup').style.display = 'none';
    var words = seed.mnemonic.trim().split(/\s+/).length;
    _s39Checker = window.ShareFlow.check(document.getElementById('s39-flow'), {
        idPrefix: 's39c',
        wordlist: window.ShareFlow.wordlists.slip39,
        // 20-word shares hold a 12-word seed, 33-word shares a 24-word seed;
        // either can be checked. The vault seed's length is the default.
        wordCount: words === 12 ? 20 : 33,
        wordCounts: [20, 33],
        wordCountLabel: function(n) { return n + ' words (' + (n === 20 ? 12 : 24) + '-word seed)'; },
        shareName: 'Shamir share',
        counts: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        count: s39_state.threshold,
        intro: 'Type in as many shares as your split needs (2 for \u201cany 2 of 3\u201d), or scan their QR codes. SafeKeep tells you whether they rebuild your vault seed, and can show the rebuilt seed\u2019s words if you ask. Nothing is loaded or saved.',
        extraField: { label: 'Share passphrase (leave blank if you didn’t set one)' },
        scan: _s39ScanShare,
        check: _s39CheckExisting,
        onBack: s39_closeChecker
    });
}

function s39_closeChecker() {
    if (_s39Checker) { try { _s39Checker.destroy(); } catch (_) {} _s39Checker = null; }
    var setup = document.getElementById('s39-setup');
    if (setup && !_s39Flow) setup.style.display = '';
}

async function _s39CheckExisting(typedShares, passphrase) {
    var seed = window.SeedSession ? window.SeedSession.get() : null;
    if (!seed || !seed.mnemonic) return { ok: false, message: 'No seed loaded.' };
    var combined;
    try {
        combined = await _s39Combine(typedShares, passphrase || '');
    } catch (e) {
        return { ok: false, message: e.message };
    }
    var fp = await _xorFingerprint(combined);
    if (combined === seed.mnemonic) {
        return { ok: true, message: 'These ' + typedShares.length + ' shares rebuild your vault seed (fingerprint ' + fp + '). Your Shamir backup is good.',
                 words: combined, wordsLabel: 'These are your vault seed\u2019s words (fingerprint ' + fp + ').' };
    }
    return { ok: false, message: 'These shares rebuild a different seed (fingerprint ' + fp + '), not your vault seed (fingerprint ' + await _xorFingerprint(seed.mnemonic) + '). ' +
        (passphrase ? 'Check the share passphrase: a wrong one gives a different seed. ' : 'If you set a share passphrase, type it in: without it the shares give a different seed. ') +
        'Then check every word against your paper.',
        words: combined, wordsLabel: 'This is NOT your vault seed. It is the seed these shares rebuild as SafeKeep shares (fingerprint ' + fp + '). A wrong share passphrase also gives a different seed, and shares made on a Trezor hold a different wallet that has no such words.' };
}


