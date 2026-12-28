/** Multisig status, or for a single-signature spend its 1-of-1 status. */
// ---- Signature and nonce check (NONCE_CHECK_DESIGN.md) ----
// Every signature in a transaction, whoever made it (SafeKeep, a Coldcard,
// a Trezor, a cosigner's wallet), is checked against the transaction, and
// the nonces (ECDSA r, Schnorr R) are compared per key: one key with one
// nonce on two DIFFERENT messages gives that key's private key away. The
// same signature on the same message (RFC 6979 / BIP-340 re-signing) is fine.
// Read-only: changes nothing in the transaction.

function _skHex(b) { let s = ''; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; }

/** DER ECDSA signature (no sighash byte) → r as minimal hex, or null. */
function _psbtDerR(der) {
    if (!der || der.length < 8 || der[0] !== 0x30 || der[2] !== 0x02) return null;
    const rl = der[3];
    if (4 + rl > der.length) return null;
    let r = der.subarray(4, 4 + rl), i = 0;
    while (i < r.length - 1 && r[i] === 0) i++;
    return _skHex(r.subarray(i));
}

function _psbtLooksDer(b) { return b instanceof Uint8Array && b.length >= 9 && b.length <= 73 && b[0] === 0x30 && b[1] === b.length - 3; }

/**
 * Check every signature in a PSBT (partial or finalized).
 * → { checked, valid, invalid: [{input, fp}], reused: [{fp, key, inputs}],
 *     unchecked, records: [{key, r, m}] }   (null if it can't be parsed)
 * records: one per valid signature (key hex, nonce hex, message hex), for
 * the history across transactions.
 */
