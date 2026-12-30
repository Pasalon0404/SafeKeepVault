// ============================================================
// PSBT AUDIT ENGINE — Trustless Change Verification
// ============================================================
// For each output that carries bip32Derivation data with branch
// index 1 (change), we independently derive the pubkey from the
// active seed, generate the expected locking script, and compare
// it byte-for-byte against the PSBT output's scriptPubKey.
// If they DON'T match, the output is flagged as a HIJACK.
// ============================================================

/**
 * Determine address type from BIP-44 purpose byte.
 * Returns: 'wpkh' | 'tr' | 'sh-wpkh' | 'pkh' | null
 */
function _psbtPurposeToType(purposeU32) {
    const p = (purposeU32 >>> 0) >= 0x80000000
        ? (purposeU32 >>> 0) - 0x80000000
        : purposeU32;
    switch (p) {
        case 84: return 'wpkh';
        case 86: return 'tr';
        case 49: return 'sh-wpkh';
        case 44: return 'pkh';
        case 48: return 'wpkh'; // multisig — default to wpkh, refined below
        default: return null;
    }
}

/**
 * Generate the expected locking script for a pubkey + address type.
 * Returns Uint8Array (the raw scriptPubKey) or null.
 */
function _psbtExpectedScript(btcLib, pubkey, addrType) {
    try {
        switch (addrType) {
            case 'wpkh': return btcLib.p2wpkh(pubkey).script;
            case 'tr': {
                // Taproot: x-only pubkey (drop the 0x02/0x03 prefix)
                const xOnly = pubkey.length === 33 ? pubkey.slice(1) : pubkey;
                return btcLib.p2tr(xOnly).script;
            }
            case 'sh-wpkh': return btcLib.p2sh(btcLib.p2wpkh(pubkey)).script;
            case 'pkh': return btcLib.p2pkh(pubkey).script;
            default: return null;
        }
    } catch (e) {
        console.log('[PSBT-AUDIT] Script generation failed:', addrType, e.message);
        return null;
    }
}

/**
 * Compare two Uint8Arrays byte-for-byte.
 */
function _psbtScriptsEqual(a, b) {
    if (!a || !b) return false;
    // Coerce both operands to Uint8Array before comparing so that
    // Buffer-vs-Uint8Array or array-vs-typed-array shape drift from
    // different ingest paths (file vs QR vs BBQR) can never produce
    // a spurious mismatch. The comparison remains strictly byte-wise.
    const aa = (a instanceof Uint8Array) ? a : new Uint8Array(a);
    const bb = (b instanceof Uint8Array) ? b : new Uint8Array(b);
    if (aa.length !== bb.length) return false;
    for (let i = 0; i < aa.length; i++) {
        if (aa[i] !== bb[i]) return false;
    }
    return true;
}

// ============================================================
//  MULTISIG CHANGE OUTPUT VERIFICATION (Sprint 16)
//
//  For M-of-N multisig outputs (P2WSH or P2SH-P2WSH), single-
//  key derivation proof will ALWAYS fail because the output
//  scriptPubKey is a SHA256 hash of the full OP_CHECKMULTISIG
//  witness script, not a hash of one pubkey.
//
//  To verify multisig change:
//  1. Detect: output has multiple bip32_derivation entries
//  2. Reconstruct: derive ALL N pubkeys at their stated paths,
//     sort lexicographically (BIP-67), build the M-of-N
//     witness script, wrap in P2WSH → get expected scriptPubKey
//  3. Compare: byte-for-byte match vs the PSBT output script
//  4. OPSEC gate: verify our local fingerprint is in the quorum
// ============================================================

/**
 * Detect whether a set of bip32 derivation entries represents a
 * multisig output. Returns { isMultisig, m, entries[] } or null.
 *
 * Heuristic: if an output has N > 1 bip32 derivation entries AND
 * the output has a witnessScript field containing OP_CHECKMULTISIG
 * (0xAE) or OP_CHECKMULTISIGVERIFY (0xAF), it's multisig.
 *
 * We also detect by BIP-48 purpose paths (m/48'/...) which are
 * exclusively used for multisig coordination.
 */
