// ---- EXPORT ----

/** Scroll the PSBT Signer back to its top (the step bar, status and co-signing card). */
function _psbtScrollToTop() {
    const top = document.getElementById('state-psbt-signer');
    if (!top) return;
    // The Signer is a panel that scrolls by itself (overflow: auto, one
    // screen high). Scroll it, and anything around it that scrolled, back to
    // the top. (Not scrollIntoView: on this panel it scrolls the panel's own
    // contents instead.)
    for (let el = top; el; el = el.parentElement) {
        if (el.scrollTop > 0) {
            try { el.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) { el.scrollTop = 0; }
        }
    }
}

function _psbtShowExport(sigsAdded, isFinalized) {
    document.getElementById('psbt-phase-review').style.display = 'none';
    document.getElementById('psbt-phase-export').style.display = 'block';
    psbtSetStep(4);

    // Status message
    const statusEl = document.getElementById('psbt-export-status');
    if (isFinalized && _psbtRawTxHex) {
        statusEl.innerHTML = `<div class="psbt-alert success"><strong>Transaction finalized!</strong> Fully signed, ready to broadcast directly to the Bitcoin network.</div>`;
    } else if (isFinalized) {
        statusEl.innerHTML = `<div class="psbt-alert success"><strong>Transaction finalized!</strong> Fully signed, ready to broadcast from an online device.</div>`;
    } else {
        // sigsAdded counts one signature per input; say what it means for the
        // person (signers, not inputs). The co-signing card below has the count.
        const _st = _psbtSigningStatus(_psbtSignedBytes);
        const _need = _st && !_st.single ? Math.max(0, _st.required - _st.signed) : null;
        statusEl.innerHTML = `<div class="psbt-alert info"><strong>Your signature is added.</strong> ` +
            (_need ? (_need === 1 ? 'One more signature is needed' : _need + ' more signatures are needed') + ' before it can be broadcast.'
                   : 'It still needs more signatures before it can be broadcast. Pass it to the next signer.') + `</div>`;
    }

    // Show or hide the raw tx card
    const rawTxCard = document.getElementById('psbt-rawtx-card');
    const rawTxTransferBtn = document.getElementById('psbt-save-rawtx-transfer-btn');
    if (isFinalized && _psbtRawTxHex) {
        rawTxCard.style.display = '';
        rawTxTransferBtn.style.display = '';
        const textarea = document.getElementById('psbt-rawtx-hex');
        textarea.value = _psbtRawTxHex;
        const sizeEl = document.getElementById('psbt-rawtx-size');
        const byteLen = _psbtRawTxHex.length / 2;
        const vsize = Math.ceil(byteLen * 0.4 + byteLen * 0.6); // rough vsize estimate
        sizeEl.textContent = `${byteLen.toLocaleString()} bytes (${_psbtRawTxHex.length.toLocaleString()} hex chars)`;
    } else {
        rawTxCard.style.display = 'none';
        rawTxTransferBtn.style.display = 'none';
    }

    psbtShowStatus('', '');

    // Set default QR format. Task #142: default to Standard (Base64) —
    // the dominant ecosystem format (Sparrow / BlueWallet single-sig /
    // Electrum / Specter all import it natively) and what most users
    // arriving from a coordinator already expect. The Nunchuk Raw Hex
    // and Electrum Raw Hex variants remain one click away in the
    // dropdown for users with cameras that prefer alphanumeric encoding.
    // ...except that a large PSBT (e.g. one carrying full previous
    // transactions for a Trezor) makes a single Base64 QR too dense for a
    // webcam, so those start on animated UR instead (_psbtApplyAutoQrFormat).
    _psbtQrFormatUserChosen = false;
    _psbtApplyAutoQrFormat();

    // Generate QR code
    _psbtRenderQr();

    // Multisig co-signing card (Coldcard / another seed)
    _psbtUpdateCosignCard();
    // Where to look next. More signatures needed (a multisig transaction
    // partway through): the top, with the signature count and the next
    // signer's buttons (Coldcard, Trezor, Seed Vault seeds), and the QR code
    // must not pull the page down to itself. Fully signed: the QR code, which
    // the app scrolls to as for any QR code (skui_onQrDrawn).
    const _st = _psbtSigningStatus(_psbtSignedBytes);
    const _moreNeeded = !!(_st && !_st.complete);
    const _qr = document.getElementById('psbt-qr-canvas');
    if (_qr) _qr.dataset.skuiNoReveal = _moreNeeded ? '1' : '';
    if (_moreNeeded) _psbtScrollToTop();
}

