// ---- FINGERPRINT MATCHING ----

// ---- Unified fingerprint extraction helper ----
// Handles all formats: number (uint32), Uint8Array(4), DataView, plain object
function _psbtNormalizeFp(raw) {
    if (raw === undefined || raw === null) return null;

    // Case 1: already a 32-bit number (most common in @scure/btc-signer)
    if (typeof raw === 'number') {
        // Ensure unsigned 32-bit, big-endian hex
        return (raw >>> 0).toString(16).toUpperCase().padStart(8, '0');
    }

    // Case 2: Uint8Array or array-like of 4 bytes
    if (raw instanceof Uint8Array || (ArrayBuffer.isView(raw) && raw.byteLength === 4)) {
        const bytes = new Uint8Array(raw.buffer || raw, raw.byteOffset || 0, 4);
        return Array.from(bytes).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    }
    if (Array.isArray(raw) && raw.length === 4) {
        return raw.map(b => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join('');
    }

    // Case 3: object with .buffer (rare typed array variant)
    if (typeof raw === 'object' && raw.buffer instanceof ArrayBuffer) {
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset || 0, 4);
        return Array.from(bytes).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    }

    // Case 4: hex string passthrough
    if (typeof raw === 'string' && /^[0-9a-fA-F]{8}$/.test(raw)) {
        return raw.toUpperCase();
    }

    return null;
}

// Extract derivation entries from a PSBT input's bip32Derivation or tapBip32Derivation.
// @scure/btc-signer v2 stores these as arrays of [pubKey, value] tuples:
//   bip32Derivation:    [[Uint8Array(pubKey), {fingerprint: U32, path: U32[]}], ...]
//   tapBip32Derivation: [[Uint8Array(pubKey), {hashes: [...], der: {fingerprint, path}}], ...]
// Returns normalized array of {pubKey, fingerprint, path} objects.
function _psbtGetDerivEntries(derivations) {
    if (!derivations) return [];
    const results = [];

    const normalize = (pubKey, value) => {
        // tapBip32Derivation nests under .der
        const d = value.der ? value.der : value;
        results.push({ pubKey, fingerprint: d.fingerprint, path: d.path });
    };

    if (Array.isArray(derivations)) {
        derivations.forEach(entry => {
            if (Array.isArray(entry) && entry.length >= 2 && (entry[0] instanceof Uint8Array || ArrayBuffer.isView(entry[0]))) {
                // Tuple format: [pubKey, {fingerprint, path}] or [pubKey, {hashes, der}]
                normalize(entry[0], entry[1]);
            } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                // Already a flat object (compatibility with older versions)
                results.push({
                    pubKey: entry.pubKey || entry.publicKey || null,
                    fingerprint: entry.fingerprint ?? entry.masterFingerprint,
                    path: entry.path ?? entry.derivationPath
                });
            }
        });
    } else if (derivations instanceof Map) {
        for (const [k, v] of derivations) normalize(k, v);
    } else if (typeof derivations === 'object') {
        for (const [k, v] of Object.entries(derivations)) normalize(k, v);
    }
    return results;
}

// ---- Fingerprint & path reconciliation for Electrum / watch-only wallet PSBTs ----
// Electrum and some watch-only wallets embed dummy fingerprints (often 00000000
// but sometimes other arbitrary values) AND relative derivation paths (e.g.
// m/0/0 instead of m/84'/0'/0'/0/0) because they were seeded with a raw xpub/
// zpub and don't know the master key or its full derivation hierarchy.
//
// This function iterates a single input's bip32Derivation (or tapBip32Derivation)
// array IN PLACE and for each entry whose fingerprint doesn't match ours:
//
//   1. First tries the path as-is (absolute path from another wallet).
//   2. If the path is SHORT (≤3 components, i.e. relative like 0/0 or 1/5),
//      brute-forces all four standard BIP account roots (84'/0'/0', 86'/0'/0',
//      49'/0'/0', 44'/0'/0') by prepending each root to the relative path.
//   3. On a pubkey match: overwrites BOTH the fingerprint AND the path array
//      in the original PSBT data so the library can derive from our master node.
//
// Parameters:
//   derivations — raw tx.inputs[n].bip32Derivation or tapBip32Derivation
//   isTap       — true for tapBip32Derivation (nested under .der)
//   masterKey   — HDKey from seed
//   myFpHex     — our fingerprint as 8-char uppercase hex
//   myFpNum     — our fingerprint as unsigned 32-bit number
//   inputIdx    — input index (for logging)
// Returns: number of entries reconciled

// Standard BIP account roots used for relative-path brute-forcing.
// Each is [purpose', coin_type', account'] as hardened uint32 values.
const _PSBT_ACCOUNT_ROOTS = [
    [0x80000054, 0x80000000, 0x80000000],  // m/84'/0'/0'  Native SegWit
    [0x80000056, 0x80000000, 0x80000000],  // m/86'/0'/0'  Taproot
    [0x80000031, 0x80000000, 0x80000000],  // m/49'/0'/0'  Nested SegWit
    [0x8000002C, 0x80000000, 0x80000000],  // m/44'/0'/0'  Legacy
];