function _psbtDetectMultisig(allEntries, outputObj) {
    if (allEntries.length < 2) return null;

    // Check for BIP-48 purpose (multisig standard path)
    let hasBip48 = false;
    for (const entry of allEntries) {
        if (entry.path && entry.path.length >= 1) {
            const p = (entry.path[0] >>> 0) >= 0x80000000
                ? (entry.path[0] >>> 0) - 0x80000000
                : entry.path[0];
            if (p === 48) { hasBip48 = true; break; }
        }
    }

    // Check for witnessScript containing OP_CHECKMULTISIG (0xAE)
    let hasMultisigOpcode = false;
    let m = 0;
    const ws = outputObj.witnessScript;
    if (ws && ws.length > 0) {
        // Check for OP_CHECKMULTISIG (0xAE) or OP_CHECKMULTISIGVERIFY (0xAF)
        for (let i = 0; i < ws.length; i++) {
            if (ws[i] === 0xAE || ws[i] === 0xAF) {
                hasMultisigOpcode = true;
                break;
            }
        }
        // Extract M from the first byte: OP_1..OP_16 = 0x51..0x60
        if (hasMultisigOpcode && ws[0] >= 0x51 && ws[0] <= 0x60) {
            m = ws[0] - 0x50;
        }
    }

    // If no witnessScript but we have BIP-48 paths and multiple entries,
    // infer M from the number of entries (common: 2-of-3 = 3 entries)
    // M defaults to entries.length - 1 as a safe lower bound, but we
    // may not know the exact M without the witnessScript.
    if (!hasMultisigOpcode && !hasBip48) return null;

    // N = number of bip32 derivation entries on this output
    const n = allEntries.length;

    // If we couldn't extract M from the witnessScript, attempt to
    // read it from the redeemScript, or default to unknown (0)
    if (m === 0) {
        const rs = outputObj.redeemScript;
        if (rs && rs.length > 0) {
            for (let i = 0; i < rs.length; i++) {
                if (rs[i] === 0xAE || rs[i] === 0xAF) {
                    if (rs[0] >= 0x51 && rs[0] <= 0x60) m = rs[0] - 0x50;
                    break;
                }
            }
        }
    }

    return { isMultisig: true, m, n, entries: allEntries };
}

/*
 * Change is shown as verified only where the wallet's own app will look for
 * it. A key of ours at address number 2,000,000,000, or in an account the
 * wallet doesn't use, is still ours, but the money would seem to be gone, and
 * a tampered wallet app could ask for a ransom to say where it went.
 */
const PSBT_CHANGE_INDEX_LIMIT = 100000;

/* '' when a path's last two steps are an ordinary change address (…/1/index), else what is unusual. */
function _psbtChangeStepsProblem(path) {
    const branch = path[path.length - 2] >>> 0, index = path[path.length - 1] >>> 0;
    if (path.length < 2 || branch !== 1 || index >= 0x80000000) return 'its path doesn’t end the way change paths do (…/1/number)';
    if (index >= PSBT_CHANGE_INDEX_LIMIT) return 'it is address number ' + index.toLocaleString('en-US') + ', far beyond where wallet apps look';
    return '';
}

/*
 * What is unusual about a single-sig change path, or '' for ordinary change
 * in the account being spent from.
 * The account is taken only from inputs whose coins our key at the stated
 * path really holds, so extra or false paths in the PSBT don't count.
 */
