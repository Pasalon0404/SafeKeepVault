/* ---- Show an address (redesign 2026-11) ----
   The next receive address of a wallet as a large QR code. SafeKeep is
   offline, so "next" means the one after the last address shown here for
   that wallet, kept in the vault by the Receive Watcher
   (SafeKeepOS.load/saveReceiveIndex; settings/receive-index.json).
   Within one session, reopening shows the same address again: only "New
   address" moves on, so opening the screen many times can't push
   addresses past a wallet app's look-ahead (gap limit, usually 20).
   Wallet ids hold no keys: "seed:<fingerprint>:<type>" or
   "saved:<descriptor checksum>". */
var _rcv = { wallets: [], cur: null, index: 0, map: {}, session: {} };
var _RCV_TYPES = [
    ['84', 'Native SegWit (bc1q…)'], ['86', 'Taproot (bc1p…)'],
    ['49', 'Nested SegWit (3…)'], ['44', 'Legacy (1…)']
];
async function rcv_open() {
    showState('state-receive');
    try { await rcv_init(); } catch (e) { rcv_showEmpty('Couldn’t prepare addresses: ' + (e && e.message ? e.message : e)); }
}
function rcv_showEmpty(msg) {
    var main = document.getElementById('rcv-main'), empty = document.getElementById('rcv-empty');
    if (main) main.hidden = true;
    if (empty) { empty.hidden = false; empty.textContent = msg; }
}
async function rcv_init() {
    var wallets = [];
    var mnemonic = window.SeedSession && window.SeedSession.get ? (window.SeedSession.get() || {}).mnemonic : '';
    if (mnemonic) {
        var pp = window.SafeKeepOS && window.SafeKeepOS.getPassphrase ? (window.SafeKeepOS.getPassphrase() || '') : '';
        var seedBytes = await window.BtcMath.bip39.mnemonicToSeed(mnemonic, pp);
        _RCV_TYPES.forEach(function (t) {
            var d = _descSingleSig(seedBytes, t[0]);
            var r = _wrecParseDescriptor(d.descriptor);
            if (!r.ok || r.addressNote) return;
            wallets.push({ id: 'seed:' + d.fingerprint + ':' + t[0], label: 'This seed' + (pp ? ' (passphrase)' : '') + ' · ' + t[1], parsed: r });
        });
        // Silent Payment (BIP-352): one reusable sp1q address, worked out as
        // Output Descriptor does (m/352'/0'/0'/1'/0 scan, /0'/0 spend). Only
        // public keys are needed for the address.
        try {
            var spw = _rcvSilentPayment(seedBytes);
            if (spw) wallets.push({ id: 'sp:' + spw.fingerprint, sp: true, address: spw.address, fingerprint: spw.fingerprint,
                label: 'This seed' + (pp ? ' (passphrase)' : '') + ' · Silent Payment (sp1q\u2026)' });
        } catch (e) { console.warn('[receive] Silent Payment address:', e && e.message); }
    }
    if (typeof _savedWalletsLoading !== 'undefined' && _savedWalletsLoading) { try { await _savedWalletsLoading; } catch (_) {} }
    (typeof _savedWallets !== 'undefined' ? _savedWallets : []).forEach(function (w) {
        var r = _savedWalletParse(w.descriptor);
        if (!r.parsed) return;
        var cs = (String(w.descriptor).match(/#([0-9a-z]{8})\s*$/i) || [])[1] || desc_checksum(_savedWalletBody(w.descriptor));
        if (r.parsed.kind === 'sp') {
            // A saved Silent Payment wallet: its one static address.
            if (r.parsed.firstAddress) wallets.push({ id: 'saved:' + cs, sp: true, address: r.parsed.firstAddress,
                fingerprint: ((r.parsed.keys && r.parsed.keys[0] && r.parsed.keys[0].fingerprint) || ''),
                label: w.name + ' \u00b7 Silent Payment' });
            return;
        }
        wallets.push({ id: 'saved:' + cs, label: w.name + ' · ' + _savedWalletSummary(r.parsed), parsed: r.parsed });
    });
    _rcv.wallets = wallets;
    var sel = document.getElementById('rcv-wallet');
    sel.innerHTML = '';
    wallets.forEach(function (w) { var o = document.createElement('option'); o.value = w.id; o.textContent = w.label; sel.appendChild(o); });
    if (!wallets.length) { rcv_showEmpty('Load a seed, or save a wallet in Output Descriptor, to show its addresses.'); return; }
    document.getElementById('rcv-main').hidden = false;
    document.getElementById('rcv-empty').hidden = true;
    try { _rcv.map = await window.SafeKeepOS.loadReceiveIndex(); } catch (_) { _rcv.map = {}; }
    var keep = _rcv.cur && wallets.some(function (w) { return w.id === _rcv.cur.id; }) ? _rcv.cur.id : wallets[0].id;
    sel.value = keep;
    rcv_selectWallet(keep);
}
/* This seed's Silent Payment address (mainnet), or null without the module. */
function _rcvSilentPayment(seedBytes) {
    var SP = window.SilentPayments, HDKey = window.BtcMath && window.BtcMath.HDKey;
    if (!SP || !HDKey) return null;
    var root = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
    var scan = root.derive("m/352'/0'/0'/1'/0"), spend = root.derive("m/352'/0'/0'/0'/0");
    return { address: SP.encodeSilentPaymentAddress(scan.publicKey, spend.publicKey),
             fingerprint: root.fingerprint.toString(16).padStart(8, '0') };
}

/* A Silent Payment wallet has one reusable address: no numbers, no New address. */
function _rcvShowStatic(w) {
    _rcv.index = 0;
    _rcv.address = w.address;
    var addrEl = document.getElementById('rcv-addr');
    if (addrEl) { addrEl.style.color = ''; addrEl.innerHTML = _descRecvGroups(w.address); }
    document.getElementById('rcv-num').textContent = 'Silent Payment address';
    document.getElementById('rcv-path').textContent = 'BIP-352 \u00b7 reusable' + (w.fingerprint ? ' \u00b7 ' + w.fingerprint.toUpperCase() : '');
    document.getElementById('rcv-note').textContent = 'Use this same address for every payment. Each payment still lands at its own, unlinkable address on the blockchain, so there is no need for a new one. The sender\u2019s wallet must support Silent Payments (sp1q addresses).';
    var canvas = document.getElementById('rcv-qr');
    if (canvas && window.QRCode) QRCode.toCanvas(canvas, w.address, { width: 300, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
}

function rcv_selectWallet(id) {
    var w = _rcv.wallets.filter(function (x) { return x.id === id; })[0];
    if (!w) return;
    _rcv.cur = w;
    var newBtn = document.getElementById('rcv-new-btn'), more = document.getElementById('rcv-more');
    if (newBtn) newBtn.hidden = !!w.sp;
    if (more) more.hidden = !!w.sp;
    if (w.sp) { try { _rcvShowStatic(w); } catch (e) { rcv_show(0); } return; }
    var idx;
    if (_rcv.session[id] !== undefined) idx = _rcv.session[id];
    else { idx = _rcv.map[id] !== undefined ? _rcv.map[id] + 1 : 0; _rcv.session[id] = idx; rcv_record(id, idx); }
    rcv_show(idx);
}
function rcv_record(id, idx) {
    if (_rcv.map[id] !== undefined && _rcv.map[id] >= idx) return;
    _rcv.map[id] = idx;
    var save = window.SafeKeepOS && window.SafeKeepOS.saveReceiveIndex;
    if (save) save(Object.assign({}, _rcv.map)).then(function (r) {
        if (r && !r.saved) console.warn('[receive] position not stored:', r.error);
    });
}
/* Receive address #idx of wallet w. Its own key cache per wallet: never
   Output Descriptor's (_descRecv.nodes), which belongs to the descriptor
   shown there. */
function rcv_addressAt(w, idx) {
    if (!w.nodes) w.nodes = _descChainNodes(w.parsed.keys, 0);
    var pubs = w.nodes.map(function (n) { return n.deriveChild(idx).publicKey; });
    return _wrecAddressFromPubkeys(w.parsed.kind, w.parsed.sorted, w.parsed.msM, pubs);
}
function rcv_show(idx) {
    try { _rcvShow(idx); }
    catch (e) {
        _rcv.address = '';
        var a = document.getElementById('rcv-addr');
        if (a) { a.textContent = e && e.message ? e.message : String(e); a.style.color = 'var(--skb-danger)'; }
        var c = document.getElementById('rcv-qr');
        if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
    }
}
function _rcvShow(idx) {
    var w = _rcv.cur;
    _rcv.index = idx;
    var addrEl0 = document.getElementById('rcv-addr'); if (addrEl0) addrEl0.style.color = '';
    var addr = rcv_addressAt(w, idx);
    // Safety net: address #0 must equal the one the descriptor parser works out.
    if (idx === 0 && w.parsed.firstAddress && addr !== w.parsed.firstAddress) throw new Error('Address check failed: this wallet\u2019s first address doesn\u2019t match. Nothing is shown.');
    _rcv.address = addr;
    var last = _rcv.map[w.id];
    document.getElementById('rcv-num').textContent = 'Address #' + idx;
    // Keep the number box on the address shown, so its arrows step from
    // here (left alone while it is being typed in).
    var _goto = document.getElementById('rcv-goto');
    if (_goto && document.activeElement !== _goto) _goto.value = String(idx);
    document.getElementById('rcv-addr').innerHTML = _descRecvGroups(addr);
    var fps = w.parsed.keys.map(function (k) { return (k.fingerprint || '????????').toUpperCase(); }).join(', ');
    document.getElementById('rcv-path').textContent = 'Receive path 0/' + idx + ' · ' + (w.parsed.isMulti ? w.parsed.msM + '-of-' + w.parsed.msN + ' multisig' : 'single-sig') + ' · ' + fps;
    document.getElementById('rcv-note').textContent = idx === 0 && last === 0
        ? 'The first address of this wallet. Next time SafeKeep starts, it offers #1.'
        : 'SafeKeep last showed #' + (last !== undefined ? last : idx) + ' for this wallet. Your wallet app may already have used some addresses; it shows the same ones under Receive.';
    var canvas = document.getElementById('rcv-qr');
    if (canvas && window.QRCode) QRCode.toCanvas(canvas, addr, { width: 300, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
}
function rcv_new() {
    if (!_rcv.cur || _rcv.cur.sp) return;
    var id = _rcv.cur.id;
    var next = Math.max(_rcv.map[id] !== undefined ? _rcv.map[id] : -1, _rcv.index) + 1;
    _rcv.session[id] = next;
    rcv_record(id, next);
    rcv_show(next);
}
function rcv_goto() {
    clearTimeout(_rcvGotoTimer);
    if (_rcv.cur && _rcv.cur.sp) return;
    var v = String((document.getElementById('rcv-goto') || {}).value || '').trim();
    if (!/^\d+$/.test(v) || +v > 2147483647) { showStatus('Enter an address number from 0 up.', 'error'); return; }
    if (_rcv.cur && parseInt(v, 10) === _rcv.index && _rcv.address) return;
    rcv_show(parseInt(v, 10));
}
/* Typing or the arrows: show that address as soon as the number settles
   (a short pause, so typing 12 doesn't flash #1). An empty or partial
   entry is left alone instead of raising an error. */
var _rcvGotoTimer = null;
function rcv_gotoLive() {
    clearTimeout(_rcvGotoTimer);
    if (_rcv.cur && _rcv.cur.sp) return;
    _rcvGotoTimer = setTimeout(function () {
        var v = String((document.getElementById('rcv-goto') || {}).value || '').trim();
        if (!/^\d+$/.test(v) || +v > 2147483647) return;
        if (_rcv.cur && parseInt(v, 10) === _rcv.index && _rcv.address) return;
        rcv_show(parseInt(v, 10));
    }, 250);
}
function rcv_copy() {
    if (!_rcv.address || !navigator.clipboard) return;
    navigator.clipboard.writeText(_rcv.address).then(function () { showStatus('Address copied.', 'success'); },
        function () { showStatus('Copy failed.', 'error'); });
}

