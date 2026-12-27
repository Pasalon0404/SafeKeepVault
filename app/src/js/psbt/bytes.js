// =============================================================================
// PSBT BYTE-LEVEL nonWitnessUtxo PRESERVATION
// =============================================================================
// Electrum's broadcast pre-flight (post CVE-2020-14199 hardening) requires
// PSBT_IN_NON_WITNESS_UTXO (key 0x00) on every SegWit input even after
// finalization, as defense against the "SegWit fee inflation" attack. The
// @scure/btc-signer round-trip (fromPSBT → finalize → toPSBT) drops that
// field once final_script_witness is set, because the library treats the
// full prev tx as redundant for signature math. The result is a finalized
// PSBT that broadcasts fine via raw-hex extraction but is rejected by
// Electrum's PSBT loader.
//
// FIX STRATEGY — strict "do no harm":
//   1. Before signing, snapshot the raw nonWitnessUtxo blob from each
//      input of the ORIGINAL source PSBT bytes. Library state is never
//      touched; we parse the wire format directly.
//   2. After tx.toPSBT() emits the finalized PSBT, surgically inject the
//      0x00 key-value pair back into each input map that lost it. We
//      check for an existing 0x00 key and skip injection if the library
//      already preserved it (no double-writes).
//   3. Any parse/inject failure falls back silently to the unmodified
//      library output. The signed PSBT is never lost.
//
// This is byte-only surgery — no other field is touched. bip32_derivation,
// witnessUtxo, redeemScript, witnessScript, final_script_witness, and
// global xpubs all pass through untouched. Sparrow/Nunchuk/BlueWallet
// signed-PSBT acceptance is therefore byte-for-byte identical to the
// pre-fix behavior, except the nonWitnessUtxo blob the wallet itself
// sent us is replayed back verbatim.
// =============================================================================

// Read a Bitcoin compact-size varint from buf at offset off.
// Returns { value: <Number>, next: <off after varint> } or null on bad input.
// 0xff (uint64) is rejected — PSBTs > 4GB are not a real-world case here.
function _psbtReadVarint(buf, off) {
    if (off >= buf.length) return null;
    const b = buf[off];
    if (b < 0xfd) return { value: b, next: off + 1 };
    if (b === 0xfd) {
        if (off + 3 > buf.length) return null;
        return { value: buf[off + 1] | (buf[off + 2] << 8), next: off + 3 };
    }
    if (b === 0xfe) {
        if (off + 5 > buf.length) return null;
        const v = ((buf[off + 1]) | (buf[off + 2] << 8) | (buf[off + 3] << 16) | (buf[off + 4] << 24)) >>> 0;
        return { value: v, next: off + 5 };
    }
    return null;
}

// Encode a Bitcoin compact-size varint as a fresh Uint8Array.
function _psbtWriteVarint(value) {
    if (value < 0xfd) return new Uint8Array([value]);
    if (value <= 0xffff) {
        return new Uint8Array([0xfd, value & 0xff, (value >>> 8) & 0xff]);
    }
    if (value <= 0xffffffff) {
        return new Uint8Array([
            0xfe,
            value & 0xff,
            (value >>> 8) & 0xff,
            (value >>> 16) & 0xff,
            (value >>> 24) & 0xff
        ]);
    }
    throw new Error('varint value out of supported range');
}

// Count inputs in the PSBT_GLOBAL_UNSIGNED_TX blob without parsing the
// whole transaction. The blob is a non-segwit-serialized tx (per BIP-174):
//   version(4) | input_count(varint) | inputs... | output_count(varint) | outputs... | locktime(4)
// We only need input_count, which lives at offset 4.
function _psbtCountTxInputs(unsignedTxBytes) {
    if (!unsignedTxBytes || unsignedTxBytes.length < 5) return null;
    const r = _psbtReadVarint(unsignedTxBytes, 4);
    return r ? r.value : null;
}

// Count outputs in the PSBT_GLOBAL_UNSIGNED_TX blob. The unsigned tx is a
// legacy (non-witness) serialization, so we can walk it linearly:
//   version(4) | vin_count(varint) | [txid(32) vout(4) scriptSig(varint+bytes) seq(4)]... | vout_count(varint) | ...
// We only need vout_count, which sits right after the input list.
function _psbtCountTxOutputs(unsignedTxBytes) {
    if (!unsignedTxBytes || unsignedTxBytes.length < 5) return null;
    let off = 4; // skip version
    const vin = _psbtReadVarint(unsignedTxBytes, off);
    if (!vin) return null;
    off = vin.next;
    for (let i = 0; i < vin.value; i++) {
        off += 36; // txid(32) + vout(4)
        const sl = _psbtReadVarint(unsignedTxBytes, off);
        if (!sl) return null;
        off = sl.next + sl.value; // scriptSig length + bytes
        off += 4; // sequence
        if (off > unsignedTxBytes.length) return null;
    }
    const vout = _psbtReadVarint(unsignedTxBytes, off);
    return vout ? vout.value : null;
}