function _psbtChangePathProblem(btcLib, tx, masterKey, myFingerprint, path) {
    const steps = _psbtChangeStepsProblem(path);
    if (steps) return steps;
    const account = (p) => p.slice(0, -2).map(c => c >>> 0).join('/');
    const spent = new Map();
    for (const inp of (tx.inputs || [])) {
        const prev = _psbtPrevOut(inp);
        if (!prev || !prev.script) continue;
        const entries = _psbtGetDerivEntries(inp.bip32Derivation).concat(_psbtGetDerivEntries(inp.tapBip32Derivation));
        for (const e of entries) {
            const fp = _psbtNormalizeFp(e.fingerprint);
            if (!e.path || e.path.length < 2 || (fp !== myFingerprint && fp !== PSBT_WILDCARD_FP)) continue;
            if (spent.has(account(e.path))) continue;
            try {
                let key = masterKey;
                for (const c of e.path) key = key.deriveChild(c >>> 0);
                if (['wpkh', 'tr', 'sh-wpkh', 'pkh'].some(t => _psbtScriptsEqual(_psbtExpectedScript(btcLib, key.publicKey, t), prev.script))) {
                    spent.set(account(e.path), _psbtFormatPath(e.path.slice(0, -2)));
                }
            } catch (err) { /* not a usable path: it proves nothing */ }
        }
    }
    if (spent.has(account(path))) return '';
    const where = _psbtFormatPath(path.slice(0, -2));
    return spent.size
        ? 'it is in account ' + where + ', but the coins being spent are in ' + Array.from(spent.values()).join(', ')
        : 'it is in account ' + where + ', and SafeKeep can’t tell which account the coins being spent are in';
}

/**
 * Prove that a multisig change output returns to the SAME wallet the
 * transaction's inputs are spent from.
 *
 * _psbtVerifyMultisigChange only proves the change script is a multisig that
 * contains OUR key, using cosigner pubkeys the PSBT itself supplies. That is
 * not enough: a compromised coordinator can route change to a quorum such as
 * 2-of-3 {us, attacker, attacker} or 1-of-2 {us, attacker}; it reconstructs
 * perfectly and our key is in it. This function closes that hole.
 *
 * Why the inputs are the trust anchor: every input's witnessScript must hash
 * to its UTXO's scriptPubKey, and our signature commits to that script. If a
 * coordinator lies about an input's quorum, the transaction it gets back is
 * invalid on-chain — so whenever a signed transaction CAN move funds, the
 * input quorums below are the real wallet.
 *
 * Checks, in order:
 *   1. Every input is a standard multisig whose witnessScript matches its UTXO,
 *      and all inputs share one M-of-N.
 *   2. The change has the same M and N (needs no metadata; cannot be spoofed).
 *   3. Every input cosigner pubkey derives from one of the PSBT's global xpubs
 *      (PSBT_GLOBAL_XPUB) at its declared path — binding each xpub to a real
 *      wallet key. Forging an xpub that derives to a given real pubkey is
 *      computationally infeasible.
 *   4. Every change cosigner pubkey derives from that SAME proven xpub set.
 *
 * Returns { status: 'proven' | 'contradicted' | 'unprovable', detail,
 *           problem (proven only: what is unusual about the path, or '') }.
 *   proven       → change provably returns to the spending wallet
 *   contradicted → provably NOT the spending wallet (hijack — block signing)
 *   unprovable   → metadata insufficient (e.g. no global xpubs) — never shown
 *                  as verified; caller routes it to the acknowledgment gate
 */