function _psbtCheckSignatures(bytes) {
    const M = window.BtcMath || {};
    const btc = M.btcSigner, secp = M.secp256k1, schnorr = M.schnorr;
    if (!btc || !secp || !schnorr || !bytes) return null;
    let tx;
    try { tx = btc.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK }); } catch (_) { return null; }
    const n = tx.inputsLength;
    const res = { checked: 0, valid: 0, invalid: [], reused: [], unchecked: 0, records: [] };
    const fpOf = (inp, pub) => {
        const ph = _skHex(pub);
        for (const [pk, d] of (inp.bip32Derivation || [])) if (_skHex(pk) === ph) return (d.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
        for (const [pk, d] of (inp.tapBip32Derivation || [])) {
            if (_skHex(pk) === ph || (inp.tapInternalKey && _skHex(inp.tapInternalKey) === _skHex(pk) && pub.length === 32))
                return (d.der.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
        }
        return '';
    };
    let prevOuts = null;    // Taproot needs every input's previous output
    try {
        prevOuts = [];
        for (let i = 0; i < n; i++) {
            const p = tx.getInput(i);
            prevOuts.push(p.witnessUtxo || (p.nonWitnessUtxo && p.nonWitnessUtxo.outputs[p.index]));
            if (!prevOuts[i]) { prevOuts = null; break; }
        }
    } catch (_) { prevOuts = null; }
    const seen = [];   // { key, r, m, input, fp }
    const note = (ok, input, key, r, m, fp) => {
        res.checked++;
        if (!ok) { res.invalid.push({ input, fp }); return; }
        res.valid++;
        seen.push({ key, r, m, input, fp });
    };
    for (let i = 0; i < n; i++) {
        let inp;
        try { inp = tx.getInput(i); } catch (_) { continue; }
        const prev = prevOuts ? prevOuts[i] : (inp.witnessUtxo || (inp.nonWitnessUtxo && inp.nonWitnessUtxo.outputs[inp.index]));
        if (!prev) { if (inp.partialSig || inp.tapKeySig || inp.finalScriptWitness || inp.finalScriptSig) res.unchecked++; continue; }
        let first;
        try { first = btc.OutScript.decode(prev.script); } catch (_) { first = { type: 'unknown' }; }

        // ---- Taproot (Schnorr) ----
        if (first.type === 'tr') {
            const outKey = prev.script.subarray(2, 34);
            const sigs = [];   // { sig, key, leaf? }
            if (inp.tapKeySig) sigs.push({ sig: inp.tapKeySig, key: outKey });
            if (inp.tapScriptSig) for (const [k, s] of inp.tapScriptSig) sigs.push({ sig: s, key: k.pubKey, leaf: true });
            if (!inp.tapKeySig && !inp.tapScriptSig && inp.finalScriptWitness && inp.finalScriptWitness.length === 1)
                sigs.push({ sig: inp.finalScriptWitness[0], key: outKey });
            for (const s of sigs) {
                if (!prevOuts || (s.sig.length !== 64 && s.sig.length !== 65)) { res.unchecked++; continue; }
                const ht = s.sig.length === 65 ? s.sig[64] : 0;
                const sig64 = s.sig.subarray(0, 64);
                const fp = fpOf(inp, inp.tapInternalKey && !s.leaf ? inp.tapInternalKey : s.key);
                const msgs = [];
                try {
                    if (!s.leaf) msgs.push(tx.preimageWitnessV1(i, prevOuts.map((p) => p.script), ht, prevOuts.map((p) => p.amount)));
                    else for (const [, sv] of (inp.tapLeafScript || [])) {
                        const script = sv.subarray(0, -1), ver = sv[sv.length - 1];
                        msgs.push(tx.preimageWitnessV1(i, prevOuts.map((p) => p.script), ht, prevOuts.map((p) => p.amount), undefined, script, ver));
                    }
                } catch (_) { res.unchecked++; continue; }
                const m = msgs.find((h) => { try { return schnorr.verify(sig64, h, s.key); } catch (_) { return false; } });
                note(!!m, i, 'x' + _skHex(s.key), _skHex(sig64.subarray(0, 32)), m ? _skHex(m) : '', fp);
            }
            continue;
        }

        // ---- ECDSA (legacy, nested and native SegWit) ----
        // Gather (pubkey?, sig) pairs, partial or finalized.
        const pairs = [];
        const view = Object.assign({}, inp);
        for (const [pk, s] of (inp.partialSig || [])) pairs.push({ pub: pk, sig: s });
        const cand = [];   // candidate pubkeys for finalized signatures
        const loose = [];
        if (inp.finalScriptWitness && inp.finalScriptWitness.length) {
            const w = inp.finalScriptWitness;
            const last = w[w.length - 1];
            if (first.type === 'wsh' || (first.type === 'sh' && !(last && last.length === 33))) view.witnessScript = view.witnessScript || last;
            w.forEach((el) => { if (_psbtLooksDer(el)) loose.push(el); else if (el.length === 33 || el.length === 65) cand.push(el); });
        }
        if (inp.finalScriptSig && inp.finalScriptSig.length) {
            try {
                const items = btc.Script.decode(inp.finalScriptSig).filter((x) => x instanceof Uint8Array);
                if (first.type === 'sh' && items.length) view.redeemScript = view.redeemScript || items[items.length - 1];
                items.forEach((el) => { if (_psbtLooksDer(el)) loose.push(el); else if (el.length === 33 || el.length === 65) cand.push(el); });
            } catch (_) {}
        }
        let it;
        try { it = btc.getInputType(view, true); } catch (_) { if (pairs.length || loose.length) res.unchecked += pairs.length + loose.length; continue; }
        // Public keys inside the script that signatures may belong to.
        try { btc.Script.decode(it.lastScript).forEach((x) => { if (x instanceof Uint8Array && (x.length === 33 || x.length === 65)) cand.push(x); }); } catch (_) {}
        for (const el of loose) pairs.push({ pub: null, sig: el });
        const msgFor = (ht) => {
            let script = it.lastScript;
            if (it.last.type === 'wpkh') script = btc.OutScript.encode({ type: 'pkh', hash: it.last.hash });
            return it.txType === 'segwit' ? tx.preimageWitnessV0(i, script, ht, prev.amount) : tx.preimageLegacy(i, script, ht);
        };
        for (const p of pairs) {
            const der = p.sig.subarray(0, p.sig.length - 1), ht = p.sig[p.sig.length - 1];
            let h;
            try { h = msgFor(ht); } catch (_) { res.unchecked++; continue; }
            const tryPub = (pub) => { try { return secp.verify(der, h, pub, { prehash: false, format: 'der', lowS: false }); } catch (_) { return false; } };
            let pub = p.pub && tryPub(p.pub) ? p.pub : null;
            if (!pub && !p.pub) pub = cand.find(tryPub) || null;
            const shown = pub || p.pub;
            note(!!pub, i, shown ? _skHex(shown) : '', _psbtDerR(der) || '', _skHex(h), shown ? fpOf(inp, shown) : '');
        }
    }
    // Same key, same nonce, different message.
    const byKey = new Map();
    for (const s of seen) {
        if (!s.key || !s.r) continue;
        res.records.push({ key: s.key, r: s.r, m: s.m, fp: s.fp });
        const k = s.key + '|' + s.r;
        const list = byKey.get(k) || [];
        if (!list.some((x) => x.m === s.m)) list.push(s);
        byKey.set(k, list);
    }
    for (const list of byKey.values()) {
        if (list.length > 1) res.reused.push({ fp: list[0].fp, key: list[0].key, inputs: [...new Set(list.map((x) => x.input))] });
    }
    return res;
}


// ---- Signature check on screen, and the history across transactions ----
// The history keeps, per valid signature seen, three 16-byte tags (key,
// nonce, message), never the key, nonce, transaction or amounts themselves.
// It lives in the vault (settings/signature-history.json, so Encrypted
// Backup's Application Settings carry it); memory only in a Temporary Session.
let _psbtSigHistory = null;          // [[k, r, m], ...]; null until loaded
let _psbtSigHistoryPart = false;     // the vault's history couldn't be read: try again next time
let _psbtNonceShowAnyway = false;    // "Show it anyway" pressed for this transaction
const _PSBT_SIG_HISTORY_MAX = 5000;
const _PSBT_HEAVY_KEY = 20;          // signatures by one key before the address-reuse note

function _psbtSigTag(label, hex) {
    const u = window.BtcMath && window.BtcMath.schnorr && window.BtcMath.schnorr.utils;
    const bytes = new Uint8Array((hex.match(/../g) || []).map((h) => parseInt(h, 16)));
    return _skHex(u.taggedHash('SafeKeep/' + label, bytes).subarray(0, 16));
}

async function _psbtLoadSigHistory() {
    if (_psbtSigHistory && !_psbtSigHistoryPart) return _psbtSigHistory;
    let list = [];
    try {
        const os = window.SafeKeepOS;
        if (os && typeof os.loadSignatureHistory === 'function') list = (await os.loadSignatureHistory()) || [];
    } catch (_) { list = []; }
    if (!_psbtSigHistory || _psbtSigHistoryPart) {
        const os = window.SafeKeepOS, seen = _psbtSigHistory || [];
        list = Array.isArray(list) ? list : [];
        _psbtSigHistoryPart = !!(os && os.vaultListUnreadable && os.vaultListUnreadable('signatures'));
        const have = new Set(seen.map((h) => h.join()));
        _psbtSigHistory = list.filter((h) => !have.has(h.join())).concat(seen);
    }
    return _psbtSigHistory;
}

/** Tag this check's signatures; compare with the history; remember the new ones. */
function _psbtSigHistoryCompare(res) {
    const hist = _psbtSigHistory || [];
    const tagged = res.records.map((x) => ({ k: _psbtSigTag('sig-key', x.key), r: _psbtSigTag('sig-nonce', x.r), m: _psbtSigTag('sig-msg', x.m), fp: x.fp }));
    const before = [], heavy = [];
    const seenFp = new Set();
    // This transaction's own messages per key and nonce: a match with one of
    // them is this transaction seen again, not an earlier one.
    const own = new Map();
    for (const t of tagged) { const k = t.k + t.r; if (!own.has(k)) own.set(k, new Set()); own.get(k).add(t.m); }
    for (const t of tagged) {
        const mine = own.get(t.k + t.r);
        if (hist.some((h) => h[0] === t.k && h[1] === t.r && !mine.has(h[2])) && !seenFp.has('b' + t.k)) { seenFp.add('b' + t.k); before.push({ fp: t.fp }); }
    }
    const fresh = tagged.filter((t) => !hist.some((h) => h[0] === t.k && h[1] === t.r && h[2] === t.m));
    const all = hist.concat(fresh.map((t) => [t.k, t.r, t.m]));
    const counted = new Set();
    for (const t of tagged) {
        if (counted.has(t.k)) continue;
        counted.add(t.k);
        const n = new Set(all.filter((h) => h[0] === t.k).map((h) => h[2])).size;
        if (n >= _PSBT_HEAVY_KEY) heavy.push({ fp: t.fp, count: n });
    }
    return { before, heavy, fresh: fresh.map((t) => [t.k, t.r, t.m]) };
}

function _psbtRememberSigs(fresh) {
    if (!fresh || !fresh.length) return;
    let list = (_psbtSigHistory || []).concat(fresh);
    if (list.length > _PSBT_SIG_HISTORY_MAX) list = list.slice(list.length - _PSBT_SIG_HISTORY_MAX);
    _psbtSigHistory = list;
    try {
        const os = window.SafeKeepOS;
        if (os && typeof os.saveSignatureHistory === 'function') os.saveSignatureHistory(list).catch(() => {});
    } catch (_) {}
}

function _psbtKeyName(fp) {
    if (!fp) return 'One of the keys';
    const mine = _psbtVaultFingerprint();
    return 'Key ' + fp + (mine && fp === mine ? ' (the seed in use here)' : '');
}

function _psbtInputList(ins) {
    const nums = ins.map((i) => i + 1);
    return 'parts ' + (nums.length === 2 ? nums[0] + ' and ' + nums[1] : nums.slice(0, -1).join(', ') + ' and ' + nums[nums.length - 1]);
}

/** Run the check on `bytes` and show it: where = 'review' or 'export'. */
async function _psbtShowSigCheck(where, bytes) {
    const box = document.getElementById(where === 'review' ? 'psbt-sigcheck-review' : 'psbt-sigcheck-export');
    if (!box) return null;
    box.innerHTML = '';
    document.querySelectorAll('.psbt-sigcheck-row').forEach((el) => el.remove());
    const res = _psbtCheckSignatures(bytes);
    const card = document.getElementById('psbt-sendback-card');
    if (!res) { if (card && where === 'export') card.style.display = ''; return null; }
    await _psbtLoadSigHistory();
    const h = _psbtSigHistoryCompare(res);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    let html = '';
    for (const x of res.reused) {
        html += `<div class="psbt-alert error psbt-sigcheck-reused"><strong>&#9888; Don&rsquo;t send this transaction.</strong> ` +
            `${esc(_psbtKeyName(x.fp))} signed ${esc(_psbtInputList(x.inputs))} of it with the same secret number (nonce). ` +
            `Anyone who sees both signatures can work out that key&rsquo;s private key. Nothing has been broadcast yet, so nothing is lost. ` +
            `Move this wallet&rsquo;s coins to a new wallet, without the device that made these signatures, before using it again.</div>`;
    }
    for (const x of h.before) {
        if (res.reused.some((y) => y.fp === x.fp)) continue;
        html += `<div class="psbt-alert error psbt-sigcheck-reused"><strong>&#9888; Don&rsquo;t send this transaction.</strong> ` +
            `${esc(_psbtKeyName(x.fp))} used the same secret number (nonce) in an earlier transaction SafeKeep saw, for a different payment. ` +
            `If that earlier transaction was broadcast, anyone can work out this key&rsquo;s private key: move this wallet&rsquo;s coins to a new wallet now, ` +
            `without the device that made these signatures.</div>`;
    }
    for (const x of res.invalid) {
        html += `<div class="psbt-alert warning psbt-sigcheck-invalid"><strong>A signature doesn&rsquo;t match this transaction</strong> ` +
            `(part ${x.input + 1}${x.fp ? ', key ' + esc(x.fp) : ''}). The network would reject it, so SafeKeep won&rsquo;t finalize that part. ` +
            `Sign it again, and if it happens again with the same device, stop using it until you know why.</div>`;
    }
    const danger = res.reused.length || h.before.length;
    if (where === 'export' && card) {
        const hold = danger && !_psbtNonceShowAnyway;
        card.style.display = hold ? 'none' : '';
        if (danger) {
            html += hold
                ? `<details class="psbt-fold" id="psbt-nonce-advanced"><summary>Advanced</summary><div class="psbt-fold__body">` +
                  `<p class="psbt-quiet-note">The QR code and the file buttons are held back, because sending this transaction is what gives the key away. ` +
                  `Show them only to keep a record or report the problem.</p>` +
                  `<button type="button" class="skb-btn btn-secondary" onclick="psbtNonceShowAnyway()">Show it anyway</button></div></details>`
                : `<p class="psbt-quiet-note">Shown anyway. Don&rsquo;t broadcast it.</p>`;
        }
    }
    for (const x of h.heavy) {
        html += `<p class="psbt-quiet-note psbt-sigcheck-heavy">${esc(_psbtKeyName(x.fp))} has made ${x.count} signatures in transactions SafeKeep has seen, ` +
            `which usually means one address used again and again. A new address for each payment limits what a flaw in any signing device could expose.</p>`;
    }
    box.innerHTML = html;
    // The quiet line: under Review's Details, or under the signed screen's status.
    if (res.checked) {
        const text = res.valid === res.checked
            ? `${res.checked} of ${res.checked} valid, ${danger ? 'a reused nonce found' : 'no reused nonces'}`
            : `${res.valid} of ${res.checked} valid, ${danger ? 'a reused nonce found' : 'no reused nonces'}`;
        // All valid and no reuse: a green check in front, so it's easy to spot.
        const ok = res.valid === res.checked && !danger;
        const okMark = () => { const t = document.createElement('span'); t.className = 'psbt-sigcheck-ok'; t.setAttribute('aria-hidden', 'true'); t.textContent = '\u2713 '; return t; };
        const det = where === 'review' && document.querySelector('#psbt-review-fee details.psbt-details');
        if (det) {
            const row = document.createElement('div');
            row.className = 'psbt-review-row psbt-sigcheck-row';
            row.innerHTML = '<span class="psbt-review-label">Signatures checked</span><span class="psbt-review-value"></span>';
            if (ok) row.lastChild.appendChild(okMark());
            row.lastChild.appendChild(document.createTextNode(text));
            det.appendChild(row);
        } else {
            const p = document.createElement('p');
            p.className = 'psbt-quiet-note psbt-sigcheck-row';
            if (ok) p.appendChild(okMark());
            p.appendChild(document.createTextNode('Signatures checked: ' + text + '.'));
            box.appendChild(p);
        }
    }
    _psbtRememberSigs(h.fresh);
    return res;
}

function psbtNonceShowAnyway() {
    _psbtNonceShowAnyway = true;
    _psbtShowSigCheck('export', _psbtSignedBytes);
}
window.psbtNonceShowAnyway = psbtNonceShowAnyway;

function _psbtSigningStatus(bytes) {
    return _psbtMultisigStatus(bytes) || _psbtSingleSigStatus(bytes);
}

/** True if every input carries its full previous transaction (the Trezor needs these). */
function _psbtHasPrevTxs(bytes) {
    const btcLib = window.BtcMath?.btcSigner;
    if (!btcLib || !bytes) return true;
    try {
        const tx = btcLib.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK });
        return tx.inputs.every(inp => !!inp.nonWitnessUtxo);
    } catch (e) { return true; }
}
const _PSBT_TREZOR_PREVTX_NOTE =
    'The Trezor can\'t sign this one: it needs the full previous transaction for each coin being spent, ' +
    'and this transaction doesn\'t include them (wallets often leave them out of QR codes to keep them short). ' +
    'In your wallet, save the transaction as a file and load that file here instead. The Coldcard can sign it either way.';

function _psbtVaultFingerprint() {
    try {
        const fp = window.SeedSession?.get()?.fingerprint || window.SafeKeepOS?.getFingerprint() || '';
        return String(fp).toUpperCase();
    } catch (_) { return ''; }
}

function _psbtEl(tag, attrs, text) {
    const el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(k => {
        if (k === 'style') el.style.cssText = attrs[k];
        else if (k === 'onclick') el.addEventListener('click', attrs[k]);
        else el.setAttribute(k, attrs[k]);
    });
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
}