// =============================================================================
// PSBT_OUT_SP_V0_INFO (BIP-375, key type 0x09) BYTE-LEVEL EXTRACTION
// =============================================================================
// @scure/btc-signer 2.0.1 does not understand the Silent Payment output field,
// so we read it straight off the wire — exactly mirroring the byte-walk in
// _psbtSnapshotNonWitnessUtxos. Returns a Map<outputIndex, Uint8Array(value)>
// where each value is the 67-byte  version(1)||B_scan(33)||B_spend(33)  blob,
// or null on any parse failure / if no SP outputs are present.
// =============================================================================
function _psbtSnapshotSpOutputs(srcBytes) {
    try {
        if (!srcBytes || srcBytes.length < 5) return null;
        if (srcBytes[0] !== 0x70 || srcBytes[1] !== 0x73 ||
            srcBytes[2] !== 0x62 || srcBytes[3] !== 0x74 ||
            srcBytes[4] !== 0xff) return null;

        let off = 5;
        let inputCount = null;
        let unsignedTx = null;

        // Walk global section until 0x00 terminator; capture the unsigned tx.
        while (off < srcBytes.length) {
            const klr = _psbtReadVarint(srcBytes, off);
            if (!klr) return null;
            off = klr.next;
            if (klr.value === 0) break; // global terminator
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = srcBytes[keyStart];
            off += keyLen;
            const vlr = _psbtReadVarint(srcBytes, off);
            if (!vlr) return null;
            off = vlr.next;
            const valStart = off;
            const valEnd = valStart + vlr.value;
            if (valEnd > srcBytes.length) return null;
            if (keyType === 0x00 && keyLen === 1 && unsignedTx === null) {
                unsignedTx = srcBytes.slice(valStart, valEnd);
                inputCount = _psbtCountTxInputs(unsignedTx);
            }
            off = valEnd;
        }
        if (unsignedTx === null || inputCount === null || inputCount < 0) return null;
        const outputCount = _psbtCountTxOutputs(unsignedTx);
        if (outputCount === null || outputCount < 0) return null;

        // Skip every input map (each terminated by 0x00).
        for (let i = 0; i < inputCount; i++) {
            while (off < srcBytes.length) {
                const klr = _psbtReadVarint(srcBytes, off);
                if (!klr) return null;
                off = klr.next;
                if (klr.value === 0) break; // input terminator
                const keyLen = klr.value;
                off += keyLen;
                const vlr = _psbtReadVarint(srcBytes, off);
                if (!vlr) return null;
                off = vlr.next + vlr.value;
                if (off > srcBytes.length) return null;
            }
        }

        // Walk each output map, collecting key type 0x09 (PSBT_OUT_SP_V0_INFO).
        const result = new Map();
        for (let o = 0; o < outputCount; o++) {
            while (off < srcBytes.length) {
                const klr = _psbtReadVarint(srcBytes, off);
                if (!klr) return null;
                off = klr.next;
                if (klr.value === 0) break; // output terminator
                const keyLen = klr.value;
                const keyStart = off;
                const keyType = srcBytes[keyStart];
                off += keyLen;
                const vlr = _psbtReadVarint(srcBytes, off);
                if (!vlr) return null;
                off = vlr.next;
                const valStart = off;
                const valEnd = valStart + vlr.value;
                if (valEnd > srcBytes.length) return null;
                if (keyType === 0x09 && keyLen === 1) {
                    result.set(o, srcBytes.slice(valStart, valEnd));
                }
                off = valEnd;
            }
        }
        return result.size > 0 ? result : null;
    } catch (e) {
        return null;
    }
}

