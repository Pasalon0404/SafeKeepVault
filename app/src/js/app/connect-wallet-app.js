/* ---- Connect a wallet app (redesign 2026-11) ----
   Pick an app; SafeKeep opens Seed Management with the format that app is
   known to read (each one tested with the app), shows the QR code (playing
   it animated where the app needs ur:bytes), and the app's steps with the
   fingerprint and path the app should show. The export itself is Seed
   Management's own code. An app can read one format for single-sig and
   another for multisig (formatMulti): checked against each app's import
   code (Sparrow QRScanDialog / FileImportPane / ColdcardMultisig,
   Nunchuk libnunchuk passport.hpp, BlueWallet watch-only import). */
var _CN_TYPE_NAMES = { '84': 'Native SegWit', '86': 'Taproot', '49': 'Nested SegWit', '44': 'Legacy' };
var _CN_APPS = {
    // Single-sig: ur:crypto-account (Sparrow picks the account by script
    // type). Multisig: Hardware Wallet JSON. Sparrow's multisig keystore
    // import (Passport / Keystone Multisig → ColdcardMultisig) reads the
    // scanned text as a COLDCARD export and finds its bip48_N section; the
    // crypto-account form of a lone cosigner key, wsh(key), isn't taken.
    sparrow: { name: 'Sparrow', format: 'bcur', formatMulti: 'coldcard_json', animate: false, multi: true, types: ['84', '86', '49', '44'],
        steps: function (t, multi) {
            return multi ? [
                'In Sparrow: <b>File → New Wallet</b>, give it a name.',
                '<b>Policy Type: Multi Signature</b>, set the number of cosigners, <b>Script Type: ' + _CN_TYPE_NAMES[t] + '</b>.',
                'On SafeKeep’s keystore tab choose <b>Airgapped Hardware Wallet</b>, then <b>Passport</b>, click <b>Scan…</b> and scan the QR code (Hardware Wallet JSON).',
                'Add the other cosigners the same way, then <b>Apply</b>.'
            ] : [
                'In Sparrow: <b>File → New Wallet</b>, give it a name.',
                '<b>Policy Type: Single Signature</b>, <b>Script Type: ' + _CN_TYPE_NAMES[t] + '</b>.',
                'Under Keystores choose <b>Airgapped Hardware Wallet</b>, pick a device with a <b>Scan…</b> button (Passport or Keystone) and click <b>Scan…</b>.',
                'Point the camera at the QR code, then <b>Apply</b>.'
            ];
        } },
    nunchuk: { name: 'Nunchuk', format: 'coldcard_json', animate: true, multi: true, types: ['84'],
        steps: function (t, multi) {
            return [
                'In Nunchuk, add a key and choose <b>Passport</b> (a QR-based air-gapped device).',
                'Scan the <b>animated</b> QR code until Nunchuk has all of it.',
                multi ? 'Use the key as one cosigner when you create the multisig wallet.' : 'Create a single-sig wallet with that key.'
            ];
        } },
    bluewallet: { name: 'Blue Wallet', format: 'descriptor_text', animate: false, multi: false, types: ['84', '86', '49', '44'],
        steps: function () {
            return [
                'In Blue Wallet: <b>Add Wallet → Import Wallet</b>.',
                'Tap <b>Scan</b> and scan the QR code.',
                'Blue Wallet adds a watch-only wallet. Its first receive address should be the same as address #0 in <b>Show an address</b>.'
            ];
        } },
    // Specter Desktop's Add device → Other → Scan QR code takes
    // [fingerprint/path]xpub text as it is (Specter-DIY's format): a short QR
    // code, no BC-UR decoding, and no browser crypto needed on Specter's side
    // (its UR:CRYPTO-ACCOUNT path rebuilds the xpub with crypto.subtle).
    specter: { name: 'Specter', format: 'key_origin', animate: false, multi: true, types: ['84', '86', '49', '44'],
        steps: function (t, multi) {
            return [
                'In Specter Desktop: <b>Devices → Add new device</b>, device type <b>Other</b>.',
                'Click <b>Scan QR code</b> and hold SafeKeep’s QR code up to the computer’s camera.',
                multi ? 'Name the device and <b>Continue</b>. Add each cosigner the same way, then <b>Add Wallet → Multiple Signature</b>, pick the devices and <b>Create Wallet</b>.'
                      : 'Name the device and <b>Continue</b>, then <b>Create Single Key Wallet</b>.',
                'No camera on that computer? In Seed Management choose Key Format <b>BIP-32 Watch-Only JSON</b>, press <b>Download JSON</b>, and in Specter use <b>Upload from SD</b> instead.'
            ];
        } },
    electrum: { name: 'Electrum', format: 'slip132', animate: false, multi: true, types: ['84', '49', '44'],
        steps: function (t, multi) {
            return [
                'On your online computer, open the Courier (courier.safekeepbitcoin.com), choose <b>Receive</b> and <b>Open camera and scan</b>, scan this QR code, then <b>Copy to clipboard</b>.',
                multi ? 'In Electrum: <b>File \u2192 New/Restore</b>, name it, <b>Multi-signature wallet</b>, set the cosigners and signatures needed.'
                      : 'In Electrum: <b>File \u2192 New/Restore</b>, name it, <b>Standard wallet</b>.',
                multi ? 'For SafeKeep\u2019s key choose <b>Use a master key</b> and paste it; add each other cosigner with <b>Enter cosigner key</b>.'
                      : 'Choose <b>Use a master key</b>, paste the key and <b>Next</b>. Electrum creates a watch-only wallet.',
                'Electrum doesn\u2019t support Taproot: use Native SegWit, Nested SegWit or Legacy.'
            ];
        } },
    other: { name: 'another wallet', format: null, animate: false, multi: true, types: ['84', '86', '49', '44'],
        steps: function () {
            return [
                'In Seed Management, choose the <b>Key Format</b> your wallet app reads (its help pages say which: often an xpub, an output descriptor, or a JSON file).',
                'Press <b>Show QR</b>, and <b>Play as animated QR</b> if the app scans animated codes.'
            ];
        } }
};
var _cn = { app: null, pending: false };
/* The Key Format an app reads, for single-sig or multisig. */
function _cnFormat(a, multi) { return (multi && a.formatMulti) ? a.formatMulti : a.format; }
function connect_open() {
    showState('state-connect');
}
function connect_pick(app) {
    var a = _CN_APPS[app];
    if (!a) return;
    _cn.app = app;
    document.querySelectorAll('.cn-app').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.app === app ? 'true' : 'false'); });
    var type = document.getElementById('cn-type');
    Array.prototype.forEach.call(type.options, function (o) { o.disabled = a.types.indexOf(o.value) === -1; });
    if (type.selectedOptions[0] && type.selectedOptions[0].disabled) type.value = a.types[0];
    var kind = document.getElementById('cn-kind');
    document.getElementById('cn-kind-wrap').hidden = !a.multi;
    if (!a.multi) kind.value = 'single';
    document.getElementById('cn-opts').hidden = app === 'other';
    // Say what the button does: QR apps open with the QR showing, a file app
    // at Download JSON, and "another wallet" just opens Seed Management.
    var go = document.querySelector('.cn-go');
    if (go) go.textContent = !a.format ? 'Open Seed Management' : (a.file ? 'Go to Download JSON' : 'Show the QR code');
    connect_renderSteps();
    var d = document.getElementById('cn-detail');
    d.hidden = false;
    if (typeof skui_revealPanel === 'function') skui_revealPanel(d);
}
function _cnSteps(listEl) {
    var a = _CN_APPS[_cn.app];
    var t = document.getElementById('cn-type').value, multi = document.getElementById('cn-kind').value === 'multi';
    listEl.innerHTML = a.steps(t, multi).map(function (x) { return '<li>' + x + '</li>'; }).join('');
}
function connect_renderSteps() { if (_cn.app) _cnSteps(document.getElementById('cn-steps')); }
function connect_closeGuide() { var g = document.getElementById('arm-connect-guide'); if (g) g.hidden = true; }
async function connect_go() {
    var a = _CN_APPS[_cn.app];
    if (!a) return;
    var t = document.getElementById('cn-type').value;
    var multi = a.multi && document.getElementById('cn-kind').value === 'multi';
    if (multi && t === '86') { showStatus('Multisig with SafeKeep uses Native SegWit, Nested SegWit or Legacy.', 'error'); return; }
    _cn.pending = true;
    showState('state-armory');
    _cn.pending = false;
    var g = document.getElementById('arm-connect-guide');
    document.getElementById('arm-connect-title').textContent = 'Connecting ' + a.name;
    _cnSteps(document.getElementById('arm-connect-steps'));
    var fp = _dashv2Text('dash-fingerprint');
    var path = multi ? "m/48'/0'/0'/" + ({ '84': "2'", '49': "1'", '44': "0'" })[t] : "m/" + t + "'/0'/0'";
    document.getElementById('arm-connect-expect').textContent = /^[0-9a-f]{8}$/i.test(fp)
        ? a.name.charAt(0).toUpperCase() + a.name.slice(1) + ' should show fingerprint ' + fp.toLowerCase() + ' and path ' + path + '. If it shows something else, stop and check the address type and the passphrase.'
        : '';
    g.hidden = false;
    if (!a.format) { if (typeof skui_revealPanel === 'function') skui_revealPanel(g); return; }
    var fmt = _cnFormat(a, multi);
    document.getElementById('arm-derivation').value = t;
    document.getElementById('arm-wallet-type').value = multi ? 'multi' : 'single';
    document.getElementById('arm-key-format').value = fmt;
    var keyBox = document.getElementById('arm-xpub');
    if (keyBox) keyBox.textContent = '';   // so the wait below sees the freshly worked-out key
    arm_onConfigChange();
    // Seed Management works the key out after a short delay (and hides its QR
    // while it does): wait until the key box holds this app's format.
    var want = { key_origin: /^\[[0-9a-f]{8}\//i, bcur: /^UR:CRYPTO-ACCOUNT\//i, coldcard_json: /^\s*\{/, electrum_json: /^\s*\{/, descriptor_text: /^(wpkh|tr|sh|pkh|wsh)\(|^\[[0-9a-f]{8}\//i, slip132: /^[xyzXYZ]pub/ }[fmt];
    for (var i = 0; i < 60; i++) {
        await new Promise(function (r) { setTimeout(r, 150); });
        var txt = (document.getElementById('arm-xpub') || {}).textContent || '';
        if (want.test(txt)) break;
    }
    await new Promise(function (r) { setTimeout(r, 250); });
    var qr = document.getElementById('arm-xpub-qr');
    if (qr && qr.style.display !== 'none' && qr.style.display !== '') await arm_toggleXpubQR();
    if (a.file) {
        // A file-based app: point at Download JSON instead of a QR code.
        var dl = document.getElementById('arm-download-export-btn');
        if (dl) { dl.classList.add('cn-highlight'); setTimeout(function () { dl.classList.remove('cn-highlight'); }, 6000); }
        try { g.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) {}
        return;
    }
    await arm_toggleXpubQR();
    if (a.animate && typeof skqr_play === 'function') {
        await new Promise(function (r) { setTimeout(r, 300); });
        skqr_play(document.getElementById('arm-xpub-qr-canvas'));
    }
    // Steps first, the QR code right below them.
    await new Promise(function (r) { setTimeout(r, 400); });
    try { g.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) {}
}

