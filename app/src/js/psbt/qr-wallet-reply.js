// ===========================================================================
// QR HARDWARE WALLETS — signatures coming back by QR code (or file)
// ===========================================================================
// SeedSigner sends back only its signatures, Krux a shortened transaction.
// Neither can be reviewed again on its own, and needn't be: the transaction
// they belong to is the one reviewed here. The reply is untrusted. It must be
// for the very same unsigned transaction, and nothing is taken from it except
// signatures that cover the whole transaction (SIGHASH_ALL) and are proven
// valid for a key in that input's own multisig script.

let _psbtPending = null;   // { bytes, name, via }: the multisig transaction being co-signed

function _psbtRememberPending() {
    if (!_psbtSignedBytes) return;     // between steps (a Seed Vault seed signing)
    const ok = _psbtMultisigStatus(_psbtSignedBytes) && !_psbtDetectV2(_psbtSignedBytes);
    _psbtPending = ok ? { bytes: _psbtSignedBytes, name: _psbtLoadedFilename || 'transaction.psbt', via: _psbtIngestVia } : null;
}

/** Walk a v0 PSBT → { unsignedTx, ends: [offset of each input map's terminator] }, or null. */
function _psbtWalkInputs(b, nInputs) {
    if (!b || b.length < 6 || b[0] !== 0x70 || b[1] !== 0x73 || b[2] !== 0x62 || b[3] !== 0x74 || b[4] !== 0xff) return null;
    let off = 5, unsignedTx = null;
    const ends = [];
    for (let map = 0; map <= nInputs; map++) {
        for (;;) {
            const k = _psbtReadVarint(b, off);
            if (!k) return null;
            if (k.value === 0) { if (map > 0) ends.push(off); off = k.next; break; }
            const v = _psbtReadVarint(b, k.next + k.value);
            if (!v || v.next + v.value > b.length) return null;
            if (map === 0 && k.value === 1 && b[k.next] === 0x00) unsignedTx = b.slice(v.next, v.next + v.value);
            off = v.next + v.value;
        }
    }
    return unsignedTx ? { unsignedTx: unsignedTx, ends: ends } : null;
}

/**
 * Add a reply's valid signatures to `base`.
 * → { status: 'merged', bytes, added: [fingerprints] }, or status 'different'
 *   (another transaction), 'bad' (a signature that isn't valid), 'have'
 *   (nothing new) or 'none' (no signatures in it).
 */
function _psbtMergeReply(base, reply) {
    const M = window.BtcMath || {}, btc = M.btcSigner, secp = M.secp256k1;
    let tx, rx, wb, wr;
    try {
        tx = btc.Transaction.fromPSBT(base, { network: PSBT_NETWORK });
        rx = btc.Transaction.fromPSBT(reply, { network: PSBT_NETWORK });
        wb = _psbtWalkInputs(base, tx.inputsLength);
        wr = _psbtWalkInputs(reply, rx.inputsLength);
    } catch (_) { return { status: 'different' }; }
    if (!wb || !wr || _skHex(wb.unsignedTx) !== _skHex(wr.unsignedTx)) return { status: 'different' };

    const inserts = [], fps = new Set();
    let found = 0, bad = 0, added = 0;
    for (let i = 0; i < tx.inputsLength; i++) {
        const inp = tx.getInput(i), rin = rx.getInput(i), sigs = [];
        (rin.partialSig || []).forEach(function (e) { sigs.push({ pub: _skHex(e[0]), sig: e[1] }); });
        // A device may finish the inputs instead: its signatures are in there.
        (rin.finalScriptWitness || []).forEach(function (el) { if (_psbtLooksDer(el)) sigs.push({ sig: el }); });
        if (rin.finalScriptSig && rin.finalScriptSig.length) {
            try { btc.Script.decode(rin.finalScriptSig).forEach(function (el) { if (_psbtLooksDer(el)) sigs.push({ sig: el }); }); } catch (_) {}
        }
        inserts.push([]);
        if (!sigs.length) continue;
        found += sigs.length;
        const prev = inp.witnessUtxo || (inp.nonWitnessUtxo && inp.nonWitnessUtxo.outputs[inp.index]);
        let it, hash, keys;
        try {
            it = btc.getInputType(inp, true);
            hash = it.txType === 'segwit' ? tx.preimageWitnessV0(i, it.lastScript, 1, prev.amount) : tx.preimageLegacy(i, it.lastScript, 1);
            keys = btc.Script.decode(it.lastScript).filter(function (x) { return x instanceof Uint8Array && (x.length === 33 || x.length === 65); });
        } catch (_) { bad += sigs.length; continue; }
        const have = new Set(_psbtPartialSigPubkeys(inp.partialSig).map(_skHex));
        sigs.forEach(function (s) {
            const der = s.sig.subarray(0, s.sig.length - 1);
            const key = s.sig[s.sig.length - 1] !== 1 ? null : keys.find(function (k) {
                if (s.pub && s.pub !== _skHex(k)) return false;
                try { return secp.verify(der, hash, k, { prehash: false, format: 'der', lowS: false }); } catch (_) { return false; }
            });
            if (!key) { bad++; return; }
            const hex = _skHex(key);
            if (have.has(hex)) return;
            have.add(hex);
            added++;
            inserts[i].push({ key: key, sig: s.sig });
            const d = (inp.bip32Derivation || []).find(function (e) { return _skHex(e[0]) === hex; });
            if (d) fps.add((d[1].fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0'));
        });
    }
    if (bad) return { status: 'bad' };
    if (!found) return { status: 'none' };
    if (!added) return { status: 'have' };

    // Write each one as a PSBT_IN_PARTIAL_SIG record at the end of its input's
    // map. Every byte already in the transaction stays as it is.
    const parts = [];
    let from = 0;
    inserts.forEach(function (list, i) {
        parts.push(base.slice(from, wb.ends[i]));
        from = wb.ends[i];
        list.forEach(function (r) {
            parts.push(new Uint8Array([r.key.length + 1, 0x02]), r.key, new Uint8Array([r.sig.length]), r.sig);
        });
    });
    parts.push(base.slice(from));
    const out = new Uint8Array(parts.reduce(function (n, x) { return n + x.length; }, 0));
    let off = 0;
    parts.forEach(function (x) { out.set(x, off); off += x.length; });
    return { status: 'merged', bytes: out, added: Array.from(fps) };
}

/** The finished transaction's hex if `bytes` holds every signature it needs, all of them valid; else null. */
function _psbtFinalTxHex(bytes) {
    const st = _psbtSigningStatus(bytes);
    if (!st || !st.complete) return null;
    const chk = _psbtCheckSignatures(bytes);
    if (!chk || !chk.valid || chk.invalid.length || chk.unchecked) return null;
    try {
        const tx = window.BtcMath.btcSigner.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK });
        if (!tx.isFinal) tx.finalize();
        return _skHex(tx.extract());
    } catch (e) { console.log('[PSBT] Could not finish the transaction: ' + e.message); return null; }
}