// =============================================================================
// MERGE SIGNATURES FROM THE SIGNED v0 BACK INTO THE ORIGINAL v2 ENVELOPE
// =============================================================================
// BIP-375 mandates PSBTv2 for Silent Payment transactions; Sparrow refuses to
// merge signatures from a v0 PSBT. We sign the downgraded v0, then lift the
// freshly-produced signature fields out of it and splice them into the saved
// original v2 envelope (which legally retains the 0x09/0x0a SP fields), so the
// exported payload is a valid v2 PSBT carrying our signatures.
//
// Signature fields lifted, per input:
//   PSBT_IN_PARTIAL_SIG    (0x02)  ECDSA partial sig     (key = pubkey)
//   PSBT_IN_TAP_KEY_SIG    (0x13)  Taproot key-path sig  (keyless)
//   PSBT_IN_TAP_SCRIPT_SIG (0x14)  Taproot script-path   (key = xonly||leafhash)
//
// signedV0Bytes MUST be the SIGNED-but-NOT-finalized PSBT (finalize() replaces
// partial sigs with final scriptSig/witness). Input order is identical between
// the v0 and the v2 (the downgrade preserves it), so input index i maps 1:1.
// Throws on any structural problem so the caller can FAIL CLOSED rather than
// export a PSBT that Sparrow will silently reject.
function _psbtMergeSignaturesIntoV2(signedV0Bytes, originalV2Bytes, proofSrcBytes) {
    // Per-input fields ported into the v2 envelope, FROM TWO SOURCES:
    //   • signatures (0x02 PARTIAL_SIG, 0x13 TAP_KEY_SIG, 0x14 TAP_SCRIPT_SIG)
    //     come from signedV0Bytes (the SIGNED v0).
    //   • BIP-375 SP proofs (0x1d SP_ECDH_SHARE, 0x1e SP_DLEQ) come from
    //     proofSrcBytes (the PRE-SIGN downgraded v0). They live there because
    //     btc-signer's signIdx() strips unknown input fields, so they do NOT
    //     survive into signedV0Bytes — but the downgrade wrote them into the
    //     pre-sign v0 (== _psbtLoadedBytes). Input order is identical across
    //     all three PSBTs, so input index i maps 1:1.
    const SIG_TYPES   = { 0x02: true, 0x13: true, 0x14: true };
    const PROOF_TYPES = { 0x1d: true, 0x1e: true };
    const _hex = (u) => { let s = ''; for (let i = 0; i < u.length; i++) s += u[i].toString(16).padStart(2, '0'); return s; };
    const _magicOK = (b) => b && b.length >= 5 && b[0] === 0x70 && b[1] === 0x73 && b[2] === 0x62 && b[3] === 0x74 && b[4] === 0xff;
    if (!_magicOK(signedV0Bytes)) throw new Error('signed v0: bad PSBT magic');
    if (!_magicOK(originalV2Bytes)) throw new Error('original v2: bad PSBT magic');

    // Walk a v0 PSBT's input maps, collecting kv pairs whose key type is in
    // `types`. Returns Map<inputIdx, [{type, keyData, kvBytes}]>. v0 input count
    // comes from the GLOBAL_UNSIGNED_TX (0x00) record.
    const _extractV0InputFields = (bytes, types, label) => {
        let o = 5, unsigned = null, inCount = null;
        while (o < bytes.length) {
            const klr = _psbtReadVarint(bytes, o);
            if (!klr) throw new Error(label + ': truncated global key');
            o = klr.next;
            if (klr.value === 0) break;
            const keyLen = klr.value;
            const keyType = bytes[o];
            o += keyLen;
            const vlr = _psbtReadVarint(bytes, o);
            if (!vlr) throw new Error(label + ': truncated global value');
            o = vlr.next;
            const ve = o + vlr.value;
            if (ve > bytes.length) throw new Error(label + ': global value overruns');
            if (keyType === 0x00 && keyLen === 1 && unsigned === null) {
                unsigned = bytes.slice(o, ve);
                inCount = _psbtCountTxInputs(unsigned);
            }
            o = ve;
        }
        if (inCount === null || inCount < 0) throw new Error(label + ': missing input count');
        const byInput = new Map();
        for (let i = 0; i < inCount; i++) {
            const found = [];
            while (o < bytes.length) {
                const kvStart = o;
                const klr = _psbtReadVarint(bytes, o);
                if (!klr) throw new Error(label + ': truncated input ' + i + ' key');
                o = klr.next;
                if (klr.value === 0) break;
                const keyLen = klr.value;
                const keyStart = o;
                const keyType = bytes[keyStart];
                const keyData = bytes.slice(keyStart + 1, keyStart + keyLen);
                o += keyLen;
                const vlr = _psbtReadVarint(bytes, o);
                if (!vlr) throw new Error(label + ': truncated input ' + i + ' value');
                o = vlr.next;
                const ve = o + vlr.value;
                if (ve > bytes.length) throw new Error(label + ': input value overruns');
                o = ve;
                if (types[keyType]) found.push({ type: keyType, keyData, kvBytes: bytes.slice(kvStart, ve) });
            }
            if (found.length) byInput.set(i, found);
        }
        return { byInput, unsigned, inCount };
    };

    // ---- 1. Extract signatures (signed v0) + SP proofs (pre-sign v0) ----
    const _sigEx = _extractV0InputFields(signedV0Bytes, SIG_TYPES, 'signed v0');
    const sigsByInput = _sigEx.byInput;
    const v0Unsigned = _sigEx.unsigned;
    if (sigsByInput.size === 0) throw new Error('no signatures (0x02/0x13/0x14) found in signed v0');

    // SP proofs (0x1d/0x1e): PREFER the in-memory stash that downgradePSBTv2 built
    // (_psbtSpInputProofs). It holds ready-to-splice {type, keyData, kvBytes}
    // records and is immune to btc-signer's signIdx() stripping unknown fields and
    // to any byte re-walk fragility. Fall back to extracting from proofSrcBytes
    // (the pre-sign downgraded v0) only when the stash is unavailable — e.g. a
    // non-SP flow or an unexpected state reset.
    let proofsByInput = new Map();
    let proofSource = 'none';
    if (typeof _psbtSpInputProofs !== 'undefined' && Array.isArray(_psbtSpInputProofs)) {
        for (let i = 0; i < _psbtSpInputProofs.length; i++) {
            const arr = _psbtSpInputProofs[i];
            if (arr && arr.length) proofsByInput.set(i, arr.slice());
        }
        if (proofsByInput.size > 0) proofSource = 'stash';
    }
    if (proofsByInput.size === 0 && proofSrcBytes && _magicOK(proofSrcBytes)) {
        proofsByInput = _extractV0InputFields(proofSrcBytes, PROOF_TYPES, 'proof-src v0').byInput;
        if (proofsByInput.size > 0) proofSource = 'bytes';
    }
    let _proofFieldCount = 0; proofsByInput.forEach(a => { _proofFieldCount += a.length; });
    console.log('[PSBT] v2 merge: ' + _proofFieldCount + ' BIP-375 proof field(s) (0x1d/0x1e) across ' +
        proofsByInput.size + ' input(s) available to inject (source: ' + proofSource + ').');

    // Extract the resolved output scriptPubKeys from the v0 unsigned tx. These
    // are exactly what our signatures committed to (Sparrow rebuilds the sighash
    // from the output script, so the v2 SP output MUST carry this exact script).
    //   legacy tx: version(4) | vin(varint) | [txid(32) vout(4) scriptSig(varint+bytes) seq(4)]... | vout(varint) | [amount(8) scriptLen(varint) script]... | locktime(4)
    const _v0OutScripts = (function (txBytes) {
        if (!txBytes) return null;
        let p = 4; // skip version
        const vin = _psbtReadVarint(txBytes, p); if (!vin) return null; p = vin.next;
        for (let k = 0; k < vin.value; k++) {
            p += 36; // txid + vout
            const sl = _psbtReadVarint(txBytes, p); if (!sl) return null; p = sl.next + sl.value + 4; // scriptSig + sequence
            if (p > txBytes.length) return null;
        }
        const vout = _psbtReadVarint(txBytes, p); if (!vout) return null; p = vout.next;
        const scripts = [];
        for (let k = 0; k < vout.value; k++) {
            p += 8; // amount
            const sl = _psbtReadVarint(txBytes, p); if (!sl) return null; p = sl.next;
            if (p + sl.value > txBytes.length) return null;
            scripts.push(txBytes.slice(p, p + sl.value));
            p += sl.value;
        }
        return scripts;
    })(v0Unsigned);

    // ---- 2. Splice sigs + SP proofs into the original v2 input maps ----
    // v2 input/output counts come from PSBT_GLOBAL_INPUT_COUNT (0x04) / OUTPUT_COUNT (0x05).
    let off = 5;
    let v2InputCount = null;
    let v2OutputCount = null;
    const existingGlobals = {};
    while (off < originalV2Bytes.length) {
        const klr = _psbtReadVarint(originalV2Bytes, off);
        if (!klr) throw new Error('original v2: truncated global key');
        off = klr.next;
        if (klr.value === 0) break; // global terminator
        const keyLen = klr.value;
        const keyType = originalV2Bytes[off];
        const gKeyData = originalV2Bytes.slice(off + 1, off + keyLen);
        off += keyLen;
        if (keyType === 0x07 || keyType === 0x08) existingGlobals[keyType + ':' + _hex(gKeyData)] = true;
        const vlr = _psbtReadVarint(originalV2Bytes, off);
        if (!vlr) throw new Error('original v2: truncated global value');
        const valStart = vlr.next;
        const valEnd = valStart + vlr.value;
        if (valEnd > originalV2Bytes.length) throw new Error('original v2: global value overruns');
        if (keyType === 0x04 && v2InputCount === null) {
            const c = _psbtReadVarint(originalV2Bytes, valStart); // value is a compact size
            v2InputCount = c ? c.value : null;
        }
        if (keyType === 0x05 && v2OutputCount === null) {
            const c = _psbtReadVarint(originalV2Bytes, valStart);
            v2OutputCount = c ? c.value : null;
        }
        off = valEnd;
    }
    if (v2InputCount === null || v2InputCount < 0) throw new Error('original v2: missing PSBT_GLOBAL_INPUT_COUNT (0x04)');
    if (v2OutputCount === null || v2OutputCount < 0) throw new Error('original v2: missing PSBT_GLOBAL_OUTPUT_COUNT (0x05)');

    // off points just past the global 0x00 terminator (terminator byte at off-1).
    // Inject BIP-375 GLOBAL SP fields (0x07 ECDH share / 0x08 DLEQ) BEFORE the
    // terminator, then re-add it. A single-signer holding every eligible input
    // key SHOULD emit the global share per BIP-375, and Sparrow's signer flow
    // expects it for a single signer.
    const globalTermPos = off - 1;
    const segments = [originalV2Bytes.slice(0, globalTermPos)];
    let globalsInjected = 0;
    if (typeof _psbtSpGlobalProofs !== 'undefined' && Array.isArray(_psbtSpGlobalProofs)) {
        for (const g of _psbtSpGlobalProofs) {
            if (!existingGlobals[g.type + ':' + _hex(g.keyData)]) { segments.push(g.kvBytes); globalsInjected++; }
        }
    }
    segments.push(new Uint8Array([0x00])); // re-add the global-map terminator
    console.log('[PSBT] v2 merge: injected ' + globalsInjected +
        ' BIP-375 GLOBAL proof field(s) (0x07/0x08) into the global map.');
    let injectedTotal = 0;
    let proofsInjected = 0;
    for (let i = 0; i < v2InputCount; i++) {
        const mapStart = off;
        let cur = off;
        let termOff = -1;
        const existing = {};
        while (cur < originalV2Bytes.length) {
            const klr = _psbtReadVarint(originalV2Bytes, cur);
            if (!klr) throw new Error('original v2: truncated input ' + i + ' key');
            const afterKeyLen = klr.next;
            if (klr.value === 0) { termOff = cur; break; }
            const keyLen = klr.value;
            const keyType = originalV2Bytes[afterKeyLen];
            const keyData = originalV2Bytes.slice(afterKeyLen + 1, afterKeyLen + keyLen);
            const vlr = _psbtReadVarint(originalV2Bytes, afterKeyLen + keyLen);
            if (!vlr) throw new Error('original v2: truncated input ' + i + ' value');
            const valEnd2 = vlr.next + vlr.value;
            if (valEnd2 > originalV2Bytes.length) throw new Error('original v2: input value overruns');
            if (SIG_TYPES[keyType] || PROOF_TYPES[keyType]) existing[keyType + ':' + _hex(keyData)] = true;
            cur = valEnd2;
        }
        if (termOff < 0) throw new Error('original v2: input ' + i + ' has no map terminator');

        // Copy the input map body (up to, not including, the terminator).
        segments.push(originalV2Bytes.slice(mapStart, termOff));
        // Append our sigs (signed v0) + SP proofs (pre-sign v0) not already present.
        const toAdd = (sigsByInput.get(i) || []).concat(proofsByInput.get(i) || []);
        for (const s of toAdd) {
            const id = s.type + ':' + _hex(s.keyData);
            if (!existing[id]) {
                segments.push(s.kvBytes);
                injectedTotal++;
                if (PROOF_TYPES[s.type]) proofsInjected++;
            }
        }
        // Re-add the map terminator.
        segments.push(new Uint8Array([0x00]));
        off = termOff + 1;
    }

    // ---- 3. Walk the v2 OUTPUT maps; resolve unresolved SP outputs ----
    // An output carrying PSBT_OUT_SP_V0_INFO (0x09) but no PSBT_OUT_SCRIPT (0x04)
    // is an unresolved Silent Payment output. Inject the derived Taproot script
    // (from the v0 unsigned tx at the same index) as 0x04 so Sparrow's sighash
    // matches the signature we merged. 0x04 is legal in v2.
    let scriptsInjected = 0;
    for (let o = 0; o < v2OutputCount; o++) {
        const mapStart = off;
        let cur = off;
        let termOff = -1;
        let has09 = false, has04 = false;
        while (cur < originalV2Bytes.length) {
            const klr = _psbtReadVarint(originalV2Bytes, cur);
            if (!klr) throw new Error('original v2: truncated output ' + o + ' key');
            const afterKeyLen = klr.next;
            if (klr.value === 0) { termOff = cur; break; }
            const keyLen = klr.value;
            const keyType = originalV2Bytes[afterKeyLen];
            if (keyType === 0x09) has09 = true;
            if (keyType === 0x04) has04 = true;
            const vlr = _psbtReadVarint(originalV2Bytes, afterKeyLen + keyLen);
            if (!vlr) throw new Error('original v2: truncated output ' + o + ' value');
            const valEnd2 = vlr.next + vlr.value;
            if (valEnd2 > originalV2Bytes.length) throw new Error('original v2: output value overruns');
            cur = valEnd2;
        }
        if (termOff < 0) throw new Error('original v2: output ' + o + ' has no map terminator');

        // Copy the output map body (up to, not including, the terminator).
        segments.push(originalV2Bytes.slice(mapStart, termOff));

        if (has09 && !has04) {
            // Unresolved SP output — must inject the derived scriptPubKey.
            if (!_v0OutScripts || !_v0OutScripts[o] || _v0OutScripts[o].length === 0) {
                throw new Error('cannot resolve Silent Payment output ' + o + ': derived script unavailable');
            }
            const sc = _v0OutScripts[o];
            // 0x04 PSBT_OUT_SCRIPT: keylen=1, keytype=0x04, vallen=varint, val=script
            segments.push(new Uint8Array([0x01, 0x04]));
            segments.push(_psbtWriteVarint(sc.length));
            segments.push(sc);
            scriptsInjected++;
        }
        // Re-add the map terminator.
        segments.push(new Uint8Array([0x00]));
        off = termOff + 1;
    }

    // Copy any trailing bytes after the output section (defensive).
    if (off < originalV2Bytes.length) segments.push(originalV2Bytes.slice(off));

    console.log('[PSBT] v2 merge: injected ' + injectedTotal + ' input field(s) total (' +
        proofsInjected + ' per-input proof field(s)), ' + globalsInjected + ' global proof field(s), resolved ' +
        scriptsInjected + ' SP output script(s).');

    if (injectedTotal === 0) throw new Error('no signatures were injected (already present, or input/index mismatch)');

    // Fail closed for Silent Payments: if we resolved an SP output script (0x04)
    // but ported NO ECDH-share proofs at all — neither per-input (0x1d/0x1e) nor
    // global (0x07/0x08) — Sparrow will reject the export with "Eligible input ...
    // must provide PSBT_IN_SP_ECDH_SHARE and PSBT_IN_SP_DLEQ". Surface that here
    // rather than handing back a PSBT we know is invalid. (Either coverage form
    // satisfies BIP-375, so only fail when BOTH are absent.)
    if (scriptsInjected > 0 && proofsInjected === 0 && globalsInjected === 0) {
        throw new Error('Silent Payment export is missing the required ECDH share + DLEQ proofs ' +
            '(neither global 0x07/0x08 nor per-input 0x1d/0x1e were injected). The proof stash was ' +
            'empty — this is almost certainly a stale build (rebuild with `node build-offline.mjs`).');
    }

    let total = 0; for (const s of segments) total += s.length;
    const out = new Uint8Array(total);
    let p = 0; for (const s of segments) { out.set(s, p); p += s.length; }
    return out;
}

