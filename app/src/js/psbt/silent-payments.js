/**
// ============================================================
//  SILENT PAYMENTS (BIP-352 / BIP-375) OUTPUT VERIFICATION GATE
//
//  Phase 1 (single-signer): the signer controls every input, so it can
//  independently re-derive each Silent Payment output and prove the on-chain
//  Taproot scriptPubKey is the one the recipient's sp1... address actually
//  produces. A malicious coordinator that swaps the real Taproot output for
//  an attacker's address (while showing the victim's sp1... in the SP info
//  field) is caught here and signing is hard-blocked.
//
//  SECURITY POSTURE: fail-closed. If an SP output is present but we cannot
//  fully re-derive it with this seed (e.g. a foreign input we don't hold the
//  key for — a multi-party / future-phase case), we BLOCK rather than warn.
// ============================================================

// (The silent-payment HRP is resolved inline inside _psbtVerifySilentPayments
// as a local const, so it cannot be affected by inline-script minification.)

/**
 * Derive the input private key this seed contributes to the BIP-352 input
 * sum, for a single PSBT input. Returns { privKey:Uint8Array(32), isTaproot }
 * ONLY when the reconstructed scriptPubKey byte-matches the input's actual
 * scriptPubKey — i.e. when we have *proven* control of the input. Any other
 * outcome (foreign input, missing/relative derivation, unsupported script
 * type, script-path taproot) returns null so the caller fails closed.
 *
 * Supported (Phase 2): P2WPKH (0014), P2TR key-path (5120), P2PKH (76a914).
 */
/**
 * Recover the SP-tweaked spending key of a Silent Payment INPUT (P2TR keyed by
 * B_spend + t_k·G, signaled with the proprietary 0x1f / 0x20 PSBT input
 * fields). Used when a transaction has BOTH an SP input AND an SP output
 * ("SP → SP"): the standard matcher in _psbtDeriveInputKeyForSP only looks at
 * bip32 / tap derivation entries, but an SP input has neither — only the
 * proprietary fields — so without this helper the BIP-352 input-key sum can't
 * include the SP input and the derive-and-fill aborts.
 *
 * Accepts both source shapes the rest of the signer uses:
 *   • downgradePSBTv2 "synth"  : src.synth.witnessUtxo.script + src.keep[]
 *     where each kv has { key:Uint8Array (prefixed by the keytype byte), value }.
 *   • btc-signer parsed input  : src.witnessUtxo.script + src.unknown[]
 *     where each entry is [ {type, key}, value ].
 *
 * Returns { privKey:32B, isTaproot:true } on success, null otherwise. The
 * isTaproot flag makes SP.sumInputPrivateKeys apply BIP-341 parity exactly as
 * for a normal taproot input. Validated end-to-end in test-sp-to-sp.mjs.
 */