function _psbtMultisigWalletBinding(btcLib, tx, outputObj, changeEntries, actualScript) {
    const HDKeyLib = window.BtcMath.HDKey;
    const eq = _psbtScriptsEqual;
    const hex = (b) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
    const unprovable = (detail) => ({ status: 'unprovable', detail });
    const contradicted = (detail) => ({ status: 'contradicted', detail });

    // Decode a witnessScript as standard multisig and confirm `script`
    // (native P2WSH or P2SH-P2WSH) actually commits to it.
    function quorumFor(ws, script) {
        if (!ws || !script) return null;
        let q;
        try { q = btcLib.OutScript.decode(ws); } catch (_) { return null; }
        if (!q || q.type !== 'ms' || !q.pubkeys || !q.pubkeys.length) return null;
        let native, nested;
        try {
            const wsh = btcLib.p2wsh(btcLib.p2ms(q.m, q.pubkeys));
            native = wsh.script;
            nested = btcLib.p2sh(wsh).script;
        } catch (_) { return null; }
        if (!eq(native, script) && !eq(nested, script)) return null;
        return { m: q.m, pubkeys: q.pubkeys };
    }

    // ---- 1. Wallet quorum from the inputs ----
    const nIn = tx.inputsLength || 0;
    if (nIn === 0) return unprovable('The transaction has no inputs to anchor the wallet.');
    const inputs = [];
    let inM = null, inN = null;
    for (let k = 0; k < nIn; k++) {
        const inp = tx.getInput(k);
        const utxoScript = inp && inp.witnessUtxo && inp.witnessUtxo.script;
        const q = quorumFor(inp && inp.witnessScript, utxoScript);
        if (!q) return unprovable('Input ' + (k + 1) + ' is not a standard multisig input whose witnessScript matches its UTXO, so the wallet being spent cannot be established.');
        if (inM === null) { inM = q.m; inN = q.pubkeys.length; }
        else if (q.m !== inM || q.pubkeys.length !== inN) {
            return unprovable('The inputs come from multisig wallets with different quorums.');
        }
        inputs.push({ q, entries: _psbtGetDerivEntries(inp.bip32Derivation) });
    }

    // ---- 2. Change must have the wallet's M-of-N ----
    const chg = quorumFor(outputObj && outputObj.witnessScript, actualScript);
    if (!chg) return unprovable('The change witnessScript is missing, non-standard, or does not match the output script.');
    if (chg.m !== inM || chg.pubkeys.length !== inN) {
        return contradicted('This change output is a ' + chg.m + '-of-' + chg.pubkeys.length +
            ' multisig, but the coins being spent are ' + inM + '-of-' + inN +
            '. It does not return to your wallet.');
    }

    // ---- 3/4. xpub-level binding ----
    const gx = (tx.global && tx.global.xpub) || [];
    if (!gx.length) {
        return unprovable('The PSBT carries no global xpubs, so the change cosigners cannot be proven to match the wallet being spent.');
    }
    const xpubs = [];
    for (const item of gx) {
        const raw = item && item[0], d = item && item[1];
        if (!raw || raw.length !== 78 || !d || !d.path) continue;
        try {
            const hd = new HDKeyLib({
                depth: raw[4],
                parentFingerprint: u32(raw, 5),
                index: u32(raw, 9),
                chainCode: raw.slice(13, 45),
                publicKey: raw.slice(45, 78)
            });
            xpubs.push({ hd, fp: _psbtNormalizeFp(d.fingerprint), path: d.path, id: hex(raw.slice(13, 78)) });
        } catch (_) { /* malformed xpub entry — skip */ }
    }
    if (!xpubs.length) return unprovable('The PSBT’s global xpubs could not be parsed.');

    // Map a pubkey to the global xpub it provably derives from, using that
    // pubkey's own derivation entry (fingerprint + full path): the xpub's id
    // and the steps from it to the key.
    function resolve(pub, entries) {
        const e = entries.find(x => x.pubKey && eq(x.pubKey, pub));
        if (!e || !e.path) return null;
        const efp = _psbtNormalizeFp(e.fingerprint);
        for (const x of xpubs) {
            if (x.fp !== efp || e.path.length < x.path.length) continue;
            let prefixOk = true;
            for (let t = 0; t < x.path.length; t++) {
                if ((e.path[t] >>> 0) !== (x.path[t] >>> 0)) { prefixOk = false; break; }
            }
            if (!prefixOk) continue;
            const rel = e.path.slice(x.path.length);
            if (rel.some(c => (c >>> 0) >= 0x80000000)) continue; // hardened: not derivable from an xpub
            try {
                let c = x.hd;
                for (const r of rel) c = c.deriveChild(r >>> 0);
                if (eq(c.publicKey, pub)) return { id: x.id, rel };
            } catch (_) { /* derivation failed — try next xpub */ }
        }
        return null;
    }

    let walletSet = null;
    const usedBranches = new Set();   // xpub + the steps before …/change/index, as the inputs use them
    const branchOf = (r) => r.id + '/' + r.rel.slice(0, -2).join('/');
    for (const inp of inputs) {
        const found = inp.q.pubkeys.map(p => resolve(p, inp.entries));
        if (found.some(r => !r)) {
            return unprovable('Not every input cosigner key could be derived from the PSBT’s global xpubs.');
        }
        const set = new Set(found.map(r => r.id));
        found.forEach(r => usedBranches.add(branchOf(r)));
        if (set.size !== inN) return unprovable('An input’s cosigner keys do not map to ' + inN + ' distinct xpubs.');
        if (!walletSet) walletSet = set;
        else if (set.size !== walletSet.size || ![...set].every(id => walletSet.has(id))) {
            return unprovable('The inputs come from different multisig wallets.');
        }
    }

    const changeFound = chg.pubkeys.map(p => resolve(p, changeEntries));
    if (changeFound.some(r => !r)) {
        const hasAllEntries = chg.pubkeys.every(p => changeEntries.some(e => e.pubKey && eq(e.pubKey, p)));
        return hasAllEntries
            ? contradicted('One or more change cosigner keys do not derive from your wallet’s xpubs. This change output does not return to your wallet.')
            : unprovable('The change output omits derivation data for some cosigner keys.');
    }
    const changeSet = new Set(changeFound.map(r => r.id));
    if (changeSet.size !== walletSet.size || ![...changeSet].every(id => walletSet.has(id))) {
        return contradicted('The change cosigner keys come from a different set of xpubs than the coins being spent. This change output does not return to your wallet.');
    }
    let problem = '';
    changeFound.forEach(r => { problem = problem || _psbtChangeStepsProblem(r.rel); });
    if (!problem && new Set(changeFound.map(r => r.rel[r.rel.length - 1] >>> 0)).size > 1) problem = 'its keys are at different address numbers';
    if (!problem && !changeFound.every(r => usedBranches.has(branchOf(r)))) problem = 'its keys are on a path the coins being spent don’t use';
    return {
        status: 'proven', problem,
        detail: 'Bound to the spending wallet: same ' + inM + '-of-' + inN + ' quorum, every cosigner key derived from the PSBT’s global xpubs.'
    };
}