// Snapshot raw nonWitnessUtxo blobs from a source PSBT, indexed by input.
// Returns a Map<inputIdx, Uint8Array> on success, or null if anything
// goes wrong (bad magic, truncated stream, missing input count).
// The snapshot is read from the wire bytes — independent of any library
// in-memory representation — so it's the exact blob the originating
// wallet sent us.
function _psbtSnapshotNonWitnessUtxos(srcBytes) {
    try {
        if (!srcBytes || srcBytes.length < 5) return null;
        if (srcBytes[0] !== 0x70 || srcBytes[1] !== 0x73 ||
            srcBytes[2] !== 0x62 || srcBytes[3] !== 0x74 ||
            srcBytes[4] !== 0xff) return null;

        let off = 5;
        let inputCount = null;

        // Walk global section until 0x00 terminator.
        while (off < srcBytes.length) {
            const klr = _psbtReadVarint(srcBytes, off);
            if (!klr) return null;
            off = klr.next;
            if (klr.value === 0) break; // global terminator
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = srcBytes[keyStart];
            off += keyLen;
            const vlr = _psbtReadVarint(srcBytes, off);
            if (!vlr) return null;
            off = vlr.next;
            const valStart = off;
            const valEnd = valStart + vlr.value;
            if (valEnd > srcBytes.length) return null;
            // PSBT_GLOBAL_UNSIGNED_TX (key type 0x00, key len 1)
            if (keyType === 0x00 && keyLen === 1 && inputCount === null) {
                inputCount = _psbtCountTxInputs(srcBytes.slice(valStart, valEnd));
            }
            // PSBT_GLOBAL_INPUT_COUNT (key type 0x04, key len 1) — PSBT v2 fallback
            if (keyType === 0x04 && keyLen === 1 && inputCount === null) {
                const c = _psbtReadVarint(srcBytes, valStart);
                if (c) inputCount = c.value;
            }
            off = valEnd;
        }
        if (inputCount === null || inputCount < 0) return null;

        const result = new Map();
        for (let i = 0; i < inputCount; i++) {
            while (off < srcBytes.length) {
                const klr = _psbtReadVarint(srcBytes, off);
                if (!klr) return null;
                off = klr.next;
                if (klr.value === 0) break; // input terminator
                const keyLen = klr.value;
                const keyStart = off;
                const keyType = srcBytes[keyStart];
                off += keyLen;
                const vlr = _psbtReadVarint(srcBytes, off);
                if (!vlr) return null;
                off = vlr.next;
                const valStart = off;
                const valEnd = valStart + vlr.value;
                if (valEnd > srcBytes.length) return null;
                if (keyType === 0x00 && keyLen === 1) {
                    result.set(i, srcBytes.slice(valStart, valEnd));
                }
                off = valEnd;
            }
        }
        return result;
    } catch (e) {
        return null;
    }
}