// ===========================================================================
// MULTISIG CO-SIGNING — Export-step card: signature count, cosigners,
// "Sign with Coldcard" (USB, via SafeKeepOS.coldcardSign) and
// "Sign with another seed" (re-ingest the half-signed PSBT, Temporary Seed).
// ===========================================================================
let _psbtCosignBusy = false;
let _psbtCosignMessage = null;   // { kind: 'info'|'error'|'success', text }
let _psbtCosignConfirm = null;   // { text, yesLabel, resolve } — hardware mode "use this device?"

/**
 * Hardware-only mode: check a just-identified device against the
 * transaction's keys and, after the user confirms, pair it for this
 * session (the helper only signs with a paired device).
 * kind: 'trezor' | 'coldcard'; d: detect result ({ xfp, id_xpub | master_xpub }).
 * Returns { ok: true } or { ok: false, status, error }.
 */
async function _psbtHwConfirmAndPair(kind, d) {
    const os = window.SafeKeepOS;
    const name = kind === 'trezor' ? 'Trezor' : 'Coldcard';
    const st = _psbtSigningStatus(_psbtSignedBytes);
    const xfp = String((d && d.xfp) || '').toUpperCase();
    const c = st ? st.cosigners.find(x => x.fp === xfp) : null;
    // With a passphrase it is the Trezor's passphrase wallet that must be one of
    // the keys; its standard wallet (this fingerprint) needn't be. The helper checks.
    const viaPassphrase = kind === 'trezor' && _psbtTzPp.on;
    if (!c && !viaPassphrase) return { ok: false, status: 'wrong_device',
        error: 'This ' + name + ' (' + xfp + ') is not one of this transaction\'s keys. Nothing was signed.' };
    if (c && c.signed && !viaPassphrase) return { ok: false, status: 'already_signed',
        error: 'This ' + name + ' (' + xfp + ') has already signed this transaction. Plug in a different device.' };
    let current = null;
    try { current = kind === 'trezor' ? await os.trezorGetPairing() : await os.coldcardGetPairing(); } catch (_) {}
    if (current && current.xfp === xfp) return { ok: true };
    const yes = await new Promise(function (resolve) {
        _psbtCosignConfirm = { resolve: resolve, yesLabel: 'Use this ' + name,
            text: 'Found a ' + name + ' with fingerprint ' + xfp + (c ? ', one of this transaction\'s keys. ' : ' (its standard wallet; its passphrase wallet will be checked against this transaction\'s keys). ') +
                  'Use it to sign? It will be remembered only until this temporary session ends.' };
        _psbtCosignMessage = null;
        _psbtUpdateCosignCard();
    });
    if (!yes) return { ok: false, status: 'cancelled', error: 'Canceled. Nothing was signed.' };
    const r = kind === 'trezor' ? await os.trezorPair(xfp, d.id_xpub) : await os.coldcardPair(xfp, d.master_xpub);
    if (!r || !r.ok) return { ok: false, status: (r && r.status) || 'error', error: (r && r.error) || ('Could not use this ' + name + '.') };
    return { ok: true };
}

function _psbtHex(u8) {
    return Array.from(u8 || []).map(b => b.toString(16).padStart(2, '0')).join('');
}

function _psbtPartialSigPubkeys(ps) {
    if (!ps) return [];
    if (ps instanceof Map) return Array.from(ps.keys());
    if (Array.isArray(ps)) return ps.map(e => Array.isArray(e) ? e[0] : (e && (e.pubkey || e.pubKey))).filter(Boolean);
    return [];
}