// Max path length that we consider "relative" (change/index = 2, or change/index
// with one extra level = 3). Anything longer is treated as an absolute path.
const _PSBT_RELATIVE_PATH_MAX = 3;

function _psbtReconcileFp(derivations, isTap, masterKey, myFpHex, myFpNum, inputIdx) {
    if (!derivations || !Array.isArray(derivations)) return 0;
    let reconciled = 0;

    derivations.forEach((entry, entryIdx) => {
        let pubKey, derData;

        // Parse the entry format (tuple vs flat object)
        if (Array.isArray(entry) && entry.length >= 2) {
            pubKey = entry[0];
            derData = isTap ? entry[1]?.der : entry[1];
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            pubKey = entry.pubKey || entry.publicKey;
            derData = isTap ? entry.der : entry;
        } else return;

        if (!derData || !derData.path || !pubKey) return;

        const fp = _psbtNormalizeFp(derData.fingerprint);
        if (fp === myFpHex) return; // already matches — nothing to do

        const statedPub = new Uint8Array(pubKey);
        const origPath  = derData.path; // uint32[] from the PSBT

        // --- Helper: derive child from master using a uint32[] path and compare pubkeys ---
        const tryPath = (pathComponents) => {
            try {
                let child = masterKey;
                for (const component of pathComponents) {
                    child = child.deriveChild(component);
                }
                if (!child.publicKey) return false;

                const derivedPub = new Uint8Array(child.publicKey);

                // Compare — handle compressed (33 byte) vs x-only (32 byte, taproot)
                if (derivedPub.length === statedPub.length) {
                    return derivedPub.every((b, i) => b === statedPub[i]);
                } else if (derivedPub.length === 33 && statedPub.length === 32) {
                    return derivedPub.slice(1).every((b, i) => b === statedPub[i]);
                } else if (derivedPub.length === 32 && statedPub.length === 33) {
                    return statedPub.slice(1).every((b, i) => b === derivedPub[i]);
                }
                return false;
            } catch (e) {
                return false;
            }
        };

        // --- Attempt 1: try the path exactly as stated (absolute path case) ---
        if (tryPath(origPath)) {
            derData.fingerprint = myFpNum;
            reconciled++;
            console.log(`[PSBT] [OK] Reconciled input ${inputIdx} entry ${entryIdx}: fp ${fp} → ${myFpHex} (absolute path, pubkey verified)`);
            return; // done with this entry
        }

        // --- Attempt 2: relative path brute-force ---
        // If the path is short (≤ _PSBT_RELATIVE_PATH_MAX components) and contains
        // NO hardened indices, it's almost certainly a relative path from an account
        // node. Try prepending each standard account root.
        const isRelative = origPath.length <= _PSBT_RELATIVE_PATH_MAX &&
                           origPath.every(c => (c >>> 0) < 0x80000000);

        if (isRelative) {
            let found = false;
            for (const root of _PSBT_ACCOUNT_ROOTS) {
                const absolutePath = root.concat(Array.from(origPath));
                if (tryPath(absolutePath)) {
                    // Overwrite BOTH fingerprint and path in the original PSBT data
                    derData.fingerprint = myFpNum;
                    derData.path = absolutePath;
                    reconciled++;
                    const rootLabel = root.map(c => ((c & 0x7FFFFFFF) + "'")).join('/');
                    const relLabel  = origPath.map(c => (c >>> 0).toString()).join('/');
                    console.log(`[PSBT] [OK] Reconciled input ${inputIdx} entry ${entryIdx}: fp ${fp} → ${myFpHex}, path ${relLabel} → m/${rootLabel}/${relLabel} (brute-forced)`);
                    found = true;
                    break;
                }
            }
            if (!found) {
                console.log(`[PSBT] [FAIL] Input ${inputIdx} entry ${entryIdx}: fp ${fp}, relative path [${origPath.join(',')}] — no account root matched`);
            }
        } else {
            console.log(`[PSBT] [FAIL] Input ${inputIdx} entry ${entryIdx}: fp ${fp} mismatch, absolute path pubkey does NOT match — not ours`);
        }
    });

    return reconciled;
}

// Extract the best-known input amount from a PSBT input object.
// @scure/btc-signer may store it in witnessUtxo.amount, or the input
// may carry it from the PSBT global tx unsigned. Returns 0n if unknown.
function _psbtGetInputAmount(inp) {
    if (inp.witnessUtxo && inp.witnessUtxo.amount !== undefined) {
        return Number(inp.witnessUtxo.amount);
    }
    // nonWitnessUtxo is the full prev tx — we'd need to parse it to get the vout amount.
    // For now return 0; finalization doesn't re-verify amounts, it only needs the script.
    return 0;
}