// Surgically inject snapshotted nonWitnessUtxo blobs into a finalized PSBT
// byte stream, per-input. Skips inputs that already carry the field
// (no double-writes). Returns a fresh Uint8Array on success, or null on
// any failure — caller falls back to outBytes unchanged.
function _psbtInjectNonWitnessUtxos(outBytes, snapshot) {
    try {
        if (!snapshot || snapshot.size === 0) return null;
        if (!outBytes || outBytes.length < 5) return null;
        if (outBytes[0] !== 0x70 || outBytes[1] !== 0x73 ||
            outBytes[2] !== 0x62 || outBytes[3] !== 0x74 ||
            outBytes[4] !== 0xff) return null;

        let off = 5;
        let inputCount = null;

        // Walk global section, mirror logic from snapshot reader.
        while (off < outBytes.length) {
            const klr = _psbtReadVarint(outBytes, off);
            if (!klr) return null;
            off = klr.next;
            if (klr.value === 0) break;
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = outBytes[keyStart];
            off += keyLen;
            const vlr = _psbtReadVarint(outBytes, off);
            if (!vlr) return null;
            off = vlr.next;
            const valStart = off;
            const valEnd = valStart + vlr.value;
            if (valEnd > outBytes.length) return null;
            if (keyType === 0x00 && keyLen === 1 && inputCount === null) {
                inputCount = _psbtCountTxInputs(outBytes.slice(valStart, valEnd));
            }
            if (keyType === 0x04 && keyLen === 1 && inputCount === null) {
                const c = _psbtReadVarint(outBytes, valStart);
                if (c) inputCount = c.value;
            }
            off = valEnd;
        }
        if (inputCount === null || inputCount < 0) return null;

        // For each input, walk to its terminator. If the input doesn't
        // already have a 0x00 key AND we have a snapshot for it, splice
        // the kv-pair in just before the terminator byte.
        const segments = [];
        let segStart = 0;
        let injected = 0;
        for (let i = 0; i < inputCount; i++) {
            let alreadyHas = false;
            while (true) {
                if (off >= outBytes.length) return null;
                const klr = _psbtReadVarint(outBytes, off);
                if (!klr) return null;
                if (klr.value === 0) {
                    // off now points at the 0x00 terminator byte itself.
                    if (!alreadyHas && snapshot.has(i)) {
                        const prevTx = snapshot.get(i);
                        // Copy [segStart..off) — everything up to but not including the terminator
                        segments.push(outBytes.slice(segStart, off));
                        // Inject: keylen=1, keytype=0x00, vallen=varint, val=prevTx
                        segments.push(new Uint8Array([0x01, 0x00]));
                        segments.push(_psbtWriteVarint(prevTx.length));
                        segments.push(prevTx);
                        segStart = off; // resume from terminator byte (will be copied as part of next segment)
                        injected++;
                    }
                    off = klr.next; // skip past the 0x00 terminator
                    break;
                }
                const keyLen = klr.value;
                const keyStart = klr.next;
                const keyEnd = keyStart + keyLen;
                if (keyEnd > outBytes.length) return null;
                const keyType = outBytes[keyStart];
                if (keyType === 0x00 && keyLen === 1) alreadyHas = true;
                const vlr = _psbtReadVarint(outBytes, keyEnd);
                if (!vlr) return null;
                const valEnd = vlr.next + vlr.value;
                if (valEnd > outBytes.length) return null;
                off = valEnd;
            }
        }

        // No injections happened — return null so caller keeps the original.
        if (injected === 0) return null;

        // Append the tail (outputs section + final terminator + anything else).
        segments.push(outBytes.slice(segStart));

        // Concatenate.
        let total = 0;
        for (const s of segments) total += s.length;
        const out = new Uint8Array(total);
        let p = 0;
        for (const s of segments) { out.set(s, p); p += s.length; }
        return out;
    } catch (e) {
        return null;
    }
}

