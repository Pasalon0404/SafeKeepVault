// =============================================================================
// PSBT v2 (BIP-370) → v0 DOWNGRADE SHIM
// =============================================================================
// BIP-375 mandates PSBTv2, but every downstream code path in this signer — the
// audit engine, the GLOBAL_XPUB / nonWitnessUtxo byte-splicers, and the Silent
// Payment byte-walker — assumes a v0 PSBT with a GLOBAL_UNSIGNED_TX (0x00).
// Rather than teach all of them v2, we rebuild a v0 PSBT in memory at ingest:
//
//   * Read the v2 globals: PSBT_GLOBAL_TX_VERSION (0x02),
//     PSBT_GLOBAL_FALLBACK_LOCKTIME (0x03), INPUT_COUNT (0x04), OUTPUT_COUNT (0x05).
//   * Per input: PSBT_IN_PREVIOUS_TXID (0x0e), PSBT_IN_OUTPUT_INDEX (0x0f),
//     PSBT_IN_SEQUENCE (0x10, default 0xffffffff).
//   * Per output: PSBT_OUT_AMOUNT (0x03), PSBT_OUT_SCRIPT (0x04).
//   * Construct a legacy (non-witness) unsigned tx, inject it as global 0x00.
//   * Strip the v2-only globals (0x02,0x03,0x04,0x05,0x06,0xfb) and every
//     v2-only input/output positional field — but PRESERVE every other key,
//     including the unknown PSBT_OUT_SP_V0_INFO (0x09) so the Phase-2 SP
//     byte-walker still finds it.
//
// BYTE ORDER (critical): per BIP-370 / Bitcoin Core / Sparrow, the 0x0e
// PSBT_IN_PREVIOUS_TXID is stored in INTERNAL (little-endian) byte order — the
// same order used inside a serialized transaction — so it is copied DIRECTLY
// into the unsigned tx with NO reversal. (Note: @scure/btc-signer's own v2
// EXPORT writes this field in display order, which is why we hand-roll the
// downgrade and validate the rebuilt unsigned tx against btc-signer's
// authoritative v0 serialization rather than trusting its v2 output.)
//
// Returns a fresh v0 PSBT Uint8Array, or null on any parse failure (caller
// then surfaces a clear error and refuses the PSBT — never signs blind).
// =============================================================================
function downgradePSBTv2(srcBytes, spCtx) {
    // spCtx (optional) = { masterKey, myFingerprint, btcLib } — required only if
    // the PSBT contains an UNRESOLVED Silent Payment output (0x09 present, no
    // 0x04 script). In that case the shim derives the Taproot script from this
    // seed's input keys (BIP-352) and compiles it into the unsigned tx. The
    // derivation IS the security gate: it throws on missing/foreign input keys.
    //
    // Throws a descriptive Error on any failure so the caller can surface the
    // exact reason (e.g. a missing required field) instead of a generic message.
    if (!srcBytes || srcBytes.length < 5) throw new Error('empty or too-short PSBT');
    if (srcBytes[0] !== 0x70 || srcBytes[1] !== 0x73 ||
        srcBytes[2] !== 0x62 || srcBytes[3] !== 0x74 ||
        srcBytes[4] !== 0xff) throw new Error('bad PSBT magic');

    const u32le = (n) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
    const readU32LE = (b) => (b.length >= 4) ? ((b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0) : null;
    const u32leAt = (b, o) => ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0);

    // Parse a PSBT_IN_WITNESS_UTXO (0x01) value -> scriptPubKey bytes.
    //   value = amount(8 LE) || scriptLen(varint) || script
    const parseWitnessUtxoScript = (val) => {
        if (!val || val.length < 9) return null;
        const sl = _psbtReadVarint(val, 8);
        if (!sl) return null;
        if (sl.next + sl.value > val.length) return null;
        return val.slice(sl.next, sl.next + sl.value);
    };
    // Parse a BIP32_DERIVATION (0x06) value -> { fingerprint:Uint8Array(4), path:[u32...] }
    const parseBip32Der = (val) => {
        if (!val || val.length < 4 || (val.length - 4) % 4 !== 0) return null;
        const fingerprint = val.slice(0, 4);
        const path = [];
        for (let o = 4; o + 4 <= val.length; o += 4) path.push(u32leAt(val, o));
        return { fingerprint, path };
    };
    // Parse a TAP_BIP32_DERIVATION (0x16) value -> { fingerprint, path }
    //   value = hashCount(compactSize) || hashes(32*N) || fingerprint(4) || path(u32*)
    const parseTapBip32Der = (val) => {
        if (!val) return null;
        const hc = _psbtReadVarint(val, 0);
        if (!hc) return null;
        let o = hc.next + hc.value * 32;
        if (o + 4 > val.length) return null;
        const fingerprint = val.slice(o, o + 4);
        o += 4;
        const path = [];
        for (; o + 4 <= val.length; o += 4) path.push(u32leAt(val, o));
        return { fingerprint, path };
    };

    let off = 5;

    // ---- Parse global map ----
    // Required (BIP-370): TX_VERSION (0x02), INPUT_COUNT (0x04), OUTPUT_COUNT (0x05),
    //   PSBT_GLOBAL_VERSION (0xfb).
    // Optional: FALLBACK_LOCKTIME (0x03, default 0), TX_MODIFIABLE (0x06, ignored).
    let txVersion = null, fallbackLocktime = null, inputCount = null, outputCount = null, psbtVersion = null;
    const globalKeep = []; // {key:Uint8Array(type+keydata), value:Uint8Array}
    while (off < srcBytes.length) {
        const klr = _psbtReadVarint(srcBytes, off);
        if (!klr) throw new Error('truncated global key varint');
        off = klr.next;
        if (klr.value === 0) break; // global terminator
        const keyLen = klr.value;
        const keyStart = off;
        const keyType = srcBytes[keyStart];
        const keyBytes = srcBytes.slice(keyStart, keyStart + keyLen);
        off += keyLen;
        const vlr = _psbtReadVarint(srcBytes, off);
        if (!vlr) throw new Error('truncated global value varint');
        off = vlr.next;
        if (off + vlr.value > srcBytes.length) throw new Error('global value runs past end of PSBT');
        const val = srcBytes.slice(off, off + vlr.value);
        off += vlr.value;
        switch (keyType) {
            case 0x02: txVersion = readU32LE(val); break;
            case 0x03: { const v = readU32LE(val); fallbackLocktime = (v === null ? 0 : v); break; }
            case 0x04: { const c = _psbtReadVarint(val, 0); inputCount = c ? c.value : null; break; }
            case 0x05: { const c = _psbtReadVarint(val, 0); outputCount = c ? c.value : null; break; }
            case 0x06: break;                 // PSBT_GLOBAL_TX_MODIFIABLE — optional, drop
            case 0xfb: psbtVersion = readU32LE(val); break;
            default: globalKeep.push({ key: keyBytes, value: val }); // 0x01 xpub, 0xfc, unknowns
        }
    }
    if (psbtVersion !== 2) throw new Error('PSBT_GLOBAL_VERSION (0xfb) is not 2 (got ' + psbtVersion + ')');
    if (txVersion === null) throw new Error('missing required PSBT_GLOBAL_TX_VERSION (0x02)');
    if (inputCount === null) throw new Error('missing required PSBT_GLOBAL_INPUT_COUNT (0x04)');
    if (outputCount === null) throw new Error('missing required PSBT_GLOBAL_OUTPUT_COUNT (0x05)');
    if (inputCount < 0 || outputCount < 0) throw new Error('negative input/output count');
    // FALLBACK_LOCKTIME is optional → default 0x00000000.
    if (fallbackLocktime === null) fallbackLocktime = 0;

    // ---- Parse input maps ----
    // Required: PREVIOUS_TXID (0x0e), OUTPUT_INDEX (0x0f).
    // Optional: SEQUENCE (0x10, default 0xffffffff), REQUIRED_TIME_LOCKTIME (0x11),
    //   REQUIRED_HEIGHT_LOCKTIME (0x12).
    const inputMaps = [];
    let maxTimeLock = null, maxHeightLock = null; // BIP-370 nLockTime computation
    for (let i = 0; i < inputCount; i++) {
        const keep = [];
        let prevTxid = null, vout = null, sequence = 0xffffffff;
        // Synthetic input object (btc-signer shape) for SP key derivation.
        const synth = { witnessUtxo: null, bip32Derivation: [], tapBip32Derivation: [] };
        while (off < srcBytes.length) {
            const klr = _psbtReadVarint(srcBytes, off);
            if (!klr) throw new Error('truncated input ' + i + ' key varint');
            off = klr.next;
            if (klr.value === 0) break; // input terminator
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = srcBytes[keyStart];
            const keyBytes = srcBytes.slice(keyStart, keyStart + keyLen);
            off += keyLen;
            const vlr = _psbtReadVarint(srcBytes, off);
            if (!vlr) throw new Error('truncated input ' + i + ' value varint');
            off = vlr.next;
            if (off + vlr.value > srcBytes.length) throw new Error('input ' + i + ' value runs past end of PSBT');
            const val = srcBytes.slice(off, off + vlr.value);
            off += vlr.value;
            switch (keyType) {
                case 0x0e: prevTxid = val; break;     // INTERNAL order — copy as-is
                case 0x0f: vout = readU32LE(val); break;
                case 0x10: { const s = readU32LE(val); sequence = (s === null ? 0xffffffff : s); break; }
                case 0x11: { const t = readU32LE(val); if (t !== null) maxTimeLock = (maxTimeLock === null ? t : Math.max(maxTimeLock, t)); break; }
                case 0x12: { const h = readU32LE(val); if (h !== null) maxHeightLock = (maxHeightLock === null ? h : Math.max(maxHeightLock, h)); break; }
                case 0x01: { const sc = parseWitnessUtxoScript(val); if (sc) synth.witnessUtxo = { script: sc }; keep.push({ key: keyBytes, value: val }); break; }
                case 0x06: { const d = parseBip32Der(val); if (d) synth.bip32Derivation.push([keyBytes.slice(1), d]); keep.push({ key: keyBytes, value: val }); break; }
                case 0x16: { const d = parseTapBip32Der(val); if (d) synth.tapBip32Derivation.push([keyBytes.slice(1), d]); keep.push({ key: keyBytes, value: val }); break; }
                default: keep.push({ key: keyBytes, value: val });
            }
        }
        if (!prevTxid || prevTxid.length !== 32) throw new Error('input ' + i + ' missing/invalid PSBT_IN_PREVIOUS_TXID (0x0e)');
        if (vout === null) throw new Error('input ' + i + ' missing PSBT_IN_OUTPUT_INDEX (0x0f)');
        inputMaps.push({ keep, prevTxid, vout, sequence, synth });
    }

    // ---- Parse output maps ----
    // Required: AMOUNT (0x03). SCRIPT (0x04) is required for a normal output, but
    // an UNRESOLVED Silent Payment output (PSBT_OUT_SP_V0_INFO 0x09 present)
    // legitimately omits it — the signer must derive the Taproot script. We keep
    // the 0x09 value so the derive-and-fill pass below can resolve it.
    const outputMaps = [];
    for (let o = 0; o < outputCount; o++) {
        const keep = [];
        let amount = null, script = null, spInfo = null;
        while (off < srcBytes.length) {
            const klr = _psbtReadVarint(srcBytes, off);
            if (!klr) throw new Error('truncated output ' + o + ' key varint');
            off = klr.next;
            if (klr.value === 0) break; // output terminator
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = srcBytes[keyStart];
            const keyBytes = srcBytes.slice(keyStart, keyStart + keyLen);
            off += keyLen;
            const vlr = _psbtReadVarint(srcBytes, off);
            if (!vlr) throw new Error('truncated output ' + o + ' value varint');
            off = vlr.next;
            if (off + vlr.value > srcBytes.length) throw new Error('output ' + o + ' value runs past end of PSBT');
            const val = srcBytes.slice(off, off + vlr.value);
            off += vlr.value;
            switch (keyType) {
                case 0x03: amount = val; break;       // 8-byte LE — copy as-is
                case 0x04: script = val; break;       // stripped from v0 map (lives in the tx)
                case 0x09: spInfo = val; keep.push({ key: keyBytes, value: val }); break; // SP info — preserve
                default: keep.push({ key: keyBytes, value: val }); // PRESERVES other unknowns
            }
        }
        if (!amount || amount.length !== 8) throw new Error('output ' + o + ' missing/invalid PSBT_OUT_AMOUNT (0x03)');
        if (script === null && !spInfo) throw new Error('output ' + o + ' has no PSBT_OUT_SCRIPT (0x04)');
        outputMaps.push({ keep, amount, script, spInfo });
    }

    // ---- DERIVE-AND-FILL: resolve unresolved Silent Payment outputs ----
    // For any output that carries PSBT_OUT_SP_V0_INFO (0x09) but no scriptPubKey,
    // derive the final Taproot output (BIP-352) from THIS seed's input keys and
    // compile it into the unsigned tx. The derivation is the security gate: it
    // throws if we cannot prove control of every input. (Note: 0x04 is a v2-only
    // field — adding it to a v0 output map makes btc-signer reject the PSBT, so
    // the resolved script lives only in the unsigned tx. The downstream audit
    // re-derives and confirms it, and renders the sp1 badge from the 0x09 field.)
    const needsFill = outputMaps.some(om => om.script === null && om.spInfo);
    const hasAnySp = outputMaps.some(om => !!om.spInfo);
    if (hasAnySp) {
        const SP = (typeof window !== 'undefined') ? window.SilentPayments : null;
        if (needsFill) {
            if (!SP) throw new Error('Silent Payments module not loaded — cannot derive the Silent Payment output');
            if (!spCtx || !spCtx.masterKey) throw new Error('this PSBT contains an unresolved Silent Payment output, but no seed is loaded to derive it');
            const I = SP._internal;
            // Sum every input private key (proves control) + collect outpoints.
            const sumInputs = [];
            const outpoints = [];
            for (let i = 0; i < inputMaps.length; i++) {
                const im = inputMaps[i];
                // prevTxid is INTERNAL byte order; the SP module wants display hex.
                outpoints.push({ txid: I.bytesToHex(im.prevTxid.slice().reverse()), vout: im.vout });
                // SP -> SP: an SP input has no bip32/tap derivation entries, only
                // the proprietary 0x1f / 0x20 fields. Recover its tweaked spending
                // key (d = b_spend + t_k) first; the standard BIP-32 matcher is
                // only used for ordinary inputs.
                let k = _psbtTryRecoverSpInputKey(spCtx.masterKey, im, i);
                if (!k) {
                    k = _psbtDeriveInputKeyForSP(spCtx.btcLib, spCtx.masterKey, spCtx.myFingerprint, im.synth);
                    if (!k) console.log('[PSBT] Standard BIP-32 derive input ' + (i + 1) + ': returned null (no matching bip32/tap entry, or derived key did not match scriptPubKey) — input is not ours');
                }
                if (!k) {
                    const summary = _psbtSummarizeInputForDiag(im);
                    throw new Error('could not derive the private key for input ' + (i + 1) +
                        ' from this seed. Input shape: ' + summary + '. ' +
                        'Every input must belong to this wallet to spend to a Silent Payment (single-signer only). ' +
                        'See the [PSBT] console lines above for the per-check failure reason.');
                }
                sumInputs.push(k);
            }
            const aSum = SP.sumInputPrivateKeys(sumInputs);
            const inputHashScalar = SP.computeInputHash(outpoints, aSum.sumPubkey).inputHashScalar;
            // k counter per scan key (BIP-352 groups outputs by B_scan, in order).
            // Also collect the unique recipient scan keys for the per-input proofs.
            const kByScan = new Map();
            const uniqScan = new Map(); // scanHex -> scanKey bytes
            for (const om of outputMaps) {
                if (!om.spInfo) continue;
                const info = SP.parseSpOutInfo(om.spInfo);
                const scanHex = I.bytesToHex(info.scanKey);
                if (!uniqScan.has(scanHex)) uniqScan.set(scanHex, info.scanKey);
                const kIdx = kByScan.get(scanHex) || 0;
                kByScan.set(scanHex, kIdx + 1);
                if (om.script !== null) continue; // already resolved → leave for the verify gate
                const ss = SP.computeEcdhSharedSecret(inputHashScalar, aSum.aScalar, info.scanKey);
                om.script = SP.deriveOutputScript(ss, info.spendKey, kIdx).scriptPubKey;
            }

            // ---- BIP-375 per-input proofs ----
            // Sparrow's coordinator rules require every eligible input to carry a
            // PSBT_IN_SP_ECDH_SHARE (0x1d) and PSBT_IN_SP_DLEQ (0x1e) per recipient
            // scan key. share_i = a_i·B_scan ; the DLEQ proves the share uses the
            // same a_i as the input pubkey. We do TWO things with each proof:
            //   (a) push it into the v0 input map (visible to any v0 consumer), AND
            //   (b) stash a ready-to-splice kv record in the module global
            //       _psbtSpInputProofs. The v2 export merge injects from the stash,
            //       NOT from the re-parsed bytes — btc-signer's signIdx() strips
            //       unknown input fields and a byte re-walk is fragile, so the
            //       in-memory stash is the reliable carrier into the v2 envelope.
            //
            // Fail LOUD if the proof generators are missing (stale build). Silently
            // omitting them is exactly what produced Sparrow's rejection:
            // "Eligible input ... must provide PSBT_IN_SP_ECDH_SHARE and ...".
            if (typeof SP.computeInputEcdhShare !== 'function' ||
                typeof SP.generateDleqProof   !== 'function' ||
                typeof SP.spInputScalar       !== 'function') {
                console.error('[PSBT] BIP-375 proof generators missing from the SilentPayments module ' +
                    '(computeInputEcdhShare / generateDleqProof / spInputScalar). This is almost certainly ' +
                    'a STALE BUILD — rebuild with `node build-offline.mjs`. Refusing to emit a Silent ' +
                    'Payment PSBT that Sparrow would reject for missing 0x1d/0x1e.');
                throw new Error('BIP-375 proof generation unavailable (stale build?): the Silent Payments ' +
                    'module is missing computeInputEcdhShare/generateDleqProof/spInputScalar. Rebuild required.');
            }
            // Build-freshness canary: run the OFFICIAL BIP-375 DLEQ known-answer
            // through the live verifier. PASS => the cbytes(G) challenge fix is
            // present in THIS build; FAIL => a stale build whose proofs Sparrow
            // will reject as "must provide PSBT_IN_SP_ECDH_SHARE and ...".
            if (typeof SP.selfTestDleqOfficialVector === 'function') {
                const dleqOK = SP.selfTestDleqOfficialVector();
                console.log('[PSBT] DLEQ official BIP-375 known-answer self-test: ' +
                    (dleqOK ? 'PASS (cbytes(G) fix is live)' :
                              'FAIL — STALE BUILD: this build omits the cbytes(G) fix, so Sparrow ' +
                              'will reject the proofs. Pull latest + `node build-offline.mjs`.'));
                if (!dleqOK) {
                    throw new Error('DLEQ known-answer self-test FAILED — this build predates the BIP-374 ' +
                        'cbytes(G) fix and would emit proofs Sparrow rejects. Rebuild from latest source.');
                }
            }
            // Serialize a single <keylen><key><vallen><value> PSBT kv record.
            const _kvBytes = (key, value) => {
                const kl = _psbtWriteVarint(key.length);
                const vl = _psbtWriteVarint(value.length);
                const b = new Uint8Array(kl.length + key.length + vl.length + value.length);
                let p = 0;
                b.set(kl, p); p += kl.length;
                b.set(key, p); p += key.length;
                b.set(vl, p); p += vl.length;
                b.set(value, p); p += value.length;
                return b;
            };
            const _stash = inputMaps.map(() => []);
            let _proofFieldsWritten = 0;
            for (let i = 0; i < inputMaps.length; i++) {
                const aI = SP.spInputScalar(sumInputs[i].privKey, sumInputs[i].isTaproot);
                for (const scanKey of uniqScan.values()) {
                    const share = SP.computeInputEcdhShare(aI, scanKey);            // 33-byte point
                    const proof = SP.generateDleqProof(aI, scanKey);                // 64-byte DLEQ
                    // keydata = the 33-byte recipient scan key for both fields.
                    const ecdhKey = new Uint8Array(1 + scanKey.length); ecdhKey[0] = 0x1d; ecdhKey.set(scanKey, 1);
                    const dleqKey = new Uint8Array(1 + scanKey.length); dleqKey[0] = 0x1e; dleqKey.set(scanKey, 1);
                    inputMaps[i].keep.push({ key: ecdhKey, value: share });
                    inputMaps[i].keep.push({ key: dleqKey, value: proof });
                    // (b) stash ready-to-splice kv records for the v2 merge.
                    _stash[i].push({ type: 0x1d, keyData: scanKey, kvBytes: _kvBytes(ecdhKey, share) });
                    _stash[i].push({ type: 0x1e, keyData: scanKey, kvBytes: _kvBytes(dleqKey, proof) });
                    _proofFieldsWritten += 2;
                }
            }
            _psbtSpInputProofs = _stash;
            console.log('[PSBT] downgrade: wrote ' + _proofFieldsWritten + ' BIP-375 proof field(s) ' +
                '(0x1d/0x1e) across ' + inputMaps.length + ' input(s) for ' + uniqScan.size + ' scan key(s); ' +
                'stashed in _psbtSpInputProofs for the v2 merge.');

            // ---- BIP-375 GLOBAL ECDH share + DLEQ (0x07 / 0x08) ----
            // This signer holds the private key for EVERY eligible input (single-
            // signer), so per BIP-375 it SHOULD emit a GLOBAL share rather than only
            // per-input shares: "If the Signer has the private keys for all eligible
            // inputs, the Signer should generate a global ECDH share." Sparrow's
            // hardware-signer verification path expects the global share for a single
            // signer. Computed from the SUMMED key:
            //   an    = Σ aᵢ  (BIP-352 sum, parity-adjusted; == aSum.aScalar)
            //   share = an · B_scan            (no input_hash — that's applied later)
            //   proof = GenerateProof(an, B_scan) ; its A = an·G = Σ(input pubkeys)
            // Validated against the official "single-signer using global ECDH share"
            // BIP-375 vector. Lives in the v2 GLOBAL map, keyed by the scan key.
            const _gstash = [];
            for (const scanKey of uniqScan.values()) {
                const gShare = SP.computeInputEcdhShare(aSum.aScalar, scanKey); // an·B_scan (33B)
                const gProof = SP.generateDleqProof(aSum.aScalar, scanKey);     // 64B DLEQ, A = an·G
                const gEcdhKey = new Uint8Array(1 + scanKey.length); gEcdhKey[0] = 0x07; gEcdhKey.set(scanKey, 1);
                const gDleqKey = new Uint8Array(1 + scanKey.length); gDleqKey[0] = 0x08; gDleqKey.set(scanKey, 1);
                _gstash.push({ type: 0x07, keyData: scanKey, kvBytes: _kvBytes(gEcdhKey, gShare) });
                _gstash.push({ type: 0x08, keyData: scanKey, kvBytes: _kvBytes(gDleqKey, gProof) });
            }
            _psbtSpGlobalProofs = _gstash;
            console.log('[PSBT] downgrade: wrote ' + _gstash.length + ' BIP-375 GLOBAL proof field(s) ' +
                '(0x07/0x08) for ' + uniqScan.size + ' scan key(s); stashed in _psbtSpGlobalProofs.');
        }
    }
    // Defensive: every output must now have a script to build the tx.
    for (let o = 0; o < outputMaps.length; o++) {
        if (outputMaps[o].script === null) throw new Error('output ' + o + ' still has no script after derive-and-fill');
    }

    // ---- Determine nLockTime (BIP-370) ----
    // Height-based locktimes take precedence over time-based; if neither input
    // requires a locktime, use the fallback (default 0).
    let lockTime;
    if (maxHeightLock !== null) lockTime = maxHeightLock;
    else if (maxTimeLock !== null) lockTime = maxTimeLock;
    else lockTime = fallbackLocktime;

    // ---- Build the legacy (non-witness) unsigned transaction ----
    const parts = [];
    parts.push(u32le(txVersion));
    parts.push(_psbtWriteVarint(inputCount));
    for (const im of inputMaps) {
        parts.push(im.prevTxid);              // 32 bytes, internal order
        parts.push(u32le(im.vout));
        parts.push(new Uint8Array([0x00]));   // empty scriptSig (unsigned)
        parts.push(u32le(im.sequence));
    }
    parts.push(_psbtWriteVarint(outputCount));
    for (const om of outputMaps) {
        parts.push(om.amount);                // 8 bytes LE
        parts.push(_psbtWriteVarint(om.script.length));
        parts.push(om.script);
    }
    parts.push(u32le(lockTime));

    // ---- Re-emit a v0 PSBT ----
    const out = [];
    const emitKV = (keyBytes, value) => {
        out.push(_psbtWriteVarint(keyBytes.length));
        out.push(keyBytes);
        out.push(_psbtWriteVarint(value.length));
        out.push(value);
    };
    out.push(new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff])); // magic
    // global: unsigned tx (0x00) first, then preserved globals (0x01 xpub, etc.)
    let unsignedTxLen = 0; for (const p of parts) unsignedTxLen += p.length;
    const unsignedTx = new Uint8Array(unsignedTxLen);
    { let p = 0; for (const s of parts) { unsignedTx.set(s, p); p += s.length; } }
    emitKV(new Uint8Array([0x00]), unsignedTx);
    for (const g of globalKeep) emitKV(g.key, g.value);
    out.push(new Uint8Array([0x00])); // global terminator
    // inputs: kept keys only (v2 positional fields stripped) + terminator
    for (const im of inputMaps) {
        for (const kv of im.keep) emitKV(kv.key, kv.value);
        out.push(new Uint8Array([0x00]));
    }
    // outputs: kept keys only (amount/script now in the tx) + terminator
    for (const om of outputMaps) {
        for (const kv of om.keep) emitKV(kv.key, kv.value);
        out.push(new Uint8Array([0x00]));
    }

    let total = 0; for (const s of out) total += s.length;
    const result = new Uint8Array(total);
    let p = 0; for (const s of out) { result.set(s, p); p += s.length; }
    return result;
}