/** Only signatures: no input says which coin it spends or whose key signs. */
function _psbtIsSignaturesOnly(bytes) {
    try {
        const tx = window.BtcMath.btcSigner.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK });
        let sigs = 0;
        for (let i = 0; i < tx.inputsLength; i++) {
            const p = tx.getInput(i);
            if (p.witnessUtxo || p.nonWitnessUtxo || (p.bip32Derivation || []).length || (p.tapBip32Derivation || []).length) return false;
            if ((p.partialSig || []).length || p.tapKeySig || (p.finalScriptWitness || []).length) sigs++;
        }
        return sigs > 0;
    } catch (_) { return false; }
}

/** True if `bytes` was a co-signer's reply and has been dealt with. */
function _psbtTakeReply(bytes) {
    const scanning = _psbtCameraTarget === 'reply';
    if (scanning) _psbtCameraTarget = 'psbt';
    const p = _psbtPending;
    const r = p ? _psbtMergeReply(p.bytes, bytes) : { status: 'different' };
    if (r.status === 'merged') { _psbtApplyReply(p, r); return true; }
    const only = !scanning && _psbtIsSignaturesOnly(bytes);
    if (!scanning && !only) return false;
    const text = {
        different: scanning
            ? 'That\u2019s a different transaction from the one on this screen. Nothing changed. Check that the device signed this transaction, then scan again.'
            : 'This holds only signatures, not the transaction they belong to. Load that transaction here first and sign it, then scan these again. Or give them to the wallet that made the transaction.',
        bad: 'A signature in that reply isn\u2019t valid for this transaction, so SafeKeep didn\u2019t use any of it. Nothing changed. Sign again on the device, then scan again.',
        have: 'SafeKeep already has the signatures in that reply. To add another one, sign with a different key.',
        none: 'That reply has no signature in it. Approve the transaction on the device, then scan the QR code it shows afterward.',
    }[r.status];
    if (scanning) _psbtReplyStatus('error', text); else psbtShowStatus(text, 'error');
    return true;
}