// =============================================================================
// PSBT BYTE-LEVEL PSBT_GLOBAL_XPUB PRESERVATION
// =============================================================================
// Electrum embeds a PSBT_GLOBAL_XPUB record (key type 0x01) for every
// keystore extended public key participating in the wallet. Its broadcast
// pre-flight cross-references this map against its own keystore xpubs to
// confirm the PSBT belongs to this wallet. @scure/btc-signer's serializer
// does not preserve that map through fromPSBT → finalize → toPSBT, so the
// signed PSBT comes out with an empty global section apart from the
// unsigned-tx record. Electrum sees an "anonymous" PSBT and refuses to
// broadcast.
//
// FIX STRATEGY (mirrors the nonWitnessUtxo pattern, scaled to the global
// section):
//   1. Snapshot the raw bytes of every 0x01 key-value pair in the source
//      PSBT's global section, BEFORE any signing. Each snapshot entry
//      records (a) the xpub-bytes key data — used to detect duplicates,
//      (b) the full kv blob — used as-is during splice.
//   2. After tx.toPSBT() emits the finalized PSBT, walk its global section,
//      collect any 0x01 keys it managed to preserve (compare by key data),
//      and splice the missing ones in just before the global terminator.
//   3. Identical do-no-harm guarantees: any parse/inject failure returns
//      null and the caller falls back to the unmodified library output.
//
// This is purely additive at the byte level. No other global record is
// touched; no input or output section is touched. Wallets that already
// accept SafeKeep's signed PSBT (Sparrow, Nunchuk, BlueWallet) see only
// extra 0x01 records they themselves wrote — strict superset of today's
// working contract.
// =============================================================================

