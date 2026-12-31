// ---- The outputs an input spends (amount + script) ----
// A segwit input's witnessUtxo is used as given: segwit signatures commit to
// the amount being spent. A legacy input carries the whole previous
// transaction (nonWitnessUtxo) instead, and a legacy signature does NOT
// commit to amounts, so a PSBT could claim a bigger input and hide part of
// the fee. The previous transaction is used only if it really is the one
// the input's txid names. btc-signer skips that check when the previous
// transaction isn't "final" (unsigned inputs), which a forged one can be.

/* True when the input's nonWitnessUtxo hashes to its txid. */
function _psbtNonWitnessTxidOk(inp) {
    if (!inp || !inp.nonWitnessUtxo || !inp.txid) return false;
    try {
        const B = window.BtcMath.btcSigner;
        const id = B.Transaction.fromRaw(B.RawTx.encode(inp.nonWitnessUtxo),
            { allowUnknownOutputs: true, disableScriptCheck: true, allowUnknownInputs: true }).id;
        return id === Array.from(inp.txid, b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
        return false;
    }
}

/* { amount (BigInt), script } of the output this input spends, or null if unknown or unproven. */
function _psbtPrevOut(inp) {
    if (!inp) return null;
    if (inp.witnessUtxo) return { amount: BigInt(inp.witnessUtxo.amount), script: inp.witnessUtxo.script };
    if (inp.nonWitnessUtxo && _psbtNonWitnessTxidOk(inp)) {
        const o = inp.nonWitnessUtxo.outputs && inp.nonWitnessUtxo.outputs[inp.index];
        if (o) return { amount: BigInt(o.amount), script: o.script };
    }
    return null;
}

/* Indexes of inputs whose previous transaction is not the one their txid names. */
function _psbtPrevTxMismatches(tx) {
    const out = [];
    (tx.inputs || []).forEach((inp, i) => { if (inp.nonWitnessUtxo && !_psbtNonWitnessTxidOk(inp)) out.push(i); });
    return out;
}

/**
 * Estimate the virtual size (vB) the transaction will have once signed.
 *
 * @scure/btc-signer's tx.vsize / tx.weight throw "Transaction is not
 * finalized" on an unsigned PSBT, so the fee rate can't be measured directly.
 * Instead each input's final scriptSig + witness size is predicted from the
 * script it spends: P2WPKH ~68 vB, P2TR key-path ~57.5 vB, P2SH-P2WPKH
 * ~91 vB, P2PKH ~148 vB, P2WSH / P2SH-P2WSH multisig from the witnessScript's
 * m-of-n. Inputs that are already finalized use their real sizes. ECDSA
 * signatures are counted at 72 bytes (incl. sighash byte), so a real
 * signature can come out up to ~1 byte per signature smaller.
 *
 * Returns a Number (vB, may be fractional) or null if any input's script
 * type can't be determined.
 */
function _psbtEstimateVsize(tx) {
    const btcLib = window.BtcMath.btcSigner;
    const SIG = 72;            // DER ECDSA signature + sighash byte
    const SCHNORR = 64;        // BIP-340 signature, default sighash
    const varint = (n) => n < 0xfd ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9;
    const pushLen = (n) => n < 0x4c ? 1 + n : n <= 0xff ? 2 + n : 3 + n;
    const decode = (s) => { try { return btcLib.OutScript.decode(s); } catch (_) { return null; } };
    // Witness size (bytes) for a P2WSH spend of a witnessScript, or null.
    const wshWitness = (ws) => {
        if (!ws) return null;
        const q = decode(ws);
        if (!q || q.type !== 'ms' || !q.m) return null;
        // item count + empty CHECKMULTISIG dummy + m signatures + the script
        return varint(q.m + 2) + 1 + q.m * (1 + SIG) + varint(ws.length) + ws.length;
    };

    const ins = tx.inputs || [], outs = tx.outputs || [];
    if (!ins.length) return null;
    let weight = 4 * (4 + varint(ins.length) + varint(outs.length) + 4); // version, counts, locktime
    let anyWitness = false, noWitnessInputs = 0;

    for (const inp of ins) {
        let sigLen, witLen;
        // fromPSBT() gives every input an empty finalScriptSig, so only
        // non-empty final data means the input is already finalized.
        const fss = inp.finalScriptSig, fsw = inp.finalScriptWitness;
        if ((fss && fss.length) || (fsw && fsw.length)) {
            sigLen = inp.finalScriptSig ? inp.finalScriptSig.length : 0;
            const w = inp.finalScriptWitness || [];
            witLen = w.length ? varint(w.length) + w.reduce((a, it) => a + varint(it.length) + it.length, 0) : 0;
        } else {
            const po = _psbtPrevOut(inp);
            const prev = po && po.script;
            const t = prev && decode(prev);
            if (!t) return null;
            if (t.type === 'wpkh') {
                sigLen = 0; witLen = 1 + (1 + SIG) + (1 + 33);
            } else if (t.type === 'tr') {
                sigLen = 0; witLen = 1 + (1 + SCHNORR);
            } else if (t.type === 'pkh') {
                sigLen = (1 + SIG) + (1 + 33); witLen = 0;
            } else if (t.type === 'wsh') {
                sigLen = 0; witLen = wshWitness(inp.witnessScript);
                if (witLen === null) return null;
            } else if (t.type === 'sh') {
                const rs = inp.redeemScript;
                const r = rs && decode(rs);
                if (!r) return null;
                sigLen = pushLen(rs.length);
                if (r.type === 'wpkh') witLen = 1 + (1 + SIG) + (1 + 33);
                else if (r.type === 'wsh') witLen = wshWitness(inp.witnessScript);
                else if (r.type === 'ms') { sigLen = 1 + r.m * (1 + SIG) + pushLen(rs.length); witLen = 0; }
                else return null;
                if (witLen === null) return null;
            } else {
                return null;
            }
        }
        // outpoint (36) + scriptSig + sequence (4) are non-witness bytes
        weight += 4 * (36 + varint(sigLen) + sigLen + 4);
        if (witLen > 0) { weight += witLen; anyWitness = true; }
        else noWitnessInputs++;
    }
    // Segwit marker + flag, and an empty-stack byte for each input without a witness.
    if (anyWitness) weight += 2 + noWitnessInputs;
    for (const out of outs) {
        const len = out.script ? out.script.length : 0;
        weight += 4 * (8 + varint(len) + len);
    }
    return weight / 4;
}

/**
 * Audit all PSBT outputs.
 *
 * @param {Transaction} tx — parsed PSBT
 * @param {HDKey|null} masterKey — derived from seed+passphrase; null if unavailable
 * @param {string} myFingerprint — hex fingerprint of masterKey (uppercase, 8 chars)
 *
 * Returns {
 *   outputs: [{
 *     index, amount (BigInt), address (string),
 *     category: 'destination' | 'verified-change' | 'unverified-change' | 'hijack',
 *     derivPath: string|null,        // human-readable path
 *     auditDetail: string|null       // explanation
 *     unusualPath: string            // our own key, but where a wallet app won't look: why (unverified-change)
 *   }],
 *   totalIn (BigInt), totalOut (BigInt), fee (BigInt|null),
 *   feeRate (string|null), canCalcFee (bool),
 *   hijackDetected (bool),
 *   hijackOutputs: [index...]
 * }
 */
function _psbtAuditOutputs(tx, masterKey, myFingerprint) {
    const btcLib = window.BtcMath.btcSigner;
    const HDKeyLib = window.BtcMath.HDKey;
    const results = [];
    let totalOut = 0n;
    let totalIn = 0n;
    let canCalcFee = true;
    const hijackOutputs = [];
    // Tracks outputs that couldn't be trustlessly verified SPECIFICALLY
    // because the PSBT is a "diet" export (missing witnessScript /
    // redeemScript / cosigner pubkeys). Distinct from the generic
    // 'unverified-change' bucket (which also includes "no seed loaded"
    // and "fingerprint mismatch" cases). Surfaces in the audit result as
    // `unverifiedChangeDetected` to drive the soft-warning banner.
    const metadataMissingOutputs = [];

    // ---- Silent Payments (BIP-352 / BIP-375) pre-pass ----
    // Detect SP outputs straight off the wire and, if present, run the
    // single-signer verification once. Per-output results are consumed in the
    // output loop below; a fatal result blocks signing for every SP output.
    let _spMap = null;
    let _spVerify = null;
    try {
        if (typeof _psbtLoadedBytes !== 'undefined' && _psbtLoadedBytes) {
            _spMap = _psbtSnapshotSpOutputs(_psbtLoadedBytes);
            if (_spMap && _spMap.size > 0) {
                _spVerify = _psbtVerifySilentPayments(tx, masterKey, myFingerprint, _spMap);
            }
        }
    } catch (e) {
        // Treat any unexpected failure as fatal (fail-closed) so SP outputs
        // can never slip through unverified.
        _spVerify = { ok: false, fatal: true, reason: 'Silent Payment verification crashed: ' + e.message };
    }

    // Sum inputs (legacy inputs only from a previous transaction that matches its txid)
    const prevTxMismatchInputs = _psbtPrevTxMismatches(tx);
    if (tx.inputs) {
        tx.inputs.forEach(inp => {
            const prev = _psbtPrevOut(inp);
            if (prev) totalIn += prev.amount;
            else canCalcFee = false;
        });
    }

    // Audit each output
    if (tx.outputs) {
        tx.outputs.forEach((out, i) => {
            const amt = BigInt(out.amount);
            totalOut += amt;

            // ---- Silent Payment output: handle here and skip normal logic ----
            if (_spMap && _spMap.has(i)) {
                if (!_spVerify || _spVerify.ok === false) {
                    // Fail-closed: present but unverifiable → hard block.
                    hijackOutputs.push(i);
                    results.push({
                        index: i, amount: amt,
                        address: '(Silent Payment — unverified)',
                        category: 'hijack', silentPayment: true,
                        derivPath: null,
                        auditDetail: 'SILENT PAYMENT BLOCKED: ' + (_spVerify ? _spVerify.reason : 'verification unavailable.')
                    });
                    return;
                }
                const r = _spVerify.results.get(i);
                if (r && r.verified) {
                    results.push({
                        index: i, amount: amt,
                        address: r.spAddress,
                        category: 'destination', silentPayment: true,
                        taprootAddr: r.taprootAddr,
                        derivPath: null,
                        auditDetail: 'Silent Payment output cryptographically verified: the on-chain Taproot script ' +
                                     (r.taprootAddr ? '(' + r.taprootAddr + ') ' : '') +
                                     'matches the address derived from this PSBT’s sp1 keys and your input keys.'
                    });
                } else {
                    hijackOutputs.push(i);
                    results.push({
                        index: i, amount: amt,
                        address: (r && r.spAddress) || '(Silent Payment)',
                        category: 'hijack', silentPayment: true,
                        taprootAddr: r ? r.taprootAddr : '',
                        derivPath: null,
                        auditDetail: 'SILENT PAYMENT HIJACK: ' + ((r && r.reason) || 'derived output does not match the PSBT scriptPubKey.') +
                                     (r && r.taprootAddr ? ' Actual on-chain destination: ' + r.taprootAddr + '.' : '')
                    });
                }
                return;
            }

            // Decode address. Normalize the decoded string with .trim()
            // so that any leading/trailing whitespace introduced by the
            // decoder or downstream formatting cannot drift between
            // audit runs and produce visually-confusing display
            // mismatches vs what the coordinator shows.
            let addr = 'Unknown';
            try {
                if (out.script) {
                    const addrObj = btcLib.Address(PSBT_NETWORK);
                    const decoded = addrObj.encode(btcLib.OutScript.decode(out.script));
                    addr = (typeof decoded === 'string' ? decoded : String(decoded || '')).trim();
                }
            } catch (e) { addr = 'Non-standard output'; }

            // Gather bip32 derivation entries from this output
            const bip32Entries = _psbtGetDerivEntries(out.bip32Derivation);
            const tapEntries = _psbtGetDerivEntries(out.tapBip32Derivation);
            const allEntries = bip32Entries.concat(tapEntries);

            // No derivation data → external destination
            if (allEntries.length === 0) {
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'destination',
                    derivPath: null, auditDetail: null
                });
                return;
            }

            // Check if any entry has branch index === 1 (BIP-44 change branch).
            // Collect EVERY change-claiming entry, then verify the one that
            // belongs to OUR key. In a multisig PSBT each cosigner has an entry
            // on the change output; the old first-match loop could pick a
            // cosigner's entry and skip verification entirely (fingerprint
            // mismatch), so legitimate multisig change went unverified.
            let isChangeClaim = false;
            let changeEntry = null;
            const changeCandidates = [];
            for (const entry of allEntries) {
                if (!entry.path) continue;
                // path: [purpose', coinType', account', branch, index] — branch
                // at index 3, value 1 = change. For other shapes, a second-to-
                // last component of 1 is conservatively treated as a claim.
                const claimsChange =
                    (entry.path.length >= 4 && (entry.path[3] >>> 0) === 1) ||
                    (entry.path.length >= 2 && (entry.path[entry.path.length - 2] >>> 0) === 1);
                if (claimsChange) changeCandidates.push(entry);
            }
            if (changeCandidates.length > 0) {
                isChangeClaim = true;
                changeEntry =
                    changeCandidates.find(e => _psbtNormalizeFp(e.fingerprint) === myFingerprint) ||
                    changeCandidates.find(e => _psbtNormalizeFp(e.fingerprint) === PSBT_WILDCARD_FP) ||
                    changeCandidates[0];
            }

            // Not claiming to be change? It has derivation data (could be a
            // receive output the coordinator is tracking). Mark as destination.
            if (!isChangeClaim) {
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'destination',
                    derivPath: changeEntry ? _psbtFormatPath(changeEntry.path) : null,
                    auditDetail: 'Output has derivation data but branch is not change (1).'
                });
                return;
            }

            // This output CLAIMS to be change. Now verify it.
            const entryToVerify = changeEntry || allEntries[0];
            const pathStr = _psbtFormatPath(entryToVerify.path);
            const entryFp = _psbtNormalizeFp(entryToVerify.fingerprint);
            const isWildcard = entryFp === PSBT_WILDCARD_FP;

            // Can we verify? Need masterKey AND fingerprint match (or wildcard)
            if (!masterKey) {
                metadataMissingOutputs.push(i);   // the same acknowledgment before signing
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'unverified-change',
                    noSeed: true,
                    derivPath: pathStr,
                    auditDetail: _psbtHwMode
                        ? 'No seed is loaded, so SafeKeep cannot prove this change output comes back to your wallet. ' +
                          'Check it in your wallet software (e.g. Sparrow). A Coldcard with this multisig wallet registered also checks change itself.'
                        : 'No seed available for verification. Load your seed to enable change address audit.'
                });
                return;
            }

            if (entryFp && entryFp !== myFingerprint && !isWildcard) {
                // No derivation entry on this output belongs to OUR key (entries
                // with our fingerprint are preferred above), so nothing proves
                // these funds come back to us. A compromised coordinator can tag
                // its OWN address as "change" under a foreign fingerprint to dodge
                // the hijack check. Treat the output as what it provably is — an
                // outgoing payment — so it requires the mandatory "I have
                // independently verified" checkbox instead of rendering as a
                // passive, ungated change card.
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'destination',
                    changeClaimRejected: true,
                    derivPath: pathStr,
                    auditDetail: `The PSBT labels this output as change for key ${entryFp}, but that is not your key (${myFingerprint}). SafeKeep cannot prove it returns to you, so it is treated as a payment.`
                });
                return;
            }

            // ======================================================
            // STRICT SCRIPT-SHAPE GUARD  (Diet PSBT hardening)
            // ======================================================
            // This runs BEFORE any multisig reconstruction, BEFORE
            // any single-sig derivation proof, and BEFORE we even
            // compute an address type. It is the ironclad first
            // line of defense against a false-positive hijack on a
            // stripped multisig PSBT.
            //
            // The rule is simple and purely structural:
            //
            //   IF the raw scriptPubKey is a P2WSH wrapper
            //      (OP_0 <32-byte push>)  →  0x00 0x20 ...
            //   THEN the witnessScript MUST be present on the
            //        PSBT output to verify it.
            //
            //   IF the raw scriptPubKey is a P2SH wrapper
            //      (OP_HASH160 <20-byte push> OP_EQUAL) → 0xA9 0x14 ... 0x87
            //   THEN the redeemScript MUST be present on the
            //        PSBT output. (P2SH-P2WSH additionally needs
            //        witnessScript, so we also require that when
            //        the redeemScript itself is a P2WSH wrapper.)
            //
            // If the required script attachment is missing, we
            // ABORT verification immediately — no derivation, no
            // math, no possibility of a false hijack — and route
            // the output to the unverified-change / Diet PSBT
            // flow. A genuine hijack still fires when the script
            // attachment IS present and the reconstructed script
            // disagrees with the scriptPubKey (handled later).
            const guardActualScript = out.script;
            if (guardActualScript && guardActualScript.length >= 2) {
                const isP2WSH = guardActualScript.length === 34 &&
                                guardActualScript[0] === 0x00 &&
                                guardActualScript[1] === 0x20;
                const isP2SH = guardActualScript.length === 23 &&
                               guardActualScript[0] === 0xA9 &&
                               guardActualScript[1] === 0x14 &&
                               guardActualScript[22] === 0x87;

                if (isP2WSH || isP2SH) {
                    const ws = out.witnessScript;
                    const rs = out.redeemScript;
                    const hasWs = !!(ws && ws.length > 0);
                    const hasRs = !!(rs && rs.length > 0);

                    // For a raw P2WSH output we need witnessScript.
                    // For a P2SH output we need redeemScript; if the
                    // redeemScript is itself a P2WSH push (P2SH-P2WSH
                    // wrap), witnessScript is ALSO required to prove
                    // the inner multisig quorum.
                    let metadataSufficient = false;
                    let shapeLabel = '';
                    if (isP2WSH) {
                        shapeLabel = 'P2WSH';
                        metadataSufficient = hasWs;
                    } else if (isP2SH) {
                        shapeLabel = 'P2SH';
                        if (!hasRs) {
                            metadataSufficient = false;
                        } else {
                            // P2SH-P2WSH wrap detection: redeemScript
                            // shape is OP_0 <32-byte push> (same as a
                            // bare P2WSH scriptPubKey).
                            const rsIsP2WSHWrap = rs.length === 34 &&
                                                  rs[0] === 0x00 &&
                                                  rs[1] === 0x20;
                            if (rsIsP2WSHWrap) {
                                shapeLabel = 'P2SH-P2WSH';
                                metadataSufficient = hasWs;
                            } else {
                                // Bare P2SH multisig (legacy) —
                                // redeemScript alone is enough.
                                metadataSufficient = hasRs;
                            }
                        }
                    }

                    if (!metadataSufficient) {
                        metadataMissingOutputs.push(i);
                        console.warn(
                            '[PSBT-AUDIT] DIET PSBT guard fired on output ' + i +
                            ': ' + shapeLabel +
                            ' scriptPubKey but missing ' +
                            (isP2WSH
                                ? 'witnessScript'
                                : (shapeLabel === 'P2SH-P2WSH'
                                    ? 'witnessScript'
                                    : 'redeemScript')) +
                            '. Skipping derivation proof and routing to unverified-change flow.'
                        );
                        results.push({
                            index: i, amount: amt, address: addr,
                            category: 'unverified-change',
                            derivPath: pathStr,
                            auditDetail:
                                'UNVERIFIED: Output is a ' + shapeLabel +
                                ' (script-encumbered / multisig) but the PSBT does ' +
                                'not carry the ' +
                                (shapeLabel === 'P2SH' ? 'redeemScript' : 'witnessScript') +
                                ' needed to reconstruct it. This is typical of BlueWallet ' +
                                '"diet" BBQR / URv2 exports that strip multisig metadata ' +
                                'to keep QR payloads small. You MUST manually verify this ' +
                                'change address on your coordinator (Sparrow, BlueWallet, ' +
                                'Nunchuk, etc.) before signing.'
                        });
                        return;
                    }
                }
            }

            // ---- TRUSTLESS DERIVATION PROOF ----
            // Determine address type from purpose byte
            const purpose = entryToVerify.path[0];
            let addrType = _psbtPurposeToType(purpose);
            const purposeNum = (purpose >>> 0) >= 0x80000000 ? (purpose >>> 0) - 0x80000000 : purpose;
            let scriptTypeNum = 2; // default: P2WSH for BIP-48

            // For BIP-48 multisig, check the script-type component at index 3
            if (purposeNum === 48 && entryToVerify.path.length >= 4) {
                scriptTypeNum = (entryToVerify.path[3] >>> 0) >= 0x80000000
                    ? (entryToVerify.path[3] >>> 0) - 0x80000000
                    : entryToVerify.path[3] >>> 0;
                if (scriptTypeNum === 1) addrType = 'sh-wpkh';
                else if (scriptTypeNum === 2) addrType = 'wpkh';
                // For BIP-48 the branch is at index 4, not 3
            }

            const actualScript = out.script;

            // ---- MULTISIG PATH ----
            // Before trying single-sig derivation, check if this output is
            // multisig (multiple bip32_derivation entries, or BIP-48 purpose,
            // or witnessScript containing OP_CHECKMULTISIG).
            const msInfo = _psbtDetectMultisig(allEntries, out);

            if (msInfo) {
                // --- Multisig quorum reconstruction ---
                try {
                    const msResult = _psbtVerifyMultisigChange(
                        btcLib, masterKey, myFingerprint, msInfo,
                        out, actualScript, purposeNum, scriptTypeNum
                    );

                    if (msResult.verified) {
                        // The script reconstructs and contains OUR key — but on
                        // its own that only proves the change is SOME multisig
                        // we are part of. A compromised coordinator could route
                        // change to a 2-of-3 {us, attacker, attacker} or a 1-of-2
                        // {us, attacker} and it would reconstruct perfectly.
                        // Bind it to the wallet actually being spent.
                        const binding = _psbtMultisigWalletBinding(
                            btcLib, tx, out, allEntries, actualScript
                        );
                        if (binding.status === 'proven' && binding.problem) {
                            // Our wallet's keys, but not where its app looks.
                            metadataMissingOutputs.push(i);
                            results.push({
                                index: i, amount: amt, address: addr,
                                category: 'unverified-change',
                                unusualPath: binding.problem,
                                derivPath: pathStr,
                                auditDetail: ''
                            });
                        } else if (binding.status === 'proven') {
                            results.push({
                                index: i, amount: amt, address: addr,
                                category: 'verified-change',
                                derivPath: pathStr,
                                auditDetail: msResult.detail + ' ' + binding.detail
                            });
                        } else if (binding.status === 'contradicted') {
                            hijackOutputs.push(i);
                            console.error(`[PSBT-AUDIT] MULTISIG WALLET HIJACK: Output ${i} — ${binding.detail}`);
                            results.push({
                                index: i, amount: amt, address: addr,
                                category: 'hijack',
                                derivPath: pathStr,
                                auditDetail: 'CRITICAL: ' + binding.detail
                            });
                        } else {
                            // Unprovable (e.g. no global xpubs). Never a green
                            // check — require the explicit acknowledgment gate.
                            metadataMissingOutputs.push(i);
                            console.warn(`[PSBT-AUDIT] Output ${i} multisig change not bound to the spending wallet — ${binding.detail}`);
                            results.push({
                                index: i, amount: amt, address: addr,
                                category: 'unverified-change',
                                derivPath: pathStr,
                                auditDetail: 'UNVERIFIED: ' + binding.detail + ' The change quorum includes your key, but SafeKeep cannot prove its other cosigners are your wallet’s cosigners. Verify this change address on an independent device before signing.'
                            });
                        }
                    } else if (msResult.metadataMissing) {
                        // DIET PSBT: metadata is insufficient for trustless
                        // verification. Do NOT hijack — downgrade to a soft
                        // "unverified change" with a warning. User must
                        // manually verify the change address on the
                        // coordinator and acknowledge before signing.
                        metadataMissingOutputs.push(i);
                        console.warn(`[PSBT-AUDIT] DIET PSBT: Output ${i} change cannot be auto-verified — ${msResult.detail}`);
                        results.push({
                            index: i, amount: amt, address: addr,
                            category: 'unverified-change',
                            derivPath: pathStr,
                            auditDetail: 'UNVERIFIED: ' + msResult.detail
                        });
                    } else if (!msResult.localKeyPresent) {
                        // OPSEC FAILURE: valid multisig, all metadata
                        // present, but our key is NOT in the quorum. Real
                        // hijack — keep the hard block.
                        hijackOutputs.push(i);
                        console.error(`[PSBT-AUDIT] OPSEC HIJACK: Output ${i} is multisig but our key is missing from the quorum.`);
                        results.push({
                            index: i, amount: amt, address: addr,
                            category: 'hijack',
                            derivPath: pathStr,
                            auditDetail: `CRITICAL: ${msResult.detail}`
                        });
                    } else {
                        // All metadata present but the reconstructed script
                        // does NOT match the output script. This is a real
                        // mathematical mismatch → hard hijack.
                        hijackOutputs.push(i);
                        console.error(`[PSBT-AUDIT] MULTISIG HIJACK: Output ${i} multisig script mismatch.`);
                        results.push({
                            index: i, amount: amt, address: addr,
                            category: 'hijack',
                            derivPath: pathStr,
                            auditDetail: `CRITICAL: ${msResult.detail}`
                        });
                    }
                } catch (msErr) {
                    console.error(`[PSBT-AUDIT] Multisig audit error for output ${i}:`, msErr);
                    // Treat exceptions as metadata-missing (soft fail) —
                    // a thrown error in script reconstruction is almost
                    // always a malformed / truncated PSBT rather than a
                    // genuine attack.
                    metadataMissingOutputs.push(i);
                    results.push({
                        index: i, amount: amt, address: addr,
                        category: 'unverified-change',
                        derivPath: pathStr,
                        auditDetail: `UNVERIFIED: Multisig verification error: ${msErr.message}`
                    });
                }
                return; // Multisig path handled — skip single-sig
            }

            // ---- DIET-PSBT MULTISIG DETECTION (pre single-sig fallback) ----
            // If the derivation path says BIP-48 (purpose 48) this output
            // is intended to be multisig, but _psbtDetectMultisig failed
            // to detect it (e.g. only 1 cosigner entry present because
            // the others were stripped by a diet-export coordinator like
            // BlueWallet BBQR). Running single-sig derivation here would
            // produce a P2WPKH script that mismatches the P2WSH/P2SH
            // output and trigger a false hijack. Downgrade to a soft
            // unverified-change warning instead.
            if (purposeNum === 48) {
                metadataMissingOutputs.push(i);
                console.warn(`[PSBT-AUDIT] DIET PSBT: Output ${i} is BIP-48 multisig with insufficient metadata for auto-verification.`);
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'unverified-change',
                    derivPath: pathStr,
                    auditDetail: 'UNVERIFIED: BIP-48 multisig path present but the PSBT omits the cosigner metadata and witnessScript needed to reconstruct the change script. You MUST manually verify this change address on your coordinator.'
                });
                return;
            }

            // ---- SCRIPT-SHAPE HEURISTIC ----
            // If the actual scriptPubKey is a P2WSH (OP_0 + 32-byte push)
            // or P2SH (OP_HASH160 + 20-byte push + OP_EQUAL) wrapper, the
            // output is script-encumbered (multisig, timelock, etc.).
            // Single-sig derivation cannot produce such a script — any
            // comparison WILL mismatch. Downgrade to unverified-change.
            const looksP2WSH = actualScript && actualScript.length === 34 &&
                               actualScript[0] === 0x00 && actualScript[1] === 0x20;
            const looksP2SH = actualScript && actualScript.length === 23 &&
                              actualScript[0] === 0xA9 && actualScript[1] === 0x14 &&
                              actualScript[22] === 0x87;
            if (looksP2WSH || looksP2SH) {
                metadataMissingOutputs.push(i);
                console.warn(`[PSBT-AUDIT] DIET PSBT: Output ${i} is ${looksP2WSH ? 'P2WSH' : 'P2SH'} but the PSBT provides only a single-cosigner derivation path.`);
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'unverified-change',
                    derivPath: pathStr,
                    auditDetail: 'UNVERIFIED: Output is a ' + (looksP2WSH ? 'P2WSH' : 'P2SH') + ' script (multisig / script-encumbered) but the PSBT does not include the cosigner metadata needed to reconstruct it. You MUST manually verify this change address on your coordinator.'
                });
                return;
            }

            // ---- SINGLE-SIG PATH (original logic) ----
            // Derive the child key using the full path from masterKey
            try {
                let child = masterKey;
                for (const component of entryToVerify.path) {
                    child = child.deriveChild(component);
                }

                if (!child.publicKey) {
                    throw new Error('Derived key has no public key');
                }

                // Generate expected locking script
                const expectedScript = _psbtExpectedScript(btcLib, child.publicKey, addrType);

                if (!expectedScript) {
                    // Path purpose isn't one we can turn into a script (e.g. a
                    // non-standard m/99'/…), so ownership is unprovable. This
                    // must NOT become ungated "change": an attacker could pair
                    // OUR fingerprint with an unknown purpose to bypass the
                    // hijack comparison. Treat it as an outgoing payment.
                    results.push({
                        index: i, amount: amt, address: addr,
                        category: 'destination',
                        changeClaimRejected: true,
                        derivPath: pathStr,
                        auditDetail: `The PSBT labels this output as change (${pathStr}), but SafeKeep cannot derive an address type from that path to prove it returns to you, so it is treated as a payment.`
                    });
                    return;
                }

                // THE COMPARISON: byte-for-byte match of locking scripts
                if (_psbtScriptsEqual(expectedScript, actualScript)) {
                    // The output truly belongs to our key. It is shown as
                    // verified only where the wallet app will find it.
                    const problem = _psbtChangePathProblem(btcLib, tx, masterKey, myFingerprint, entryToVerify.path);
                    if (problem) {
                        metadataMissingOutputs.push(i);
                        results.push({
                            index: i, amount: amt, address: addr,
                            category: 'unverified-change',
                            unusualPath: problem,
                            derivPath: pathStr,
                            auditDetail: ''
                        });
                        return;
                    }
                    results.push({
                        index: i, amount: amt, address: addr,
                        category: 'verified-change',
                        derivPath: pathStr,
                        auditDetail: `Script verified: derived ${addrType} pubkey matches output scriptPubKey.`
                    });
                } else if (isWildcard) {
                    // WILDCARD FINGERPRINT (00000000) — the PSBT creator
                    // never declared this as OUR key in the first place.
                    // BlueWallet / Electrum watch-only wallets emit a
                    // wildcard fingerprint when they don't know the
                    // signer's master fingerprint, so an off-by-one path
                    // component, a different BIP-32 account, or a
                    // passphrase drift between the PSBT and our vault
                    // will produce a pubkey mismatch WITHOUT actually
                    // indicating a hijack attempt. Accusing the PSBT of
                    // a hijack here is a false positive.
                    //
                    // Downgrade to unverified-change so the user is
                    // prompted to manually verify the address on their
                    // coordinator. A real byte-comparison hijack is
                    // ONLY declared when the PSBT explicitly claims the
                    // output is signed by OUR fingerprint and the
                    // derived script still doesn't match.
                    metadataMissingOutputs.push(i);
                    console.warn(`[PSBT-AUDIT] WILDCARD MISMATCH: Output ${i} has wildcard fingerprint ${entryFp} and derived pubkey doesn't match — downgraded to unverified-change. Manually verify the change address on your coordinator.`);
                    results.push({
                        index: i, amount: amt, address: addr,
                        category: 'unverified-change',
                        derivPath: pathStr,
                        auditDetail: 'UNVERIFIED: PSBT declares a wildcard fingerprint (00000000) for this change output, so trustless derivation cannot prove ownership. This is common with BlueWallet / Electrum watch-only exports. You MUST manually verify this change address matches the one your coordinator displays before signing.'
                    });
                    return;
                } else {
                    // HIJACK DETECTED: PSBT claims output is change signed by
                    // OUR fingerprint but the derived script doesn't match.
                    hijackOutputs.push(i);
                    console.error(`[PSBT-AUDIT] HIJACK: Output ${i} claims change at ${pathStr} (fp ${entryFp}) but script mismatch!`);
                    console.error('[PSBT-AUDIT] Expected:', Array.from(expectedScript).map(b => b.toString(16).padStart(2, '0')).join(''));
                    console.error('[PSBT-AUDIT] Actual:  ', actualScript ? Array.from(actualScript).map(b => b.toString(16).padStart(2, '0')).join('') : 'null');
                    results.push({
                        index: i, amount: amt, address: addr,
                        category: 'hijack',
                        derivPath: pathStr,
                        auditDetail: `CRITICAL: Output claims change at ${pathStr} but the derived pubkey produces a DIFFERENT script. This output may be stealing your funds.`
                    });
                }
            } catch (derivErr) {
                console.error(`[PSBT-AUDIT] Derivation failed for output ${i}:`, derivErr);
                // Unprovable ownership → outgoing payment (see the no-script
                // branch above for why this must not be ungated change).
                results.push({
                    index: i, amount: amt, address: addr,
                    category: 'destination',
                    changeClaimRejected: true,
                    derivPath: pathStr,
                    auditDetail: `The PSBT labels this output as change, but deriving your key at that path failed (${derivErr.message}), so it is treated as a payment.`
                });
            }
        });
    }

    const fee = (canCalcFee && totalIn > 0n) ? (totalIn - totalOut) : null;
    let feeRate = null;
    if (fee !== null) {
        // tx.vsize throws on an unfinalized PSBT (the normal case here), so
        // fall back to estimating the size the signed transaction will have.
        let vsize = null;
        try { vsize = tx.vsize; } catch (e) {}
        if (!(vsize > 0)) {
            try { vsize = _psbtEstimateVsize(tx); } catch (e) { vsize = null; }
        }
        if (vsize > 0) feeRate = (Number(fee) / vsize).toFixed(1);
    }

    return {
        outputs: results,
        totalIn, totalOut, fee,
        feeRate, canCalcFee,
        hijackDetected: hijackOutputs.length > 0,
        hijackOutputs,
        // Soft-fail signal: at least one change output couldn't be
        // trustlessly verified, because the PSBT omits multisig metadata
        // (witnessScript, cosigner pubkeys, or BIP-48 derivation data) or
        // because no seed is loaded (its output then has noSeed), or because it
        // is ours at a path wallet apps don't look at (unusualPath).
        // The caller shows a warning banner and gates signing on an
        // explicit user acknowledgment, but does NOT hard-block.
        unverifiedChangeDetected: metadataMissingOutputs.length > 0,
        unverifiedChangeOutputs: metadataMissingOutputs,
        // Inputs whose nonWitnessUtxo is not the transaction their txid names:
        // a broken or tampered PSBT. Signing is blocked (no override).
        prevTxMismatchInputs
    };
}