function _psbtTryRecoverSpInputKey(masterKey, src, idx) {
    // Each non-success path console.logs a specific reason so a failed run can
    // be diagnosed at a glance (which check killed it for which input). Return
    // shape is unchanged: { privKey, isTaproot:true } on success, null on miss.
    const tag = '[PSBT] SP-recover input ' + (((typeof idx === 'number') ? idx : -1) + 1) + ':';
    if (!src) { console.log(tag, 'src null'); return null; }
    const SP = window.SilentPayments;
    if (!SP || !SP._internal) { console.log(tag, 'SilentPayments module unavailable'); return null; }
    const I = SP._internal;

    let script = null;
    let propIter = null;
    let propSource = '?';
    if (src.synth && src.synth.witnessUtxo) {
        script = src.synth.witnessUtxo.script;
        propIter = (src.keep || []).map(kv => ({
            type: kv.key && kv.key.length ? kv.key[0] : -1,
            key:  kv.key && kv.key.length > 1 ? kv.key.slice(1) : new Uint8Array(0),
            val:  kv.value,
        }));
        propSource = 'synth.keep[' + (src.keep || []).length + ']';
    } else if (src.witnessUtxo) {
        script = src.witnessUtxo.script;
        propIter = (src.unknown || []).map(pair => ({
            type: pair && pair[0] && typeof pair[0].type === 'number' ? pair[0].type : -1,
            key:  pair && pair[0] && pair[0].key ? pair[0].key : new Uint8Array(0),
            val:  pair ? pair[1] : null,
        }));
        propSource = 'parsed.unknown[' + (src.unknown || []).length + ']';
    } else {
        console.log(tag, 'no witnessUtxo on src (need synth.witnessUtxo or witnessUtxo)');
        return null;
    }
    if (!script) { console.log(tag, 'witnessUtxo.script missing'); return null; }
    if (script.length !== 34 || script[0] !== 0x51 || script[1] !== 0x20) {
        console.log(tag, 'not a P2TR scriptPubKey (length=' + script.length + ', first byte=0x' + script[0].toString(16) + ') — not an SP input');
        return null;
    }

    let baseSpendPub = null, fpPath = null, tweak = null;
    for (const pf of propIter) {
        if (pf.type === 0x1f) { baseSpendPub = pf.key; fpPath = pf.val; }
        else if (pf.type === 0x20) { tweak = pf.val; }
    }
    if (!fpPath && !tweak) {
        console.log(tag, 'no SP proprietary fields in ' + propSource + ' (0x1f and 0x20 both absent) — not an SP input');
        return null;
    }
    if (!fpPath) { console.log(tag, '0x20 tweak present but 0x1f (base spend pubkey + fp/path) missing — malformed SP input'); return null; }
    if (!tweak)  { console.log(tag, '0x1f base spend pubkey present but 0x20 tweak missing — malformed SP input');   return null; }
    if (tweak.length !== 32) { console.log(tag, '0x20 tweak length ' + tweak.length + ' bytes, expected 32'); return null; }
    if (fpPath.length < 4 || (fpPath.length - 4) % 4 !== 0) {
        console.log(tag, '0x1f value length ' + fpPath.length + ' is not 4 (fp) + N*4 (LE path) — malformed');
        return null;
    }

    // big-endian fp in the 0x1f value; 0x00000000 = wildcard
    const entryFp = ((fpPath[0] << 24) | (fpPath[1] << 16) | (fpPath[2] << 8) | fpPath[3]) >>> 0;
    const myFpNum = (masterKey.fingerprint >>> 0);
    if (entryFp !== myFpNum && entryFp !== 0x00000000) {
        console.log(tag, 'fp 0x' + entryFp.toString(16).padStart(8, '0') + ' != mine 0x' + myFpNum.toString(16).padStart(8, '0') + ' (and not wildcard) — input belongs to a different seed');
        return null;
    }

    // little-endian uint32 path components after the 4-byte fp
    const path = [];
    for (let o = 4; o + 4 <= fpPath.length; o += 4) {
        path.push(((fpPath[o]) | (fpPath[o+1] << 8) | (fpPath[o+2] << 16) | (fpPath[o+3] << 24)) >>> 0);
    }
    let child = masterKey;
    try { for (const c of path) child = child.deriveChild(c); }
    catch (e) { console.log(tag, 'BIP-32 derivation along the 0x1f path failed: ' + (e && e.message)); return null; }
    if (!child.privateKey) { console.log(tag, 'derived child has no private key (xpub-only seed?)'); return null; }
    // Sanity-check derived pubkey vs the 0x1f base spend pubkey.
    if (baseSpendPub && baseSpendPub.length === 33) {
        const dp = child.publicKey;
        let same = dp.length === baseSpendPub.length;
        if (same) for (let i = 0; i < dp.length; i++) if (dp[i] !== baseSpendPub[i]) { same = false; break; }
        if (!same) { console.log(tag, 'derived pubkey != 0x1f base spend pubkey — the fp matched but the path leads to a different child (probably a sibling SP wallet under the same seed)'); return null; }
    } else if (baseSpendPub) {
        console.log(tag, '0x1f base spend pubkey is ' + baseSpendPub.length + ' bytes, expected 33 — skipping sanity check');
    }

    // d = (b_spend + t_k) mod n  (no extra BIP-341 taptweak)
    const d = I.modN(I.bytesToNumberBE(child.privateKey) + I.bytesToNumberBE(tweak));
    if (d === 0n) { console.log(tag, '(b_spend + t_k) mod n == 0 — refusing to sign with the zero key'); return null; }
    const dBytes = I.numberToBytesBE(d, 32);
    // Confirm d·G matches the input's P2TR output key — fail closed otherwise.
    const dXonly = I.G.multiply(d).toBytes(true).slice(1);
    const outXonly = script.slice(2, 34);
    for (let i = 0; i < 32; i++) if (dXonly[i] !== outXonly[i]) {
        console.log(tag, 'd*G x-only does not match the P2TR output key — tweak or base key mismatch (input cannot be spent by this seed)');
        return null;
    }
    return { privKey: dBytes, isTaproot: true };
}