// Snapshot raw PSBT_GLOBAL_XPUB kv-pair byte sequences from a source PSBT.
// Returns an array of { keyData, kvBytes } or null if none / parse fails.
//   keyData : Uint8Array — the xpub bytes after the 0x01 key-type byte
//             (used as a unique identifier for dedup detection)
//   kvBytes : Uint8Array — the full <keylen><key><vallen><val> blob
//             (spliced verbatim during injection)
function _psbtSnapshotGlobalXpubs(srcBytes) {
    try {
        if (!srcBytes || srcBytes.length < 5) return null;
        if (srcBytes[0] !== 0x70 || srcBytes[1] !== 0x73 ||
            srcBytes[2] !== 0x62 || srcBytes[3] !== 0x74 ||
            srcBytes[4] !== 0xff) return null;

        let off = 5;
        const blobs = [];

        while (off < srcBytes.length) {
            const kvStart = off;
            const klr = _psbtReadVarint(srcBytes, off);
            if (!klr) return null;
            off = klr.next;
            if (klr.value === 0) break; // global terminator
            const keyLen = klr.value;
            const keyStart = off;
            const keyType = srcBytes[keyStart];
            off += keyLen;
            const vlr = _psbtReadVarint(srcBytes, off);
            if (!vlr) return null;
            off = vlr.next;
            const valStart = off;
            const valEnd = valStart + vlr.value;
            if (valEnd > srcBytes.length) return null;
            if (keyType === 0x01 && keyLen >= 1) {
                blobs.push({
                    keyData: srcBytes.slice(keyStart + 1, keyStart + keyLen),
                    kvBytes: srcBytes.slice(kvStart, valEnd)
                });
            }
            off = valEnd;
        }
        return blobs.length > 0 ? blobs : null;
    } catch (e) {
        return null;
    }
}