/**
 * Check a PSBT against the wallets saved in the Output Descriptor tool.
 * Runs after _psbtAuditOutputs and adds to its result:
 *   audit.savedWallets = { count, inputs: [{ index, wallet, chain, child }],
 *                          unmatchedInputs: [index…] }
 *   output.savedWallet = { name, chain, child } on each output that is an
 *                        address of a saved wallet
 * Matching never trusts the PSBT: it takes the (chain, index) a derivation
 * path claims, works out the saved wallet's own address there, and compares
 * it with the actual script. A saved descriptor is the user's record of
 * their own wallet, so an 'unverified-change' output (e.g. a "diet" PSBT
 * without witnessScript) that matches one becomes 'verified-change'.
 * An output at a huge address number matches nothing: the wallet's app
 * wouldn't find it either (see PSBT_CHANGE_INDEX_LIMIT).
 * Nothing else changes category: a hijack stays blocked, and a payment to
 * one of your own saved wallets still needs its destination checkbox.
 *
 * @param wallets  [{ name, parsed }], parsed by _wrecParseDescriptor
 */
function _psbtSavedWalletCheck(tx, audit, wallets) {
    const btcLib = window.BtcMath.btcSigner;
    const info = { count: wallets.length, inputs: [], unmatchedInputs: [] };
    audit.savedWallets = info;
    if (!wallets.length) return audit;

    // Per wallet, per chain: account nodes walked down to that chain.
    const nodeCache = wallets.map(() => ({}));
    function addressAt(w, chain, child) {
        const cache = nodeCache[w];
        if (!(chain in cache)) {
            try { cache[chain] = _descChainNodes(wallets[w].parsed.keys, chain); }
            catch (e) { cache[chain] = null; }
        }
        const nodes = cache[chain];
        if (!nodes) return null;
        const p = wallets[w].parsed;
        return _wrecAddressFromPubkeys(p.kind, p.sorted, p.msM, nodes.map(n => n.deriveChild(child).publicKey));
    }
    // The (chain, index) pairs the PSBT claims: the last two steps of each
    // derivation path, unhardened, on the receive (0) or change (1) chain.
    function claims(entries) {
        const seen = new Set(), out = [];
        for (const e of entries) {
            const path = e.path || [];
            if (path.length < 2) continue;
            const chain = path[path.length - 2] >>> 0, child = path[path.length - 1] >>> 0;
            if ((chain !== 0 && chain !== 1) || child >= 0x80000000) continue;
            if (!seen.has(chain + '/' + child) && out.length < 8) { seen.add(chain + '/' + child); out.push({ chain, child }); }
        }
        return out;
    }
    function match(script, entries) {
        if (!script) return null;
        let addr;
        try { addr = btcLib.Address(PSBT_NETWORK).encode(btcLib.OutScript.decode(script)); } catch (e) { return null; }
        for (const c of claims(entries)) {
            for (let w = 0; w < wallets.length; w++) {
                let a = null;
                try { a = addressAt(w, c.chain, c.child); } catch (e) { a = null; }
                if (a === addr) return { name: wallets[w].name, chain: c.chain, child: c.child };
            }
        }
        return null;
    }
    const entriesOf = (x) => _psbtGetDerivEntries(x.bip32Derivation).concat(_psbtGetDerivEntries(x.tapBip32Derivation));

    (tx.inputs || []).forEach((inp, i) => {
        const prev = _psbtPrevOut(inp);   // a legacy input only from a previous tx that matches its txid
        const m = match(prev && prev.script, entriesOf(inp));
        info.inputs.push({ index: i, wallet: m ? m.name : null, chain: m ? m.chain : null, child: m ? m.child : null });
        if (!m) info.unmatchedInputs.push(i);
    });

    audit.outputs.forEach(o => {
        const out = tx.outputs[o.index];
        if (o.silentPayment || !out) return;
        const m = match(out.script, entriesOf(out));
        if (!m || m.child >= PSBT_CHANGE_INDEX_LIMIT) return;
        o.savedWallet = m;
        if (o.category === 'unverified-change') {
            o.category = 'verified-change';
            delete o.unusualPath;
            o.auditDetail = 'Verified against your saved wallet “' + m.name + '”: this is its ' +
                (m.chain === 1 ? 'change' : 'receive') + ' address #' + m.child + '.';
        }
    });
    audit.unverifiedChangeOutputs = audit.unverifiedChangeOutputs.filter(idx =>
        audit.outputs.some(o => o.index === idx && o.category === 'unverified-change'));
    audit.unverifiedChangeDetected = audit.unverifiedChangeOutputs.length > 0;
    return audit;
}

/* Saved wallets ready for _psbtSavedWalletCheck (unreadable ones skipped). */
function _psbtSavedWalletList() {
    const list = typeof _savedWallets !== 'undefined' ? _savedWallets : [];
    return list.map(w => ({ name: w.name, parsed: _savedWalletParse(w.descriptor).parsed })).filter(w => w.parsed);
}

/* Audit + saved-wallet check, as both the ingest and the re-audit run it. */
function _psbtAuditWithSavedWallets(tx, masterKey, myFingerprint) {
    const audit = _psbtAuditOutputs(tx, masterKey, myFingerprint);
    try {
        _psbtSavedWalletCheck(tx, audit, _psbtSavedWalletList());
    } catch (e) {
        console.warn('[PSBT-AUDIT] Saved-wallet check failed:', e);
        audit.savedWallets = { count: 0, inputs: [], unmatchedInputs: [], error: e.message };
    }
    return audit;
}