// One-line summary of an input's shape for the "could not derive" diagnostic.
// Accepts either a downgrade synth wrapper ({ synth, keep, ... }) or a
// btc-signer parsed input. Shows script type, derivation-entry counts, and
// the set of keytypes present (so you can see e.g. whether 0x1f/0x20 made it
// through, or whether the input is just standard P2WPKH with bip32).
function _psbtSummarizeInputForDiag(src) {
    if (!src) return '(null input)';
    const synth = src.synth || src;
    const script = synth.witnessUtxo && synth.witnessUtxo.script;
    let scriptType;
    if (!script) scriptType = 'NO_WITNESS_UTXO';
    else if (script.length === 22 && script[0] === 0x00 && script[1] === 0x14) scriptType = 'P2WPKH';
    else if (script.length === 34 && script[0] === 0x51 && script[1] === 0x20) scriptType = 'P2TR';
    else if (script.length === 25 && script[0] === 0x76 && script[1] === 0xa9) scriptType = 'P2PKH';
    else if (script.length === 23 && script[0] === 0xa9) scriptType = 'P2SH';
    else if (script.length === 34 && script[0] === 0x00 && script[1] === 0x20) scriptType = 'P2WSH';
    else scriptType = 'unknown(len=' + script.length + ',first=0x' + script[0].toString(16) + ')';

    const b32 = (synth.bip32Derivation || []).length;
    const tb32 = (synth.tapBip32Derivation || []).length;
    let keepTypes;
    if (Array.isArray(src.keep)) {
        keepTypes = src.keep.map(kv => '0x' + (kv.key && kv.key.length ? kv.key[0].toString(16).padStart(2, '0') : '??')).join(',');
    } else if (Array.isArray(src.unknown)) {
        keepTypes = src.unknown.map(pair => '0x' + (pair && pair[0] && typeof pair[0].type === 'number' ? pair[0].type.toString(16).padStart(2, '0') : '??')).join(',');
    } else {
        keepTypes = '(no keep/unknown array)';
    }
    return scriptType + ', bip32=' + b32 + ', tapBip32=' + tb32 + ', proprietary=[' + (keepTypes || '(none)') + ']';
}

function _psbtDeriveInputKeyForSP(btcLib, masterKey, myFingerprint, inp) {
    try {
        const SP = window.SilentPayments;
        if (!SP || !masterKey) return null;
        const script = (inp.witnessUtxo && inp.witnessUtxo.script)
            ? inp.witnessUtxo.script
            : null;
        if (!script) return null; // no witnessUtxo → can't confirm script (fail closed)

        let type = null;
        if (script.length === 22 && script[0] === 0x00 && script[1] === 0x14) type = 'wpkh';
        else if (script.length === 34 && script[0] === 0x51 && script[1] === 0x20) type = 'tr';
        else if (script.length === 25 && script[0] === 0x76 && script[1] === 0xa9 &&
                 script[2] === 0x14 && script[23] === 0x88 && script[24] === 0xac) type = 'pkh';
        else return null; // unsupported input type for Phase 2

        const entries = (type === 'tr')
            ? _psbtGetDerivEntries(inp.tapBip32Derivation)
            : _psbtGetDerivEntries(inp.bip32Derivation);
        if (!entries.length) return null;

        // Prefer entries whose fingerprint matches ours (or the wildcard);
        // fall back to all entries (the script byte-match below is the final
        // arbiter, so a wrong path simply fails to match and we move on).
        const mine = entries.filter(e => {
            const fp = _psbtNormalizeFp(e.fingerprint);
            return fp === myFingerprint || fp === PSBT_WILDCARD_FP;
        });
        const tryList = mine.length ? mine : entries;

        for (const e of tryList) {
            if (!e.path || !e.path.length) continue;
            let child;
            try {
                child = masterKey;
                for (const component of e.path) child = child.deriveChild(component);
            } catch (_) { continue; }
            if (!child || !child.privateKey) continue;

            if (type === 'tr') {
                // Internal key → BIP-86 tweaked output key.
                const dOut = SP.tweakTaprootPrivKey(child.privateKey);
                const I = SP._internal;
                const xonly = I.Point.BASE
                    .multiply(I.modN(I.bytesToNumberBE(dOut)))
                    .toBytes(true).slice(1);
                const sc = new Uint8Array(34);
                sc[0] = 0x51; sc[1] = 0x20; sc.set(xonly, 2);
                if (_psbtScriptsEqual(sc, script)) return { privKey: dOut, isTaproot: true };
            } else {
                const expScript = _psbtExpectedScript(btcLib, child.publicKey, type);
                if (expScript && _psbtScriptsEqual(expScript, script)) {
                    return { privKey: child.privateKey, isTaproot: false };
                }
            }
        }
        return null;
    } catch (e) {
        return null;
    }
}

/**
 * Verify every Silent Payment output in the PSBT against this seed.
 *
 * @returns one of:
 *   { ok:false, fatal:true, reason }                     // block; can't verify
 *   { ok:true, results: Map<outIdx, {verified, spAddress, taprootAddr,
 *       expectedHex, actualHex, reason}> }
 */