/**
 * Verify a multisig change output by reconstructing the full
 * M-of-N script from derived pubkeys.
 *
 * @param {object} btcLib — window.BtcMath.btcSigner
 * @param {HDKey} masterKey — our local master key
 * @param {string} myFingerprint — our 8-char hex fingerprint
 * @param {object} msInfo — from _psbtDetectMultisig
 * @param {object} outputObj — the raw PSBT output object
 * @param {Uint8Array} actualScript — the output's scriptPubKey
 * @param {number} purposeNum — unhardened purpose from path
 * @param {number} scriptTypeNum — BIP-48 script type (1=sh-wsh, 2=wsh)
 *
 * Returns {
 *   verified: bool,
 *   localKeyPresent: bool,
 *   metadataMissing: bool,   // true when the failure is caused by the PSBT
 *                            // omitting cosigner pubkeys, witnessScript, or
 *                            // redeemScript — NOT a mathematical mismatch.
 *                            // Used by the audit engine to downgrade a hard
 *                            // hijack to a soft "unverified change" warning.
 *   detail: string
 * }
 */
function _psbtVerifyMultisigChange(btcLib, masterKey, myFingerprint, msInfo, outputObj, actualScript, purposeNum, scriptTypeNum) {
    const HDKeyLib = window.BtcMath.HDKey;

    // 0. Defense-in-depth script-shape guard.
    //
    //    Even though _psbtAuditOutputs runs a top-level guard before
    //    ever calling us, we re-check here so that this function is
    //    safe to call from ANY future caller (test harness, refactor,
    //    direct invocation). The rule is identical: if the raw
    //    scriptPubKey is a P2WSH / P2SH wrapper, the corresponding
    //    witnessScript / redeemScript MUST be present before we attempt
    //    any pubkey reconstruction. Missing metadata → soft fail, never
    //    a hijack alert.
    if (actualScript && actualScript.length >= 2) {
        const isP2WSHShape = actualScript.length === 34 &&
                             actualScript[0] === 0x00 &&
                             actualScript[1] === 0x20;
        const isP2SHShape = actualScript.length === 23 &&
                            actualScript[0] === 0xA9 &&
                            actualScript[1] === 0x14 &&
                            actualScript[22] === 0x87;
        if (isP2WSHShape || isP2SHShape) {
            const ws = outputObj && outputObj.witnessScript;
            const rs = outputObj && outputObj.redeemScript;
            const hasWs = !!(ws && ws.length > 0);
            const hasRs = !!(rs && rs.length > 0);
            let enough = false;
            let shape = '';
            if (isP2WSHShape) {
                shape = 'P2WSH';
                enough = hasWs;
            } else {
                shape = 'P2SH';
                if (hasRs) {
                    const rsIsP2WSHWrap = rs.length === 34 &&
                                          rs[0] === 0x00 &&
                                          rs[1] === 0x20;
                    if (rsIsP2WSHWrap) {
                        shape = 'P2SH-P2WSH';
                        enough = hasWs; // wrap layer needs inner witnessScript
                    } else {
                        enough = true;
                    }
                }
            }
            if (!enough) {
                return {
                    verified: false,
                    localKeyPresent: false,
                    metadataMissing: true,
                    detail: shape + ' output is missing its ' +
                            (shape === 'P2SH' ? 'redeemScript' : 'witnessScript') +
                            ' — PSBT is a "diet" export (e.g. BlueWallet BBQR). ' +
                            'Change cannot be trustlessly verified.'
                };
            }
        }
    }

    // 1. Collect all pubkeys at their derivation paths.
    //    For entries matching our fingerprint, derive from masterKey.
    //    For entries with other fingerprints, use the pubkey from the
    //    bip32Derivation field directly (the coordinator provides it).
    const derivedPubkeys = [];
    let localKeyPresent = false;
    let localKeyIndex = -1;

    for (let i = 0; i < msInfo.entries.length; i++) {
        const entry = msInfo.entries[i];
        const entryFp = _psbtNormalizeFp(entry.fingerprint);
        const isLocal = entryFp === myFingerprint || entryFp === PSBT_WILDCARD_FP;

        if (isLocal && masterKey) {
            // Derive our local pubkey from the seed at the stated path
            try {
                let child = masterKey;
                for (const component of entry.path) {
                    child = child.deriveChild(component);
                }
                if (!child.publicKey) return { verified: false, localKeyPresent: false, metadataMissing: false, detail: 'Local key derivation produced no pubkey.' };
                derivedPubkeys.push(child.publicKey);
                localKeyPresent = true;
                localKeyIndex = i;
            } catch (err) {
                return { verified: false, localKeyPresent: false, metadataMissing: false, detail: 'Local key derivation failed: ' + err.message };
            }
        } else if (entry.pubKey) {
            // Use the pubkey provided by the coordinator
            derivedPubkeys.push(entry.pubKey);
        } else {
            // Cosigner pubkey missing from the PSBT. This is a "diet PSBT"
            // symptom (e.g. BlueWallet BBQR exports) — flag as metadata
            // missing so the caller can soft-fail instead of hijacking.
            return {
                verified: false,
                localKeyPresent: isLocal,
                metadataMissing: true,
                detail: 'Missing pubkey for cosigner fingerprint ' + entryFp + ' — PSBT is a "diet" export and omits cosigner metadata. Change cannot be trustlessly verified.'
            };
        }
    }

    // 2. OPSEC GATE: is our local fingerprint in this quorum?
    if (!localKeyPresent) {
        return {
            verified: false,
            localKeyPresent: false,
            metadataMissing: false,
            detail: 'OPSEC: Local master fingerprint (' + myFingerprint + ') is NOT present in the change output quorum. This change address does not belong to your wallet.'
        };
    }

    // 3. Determine M (threshold).
    //    Priority: witnessScript opcode > detected m > fallback
    let m = msInfo.m;
    if (m <= 0 || m > msInfo.n) {
        // Try to infer from the witnessScript if available
        const ws = outputObj.witnessScript;
        if (ws && ws.length > 2 && ws[0] >= 0x51 && ws[0] <= 0x60) {
            m = ws[0] - 0x50;
        }
    }
    if (m <= 0 || m > msInfo.n) {
        // No witnessScript / redeemScript → can't reconstruct the script.
        // This is a metadata-missing failure, NOT a mathematical mismatch.
        return {
            verified: false,
            localKeyPresent: true,
            metadataMissing: true,
            detail: 'Cannot determine M threshold for ' + msInfo.n + '-of-N quorum — witnessScript / redeemScript missing from the PSBT output. Diet PSBT detected; change cannot be trustlessly verified.'
        };
    }

    // 4. DEDUPLICATE pubkeys before sort / reconstruction.
    //
    //    Some wallets (notably BlueWallet diet multisig exports) emit
    //    bip32Derivation sets whose computed pubkeys collide — e.g.
    //    the same cosigner key is listed twice under different
    //    wildcard fingerprints, or the coordinator copies its own
    //    derivation entry on top of a missing one. When the raw array
    //    hits @scure/btc-signer's p2ms builder, strict validation
    //    throws:
    //
    //        "Multisig: non-uniq pubkey: <hex>,<hex>"
    //
    //    which crashes the verification and previously routed the
    //    output to a false-positive Hijack alert. Filter duplicates
    //    here via a hex-string Set before any sort or script
    //    reconstruction.
    //
    //    CRITICAL — PARTIAL QUORUM HANDLING:
    //    We dedupe, but if the resulting unique count is strictly
    //    less than the expected quorum size `msInfo.n` (parsed from
    //    the witnessScript / redeemScript), we DO NOT attempt
    //    reconstruction. A previous iteration of this code dynamically
    //    clamped M and N to `uniquePubkeys.length`, which meant a
    //    Diet PSBT that only supplied the local signer's derivation
    //    entry was being rebuilt as a 1-of-1 script and then compared
    //    against the real M-of-N scriptPubKey — mathematically they
    //    always differ, which triggered a false-positive "Multisig
    //    1-of-1 script MISMATCH" Hijack alert. Instead, a partial
    //    quorum is a metadata-missing condition and must route to
    //    the yellow Diet PSBT unverified-change flow, NOT the red
    //    hijack block.
    const _psbtPkToHex = function(buf) {
        var s = '';
        for (var i = 0; i < buf.length; i++) {
            var h = buf[i].toString(16);
            if (h.length < 2) h = '0' + h;
            s += h;
        }
        return s;
    };
    const seenPkHex = new Set();
    const uniquePubkeys = [];
    for (const pk of derivedPubkeys) {
        if (!pk || !pk.length) continue;
        const hex = _psbtPkToHex(pk);
        if (seenPkHex.has(hex)) {
            console.warn('[PSBT-AUDIT] Dropping duplicate pubkey from multisig reconstruction: ' + hex);
            continue;
        }
        seenPkHex.add(hex);
        uniquePubkeys.push(pk);
    }

    // STRICT PARTIAL-QUORUM GUARD:
    // The expected N of the quorum was already parsed from the
    // witnessScript / redeemScript (msInfo.n). If dedupe left us with
    // fewer unique keys than N, the PSBT is missing cosigner metadata
    // — we CANNOT reconstruct the real M-of-N script. Abort the
    // mathematical comparison and downgrade to the Diet PSBT flow.
    // DO NOT clamp N to uniquePubkeys.length — that builds a smaller
    // script that will never match the on-chain scriptPubKey and
    // produces a false-positive hijack alert.
    if (uniquePubkeys.length < msInfo.n) {
        console.warn('[PSBT-AUDIT] Partial quorum detected: have ' + uniquePubkeys.length + ' unique pubkey(s) but expected N=' + msInfo.n + '. Downgrading to Diet PSBT metadata-missing flow (NOT hijack).');
        return {
            verified: false,
            localKeyPresent: true,
            metadataMissing: true,
            detail: 'Partial quorum metadata (Diet PSBT). Missing cosigner keys: have ' + uniquePubkeys.length + ' of ' + msInfo.n + ' expected for this ' + m + '-of-' + msInfo.n + ' quorum. Change cannot be trustlessly verified — you MUST manually verify this change address on your coordinator before signing.'
        };
    }

    // If, after dedupe, we somehow have MORE keys than N (shouldn't
    // happen with a well-formed PSBT, but guard just in case), that's
    // also a metadata integrity failure — do not proceed.
    if (uniquePubkeys.length > msInfo.n) {
        console.warn('[PSBT-AUDIT] Quorum overflow after dedupe: ' + uniquePubkeys.length + ' unique pubkeys > expected N=' + msInfo.n + '. Aborting reconstruction.');
        return {
            verified: false,
            localKeyPresent: true,
            metadataMissing: true,
            detail: 'Quorum integrity error: ' + uniquePubkeys.length + ' unique pubkeys found but witnessScript declares N=' + msInfo.n + '. PSBT metadata is inconsistent; change cannot be trustlessly verified.'
        };
    }

    // We now have exactly msInfo.n unique pubkeys — the full quorum.
    // Use the real M (from witnessScript/msInfo) and the real N. NO
    // dynamic clamping.

    // 5. Sort pubkeys lexicographically (BIP-67 standard for multisig).
    //    Sorted AFTER dedupe so the final array passed to p2ms is both
    //    unique and canonically ordered.
    const sortedPubkeys = uniquePubkeys.slice().sort((a, b) => {
        const lenMin = Math.min(a.length, b.length);
        for (let i = 0; i < lenMin; i++) {
            if (a[i] !== b[i]) return a[i] - b[i];
        }
        return a.length - b.length;
    });

    // 6. Reconstruct the multisig script and wrap in P2WSH (or P2SH-P2WSH)
    try {
        const msScript = btcLib.p2ms(m, sortedPubkeys);

        let expectedScript;
        if (purposeNum === 48 && scriptTypeNum === 1) {
            // BIP-48 script type 1 = P2SH-P2WSH
            expectedScript = btcLib.p2sh(btcLib.p2wsh(msScript)).script;
        } else {
            // Default: P2WSH (BIP-48 script type 2, or generic multisig)
            expectedScript = btcLib.p2wsh(msScript).script;
        }

        if (!expectedScript) {
            return { verified: false, localKeyPresent: true, metadataMissing: false, detail: 'Failed to generate expected multisig script.' };
        }

        // 7. THE COMPARISON: byte-for-byte match
        if (_psbtScriptsEqual(expectedScript, actualScript)) {
            return {
                verified: true,
                localKeyPresent: true,
                metadataMissing: false,
                detail: 'Multisig ' + m + '-of-' + msInfo.n + ' script verified: reconstructed quorum matches output scriptPubKey. Local key confirmed at index ' + localKeyIndex + '.'
            };
        } else {
            // Script mismatch — log for debugging. This is a REAL mismatch
            // (all metadata was present, full quorum was rebuilt, but the
            // math disagrees). Keep as a hard hijack — do NOT downgrade
            // to metadataMissing.
            console.error('[PSBT-AUDIT] Multisig script mismatch.');
            console.error('[PSBT-AUDIT] Expected:', Array.from(expectedScript).map(b => b.toString(16).padStart(2, '0')).join(''));
            console.error('[PSBT-AUDIT] Actual:  ', actualScript ? Array.from(actualScript).map(b => b.toString(16).padStart(2, '0')).join('') : 'null');
            console.error('[PSBT-AUDIT] M=' + m + ', N=' + msInfo.n + ', pubkeys:', sortedPubkeys.map(p => Array.from(p).map(b => b.toString(16).padStart(2, '0')).join('')));
            return {
                verified: false,
                localKeyPresent: true,
                metadataMissing: false,
                detail: 'Multisig ' + m + '-of-' + msInfo.n + ' script MISMATCH: reconstructed quorum does NOT match output scriptPubKey.'
            };
        }
    } catch (err) {
        console.error('[PSBT-AUDIT] Multisig reconstruction error:', err);
        return { verified: false, localKeyPresent: true, metadataMissing: false, detail: 'Multisig script reconstruction failed: ' + err.message };
    }
}