function _psbtApplyReply(p, r) {
    _psbtIngestGeneration++;    // drop a load still in progress
    psbtReplyClose();
    psbtStopCameraScan();
    _psbtSignedBytes = r.bytes;
    _psbtLoadedBytes = r.bytes;
    _psbtLoadedFilename = p.name;
    _psbtIngestVia = p.via;
    _psbtOriginalV2Bytes = null;
    _psbtNonceShowAnyway = false;   // new signatures: check them afresh
    try { _psbtFlashSaved = null; _psbtFlashOutStatus('', ''); } catch (_) {}
    _psbtRawTxHex = _psbtFinalTxHex(r.bytes);
    const st = _psbtMultisigStatus(r.bytes);
    const who = r.added.length ? ' (' + r.added.join(', ') + ')' : '';
    _psbtCosignMessage = { kind: 'success', text: 'Signature added' + who + '. ' + (st && st.complete
        ? 'All required signatures are present \u2014 ' + _psbtTakeItBack()
        : 'More signatures are still needed.') };
    document.getElementById('psbt-phase-ingest').style.display = 'none';
    _psbtShowExport(0, !!_psbtRawTxHex);
    if (st && !st.complete) {
        const statusEl = document.getElementById('psbt-export-status');
        const need = st.required - st.signed;
        if (statusEl) statusEl.replaceChildren(_psbtEl('div', { class: 'psbt-alert info' },
            (need === 1 ? 'One more signature is needed' : need + ' more signatures are needed') + ' before it can be broadcast.'));
    }
}

function _psbtReplyButton() {
    return _psbtEl('button', { type: 'button', class: 'skb-btn', id: 'psbt-cosign-qr-btn', onclick: psbtReplyOpen }, 'Sign with a QR hardware wallet');
}

function _psbtReplyStatus(kind, text) {
    const el = document.getElementById('psbt-reply-status');
    if (el) el.replaceChildren(...(text ? [_psbtEl('div', { class: 'psbt-alert ' + kind }, text)] : []));
}

function psbtReplyOpen() {
    const card = document.getElementById('psbt-reply-card');
    if (!card || _psbtCosignBusy) return;
    _psbtReplyStatus('', '');
    card.style.display = '';
    // These devices have low-resolution cameras: show the animated UR code,
    // for this transaction only (the wallet picked below stays as it is).
    if (_psbtQrFormat !== 'ur') {
        const sel = document.getElementById('psbt-qr-format');
        if (sel) sel.value = 'ur';
        psbtQrFormatChange('ur');
    }
    skui_revealPanel(card);
}

function psbtReplyScan() {
    _psbtReplyStatus('', '');
    return psbtStartCameraScan(true);
}

function psbtReplyClose() {
    const card = document.getElementById('psbt-reply-card');
    if (card) card.style.display = 'none';
    _psbtReplyStatus('', '');
    if (_psbtCameraTarget === 'reply') psbtCancelCameraScan();
}

async function psbtCosignColdcard() {
    const os = window.SafeKeepOS;
    if (_psbtCosignBusy || !_psbtSignedBytes || !os || typeof os.coldcardSign !== 'function') return;
    const before = _psbtSigningStatus(_psbtSignedBytes);
    psbtReplyClose();
    _psbtCosignBusy = 'coldcard';
    if (_psbtHwMode) {
        _psbtCosignMessage = { kind: 'info', text: 'Looking for the Coldcard… (plugged in, unlocked with its PIN, USB turned on)' };
        await _psbtUpdateCosignCard();
        let d = null;
        try { d = await os.coldcardDetect(); } catch (e) { d = { ok: false, error: String(e && e.message || e) }; }
        const p = (d && d.ok) ? await _psbtHwConfirmAndPair('coldcard', d) : d;
        if (!p || !p.ok) {
            _psbtCosignBusy = false;
            _psbtCosignMessage = { kind: (p && p.status === 'cancelled') ? 'info' : 'error', text: (p && p.error) || 'No Coldcard found.' };
            await _psbtUpdateCosignCard();
            return;
        }
    }
    _psbtCosignMessage = { kind: 'info',
        text: 'Approve on your Coldcard: compare the amount and destination address on its screen with your wallet, then press ✓ (or X to decline). SafeKeep is waiting…' };
    await _psbtUpdateCosignCard();
    let r;
    try { r = await os.coldcardSign(_psbtSignedBytes); }
    catch (e) { r = { ok: false, error: 'Unexpected error: ' + (e && e.message ? e.message : e) }; }
    _psbtCosignBusy = false;

    if (r && r.ok && r.psbtBytes) {
        const after = _psbtSigningStatus(r.psbtBytes);
        if (after && before && after.signed > before.signed) {
            _psbtSignedBytes = r.psbtBytes;
            _psbtRawTxHex = null;
            _psbtCosignMessage = { kind: 'success', text: after.complete
                ? 'The Coldcard signed. All required signatures are present — ' + _psbtTakeItBack()
                : 'The Coldcard signed. More signatures are still needed.' };
            const statusEl = document.getElementById('psbt-export-status');
            if (statusEl && after.complete) {
                statusEl.textContent = '';
                statusEl.appendChild(_psbtEl('div', { class: 'psbt-alert success' },
                    'Fully signed (' + after.signed + ' of ' + after.required + '). Pass it to Sparrow or another online coordinator to broadcast.'));
            }
            _psbtApplyAutoQrFormat();
            _psbtRenderQr();
        } else {
            _psbtCosignMessage = { kind: 'error',
                text: 'The Coldcard returned the transaction without adding a signature. Nothing changed.' };
        }
    } else {
        _psbtCosignMessage = { kind: 'error', text: (r && r.error) || 'The Coldcard did not sign.' };
    }
    await _psbtUpdateCosignCard();
}