function _psbtVerifySilentPayments(tx, masterKey, myFingerprint, spMap) {
    const SP = window.SilentPayments;
    if (!SP) return { ok: false, fatal: true, reason: 'Silent Payments module not loaded — cannot verify SP output.' };
    if (!masterKey) return { ok: false, fatal: true, reason: 'No seed is loaded, so the Silent Payment output cannot be independently verified.' };
    const btcLib = window.BtcMath && window.BtcMath.btcSigner;
    const I = SP._internal;

    // 1. Sum every input private key + collect outpoints.
    const inputs = [];
    const outpoints = [];
    if (!tx.inputs || tx.inputs.length === 0) {
        return { ok: false, fatal: true, reason: 'PSBT has no inputs to derive the Silent Payment shared secret from.' };
    }
    for (let i = 0; i < tx.inputs.length; i++) {
        const inp = tx.inputs[i];
        if (!inp.txid || inp.index === undefined || inp.index === null) {
            return { ok: false, fatal: true, reason: 'Input ' + (i + 1) + ' is missing its outpoint — cannot compute the Silent Payment input hash.' };
        }
        outpoints.push({ txid: I.bytesToHex(inp.txid), vout: inp.index >>> 0 });
        // SP -> SP: an SP input carries the proprietary 0x1f/0x20 fields (no
        // standard derivation). Recover its tweaked spending key first; fall
        // through to the regular BIP-32 matcher for ordinary inputs.
        let k = _psbtTryRecoverSpInputKey(masterKey, inp, i);
        if (!k) {
            k = _psbtDeriveInputKeyForSP(btcLib, masterKey, myFingerprint, inp);
            if (!k) console.log('[PSBT] Standard BIP-32 derive input ' + (i + 1) + ' (verify): returned null — input is not ours');
        }
        if (!k) {
            const summary = _psbtSummarizeInputForDiag(inp);
            return {
                ok: false, fatal: true,
                reason: 'Could not re-derive the key for input ' + (i + 1) + ' from this seed. ' +
                        'Input shape: ' + summary + '. ' +
                        'Every input must belong to this wallet to verify a Silent Payment output ' +
                        '(single-signer only in this version). Signing is blocked. ' +
                        'See the [PSBT] console lines above for the per-check failure reason.'
            };
        }
        inputs.push(k);
    }

    let aSum, inputHashScalar;
    try {
        aSum = SP.sumInputPrivateKeys(inputs);
        inputHashScalar = SP.computeInputHash(outpoints, aSum.sumPubkey).inputHashScalar;
    } catch (e) {
        return { ok: false, fatal: true, reason: 'Silent Payment shared-secret setup failed: ' + e.message };
    }

    // 2. Derive each SP output and byte-compare against the actual scriptPubKey.
    // Silent-payment HRP for the active network ('sp' mainnet, 'tsp'
    // testnet/signet, 'sprt' regtest), computed inline as a local const so it
    // cannot be affected by inline-script minification of top-level helpers.
    const _spHrp = (PSBT_NETWORK && PSBT_NETWORK.bech32 === 'bc') ? 'sp'
        : (PSBT_NETWORK && PSBT_NETWORK.bech32 === 'bcrt') ? 'sprt' : 'tsp';
    const results = new Map();
    const kByScan = new Map();
    const sortedIdx = Array.from(spMap.keys()).sort((a, b) => a - b);
    for (const outIdx of sortedIdx) {
        const value = spMap.get(outIdx);
        let info, expected, spAddress = '', taprootAddr = '';
        try {
            info = SP.parseSpOutInfo(value); // validates points; throws if malformed
            spAddress = SP.encodeSilentPaymentAddress(info.scanKey, info.spendKey, _spHrp);
        } catch (e) {
            results.set(outIdx, { verified: false, spAddress: '(malformed SP info)', taprootAddr: '', expectedHex: '', actualHex: '', reason: 'Malformed PSBT_OUT_SP_V0_INFO: ' + e.message });
            continue;
        }
        const scanHex = I.bytesToHex(info.scanKey);
        const k = kByScan.get(scanHex) || 0;
        kByScan.set(scanHex, k + 1);
        try {
            const ss = SP.computeEcdhSharedSecret(inputHashScalar, aSum.aScalar, info.scanKey);
            expected = SP.deriveOutputScript(ss, info.spendKey, k).scriptPubKey;
        } catch (e) {
            results.set(outIdx, { verified: false, spAddress, taprootAddr: '', expectedHex: '', actualHex: '', reason: 'SP derivation error: ' + e.message });
            continue;
        }
        const actual = (tx.outputs[outIdx] && tx.outputs[outIdx].script) || null;
        const verified = _psbtScriptsEqual(expected, actual);
        try {
            if (actual) taprootAddr = btcLib.Address(PSBT_NETWORK).encode(btcLib.OutScript.decode(actual));
        } catch (_) {}
        results.set(outIdx, {
            verified, spAddress, taprootAddr,
            expectedHex: I.bytesToHex(expected),
            actualHex: actual ? I.bytesToHex(actual) : '(none)',
            reason: verified ? null : 'Derived Taproot output does NOT match the scriptPubKey in this PSBT.'
        });
    }
    return { ok: true, results };
}