/**
 * Multisig signing status of a PSBT, or null if it is not a plain
 * m-of-n CHECKMULTISIG spend (single-sig, taproot, mixed, unparseable).
 * { required, signed, complete, cosigners: [{ fp: 'ABCD1234', signed }] }
 * "signed" = fewest signatures on any input; a cosigner counts as signed
 * only if it has signed every input.
 */
function _psbtMultisigStatus(bytes) {
    const btcLib = window.BtcMath?.btcSigner;
    if (!btcLib || !bytes) return null;
    let tx;
    try { tx = btcLib.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK }); } catch (e) { return null; }
    if (!tx.inputs.length) return null;
    let required = null, minSigs = Infinity;
    const cos = new Map();
    for (const inp of tx.inputs) {
        const ws = inp.witnessScript || inp.redeemScript;
        if (!ws || ws.length < 3 || ws[ws.length - 1] !== 0xae) return null;
        const m = ws[0] - 0x50;
        if (m < 1 || m > 16) return null;
        if (required === null) required = m; else if (required !== m) return null;
        const sigPubs = new Set(_psbtPartialSigPubkeys(inp.partialSig).map(_psbtHex));
        const finalized = (inp.finalScriptWitness && inp.finalScriptWitness.length) ||
                          (inp.finalScriptSig && inp.finalScriptSig.length);
        minSigs = Math.min(minSigs, finalized ? m : sigPubs.size);
        _psbtGetDerivEntries(inp.bip32Derivation).forEach(d => {
            const fp = ((d.fingerprint >>> 0).toString(16)).toUpperCase().padStart(8, '0');
            const signed = !!finalized || (!!d.pubKey && sigPubs.has(_psbtHex(d.pubKey)));
            cos.set(fp, (cos.has(fp) ? cos.get(fp) : true) && signed);
        });
    }
    const signed = minSigs === Infinity ? 0 : minSigs;
    return { required, signed, complete: signed >= required,
             cosigners: Array.from(cos, ([fp, s]) => ({ fp, signed: s })) };
}

/**
 * Single-signature signing status of a PSBT, or null if it isn't one.
 * Every input must spend one key (no multisig script) and name that key's
 * origin (bip32Derivation, or tapBip32Derivation for Taproot). Same shape
 * as _psbtMultisigStatus, as a 1-of-1: { required: 1, signed: 0|1,
 * complete, single: true, cosigners: [{ fp, signed }] }. "signed" means
 * every input is signed; a key counts as signed if all its inputs are.
 */
function _psbtSingleSigStatus(bytes) {
    const btcLib = window.BtcMath?.btcSigner;
    if (!btcLib || !bytes) return null;
    let tx;
    try { tx = btcLib.Transaction.fromPSBT(bytes, { network: PSBT_NETWORK }); } catch (e) { return null; }
    if (!tx.inputs.length) return null;
    const cos = new Map();
    let allSigned = true;
    for (const inp of tx.inputs) {
        const ws = inp.witnessScript;
        if (ws && ws.length && ws[ws.length - 1] === 0xae) return null;                 // a multisig input
        if (inp.redeemScript && inp.redeemScript.length && inp.redeemScript[inp.redeemScript.length - 1] === 0xae) return null;
        const entries = _psbtGetDerivEntries(inp.bip32Derivation).concat(_psbtGetDerivEntries(inp.tapBip32Derivation));
        const fps = Array.from(new Set(entries.map(d => ((d.fingerprint >>> 0).toString(16)).toUpperCase().padStart(8, '0'))));
        if (fps.length !== 1) return null;                                                 // no key named, or more than one
        const finalized = (inp.finalScriptWitness && inp.finalScriptWitness.length) || (inp.finalScriptSig && inp.finalScriptSig.length);
        const signed = !!finalized || !!inp.tapKeySig || _psbtPartialSigPubkeys(inp.partialSig).length > 0;
        if (!signed) allSigned = false;
        cos.set(fps[0], (cos.has(fps[0]) ? cos.get(fps[0]) : true) && signed);
    }
    const signed = allSigned ? 1 : 0;
    return { required: 1, signed, complete: !!allSigned, single: true,
             cosigners: Array.from(cos, ([fp, s]) => ({ fp, signed: s })) };
}