// The seed used by psbtDoSign for one Seed Vault signature ('seedvault' key source).
let _psbtCosignVaultSeed = null;   // { mnemonic, name, fp } while signing, else null

/**
 * Sign the half-signed transaction with a Seed Vault seed, without leaving
 * the signed screen or changing the seed in use. The transaction is loaded
 * again and signed by psbtDoSign, so every check runs as for any signature;
 * the seed's words are never shown, and are dropped right after.
 */
async function psbtCosignSeedVault(fp) {
    if (_psbtCosignBusy || !_psbtSignedBytes) return;
    const os = window.SafeKeepOS;
    let entry = null;
    try { entry = (await os.loadSeedVault() || []).find(function (e) { return e.fingerprint.toUpperCase() === fp; }); } catch (_) {}
    if (!entry) {
        _psbtCosignMessage = { kind: 'error', text: 'That seed is no longer in the Seed Vault.' };
        await _psbtUpdateCosignCard();
        return;
    }
    const before = _psbtSigningStatus(_psbtSignedBytes);
    const bytes = _psbtSignedBytes, name = _psbtLoadedFilename || 'transaction.psbt', via = _psbtIngestVia;
    psbtReplyClose();
    _psbtCosignBusy = 'seedvault:' + fp;
    _psbtCosignMessage = { kind: 'info', text: 'Signing with ' + entry.name + '\u2026' };
    await _psbtUpdateCosignCard();
    _psbtStopQrAnimation();
    const prevSource = _psbtKeySource;
    let ok = false;
    try {
        _psbtSignedBytes = null;
        _psbtRawTxHex = null;
        await _psbtIngestComplete(bytes, name, via);
        _psbtCosignVaultSeed = { mnemonic: entry.mnemonic, name: entry.name, fp: fp };
        _psbtKeySource = 'seedvault';
        _psbtCosignBusy = false;
        await psbtDoSign();
        const after = _psbtSigningStatus(_psbtSignedBytes);
        // The last signature makes the signer finalize the transaction, which
        // then no longer lists signatures (no status): that's success too.
        const finalized = !after && !!_psbtSignedBytes && !!_psbtRawTxHex;
        ok = finalized || !!(after && before && after.signed > before.signed);
        if (finalized) {
            const statusEl = document.getElementById('psbt-export-status');
            if (statusEl) statusEl.insertBefore(_psbtEl('div', { class: 'psbt-alert success', id: 'psbt-sv-signed-note' },
                entry.name + '\u2019s seed signed: all required signatures are present. ' + _psbtTakeItBack().replace(/^./, function (c) { return c.toUpperCase(); })), statusEl.firstChild);
        } else if (ok) {
            _psbtCosignMessage = { kind: 'success', text: entry.name + '\u2019s seed signed. ' +
                (after.complete ? 'All required signatures are present \u2014 ' + _psbtTakeItBack() : 'More signatures are still needed.') };
        }
    } finally {
        _psbtCosignVaultSeed = null;
        entry = null;
        _psbtKeySource = prevSource;
        _psbtCosignBusy = false;
    }
    if (!ok && _psbtSignedBytes) {
        // psbtDoSign ran but added nothing (an error there is shown on its own).
        _psbtCosignMessage = { kind: 'error', text: 'That seed added no signature: it may not be one of this transaction\u2019s keys. Nothing else changed.' };
    }
    await _psbtUpdateCosignCard();
}

async function psbtCosignAnotherSeed() {
    if (_psbtCosignBusy || !_psbtSignedBytes) return;
    const bytes = _psbtSignedBytes;
    const name = _psbtLoadedFilename || 'transaction.psbt';
    _psbtCosignMessage = null;
    psbtReplyClose();
    _psbtStopQrAnimation();
    _psbtWipeTempSeed();
    document.getElementById('psbt-phase-export').style.display = 'none';
    const card = document.getElementById('psbt-cosign-card');
    if (card) { card.style.display = 'none'; card.textContent = ''; }
    _psbtSignedBytes = null;
    _psbtRawTxHex = null;
    await _psbtIngestComplete(bytes, name, 'file');
    psbtSetKeySource('temp');
    psbtShowStatus('Half-signed transaction loaded. Enter the next co-signer\'s seed under Temporary Seed, then sign.', 'info');
}