// Inject snapshotted PSBT_GLOBAL_XPUB records into the global section of
// outBytes, just before its 0x00 terminator. Skips entries whose key data
// already appears in outBytes (no double-writes). Returns a fresh
// Uint8Array on success, or null on any failure / no-op.
function _psbtInjectGlobalXpubs(outBytes, snapshot) {
    try {
        if (!snapshot || snapshot.length === 0) return null;
        if (!outBytes || outBytes.length < 5) return null;
        if (outBytes[0] !== 0x70 || outBytes[1] !== 0x73 ||
            outBytes[2] !== 0x62 || outBytes[3] !== 0x74 ||
            outBytes[4] !== 0xff) return null;

        let off = 5;
        const existingXpubKeys = [];
        let globalTerminatorOff = -1;

        // Walk the global section: collect 0x01 key-data slices, find the
        // terminator. We don't re-validate value contents.
        while (off < outBytes.length) {
            const klr = _psbtReadVarint(outBytes, off);
            if (!klr) return null;
            const klrNext = klr.next;
            if (klr.value === 0) {
                globalTerminatorOff = off; // points at the 0x00 byte itself
                off = klrNext;
                break;
            }
            const keyLen = klr.value;
            const keyStart = klrNext;
            const keyEnd = keyStart + keyLen;
            if (keyEnd > outBytes.length) return null;
            const keyType = outBytes[keyStart];
            if (keyType === 0x01 && keyLen >= 1) {
                existingXpubKeys.push(outBytes.slice(keyStart + 1, keyEnd));
            }
            const vlr = _psbtReadVarint(outBytes, keyEnd);
            if (!vlr) return null;
            const valEnd = vlr.next + vlr.value;
            if (valEnd > outBytes.length) return null;
            off = valEnd;
        }
        if (globalTerminatorOff < 0) return null;

        // Dedup snapshot entries against what's already in outBytes.
        function _bytesEq(a, b) {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
            return true;
        }
        const toInject = [];
        for (const entry of snapshot) {
            const dup = existingXpubKeys.some(k => _bytesEq(k, entry.keyData));
            if (!dup) toInject.push(entry);
        }
        if (toInject.length === 0) return null; // library preserved everything

        // Splice: bytes [0..globalTerminatorOff) + injected kvs + bytes
        // [globalTerminatorOff..end]. The terminator itself stays in place
        // exactly where it was.
        const segments = [];
        segments.push(outBytes.slice(0, globalTerminatorOff));
        for (const e of toInject) segments.push(e.kvBytes);
        segments.push(outBytes.slice(globalTerminatorOff));

        let total = 0;
        for (const s of segments) total += s.length;
        const out = new Uint8Array(total);
        let p = 0;
        for (const s of segments) { out.set(s, p); p += s.length; }
        return out;
    } catch (e) {
        return null;
    }
}

